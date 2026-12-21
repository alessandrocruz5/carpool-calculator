-- ============================================================================
-- Demo (Supabase anonymous) sessions may not write members or member_invites.
-- ============================================================================
--
-- Why: 20261221130000_link_member_reject_anonymous.sql stops anonymous callers
-- at the link_member_by_email RPC, but the table policies from
-- 20260522023700_rls_group_scoped.sql:147-169 only check is_group_driver().
-- Every demo visitor owns their group (create_group gives role 'both'), so an
-- anonymous session could still, directly over PostgREST:
--   * insert a member_invites row for any email; claim_member_invite() then
--     pulls that real user into the demo group on their next sign-in;
--   * insert/update members rows in the demo group (given a user's uuid).
-- This adds the same is_anonymous claim check as the RPC guard to the three
-- write policies. Deletes stay as they are (they can only remove rows from
-- the caller's own group). create_group and link_member_by_email are security
-- definer and bypass these policies, so the demo seed path is unaffected.
--
-- Policies are altered in place: same names, roles and commands, with only the
-- anonymous check appended to the existing expressions. auth.jwt() is wrapped in
-- (select …) so it's evaluated once per statement (Supabase advisor
-- auth_rls_initplan; same pattern as 20260525072641_perf_rls_fixes.sql).
--
-- Rollback: a forward migration running the same ALTER POLICY statements with
-- the original expressions (public.is_group_driver(group_id) alone).
-- ============================================================================

alter policy "invites_insert" on public.member_invites
  with check (
    public.is_group_driver(group_id)
    and not coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false)
  );

alter policy "members_insert" on public.members
  with check (
    public.is_group_driver(group_id)
    and not coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false)
  );

alter policy "members_update" on public.members
  using (
    public.is_group_driver(group_id)
    and not coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false)
  )
  with check (
    public.is_group_driver(group_id)
    and not coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false)
  );
