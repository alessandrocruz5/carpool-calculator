---
type: prompt
plan: "[[2026-12-21-production-hardening]]"
id: 11
unit: SABAY-58
status: todo
model: sonnet
effort: medium
depends_on: [10]
parallel_group: B
files:
  create: [app/opengraph-image.tsx]
  modify: [app/layout.tsx, app/legal/privacy/page.tsx]
  delete: []
---
# 11 · OG image, share metadata, privacy policy update

## Task
Give shared links to `https://www.sabay.cc` a proper preview card, and update the privacy policy to match production (anonymous demo sessions, processors).

## Context
Repo: `/home/apa/Code/carpool-calculator`. Next.js 14 App Router. The middleware already lets signed-out requests reach exactly `/opengraph-image` (crawlers have no session).

### 1. `app/opengraph-image.tsx`
Use the file convention with `ImageResponse` from `next/og` (built in; no dependency):
- `export const runtime = "edge"`, `export const alt = "Sabay: fair, per-leg carpool cost splitting"`, `export const size = { width: 1200, height: 630 }`, `export const contentType = "image/png"`.
- A brand card: background `#8200ff` (or a gradient to `#814DB3`), white "Sabay" wordmark (large), the tagline "Split the drive, not the friendship." and a smaller line "Per-leg cost split · driver-favored ratios · offline-ready PWA".
- Use only system fonts (no remote font fetch).

After `npm run build`, check the build output for the route path. If Next emits the image at a path other than exactly `/opengraph-image` (for example with a hash suffix in the pathname), stop and report it, because the middleware allowlist is an exact match.

### 2. `app/layout.tsx` metadata (current, `:23-41`: `title "Sabay"`, `description "Per-leg carpool cost split"`, `appleWebApp`, `icons`)
Keep the existing fields. Add:
```ts
metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://www.sabay.cc"),
title: { default: "Sabay — fair carpool cost splitting", template: "%s — Sabay" },
description: "Split carpool costs per leg with a driver-favored ratio. Track trips, gas, and who's paid. Try the live demo — no sign-up.",
openGraph: { type: "website", siteName: "Sabay", url: "/", title: …, description: … },
twitter: { card: "summary_large_image", title: …, description: … },
```
Don't add `images` manually; the file convention injects it. Check that the existing `title` usage in child pages still composes (e.g. `app/auth/error/page.tsx` sets `title: "Sign-in problem — Sabay"`, which overrides it fully; fine). Don't touch the demo-banner code from prompt 10.

### 3. `app/legal/privacy/page.tsx`
Read the whole page first and match its structure and tone. It currently names Supabase, Vercel, Sentry, Upstash and Google. Add:
- A **Live demo** section: "Try the live demo" creates an anonymous account with no email or name. Sample data is generated for you, visible only to that session, and the account and all its data are deleted automatically within about 24 hours. We don't link it to you.
- In the processors list: **Resend** (sends sign-in and invite emails; processes your email address) and **Cloudflare Turnstile** (bot protection on sign-in and the demo; processes technical signals like IP and browser data under Cloudflare's privacy policy).
- Update the page's "last updated" date to `2026-12-21` if the page shows one.

Plain language. No legal claims beyond what the code does.

## Do not
- Add dependencies or remote font fetches.
- Change `app/legal/terms` or `contact`.
- Touch files outside the `files` list.
- Create or switch branches, commit, or push.

## Done when
```bash
npm run lint
npx tsc --noEmit
npm test
npm run build
```
- `npm run dev`, then `curl -sI http://localhost:3000/opengraph-image` (signed out) returns 200 with `content-type: image/png`. The `/` HTML head contains `og:image`, `og:title` and `twitter:card`.
- `/legal/privacy` mentions the demo, the 24 h deletion, Resend and Cloudflare Turnstile.
