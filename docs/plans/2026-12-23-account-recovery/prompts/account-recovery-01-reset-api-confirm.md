---
type: prompt
plan: "[[2026-12-23-account-recovery]]"
id: 01
unit: SABAY-62
status: done
model: opus
effort: high
depends_on: []
parallel_group: A
files:
  create: [app/api/auth/password-reset/route.ts, app/api/auth/password-reset/route.test.ts]
  modify: [lib/auth/resolvePostConfirmRedirect.ts, app/auth/confirm/route.ts, app/auth/confirm/route.test.ts]
  delete: []
---
# 01 · Reset API + `/auth/confirm` recovery routing

## Task
1. Export `RESET_PASSWORD_PATH = "/auth/reset-password"` from `lib/auth/resolvePostConfirmRedirect.ts`. This is additive: don't change `isSafeRedirect` or `resolvePostConfirmRedirect`.
2. Create `POST /api/auth/password-reset` (`app/api/auth/password-reset/route.ts`). It sends Supabase's password-recovery email and is enumeration-safe. Add `route.test.ts` next to it.
3. Teach `GET /auth/confirm` (`app/auth/confirm/route.ts`) to recognise a recovery link. On success it always redirects to `RESET_PASSWORD_PATH`, bypassing `resolvePostConfirmRedirect`. On failure it adds `flow=recovery` to the `/auth/error` redirect. Extend `app/auth/confirm/route.test.ts`.

Nothing else. The reset page itself (prompt 02) and the login UI (prompt 03) are separate prompts.

## Context
Repo: `/home/apa/Code/carpool-calculator`. Next.js 14 App Router, TypeScript strict, Supabase via `@supabase/ssr` (auth-js **2.106.2**), Vitest (`environment: "node"`; `server-only` and `next/headers` are shimmed). Import alias `@/*` → repo root. API routes return `NextResponse.json({ error }, { status })` on failure.

### 1. The new route mirrors `app/api/auth/magic-link/route.ts` (read it first, it's 60 lines)
Copy its structure exactly: body parse with `.catch(() => ({}))`, `trim().toLowerCase()`, the same email regex `/^[^@\s]+@[^@\s]+\.[^@\s]+$/` → `400 { error: "invalid email" }`, `enforceRateLimit` before Supabase, `await createClient()` from `@/lib/supabase/server`, `resolveSiteUrl(req)` from `@/lib/auth/siteUrl`, `log` from `@/lib/log`, `export const dynamic = "force-dynamic"`. Match its comment density. Explain *why* briefly, the way that file does.

Differences, all required:
- Rate limit: `enforceRateLimit("auth-password-reset", \`email:${email}\`, { requests: 3, window: "1 h" })`. Signature: `enforceRateLimit(key: string, identifier: string, opts): Promise<NextResponse | null>` (`lib/rate-limit.ts:136`). Return the response when it's non-null.
- Call: `supabase.auth.resetPasswordForEmail(email, { redirectTo, captchaToken: body.captchaToken })`, where
  `redirectTo = \`${resolveSiteUrl(req)}/auth/confirm?next=${encodeURIComponent(RESET_PASSWORD_PATH)}\``.
  In PKCE mode (the default for `@supabase/ssr`) auth-js stores the code verifier with a `/recovery` suffix in the cookie set on this response. `next` is there so `/auth/confirm` knows the intent even when the exchange fails.
- **Enumeration safety.** GoTrue answers 200 for unknown emails and sends nothing. Every upstream 429 (`over_email_send_rate_limit`) fires only for an existing account, because GoTrue sends nothing for an unknown address. That covers the per-user send cooldown and the project-wide "emails per hour" cap, so surfacing either would leak existence. When `(error as { status?: number }).status === 429`, always return `NextResponse.json({ ok: true })`. Pick the log level by cause (audit 2026-12-23), because only `log.error` reaches Sentry (`lib/log.ts:75-78`):
  - The message matches `/for security purposes/i` (the per-user cooldown, which is expected and harmless): `log.warn("password reset throttled upstream", { reason: error.message, status: 429 })`.
  - Any other 429, most likely the project-wide email cap: `log.error("password reset throttled upstream", { reason: error.message, status: 429 })`. While the cap holds, every reset reports "sent" and nothing goes out, so this has to page. Add a one-line comment saying so.
