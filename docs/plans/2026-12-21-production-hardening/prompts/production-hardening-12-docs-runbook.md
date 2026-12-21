---
type: prompt
plan: "[[2026-12-21-production-hardening]]"
id: 12
unit: SABAY-59
status: todo
model: sonnet
effort: medium
depends_on: [01, 02, 03, 04, 05, 06, 07, 08, 09, 10, 11, 13]
parallel_group: A
files:
  create: []
  modify: [README.md, docs/ops/launch-config.md, docs/ops/uptime.md, docs/ops/environments.md, .env.example]
  delete: []
---
# 12 · Docs + runbook for the hardened, demo-enabled production

## Task
Update the README for a portfolio audience, and bring the ops docs and `.env.example` in line with what Sprint 10 shipped and with the outage lessons.

## Context
Repo: `/home/apa/Code/carpool-calculator`. Production: `https://www.sabay.cc` (the apex `sabay.cc` 308-redirects to www). Read each file fully before editing and keep its existing structure. These docs are for (a) recruiters and engineers skimming the repo and (b) the owner running ops.

**What shipped this sprint (Sprint 10, v2.5.0):**
- `createAdminClient()` accepts `SUPABASE_SECRET_KEY` (preferred) or `SUPABASE_SERVICE_ROLE_KEY`.
- The rate limiter fails open with a throttled `log.error` when Upstash is unreachable.
- `/api/health` `log.error`s on any 503, which pages through Sentry.
- `@sentry/nextjs` patched; `/monitoring` tunnel excluded from the middleware.
- Per-visitor demo:
  - `POST /api/demo/start` uses Supabase anonymous sign-in and seeds a private "Demo carpool".
  - `public.purge_stale_demo_users()` runs hourly through pg_cron (job `demo-purge`) and deletes anonymous users older than 24 h.
  - Anonymous users get 403 on invites, change-email and Sheets export, and `link_member_by_email` refuses anonymous callers in SQL (42501) even when called directly over PostgREST (migration `20261221130000_link_member_reject_anonymous.sql`).
  - The landing page has a "Try the live demo" CTA; the app shows a demo banner.
- OG image at `/opengraph-image`; privacy policy updated.

**Outage post-mortem (2026-12-21)**, for `uptime.md`:
- The keep-alive cron called `/api/health` daily. The route threw before touching the DB, because prod had `SUPABASE_SECRET_KEY` while the code read only `SUPABASE_SERVICE_ROLE_KEY`, and it returned 503 silently. The Supabase free-tier project paused.
- Separately, the Upstash DB disappeared and the rate limiter threw on every write and magic-link request.
- Fixes: the key fallback, loud health failures, the fail-open limiter.
- Lesson: "the cron ran" isn't verification. Check for a **200** and `db:"ok"`.

### 1. `README.md`
Add a top section above the existing content (keep everything below it):
- Title + one-line pitch.
- Badges: CI workflow badge for `.github/workflows/ci.yml`.
- **Live:** `https://www.sabay.cc` · **Try the demo** (no sign-up).
- "What it does" (3 bullets).
- "Engineering highlights", 5–7 bullets drawn from the codebase:
  - the pure, unit-tested cost core `lib/calc.ts`;
  - multi-tenant Postgres RLS as the authorization boundary, with an RLS integration suite;
  - offline-first optimistic stores with an IndexedDB outbox;
  - a PWA with web push;
  - the per-visitor anonymous demo with automatic purge;
  - an observability/hardening posture (Sentry, rate limiting, CSP, health checks).
- A small ASCII architecture flow: UI → Zustand stores → Next.js API routes → Supabase (RLS).
- Leave a `<!-- screenshots -->` placeholder line for the owner to add images.

Don't invent metrics.

### 2. `docs/ops/launch-config.md`
Add a section **"Live demo (anonymous sign-ins)"** covering:
- Enable Supabase → Authentication → Sign In / Providers → **Allow anonymous sign-ins** only after the demo code is deployed **and** both demo migrations are confirmed applied in prod. Merging the code doesn't apply migrations to prod. Run these in the prod SQL Editor first; if either fails, don't enable the toggle:
  - `select pg_get_functiondef('public.link_member_by_email(uuid,text,text)'::regprocedure) ~ 'is_anonymous';` → `true` (`20261221130000_link_member_reject_anonymous.sql`; without it a demo visitor can invite by calling the RPC directly);
  - `select jobname from cron.job where jobname = 'demo-purge';` → one row (`20261221120000_demo_purge.sql`).
- **CAPTCHA order:** set `NEXT_PUBLIC_TURNSTILE_SITE_KEY` in Vercel and redeploy; then turn on Supabase Attack Protection → CAPTCHA (Turnstile secret). Turning CAPTCHA on first breaks password sign-in, magic links **and** the demo. This is the Sprint 7 lesson, now covering one more surface.
- How to verify:
  - `select jobname, schedule from cron.job where jobname='demo-purge';`
  - `select count(*) from auth.users where is_anonymous;` stays bounded.
- How to disable the demo instantly: turn the anonymous toggle off; the button then shows "temporarily unavailable".

Add a subsection **"Rate limiting (Upstash)"**: what happens when it's down (fail open + a Sentry alert, throttled to every 5 min per instance), and how to recreate the DB and replace both env vars.

### 3. `docs/ops/uptime.md`
In "Supabase keep-alive":
- Add the post-mortem paragraph above.
- Change **Verify** to: "Vercel → Cron Jobs → Run, then `curl -s https://www.sabay.cc/api/health` must return 200 with `db:"ok"`. A 503 now pages through Sentry."
- State that the BetterStack monitor (Monitor 1) is required, not optional, because it is the second keep-alive and the only outside-in alarm.

Replace `<prod-url>` examples with `www.sabay.cc` where they're plainly the prod URL.

### 4. `docs/ops/environments.md`
Fix the admin-key name (`SUPABASE_SECRET_KEY`, with the legacy name still accepted). Fix the `CRON_SECRET` line: as of 2026-12-21 it was **missing** in prod and had to be set; it's required for `/api/push/send`.

### 5. `.env.example`
Replace `SUPABASE_SERVICE_ROLE_KEY=` with:
```
# Service-role / secret key (sb_secret_…). SUPABASE_SERVICE_ROLE_KEY is still accepted as a legacy name.
SUPABASE_SECRET_KEY=
```
Under Turnstile, note that the secret goes into the Supabase dashboard (CAPTCHA), not into Vercel: the app never reads `TURNSTILE_SECRET_KEY`. Keep the line but comment it as unused by the app.

## Do not
- Put any secret values, emails or tokens in docs.
- Edit code, `CHANGELOG.md`, `TASKS.md`, `.claude/CLAUDE.md` or plan files (bookkeeping is separate).
- Touch files outside the `files` list.
- Create or switch branches, commit, or push.

## Done when
```bash
npm run lint
npx tsc --noEmit
npm test
grep -n "SUPABASE_SECRET_KEY" .env.example docs/ops/environments.md
grep -n "anonymous" docs/ops/launch-config.md
grep -n "sabay.cc" README.md
```
- The README renders cleanly in a Markdown preview, and every link points to a real path or URL.
