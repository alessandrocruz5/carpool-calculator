import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";
import type { Route } from "@/lib/calc";
import type { LegState, StoredTrip } from "@/lib/store/trips";
import { persistTrip } from "@/lib/trips/persistTrip";

dayjs.extend(utc);
dayjs.extend(timezone);

const APP_TZ = "Asia/Manila";

export const DEMO_GROUP_NAME = "Demo carpool";

// ---------------------------------------------------------------------------
// Fixture data — a small, realistic carpool showcasing the domain.
// ---------------------------------------------------------------------------

const DEMO_PROFILE = {
  first_name: "Demo",
  last_name: "Visitor",
  display_name: "Demo Visitor",
} as const;

const DEMO_CAR = {
  name: "Demo Sedan",
  fuel_efficiency_kml: 12.5,
  tank_size_liters: 45,
  max_passengers: 4,
} as const;

const DEMO_PASSENGERS = ["Ana", "Ben", "Carla"] as const;
type DemoPassenger = (typeof DEMO_PASSENGERS)[number];

const DEMO_GAS_PRICE = {
  daysAgo: 14,
  price_per_liter: 62.5,
  station_name: "Demo Station",
} as const;

/** Three fill-ups over the past 4 weeks: ~500 km per ~40 L ≈ 12.5 km/L. */
const DEMO_FILLUPS: { daysAgo: number; liters: number; odometer_km: number; price: number }[] = [
  { daysAgo: 27, liters: 40.0, odometer_km: 15000, price: 61.8 },
  { daysAgo: 18, liters: 41.2, odometer_km: 15505, price: 62.1 },
  { daysAgo: 9, liters: 39.6, odometer_km: 15998, price: 62.5 },
];

const MORNING: { route: Route; distanceKm: number } = { route: "skyway", distanceKm: 38 };
const EVENING: { route: Route; distanceKm: number } = { route: "slex", distanceKm: 40 };

/** Per-day rider sets, oldest first. Varies 1–3 riders; one evening absence. */
const DEMO_DAYS: {
  morning: DemoPassenger[];
  evening: DemoPassenger[];
  parkingFee: number;
}[] = [
  { morning: ["Ana", "Ben", "Carla"], evening: ["Ana", "Ben", "Carla"], parkingFee: 150 },
  { morning: ["Ana", "Ben"], evening: ["Ana", "Ben"], parkingFee: 0 },
  { morning: ["Ana"], evening: ["Ana"], parkingFee: 150 },
  { morning: ["Ana", "Ben", "Carla"], evening: ["Ana", "Carla"], parkingFee: 0 }, // Ben absent PM
  { morning: ["Ben", "Carla"], evening: ["Ben", "Carla"], parkingFee: 150 },
  { morning: ["Carla"], evening: ["Carla"], parkingFee: 0 },
  { morning: ["Ana", "Ben", "Carla"], evening: ["Ana", "Ben", "Carla"], parkingFee: 150 },
  { morning: ["Ana", "Ben"], evening: ["Ana", "Ben"], parkingFee: 0 },
];

/** How many of the oldest trips get their payments marked paid. */
const PAID_OLDEST_TRIPS = 4;

// ---------------------------------------------------------------------------

/** Throws a short stage label only; the Supabase error itself is not surfaced. */
function fail(stage: string, _err?: unknown): never {
  throw new Error(stage);
}

/** The last `n` weekdays strictly before `today` (Manila calendar), oldest first. */
function lastWeekdays(today: Date, n: number): string[] {
  const out: string[] = [];
  let d = dayjs(dayjs(today).tz(APP_TZ).format("YYYY-MM-DD"));
  while (out.length < n) {
    d = d.subtract(1, "day");
    if (d.day() !== 0 && d.day() !== 6) out.push(d.format("YYYY-MM-DD"));
  }
  return out.reverse();
}

function manilaDaysAgo(today: Date, days: number): string {
  return dayjs(dayjs(today).tz(APP_TZ).format("YYYY-MM-DD"))
    .subtract(days, "day")
    .format("YYYY-MM-DD");
}

