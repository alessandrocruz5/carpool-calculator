import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const persistTrip = vi.fn();
vi.mock("@/lib/trips/persistTrip", () => ({
  persistTrip: (...args: unknown[]) => persistTrip(...args),
}));

import { DEMO_GROUP_NAME, seedDemoGroup } from "./seed";

type Call = { table: string; op: string; payload?: unknown; filters: [string, string, unknown][] };

/** Minimal chainable fake: records every from() call; `errors[table]` fails that table. */
function fakeClient(errors: Record<string, boolean> = {}, rpcError = false) {
  const calls: Call[] = [];
  const rpc = vi.fn(async () =>
    rpcError ? { data: null, error: { message: "x" } } : { data: "g1", error: null }
  );
  const from = (table: string) => {
    const call: Call = { table, op: "", filters: [] };
    calls.push(call);
    const result = () => {
      if (errors[table]) return { data: null, error: { message: "db secret detail" } };
      if (table === "cars") return { data: { id: "car1" }, error: null };
      if (table === "passengers")
        return {
          data: [
            { id: "p-ana", name: "Ana" },
            { id: "p-ben", name: "Ben" },
            { id: "p-carla", name: "Carla" },
          ],
          error: null,
        };
      return { data: null, error: null };
    };
    const chain: Record<string, unknown> = {
      insert: (p: unknown) => ((call.op = "insert"), (call.payload = p), chain),
      update: (p: unknown) => ((call.op = "update"), (call.payload = p), chain),
      select: () => chain,
      single: () => chain,
      eq: (c: string, v: unknown) => (call.filters.push(["eq", c, v]), chain),
      in: (c: string, v: unknown) => (call.filters.push(["in", c, v]), chain),
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve(result()).then(res, rej),
    };
    return chain;
  };
  return { client: { from, rpc } as unknown as SupabaseClient, calls, rpc };
}

// Wednesday 2026-12-23 10:00 Manila.
const TODAY = new Date("2026-12-23T02:00:00Z");

beforeEach(() => {
  persistTrip.mockReset();
  let n = 0;
  persistTrip.mockImplementation(async (_c, _g, trip: { date: string }) => ({
    ok: true,
    id: `t${++n}`,
    date: trip.date,
  }));
});

describe("seedDemoGroup", () => {
  it("seeds every table in order, scoped to the group and owned by the user", async () => {
    const { client, calls, rpc } = fakeClient();
    const res = await seedDemoGroup(client, "u1", TODAY);

    expect(res).toEqual({ groupId: "g1" });
    expect(rpc).toHaveBeenCalledWith("create_group", { p_name: DEMO_GROUP_NAME });
    expect(calls.map((c) => c.table)).toEqual([
      "profiles",
      "cars",
      "passengers",
      "gas_prices",
      "fillups",
      "trip_payments",
    ]);
    // Never writes members / member_invites directly.
    expect(calls.some((c) => c.table.startsWith("member"))).toBe(false);

    const [profile, cars, pax, gas, fillups] = calls;
    expect(profile.filters).toContainEqual(["eq", "user_id", "u1"]);
    expect(cars.payload).toMatchObject({ owner_user_id: "u1", name: "Demo Sedan" });
    expect(pax.payload).toHaveLength(3);
    for (const p of pax.payload as { group_id: string }[]) expect(p.group_id).toBe("g1");
    expect(gas.payload).toMatchObject({ group_id: "g1", effective_date: "2026-12-09" });
    expect(fillups.payload).toHaveLength(3);
    for (const f of fillups.payload as { group_id: string; owner_user_id: string; car_id: string }[]) {
      expect(f).toMatchObject({ group_id: "g1", owner_user_id: "u1", car_id: "car1" });
    }
  });

  it("persists 8 trips on the last 8 Manila weekdays without the retro check", async () => {
    const { client } = fakeClient();
    await seedDemoGroup(client, "u1", TODAY);

    expect(persistTrip).toHaveBeenCalledTimes(8);
    const dates = persistTrip.mock.calls.map((c) => c[2].date);
    expect(dates).toEqual([
      "2026-12-11",
      "2026-12-14",
      "2026-12-15",
      "2026-12-16",
      "2026-12-17",
      "2026-12-18",
      "2026-12-21",
      "2026-12-22",
    ]);
    for (const [c, g, trip, opts] of persistTrip.mock.calls) {
      expect(c).toBe(client);
      expect(g).toBe("g1");
      expect(trip).toMatchObject({ carId: "car1", driverUserId: "u1" });
      expect(trip.legs).toHaveLength(2);
      expect(opts).toEqual({ enforceRetroWindow: false });
    }
    // Passenger names resolve to inserted ids.
    expect(persistTrip.mock.calls[0][2].legs[0].passengerIds).toEqual(["p-ana", "p-ben", "p-carla"]);
  });

  it("marks only the oldest 4 trips paid", async () => {
    const { client, calls } = fakeClient();
    await seedDemoGroup(client, "u1", TODAY);
    const pay = calls.find((c) => c.table === "trip_payments")!;
    expect(pay.op).toBe("update");
    expect(pay.payload).toMatchObject({ paid: true });
    expect(pay.filters).toContainEqual(["eq", "group_id", "g1"]);
    expect(pay.filters).toContainEqual(["in", "trip_id", ["t1", "t2", "t3", "t4"]]);
  });

  it.each([
    ["profiles", "seed:profile"],
    ["cars", "seed:cars"],
    ["passengers", "seed:passengers"],
    ["gas_prices", "seed:gas_prices"],
    ["fillups", "seed:fillups"],
    ["trip_payments", "seed:payments"],
  ])("a %s error throws only the stage label %s", async (table, stage) => {
    const { client } = fakeClient({ [table]: true });
    await expect(seedDemoGroup(client, "u1", TODAY)).rejects.toThrow(new Error(stage));
  });

  it("a create_group error throws seed:create_group", async () => {
    const { client } = fakeClient({}, true);
    await expect(seedDemoGroup(client, "u1", TODAY)).rejects.toThrow(new Error("seed:create_group"));
  });

  it("a persistTrip failure throws seed:trip:<status> without the DB message", async () => {
    persistTrip.mockResolvedValueOnce({ ok: false, status: 500, error: "db secret detail" });
    const { client } = fakeClient();
    await expect(seedDemoGroup(client, "u1", TODAY)).rejects.toThrow(new Error("seed:trip:500"));
  });
});
