"use client";
import { useRef, useState } from "react";
import {
  Turnstile,
  turnstileEnabled,
  type TurnstileHandle,
} from "@/components/Turnstile";

export function DemoButton({ onBrand = false }: { onBrand?: boolean }) {
  const [working, setWorking] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const turnstileRef = useRef<TurnstileHandle>(null);

  async function start() {
    setWorking(true);
    setErrMsg(null);
    try {
      const res = await fetch("/api/demo/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ captchaToken: captchaToken ?? undefined }),
      });
      if (res.status === 409) {
        window.location.assign("/");
        return;
      }
      if (res.status === 429) {
        throw new Error(
          "Too many demo sessions from this network. Try again later."
        );
      }
      if (res.status === 503) {
        throw new Error("The live demo is temporarily unavailable.");
      }
      const body = (await res.json().catch(() => null)) as
        | { ok?: boolean }
        | null;
      if (!res.ok || !body?.ok) {
        throw new Error("Couldn't start the demo. Please try again.");
      }
      window.location.assign("/");
    } catch (err) {
      // The token is single-use; re-arm the widget so a retry gets a fresh one.
      turnstileRef.current?.reset();
      setCaptchaToken(null);
      setWorking(false);
      setErrMsg(
        err instanceof Error
          ? err.message
          : "Couldn't start the demo. Please try again."
      );
    }
  }

  return (
    <div className="flex flex-col items-center gap-2">
      <Turnstile ref={turnstileRef} onToken={setCaptchaToken} />
      <button
        type="button"
        onClick={start}
        disabled={working || (turnstileEnabled && !captchaToken)}
        className={
          onBrand
            ? "w-full sm:w-auto rounded-lg bg-white px-6 py-3 font-medium text-brand-700 shadow-sm hover:bg-brand-50 transition-colors disabled:opacity-60"
            : "w-full sm:w-auto rounded-lg bg-brand-600 px-6 py-3 text-white font-medium shadow-sm hover:bg-brand-700 transition-colors disabled:opacity-60"
        }
      >
        {working ? "Setting up your demo…" : "Try the live demo"}
      </button>
      {errMsg && (
        <p className={onBrand ? "text-sm text-white" : "text-sm text-red-600"}>
          {errMsg}
        </p>
      )}
      <p
        className={
          onBrand ? "text-xs text-brand-50" : "text-xs text-slate-500"
        }
      >
        No sign-up. Your sample carpool is private and deleted after 24 hours.
      </p>
    </div>
  );
}
