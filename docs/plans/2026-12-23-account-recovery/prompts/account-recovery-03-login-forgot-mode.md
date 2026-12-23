---
type: prompt
plan: "[[2026-12-23-account-recovery]]"
id: 03
unit: SABAY-63
status: todo
model: sonnet
effort: medium
depends_on: [01, 02]
parallel_group: C
files:
  create: []
  modify: [app/auth/login/LoginForm.tsx, app/auth/error/page.tsx, e2e/smoke.spec.ts]
  delete: []
---
# 03 · "Forgot password?" mode + recovery error copy

## Task
1. Add a third mode, `reset`, to the login form. A "Forgot password?" control opens a form (email + Turnstile) that POSTs to the existing `/api/auth/password-reset`, followed by an enumeration-safe "check your email" screen. `/auth/login?mode=reset` opens that mode directly.
2. Make `/auth/error` recovery-aware: with `?flow=recovery` it shows reset-link copy and a "Request a new reset link" button to `/auth/login?mode=reset`.
3. Add two smoke tests.

## Context
Repo: `/home/apa/Code/carpool-calculator`. Next.js 14 App Router, React 18, TypeScript strict, Tailwind. This unit (SABAY-63) is branched from `develop` **after SABAY-62 merged**, and SABAY-62 shipped:
- `POST /api/auth/password-reset`, body `{ email: string, captchaToken?: string }`. It answers `200 { ok: true }` whether or not the account exists (and for every upstream 429, upstream 5xx and send-time email rejection, which only a real account can trigger: SABAY-62 code-guardian fix), `400 { error: "invalid email" }`, `429 { error: "rate_limited" }` from the app limiter (3/h per email), another upstream `4xx { error }` (for example a CAPTCHA rejection), or `500 { error }` only when Supabase gave no answer.
- `/auth/confirm` redirects failed recovery links to `/auth/error?error=<code>&flow=recovery`, where `<code>` is one of `expired | invalid | used | wrong_browser | incomplete`.
- `/auth/reset-password` (signed-out state) links to `/auth/login?mode=reset` with the text "Request a new reset link".

### 1. `app/auth/login/LoginForm.tsx` (228 lines; read it fully first)
Its current structure: `mode: "password" | "magic"` (`:29`), shared `email`/`status`/`errMsg`/`captchaToken` state, `turnstileRef`, `switchMode` (`:46-51`, which resets status, error and captcha but **keeps `email`**), `sendMagicLink` (`:80-121`, which POSTs, maps 429, requires `body.ok`, and resets Turnstile on error), a `status === "sent"` screen (`:123-132`), and two mode branches (`:138-216`).

Changes:
- `type Mode = "password" | "magic" | "reset"`. Initial mode: `params?.get("mode") === "reset" ? "reset" : "password"` (the `params` from `useSearchParams()` already exist at `:27`).
- **Password mode:** add a "Forgot password?" button, `type="button"`, `onClick={() => switchMode("reset")}`, styled `text-sm text-brand-600 underline`. Place it directly under the password `<form>`, above the existing "Email me a sign-in link instead" button.
- **Reset mode** branch (follow the markup of the magic branch at `:181-216`):
  - `<h1>` stays "Sign in" at the top (shared). Under it: `<p className="text-sm text-slate-600">Enter your account email and we&apos;ll send you a link to choose a new password.</p>`
  - A form with `onSubmit={sendResetLink}`: the same email input, `<Turnstile ref={turnstileRef} onToken={setCaptchaToken} />` (**required**: Supabase CAPTCHA protection also guards `/recover`), and a submit button "Send reset link" (`"Sending..."` while working), disabled with the same rule as the other modes (`status === "working" || (turnstileEnabled && !captchaToken)`). Error `<p>`.
  - Below: a button "Back to sign in" → `switchMode("password")`.
