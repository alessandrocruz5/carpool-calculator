---
type: prompt
plan: "[[2026-12-21-production-hardening]]"
id: 02
unit: SABAY-52
status: done
model: opus
effort: high
depends_on: [01]
parallel_group: B
files:
  create: []
  modify: [lib/rate-limit.ts, lib/rate-limit.test.ts]
  delete: []
---
# 02 · Fail-open rate limiter

## Task
Make the Upstash-backed limiter **allow the request** when the store errors (DNS failure, network error, 5xx, bad token), and report the outage through a throttled `log.error`. Success and 429 behaviour must stay identical.

## Context
Repo: `/home/apa/Code/carpool-calculator`.

**Why:** the Upstash DB was deleted. `rl.limit()` now throws `TypeError: fetch failed … ENOTFOUND driving-hornet-137745.upstash.io`, and the throw propagates. Because `enforceRateLimit` sits in front of **24 call sites** (every mutating route plus `/api/auth/magic-link`), every write and magic-link sign-in returns a 500. Decision (plan): fail open. Supabase Auth has its own email/OTP limits and Turnstile covers bots; a dead Redis must never take down the app again.

**`lib/rate-limit.ts` (current):**
- `getRedis()` (lines 29-39) memoizes `new Redis({url, token})` or `null` when env is unset.
- `ratelimiter(key, opts)` (45-67) returns `NOOP_LIMITER` when there's no Redis. Otherwise it builds `new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(requests, window), prefix: \`rl:${key}\`, analytics: false })` and returns `{ limit(identifier) { const r = await rl.limit(identifier); return {success, limit, remaining, reset} } }`.
- `enforceRateLimit(key, identifier, opts)` (110-118) returns `rateLimitedResponse(result)` when `!result.success`, else `null`.
- `__resetRateLimitForTests()` (121-123) resets `cachedRedis`.

**Change:**
1. Wrap the `await rl.limit(identifier)` in `ratelimiter()`'s returned `limit` in `try/catch`. On catch, call `reportLimiterFailure(key, err)` and return `{ success: true, limit: 0, remaining: 0, reset: 0 }` (the same shape as `NOOP_LIMITER`).
2. Add a module-level `let lastFailureLogAt = 0;` and `const FAILURE_LOG_INTERVAL_MS = 5 * 60 * 1000;`.
   - `reportLimiterFailure`: if `Date.now() - lastFailureLogAt >= FAILURE_LOG_INTERVAL_MS`, set the timestamp and call `log.error("rate limiter unavailable; failing open", { key, reason })`, where `reason` is `err instanceof Error ? err.message : String(err)`.
   - Otherwise do nothing, so Sentry isn't flooded during an outage.
   - Import `log` from `@/lib/log`; `log.error` calls `Sentry.captureException`.
3. Reset `lastFailureLogAt = 0` inside `__resetRateLimitForTests()` too.
4. Update the doc comment on `ratelimiter` to say it fails open on store errors.
5. Leave `getIdentifier`, `rateLimitedResponse`, `enforceRateLimit` signatures, the NOOP path and the `Ratelimit` constructor options unchanged.

**Tests (`lib/rate-limit.test.ts`; extend, keep the existing cases):**
- `vi.mock("@upstash/ratelimit", ...)`: give the `Ratelimit` class a mocked `limit` and a static `slidingWindow` returning a stub.
- `vi.mock("@upstash/redis", () => ({ Redis: vi.fn() }))`.
- `vi.mock("@/lib/log", () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))`.
- Set the `UPSTASH_REDIS_REST_URL`/`TOKEN` env vars and call `__resetRateLimitForTests()` in `beforeEach`.

Cases:
- (a) `limit` rejects with `new TypeError("fetch failed")` → `ratelimiter("k").limit("id")` resolves `{success:true,...}` and `enforceRateLimit` resolves `null`.
- (b) Two consecutive failures → `log.error` is called **once**. With `vi.useFakeTimers()` + `vi.setSystemTime(+5 min)`, a third failure logs again.
- (c) `limit` resolves `{success:false, limit:3, remaining:0, reset: Date.now()+60_000}` → `enforceRateLimit` returns a 429 `NextResponse` with a `Retry-After` header (unchanged behaviour).
- (d) Success → `null`.

The existing "no-op fallback" describe (env unset) must still pass.

## Do not
- Touch any of the 24 call sites. The fix lives entirely in `lib/rate-limit.ts`.
- Fail closed, add config flags or env switches, or add dependencies.
- Change the Upstash `Ratelimit` options (prefix, window, analytics).
- Create or switch branches, commit, or push.

## Done when
```bash
npm run lint
npx tsc --noEmit
npm test
npx vitest run lib/rate-limit.test.ts
```
- A throwing store results in the request being allowed and one `log.error` per 5 min.
- The 429 path is byte-identical (same headers).
