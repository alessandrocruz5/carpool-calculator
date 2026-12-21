---
type: prompt
plan: "[[2026-12-21-production-hardening]]"
id: 13
unit: SABAY-54
status: todo
model: opus
effort: high
depends_on: [04]
parallel_group: B
files:
  create: [supabase/migrations/20261221130000_link_member_reject_anonymous.sql]
  modify: [lib/test/rls.integration.test.ts]
  delete: []
---
# 13 · Forward migration: `link_member_by_email` rejects anonymous callers

## Task
Add a **new, forward-only** migration that redefines `public.link_member_by_email(uuid, text, text)` with an anonymous-caller guard as its first statement. Everything else in the function stays byte-identical to its latest definition. Extend the RLS integration suite to prove that:
- an anonymous session calling the RPC **directly over PostgREST** is denied and leaves no rows behind;
- a normal driver can still invite.

## Context
Repo: `/home/apa/Code/carpool-calculator`. Migrations in `supabase/migrations/` are applied in filename order and are append-only. **Never edit a historical migration.** This includes `20260620120000_invite_case_insensitive_self_heal.sql`, which you copy *from*, not edit. Prompt 04 (same unit, runs before this one) adds `20261221120000_demo_purge.sql` and an anonymous-session case to the RLS suite. This migration must sort after it.

**Why:** the demo signs visitors in with Supabase **anonymous sign-in**. Its JWT has `is_anonymous: true` and role `authenticated`. Each demo visitor owns a group (`create_group` gives role `both`), so `is_group_driver()` passes. The route guard in prompt 07 blocks `POST /api/members` for anonymous users, but the publishable key plus the visitor's own session can call `rpc/link_member_by_email` **directly**, bypassing the route. Today that lets a demo visitor:
- add any existing real user (looked up by email) into the demo group;
- create `member_invites` and "Pending invite" passenger rows.

No email is sent (that only happens in the route), but it's an annoyance and enumeration vector. The defence belongs in the database.

**Latest definition to copy:** `supabase/migrations/20260620120000_invite_case_insensitive_self_heal.sql`, lines 44-133:
- the `create or replace function public.link_member_by_email(p_group_id uuid, p_email text, p_role text) returns void language plpgsql security definer set search_path = public, auth as $$ … $$;` block;
- the two grant lines after it.

Verify that no later migration redefines it: `grep -ln "function public.link_member_by_email" supabase/migrations/*` should list `20260620120000…` as the newest. If a newer one exists, copy from that instead and say so in the report.

**New migration `20261221130000_link_member_reject_anonymous.sql`:**
1. A header comment covering: why (direct-RPC bypass by demo/anonymous sessions); that the body is otherwise identical to `20260620120000_invite_case_insensitive_self_heal.sql`; and the rollback, which is a forward migration re-applying that file's definition.
2. The full `create or replace function` copied verbatim, with one addition as the **first statement after `begin`**, before the driver check:
   ```sql
   -- Demo (Supabase anonymous) sessions may never invite or link members, even
   -- by calling this RPC directly over PostgREST (the API route also refuses).
   if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
     raise exception 'forbidden: not available in demo'
       using errcode = '42501';
   end if;
   ```
   This is Supabase's documented `is_anonymous` claim check, the same source of truth as the app's `isRequestAnonymous`. `auth.jwt()` reads the request claims and is valid inside `security definer`. Keep `set search_path = public, auth` unchanged.
3. Re-assert the grants exactly as before:
   ```sql
   grant   execute on function public.link_member_by_email(uuid, text, text) to authenticated;
   revoke  execute on function public.link_member_by_email(uuid, text, text) from anon;
   ```
   Also add `revoke execute … from public;` to match `20260525060401_security_revoke_public_execute.sql:22`.

Don't change the signature, return type, volatility, other statements, error messages or comments inside the body.

**Integration tests (`lib/test/rls.integration.test.ts`):** the suite is gated by `const d = enabled ? describe : describe.skip;` (line 22). It seeds through an admin client (`mkUser`, `mkGroup` in `beforeAll`, `:50-100`) and signs in with `signedInAs(email, password)` (`:37-47`). Prompt 04 adds an anonymous-session helper or pattern, including the "anonymous sign-ins disabled → warn and return early" handling. **Reuse it**; don't duplicate it. Add a sibling describe (using `d`), `"link_member_by_email rejects anonymous callers"`:

1. **Direct-RPC denial, invite branch.**
   - An anonymous session (`signInAnonymously()` on an anon-key client) calls `rpc("create_group", { p_name: "anon-invite-<stamp>" })` and gets `anonGroup`.
   - It then calls `rpc("link_member_by_email", { p_group_id: anonGroup, p_email: "rls-anon-target-<stamp>@example.com", p_role: "passenger" })`.
   - Expect `error` to be truthy, `error.code === "42501"` and `error.message` to match `/not available in demo/`.
   - As admin, assert 0 `member_invites` rows for `anonGroup` and 0 `passengers` rows for `anonGroup` with `name = 'Pending invite'`.
2. **Direct-RPC denial, existing-user branch.** The same anonymous client calls the RPC with `p_email: ctx.userA.email`. Expect the same 42501 error, and as admin assert there's no `members` row `(anonGroup, ctx.userA.id)`.
3. **Regression: a normal driver still invites.**
   - `signedInAs(ctx.userA.email, ctx.userA.password)` calls the RPC on `ctx.groupA` with a fresh `rls-invite-ok-<stamp>@example.com` and role `passenger`.
   - Expect `error` to be null, and as admin, exactly one `member_invites` row for that email in `groupA`.
   - Clean it up afterwards (delete that invite and its placeholder passenger) so other cases are unaffected.
4. Clean up the anonymous user's group and user afterwards by calling `rpc("purge_stale_demo_users", { p_max_age: "0 seconds" })` as admin (prompt 04 created it). Don't delete the group directly: `group_id` FKs on `members`, `settings`, `passengers` and the trip tables don't cascade, so a bare `delete from groups` fails.

## Do not
- Edit `20260620120000_invite_case_insensitive_self_heal.sql` or any other existing migration.
- Change `app/api/members/route.ts` or its unit tests. They mock the RPC and are unaffected; the route-level guard is prompt 07.
- Touch files outside the `files` list.
- Apply the migration to any remote database (ops does that after merge).
- Create or switch branches, commit, or push.

## Done when
```bash
npm run lint
npx tsc --noEmit
npm test        # RLS suite still skips locally without RLS_TEST_* env
git diff --name-only -- supabase/migrations | grep -v '20261221' && echo "FAIL: historical migration touched" || echo "OK"
# Body is unchanged apart from the guard: diff the function bodies
diff <(sed -n '/create or replace function public.link_member_by_email/,/^\$\$;/p' supabase/migrations/20260620120000_invite_case_insensitive_self_heal.sql) \
     <(sed -n '/create or replace function public.link_member_by_email/,/^\$\$;/p' supabase/migrations/20261221130000_link_member_reject_anonymous.sql)
# → the only differences are the added guard lines
grep -n "is_anonymous" supabase/migrations/20261221130000_link_member_reject_anonymous.sql
```
- The PR carries the `run-rls-tests` label, and all three new cases pass in CI against the RLS project (with "Allow anonymous sign-ins" enabled there).
