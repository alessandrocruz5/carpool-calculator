import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Sign-in problem — Sabay",
  robots: { index: false, follow: false },
};

type ErrorCode = "expired" | "invalid" | "used" | "wrong_browser" | "incomplete";

const ERRORS: Record<ErrorCode, { title: string; body: string }> = {
  expired: {
    title: "That link has expired",
    body:
      "Sign-in links are valid for a short time. Send a fresh one and use it within a few minutes.",
  },
  invalid: {
    title: "That link isn't valid",
    body:
      "We couldn't recognise that link. It may have been mistyped, or it was issued for a different account.",
  },
  used: {
    title: "That link was already used",
    body:
      "Each sign-in link works only once. Send a new one to sign in again.",
  },
  // The link is fine — it was opened somewhere other than the browser that
  // asked for it, which is where the matching secret lives. Sending a new link
  // from *this* browser is the fix, so the button below already does the right
  // thing; the copy just has to stop calling the link broken.
  wrong_browser: {
    title: "Open the link where you asked for it",
    body:
      "Sign-in links only work in the browser that requested them. This one was opened somewhere else — often your email app's built-in browser. Send a new link from here and open it here, or paste the link into the browser you started in.",
  },
  incomplete: {
    title: "That link came through incomplete",
    body:
      "The sign-in details were missing from the address, which usually means the link was cut short somewhere between the email and your browser. Try opening it from the email again, or send a fresh one.",
  },
};

const RECOVERY_ERRORS: Record<ErrorCode, { title: string; body: string }> = {
  expired: {
    title: "That reset link has expired",
    body:
      "Password reset links are valid for a short time. Request a new one and use it within a few minutes.",
  },
  invalid: {
    title: "That reset link isn't valid",
    body: "We couldn't recognise that link. Request a new one below.",
  },
  used: {
    title: "That reset link was already used",
    body:
      "Each reset link works only once. Request a new one to choose your password.",
  },
  wrong_browser: {
    title: "Open the link where you asked for it",
    body:
      "Reset links only work in the browser that requested them. This one was opened somewhere else — often your email app's built-in browser, or the installed Sabay app. Request a new link from here and open it here.",
  },
  incomplete: {
    title: "That reset link came through incomplete",
    body:
      "The reset details were missing from the address, which usually means the link was cut short. Try opening it from the email again, or request a new one.",
  },
};

function pickError(value: string | string[] | undefined): ErrorCode {
  const v = Array.isArray(value) ? value[0] : value;
  if (v && v in ERRORS) return v as ErrorCode;
  return "invalid";
}

export default async function AuthErrorPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[]; flow?: string | string[] }>;
}) {
  const params = await searchParams;
  const code = pickError(params.error);
  const recovery =
    (Array.isArray(params.flow) ? params.flow[0] : params.flow) === "recovery";
  const { title, body } = (recovery ? RECOVERY_ERRORS : ERRORS)[code];

  return (
    <div className="max-w-sm mx-auto mt-16 space-y-4">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="text-sm text-slate-600">{body}</p>
      <Link
        href={recovery ? "/auth/login?mode=reset" : "/auth/login"}
        className="block text-center w-full bg-brand-600 text-white text-sm rounded-lg px-3 py-2"
      >
        {recovery ? "Request a new reset link" : "Send a new link"}
      </Link>
      <p className="text-xs text-slate-500">
        Still stuck?{" "}
        <Link href="/legal/contact" className="underline">
          Get in touch
        </Link>
        .
      </p>
    </div>
  );
}
