---
type: prompt
plan: "[[2026-12-21-production-hardening]]"
id: 04
unit: SABAY-54
status: todo
model: opus
effort: high
depends_on: []
parallel_group: A
files:
  create: [supabase/migrations/20261221120000_demo_purge.sql]
  modify: [lib/test/rls.integration.test.ts]
  delete: []
---
# 04 · Demo purge migration + integration test

## Task
Add a forward-only migration that:
- creates `public.purge_stale_demo_users(p_max_age interval default interval '24 hours') returns integer`, which deletes **only anonymous** auth users older than `p_max_age`, together with all of their data;
- locks down its EXECUTE grants;
- schedules it hourly with `pg_cron`.

Add an integration test case to the existing RLS suite.

## Context
Repo: `/home/apa/Code/carpool-calculator`. Migrations live in `supabase/migrations/`, are applied in filename order, and are append-only. **Never edit an old migration.** The newest is `20260820120000_trip_day_snapshot.sql`.

**Why:** the demo feature (a later unit) signs visitors in with Supabase **anonymous sign-in** (`auth.users.is_anonymous = true`) and seeds a private group for each one. Those users and groups must disappear automatically.

**Precedents to copy:**
- `supabase/migrations/20260530015847_schedule_audit_log_prune.sql`: `create extension if not exists pg_cron;` then `select cron.schedule('<job-name>', '<cron>', $$select public.<fn>();$$);` (idempotent: it upserts by job name).
- `supabase/migrations/20260529143305_secdef_lockdown.sql`: secdef functions get `set search_path = …` and `revoke execute … from public, anon, authenticated`.
- `supabase/migrations/20260522023800_group_rpcs.sql:11-42`: `create_group` style (plpgsql, security definer, `set search_path = public, auth`).

**FKs to `auth.users` that do NOT cascade.** Delete these rows before deleting the user, or the delete fails:
- `groups.owner_user_id` (`20260522023400_groups_profiles_cars.sql:7`)
- `cars.owner_user_id` (same file `:47`)
- `trips.driver_user_id` (`20260522023600_multitenancy_columns.sql:52`)
- `member_invites.invited_by` (same file `:137`)
- `fillups.owner_user_id` (`20260522082239_fillups_owner.sql:3`)

These **cascade** from `auth.users`: `members`, `push_subscriptions`, `profiles`, `trip_disputes` (one cascade, one `set null`). `audit_log` is `set null`.

**Group-scoped tables do NOT cascade from `groups`.** `20260522023600_multitenancy_columns.sql:42-48,80,107` adds `group_id uuid references groups(id)` with **no** `on delete` action (so `NO ACTION`) on `passengers`, `gas_prices`, `fillups`, `trips`, `trip_legs`, `trip_leg_riders`, `trip_payments`, `members` and `settings`. No later migration changes this. A bare `delete from groups` therefore fails on any group with rows. `create_group` itself inserts a `members` and a `settings` row, so it would fail on every demo. Only `member_invites`, `trip_disputes` and `audit_log` cascade from `groups`.

**Other FKs that constrain the order:**
- `trip_legs.trip_id`, `trip_payments.trip_id`, `trip_disputes.trip_id` → `trips` **cascade**; `trip_leg_riders.trip_leg_id` → `trip_legs` **cascade**.
- `trip_payments.passenger_id` and `trip_leg_riders.passenger_id` → `passengers` **restrict**; `members.passenger_id` and `member_invites.passenger_id` → `passengers` `set null`.
- `trips.gas_price_id` → `gas_prices`, `trips.car_id` → `cars`, `fillups.car_id` → `cars`: no action. `cars` is per-user and has **no** `group_id`.
- `trips.driver_user_id`, `trips.car_id`, `fillups.car_id` and `fillups.owner_user_id` are nullable; `member_invites.invited_by` is `not null`.
- Triggers: `trips_audit`, `trip_legs_audit` and `trip_leg_riders_audit` (`20260529165131_audit_log.sql:165-175`) fire on delete and insert an `audit_log` row carrying the trip's `group_id`. Delete trips while their group still exists; the later `groups` delete then cascades those `audit_log` rows away.