- Any other upstream 4xx (for example a CAPTCHA rejection): forward that status with `{ error: error.message }`, plus `log.warn("password reset rejected upstream", { reason, status })`. No status, or a 5xx: return 500 with `{ error: error.message }`, plus `log.error("password reset send failed", { reason, status })`.
- On success: `log.info("password reset sent", { redirectTo })` → `NextResponse.json({ ok: true })`.
- **Never log the email address**, the captcha token or anything from the request body except what's listed above.
- Do **not** call `rejectAnonymous` or any auth guard. It's a public, signed-out route like `/api/auth/magic-link`. The middleware already lets every `/api/*` through signed-out (`lib/supabase/middleware.ts:50-61`), so no middleware change is needed.

### 2. Tests for the new route: mirror `app/api/auth/magic-link/route.test.ts`
Use the same mocking pattern: `vi.mock("@/lib/supabase/server")` returning `supaState.client`, `makeSupabase` from `@/lib/test/supabase-mock` as the base client with `auth.resetPasswordForEmail` replaced by a `vi.fn`, and `vi.mock("@/lib/rate-limit", () => ({ enforceRateLimit: vi.fn(async () => rlState.limited) }))`. **Also** mock `@/lib/log` (`{ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }`) so you can assert on it. Cases:
1. An invalid email → 400, and `resetPasswordForEmail` is not called.
2. The email is lowercased and trimmed. The first arg is `"ana@example.com"` for input `" Ana@Example.com "`, and `captchaToken` is passed through untouched.
3. `redirectTo` parses to pathname `/auth/confirm`, and `new URL(redirectTo).searchParams.get("next") === "/auth/reset-password"`.
4. With no token sent, `captchaToken` is `undefined`.
5. The app limiter returns 429 → the response is 429 and Supabase isn't called. Assert `enforceRateLimit` was called with `("auth-password-reset", "email:ana@example.com", { requests: 3, window: "1 h" })`.
6. Upstream `{ message: "For security purposes, you can only request this after 60 seconds.", status: 429 }` → **200 `{ ok: true }`**, `log.warn` was called, and `log.error` was **not**.
7. Upstream 400 (`"captcha protection: invalid token"`) → 400 with that error string.
8. An upstream error with no status → 500, and `log.error` was called.
9. Success → 200 `{ ok: true }`.
10. No log call (info/warn/error) contains the email address. `JSON.stringify` all mock calls and assert `not.toContain("ana@example.com")`.
11. Upstream `{ message: "email rate limit exceeded", status: 429 }` (the project-wide cap) → still **200 `{ ok: true }`**, and `log.error` was called with `"password reset throttled upstream"`.

### 3. `/auth/confirm` changes (`app/auth/confirm/route.ts`, 152 lines; read it fully first)
The current shape: `GET` reads `code`, `token_hash`, `type`, and `next` (`?? "/"`). An upstream error param → `errorRedirect`. `code` → `exchangeCodeForSession(code)`, and on error → classify, `logFailure`, `errorRedirect`. `token_hash && type` → `verifyOtp({ type, token_hash })`, the same on error. When confirmed: `await supabase.rpc("claim_member_invite")`, `getUser()`, then `resolvePostConfirmRedirect({ supabase, userId, next })` → redirect. No grant → `logFailure("incomplete")` → `errorRedirect`.

**Why it must change:** `resolvePostConfirmRedirect` sends 0-membership users to `/onboarding` and ignores `next` (`lib/auth/resolvePostConfirmRedirect.ts:54-56`). A recovering user with no group would never reach the reset page.

Required edits, keeping all existing behaviour for non-recovery links:
- Import `RESET_PASSWORD_PATH` alongside `resolvePostConfirmRedirect`.
- Right after reading params: `const recoveryHint = type === "recovery" || next === RESET_PASSWORD_PATH;` Comment that this is known *before* verification, so failures can be routed to recovery copy. On the `code` path the type is otherwise only learned from a successful exchange.
- `errorRedirect(request, code, recovery: boolean)`: when `recovery` is true, also `url.searchParams.set("flow", "recovery")`. Pass `recoveryHint` from **every** call site: the upstream error param, `exchange_code`, `verify_otp` and `no_grant`.
- `code` path: change to `const { data, error } = await supabase.auth.exchangeCodeForSession(code);`. When there's no error, record the recovery flag with this exact narrow cast:
  ```ts
  // auth-js returns `redirectType` at runtime (GoTrueClient.js:1495) but its
  // d.ts types the data as { user, session } only, so read it through a cast.
  redirectedRecovery =
    (data as { redirectType?: string | null } | null)?.redirectType === "recovery";
  ```
  **Don't write a bare `data?.redirectType`:** it fails `npx tsc --noEmit` with TS2339 (`exchangeCodeForSession` returns `AuthTokenResponse`, `lib/types.d.ts:210-213`). Don't use `any`, `@ts-ignore` or `@ts-expect-error` either. Keep the optional chaining, because the existing test mock returns `{ error }` with no `data`. auth-js 2.106.2 returns `redirectType: "recovery"` when the stored verifier came from `resetPasswordForEmail` (`node_modules/@supabase/auth-js/dist/module/GoTrueClient.js:1465-1495`).