- `sendResetLink` is a copy of `sendMagicLink` with: URL `/api/auth/password-reset`; 429 message `"Too many reset requests for this email. Try again in an hour."`; fallback `"Couldn't send the reset link."`; the same `body?.ok` guard (keep its comment's intent: a 2xx of HTML is not success). Don't extract a shared helper.
- **Sent screen:** when `mode === "reset"`, render the heading "Check your email" and the body `If an account exists for <span className="font-medium">{email}</span>, we&apos;ve sent a link to reset your password. Open it in this browser.` Keep the existing magic-link sent copy for the other mode.
- **Copy updates** (only these two):
  - `:72` invalid-credentials message → `"Wrong email or password. Forgot it, or never set one? Use “Forgot password?” below."`
  - `:184-185` magic intro → `We&apos;ll email you a magic sign-in link. First time here? Use this.`
- Use plain `fetch`, not `resilientFetch`. This is the same as the magic link: auth must not queue offline.

### 2. `app/auth/error/page.tsx` (77 lines)
- Accept `searchParams: Promise<{ error?: string | string[]; flow?: string | string[] }>`. `const recovery = (Array.isArray(params.flow) ? params.flow[0] : params.flow) === "recovery";`
- Add `RECOVERY_ERRORS: Record<ErrorCode, { title: string; body: string }>` next to `ERRORS`:
  - expired: "That reset link has expired" / "Password reset links are valid for a short time. Request a new one and use it within a few minutes."
  - invalid: "That reset link isn't valid" / "We couldn't recognise that link. Request a new one below."
  - used: "That reset link was already used" / "Each reset link works only once. Request a new one to choose your password."
  - wrong_browser: "Open the link where you asked for it" / "Reset links only work in the browser that requested them. This one was opened somewhere else — often your email app's built-in browser, or the installed Sabay app. Request a new link from here and open it here."
  - incomplete: "That reset link came through incomplete" / "The reset details were missing from the address, which usually means the link was cut short. Try opening it from the email again, or request a new one."
- `const { title, body } = (recovery ? RECOVERY_ERRORS : ERRORS)[code];`. The button `href` is `recovery ? "/auth/login?mode=reset" : "/auth/login"`, and its label is `recovery ? "Request a new reset link" : "Send a new link"`. Leave the static `metadata` and the "Still stuck?" line unchanged.

### 3. `e2e/smoke.spec.ts`
It has 2 tests after SABAY-62. Append:
```ts
test("login offers a password reset", async ({ page }) => {
  await page.goto("/auth/login");
  await page.getByRole("button", { name: "Forgot password?" }).click();
  await expect(page.getByRole("button", { name: "Send reset link" })).toBeVisible();
});

test("recovery errors offer a new reset link", async ({ page }) => {
  await page.goto("/auth/error?error=expired&flow=recovery");
  await expect(page.getByRole("heading", { name: "That reset link has expired" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Request a new reset link" })).toHaveAttribute("href", "/auth/login?mode=reset");
});
```
Note: with `NEXT_PUBLIC_TURNSTILE_SITE_KEY` set, "Send reset link" is disabled but still visible, so the test holds. Playwright runs `npm run start`, so build first. It needs `.env.local` per `e2e/README.md`. If that env isn't available locally, say so: CI runs e2e on the PR.

## Do not
- Touch files outside the `files` list. If you must, stop and report why.
- Change the password or magic-link submit logic, `ERROR_COPY`, the Terms/demo footer, or any API route.
- Add dependencies, abstractions or config.
- Create or switch branches, commit, or push.

## Done when
```bash
npm run lint
npx tsc --noEmit
npm test
npm run build
npx playwright test e2e/smoke.spec.ts   # if .env.local has the Supabase vars; otherwise CI
```
- `/auth/login` → "Forgot password?" keeps the typed email and shows the reset form. Submitting shows "If an account exists for …". `/auth/login?mode=reset` opens the reset form directly.
- `/auth/error?error=used&flow=recovery` shows the recovery copy and the button to `/auth/login?mode=reset`. `/auth/error?error=used` is unchanged.
- **Sign-in regression (manual, `npm run dev`).** This is the app's only sign-in form, and the e2e smoke tests never submit it. Password sign-in with a real account still lands in the app, and a wrong password shows the new "Forgot password?" copy. "Email me a sign-in link instead" → "Send magic link" still shows the existing "Check … for a sign-in link" screen. If you can't sign in locally, say so in your report so the user runs this check before merging.
