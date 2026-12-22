import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";
import { makeSupabase } from "@/lib/test/supabase-mock";

type AuthErr = { message: string; status?: number } | null;

const state: {
  client: Record<string, unknown> | null;
  userId: string | null;
  anonymous: boolean;
  limited: NextResponse | null;
} = { client: null, userId: null, anonymous: false, limited: null };

const seedClientMarker = { __seed: true };

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => state.client),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => seedClientMarker),
}));
vi.mock("@/lib/demo/seed", () => ({
  seedDemoGroup: vi.fn(async () => ({ groupId: "g-demo" })),
}));
vi.mock("@/lib/auth/claims", () => ({
  getRequestUserId: vi.fn(async () => state.userId),
  isRequestAnonymous: vi.fn(async () => state.anonymous),
}));
vi.mock("@/lib/rate-limit", () => ({
  enforceRateLimit: vi.fn(async () => state.limited),
  getIdentifier: vi.fn(() => "ip:test"),
}));
vi.mock("@/lib/log", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { POST } from "./route";
import { seedDemoGroup } from "@/lib/demo/seed";
import { createClient as createJsClient } from "@supabase/supabase-js";
import { log } from "@/lib/log";

function setSupa(opts: {
  signInError?: AuthErr;
  member?: { group_id: string } | null;
} = {}) {
  const base = makeSupabase({
    tables: { members: [{ data: opts.member ?? null, error: null }] },
  });
  const signInAnonymously = vi.fn(async (_args: unknown) =>
    opts.signInError
      ? { data: { session: null, user: null }, error: opts.signInError }
      : {
          data: { session: { access_token: "at-new" }, user: { id: "anon-1" } },
          error: null,
        }
  );
  const getSession = vi.fn(async () => ({
    data: { session: { access_token: "at-existing" } },
    error: null,
  }));
  const signOut = vi.fn(async () => ({ error: null }));
  state.client = {
    ...base.client,
    auth: { ...base.client.auth, signInAnonymously, getSession, signOut },
  };
  return { signInAnonymously, getSession, signOut };
}

function post(body: unknown = {}) {
  return POST(
    new Request("http://t/api/demo/start", {
      method: "POST",
      body: JSON.stringify(body),
    })
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  state.client = null;
  state.userId = null;
  state.anonymous = false;
  state.limited = null;
});

describe("POST /api/demo/start", () => {
  it("signs out → anonymous sign-in, seeds with bearer client, sets group cookie", async () => {
    const { signInAnonymously } = setSupa();
    const res = await post({ captchaToken: "tok" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(signInAnonymously).toHaveBeenCalledWith({ options: { captchaToken: "tok" } });
    const jsArgs = vi.mocked(createJsClient).mock.calls[0] as unknown[];
    expect(jsArgs[2]).toMatchObject({
      global: { headers: { Authorization: "Bearer at-new" } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    expect(seedDemoGroup).toHaveBeenCalledWith(seedClientMarker, "anon-1");
    expect(res.headers.get("set-cookie")).toContain("carpool-group=g-demo");
  });

  it("returns 503 when anonymous sign-in is rejected", async () => {
    setSupa({ signInError: { message: "Anonymous sign-ins are disabled", status: 422 } });
    const res = await post({});
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "demo_unavailable" });
    expect(seedDemoGroup).not.toHaveBeenCalled();
  });

  it("returns 500 and signs out when seeding throws", async () => {
    const { signOut } = setSupa();
    vi.mocked(seedDemoGroup).mockRejectedValueOnce(new Error("seed:cars"));
    const res = await post({});
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "demo_seed_failed" });
    expect(signOut).toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledWith("demo seed failed", { stage: "seed:cars" });
  });

  it("returns 409 for a signed-in non-anonymous user", async () => {
    const { signInAnonymously } = setSupa();
    state.userId = "real-user";
    state.anonymous = false;
    const res = await post({});
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "already_signed_in" });
    expect(signInAnonymously).not.toHaveBeenCalled();
  });

  it("refreshes the cookie for an anonymous user with an existing membership", async () => {
    const { signInAnonymously } = setSupa({ member: { group_id: "g-old" } });
    state.userId = "anon-1";
    state.anonymous = true;
    const res = await post({});
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toContain("carpool-group=g-old");
    expect(seedDemoGroup).not.toHaveBeenCalled();
    expect(signInAnonymously).not.toHaveBeenCalled();
  });

  it("seeds with the existing session for an anonymous user with no group", async () => {
    const { signInAnonymously } = setSupa({ member: null });
    state.userId = "anon-1";
    state.anonymous = true;
    const res = await post({});
    expect(res.status).toBe(200);
    expect(signInAnonymously).not.toHaveBeenCalled();
    expect(seedDemoGroup).toHaveBeenCalledWith(seedClientMarker, "anon-1");
  });

  it("passes a rate-limit 429 through", async () => {
    const { signInAnonymously } = setSupa();
    state.limited = NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const res = await post({});
    expect(res.status).toBe(429);
    expect(signInAnonymously).not.toHaveBeenCalled();
  });
});
