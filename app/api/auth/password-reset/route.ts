import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { enforceRateLimit } from "@/lib/rate-limit";
import { log } from "@/lib/log";
import { resolveSiteUrl } from "@/lib/auth/siteUrl";
import { RESET_PASSWORD_PATH } from "@/lib/auth/resolvePostConfirmRedirect";

export const dynamic = "force-dynamic";

/**
 * Sends Supabase's password-recovery email. Public and signed-out, like
 * /api/auth/magic-link. The answer must never reveal whether an account
 * exists: GoTrue returns 200 for an unknown address (and sends nothing), so
 * every upstream error only a real account can trigger is masked below.
 */
export async function POST(req: Request) {
  // `?? {}` and the typeof check keep a JSON `null` body or a non-string
  // email a 400 instead of an unhandled TypeError.
  const body = ((await req.json().catch(() => null)) ?? {}) as {
    email?: unknown;
    captchaToken?: string;
  };
  const email = (typeof body.email === "string" ? body.email : "").trim().toLowerCase();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return NextResponse.json({ error: "invalid email" }, { status: 400 });
  }

  // Our own limiter answers 429 regardless of whether the account exists, so
  // surfacing it leaks nothing.
  const limited = await enforceRateLimit("auth-password-reset", `email:${email}`, {
    requests: 3,
    window: "1 h",
  });
  if (limited) return limited;

  const supabase = await createClient();
  // `next` tells /auth/confirm the intent even when the code exchange fails
  // (then the recovery type is unknown) so it can show recovery copy. In PKCE
  // mode auth-js stores the verifier with a `/recovery` suffix in this
  // response's cookie, which is how a successful exchange reports recovery.
  const redirectTo = `${resolveSiteUrl(req)}/auth/confirm?next=${encodeURIComponent(
    RESET_PASSWORD_PATH
  )}`;
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo,
    captchaToken: body.captchaToken,
  });
  if (error) {
    const upstream = (error as { status?: number }).status;
    const code = (error as { code?: string }).code;
    // GoTrue's send-time messages can echo the address (e.g. "Email address
    // "<addr>" is invalid"), so it is cut out before anything is logged.
    const meta = { reason: error.message.split(email).join("[email]"), code, status: upstream };
    if (upstream === 429) {
      // GoTrue sends nothing for an unknown address, so any upstream 429
      // (`over_email_send_rate_limit`) only fires for a real account: answer
      // as if sent, or the response leaks existence.
      if (/for security purposes/i.test(error.message)) {
        // The per-user send cooldown: expected and harmless.
        log.warn("password reset throttled upstream", meta);
      } else {
        // Most likely the project-wide email cap: while it holds every reset
        // reports "sent" and nothing goes out, so this must reach Sentry.
        log.error("password reset throttled upstream", meta);
      }
      return NextResponse.json({ ok: true });
    }
    if (
      code === "email_address_invalid" ||
      code === "email_address_not_authorized" ||
      (upstream && upstream >= 500)
    ) {
      // These come from the send itself, which GoTrue only attempts for a
      // real account (an unknown address gets 200 first): surfacing them
      // would leak existence, e.g. known addresses 500 while SMTP is down.
      // Answer as if sent; the error log pages Sentry, as for the email cap.
      log.error("password reset send failed", meta);
      return NextResponse.json({ ok: true });
    }
    // Forward any other 4xx (e.g. a rejected CAPTCHA token) like the
    // magic-link route; a status-less error (no answer from GoTrue, so
    // nothing account-specific) is a 500 that pages via Sentry.
    if (upstream && upstream >= 400 && upstream < 500) {
      log.warn("password reset rejected upstream", meta);
      return NextResponse.json({ error: error.message }, { status: upstream });
    }
    log.error("password reset send failed", meta);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  // Record where the link will send the user back to, so a Redirect URL
  // allowlist substitution can be told apart from the app asking for the
  // wrong host (see the magic-link route). "Requested", not "sent": GoTrue
  // answers the same for an unknown address and sends nothing. No address.
  log.info("password reset requested", { redirectTo });
  return NextResponse.json({ ok: true });
}
