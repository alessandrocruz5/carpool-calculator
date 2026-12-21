import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { log } from "@/lib/log";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const supabase = createAdminClient();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const { error } = await supabase
      .from("settings")
      .select("group_id")
      .limit(1)
      .abortSignal(controller.signal);
    clearTimeout(timeout);
    if (error) {
      log.error("health: db ping failed", {
        reason: error.message,
        code: (error as { code?: string }).code,
      });
      return NextResponse.json({ status: "degraded", db: "error" }, { status: 503 });
    }
    return NextResponse.json({
      status: "ok",
      db: "ok",
      timestamp: new Date().toISOString(),
    });
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    if (reason.includes("not configured")) {
      log.error("health: admin client misconfigured", { reason });
    } else {
      log.error("health: db ping threw", { reason });
    }
    return NextResponse.json({ status: "degraded", db: "error" }, { status: 503 });
  }
}
