import { NextResponse } from "next/server";
import { createClient as createSupabaseJsClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { getRequestUserId, isRequestAnonymous } from "@/lib/auth/claims";
import { enforceRateLimit, getIdentifier } from "@/lib/rate-limit";
import { GROUP_COOKIE } from "@/lib/group";
import { seedDemoGroup } from "@/lib/demo/seed";
import { log } from "@/lib/log";

export const dynamic = "force-dynamic";

const COOKIE_OPTS = {
  httpOnly: true,
  sameSite: "lax" as const,
  path: "/",
  maxAge: 60 * 60 * 24 * 365,
};

function withGroupCookie(groupId: string): NextResponse {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(GROUP_COOKIE, groupId, COOKIE_OPTS);
  return res;
}

export async function POST(req: Request) {
  const supabase = await createClient();

  let userId = await getRequestUserId(supabase);
  let accessToken: string | null = null;

  if (userId) {
    if (!(await isRequestAnonymous(supabase))) {
      return NextResponse.json({ error: "already_signed_in" }, { status: 409 });
    }
    const { data: member } = await supabase
      .from("members")
      .select("group_id")
      .eq("user_id", userId)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    const existing = (member as { group_id?: string } | null)?.group_id;
    if (existing) return withGroupCookie(existing);
    // Anonymous with no group (e.g. an earlier seed failed): reuse the session.
    const { data } = await supabase.auth.getSession();
    accessToken = data.session?.access_token ?? null;
  }

  const limited = await enforceRateLimit("demo:start", getIdentifier(req), {
    requests: 5,
    window: "1 h",
  });
  if (limited) return limited;

  if (!userId || !accessToken) {
    const body = (await req.json().catch(() => ({}))) as { captchaToken?: string };
    const { data, error } = await supabase.auth.signInAnonymously({
      options: { captchaToken: body?.captchaToken },
    });
    if (error || !data.session || !data.user) {
      log.warn("demo sign-in rejected", {
        reason: error?.message ?? "no session",
        status: (error as { status?: number } | null)?.status,
      });
      return NextResponse.json({ error: "demo_unavailable" }, { status: 503 });
    }
    userId = data.user.id;
    accessToken = data.session.access_token;
  }

  // Separate bearer-token client: seeding runs as the demo user through RLS
  // without depending on the SSR cookie store re-reading this request's cookies.
  // Never the admin/service-role client.
  const seedClient = createSupabaseJsClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    }
  );

  let groupId: string;
  try {
    ({ groupId } = await seedDemoGroup(seedClient, userId));
  } catch (err) {
    log.error("demo seed failed", { stage: (err as Error)?.message });
    try {
      await supabase.auth.signOut();
    } catch {
      // best-effort
    }
    return NextResponse.json({ error: "demo_seed_failed" }, { status: 500 });
  }

  log.info("demo started");
  return withGroupCookie(groupId);
}