**Before writing the function**, grep `supabase/migrations/` for `references auth.users`, `references groups` / `references public.groups`, `references passengers`, `references cars`, `references trips` and `create trigger` to confirm these lists are complete, and paste your confirmed lists into a SQL comment at the top of the migration. Include these catalog queries in the comment so ops can re-verify in prod:
`select conrelid::regclass, conname, confdeltype from pg_constraint where confrelid in ('auth.users'::regclass, 'public.groups'::regclass, 'public.passengers'::regclass, 'public.cars'::regclass);`

**Function body (order matters):**
```sql
-- v_users: anonymous users older than the cutoff; v_groups: the groups they own
select array_agg(id) into v_users from auth.users
 where is_anonymous = true and created_at < now() - p_max_age;
if v_users is null then return 0; end if;
select coalesce(array_agg(id), '{}') into v_groups
  from public.groups where owner_user_id = any(v_users);

-- 1. Data inside their groups, children before parents (group_id FKs don't cascade).
--    Trips first, while the group still exists (audit triggers write audit_log rows that reference it).
delete from public.trips           where group_id = any(v_groups);  -- cascades trip_legs → trip_leg_riders, trip_payments, trip_disputes
delete from public.trip_payments   where group_id = any(v_groups);  -- stragglers not reached via trips
delete from public.trip_leg_riders where group_id = any(v_groups);
delete from public.trip_legs       where group_id = any(v_groups);
delete from public.fillups         where group_id = any(v_groups);  -- before cars (fillups.car_id)
delete from public.members         where group_id = any(v_groups);
delete from public.member_invites  where group_id = any(v_groups);
delete from public.passengers      where group_id = any(v_groups);  -- after payments/riders (restrict)
delete from public.gas_prices      where group_id = any(v_groups);  -- after trips (trips.gas_price_id)
delete from public.settings        where group_id = any(v_groups);
-- 2. The groups themselves (cascades the remaining audit_log, trip_disputes, member_invites)
delete from public.groups where id = any(v_groups);
-- 3. References from groups they do NOT own: detach, never delete another group's data
--    (invite-only + prompt 13 make these near-impossible; this keeps step 4/5 FK-safe regardless)
update public.trips   set driver_user_id = null where driver_user_id = any(v_users);
update public.trips   set car_id = null  where car_id in (select id from public.cars where owner_user_id = any(v_users));
update public.fillups set car_id = null  where car_id in (select id from public.cars where owner_user_id = any(v_users));
update public.fillups set owner_user_id = null where owner_user_id = any(v_users);
delete from public.member_invites where invited_by = any(v_users);  -- invited_by is not null
-- 4. Their cars (per-user, no group_id)
delete from public.cars where owner_user_id = any(v_users);
-- 5. The users (cascades members, profiles, push_subscriptions, trip_disputes.reporter; audit_log actor → null)
delete from auth.users where id = any(v_users);
get diagnostics v_count = row_count;
return v_count;
```
Keep this order. If your grep finds a table or FK not listed above, slot it in before its parent and name it in the header comment. Real users (`is_anonymous = false` or null) must never be selected. Use `language plpgsql security definer set search_path = public, auth, pg_temp`.

**Grants:**
```sql
revoke execute on function public.purge_stale_demo_users(interval) from public, anon, authenticated;
grant  execute on function public.purge_stale_demo_users(interval) to service_role;
```

**Schedule:** `select cron.schedule('demo-purge', '15 * * * *', $$select public.purge_stale_demo_users();$$);`

