import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";
import { makeSupabase } from "@/lib/test/supabase-mock";
import { enforceRateLimit } from "@/lib/rate-limit";
import { log } from "@/lib/log";

type ResetResult = { error: { message: string; status?: number; code?: string } | null };

const supaState: {
  client: { auth: { resetPasswordForEmail: ReturnType<typeof vi.fn> } } | null;
} = { client: null };

// Controls whether the (mocked) rate limiter short-circuits with a 429.
const rlState: { limited: NextResponse | null } = { limited: null };

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => supaState.client),
}));

vi.mock("@/lib/rate-limit", () => ({
  enforceRateLimit: vi.fn(async () => rlState.limited),
}));

vi.mock("@/lib/log", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { POST } from "./route";

/** Build a mock client whose resetPasswordForEmail resolves to `result`. */
function setSupa(result: ResetResult = { error: null }) {
  const base = makeSupabase({});
  const resetPasswordForEmail = vi.fn(async (_email: string, _opts: unknown) => result);
  const client = {
    ...base.client,
    auth: { ...base.client.auth, resetPasswordForEmail },
  };
  supaState.client = client;
  return resetPasswordForEmail;
}

function post(body: unknown) {
  return POST(
    new Request("http://t/api/auth/password-reset", {
      method: "POST",
      body: JSON.stringify(body),
    })
  );
}

type ResetOpts = { redirectTo: string; captchaToken?: string };

beforeEach(() => {
  vi.clearAllMocks();
  supaState.client = null;
  rlState.limited = null;
});

describe("POST /api/auth/password-reset", () => {
  it("rejects an invalid email before touching Supabase", async () => {
    const reset = setSupa();
    const res = await post({ email: "not-an-email" });
    expect(res.status).toBe(400);
    expect(reset).not.toHaveBeenCalled();
  });

  it("answers 400, not a crash, for a non-string email or a null body", async () => {
    const reset = setSupa();
    expect((await post({ email: 123 })).status).toBe(400);
    expect((await post(null)).status).toBe(400);
    expect(reset).not.toHaveBeenCalled();
  });

  it("normalizes the email and forwards the captchaToken untouched", async () => {
    const reset = setSupa();
    const res = await post({ email: " Ana@Example.com ", captchaToken: "tok-123" });
    expect(res.status).toBe(200);
    expect(reset).toHaveBeenCalledTimes(1);
    const [email, opts] = reset.mock.calls[0] as [string, ResetOpts];
    expect(email).toBe("ana@example.com");
    expect(opts.captchaToken).toBe("tok-123");
  });

  it("sends the link back through /auth/confirm with next=/auth/reset-password", async () => {
    const reset = setSupa();
    await post({ email: "ana@example.com" });
    const [, opts] = reset.mock.calls[0] as [string, ResetOpts];
    const url = new URL(opts.redirectTo);
    expect(url.pathname).toBe("/auth/confirm");
    expect(url.searchParams.get("next")).toBe("/auth/reset-password");
  });

  it("omits the token (undefined) when the client sends none", async () => {
    const reset = setSupa();
    const res = await post({ email: "ana@example.com" });
    expect(res.status).toBe(200);
    const [, opts] = reset.mock.calls[0] as [string, ResetOpts];
    expect(opts.captchaToken).toBeUndefined();
  });

  it("keeps its own rate limit: a limited request 429s before Supabase", async () => {
    const reset = setSupa();
    rlState.limited = NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const res = await post({ email: "ana@example.com", captchaToken: "tok" });
    expect(res.status).toBe(429);
    expect(reset).not.toHaveBeenCalled();
    expect(enforceRateLimit).toHaveBeenCalledWith(
      "auth-password-reset",
      "email:ana@example.com",
      { requests: 3, window: "1 h" }
    );
  });

  it("masks the upstream per-user cooldown 429 as ok and only warns", async () => {
    setSupa({
      error: {
        message: "For security purposes, you can only request this after 60 seconds.",
        status: 429,
      },
    });
    const res = await post({ email: "ana@example.com" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(log.warn).toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });

  it("forwards a Supabase 4xx (e.g. rejected captcha) instead of 500", async () => {
    setSupa({ error: { message: "captcha protection: invalid token", status: 400 } });
    const res = await post({ email: "ana@example.com", captchaToken: "bad" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("captcha protection: invalid token");
  });

  // During an SMTP outage GoTrue 500s only for real accounts (an unknown
  // address gets 200 before any send), so a 5xx must not reach the client.
  it("masks an upstream 5xx as ok but escalates it to error", async () => {
    setSupa({ error: { message: "Error sending recovery email", status: 503 } });
    const res = await post({ email: "ana@example.com" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(log.error).toHaveBeenCalledWith(
      "password reset send failed",
      expect.objectContaining({ status: 503 })
    );
  });

  it.each(["email_address_invalid", "email_address_not_authorized"])(
    "masks the send-time %s rejection as ok and redacts the address",
    async (code) => {
      setSupa({
        error: { message: 'Email address "ana@example.com" is invalid', status: 400, code },
      });
      const res = await post({ email: "ana@example.com" });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect(log.error).toHaveBeenCalledWith(
        "password reset send failed",
        expect.objectContaining({ code, reason: 'Email address "[email]" is invalid' })
      );
    }
  );

  it("maps a status-less Supabase error to a 500 and logs an error", async () => {
    setSupa({ error: { message: "boom" } });
    const res = await post({ email: "ana@example.com" });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("boom");
    expect(log.error).toHaveBeenCalled();
  });

  it("answers ok on success", async () => {
    setSupa();
    const res = await post({ email: "ana@example.com" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(log.info).toHaveBeenCalledWith(
      "password reset requested",
      expect.objectContaining({ redirectTo: expect.stringContaining("/auth/confirm") })
    );
  });

  it("never puts the email address in the logs", async () => {
    setSupa();
    await post({ email: "ana@example.com" });
    setSupa({ error: { message: "captcha protection: invalid token", status: 400 } });
    await post({ email: "ana@example.com" });
    setSupa({ error: { message: "boom" } });
    await post({ email: "ana@example.com" });
    setSupa({ error: { message: "email rate limit exceeded", status: 429 } });
    await post({ email: "ana@example.com" });
    setSupa({
      error: {
        message: "For security purposes, you can only request this after 60 seconds.",
        status: 429,
      },
    });
    await post({ email: "ana@example.com" });
    // An upstream message that echoes the address must be redacted too.
    setSupa({
      error: {
        message: 'Email address "ana@example.com" is invalid',
        status: 400,
        code: "email_address_invalid",
      },
    });
    await post({ email: "ana@example.com" });
    setSupa({ error: { message: "Error sending recovery email", status: 500 } });
    await post({ email: "ana@example.com" });
    const logged = JSON.stringify([
      vi.mocked(log.info).mock.calls,
      vi.mocked(log.warn).mock.calls,
      vi.mocked(log.error).mock.calls,
    ]);
    expect(logged).not.toContain("ana@example.com");
  });

  // The project-wide "emails per hour" cap: still masked (it only fires for a
  // real account), but it must page, since every reset silently fails meanwhile.
  it("masks any other upstream 429 as ok but escalates it to error", async () => {
    setSupa({ error: { message: "email rate limit exceeded", status: 429 } });
    const res = await post({ email: "ana@example.com" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(log.error).toHaveBeenCalledWith(
      "password reset throttled upstream",
      expect.objectContaining({ status: 429 })
    );
  });
});
