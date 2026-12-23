"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";

type Status = "checking" | "no-session" | "ready" | "saving" | "saved";

/**
 * The session can be gone by submit time (the link opened in two tabs, a
 * sign-out elsewhere). The form can never succeed then, so it gives way to the
 * request-a-new-link state instead of an inline "Auth session missing!".
 */
function isSessionGone(err: unknown): boolean {
  const e = err as { name?: string; status?: number; code?: string } | null;
  return (
    e?.name === "AuthSessionMissingError" ||
    e?.status === 401 ||
    e?.code === "session_not_found"
  );
}

/**
 * Where a password-recovery link lands. /auth/confirm has already set a fresh
 * recovery session in cookies; without one (expired or used link, a bare
 * visit, a demo session) there is nothing to reset, so explain and link back.
 */
export default function ResetPasswordForm() {
  const [status, setStatus] = useState<Status>("checking");
  const [email, setEmail] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const { data } = await createClient().auth.getUser();
        // A demo (anonymous) session must never get the form.
        if (!data.user || data.user.is_anonymous === true) {
          setStatus("no-session");
          return;
        }
        setEmail(data.user.email ?? null);
        setUserId(data.user.id);
        setStatus("ready");
      } catch {
        // Never leave the page stuck on "Checking your link…".
        setStatus("no-session");
      }
    })();
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrMsg(null);
    if (password.length < 8) {
      setErrMsg("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirm) {
      setErrMsg("Passwords don't match.");
      return;
    }
    setStatus("saving");
    try {
      const supabase = createClient();
      // Re-check at submit: the browser's session may have changed since the
      // page loaded (a demo started, or another account signed in, in another
      // tab). Never change a password for anyone but the user shown above.
      const { data } = await supabase.auth.getUser();
      if (!data.user || data.user.is_anonymous === true || data.user.id !== userId) {
        setStatus("no-session");
        return;
      }
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      // The user chose this (plan decision R5): end every other session so a compromised
      // device loses access. Best-effort: the password is already changed, so a failure here must not block.
      await supabase.auth.signOut({ scope: "others" }).catch(() => {});
      setPassword("");
      setConfirm("");
      setStatus("saved");
      window.location.assign("/"); // full reload so middleware routes to /groups or /onboarding as needed
    } catch (err) {
      if (isSessionGone(err)) {
        setStatus("no-session");
        return;
      }
      // Supabase's messages are user-readable (same password, weak/leaked, too short).
      setStatus("ready");
      setErrMsg(err instanceof Error ? err.message : "Couldn't update password.");
    }
  }

  if (status === "checking") {
    return (
      <div className="max-w-sm mx-auto mt-16 space-y-4">
        <h1 className="text-xl font-semibold">Reset password</h1>
        <p className="text-sm text-slate-600">Checking your link…</p>
      </div>
    );
  }

  if (status === "no-session") {
    return (
      <div className="max-w-sm mx-auto mt-16 space-y-4">
        <h1 className="text-xl font-semibold">This reset link isn&apos;t valid anymore</h1>
        <p className="text-sm text-slate-600">
          Reset links expire after a short time and work only once. Request a new one and
          open it in this browser.
        </p>
        <Link
          href="/auth/login?mode=reset"
          className="block text-center w-full bg-brand-600 text-white text-sm rounded-lg px-3 py-2"
        >
          Request a new reset link
        </Link>
      </div>
    );
  }

  if (status === "saved") {
    return (
      <div className="max-w-sm mx-auto mt-16 space-y-4">
        <div className="bg-green-50 border border-green-200 text-green-800 rounded-lg p-3 text-sm">
          Password updated. Taking you to Sabay…
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-sm mx-auto mt-16 space-y-4">
      <h1 className="text-xl font-semibold">Choose a new password</h1>
      {email && (
        <p className="text-sm text-slate-600">
          for <span className="font-medium">{email}</span>
        </p>
      )}
      <form onSubmit={onSubmit} className="space-y-3">
        <input
          type="password"
          required
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="New password"
          className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
        />
        <input
          type="password"
          required
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          placeholder="Confirm new password"
          className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
        />
        <button
          type="submit"
          disabled={status === "saving"}
          className="w-full bg-brand-600 text-white text-sm rounded-lg px-3 py-2 disabled:opacity-60"
        >
          {status === "saving" ? "Saving..." : "Save new password"}
        </button>
        {errMsg && <p className="text-sm text-red-600">{errMsg}</p>}
      </form>
    </div>
  );
}
