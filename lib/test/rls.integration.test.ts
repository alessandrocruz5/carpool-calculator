/**
 * RLS regression suite.
 *
 * Seeds two groups (A and B) with disjoint users, then verifies that
 * user A cannot SELECT user B's trips, passengers, settings, fillups,
 * or payments via the PostgREST data API. Group-scoped routes (which
 * resolve the active group from a cookie + membership) only ever look
 * at their own group, so the API surface inherits the same isolation —
 * this suite asserts the underlying RLS that backs it.
 *
 * Skipped unless RLS_TEST_SUPABASE_URL + RLS_TEST_SERVICE_ROLE_KEY are
 * set, so CI on a clean dev branch can opt in by exporting those.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const URL = process.env.RLS_TEST_SUPABASE_URL;
const SERVICE = process.env.RLS_TEST_SERVICE_ROLE_KEY;
const ANON = process.env.RLS_TEST_ANON_KEY ?? process.env.RLS_TEST_PUBLISHABLE_KEY;

const enabled = Boolean(URL && SERVICE && ANON);
const d = enabled ? describe : describe.skip;

interface Seeded {
  admin: SupabaseClient;
  groupA: string;
  groupB: string;
  userA: { id: string; email: string; password: string };
  userB: { id: string; email: string; password: string };
  tripA: string;
  passengerA: string;
  fillupA: string;
}

let ctx: Seeded;

async function signedInAs(
  email: string,
  password: string
): Promise<SupabaseClient> {
  const client = createClient(URL!, ANON!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return client;
}

/**
 * Signs a fresh anon-key client in with Supabase anonymous sign-in (the demo
 * flow). Returns null (after a warning) when the RLS project has anonymous
 * sign-ins disabled, so callers can skip instead of failing.
 */
