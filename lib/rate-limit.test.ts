import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextResponse } from "next/server";

const { limitMock } = vi.hoisted(() => ({ limitMock: vi.fn() }));

vi.mock("@upstash/ratelimit", () => {
  class Ratelimit {
    limit = limitMock;
    static slidingWindow = vi.fn(() => ({ __stub: "slidingWindow" }));
  }
  return { Ratelimit };
});
vi.mock("@upstash/redis", () => ({ Redis: vi.fn() }));
vi.mock("@/lib/log", () => ({
  log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

import { log } from "@/lib/log";
import {
  getIdentifier,
  ratelimiter,
  enforceRateLimit,
  __resetRateLimitForTests,
} from "./rate-limit";

function makeReq(headers: Record<string, string>) {
  return { headers: new Headers(headers) };
}

describe("getIdentifier", () => {
  it("prefers authenticated user id", () => {
    const req = makeReq({ "x-forwarded-for": "1.2.3.4" });
    expect(getIdentifier(req, "user-abc")).toBe("user:user-abc");
  });

  it("falls back to first x-forwarded-for IP when no user id", () => {
    const req = makeReq({ "x-forwarded-for": "1.2.3.4, 10.0.0.1" });
    expect(getIdentifier(req)).toBe("ip:1.2.3.4");
  });

  it("trims whitespace around the first forwarded IP", () => {
    const req = makeReq({ "x-forwarded-for": "  5.6.7.8 ,  9.9.9.9" });
    expect(getIdentifier(req)).toBe("ip:5.6.7.8");
  });

  it("returns 'anonymous' when neither user id nor xff is present", () => {
    expect(getIdentifier(makeReq({}))).toBe("anonymous");
  });

  it("treats empty user id as missing", () => {
    const req = makeReq({ "x-forwarded-for": "1.2.3.4" });
    expect(getIdentifier(req, "")).toBe("ip:1.2.3.4");
    expect(getIdentifier(req, null)).toBe("ip:1.2.3.4");
  });
});

describe("ratelimiter no-op fallback", () => {
  const originalUrl = process.env.UPSTASH_REDIS_REST_URL;
  const originalToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  beforeEach(() => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    __resetRateLimitForTests();
  });

  afterEach(() => {
    if (originalUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = originalUrl;
    if (originalToken !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = originalToken;
    __resetRateLimitForTests();
  });

  it("allows every request when env vars are unset", async () => {
    const rl = ratelimiter("test");
    for (let i = 0; i < 25; i++) {
      const r = await rl.limit("user:anyone");
      expect(r.success).toBe(true);
    }
  });

  it("still no-ops when only one of the two env vars is set", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
    __resetRateLimitForTests();
    const rl = ratelimiter("partial");
    const r = await rl.limit("user:x");
    expect(r.success).toBe(true);
  });
});

describe("ratelimiter with Upstash configured", () => {
  const originalUrl = process.env.UPSTASH_REDIS_REST_URL;
  const originalToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  const logError = vi.mocked(log.error);

  beforeEach(() => {
    process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "test-token";
    __resetRateLimitForTests();
    limitMock.mockReset();
    logError.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = originalUrl;
    else delete process.env.UPSTASH_REDIS_REST_URL;
    if (originalToken !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = originalToken;
    else delete process.env.UPSTASH_REDIS_REST_TOKEN;
    __resetRateLimitForTests();
  });

  it("fails open when the store throws", async () => {
    limitMock.mockRejectedValue(new TypeError("fetch failed"));
    await expect(ratelimiter("k").limit("id")).resolves.toEqual({
      success: true,
      limit: 0,
      remaining: 0,
      reset: 0,
    });
    await expect(enforceRateLimit("k", "id", {})).resolves.toBeNull();
    expect(limitMock).toHaveBeenCalledTimes(2);
  });

  it("logs the outage at most once per 5 minutes", async () => {
    vi.useFakeTimers();
    const start = new Date("2026-01-01T00:00:00Z").getTime();
    vi.setSystemTime(start);
    limitMock.mockRejectedValue(new TypeError("fetch failed"));

    await ratelimiter("k").limit("id");
    await ratelimiter("k").limit("id");
    expect(logError).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledWith("rate limiter unavailable; failing open", {
      key: "k",
      reason: "fetch failed",
    });

    vi.setSystemTime(start + 5 * 60 * 1000);
    await ratelimiter("k").limit("id");
    expect(logError).toHaveBeenCalledTimes(2);
  });

  it("reports a store timeout (resolved as allowed) as an outage", async () => {
    limitMock.mockResolvedValue({
      success: true,
      limit: 0,
      remaining: 0,
      reset: 0,
      pending: Promise.resolve(),
      reason: "timeout",
    });
    await expect(enforceRateLimit("k", "id", {})).resolves.toBeNull();
    expect(logError).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledWith("rate limiter unavailable; failing open", {
      key: "k",
      reason: "store timed out",
    });
  });

  it("returns a 429 with Retry-After when the limit is exhausted", async () => {
    const reset = Date.now() + 60_000;
    limitMock.mockResolvedValue({ success: false, limit: 3, remaining: 0, reset });
    const res = await enforceRateLimit("k", "id", { requests: 3, window: "1 m" });
    expect(res).toBeInstanceOf(NextResponse);
    expect(res!.status).toBe(429);
    expect(Number(res!.headers.get("Retry-After"))).toBeGreaterThanOrEqual(59);
    expect(res!.headers.get("X-RateLimit-Limit")).toBe("3");
    expect(res!.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(res!.headers.get("X-RateLimit-Reset")).toBe(String(reset));
    expect(await res!.json()).toEqual({ error: "rate_limited" });
    expect(logError).not.toHaveBeenCalled();
  });

  it("returns null when the request is allowed", async () => {
    limitMock.mockResolvedValue({
      success: true,
      limit: 3,
      remaining: 2,
      reset: Date.now() + 60_000,
    });
    await expect(enforceRateLimit("k", "id", {})).resolves.toBeNull();
    expect(logError).not.toHaveBeenCalled();
  });
});
