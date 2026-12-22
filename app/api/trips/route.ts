import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { fromDbTrip, type DbTripWithLegs } from "@/lib/supabase/mappers";
import type { StoredTrip } from "@/lib/store/trips";
import type { DbGasPrice } from "@/lib/supabase/types";
import { persistTrip } from "@/lib/trips/persistTrip";
import { requireGroupDriver } from "@/lib/auth/requireDriver";
import { requireActiveGroupId } from "@/lib/group";

export const dynamic = "force-dynamic";

const TRIP_SELECT =
  "id, date, parking_fee_php, notes, car_id, driver_user_id, gas_price_id, " +
  // Per-trip day snapshot (SABAY-47) — fromDbTrip sources gasPrice from
  // gas_price_php and reads mileageKml from these when present.
  "mileage_kml, gas_price_php, " +
  "trip_legs(leg, position, route, distance_km, toll_php, trip_leg_riders(passenger_id, extra_distance_km))";

export async function GET() {
  const supabase = await createClient();
  const group = await requireActiveGroupId(supabase);
  if (!group.ok) return group.response;
  const [tripsRes, gpRes] = await Promise.all([
    supabase
      .from("trips")
      .select(TRIP_SELECT)
      .eq("group_id", group.groupId)
      .is("archived_at", null)
      .order("date", { ascending: true }),
    supabase
      .from("gas_prices")
      .select("id, price_per_liter")
      .eq("group_id", group.groupId)
      .order("effective_date", { ascending: true }),
  ]);
  const { data, error } = tripsRes;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const gasPrices = (gpRes.data ?? []) as Pick<
    DbGasPrice,
    "id" | "price_per_liter"
  >[];

  const trips: StoredTrip[] = ((data ?? []) as unknown as DbTripWithLegs[]).map((r) => {
    const gp = gasPrices.find((g) => g.id === r.gas_price_id);
    return fromDbTrip(r, gp ? Number(gp.price_per_liter) : 0);
  });
  return NextResponse.json(trips);
}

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

export async function DELETE(req: Request) {
  const supabase = await createClient();
  const group = await requireActiveGroupId(supabase);
  if (!group.ok) return group.response;
  const denied = await requireGroupDriver(supabase, group.groupId);
  if (!denied.ok) return denied.response;
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  if (!id) return NextResponse.json({ error: "missing id" }, { status: 400 });
  const { error } = await supabase
    .from("trips")
    .delete()
    .eq("id", id)
    .eq("group_id", group.groupId);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
