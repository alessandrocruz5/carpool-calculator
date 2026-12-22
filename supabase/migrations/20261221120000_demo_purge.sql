-- ============================================================================
-- Demo purge: delete stale ANONYMOUS auth users and all of their data, hourly.
-- ============================================================================
--
-- The demo feature signs visitors in with Supabase anonymous sign-in
-- (auth.users.is_anonymous = true) and seeds a private group per visitor.
-- purge_stale_demo_users() removes those users (older than p_max_age) together
-- with the groups they own and every row inside them. Real users
-- (is_anonymous = false or null) are never selected.
--
-- Forward-only. Copies the style of:
--   * 20260522023800_group_rpcs.sql            (plpgsql, security definer)
--   * 20260529143305_secdef_lockdown.sql       (search_path + revoke from public, anon, authenticated)
--   * 20260530015847_schedule_audit_log_prune.sql (pg_cron, upsert by job name)
--
-- FK inventory (confirmed by grepping supabase/migrations/ for `references`,
-- `foreign key`, `add constraint`, `on delete` and `create trigger`; no later
-- migration alters any of these delete actions):
--
--   -> auth.users, NO ACTION (must be cleared before deleting the user):
--        groups.owner_user_id          (20260522023400_groups_profiles_cars.sql:7)
--        cars.owner_user_id            (20260522023400_groups_profiles_cars.sql:47)
--        trips.driver_user_id          (20260522023600_multitenancy_columns.sql:52, nullable)
--        member_invites.invited_by     (20260522023600_multitenancy_columns.sql:137, not null)
--        fillups.owner_user_id         (20260522082239_fillups_owner.sql:3, nullable)
--   -> auth.users, CASCADE / SET NULL:
--        members.user_id               cascade  (20260522023200_members_and_rls.sql:5)
--        push_subscriptions.user_id    cascade  (20260522023300_push_subscriptions.sql:24)
--        profiles.user_id              cascade  (20260522023400_groups_profiles_cars.sql:15)
--        trip_disputes.reporter_user_id cascade (20260529140000_trip_disputes.sql:12)
--        trip_disputes.resolved_by     set null (20260529140000_trip_disputes.sql:18)
--        audit_log.actor_user_id       set null (20260529165131_audit_log.sql:13)
--
--   -> groups, NO ACTION (20260522023600_multitenancy_columns.sql:42-48,80,107):
--        passengers, gas_prices, fillups, trips, trip_legs, trip_leg_riders,
--        trip_payments, members, settings   (.group_id)
--   -> groups, CASCADE:
--        member_invites.group_id       (20260522023600_multitenancy_columns.sql:134)
--        trip_disputes.group_id        (20260529140000_trip_disputes.sql:10)
--        audit_log.group_id            (20260529165131_audit_log.sql:14)
--
--   -> passengers:
--        trip_payments.passenger_id    restrict (20260522023100_trip_payments.sql:5)
--        trip_leg_riders.passenger_id  restrict (20260522023000_init.sql:69)
--        members.passenger_id          set null (20260522023200_members_and_rls.sql:7)
--        member_invites.passenger_id   set null (20260620120000_invite_case_insensitive_self_heal.sql:19)
--
--   -> cars (no group_id on cars), NO ACTION:
--        trips.car_id                  (20260522023600_multitenancy_columns.sql:51, nullable)
--        fillups.car_id                (20260522023600_multitenancy_columns.sql:55, nullable)
--
--   -> trips, CASCADE:
--        trip_legs.trip_id             (20260522023000_init.sql:61)
--        trip_payments.trip_id         (20260522023100_trip_payments.sql:4)
--        trip_disputes.trip_id         (20260529140000_trip_disputes.sql:11)
--   -> trip_legs, CASCADE:
--        trip_leg_riders.trip_leg_id   (20260522023000_init.sql:68)
--   -> gas_prices, NO ACTION:
--        trips.gas_price_id            (20260522023000_init.sql:52)
--
-- Triggers (create trigger):
--   trips_audit / trip_legs_audit / trip_leg_riders_audit
--     (20260529165131_audit_log.sql:165-175; body fixed in 20260601131003)
--     AFTER INSERT/UPDATE/DELETE -> insert an audit_log row carrying the row's
--     group_id. Trips are therefore deleted while their group still exists; the
--     groups delete then cascades those audit_log rows away.
--   on_auth_user_created (auth.users, after insert), heal_pending_passenger_name
--     (profiles, after insert/update), gas_prices_set_updated_at (before update),
--     trip_payments_claim_guard (before update): none fire on delete. The
--     cross-group UPDATEs in step 3 touch only trips/fillups, so the claim guard
--     on trip_payments never fires.
--
-- No table/FK beyond the plan's list was found.
--
-- Cross-group references (code review, 2026-12-21): RLS checks only a row's
-- own group_id, so rows in OTHER groups can reference this group's
-- passengers (riders/payments: restrict) and gas_prices (trips: no action).
-- These are removed or nulled before the parents are deleted. Any FK
-- violation still unhandled skips that one user (warning), never the batch.
--
-- Ops re-verification in prod (expect exactly the FKs above; confdeltype:
-- a = no action, r = restrict, c = cascade, n = set null):
--   select conrelid::regclass, conname, confdeltype from pg_constraint
--    where confrelid in ('auth.users'::regclass, 'public.groups'::regclass,
--                        'public.passengers'::regclass, 'public.cars'::regclass);
-- ============================================================================