**Integration test (`lib/test/rls.integration.test.ts`):** this suite already gates itself with `const d = enabled ? describe : describe.skip;` (line 22) and builds clients from `RLS_TEST_SUPABASE_URL` / `RLS_TEST_SERVICE_ROLE_KEY` / `RLS_TEST_ANON_KEY`. Read its setup (lines 1-150) and reuse its helpers and naming. Put the anonymous-session setup in a small module-level helper, e.g. `async function anonymousClient(): Promise<{ client: SupabaseClient; userId: string } | null>`. It returns `null` (after a `console.warn`) when anonymous sign-ins are disabled. Prompt 13, the next prompt in this unit, reuses it for the `link_member_by_email` denial test. Add one case inside the same gated describe (or a sibling describe using `d`):
1. A fresh anon-key client calls `auth.signInAnonymously()`. If the error says anonymous sign-ins are disabled, call `it.skip`-style early return with a `console.warn` explaining that the RLS project must have "Allow anonymous sign-ins" on.
2. As that client, `rpc("create_group", { p_name: "purge-test-<stamp>" })` → `anonGroup`. This already creates its `members` and `settings` rows.
3. **Populate it like a real demo** (the seeder in prompt 09 writes car, passengers, gas price, fillups, trips and payments). Insert as service role, the way the suite's `beforeAll` seeds (`:89-146`), and **throw on any insert error** so a bad seed can't make the test pass vacuously:
   - `cars` `{ owner_user_id: anonId, name: "Purge Sedan" }` → `anonCar`
   - `passengers` `{ group_id: anonGroup, name: "Ana", active: true }` → `anonPax`
   - `gas_prices` `{ group_id: anonGroup, effective_date: "2026-05-13", price_per_liter: 65 }` → `anonGas`
   - `trips` `{ group_id: anonGroup, date: "2026-05-13", gas_price_id: anonGas, parking_fee_php: 90, car_id: anonCar, driver_user_id: anonId }` → `anonTrip`
   - `trip_legs` `{ trip_id: anonTrip, group_id: anonGroup, leg: "morning", position: 0, route: "skyway", distance_km: 38 }` → `anonLeg`
   - `trip_leg_riders` `{ trip_leg_id: anonLeg, passenger_id: anonPax, group_id: anonGroup }`
   - `trip_payments` `{ group_id: anonGroup, trip_id: anonTrip, passenger_id: anonPax, amount_php: 100, paid: false }`
   - `fillups` `{ group_id: anonGroup, owner_user_id: anonId, car_id: anonCar, date: "2026-05-13", liters: 30, total_php: 1950, odometer_km: 12345 }`
   - `member_invites` `{ group_id: anonGroup, email: "purge-invite-<stamp>@example.com", role: "passenger", invited_by: anonId }`
4. Make a normal (non-anonymous) user and group the way the suite already does (`mkUser`/`mkGroup` pattern, `:57-87`). In that **normal** group, insert one `trips` row with `driver_user_id: anonId` and `car_id: anonCar` → `crossTrip`. This exercises step 3 of the function (cross-group references).
5. As service role, `rpc("purge_stale_demo_users", { p_max_age: "0 seconds" })` returns no error and a count ≥ 1.
6. Assert, as service role:
   - the anonymous user's group row is gone (`groups` select by id → none);
   - **no residual rows**: for each of `trips`, `trip_legs`, `trip_leg_riders`, `trip_payments`, `passengers`, `gas_prices`, `fillups`, `settings`, `members`, `member_invites`, a `count: "exact", head: true` select `eq("group_id", anonGroup)` returns 0; `cars` `eq("owner_user_id", anonId)` returns 0;
   - `admin.auth.admin.getUserById(anonId)` errors or returns no user;
   - the normal user's group **still exists**, with its `members` and `settings` rows intact;
   - `crossTrip` **still exists** with `driver_user_id` and `car_id` both null.
7. Assert an `authenticated` (anonymous or normal) client calling the RPC gets a permission error.

## Do not
- Edit any existing migration, RLS policy or function.
- Touch real-user data paths: the `where` clause must include `is_anonymous = true`.
- Touch files outside the `files` list.
- Apply the migration to any remote database (ops does that after merge).
- Create or switch branches, commit, or push.

## Done when
```bash
npm run lint
npx tsc --noEmit
npm test        # the RLS suite skips locally without RLS_TEST_* env; it must still be skipped, not failing
grep -n "is_anonymous = true" supabase/migrations/20261221120000_demo_purge.sql
grep -n "revoke execute" supabase/migrations/20261221120000_demo_purge.sql
grep -n "cron.schedule('demo-purge'" supabase/migrations/20261221120000_demo_purge.sql
# trips are deleted before groups, and groups before auth.users:
awk '/delete from public.trips /{t=NR} /delete from public.groups/{g=NR} /delete from auth.users/{u=NR} END{exit !(t && g && u && t<g && g<u)}' supabase/migrations/20261221120000_demo_purge.sql && echo "OK: delete order"
```
- The PR gets the `run-rls-tests` label, and the RLS suite (including the new populated-demo case) passes in CI.
