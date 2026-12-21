---
type: prompt
plan: "[[2026-12-21-production-hardening]]"
id: 01
unit: SABAY-52
status: done
model: opus
effort: high
depends_on: []
parallel_group: A
files:
  create: [lib/supabase/admin.test.ts, app/api/health/route.test.ts]
  modify: [lib/supabase/admin.ts, app/api/health/route.ts]
  delete: []
---
# 01 · Admin-key fallback + loud health failures

## Task
1. Make `createAdminClient()` accept the service key under either env name, preferring `SUPABASE_SECRET_KEY`.
2. Make `/api/health` log failures at `error` level (which pages through Sentry) without changing its HTTP contract.
3. Add tests for both.

## Context
Repo: `/home/apa/Code/carpool-calculator` (Next.js 14 App Router, TS strict, Vitest). Import alias `@/*` points to the repo root.

**Why:** production Vercel stores the Supabase service key as `SUPABASE_SECRET_KEY` (the 2025 `sb_secret_…` naming, also used in `.env.local`). The code reads only `SUPABASE_SERVICE_ROLE_KEY`, so `createAdminClient()` throws in prod. `/api/health` catches that and returns 503 silently. The daily keep-alive cron therefore never touched the DB, and the Supabase free-tier project paused. Eight server surfaces use the admin client.

**`lib/supabase/admin.ts` (current, lines 39-50):**
```ts
export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY not configured");
  }
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
```
Change only the key line to `process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY`, and make the error message name both. Keep `import "server-only"` and the doc comment. Treat an empty string as missing (use `||` rather than `??` so `""` falls through).

**`app/api/health/route.ts` (current):** `GET` builds the admin client in a `try`, runs `supabase.from("settings").select("group_id").limit(1).abortSignal(...)` with a 5 s abort, and returns:
- 200 `{status:"ok", db:"ok", timestamp}` on success
- 503 `{status:"degraded", db:"error"}` on a query error
- 503 `{status:"degraded", db:"error"}` from the `catch`

Keep these exact bodies and status codes; external monitors depend on them. Add, using `import { log } from "@/lib/log"` (`log.error(msg, meta)` also calls `Sentry.captureException`):
- On the query `error` branch: `log.error("health: db ping failed", { reason: error.message, code: (error as {code?:string}).code })`.
- In the `catch`: if the error message contains `not configured`, `log.error("health: admin client misconfigured", { reason })`. Otherwise `log.error("health: db ping threw", { reason })`, where `reason` is the message of an `Error` or `String(e)`. Never log key values.

**Tests:** Vitest. `server-only` and `next/headers` are already shimmed (`vitest.config.ts`, `lib/test/`).
- `lib/supabase/admin.test.ts`:
  - `vi.mock("@supabase/supabase-js", () => ({ createClient: vi.fn(() => ({})) }))`.
  - Cases: only `SUPABASE_SECRET_KEY` set → `createClient` is called with it; only `SUPABASE_SERVICE_ROLE_KEY` set → called with it; both set → the `SUPABASE_SECRET_KEY` value wins; neither (or empty strings) → throws with a message containing both names.
  - Save and restore `process.env` in `beforeEach`/`afterEach`.
- `app/api/health/route.test.ts`:
  - `vi.mock("@/lib/supabase/admin")` and `vi.mock("@/lib/log", () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))`.
  - Build a fake chain `from().select().limit().abortSignal()` resolving to `{ error: null }` / `{ error: { message: "x" } }`.
  - Cases:
    - success → 200 body `{status:"ok", db:"ok"}` plus `timestamp`;
    - query error → 503 exact body plus `log.error` called with `"health: db ping failed"`;
    - `createAdminClient` throws `Error("… not configured")` → 503 plus `log.error` with `"health: admin client misconfigured"`.
  - Copy the route-test style from `app/api/groups/route.test.ts`.

## Do not
- Touch files outside the `files` list (e.g. `.env.example` and docs are prompt 12).
- Rename or remove support for `SUPABASE_SERVICE_ROLE_KEY` (the RLS CI and older envs still use it).
- Change any `createAdminClient` caller.
- Create or switch branches, commit, or push.

## Done when
```bash
npm run lint
npx tsc --noEmit
npm test
npx vitest run lib/supabase/admin.test.ts app/api/health/route.test.ts
```
- With only `SUPABASE_SECRET_KEY` set, `createAdminClient()` returns a client.
- Every 503 path of `/api/health` calls `log.error` exactly once.
