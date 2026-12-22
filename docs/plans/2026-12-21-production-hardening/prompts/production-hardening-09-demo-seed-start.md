---
type: prompt
plan: "[[2026-12-21-production-hardening]]"
id: 09
unit: SABAY-57
status: done
model: opus
effort: high
depends_on: [05, 06]
parallel_group: A
files:
  create: [lib/demo/seed.ts, app/api/demo/start/route.ts, app/api/demo/start/route.test.ts]
  modify: []
  delete: []
---
# 09 · Demo seed + `POST /api/demo/start`

## Task
Create the server endpoint that turns a signed-out portfolio visitor into a Supabase **anonymous** user with a private, realistic, pre-seeded carpool. Create the seeding module it uses, and route tests.

## Context
Repo: `/home/apa/Code/carpool-calculator`. Conventions:
- Routes are thin and `export const dynamic = "force-dynamic"`.
- On failure they return `NextResponse.json({ error }, { status })`.
- Server-only modules start with `import "server-only"`.
- Money is PHP, rounded by `lib/calc.ts` (don't touch calc).
- Keep PII out of logs (`lib/log.ts`; `log.error` also pages Sentry).

**Dependencies already merged (earlier units):**
- `persistTrip(supabase, groupId, body: StoredTrip, opts?: { enforceRetroWindow?: boolean })` in `lib/trips/persistTrip.ts` returns `{ok:true,id,date} | {ok:false,status,error}`. This is the real trips write path (snapshot, legs, riders, `calcDay`, `trip_payments`). Pass `{ enforceRetroWindow: false }` for past-dated seed trips.
- `isRequestAnonymous(supabase)` in `lib/auth/claims.ts` and `getRequestUserId(supabase)`.
- `public.purge_stale_demo_users()` (pg_cron, hourly) deletes anonymous users older than 24 h along with their groups. Orphans are acceptable.

**Patterns to copy:**
- `app/api/auth/magic-link/route.ts:9-59`: server client `createClient()` from `@/lib/supabase/server`, `captchaToken` passthrough, forwarding upstream 4xx, logging the upstream reason without PII.
- `app/api/groups/switch/route.ts:36-43`: the active-group cookie. Use `GROUP_COOKIE` from `@/lib/group` (value `"carpool-group"`), with `{ httpOnly: true, sameSite: "lax", path: "/", maxAge: 60*60*24*365 }`.
- `app/api/groups/route.ts:54`: `supabase.rpc("create_group", { p_name })` returns the uuid. The RPC also inserts a `members` row (role `both`) and a default `settings` row.
- Rate limit: `enforceRateLimit("demo:start", getIdentifier(req), { requests: 5, window: "1 h" })` from `@/lib/rate-limit` (fails open).

**Row shapes (`lib/supabase/types.ts`):**
- `profiles(user_id, display_name, first_name, last_name)`. The row is auto-created by the `on_auth_user_created` trigger; update it.
- `cars(id, owner_user_id, name, fuel_efficiency_kml, tank_size_liters, max_passengers)`. Check whether `cars` also has `group_id` (grep migrations `multitenancy_columns`) and set it if so.
- `passengers(id, group_id, name, active)`.
- `gas_prices(group_id, effective_date, price_per_liter, station_name)`.
- `fillups(group_id, car_id, owner_user_id, date, liters, total_php, odometer_km)`.
- `trip_payments` rows are produced by `persistTrip`. To mark some paid afterwards, update `paid=true, paid_at` by `trip_id` (check the columns in `20260621120000_trip_payment_claim.sql`).
- `StoredTrip` (`lib/store/trips.ts:17`): `{ id, date, gasPrice, parkingFee, carId?, driverUserId?, legs: LegState[], notes? }`. `LegState`: `{ route: "skyway"|"slex" (check the Route type), passengerIds: string[], distanceKm: number, extraKmByRider?, tollPhp? }`. Parking applies to the first leg only.

### 1. `lib/demo/seed.ts`
```ts
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
export const DEMO_GROUP_NAME = "Demo carpool";
export async function seedDemoGroup(client: SupabaseClient, userId: string, today = new Date()): Promise<{ groupId: string }>
```
It throws an `Error` with a short stage label (`"seed:create_group"`, `"seed:cars"`, …) on any Supabase error. Steps, all run as the demo user through RLS:
1. Update the profile: `first_name "Demo"`, `last_name "Visitor"`, `display_name "Demo Visitor"`, so the name prompt doesn't block.
2. `create_group(DEMO_GROUP_NAME)` → `groupId`.
3. One car `"Demo Sedan"`, `fuel_efficiency_kml 12.5`, `tank_size_liters 45`, `max_passengers 4`.
4. Three passengers: `"Ana"`, `"Ben"`, `"Carla"`.
5. A gas price 14 days before `today`, ₱62.50/L, station `"Demo Station"`.
6. Three fillups over the past 4 weeks with plausible odometer/liters, so the rolling mileage is around 12 km/L.
7. About 8 trips on the last 8 weekdays before `today` (Manila calendar; use the existing date helpers in `lib/retro.ts` or `lib/` if one formats `YYYY-MM-DD` in Asia/Manila, else `toISOString().slice(0,10)` on a Manila-shifted date).
   - Each trip has a morning leg (distance about 38 km, route `"skyway"`) and an evening leg (`"slex"`).
   - Rider sets vary (1, 2 and 3 riders), with one evening leg having a passenger absent.
   - Set `carId` and `driverUserId = userId`, `parkingFee` around 150 on some days, and `id: crypto.randomUUID()` if the type needs it.
   - Call `persistTrip(client, groupId, trip, { enforceRetroWindow: false })` sequentially. On `ok:false`, throw `seed:trip:<status>:<error>`.
8. Mark the payments of the oldest ~4 trips `paid = true`.

Keep the fixture data as typed constants at the top of the file, so it reads as a showcase of the domain.

### 2. `app/api/demo/start/route.ts`, `POST(req)`
1. `const supabase = await createClient();`
2. If a user is already signed in (`getRequestUserId`):
   - if `isRequestAnonymous` and they have a `members` row → refresh the group cookie for their first group and return 200 `{ok:true}`;
   - if anonymous with no group → continue to seeding (step 5) using the existing session;
   - else → 409 `{error:"already_signed_in"}`.
3. Rate limit (above). Return the 429 when limited.
4. Parse `{ captchaToken?: string }` (tolerate a bad JSON body as `{}`). Call `supabase.auth.signInAnonymously({ options: { captchaToken } })`. On error: `log.warn("demo sign-in rejected", { reason: error.message, status })` and return 503 `{error:"demo_unavailable"}` (covers the anonymous toggle being off and a CAPTCHA rejection). The SSR server client writes the session cookies onto this response through `next/headers` cookies, as magic-link does.
5. Build a **separate** seeding client so seeding doesn't depend on the SSR cookie store re-reading cookies written in the same request:
   ```ts
   createSupabaseJsClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
     global: { headers: { Authorization: `Bearer ${session.access_token}` } },
     auth: { persistSession: false, autoRefreshToken: false },
   })
   ```
   using `createClient` from `@supabase/supabase-js` (aliased). For the existing-anonymous-session branch, get the token from `supabase.auth.getSession()`. Never use the admin/service-role client here.
6. `const { groupId } = await seedDemoGroup(seedClient, userId)` inside `try`. On throw: `log.error("demo seed failed", { stage: err.message })`, `await supabase.auth.signOut()` (best-effort, in try/catch), and return 500 `{error:"demo_seed_failed"}`.
7. Success: `const res = NextResponse.json({ ok: true }); res.cookies.set(GROUP_COOKIE, groupId, {...}); log.info("demo started"); return res;`.

   Confirm that cookies set through `next/headers` by the Supabase server client are also present when you return a fresh `NextResponse`. Magic-link returns a fresh `NextResponse.json` the same way, which proves the pattern.

### 3. Tests: `app/api/demo/start/route.test.ts`
Copy the setup from `app/api/auth/magic-link/route.test.ts`. Mock:
- `@/lib/supabase/server` (with `auth.signInAnonymously`, `getSession`, `signOut`, `from`);
- `@supabase/supabase-js` `createClient`;
- `@/lib/demo/seed` (`seedDemoGroup`);
- `@/lib/auth/claims`;
- `@/lib/rate-limit` (`enforceRateLimit` → `null` or a 429 response);
- `@/lib/log`.

Cases:
- Signed out → `signInAnonymously` called with `{ options: { captchaToken: "tok" } }`, then `seedDemoGroup` called with the bearer client and user id; 200 `{ok:true}`; `set-cookie` contains `carpool-group=<groupId>`.
- `signInAnonymously` returns an error → 503 `{error:"demo_unavailable"}`, seed not called.
- Seed throws → 500 `{error:"demo_seed_failed"}`, `signOut` called, `log.error` called.
- Signed-in non-anonymous → 409 `{error:"already_signed_in"}`, no sign-in.
- Signed-in anonymous with an existing membership → 200, no seed.
- Rate limited → 429 passthrough.

## Do not
- Use `createAdminClient` or the service role anywhere in this flow.
- Modify `persistTrip`, `lib/calc.ts`, the middleware or migrations.
- Add dependencies (`@supabase/supabase-js` is already installed).
- Touch files outside the `files` list.
- Create or switch branches, commit, or push.

## Done when
```bash
npm run lint
npx tsc --noEmit
npm test
npx vitest run app/api/demo
```
- In the report, describe the seeded dataset (counts per table) and confirm that no service-role client is used.
- Manual check after deploy (with Supabase "Allow anonymous sign-ins" on): `curl -i -X POST https://<preview>/api/demo/start -H 'content-type: application/json' -d '{}'` returns 200 with two `set-cookie` headers (an `sb-…` auth cookie and `carpool-group`).