- When confirmed: keep `claim_member_invite` first (it's idempotent and the order is unchanged). Then, if `recoveryHint || redirectedRecovery`, `return NextResponse.redirect(new URL(RESET_PASSWORD_PATH, request.url))` without calling `resolvePostConfirmRedirect`. Otherwise run the existing logic untouched. Add a short comment: honouring `next === RESET_PASSWORD_PATH` on a non-recovery link only lands a signed-in user on a set-password page, the same as `/account`, so it isn't an escalation.
- Don't log `code`/`token_hash` (the existing rule). You may add `recovery: recoveryHint` to the existing `logFailure` meta objects, but it isn't required.

### 4. `/auth/confirm` tests (`app/auth/confirm/route.test.ts`, 14 existing tests; read it fully)
- Extend the mocked `exchangeCodeForSession` to resolve `{ data: { redirectType: state.redirectType }, error: state.exchange }`, with `state.redirectType: string | null` defaulting to `null` in `beforeEach`. All 14 existing tests must pass unchanged otherwise.
- Add a helper that reads the `flow` param from the location (alongside `errorCode`).
- New cases:
  1. `?code=abc` with `state.redirectType = "recovery"` → location pathname `/auth/reset-password`.
  2. The same with `state.memberships = []` → still `/auth/reset-password`, **not** `/onboarding`.
  3. `?token_hash=h&type=recovery` → `verifyOtp` called with `{ type: "recovery", token_hash: "h" }` → `/auth/reset-password`.
  4. `?code=abc&next=%2Fauth%2Freset-password` with `redirectType` null → `/auth/reset-password`.
  5. A recovery failure on the token_hash path: `state.verify = { message: "Token has expired or is invalid" }`, `?token_hash=h&type=recovery` → `error=expired` and `flow=recovery`.
  6. A recovery failure on the code path: the missing-verifier error with `?code=abc&next=%2Fauth%2Freset-password` → `error=wrong_browser` and `flow=recovery`.
  7. `?next=%2Fauth%2Freset-password` with no grant → `error=incomplete` and `flow=recovery`.
  8. Non-recovery failures carry no flow: the existing expired-code case → `flow` is `null`.
  9. A normal magic link is unaffected: `?token_hash=h&type=magiclink` → pathname `/`.
  10. An upstream error on a recovery link. This is the most common real failure with the default `{{ .ConfirmationURL }}` template: GoTrue redirects back to `redirect_to`, keeps `next`, and appends the error. `?error=access_denied&error_description=Email+link+is+invalid+or+has+expired&next=%2Fauth%2Freset-password` → `error=expired` and `flow=recovery`, and `exchangeCodeForSession` is not called.

### Conventions / constraints
- Minimal diff. Don't refactor `classifyError`, `classifyUpstream`, `logFailure` or the comments you aren't changing.
- `server-only` isn't used in these route files today. Don't add it.
- Never create, switch or rename git branches. Don't commit or push (build-unit owns that).

## Do not
- Touch files outside the `files` list. If you must, stop and report why.
- Add dependencies, abstractions or config that aren't listed here.
- Change `lib/supabase/middleware.ts`, `resolvePostConfirmRedirect`'s logic, or the magic-link route.
- Create or switch branches, commit, or push.

## Done when
```bash
npx vitest run app/api/auth/password-reset/route.test.ts app/auth/confirm/route.test.ts
npm run lint
npx tsc --noEmit
npm test
```
- All 14 pre-existing `/auth/confirm` tests pass, and only the mock's return shape was extended.
- `grep -n "RESET_PASSWORD_PATH" lib/auth/resolvePostConfirmRedirect.ts app/auth/confirm/route.ts app/api/auth/password-reset/route.ts` shows one export and two imports.
- `grep -nE "@ts-(ignore|expect-error)|as any" app/auth/confirm/route.ts app/api/auth/password-reset/route.ts` prints nothing.
- 11 password-reset route tests and 14 + 10 confirm tests pass.
