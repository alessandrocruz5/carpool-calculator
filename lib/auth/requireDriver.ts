import "server-only";
import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MemberRole } from "@/lib/supabase/types";
import { getRequestUserId, isRequestAnonymous } from "@/lib/auth/claims";

export type GroupAuthCheck =
  | { ok: true; userId: string; role: MemberRole }
  | { ok: false; response: NextResponse };

export type UserCheck =
  | { ok: true; userId: string }
  | { ok: false; response: NextResponse };

export type SimpleAuth = UserCheck;

export type AnonymousCheck = { ok: true } | { ok: false; response: NextResponse };

async function getUserId(supabase: SupabaseClient): Promise<string | null> {
  return getRequestUserId(supabase);
}

function unauthorized(): { ok: false; response: NextResponse } {
  return {
    ok: false,
    response: NextResponse.json({ error: "unauthorized" }, { status: 401 }),
  };
}

export async function requireAuth(supabase: SupabaseClient): Promise<SimpleAuth> {
  const userId = await getUserId(supabase);
  if (!userId) return unauthorized();
  return { ok: true, userId };
}

export async function requireUser(supabase: SupabaseClient): Promise<UserCheck> {
  const userId = await getUserId(supabase);
  if (!userId) return unauthorized();
  return { ok: true, userId };
}

/** Require that the caller is a member of `groupId`. */
export async function requireGroupMember(
  supabase: SupabaseClient,
  groupId: string
): Promise<GroupAuthCheck> {
  const userId = await getUserId(supabase);
  if (!userId) return unauthorized();

  const { data } = await supabase
    .from("members")
    .select("role")
    .eq("group_id", groupId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!data) {
    return {
      ok: false,
      response: NextResponse.json({ error: "not a member" }, { status: 403 }),
    };
  }
  return { ok: true, userId, role: data.role as MemberRole };
}

/** Require that the caller is a driver (role `driver` or `both`) of `groupId`. */
export async function requireGroupDriver(
  supabase: SupabaseClient,
  groupId: string
): Promise<GroupAuthCheck> {
  const r = await requireGroupMember(supabase, groupId);
  if (!r.ok) return r;
  if (r.role !== "driver" && r.role !== "both") {
    return {
      ok: false,
      response: NextResponse.json({ error: "forbidden" }, { status: 403 }),
    };
  }
  return r;
}

/**
 * Refuse Supabase anonymous (demo) sessions on routes that send email or write
 * outside the app. Call AFTER the route's auth/role guard; it does not check
 * authentication itself (no claims → ok, the other guard owns that).
 */
export async function rejectAnonymous(supabase: SupabaseClient): Promise<AnonymousCheck> {
  if (await isRequestAnonymous(supabase)) {
    return {
      ok: false,
      response: NextResponse.json({ error: "not_available_in_demo" }, { status: 403 }),
    };
  }
  return { ok: true };
}
