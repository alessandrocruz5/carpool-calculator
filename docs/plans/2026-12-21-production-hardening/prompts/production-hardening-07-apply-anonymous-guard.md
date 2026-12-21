---
type: prompt
plan: "[[2026-12-21-production-hardening]]"
id: 07
unit: SABAY-56
status: todo
model: sonnet
effort: medium
depends_on: [06]
parallel_group: B
files:
  create: []
  modify: [app/api/members/route.ts, app/api/members/route.test.ts, app/api/sheets/export/route.ts, app/api/sheets/export/route.test.ts, app/api/account/change-email/route.ts]
  delete: []
---
# 07 · Apply `rejectAnonymous` to the email and Sheets routes

## Task
Call `rejectAnonymous(supabase)` (added in prompt 06, exported from `@/lib/auth/requireDriver`) in three handlers, right **after** the existing auth/role guard and **before** the rate limiter or any side effect. Add a test per handler where a test file exists.

## Context
Repo: `/home/apa/Code/carpool-calculator`. The guard signature: `rejectAnonymous(supabase): Promise<{ok:true} | {ok:false; response: NextResponse}>`. It returns 403 `{error:"not_available_in_demo"}` for Supabase anonymous (demo) sessions.

**Why each route:**
- `app/api/members/route.ts` `POST` (line 83): invites by email through `admin.auth.admin.inviteUserByEmail`. A demo visitor could make the app send email to arbitrary addresses. The guard currently sits at line 88, `const auth = await requireGroupDriver(supabase, groupId); if (!auth.ok) return auth.response;`, with the rate limit at line 90. Insert between them.
- `app/api/sheets/export/route.ts` `POST` (line 47): writes to the deployment owner's single Google Sheet (`GOOGLE_SHEET_ID`). `requireGroupDriver` is at line 58 and the rate limit at line 61. Insert between them. Leave `GET` (line 43, the availability probe) unguarded.
- `app/api/account/change-email/route.ts` `POST` (line 8): sets an email, which sends a confirmation to an arbitrary address and converts the anonymous user. `requireAuth` is at line 10 and the rate limit at line 19. Insert after the auth check.

Insertion shape (match the surrounding style):
```ts
const demo = await rejectAnonymous(supabase);
if (!demo.ok) return demo.response;
```
Extend the existing `@/lib/auth/requireDriver` import in each file rather than adding a new import line.

**Tests:** read `app/api/members/route.test.ts` and `app/api/sheets/export/route.test.ts` and copy their existing setup (`makeSupabase` from `lib/test/supabase-mock.ts`; check how `AuthState` expresses claims). Add one case each: a driver whose claims include `is_anonymous: true` calls `POST` → 403 `{error:"not_available_in_demo"}`, and no invite/export side effect (assert the admin/invite or sheets mock was not called). Confirm the existing non-anonymous cases still pass unchanged. `change-email` has no test file; don't create one (keep to the file list). Say so in the report.

If `makeSupabase`'s auth mock can't express `is_anonymous`, `vi.mock("@/lib/auth/claims", ...)` in the test to make `isRequestAnonymous` return `true`/`false`. Don't edit `lib/test/supabase-mock.ts`.

## Do not
- Guard any other route (`groups`, `trips`, `push`, `disputes` etc. stay open to demo users by design).
- Change any existing response or ordering besides the inserted guard.
- Touch files outside the `files` list.
- Create or switch branches, commit, or push.

## Done when
```bash
npm run lint
npx tsc --noEmit
npm test
npx vitest run app/api/members app/api/sheets
grep -n "rejectAnonymous" app/api/members/route.ts app/api/sheets/export/route.ts app/api/account/change-email/route.ts
```
