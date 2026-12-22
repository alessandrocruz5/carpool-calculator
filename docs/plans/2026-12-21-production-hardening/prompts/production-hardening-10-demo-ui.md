---
type: prompt
plan: "[[2026-12-21-production-hardening]]"
id: 10
unit: SABAY-58
status: done
model: sonnet
effort: medium
depends_on: [08, 09]
parallel_group: A
files:
  create: [components/landing/DemoButton.tsx, components/DemoBanner.tsx]
  modify: [components/landing/LandingPage.tsx, app/layout.tsx, app/auth/login/LoginForm.tsx]
  delete: []
---
# 10 · Demo CTA, in-app demo banner, login link

## Task
Add a "Try the live demo" button to the public landing page, a persistent demo banner inside the app for anonymous users, and a small demo link on the login page.

## Context
Repo: `/home/apa/Code/carpool-calculator`. The stack is Next.js 14 App Router, Tailwind 3 (brand palette `brand-50…900`; 600 = `#8200ff`) and shadcn (`components/ui/*`, `@base-ui/react`, lucide icons). Toasts: `components/Toast.tsx` (check its API before using it).

**Already merged:**
- `POST /api/demo/start` with body `{ captchaToken?: string }`. Responses:
  - 200 `{ok:true}`: sets session + `carpool-group` cookies.
  - 409 `{error:"already_signed_in"}`.
  - 429 (rate limited).
  - 503 `{error:"demo_unavailable"}`.
  - 500 `{error:"demo_seed_failed"}`.
- The middleware forwards the request header `x-user-anon: 1` (server-controlled; spoofed copies are stripped) when the signed-in user is a Supabase anonymous (demo) user.

**Patterns to copy:**
- `app/auth/login/LoginForm.tsx:11-15, 46-47, 90-131, 207-216`: Turnstile usage.
  - `import { Turnstile, turnstileEnabled, type TurnstileHandle } from "@/components/Turnstile"`
  - `const [captchaToken, setCaptchaToken] = useState<string|null>(null)`
  - `<Turnstile ref={turnstileRef} onToken={setCaptchaToken} />`
  - disable submit while `turnstileEnabled && !captchaToken`
  - on error call `turnstileRef.current?.reset()`
  - a `fetch` POST that requires `body.ok`, then `window.location.assign("/")`
- `components/landing/LandingPage.tsx`: a server component with a header, hero (`<section … text-center>`, `h1`, CTA links to `/auth/login`) and footer CTA.
- `app/layout.tsx:52-56`: `const h = await headers(); const isLanding = h.get("x-landing") === "1";` and it renders the authed shell (header, bottom nav, store hydration) when not landing.
- `components/SignOutButton.tsx`: the sign-out action; reuse it in the banner.

### 1. `components/landing/DemoButton.tsx` (`"use client"`)
- Renders the Turnstile widget (it renders nothing when the site key is unset) and a primary button "Try the live demo". The label changes to "Setting up your demo…" while working.
- On click, POST `/api/demo/start` with `{ captchaToken: captchaToken ?? undefined }`.
  - 200 with `ok` → `window.location.assign("/")`.
  - 409 → `window.location.assign("/")` (already signed in).
  - 429 → "Too many demo sessions from this network. Try again later."
  - 503 → "The live demo is temporarily unavailable."
  - Otherwise → "Couldn't start the demo. Please try again."
  - Reset Turnstile on any error. Show the error inline (`text-sm text-red-600`), like LoginForm.
- Below it, a muted line: "No sign-up. Your sample carpool is private and deleted after 24 hours."

### 2. `components/landing/LandingPage.tsx`
Put `<DemoButton/>` in the hero as the primary CTA, and make the existing "Get started"/sign-in CTA secondary (outline style). Add `<DemoButton/>` to the footer CTA section too. Keep all copy and sections otherwise unchanged.

### 3. `components/DemoBanner.tsx`
A server-renderable component: a thin top bar (`bg-brand-600 text-white text-sm`, safe-area aware, not covering the header) reading "You're exploring a live demo. Data resets within 24 hours." with a `SignOutButton`-based "Exit demo" action and a link "Create your own carpool" → `/auth/login`. Signing out first is required; the link text can say "Exit demo & sign up". It must be accessible (`role="status"`) and the actions keyboard-focusable.

### 4. `app/layout.tsx`
Read `const isDemo = h.get("x-user-anon") === "1";` next to `isLanding`, and render `{isDemo && <DemoBanner/>}` at the top of the authed shell only (never on the landing). Don't change metadata (prompt 11 owns it) or anything else.

### 5. `app/auth/login/LoginForm.tsx`
Under the Terms/Privacy line, add `<p className="text-xs text-slate-500 text-center">Just looking? <Link href="/" className="underline">Try the live demo</Link>.</p>`. Change nothing else.

## Do not
- Call Supabase from these components. The only network call is `fetch("/api/demo/start")`, the same as LoginForm's call to the auth route.
- Change the middleware, API routes, metadata or legal pages.
- Add dependencies.
- Touch files outside the `files` list.
- Create or switch branches, commit, or push.

## Done when
```bash
npm run lint
npx tsc --noEmit
npm test
npm run build
```
- `npm run dev`, then signed out, open `/`: the hero shows "Try the live demo". Clicking it (Supabase anonymous sign-ins on in dev) lands on the app with the banner. "Exit demo" signs out back to `/`.
- A signed-in normal user never sees the banner.
