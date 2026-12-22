# Uptime Monitor Setup

This document describes the uptime monitoring configuration for the Carpool Calculator production deployment.

## Service

**Recommended: [BetterStack](https://betterstack.com/uptime)** (alternative: [Cronitor](https://cronitor.io/))

BetterStack is recommended because it offers:
- Generous free tier (10 monitors at 3-minute intervals; paid plans for 1-minute checks)
- Built-in status pages
- Multi-region checks to reduce false positives
- Native incident management and on-call escalation

## Monitors

Production is `www.sabay.cc` (the apex `sabay.cc` 308-redirects to it).

### Monitor 1 — API Health Check

| Field | Value |
| --- | --- |
| Name | `carpool-calculator — API health` |
| Type | HTTP(S) |
| Method | `GET` |
| URL | `https://www.sabay.cc/api/health` |
| Check interval | **1 minute** |
| Expected status | `200` |
| Alert condition | **2 consecutive failures** |
| Request timeout | 30 seconds |
| Follow redirects | Yes |

### Monitor 2 — Homepage

| Field | Value |
| --- | --- |
| Name | `carpool-calculator — Homepage` |
| Type | HTTP(S) |
| Method | `GET` |
| URL | `https://www.sabay.cc/` |
| Check interval | **5 minutes** |
| Expected status | `200` |
| Expected body | Response is HTML (e.g. contains `<html`) |
| Alert condition | 2 consecutive failures |
| Request timeout | 30 seconds |
| Follow redirects | Yes |

## Supabase keep-alive

- **Why:** Supabase free tier pauses a project after 7 days of inactivity. A paused project takes the whole app down until someone restores it by hand.
- **What:** the Vercel cron in `vercel.json` calls `GET /api/health` daily at `0 1 * * *` (01:00 UTC / 09:00 PHT). The route pings the DB with a `settings` select.
- **Public by design:** `/api/health` is deliberately public. `lib/supabase/middleware.ts` never redirects `/api/*` to the login page, and the route returns only status JSON.
- **Verify:** Vercel → Cron Jobs → Run, then `curl -s https://www.sabay.cc/api/health` must return 200 with `db:"ok"`. A 503 now pages through Sentry.
- **Monitor 1 is required, not optional.** It is the second keep-alive and the only outside-in alarm; if the Vercel cron silently fails, it is the only thing that notices.
- **Post-mortem (2026-12-21):** the daily cron called `/api/health`, but the route threw before touching the DB: prod had `SUPABASE_SECRET_KEY` while the code read only `SUPABASE_SERVICE_ROLE_KEY`, and it returned 503 silently. The Supabase free-tier project paused. Separately, the Upstash DB disappeared and the rate limiter threw on every write and magic-link request. Fixes: the admin client now accepts either key name, `/api/health` `log.error`s on any 503 (which pages through Sentry), and the limiter fails open. **Lesson: "the cron ran" isn't verification. Check for a 200 and `db:"ok"`.**
- **Limits:** the cron runs only on the Production deployment (not staging or previews), and it cannot wake a project that is already paused. Restore that from the Supabase dashboard.

## Alert Channels

| Channel | Destination |
| --- | --- |
| Email | `alessandrorafaelcruz@gmail.com` |

Both monitors should be wired to the email channel above. Additional channels (SMS, Slack, PagerDuty) can be added later if needed.

## Setup Steps

1. Sign in to BetterStack and create a new project for `carpool-calculator`.
2. Under **Monitors → Create monitor**, configure Monitor 1 with the values above.
3. Repeat for Monitor 2.
4. Under **Integrations → Email**, confirm `alessandrorafaelcruz@gmail.com` and attach it to both monitors as an "on-call" or default alert target.
5. Trigger a test incident (pause the monitor or temporarily point to a 500-returning URL) to confirm the email alert is received.
6. Capture screenshots and store them under `docs/ops/screenshots/` (see placeholders below).

## Screenshots

> Replace the placeholders below with actual screenshots once the monitors are live.

- ![Monitor 1 — API health configuration](./screenshots/uptime-monitor-1-api-health.png)
- ![Monitor 2 — Homepage configuration](./screenshots/uptime-monitor-2-homepage.png)
- ![Alert channels — email](./screenshots/uptime-alert-channels.png)
- ![Test alert email received](./screenshots/uptime-test-alert-email.png)

## Runbook

When an alert fires:

1. Open the BetterStack incident page linked in the alert email.
2. Check the latest deploy in the hosting provider dashboard — recent deploy = likely cause.
3. Hit `https://www.sabay.cc/api/health` manually to confirm.
4. Check application logs and the upstream database/provider status pages.
5. If unable to recover within 15 minutes, roll back to the previous deploy.
6. After resolution, file a brief postmortem note in `docs/ops/incidents/`.