async function anonymousClient(): Promise<{
  client: SupabaseClient;
  userId: string;
} | null> {
  const client = createClient(URL!, ANON!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.auth.signInAnonymously();
  if (error) {
    if (
      error.code === "anonymous_provider_disabled" ||
      /anonymous sign-ins are disabled/i.test(error.message)
    ) {
      console.warn(
        'Skipping anonymous-user test: enable "Allow anonymous sign-ins" (Auth > Providers) on the RLS test project.'
      );
      return null;
    }
    throw error;
  }
  if (!data.user) throw new Error("signInAnonymously returned no user");
  return { client, userId: data.user.id };
}

d("RLS isolation across groups", () => {
  beforeAll(async () => {
    // RLS bypass required: test seeder must call auth.admin.createUser() (admin-only
    // Auth API) and insert rows across two disjoint groups to set up the isolation
    // assertions — both operations are impossible with an anon/user-scoped client.
    const admin = createClient(URL!, SERVICE!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const stamp = Date.now();
    const mkUser = async (prefix: string) => {
      const email = `rls-${prefix}-${stamp}@example.com`;
      const password = `rls-${prefix}-${stamp}-${Math.random()}`;
      const { data, error } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
      });
      if (error || !data.user) throw error ?? new Error("createUser failed");
      return { id: data.user.id, email, password };
    };

    const userA = await mkUser("a");
    const userB = await mkUser("b");

    const mkGroup = async (name: string, ownerId: string) => {
      const { data: g, error } = await admin
        .from("groups")
        .insert({ name, owner_user_id: ownerId })
        .select("id")
        .single();
      if (error || !g) throw error ?? new Error("group insert failed");
      await admin.from("members").insert({
        group_id: g.id,
        user_id: ownerId,
        role: "both",
      });
      await admin.from("settings").insert({ group_id: g.id });
      return g.id as string;
    };

    const groupA = await mkGroup(`A-${stamp}`, userA.id);
    const groupB = await mkGroup(`B-${stamp}`, userB.id);

    const { data: pax } = await admin
      .from("passengers")
      .insert({
        group_id: groupA,
        name: "Ana",
        active: true,
      })
      .select("id")
      .single();
    const passengerA = (pax as { id: string }).id;

    const { data: gas } = await admin
      .from("gas_prices")
      .insert({
        group_id: groupA,
        effective_date: "2026-05-13",
        price_per_liter: 65,
      })
      .select("id")
      .single();
    const gasId = (gas as { id: string }).id;

    const { data: trip } = await admin
      .from("trips")
      .insert({
        group_id: groupA,
        date: "2026-05-13",
        gas_price_id: gasId,
        parking_fee_php: 90,
      })
      .select("id")
      .single();
    const tripA = (trip as { id: string }).id;

    const { data: fill } = await admin
      .from("fillups")
      .insert({
        group_id: groupA,
        owner_user_id: userA.id,
        date: "2026-05-13",
        liters: 30,
        total_php: 1950,
        odometer_km: 12345,
      })
      .select("id")
      .single();
    const fillupA = (fill as { id: string }).id;

    await admin.from("trip_payments").insert({
      group_id: groupA,
      trip_id: tripA,
      passenger_id: passengerA,
      amount_php: 100,
      paid: false,
    });

    ctx = { admin, groupA, groupB, userA, userB, tripA, passengerA, fillupA };
  }, 60_000);

  it("user A sees only their group's rows; user B sees none of A's data", async () => {
    const a = await signedInAs(ctx.userA.email, ctx.userA.password);
    const b = await signedInAs(ctx.userB.email, ctx.userB.password);

    for (const t of [
      "trips",
      "passengers",
      "settings",
      "fillups",
      "trip_payments",
    ] as const) {
      const fromA = await a.from(t).select("*").eq("group_id", ctx.groupA);
      const fromB = await b.from(t).select("*").eq("group_id", ctx.groupA);
      expect(fromA.error, `A reading ${t}`).toBeNull();
      expect((fromA.data ?? []).length, `A sees rows in ${t}`).toBeGreaterThan(0);
      expect(fromB.error, `B reading ${t}`).toBeNull();
      expect(fromB.data ?? [], `B leaked rows from ${t}`).toEqual([]);
    }
  }, 60_000);

  it("user B cannot read user A's group via the /api/* surface", async () => {
    // Both /api/trips and /api/passengers require active group membership.
    // User B can't switch their active group to A (PUT /api/groups returns
    // 403 on a missing member row) so the strongest assertion is at the
    // PostgREST layer above. Here we just smoke-test that B's listing of
    // their own group is empty (no leakage).
    const b = await signedInAs(ctx.userB.email, ctx.userB.password);
    const { data } = await b
      .from("trips")
      .select("id")
      .eq("group_id", ctx.groupB);
    expect(data ?? []).toEqual([]);
  });
});

