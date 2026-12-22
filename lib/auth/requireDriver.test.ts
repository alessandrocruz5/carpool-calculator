import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { rejectAnonymous } from "@/lib/auth/requireDriver";

function fake(data: { claims: Record<string, unknown> } | null): SupabaseClient {
  return { auth: { getClaims: vi.fn().mockResolvedValue({ data }) } } as unknown as SupabaseClient;
}

describe("rejectAnonymous", () => {
  it("rejects anonymous sessions with 403", async () => {
    const r = await rejectAnonymous(fake({ claims: { sub: "u1", is_anonymous: true } }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.response.status).toBe(403);
      expect(await r.response.json()).toEqual({ error: "not_available_in_demo" });
    }
  });

  it("allows is_anonymous false", async () => {
    expect(await rejectAnonymous(fake({ claims: { sub: "u1", is_anonymous: false } }))).toEqual({ ok: true });
  });

  it("allows claims without is_anonymous", async () => {
    expect(await rejectAnonymous(fake({ claims: { sub: "u1" } }))).toEqual({ ok: true });
  });

  it("allows null data", async () => {
    expect(await rejectAnonymous(fake(null))).toEqual({ ok: true });
  });
});
