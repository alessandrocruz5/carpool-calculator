import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { makeSupabase } from "@/lib/test/supabase-mock";
import type { StoredTrip } from "@/lib/store/trips";
import { persistTrip } from "./persistTrip";

// 2026-08-20 is a Thursday; the Sunday-anchored backfill window is
// [2026-08-16 → 2026-08-20]. Freeze time to noon Manila (04:00Z).
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-08-20T04:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

// 30 days before the frozen "today" — outside the backfill window.
const oldTrip = {
  id: "ignored",
  date: "2026-07-21",
  gasPrice: 65.5,
  parkingFee: 90,
  legs: [
    { route: "skyway" as const, passengerIds: ["p1"], distanceKm: 21 },
    { route: "slex" as const, passengerIds: ["p1"], distanceKm: 21 },
  ],
  notes: null,
} as unknown as StoredTrip;

function client(supa: ReturnType<typeof makeSupabase>) {
  return supa.client as unknown as SupabaseClient;
}

function createPathTables() {
  return {
    trips: [{ data: null, error: null }, { data: { id: "t1" }, error: null }],
    gas_prices: [{ data: { id: "gp1", price_per_liter: 65.5 }, error: null }],
    settings: [{ data: null, error: null }],
    fillups: [{ data: [], error: null }],
    trip_legs: [
      { error: null },
      {
        data: [
          { id: "l0", position: 0 },
          { id: "l1", position: 1 },
        ],
        error: null,
      },
    ],
  };
}

describe("persistTrip", () => {
  it("rejects a new trip outside the backfill window by default", async () => {
    const supa = makeSupabase({ tables: createPathTables() });
    const result = await persistTrip(client(supa), "g1", oldTrip);
    expect(result).toEqual({
      ok: false,
      status: 400,
      error: "trip date is outside the allowed backfill window",
    });
  });

  it("persists the same trip when enforceRetroWindow is false", async () => {
    const supa = makeSupabase({ tables: createPathTables() });
    const result = await persistTrip(client(supa), "g1", oldTrip, {
      enforceRetroWindow: false,
    });
    expect(result).toEqual({ ok: true, id: "t1", date: "2026-07-21" });
    const payUpsert = supa
      .callsFor("trip_payments")
      .flat()
      .find((c) => c.method === "upsert");
    expect(payUpsert).toBeDefined();
  });

  it("rejects an empty legs array", async () => {
    const supa = makeSupabase({ tables: createPathTables() });
    const result = await persistTrip(client(supa), "g1", {
      ...oldTrip,
      legs: [],
    } as StoredTrip);
    expect(result).toEqual({
      ok: false,
      status: 400,
      error: "at least one leg is required",
    });
  });

  it("allows editing an existing out-of-window trip with default opts and keeps its snapshot", async () => {
    const tables = createPathTables();
    tables.trips = [
      { data: { id: "t-old", mileage_kml: 12, gas_price_php: 58 }, error: null },
      { data: { id: "t-old" }, error: null },
    ] as typeof tables.trips;
    const supa = makeSupabase({ tables });
    const result = await persistTrip(client(supa), "g1", oldTrip);
    expect(result).toEqual({ ok: true, id: "t-old", date: "2026-07-21" });
    const upsert = supa
      .callsFor("trips")[1]
      .find((c) => c.method === "upsert");
    expect(upsert!.args[0]).toMatchObject({ mileage_kml: 12, gas_price_php: 58 });
  });
});
