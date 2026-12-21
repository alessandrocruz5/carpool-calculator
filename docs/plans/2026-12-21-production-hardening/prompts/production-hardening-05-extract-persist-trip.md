---
type: prompt
plan: "[[2026-12-21-production-hardening]]"
id: 05
unit: SABAY-55
status: todo
model: opus
effort: xhigh
depends_on: []
parallel_group: A
files:
  create: [lib/trips/persistTrip.ts, lib/trips/persistTrip.test.ts]
  modify: [app/api/trips/route.ts]
  delete: []
---
# 05 · Extract `persistTrip` from the trips route (move-only)

## Task
Move everything in `POST` in `app/api/trips/route.ts` that runs **after** the auth/group guards and body parse into a new server module `lib/trips/persistTrip.ts`. Add a single option, `enforceRetroWindow` (default `true`). `POST` then delegates. Externally observable behaviour of `POST /api/trips` must be **identical**: same validations, same order, same status codes, same error strings, same DB calls, same response body.

## Context
Repo: `/home/apa/Code/carpool-calculator`. This is the **money write path**: snapshot freezing, mileage, legs/riders, `calcDay`, and the `trip_payments` upsert. A later unit (the demo seeder) must create realistic past-dated trips through the exact same logic. The SABAY-47 retro guard would refuse those dates, hence the opt-out.

**Current `POST` (`app/api/trips/route.ts:61-394`):**
```ts
export async function POST(req: Request) {
  const supabase = await createClient();
  const group = await requireActiveGroupId(supabase);
  if (!group.ok) return group.response;
  const denied = await requireGroupDriver(supabase, group.groupId);
  if (!denied.ok) return denied.response;
  const groupId = group.groupId;
  const body = (await req.json()) as StoredTrip;
  // … ~325 lines: leg validation (400s), existing-trip lookup, retro guard at :132,
  //   car/driver validation (:141-175), gas price + fillups + settings reads,
  //   snapshot freeze, trips upsert (:271), trip_legs replace (:294-312),
  //   trip_leg_riders insert (:333), calcDay (:346), trip_payments delete/upsert (:359-391)
  return NextResponse.json({ id: tripId, date: body.date });
}
```
Every early exit inside the moved block has the form `return NextResponse.json({ error: "<msg>" }, { status: N })`.

**New module (`lib/trips/persistTrip.ts`):**
```ts
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { StoredTrip } from "@/lib/store/trips";

export type PersistTripResult =
  | { ok: true; id: string; date: string }
  | { ok: false; status: number; error: string };

export type PersistTripOptions = {
  /** SABAY-47 backfill window for *new* dates. Only server-side seeding may pass false. */
  enforceRetroWindow?: boolean;
};

export async function persistTrip(
  supabase: SupabaseClient,
  groupId: string,
  body: StoredTrip,
  opts: PersistTripOptions = {}
): Promise<PersistTripResult>
```
- Move the code verbatim. Convert each `return NextResponse.json({ error: X }, { status: N })` into `return { ok: false, status: N, error: X }`, and the final success into `return { ok: true, id: tripId, date: body.date }`.
- If any early exit returns a body with more than `{ error }`, keep it exact: widen the result type rather than lose fields. Check every `return` in the block.
- The retro check becomes `if (isCreate && (opts.enforceRetroWindow ?? true) && !isWithinRetroWindow(body.date))`.
- Move the imports that only the moved block uses (`calcDay`, `DEFAULT_SETTINGS`, mileage helpers, `isWithinRetroWindow`, mappers and types it uses) into the new module. Remove the now-unused ones from the route, but keep those `GET`/`DELETE`/`TRIP_SELECT` still need.
- Keep all inline comments (SABAY references) with the code they describe.
- **Route files may only export route handlers and config.** Do not export helpers from `route.ts`; that's why the code moves to `lib/`.

**New `POST`:**
```ts
export async function POST(req: Request) {
  const supabase = await createClient();
  const group = await requireActiveGroupId(supabase);
  if (!group.ok) return group.response;
  const denied = await requireGroupDriver(supabase, group.groupId);
  if (!denied.ok) return denied.response;
  const body = (await req.json()) as StoredTrip;
  const result = await persistTrip(supabase, group.groupId, body);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ id: result.id, date: result.date });
}
```

**Tests:**
- `app/api/trips/route.test.ts` (23 cases) must pass **without modification**. That's the proof of behaviour preservation. If a test fails, fix the move, not the test.
- New `lib/trips/persistTrip.test.ts`, using `makeSupabase` / `makeBuilder` from `lib/test/supabase-mock.ts` (copy setup from `app/api/trips/route.test.ts`):
  - (a) A new trip dated 30 days ago with default opts → `{ok:false, status:400, error:"trip date is outside the allowed backfill window"}`.
  - (b) The same body with `{ enforceRetroWindow: false }` → `ok: true` and a `trip_payments` upsert call recorded.
  - (c) An empty `legs` array → `{ok:false, status:400, error:"at least one leg is required"}`.

## Do not
- Change any validation rule, message, status code, query, column list or calc input.
- Touch `lib/calc.ts`, `lib/retro.ts`, `GET`, `DELETE` or `TRIP_SELECT`.
- Touch files outside the `files` list, or modify `app/api/trips/route.test.ts`.
- Create or switch branches, commit, or push.

## Done when
```bash
npm run lint
npx tsc --noEmit
npm test
npx vitest run app/api/trips lib/trips
git diff --stat app/api/trips/route.test.ts   # must be empty
```
- In the report, state the line count moved and confirm that every former `NextResponse.json` error exit maps 1:1 to a `{ok:false}` return.