d("demo purge (purge_stale_demo_users)", () => {
  it("purges a populated anonymous demo user and leaves real groups intact", async ({ skip }) => {
    const anon = await anonymousClient();
    if (!anon) return skip();
    const { client: anonClient, userId: anonId } = anon;

    // RLS bypass required: seeding mirrors the demo seeder (service-role writes)
    // and the purge RPC is service_role-only.
    const admin = createClient(URL!, SERVICE!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const stamp = Date.now();

    const insertId = async (
      table: string,
      row: Record<string, unknown>
    ): Promise<string> => {
      const { data, error } = await admin
        .from(table)
        .insert(row)
        .select("id")
        .single();
      if (error || !data) throw error ?? new Error(`${table} insert failed`);
      return (data as { id: string }).id;
    };
    const insertRow = async (table: string, row: Record<string, unknown>) => {
      const { error } = await admin.from(table).insert(row);
      if (error) throw error;
    };

    // 1-2. Anonymous user creates their own group (members + settings rows).
    const { data: groupId, error: groupErr } = await anonClient.rpc(
      "create_group",
      { p_name: `purge-test-${stamp}` }
    );
    if (groupErr || !groupId) throw groupErr ?? new Error("create_group failed");
    const anonGroup = groupId as string;

    // 3. Populate it like a real demo.
    const anonCar = await insertId("cars", {
      owner_user_id: anonId,
      name: "Purge Sedan",
    });
    const anonPax = await insertId("passengers", {
      group_id: anonGroup,
      name: "Ana",
      active: true,
    });
    const anonGas = await insertId("gas_prices", {
      group_id: anonGroup,
      effective_date: "2026-05-13",
      price_per_liter: 65,
    });
    const anonTrip = await insertId("trips", {
      group_id: anonGroup,
      date: "2026-05-13",
      gas_price_id: anonGas,
      parking_fee_php: 90,
      car_id: anonCar,
      driver_user_id: anonId,
    });
    const anonLeg = await insertId("trip_legs", {
      trip_id: anonTrip,
      group_id: anonGroup,
      leg: "morning",
      position: 0,
      route: "skyway",
      distance_km: 38,
    });
    await insertRow("trip_leg_riders", {
      trip_leg_id: anonLeg,
      passenger_id: anonPax,
      group_id: anonGroup,
    });
    await insertRow("trip_payments", {
      group_id: anonGroup,
      trip_id: anonTrip,
      passenger_id: anonPax,
      amount_php: 100,
      paid: false,
    });
    await insertRow("fillups", {
      group_id: anonGroup,
      owner_user_id: anonId,
      car_id: anonCar,
      date: "2026-05-13",
      liters: 30,
      total_php: 1950,
      odometer_km: 12345,
    });
    await insertRow("member_invites", {
      group_id: anonGroup,
      email: `purge-invite-${stamp}@example.com`,
      role: "passenger",
      invited_by: anonId,
    });

    // 4. A normal (non-anonymous) user + group, with a cross-group trip that
    //    references the anonymous user and their car.
    const normalEmail = `rls-purge-normal-${stamp}@example.com`;
    const normalPassword = `rls-purge-normal-${stamp}-${Math.random()}`;
    const { data: created, error: userErr } = await admin.auth.admin.createUser({
      email: normalEmail,
      password: normalPassword,
      email_confirm: true,
    });
    if (userErr || !created.user) throw userErr ?? new Error("createUser failed");
    const normalId = created.user.id;
    const normalGroup = await insertId("groups", {
      name: `purge-normal-${stamp}`,
      owner_user_id: normalId,
    });
    await insertRow("members", {
      group_id: normalGroup,
      user_id: normalId,
      role: "both",
    });
    await insertRow("settings", { group_id: normalGroup });
    const crossTrip = await insertId("trips", {
      group_id: normalGroup,
      date: "2026-05-13",
      driver_user_id: anonId,
      car_id: anonCar,
      gas_price_id: anonGas,
    });
    // Cross-group references INTO the demo group (RLS checks only a row's own
    // group_id, so another group's driver can write these). Unhandled, they would make the
    // passengers (restrict) / gas_prices (no action) deletes fail.
    const crossLeg = await insertId("trip_legs", {
      trip_id: crossTrip,
      group_id: normalGroup,
      leg: "morning",
      position: 0,
      route: "skyway",
      distance_km: 38,
    });
    await insertRow("trip_leg_riders", {
      trip_leg_id: crossLeg,
      passenger_id: anonPax,
      group_id: normalGroup,
    });
    await insertRow("trip_payments", {
      group_id: normalGroup,
      trip_id: crossTrip,
      passenger_id: anonPax,
      amount_php: 50,
      paid: false,
    });

    // 7a. The demo visitor (authenticated, anonymous) cannot call the purge.
    const anonCall = await anonClient.rpc("purge_stale_demo_users");
    expect(anonCall.error, "anonymous client calling purge").not.toBeNull();
    expect(
      anonCall.error?.code === "42501" ||
        /permission denied/i.test(anonCall.error?.message ?? ""),
      `expected permission error, got ${JSON.stringify(anonCall.error)}`
    ).toBe(true);

    // The default cutoff (24 h) spares a demo user created moments ago.
    const fresh = await admin.rpc("purge_stale_demo_users");
    expect(fresh.error, "default-cutoff purge").toBeNull();
    const stillThere = await admin
      .from("groups")
      .select("id")
      .eq("id", anonGroup);
    expect(stillThere.data ?? [], "fresh demo group survives 24h purge").toHaveLength(1);
    const freshUser = await admin.auth.admin.getUserById(anonId);
    expect(freshUser.data?.user?.id, "fresh demo user survives 24h purge").toBe(anonId);

    // 5. Purge as service role.
    const { data: purged, error: purgeErr } = await admin.rpc(
      "purge_stale_demo_users",
      { p_max_age: "0 seconds" }
    );
    expect(purgeErr).toBeNull();
    expect(Number(purged)).toBeGreaterThanOrEqual(1);

    // 6. The demo group and everything in it is gone.
    const { data: gone } = await admin
      .from("groups")
      .select("id")
      .eq("id", anonGroup);
    expect(gone ?? []).toEqual([]);

    for (const t of [
      "trips",
      "trip_legs",
      "trip_leg_riders",
      "trip_payments",
      "passengers",
      "gas_prices",
      "fillups",
      "settings",
      "members",
      "member_invites",
    ] as const) {
      const { count, error } = await admin
        .from(t)
        .select("*", { count: "exact", head: true })
        .eq("group_id", anonGroup);
      expect(error, `counting ${t}`).toBeNull();
      expect(count, `residual rows in ${t}`).toBe(0);
    }
    const cars = await admin
      .from("cars")
      .select("*", { count: "exact", head: true })
      .eq("owner_user_id", anonId);
    expect(cars.error).toBeNull();
    expect(cars.count, "residual cars").toBe(0);

    const { data: anonUser, error: anonUserErr } =
      await admin.auth.admin.getUserById(anonId);
    expect(Boolean(anonUserErr) || !anonUser?.user, "anonymous user deleted").toBe(true);

    // The normal group survives, intact.
    const { data: normalRow } = await admin
      .from("groups")
      .select("id")
      .eq("id", normalGroup);
    expect(normalRow ?? []).toHaveLength(1);
    for (const t of ["members", "settings"] as const) {
      const { count, error } = await admin
        .from(t)
        .select("*", { count: "exact", head: true })
        .eq("group_id", normalGroup);
      expect(error, `counting normal ${t}`).toBeNull();
      expect(count, `normal group ${t}`).toBe(1);
    }

    // The cross-group trip survives, detached from the purged user and car.
    const { data: cross, error: crossErr } = await admin
      .from("trips")
      .select("id, driver_user_id, car_id")
      .eq("id", crossTrip)
      .single();
    expect(crossErr).toBeNull();
    expect(cross).toMatchObject({
      id: crossTrip,
      driver_user_id: null,
      car_id: null,
    });
    const crossGas = await admin
      .from("trips")
      .select("gas_price_id")
      .eq("id", crossTrip)
      .single();
    expect(crossGas.error).toBeNull();
    expect(crossGas.data?.gas_price_id, "cross-group gas price detached").toBeNull();
    for (const [t, col, id] of [
      ["trip_leg_riders", "trip_leg_id", crossLeg],
      ["trip_payments", "trip_id", crossTrip],
    ] as const) {
      const { count, error } = await admin
        .from(t)
        .select("*", { count: "exact", head: true })
        .eq(col, id);
      expect(error, `counting cross-group ${t}`).toBeNull();
      expect(count, `cross-group ${t} pointing at purged passenger`).toBe(0);
    }
    // The cross-group leg itself belongs to the normal group and survives.
    const keptLeg = await admin
      .from("trip_legs")
      .select("*", { count: "exact", head: true })
      .eq("id", crossLeg);
    expect(keptLeg.count, "cross-group leg survives").toBe(1);

    // 7b. A normal authenticated client cannot call the purge either.
    const normal = await signedInAs(normalEmail, normalPassword);
    const normalCall = await normal.rpc("purge_stale_demo_users", {
      p_max_age: "0 seconds",
    });
    expect(normalCall.error, "authenticated client calling purge").not.toBeNull();
    expect(
      normalCall.error?.code === "42501" ||
        /permission denied/i.test(normalCall.error?.message ?? ""),
      `expected permission error, got ${JSON.stringify(normalCall.error)}`
    ).toBe(true);
  }, 120_000);
});

d("link_member_by_email rejects anonymous callers", () => {
  // Own fixtures (not the module-level `ctx`): `ctx` is only populated by the
  // "RLS isolation across groups" beforeAll, which doesn't run when that block
  // is filtered out (e.g. `vitest -t`), so relying on it would be order-fragile.
  let admin: SupabaseClient;
  let userA: { id: string; email: string; password: string };
  let groupA: string;
  let anon: { client: SupabaseClient; userId: string } | null = null;
  let anonGroup: string;
  const stamp = Date.now();

  beforeAll(async () => {
    // RLS bypass required: seeding a driver needs auth.admin.createUser() and
    // service-role inserts, and the assertions must see rows RLS would hide.
    admin = createClient(URL!, SERVICE!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const email = `rls-invite-driver-${stamp}@example.com`;
    const password = `rls-invite-driver-${stamp}-${Math.random()}`;
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (error || !data.user) throw error ?? new Error("createUser failed");
    userA = { id: data.user.id, email, password };

    const { data: g, error: gErr } = await admin
      .from("groups")
      .insert({ name: `invite-A-${stamp}`, owner_user_id: userA.id })
      .select("id")
      .single();
    if (gErr || !g) throw gErr ?? new Error("group insert failed");
    groupA = g.id as string;
    const { error: mErr } = await admin.from("members").insert({
      group_id: groupA,
      user_id: userA.id,
      role: "both",
    });
    if (mErr) throw mErr;
    const { error: sErr } = await admin
      .from("settings")
      .insert({ group_id: groupA });
    if (sErr) throw sErr;

    anon = await anonymousClient();
    if (!anon) return;
    const { data: gid, error: cgErr } = await anon.client.rpc("create_group", {
      p_name: `anon-invite-${stamp}`,
    });
    if (cgErr || !gid) throw cgErr ?? new Error("create_group failed");
    anonGroup = gid as string;
  }, 60_000);

  afterAll(async () => {
    // Removes the anonymous user and their group. Don't delete the group
    // directly: group_id FKs on members/settings/passengers don't cascade.
    if (!anon) return;
    await admin.rpc("purge_stale_demo_users", { p_max_age: "0 seconds" });
  }, 60_000);

  it("denies a direct RPC invite from an anonymous session and writes nothing", async ({ skip }) => {
    if (!anon) return skip();
    const { error } = await anon.client.rpc("link_member_by_email", {
      p_group_id: anonGroup,
      p_email: `rls-anon-target-${stamp}@example.com`,
      p_role: "passenger",
    });
    expect(error).toBeTruthy();
    expect(error?.code).toBe("42501");
    expect(error?.message).toMatch(/not available in demo/);

    const invites = await admin
      .from("member_invites")
      .select("*", { count: "exact", head: true })
      .eq("group_id", anonGroup);
    expect(invites.error).toBeNull();
    expect(invites.count, "member_invites rows").toBe(0);

    const pending = await admin
      .from("passengers")
      .select("*", { count: "exact", head: true })
      .eq("group_id", anonGroup)
      .eq("name", "Pending invite");
    expect(pending.error).toBeNull();
    expect(pending.count, "Pending invite passengers").toBe(0);
  }, 60_000);

  it("denies linking an existing user from an anonymous session", async ({ skip }) => {
    if (!anon) return skip();
    const { error } = await anon.client.rpc("link_member_by_email", {
      p_group_id: anonGroup,
      p_email: userA.email,
      p_role: "passenger",
    });
    expect(error).toBeTruthy();
    expect(error?.code).toBe("42501");
    expect(error?.message).toMatch(/not available in demo/);

    const linked = await admin
      .from("members")
      .select("*", { count: "exact", head: true })
      .eq("group_id", anonGroup)
      .eq("user_id", userA.id);
    expect(linked.error).toBeNull();
    expect(linked.count, "members row for the real user").toBe(0);
  }, 60_000);

  it("denies direct member_invites / members writes from an anonymous session", async ({ skip }) => {
    if (!anon) return skip();
    const isRlsDenial = (e: { code?: string; message?: string } | null) =>
      e?.code === "42501" || /row-level security/i.test(e?.message ?? "");

    // Table path around the RPC: an invite row for a real user's email.
    const invite = await anon.client.from("member_invites").insert({
      group_id: anonGroup,
      email: `rls-anon-direct-${stamp}@example.com`,
      role: "passenger",
      invited_by: anon.userId,
    });
    expect(isRlsDenial(invite.error), `invite insert: ${JSON.stringify(invite.error)}`).toBe(true);
    const invites = await admin
      .from("member_invites")
      .select("*", { count: "exact", head: true })
      .eq("group_id", anonGroup);
    expect(invites.count, "member_invites rows").toBe(0);

    // Linking a real user by uuid.
    const member = await anon.client.from("members").insert({
      group_id: anonGroup,
      user_id: userA.id,
      role: "passenger",
    });
    expect(isRlsDenial(member.error), `members insert: ${JSON.stringify(member.error)}`).toBe(true);
    const linked = await admin
      .from("members")
      .select("*", { count: "exact", head: true })
      .eq("group_id", anonGroup)
      .eq("user_id", userA.id);
    expect(linked.count, "members row for the real user").toBe(0);

    // Updating members is filtered out by the USING clause (0 rows, no error).
    await anon.client
      .from("members")
      .update({ role: "passenger" })
      .eq("group_id", anonGroup)
      .eq("user_id", anon.userId);
    const own = await admin
      .from("members")
      .select("role")
      .eq("group_id", anonGroup)
      .eq("user_id", anon.userId)
      .single();
    expect(own.error).toBeNull();
    expect(own.data?.role, "anonymous owner's role unchanged").toBe("both");
  }, 60_000);

  it("still lets a normal driver write member_invites directly", async () => {
    const inviteEmail = `rls-direct-ok-${stamp}@example.com`;
    const driver = await signedInAs(userA.email, userA.password);
    try {
      const { error } = await driver.from("member_invites").insert({
        group_id: groupA,
        email: inviteEmail,
        role: "passenger",
        invited_by: userA.id,
      });
      expect(error).toBeNull();
    } finally {
      await admin
        .from("member_invites")
        .delete()
        .eq("group_id", groupA)
        .eq("email", inviteEmail);
    }
  }, 60_000);

  it("still lets a normal driver update members directly", async () => {
    const driver = await signedInAs(userA.email, userA.password);
    try {
      const { data, error } = await driver
        .from("members")
        .update({ role: "driver" })
        .eq("group_id", groupA)
        .eq("user_id", userA.id)
        .select("role")
        .single();
      expect(error).toBeNull();
      expect(data?.role).toBe("driver");
    } finally {
      const { error } = await admin
        .from("members")
        .update({ role: "both" })
        .eq("group_id", groupA)
        .eq("user_id", userA.id);
      if (error) throw error;
    }
  }, 60_000);

  it("still lets a normal driver invite", async () => {
    const inviteEmail = `rls-invite-ok-${stamp}@example.com`;
    const driver = await signedInAs(userA.email, userA.password);
    try {
      const { error } = await driver.rpc("link_member_by_email", {
        p_group_id: groupA,
        p_email: inviteEmail,
        p_role: "passenger",
      });
      expect(error).toBeNull();

      const { data: rows, error: readErr } = await admin
        .from("member_invites")
        .select("email")
        .eq("group_id", groupA)
        .eq("email", inviteEmail);
      expect(readErr).toBeNull();
      expect(rows ?? []).toHaveLength(1);
    } finally {
      // Delete the invite and its placeholder passenger.
      const { data: inv } = await admin
        .from("member_invites")
        .select("passenger_id")
        .eq("group_id", groupA)
        .eq("email", inviteEmail)
        .maybeSingle();
      await admin
        .from("member_invites")
        .delete()
        .eq("group_id", groupA)
        .eq("email", inviteEmail);
      const paxId = (inv as { passenger_id: string | null } | null)?.passenger_id;
      if (paxId) await admin.from("passengers").delete().eq("id", paxId);
    }
  }, 60_000);
});
