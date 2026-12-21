import { describe, it, expect, vi, beforeEach } from "vitest";
import { createAdminClient } from "@/lib/supabase/admin";
import { log } from "@/lib/log";

vi.mock("@/lib/supabase/admin");
vi.mock("@/lib/log", () => ({
  log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

import { GET } from "./route";

function fakeAdmin(result: { error: { message: string; code?: string } | null }) {
  const abortSignal = vi.fn(async () => result);
  const limit = vi.fn(() => ({ abortSignal }));
  const select = vi.fn(() => ({ limit }));
  const from = vi.fn(() => ({ select }));
  return { from } as unknown as ReturnType<typeof createAdminClient>;
}

beforeEach(() => {
  vi.mocked(createAdminClient).mockReset();
  vi.mocked(log.error).mockClear();
});

describe("GET /api/health", () => {
  it("returns 200 ok when the db ping succeeds", async () => {
    vi.mocked(createAdminClient).mockReturnValue(fakeAdmin({ error: null }));
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ status: "ok", db: "ok" });
    expect(typeof body.timestamp).toBe("string");
    expect(log.error).not.toHaveBeenCalled();
  });

  it("returns 503 degraded and logs once when the query errors", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({ error: { message: "x", code: "PGRST000" } })
    );
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "degraded", db: "error" });
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledWith("health: db ping failed", {
      reason: "x",
      code: "PGRST000",
    });
  });

  it("returns 503 degraded and logs misconfiguration when the admin client is not configured", async () => {
    vi.mocked(createAdminClient).mockImplementation(() => {
      throw new Error(
        "NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY/SUPABASE_SERVICE_ROLE_KEY not configured"
      );
    });
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "degraded", db: "error" });
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledWith(
      "health: admin client misconfigured",
      expect.objectContaining({ reason: expect.stringContaining("not configured") })
    );
  });

  it("returns 503 degraded and logs once when the ping throws", async () => {
    vi.mocked(createAdminClient).mockImplementation(() => {
      throw new Error("network down");
    });
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "degraded", db: "error" });
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledWith("health: db ping threw", { reason: "network down" });
  });
});