create or replace function public.purge_stale_demo_users(
  p_max_age interval default interval '24 hours'
) returns integer
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_uid    uuid;
  v_groups uuid[];
  v_count  integer := 0;
begin
  -- Stale = created more than p_max_age ago (not "idle"): a returning visitor's
  -- demo still disappears ~24 h after sign-up, by design. At most 100 users
  -- per run (one subtransaction each) so a backlog, e.g. after cron downtime,
  -- drains over a few hours instead of one long transaction on auth.users.
  for v_uid in
    select id from auth.users
     where is_anonymous = true and created_at < now() - p_max_age
     order by created_at
     limit 100
  loop
    -- One subtransaction per user: an FK violation (a cross-group reference we
    -- don't handle, or a live session inserting mid-purge) skips only this user,
    -- who is retried next hour, instead of rolling back the whole run.
    begin
      select coalesce(array_agg(id), '{}') into v_groups
        from public.groups where owner_user_id = v_uid;

      -- 1. Data inside their groups, children before parents (group_id FKs don't cascade).
      --    Trips first, while the group still exists (audit triggers write audit_log rows that reference it).
      delete from public.trips           where group_id = any(v_groups);  -- cascades trip_legs -> trip_leg_riders, trip_payments, trip_disputes
      delete from public.trip_payments   where group_id = any(v_groups);  -- stragglers not reached via trips
      delete from public.trip_leg_riders where group_id = any(v_groups);
      delete from public.trip_legs       where group_id = any(v_groups);
      --    Cross-group references INTO these groups. RLS only checks a row's own
      --    group_id, so another group can point at this group's passengers or gas
      --    prices. Everything in-group is already gone, so whatever still points
      --    here belongs to another group; those rows are invalid cross-group data.
      delete from public.trip_leg_riders
       where passenger_id in (select id from public.passengers where group_id = any(v_groups));  -- restrict
      delete from public.trip_payments
       where passenger_id in (select id from public.passengers where group_id = any(v_groups));  -- restrict
      update public.trips set gas_price_id = null
       where gas_price_id in (select id from public.gas_prices where group_id = any(v_groups));  -- no action
      delete from public.fillups         where group_id = any(v_groups);  -- before cars (fillups.car_id)
      delete from public.members         where group_id = any(v_groups);
      delete from public.member_invites  where group_id = any(v_groups);
      delete from public.passengers      where group_id = any(v_groups);  -- after payments/riders (restrict)
      delete from public.gas_prices      where group_id = any(v_groups);  -- after trips (trips.gas_price_id)
      delete from public.settings        where group_id = any(v_groups);
      -- 2. The groups themselves (cascades the remaining audit_log, trip_disputes, member_invites)
      delete from public.groups where id = any(v_groups);
      -- 3. References to the user from groups they do NOT own: detach nullable ones.
      --    member_invites.invited_by is NOT NULL, so those invites are deleted.
      --    (Invite-only + the anonymous guards make these near-impossible; this
      --    keeps steps 4/5 FK-safe regardless.)
      update public.trips   set driver_user_id = null where driver_user_id = v_uid;
      update public.trips   set car_id = null  where car_id in (select id from public.cars where owner_user_id = v_uid);
      update public.fillups set car_id = null  where car_id in (select id from public.cars where owner_user_id = v_uid);
      update public.fillups set owner_user_id = null where owner_user_id = v_uid;
      delete from public.member_invites where invited_by = v_uid;
      -- 4. Their cars (per-user, no group_id)
      delete from public.cars where owner_user_id = v_uid;
      -- 5. The user (cascades members, profiles, push_subscriptions, trip_disputes.reporter; audit_log actor -> null)
      delete from auth.users where id = v_uid;
      v_count := v_count + 1;
    exception when foreign_key_violation or restrict_violation then
      raise warning 'demo purge skipped user %: %', v_uid, sqlerrm;
    end;
  end loop;
  return v_count;
end;
$$;

-- PostgreSQL grants EXECUTE to PUBLIC at creation; close every client role and
-- grant only service_role. The cron job runs as postgres (the owner).
revoke execute on function public.purge_stale_demo_users(interval) from public, anon, authenticated;
grant  execute on function public.purge_stale_demo_users(interval) to service_role;

-- Hourly at :15. Idempotent: cron.schedule upserts by job name.
create extension if not exists pg_cron;

select cron.schedule('demo-purge', '15 * * * *', $$select public.purge_stale_demo_users();$$);
