---
type: prompt
plan: "[[2026-12-21-production-hardening]]"
id: 06
unit: SABAY-56
status: done
model: sonnet
effort: high
depends_on: []
parallel_group: A
files:
  create: [lib/auth/requireDriver.test.ts]
  modify: [lib/auth/claims.ts, lib/auth/requireDriver.ts]
  delete: []
---
# 06 · `rejectAnonymous` guard

## Task
Add a request-memoized `isRequestAnonymous(supabase)` to `lib/auth/claims.ts` and a `rejectAnonymous(supabase)` route guard to `lib/auth/requireDriver.ts`. Add unit tests. Do not apply the guard anywhere yet (prompt 07 does that).

## Context
Repo: `/home/apa/Code/carpool-calculator`. Server-only modules start with `import "server-only"`.

**Why:** the upcoming demo signs visitors in with Supabase **anonymous sign-in**. Those sessions are normal `authenticated` users whose JWT carries `is_anonymous: true`. Group RLS already isolates them, but a few routes send email or write outside the app (invites, email change, Google Sheets export), and anonymous users must be refused there.

**`lib/auth/claims.ts` (current, lines 1-29):**
- Defines a `cache` wrapper: `React.cache`, with an identity fallback in tests.
- Exports `getRequestUserId = cache(async (supabase) => { const { data } = await supabase.auth.getClaims(); return (data?.claims as {sub?: string}|undefined)?.sub ?? null; })`.

Add a sibling that follows exactly the same pattern:
```ts
/** True only when the verified JWT says this is a Supabase anonymous user. */
export const isRequestAnonymous = cache(
  async (supabase: SupabaseClient): Promise<boolean> => {
    const { data } = await supabase.auth.getClaims();
    return (data?.claims as { is_anonymous?: boolean } | undefined)?.is_anonymous === true;
  }
);
```
Leave `getRequestUserId` untouched.

**`lib/auth/requireDriver.ts` (current):**
- Exports `GroupAuthCheck`, `UserCheck`, `SimpleAuth`.
- Private `unauthorized()` returns `{ ok:false, response: NextResponse.json({ error: "unauthorized" }, { status: 401 }) }`.
- Exports `requireAuth`, `requireUser`, `requireGroupMember`, `requireGroupDriver`.

Add:
```ts
export type AnonymousCheck = { ok: true } | { ok: false; response: NextResponse };

/**
 * Refuse Supabase anonymous (demo) sessions on routes that send email or write
 * outside the app. Call AFTER the route's auth/role guard; it does not check
 * authentication itself (no claims → ok, the other guard owns that).
 */
export async function rejectAnonymous(supabase: SupabaseClient): Promise<AnonymousCheck> {
  if (await isRequestAnonymous(supabase)) {
    return { ok: false, response: NextResponse.json({ error: "not_available_in_demo" }, { status: 403 }) };
  }
  return { ok: true };
}
```

**Tests (`lib/auth/requireDriver.test.ts`, new):** build a minimal fake `{ auth: { getClaims: vi.fn() } }` cast to `SupabaseClient`, or use `makeSupabase` from `lib/test/supabase-mock.ts` if its `AuthState` supports claims (read it first).
- claims `{ sub: "u1", is_anonymous: true }` → `{ok:false}`, `response.status === 403`, JSON `{error:"not_available_in_demo"}`.
- claims `{ sub: "u1", is_anonymous: false }` → `{ok:true}`.
- claims `{ sub: "u1" }` → `{ok:true}`.
- `data: null` → `{ok:true}`.

## Do not
- Apply the guard to any route (prompt 07).
- Change existing guard behaviour or signatures.
- Touch files outside the `files` list.
- Create or switch branches, commit, or push.

## Done when
```bash
npm run lint
npx tsc --noEmit
npm test
npx vitest run lib/auth/requireDriver.test.ts
```
