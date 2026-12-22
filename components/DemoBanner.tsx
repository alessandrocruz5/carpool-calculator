import Link from "next/link";
import { SignOutButton } from "@/components/SignOutButton";

// Shown at the top of the authed shell for anonymous (demo) users only.
export function DemoBanner() {
  return (
    <div
      role="status"
      className="bg-brand-600 text-white text-sm px-4 pb-2 pt-[calc(0.5rem+env(safe-area-inset-top))]"
    >
      <div className="max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span>You&apos;re exploring a live demo. Data resets within 24 hours.</span>
        <div className="flex items-center gap-4">
          <SignOutButton className="underline font-medium hover:text-brand-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white">
            Exit demo
          </SignOutButton>
          <Link
            href="/auth/login"
            className="underline font-medium hover:text-brand-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
          >
            Exit demo &amp; sign up
          </Link>
        </div>
      </div>
    </div>
  );
}
