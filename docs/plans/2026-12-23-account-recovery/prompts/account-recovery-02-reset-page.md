---
type: prompt
plan: "[[2026-12-23-account-recovery]]"
id: 02
unit: SABAY-62
status: done
model: sonnet
effort: high
depends_on: [01]
parallel_group: B
files:
  create: [app/auth/reset-password/page.tsx, app/auth/reset-password/ResetPasswordForm.tsx]
  modify: [e2e/smoke.spec.ts]
  delete: []
---
# 02 · `/auth/reset-password` page

## Task
Create the page a password-recovery link lands on: `/auth/reset-password`. With a valid, non-anonymous session it lets the user choose a new password. On success it signs out every *other* session and sends the user into the app. Without a valid session it explains that the link is no longer valid and links to a new request. Add one signed-out smoke test.

## Context
Repo: `/home/apa/Code/carpool-calculator`. Next.js 14 App Router, React 18, TypeScript strict, Tailwind (`brand-*` purple scale). Prompt 01 (already merged on this branch) made `/auth/confirm` redirect every recovery link here **with a fresh Supabase session already set in cookies**, and it exported `RESET_PASSWORD_PATH = "/auth/reset-password"` from `lib/auth/resolvePostConfirmRedirect.ts`. You don't need that constant: Next routes by folder.

**The middleware needs no change:** `lib/supabase/middleware.ts:63-78` lets signed-out users reach any `/auth*` path, and `:85-88` treats `/auth*` as a non-page route, so there are no group or onboarding redirects. The root layout (`app/layout.tsx`) renders the page inside the normal app shell, the same as `/auth/login`.

### `app/auth/reset-password/page.tsx` (server component)
Copy `app/auth/login/page.tsx` (10 lines) exactly, plus a title:
```tsx
import type { Metadata } from "next";
import ResetPasswordForm from "./ResetPasswordForm";

export const metadata: Metadata = {
  title: "Reset password — Sabay",
  robots: { index: false, follow: false },
};

export default function ResetPasswordPage() {
  return <ResetPasswordForm />;
}
```

### `app/auth/reset-password/ResetPasswordForm.tsx` (`"use client"`)
Base it on the password section of `app/account/AccountForm.tsx:9-97`, the same validation and Tailwind classes, but as its own component. **Don't edit or import from `AccountForm.tsx`.** Use `createClient` from `@/lib/supabase/client`, and `Link` from `next/link`.

States:
1. **checking**: on mount, `const { data } = await createClient().auth.getUser()`. While pending, render the heading only, or a short "Checking your link…" line. Wrap the call in `try/catch`. A thrown error goes to the **no session** state, so the page never stays on "Checking your link…".
2. **no session**: when `getUser()` threw, or `!data.user || data.user.is_anonymous === true`. A demo (anonymous) session must never get the form. Render:
   - `<h1 className="text-xl font-semibold">This reset link isn't valid anymore</h1>`
   - `<p className="text-sm text-slate-600">Reset links expire after a short time and work only once. Request a new one and open it in this browser.</p>`
   - A primary-style link `<Link href="/auth/login?mode=reset" …>Request a new reset link</Link>`. Use the button classes from `app/auth/error/page.tsx:62-67`. The exact link text matters: the smoke test and prompt 03 rely on it.
3. **ready**: heading `Choose a new password`. A line `for <span className="font-medium">{email}</span>` when `data.user.email` exists. Two `type="password"` inputs with `autoComplete="new-password"`, placeholders "New password" and "Confirm new password", and a submit button "Save new password" (`"Saving..."` while busy). An inline error `<p className="text-sm text-red-600">`.
4. **saved**: a green note (classes from `AccountForm.tsx:65-67`) "Password updated. Taking you to Sabay…".

Submit handler (in this order). Wrap the `updateUser` step in `try/catch` the way `AccountForm.tsx:39-51` does:
```ts
if (password.length < 8) → error "Password must be at least 8 characters."
if (password !== confirm) → error "Passwords don't match."
setStatus("saving");
try {
  const supabase = createClient();
  const { error } = await supabase.auth.updateUser({ password });
  if (error) throw error;
  // The user chose this (plan decision R5): end every other session so a compromised
  // device loses access. Best-effort: the password is already changed, so a failure here must not block.
  await supabase.auth.signOut({ scope: "others" }).catch(() => {});
  setStatus("saved");
  window.location.assign("/"); // full reload so middleware routes to /groups or /onboarding as needed
} catch (err) {
  // Supabase's messages are user-readable (same password, weak/leaked, too short).
  setStatus("ready");
  setErrMsg(err instanceof Error ? err.message : "Couldn't update password.");
}
```
On any failure the button must leave "Saving..." and the form must stay usable.
- Use plain Supabase client calls. Don't use `fetch`/`resilientFetch` or a store: auth calls are client-side in this app (`AccountForm`, `LoginForm`), and a password change must never be queued offline.
- Don't log the password anywhere, and don't keep it in state after success.

### `e2e/smoke.spec.ts`
It currently has one test (`home page loads`). Append:
```ts
test("reset-password page explains an expired link when signed out", async ({ page }) => {
  const response = await page.goto("/auth/reset-password");
  expect(response!.status()).toBeLessThan(500);
  await expect(page).toHaveURL(/\/auth\/reset-password$/);
  await expect(page.getByRole("link", { name: "Request a new reset link" })).toBeVisible();
});
```
Playwright's `webServer` runs `npm run start` (`playwright.config.ts:22-28`), so it needs a production build first. It also needs the Supabase env from `.env.local` (see `e2e/README.md`). If that env isn't available locally, say so in your report: CI runs e2e on the PR.

## Do not
- Touch files outside the `files` list. If you must, stop and report why.
- Edit `app/account/AccountForm.tsx`, the middleware, the layout or `/auth/confirm`.
- Add dependencies, abstractions, shared components or config.
- Create or switch branches, commit, or push.

## Done when
```bash
npm run lint
npx tsc --noEmit
npm test
npm run build
npx playwright test e2e/smoke.spec.ts   # if .env.local has the Supabase vars; otherwise CI

# R5, R4 and R2 static checks (there are no component tests: Vitest runs in node)
grep -n 'scope: "others"' app/auth/reset-password/ResetPasswordForm.tsx   # → 1 hit, after updateUser
grep -n 'is_anonymous' app/auth/reset-password/ResetPasswordForm.tsx      # → the no-session branch
grep -c 'updateUser' app/auth/reset-password/ResetPasswordForm.tsx        # → 1
```
- In the file, `signOut({ scope: "others" })` comes after `updateUser` and before `window.location.assign("/")`. SABAY-62's code-guardian gate checks this order and the anonymous refusal explicitly.
- Signed out, `/auth/reset-password` shows "This reset link isn't valid anymore" and the "Request a new reset link" link, with no redirect to `/auth/login`.
- With a session (sign in locally, then visit the page): a password under 8 characters or a mismatch shows the inline error and makes no network call. A valid password calls `updateUser`, then `signOut({ scope: "others" })`, then navigates to `/`.
