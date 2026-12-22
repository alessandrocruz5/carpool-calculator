import { NextResponse } from "next/server";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { log } from "@/lib/log";

export type RatelimitResult = {
  success: boolean;
  limit: number;
  remaining: number;
  reset: number;
};

export type RatelimiterOptions = {
  /** Number of requests allowed in the window. Defaults to 10. */
  requests?: number;
  /** Window as an Upstash duration string (e.g. "10 s", "1 m"). Defaults to "10 s". */
  window?: Parameters<typeof Ratelimit.slidingWindow>[1];
};

type Limiter = { limit: (identifier: string) => Promise<RatelimitResult> };

const NOOP_LIMITER: Limiter = {
  async limit() {
    return { success: true, limit: 0, remaining: 0, reset: 0 };
  },
};

let cachedRedis: Redis | null | undefined;

// Throttle outage reporting so a dead store doesn't flood Sentry.
const FAILURE_LOG_INTERVAL_MS = 5 * 60 * 1000;
let lastFailureLogAt = 0;

function reportLimiterFailure(key: string, err: unknown): void {
  const now = Date.now();
  if (now - lastFailureLogAt < FAILURE_LOG_INTERVAL_MS) return;
  lastFailureLogAt = now;
  const reason = err instanceof Error ? err.message : String(err);
  log.error("rate limiter unavailable; failing open", { key, reason });
}

function getRedis(): Redis | null {
  if (cachedRedis !== undefined) return cachedRedis;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    cachedRedis = null;
    return null;
  }
  cachedRedis = new Redis({ url, token });
  return cachedRedis;
}

/**
 * Build a rate limiter scoped by `key`. When Upstash env vars are unset, this
 * returns a no-op that always allows the request — keeps local dev working.
 * When the store errors (network, DNS, 5xx, bad token), it fails open: the
 * request is allowed and the outage is reported via a throttled `log.error`.
 */
export function ratelimiter(key: string, opts: RatelimiterOptions = {}): Limiter {
  const redis = getRedis();
  if (!redis) return NOOP_LIMITER;
  const requests = opts.requests ?? 10;
  const window = opts.window ?? "10 s";
  const rl = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(requests, window),
    prefix: `rl:${key}`,
    analytics: false,
  });
  return {
    async limit(identifier: string) {
      let r: Awaited<ReturnType<typeof rl.limit>>;
      try {
        r = await rl.limit(identifier);
      } catch (err) {
        reportLimiterFailure(key, err);
        return { success: true, limit: 0, remaining: 0, reset: 0 };
      }
      // A hanging store doesn't throw: Ratelimit's built-in timeout resolves
      // as allowed with reason "timeout". Report it like any other outage.
      if (r.reason === "timeout") {
        reportLimiterFailure(key, new Error("store timed out"));
      }
      return {
        success: r.success,
        limit: r.limit,
        remaining: r.remaining,
        reset: r.reset,
      };
    },
  };
}

/**
 * Pick a stable identifier for rate-limiting: prefer the authenticated user id,
 * else the first IP from `x-forwarded-for`, else "anonymous".
 */
export function getIdentifier(
  req: { headers: Headers | { get(name: string): string | null } },
  userId?: string | null
): string {
  if (userId) return `user:${userId}`;
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return `ip:${first}`;
  }
  return "anonymous";
}

/**
 * Build a 429 response with a Retry-After header (in seconds) derived from the
 * limiter's reset timestamp.
 */
export function rateLimitedResponse(result: RatelimitResult): NextResponse {
  const retryAfter = Math.max(1, Math.ceil((result.reset - Date.now()) / 1000));
  return NextResponse.json(
    { error: "rate_limited" },
    {
      status: 429,
      headers: {
        "Retry-After": String(retryAfter),
        "X-RateLimit-Limit": String(result.limit),
        "X-RateLimit-Remaining": String(result.remaining),
        "X-RateLimit-Reset": String(result.reset),
      },
    }
  );
}

/**
 * Convenience: run a limiter for `identifier` and return a 429 response when
 * exhausted, or `null` when the request should proceed.
 */
export async function enforceRateLimit(
  key: string,
  identifier: string,
  opts: RatelimiterOptions
): Promise<NextResponse | null> {
  const result = await ratelimiter(key, opts).limit(identifier);
  if (!result.success) return rateLimitedResponse(result);
  return null;
}

/** Test-only: reset memoized Redis client so env changes take effect. */
export function __resetRateLimitForTests() {
  cachedRedis = undefined;
  lastFailureLogAt = 0;
}
