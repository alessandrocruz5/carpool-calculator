---
type: prompt
plan: "[[2026-12-21-production-hardening]]"
id: 08
unit: SABAY-56
status: done
model: opus
effort: high
depends_on: [06]
parallel_group: C
files:
  create: []
  modify: [lib/supabase/middleware.ts, lib/supabase/middleware.test.ts]
  delete: []
---
# 08 · Middleware: `x-user-anon` header + signed-out OG image

## Task
In `updateSession` (`lib/supabase/middleware.ts`):
1. Forward a server-controlled `x-user-anon: 1` request header when the verified claims say the user is anonymous. Always strip any client-supplied copy.
2. Let signed-out requests to exactly `/opengraph-image` through the login redirect, because link-preview crawlers have no session.

Add tests.

## Context
Repo: `/home/apa/Code/carpool-calculator`. This is the auth-gating middleware for every non-static route. Be surgical.

**Current structure (`lib/supabase/middleware.ts`):**
- `:39-40`: `const { data } = await supabase.auth.getClaims(); const user = data?.claims as { sub?: string } | undefined`
- `:47`: `isPublicLanding = !user && pathname === '/'`
- `:60`: `isApiRoute = pathname.startsWith('/api')`
- `:62-74`: signed-out redirect guard:
  ```ts
  if (!user && !isApiRoute && pathname !== '/' && !pathname.startsWith('/login') && !pathname.startsWith('/auth') && !pathname.startsWith('/legal')) { …redirect to /auth/login }
  ```
- `:185-207`: trusted-header block:
  - `forwardedHeaders.delete('x-user-id' | 'x-user-role' | 'x-member-exists' | 'x-landing')`
  - then `set` only the server-resolved values
  - then rebuild the response and copy cookies

**Changes:**
1. Widen the claims cast to `{ sub?: string; is_anonymous?: boolean }` and derive `const isAnonymous = user?.is_anonymous === true`.
2. In the redirect guard, add `pathname !== '/opengraph-image'` (exact match, next to the `pathname !== '/'` term). Add a short comment saying crawlers fetch the OG image signed-out; the `app/opengraph-image.tsx` route arrives in a later prompt. Don't use a prefix match.
3. In the trusted-header block, add `forwardedHeaders.delete('x-user-anon')` alongside the other deletes, and `if (userId && isAnonymous) forwardedHeaders.set('x-user-anon', '1')`. Extend the comment to mention the header is consumed by the root layout's demo banner.
4. Change nothing else: no new queries, and the redirect, onboarding, `/groups` and `/admin` logic stays as it is.

**Tests (`lib/supabase/middleware.test.ts`):** read the file first. It has helpers (`setSupa({ auth: { userId: … } })`, `makeRequest`, `forwardedHeader`) and describes for the public landing and `/api/health`. Check how the auth mock produces claims and extend the helper minimally if needed (within this test file only) to set `is_anonymous`. Add:
- Signed-in anonymous user on `/` (with group cookie and membership mocked as the existing signed-in cases do) → the forwarded `x-user-anon` is `'1'`.
- Signed-in normal user → no `x-user-anon`, even when the request carries a spoofed `x-user-anon: 1`.
- Signed-out request with a spoofed `x-user-anon: 1` on `/` → stripped.
- Signed-out `GET /opengraph-image` → not a redirect (no `location`).
- Signed-out `/opengraph-imagex` and `/log` → 307 to `/auth/login`.

All existing tests must keep passing.

## Do not
- Edit `middleware.ts` (the root matcher; prompt 03 owns it) or any route.
- Add database lookups or change existing redirects.
- Touch files outside the `files` list.
- Create or switch branches, commit, or push.

## Done when
```bash
npm run lint
npx tsc --noEmit
npm test
npx vitest run lib/supabase/middleware.test.ts
```