/**
 * Seeds a private demo carpool for `userId`, running entirely as that user
 * through RLS (never a service-role client). Throws `Error("seed:<stage>…")`.
 */
export async function seedDemoGroup(
  client: SupabaseClient,
  userId: string,
  today = new Date()
): Promise<{ groupId: string }> {
  // 1. Profile names so the name prompt doesn't block the demo.
  {
    const { error } = await client.from("profiles").update(DEMO_PROFILE).eq("user_id", userId);
    if (error) fail("seed:profile", error);
  }

  // 2. Group (RPC also inserts the 'both' member row + default settings).
  const { data: gid, error: groupErr } = await client.rpc("create_group", {
    p_name: DEMO_GROUP_NAME,
  });
  if (groupErr || !gid) fail("seed:create_group", groupErr);
  const groupId = gid as string;

  // 3. Car (cars has no group_id; it is owned by the user).
  const { data: carRow, error: carErr } = await client
    .from("cars")
    .insert({ owner_user_id: userId, ...DEMO_CAR })
    .select("id")
    .single();
  if (carErr || !carRow) fail("seed:cars", carErr);
  const carId = (carRow as { id: string }).id;

  // 4. Passengers.
  const { data: paxRows, error: paxErr } = await client
    .from("passengers")
    .insert(DEMO_PASSENGERS.map((name) => ({ group_id: groupId, name, active: true })))
    .select("id, name");
  if (paxErr || !paxRows) fail("seed:passengers", paxErr);
  const paxId = new Map(
    (paxRows as { id: string; name: string }[]).map((p) => [p.name, p.id])
  );
  const ids = (names: DemoPassenger[]) => names.map((n) => paxId.get(n)!);

  // 5. Gas price.
  {
    const { error } = await client.from("gas_prices").insert({
      group_id: groupId,
      effective_date: manilaDaysAgo(today, DEMO_GAS_PRICE.daysAgo),
      price_per_liter: DEMO_GAS_PRICE.price_per_liter,
      station_name: DEMO_GAS_PRICE.station_name,
    });
    if (error) fail("seed:gas_prices", error);
  }

  // 6. Fill-ups.
  {
    const { error } = await client.from("fillups").insert(
      DEMO_FILLUPS.map((f) => ({
        group_id: groupId,
        car_id: carId,
        owner_user_id: userId,
        date: manilaDaysAgo(today, f.daysAgo),
        liters: f.liters,
        total_php: Math.round(f.liters * f.price * 100) / 100,
        odometer_km: f.odometer_km,
      }))
    );
    if (error) fail("seed:fillups", error);
  }

  // 7. Trips on the last weekdays, through the real write path.
  const dates = lastWeekdays(today, DEMO_DAYS.length);
  const tripIds: string[] = [];
  for (let i = 0; i < DEMO_DAYS.length; i++) {
    const day = DEMO_DAYS[i];
    const legs: LegState[] = [
      { ...MORNING, passengerIds: ids(day.morning) },
      { ...EVENING, passengerIds: ids(day.evening) },
    ];
    const trip: StoredTrip = {
      id: crypto.randomUUID(),
      date: dates[i],
      gasPrice: DEMO_GAS_PRICE.price_per_liter,
      parkingFee: day.parkingFee,
      carId,
      driverUserId: userId,
      legs,
    };
    const res = await persistTrip(client, groupId, trip, { enforceRetroWindow: false });
    if (!res.ok) throw new Error(`seed:trip:${res.status}:${res.error}`);
    tripIds.push(res.id);
  }

  // 8. Mark the oldest trips as paid.
  {
    const { error } = await client
      .from("trip_payments")
      .update({ paid: true, paid_at: new Date().toISOString() })
      .eq("group_id", groupId)
      .in("trip_id", tripIds.slice(0, PAID_OLDEST_TRIPS));
    if (error) fail("seed:payments", error);
  }

  return { groupId };
}
