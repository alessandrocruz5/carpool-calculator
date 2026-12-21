import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createClient } from "@supabase/supabase-js";

vi.mock("@supabase/supabase-js", () => ({ createClient: vi.fn(() => ({})) }));

import { createAdminClient } from "./admin";

const URL = "https://example.supabase.co";
const SAVED_KEYS = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "SUPABASE_SECRET_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
] as const;

let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(SAVED_KEYS.map((k) => [k, process.env[k]]));
  for (const k of SAVED_KEYS) delete process.env[k];
  process.env.NEXT_PUBLIC_SUPABASE_URL = URL;
  vi.mocked(createClient).mockClear();
});

afterEach(() => {
  for (const k of SAVED_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("createAdminClient", () => {
  it("uses SUPABASE_SECRET_KEY when it is the only key set", () => {
    process.env.SUPABASE_SECRET_KEY = "sb_secret_new";
    expect(createAdminClient()).toBeDefined();
    expect(createClient).toHaveBeenCalledWith(URL, "sb_secret_new", expect.any(Object));
  });

  it("falls back to SUPABASE_SERVICE_ROLE_KEY when it is the only key set", () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "legacy_key";
    createAdminClient();
    expect(createClient).toHaveBeenCalledWith(URL, "legacy_key", expect.any(Object));
  });

  it("prefers SUPABASE_SECRET_KEY when both are set", () => {
    process.env.SUPABASE_SECRET_KEY = "sb_secret_new";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "legacy_key";
    createAdminClient();
    expect(createClient).toHaveBeenCalledWith(URL, "sb_secret_new", expect.any(Object));
  });

  it("falls through an empty SUPABASE_SECRET_KEY to SUPABASE_SERVICE_ROLE_KEY", () => {
    process.env.SUPABASE_SECRET_KEY = "";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "legacy_key";
    createAdminClient();
    expect(createClient).toHaveBeenCalledWith(URL, "legacy_key", expect.any(Object));
  });

  it("throws naming both env vars when neither key is set", () => {
    expect(() => createAdminClient()).toThrow(/SUPABASE_SECRET_KEY.*SUPABASE_SERVICE_ROLE_KEY/);
    expect(createClient).not.toHaveBeenCalled();
  });

  it("throws naming both env vars when both keys are empty strings", () => {
    process.env.SUPABASE_SECRET_KEY = "";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "";
    expect(() => createAdminClient()).toThrow(/SUPABASE_SECRET_KEY.*SUPABASE_SERVICE_ROLE_KEY/);
    expect(createClient).not.toHaveBeenCalled();
  });
});
