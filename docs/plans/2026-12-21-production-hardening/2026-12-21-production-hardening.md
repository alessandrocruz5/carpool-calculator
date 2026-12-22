---
type: plan
kind: feature
status: done
repo: carpool-calculator
delivery: pr
base: develop
sprint: 10
epic:
created: 2026-12-21
risk: high
prompts: 13
graph_built: none
tags: [plan]
---
# Production hardening + live portfolio demo

## Request
> production hardening. we need to ensure that this app is ready to be looked at and interacted with live. i am planning to release a portfolio website and this is one of the projects i want to really highlight. this will potentially be a live product as well so other people will really get to use it. i currently cant log in. but be sure to examine other things as well.

| # | Requirement |
|---|---|
| R1 | Sign-in works in production at `https://www.sabay.cc`: password sign-in and magic link both complete and land on the app. |
| R2 | The failures that caused the outage can't recur silently. The keep-alive cron really reaches Supabase. A missing admin key, a dead rate-limit store or a DB failure is logged at `error` level, which pages through Sentry, instead of just returning a 500/503. Writes stay available when the rate-limit store is down. |
| R3 | A portfolio visitor can try the app live without giving an email. "Try the live demo" opens a private, pre-seeded sample carpool that only that visitor can see. It is deleted automatically within about 25 h. It can't send email (invites, email change) or write to the owner's Google Sheet. It can't invite or link members even by calling `link_member_by_email` directly over PostgREST. |
| R4 | The app presents well as a portfolio piece: the landing page has a demo CTA, the app shows a clear in-demo banner, shared links render an Open Graph preview, and the README is portfolio-grade. |
| R5 | The dependency and edge posture is patched within the current major: the critical `@sentry/nextjs` tunnel-route advisory is fixed, the `/monitoring` tunnel no longer runs the auth middleware, the `shadcn` CLI is out of production dependencies, and non-breaking `npm audit fix` is applied. |
| R6 | The privacy policy reflects what production actually does: anonymous demo sessions and their 24 h deletion, plus the processors the app uses (Resend email, Cloudflare Turnstile). |

## Context used
- **Live: Supabase MCP `list_projects`**: project `sabay` (`vcmarwmweysxqhhgdcwc`) has `status: INACTIVE`. It's paused, so every auth call fails. **This is the primary reason sign-in fails.**
- **Live: Vercel MCP `filter_project_envs`** (names only; no values read): prod has `SUPABASE_SECRET_KEY` but no `SUPABASE_SERVICE_ROLE_KEY`. It also has no `CRON_SECRET` and no `NEXT_PUBLIC_TURNSTILE_SITE_KEY`. Stale `DRIVER_KEY` and `NEXT_PUBLIC_REQUIRE_AUTH` are present but nothing reads them. `GOOGLE_PRIVATE_KEY` and `DRIVER_KEY` are flagged `readable-secret`.
- Code: `lib/supabase/admin.ts:39-45`: `createAdminClient()` reads only `SUPABASE_SERVICE_ROLE_KEY` and throws when it's missing. `.env.local` also uses `SUPABASE_SECRET_KEY`, so local admin routes are broken too.
- Code: `app/api/health/route.ts:6-28`: the throw is caught, and the route returns 503 without contacting Supabase and without logging. **The Sprint 9 keep-alive cron (`vercel.json`, `0 1 * * *`) therefore never produced DB traffic, and the project paused.**
- Grep `createAdminClient`: 6 other prod surfaces are broken by the same mismatch: `app/api/members/route.ts:59,137` (invites, email lookup), `app/api/payments/route.ts:124,255,288`, `app/api/disputes/route.ts:94`, `app/api/account/delete/route.ts:23`, `app/api/account/export/route.ts`, and `app/api/push/send/route.ts` + `lib/push.ts`.
- **Live: Vercel MCP `get_runtime_errors` (7 d)**: `TypeError: fetch failed … getaddrinfo ENOTFOUND driving-hornet-137745.upstash.io` on `/api/auth/magic-link`, last seen 2026-12-21T01:24Z (the user's attempt today). The Upstash DB is gone.
- Code: `lib/rate-limit.ts:57-66,110-118`: `rl.limit()` has no try/catch, so a dead store throws. Grep finds **24 `enforceRateLimit` call sites**, which is every mutating route plus `/api/auth/magic-link`. All of them return a 500 while Upstash is unreachable.
- Code: `app/api/push/send/route.ts:9-17`: `CRON_SECRET` unset → `authorized()` returns false → the push cron always gets a 401.
- Code: `next.config.mjs` `tunnelRoute: "/monitoring"` and `middleware.ts:9-12`: the matcher doesn't exclude `/monitoring`, so a signed-out client's Sentry envelope gets a 307 to `/auth/login` and is lost. Signed-in envelopes trigger member lookups and a possible `/groups` redirect (`lib/supabase/middleware.ts:145-155`).
- `npm audit --omit=dev`: 4 critical, 17 high.
  - `@sentry/nextjs` 10.54.0: "Middleware Bypass when using Tunnel route" (critical, fixed in-major).
  - `next` 14.2.35: fixable only by a major upgrade (deferred).
  - `shadcn` in `dependencies` pulls in `@modelcontextprotocol/sdk`, `hono`, `body-parser` and more. Grep finds no runtime import of `shadcn` in `app/`, `components/` or `lib/`.
- Baseline: `npx tsc --noEmit` passes, `npm run lint` passes (1 pre-existing warning in `app/log/page.tsx:52`), and `npm test` passes (314/316, 2 skipped).
- `git rev-list`: `origin/main` = `origin/develop` + nothing. Local `develop` is 1 commit behind `origin/develop` (`b42aa5b`, README only). **Pull before building.**
- Code: `supabase/migrations/20260522023800_group_rpcs.sql:11-42`: `create_group(p_name)` (security definer) inserts a group, a `members` row with role `both` and a default `settings` row, and returns the id. The seeder reuses it.
- Code: `supabase/migrations/20260530015847_schedule_audit_log_prune.sql`: precedent for `create extension if not exists pg_cron` + `cron.schedule` in a migration, running a secdef function with EXECUTE revoked from client roles.
- Code: FKs to `auth.users` **without** `on delete cascade`:
  - `groups.owner_user_id` (`20260522023400_groups_profiles_cars.sql:7`)
  - `cars.owner_user_id` (`:47`)
  - `trips.driver_user_id` (`20260522023600_multitenancy_columns.sql:52`)
  - `member_invites.invited_by` (`:137`)
  - `fillups.owner_user_id` (`20260522082239_fillups_owner.sql:3`)

  The purge must delete these first. **Group-scoped tables do not cascade from `groups`** (corrected by the Codex audit, 2026-12-21): `20260522023600_multitenancy_columns.sql:42-48,80,107` adds `group_id references groups(id)` with no `on delete` action on `passengers`, `gas_prices`, `fillups`, `trips`, `trip_legs`, `trip_leg_riders`, `trip_payments`, `members` and `settings`. Only `member_invites`, `trip_disputes` and `audit_log` cascade. `trip_payments`/`trip_leg_riders` → `passengers` is `restrict`. Audit triggers on `trips`/`trip_legs`/`trip_leg_riders` write `audit_log` rows on delete.
- Code: `supabase/migrations/20260620120000_invite_case_insensitive_self_heal.sql:44-133`: the latest `link_member_by_email(uuid, text, text)` definition (security definer; `is_group_driver` check; adds an existing user to `members` or writes `member_invites` plus a "Pending invite" passenger; grants to `authenticated`, revoked from `anon`). It has no anonymous check. A demo user owns their group (role `both`), so the driver check passes when they call the RPC directly. Its only app caller is `app/api/members/route.ts:100`; the unit tests mock the RPC (`app/api/members/route.test.ts:161-273`).
- Code: `lib/test/rls.integration.test.ts:22,37-100`: the gated suite, `signedInAs()`, and the admin `mkUser`/`mkGroup` seeders. Reused for the RPC denial and regression cases.
- Code: `app/api/trips/route.ts:61-394`: `POST` holds about 330 lines of inline validation, snapshot freezing, mileage, legs/riders persistence, `calcDay` and the `trip_payments` upsert. `:132` rejects creates outside `isWithinRetroWindow`, so seeded past-dated trips would be refused. 23 route tests are in `app/api/trips/route.test.ts`.
- Code: `lib/auth/claims.ts:24-29` (`getRequestUserId`, `React.cache`-memoized `getClaims`), `lib/auth/requireDriver.ts:7-40` (discriminated-union guards). The pattern to copy for the anonymous guard.
- Code: `lib/supabase/middleware.ts:185-207`: trusted request headers are stripped, then set server-side (`x-user-id`, `x-user-role`, `x-member-exists`, `x-landing`). `app/layout.tsx:52-56` reads them. The pattern for `x-user-anon`.
- Code: `app/api/groups/switch/route.ts:36-43`: how the `carpool-group` cookie is set (`httpOnly`, `lax`, 1 year). `lib/group.ts:7` `GROUP_COOKIE`.
- Code: `app/api/auth/magic-link/route.ts:28-50`: the server-side `signInWithOtp` with `captchaToken` passthrough and upstream 4xx forwarding. The pattern for the demo route.
- Code: `lib/log.ts:45-78`: `log.error` also calls `Sentry.captureException`.
- Note: TASKS.md Sprint 7: Turnstile deploy-then-toggle sequencing risk; magic-link limited to 3/h/email. Sprint 9: the keep-alive decision explicitly rejected `pg_cron` for keep-alive because DB-internal jobs don't count as API activity. That doesn't apply to the purge job.
- Note: `docs/ops/launch-config.md` (SMTP, Site URL / Redirect URL allowlist, Turnstile sequencing) and `docs/ops/uptime.md` (BetterStack monitor documented, screenshots still placeholders, so probably never set up).
- Note: `docs/ops/environments.md:37` claims `CRON_SECRET` is set in prod. **That's false today** (see the env listing above).
- Graph: none (`graphify-out/` is absent). Blast radius computed with grep.

## Options
**Demo access for portfolio visitors**

| Option | Cost | Time | Risk | Maintenance | Compliance |
|---|---|---|---|---|---|
| A. Per-visitor demo (anonymous sign-in → private seeded group → 24 h purge) | 4 units | ~2–3 d | Medium: new auth path, purge migration | Low: pg_cron purge is self-running | Anonymous sessions disclosed in the privacy policy; no PII collected |
| B. Shared demo account, reset nightly | 1–2 units | ~1 d | High reputational risk: any visitor can deface what the next recruiter sees | Reset job | Shared credential |
| C. No demo; polish signup | 1 unit | ~½ d | Low | None | — |

**Recommendation:** A. Visitors are isolated by the existing group RLS, nothing is shared, and nothing can be vandalised. **Chosen:** A (2026-12-21).

**Framework upgrade:** Next 14 → 15/16 now vs. a separate sprint. **Recommendation and choice:** defer. It touches every route and page, React 19 and the PWA plugin. This sprint patches what's patchable within the current major.

**Supabase tier:** free + hardened keep-alive + external monitor vs. Pro ($25/mo). **Recommendation and choice:** stay on free and harden. Flag: the free tier has no backups (see Non-goals).

**Ops execution:** Claude runs Phase 0 through the Vercel/Supabase MCP, confirming each step with the user. The user handles anything that needs a secret value (Upstash, `CRON_SECRET`, Turnstile).

## Decisions
- **The admin key resolves from either name.** `createAdminClient()` reads `SUPABASE_SECRET_KEY ?? SUPABASE_SERVICE_ROLE_KEY`. Prod, `.env.local` and Supabase's 2025 key naming (`sb_secret_…`) all say `SUPABASE_SECRET_KEY`; the code is the outlier. Accepting both fixes prod with no secret handling, keeps older envs (RLS CI uses separate vars) working, and costs one line. The thrown message names both.
- **The rate limiter fails open.** On any store error, the request is allowed, and `log.error` fires at most once per 5 minutes per server instance (no Sentry storm). This favours availability: Supabase Auth has its own email/OTP limits, and Turnstile covers bots. A dead Redis must never take down sign-in and every write again. The NOOP path for unset env is unchanged.
- **Health failures are loud.** `/api/health` keeps its exact JSON contract (`{status:"degraded", db:"error"}` with 503). Before returning, it calls `log.error`, with distinct messages for "admin client misconfigured" and "db ping failed". The daily cron then pages through Sentry instead of failing silently for weeks.
- **Demo = Supabase anonymous sign-in, server-side.** `POST /api/demo/start` calls `supabase.auth.signInAnonymously({ options: { captchaToken } })` on the SSR server client, which sets the session cookies on the response. It mirrors `/api/auth/magic-link`. It then seeds with a **separate** supabase-js client authorised by `Authorization: Bearer <session.access_token>` and the publishable key. All seed writes go through RLS as the demo user, and the route doesn't depend on the SSR cookie store re-reading cookies it just wrote. No service role is used for seeding.
- **Seeding reuses the real write path.** The trips `POST` body moves into `lib/trips/persistTrip.ts` (a move-only refactor), with `opts.enforceRetroWindow` (default `true`). The route keeps byte-identical behaviour. The seeder passes `false` so past-dated sample trips get real snapshots and real `trip_payments` from `calcDay`. This keeps a single source of truth for money (`lib/calc.ts` stays untouched and pure).
- **Purge = `public.purge_stale_demo_users(p_max_age interval default '24 hours')`** (security definer), scheduled hourly by `pg_cron` (`'demo-purge'`, `'15 * * * *'`). It's the precedent from `schedule_audit_log_prune`. EXECUTE is revoked from `public`, `anon` and `authenticated`, and granted to `service_role` (for tests and manual runs). It selects only `auth.users where is_anonymous`. Because `group_id` FKs don't cascade, it deletes in explicit FK order: the owned groups' trips first (while the group exists, for the audit triggers), then the other group-scoped rows (fillups before cars, payments/riders before passengers, trips before gas prices), then the groups. Next it detaches (nulls) any references from groups the user doesn't own, never deleting another group's data, except invites they authored (`invited_by` is `not null`). Then it deletes their cars, then the users, and returns the count of deleted users. The RLS case seeds a fully populated demo plus a cross-group reference and asserts zero residual rows (Codex audit, 2026-12-21).
- **Anonymous users are blocked from email-sending and external-write routes** by a new `rejectAnonymous(supabase)` guard (403 `{error:"not_available_in_demo"}`):
  - `POST /api/members` (invite email)
  - `POST /api/account/change-email` (confirmation email to an arbitrary address)
  - `POST /api/sheets/export` (writes to the owner's Google Sheet)
- **Defence in depth for invites (user request, 2026-12-21).** A new forward migration `20261221130000_link_member_reject_anonymous.sql` redefines `link_member_by_email` with `if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then raise exception 'forbidden: not available in demo' using errcode = '42501'` as its first statement. The rest of the body is byte-identical to `20260620120000`, and the grants are re-asserted. The historical migration isn't edited. It ships in SABAY-54 with the purge migration, so both demo DB changes share one code-guardian review and one `run-rls-tests` run, and so the two prompts that edit `lib/test/rls.integration.test.ts` run in sequence on one branch.
- **Demo detection for the UI** uses a new server-set `x-user-anon: 1` request header. It's stripped first and set only from verified claims, the same pattern as `x-user-id`. The layout then renders `<DemoBanner/>` with no extra Supabase call.
- **The OG image** is `app/opengraph-image.tsx` (built-in `next/og`, no new dependency). The middleware lets signed-out requests reach it, because crawlers have no session.
- **Demo start contract:**
  - 200 `{ok:true}`, with session cookies and the `carpool-group` cookie.
  - 409 `{error:"already_signed_in"}` for a signed-in **non-anonymous** user (never clobber a real session).
  - 200 `{ok:true}` re-using an existing anonymous session that already has a group.
  - 429 from the IP limiter (5/h, fails open).
  - 503 `{error:"demo_unavailable"}` when Supabase rejects anonymous sign-in (toggle off or CAPTCHA rejected).
  - 500 `{error:"demo_seed_failed"}`, after a best-effort `signOut()`, when seeding fails. The orphaned anonymous user is reclaimed by the purge.
- Jira key `SABAY` and base `develop` come from TASKS.md (the repo CLAUDE.md has no `## Project` / `## Workflow`), as in Sprint 9. Sprint 10 targets **v2.5.0**.

**Assumptions:** (for `/audit-plan` to challenge)
- The JWT carries `is_anonymous: true` for anonymous users and `getClaims()` exposes it. This is Supabase-documented behaviour.
- The paused project is within Supabase's restore window (90 days for the free tier). The last confirmed traffic is early November.
- Once restored, auth config is intact: Site URL `https://www.sabay.cc`, Redirect URLs include `https://www.sabay.cc/auth/confirm`, and Resend SMTP is configured. Phase 0 verifies this by hand.
- The RLS integration project (`RLS_TEST_*`) can have "Allow anonymous sign-ins" enabled so the anonymous-session cases in prompts 04 and 13 can run. If it can't, those cases return early with a warning, like the rest of that suite skips without env. Note that the audit/CI then has no automated proof of the RPC denial.
- `auth.jwt() ->> 'is_anonymous'` is populated inside a `security definer` function called over PostgREST (`auth.jwt()` reads the `request.jwt.claims` GUC, which doesn't depend on the definer role). Prompt 13's integration test proves this.
- Demo users count toward Supabase's free MAU quota (50k). With the 24 h purge, that's negligible at portfolio scale.

**Non-goals:**
- Next.js 15/16 + React 19 upgrade and a PWA plugin swap (their own sprint; clears the remaining `next`/`postcss`/`workbox` advisories).
- Converting an anonymous demo user into a permanent account (the banner offers "sign out & create an account" instead).
- Supabase Pro / automated backups. `docs/ops/backups.md` documents a `pg_dump` workflow that doesn't exist. Flagged for a follow-up.
- Fixing the pre-existing lint warning in `app/log/page.tsx:52`.
- Updating the stale `CRON_SECRET` claim in `docs/ops/environments.md` beyond the one line prompt 12 corrects.
- Changing `lib/calc.ts` or any money logic.
- PH Data Privacy Act NPC registration. At current scale it's likely below the thresholds; flagged for the user to confirm before a broad launch.

## Phase 0: Ops unblock (no PR; Claude via MCP, confirming each step, plus user dashboard steps)
Run immediately, before any unit. It restores R1 for password sign-in on its own.

| # | Step | Who | Verify |
|---|---|---|---|
| 0.1 | Restore Supabase project `sabay` (`restore_project`). | Claude (confirm) | `list_projects` shows `ACTIVE_HEALTHY`; `execute_sql select 1`. |
| 0.2 | Run `get_advisors` (security + performance). Record new findings in this plan's Log. | Claude | Findings listed. |
| 0.3 | Vercel: add `SUPABASE_SERVICE_ROLE_KEY` with the same value as `SUPABASE_SECRET_KEY` (a stopgap until SABAY-52 ships). | User (secret) | — |
| 0.4 | Upstash: create a new Redis DB and replace `UPSTASH_REDIS_REST_URL`/`_TOKEN` in Vercel. Or delete both vars, which makes the limiter a no-op until a DB exists. | User (secret) | — |
| 0.5 | Vercel: set `CRON_SECRET` (`openssl rand -hex 32`). Delete the unused `DRIVER_KEY` and `NEXT_PUBLIC_REQUIRE_AUTH`. Re-save `GOOGLE_PRIVATE_KEY` as Sensitive. | User | — |
| 0.6 | Supabase → Auth → URL Configuration: Site URL `https://www.sabay.cc`; Redirect URLs include `https://www.sabay.cc/auth/confirm`. SMTP (Resend) still enabled. | User | — |
| 0.7 | Redeploy production so the env changes apply. | Claude (confirm) | `GET https://www.sabay.cc/api/health` → 200 `{db:"ok"}`; password sign-in works; a magic link arrives and completes. |

Later ops, sequenced in prompt 12's runbook:
- After SABAY-56 and SABAY-57 deploy **and** both SABAY-54 migrations are confirmed applied in prod (`pg_get_functiondef('public.link_member_by_email(uuid,text,text)'::regprocedure) ~ 'is_anonymous'` is true, and `cron.job` has `demo-purge`): enable **Anonymous sign-ins**. Merge order (SABAY-57 depends on SABAY-54) doesn't guarantee the migrations are live (Codex audit #1, 2026-12-21).
- Set up Turnstile in this order: put the site key env in Vercel and deploy, *then* turn on Supabase CAPTCHA with the secret.
- Create the BetterStack monitor on `/api/health`.

## Change list
| File | Action | Why | Req | Prompt |
|---|---|---|---|---|
| `lib/supabase/admin.ts` | M | Resolve `SUPABASE_SECRET_KEY ?? SUPABASE_SERVICE_ROLE_KEY`; the error names both. | R1, R2 | 01 |
| `lib/supabase/admin.test.ts` | C | Either name works; precedence; throws when both are missing. | R2 | 01 |
| `app/api/health/route.ts` | M | `log.error` on a misconfigured client and on a DB failure (distinct messages); JSON contract unchanged. | R2 | 01 |
| `app/api/health/route.test.ts` | C | 200 ok; 503 + `log.error` on a throw and on a query error. | R2 | 01 |
| `lib/rate-limit.ts` | M | Fail open on store errors; throttled `log.error`. | R1, R2 | 02 |
| `lib/rate-limit.test.ts` | M | A throwing limiter → allowed; logs once per window; a success/429 path is unchanged. | R2 | 02 |
| `package.json` / `package-lock.json` | M | `@sentry/nextjs` → latest 10.x (≥ the patched release); `shadcn` → devDependencies; `npm audit fix` (no `--force`). | R5 | 03 |
| `middleware.ts` | M | Exclude `monitoring` from the matcher. | R5 | 03 |
| `supabase/migrations/20261221120000_demo_purge.sql` | C | `purge_stale_demo_users()` + grants + hourly `pg_cron`. | R3 | 04 |
| `lib/test/rls.integration.test.ts` | M | Purge deletes a stale anonymous user and their group; it leaves a real user's group intact (04). Anonymous direct RPC to `link_member_by_email` is denied with 42501 and writes no `member_invites`/`passengers`/`members` rows; a normal driver still invites (13). | R3 | 04, 13 |
| `supabase/migrations/20261221130000_link_member_reject_anonymous.sql` | C | Forward redefinition of `link_member_by_email` with an `is_anonymous` guard first; body otherwise verbatim from `20260620120000`; grants re-asserted. The historical migration is untouched. | R3 | 13 |
| `lib/trips/persistTrip.ts` | C | The trips `POST` body moved here; `opts.enforceRetroWindow`. | R3 | 05 |
| `lib/trips/persistTrip.test.ts` | C | Retro guard on/off; result shape. | R3 | 05 |
| `app/api/trips/route.ts` | M | `POST` delegates to `persistTrip`; responses identical. | R3 | 05 |
| `lib/auth/claims.ts` | M | Add `isRequestAnonymous` (memoised). | R3 | 06 |
| `lib/auth/requireDriver.ts` | M | Add `rejectAnonymous()` guard. | R3 | 06 |
| `lib/auth/requireDriver.test.ts` | C | Guard: anonymous → 403; normal → ok; no claims → ok (auth is another guard's job). | R3 | 06 |
| `app/api/members/route.ts` (+`.test.ts`) | M | Block invites for anonymous users. | R3 | 07 |
| `app/api/sheets/export/route.ts` (+`.test.ts`) | M | Block Sheets export for anonymous users. | R3 | 07 |
| `app/api/account/change-email/route.ts` | M | Block email change for anonymous users. | R3 | 07 |
| `lib/supabase/middleware.ts` (+`.test.ts`) | M | Strip/set `x-user-anon`; signed-out `/opengraph-image` passes. | R3, R4 | 08 |
| `lib/demo/seed.ts` | C | Demo fixture + `seedDemoGroup(client, userId)`. | R3 | 09 |
| `app/api/demo/start/route.ts` (+`.test.ts`) | C | Anonymous sign-in + seed + group cookie. | R3 | 09 |
| `components/landing/DemoButton.tsx` | C | Turnstile + POST `/api/demo/start` → `/`. | R3, R4 | 10 |
| `components/landing/LandingPage.tsx` | M | "Try the live demo" CTA in hero and footer CTA. | R4 | 10 |
| `components/DemoBanner.tsx` | C | "You're exploring a demo. It resets within 24 h." + sign out / create account. | R4 | 10 |
| `app/layout.tsx` | M | Render `DemoBanner` when `x-user-anon === "1"` (prompt 10); `metadataBase`/`openGraph`/`twitter` (prompt 11). | R4 | 10, 11 |
| `app/auth/login/LoginForm.tsx` | M | "Just looking? Try the live demo" link to `/`. | R4 | 10 |
| `app/opengraph-image.tsx` | C | 1200×630 brand card via `next/og`. | R4 | 11 |
| `app/legal/privacy/page.tsx` | M | Demo sessions + 24 h deletion; Resend and Cloudflare Turnstile as processors. | R6 | 11 |
| `README.md` | M | Portfolio-grade top section (live link, demo, highlights, architecture). | R4 | 12 |
| `docs/ops/launch-config.md` | M | Anonymous sign-ins + CAPTCHA sequencing; Upstash recreate; env names. | R2, R3 | 12 |
| `docs/ops/uptime.md` | M | Keep-alive post-mortem line; verify a 200 (not just "ran"); BetterStack still required. | R2 | 12 |
| `docs/ops/environments.md` | M | Correct the `CRON_SECRET` / admin-key name lines. | R2 | 12 |
| `.env.example` | M | `SUPABASE_SECRET_KEY` (with the old name still accepted). | R2 | 12 |

## Blast radius
**Risk:** high. It touches the auth middleware, a new auth path (anonymous sessions), a migration that deletes `auth.users` rows, the trips money write path (move-only), and shared code (rate limiter: 24 callers; admin client: 8 callers).

| Affected | Kind | Via | Breaks? | Mitigation |
|---|---|---|---|---|
| 8 `createAdminClient` callers (health, members, payments, disputes, account delete/export, push send, `lib/push.ts`) | Direct | Env resolution | No. They start working in prod. Signature unchanged. | `admin.test.ts`; Phase 0.3 stopgap. |
| 24 `enforceRateLimit` callers | Direct | `ratelimiter().limit` | No. A success/429 is identical; only the throw path changes, to allow. | `rate-limit.test.ts` covers all three paths. |
| Abuse posture while Redis is down | Non-graph | Fail-open | Limits are not enforced during the outage. | Supabase Auth email/OTP limits + Turnstile; throttled `log.error` pages. |
| BetterStack / cron consumers of `/api/health` | Non-graph | HTTP contract | No. Same JSON and status codes. | `route.test.ts`. |
| `@sentry/nextjs` bump | Non-graph | Build plugin, `instrumentation*.ts`, `sentry.*.config.ts` | Possible config deprecations within 10.x. | `npm run build` is in Done-when; no API changes needed within 10.x. |
| `/monitoring` excluded from middleware | Direct | Matcher | No. The tunnel rewrite needs no session; it removes the 307 and DB lookups. | Build + manual check that a signed-out POST to `/monitoring` isn't a 307. |
| `shadcn` → devDependencies | Non-graph | Install | No. There's no runtime import; Vercel installs devDeps at build time. | `npm run build`. |
| `npm audit fix` transitive bumps | Non-graph | Lockfile | Low. Non-breaking ranges only. | All `## Commands` + build. |
| `auth.users` (purge) | Non-graph | Migration | Real users must never be touched. | `where is_anonymous` only; integration test asserts a real user and group survive; EXECUTE revoked from client roles. |
| `link_member_by_email` (redefined) | Non-graph | Migration 13 | Not for normal drivers: the body is identical apart from the guard, and the signature and grants are unchanged. Anonymous callers now get 42501. | `diff` of the function bodies in Done-when; regression case (a normal driver invites) in the RLS suite. |
| `app/api/members/route.ts:100` (only app caller of the RPC) | Direct | `supabase.rpc` | No. Anonymous users are already refused before the RPC by prompt 07's route guard; normal drivers are unaffected. | `app/api/members/route.test.ts` mocks the RPC; unchanged and green. |
| Later migrations that redefine `link_member_by_email` | Non-graph | `create or replace` | A future redefinition copied from `20260620120000` would silently drop the guard. | The migration header names itself as the new canonical definition; the RLS denial test catches a regression. |
| Non-cascading FKs to `auth.users` (`groups`, `cars`, `trips.driver_user_id`, `member_invites.invited_by`, `fillups.owner_user_id`) and to `groups` (every group-scoped table's `group_id`), plus `restrict` FKs to `passengers` | Non-graph | Schema | Yes, if the purge relies on `groups` cascading: `delete from groups` fails on any group with `members`/`settings` rows, which is every demo. | Prompt 04 gives the explicit delete order, requires catalog queries (`pg_constraint` on `auth.users`, `groups`, `passengers`, `cars`) in a comment, and a Done-when order check. The RLS case seeds a populated demo (car, passenger, gas price, trip + leg + rider + payment, fillup, invite) plus a cross-group trip, and asserts zero residual rows. Prompt 13 cleans up through the purge, not a direct group delete. |
| `trips` `POST` (23 tests) | Direct | Move to `persistTrip` | No, if it's move-only. | Existing route tests unchanged and green; the diff is reviewed as a pure move. |
| `trips` `GET`/`DELETE`, `TRIP_SELECT` | Direct | Same file | No. Untouched. | — |
| `lib/calc.ts` | Transitive | Called by `persistTrip` | No. Unchanged. | — |
| `getRequestUserId` callers | Direct | `claims.ts` | No. It's untouched; `isRequestAnonymous` is a new sibling. | — |
| Middleware trusted-header invariant | Direct | `x-user-anon` | No. Stripped then set, like the others. | A test asserts a spoofed `x-user-anon` is stripped for signed-out and normal users. |
| Signed-out gate | Direct | `/opengraph-image` allow | Only that exact path is opened. | Tests: `/opengraph-image` passes; `/opengraph-imagex` and `/log` still get a 307. |
| Root layout | Direct | Banner + metadata | No. Additive. | Build + e2e smoke. |
| Supabase anonymous sign-ins toggle | Non-graph | Dashboard | If it's off, the demo returns 503 and the button shows an error. If it's turned on before the SABAY-54 migrations reach prod, demo users can call `link_member_by_email` directly and there's no purge. | Runbook sequencing: the toggle waits for the prod `pg_get_functiondef … ~ 'is_anonymous'` and `cron.job` checks (prompt 12); the route maps the rejection to 503. |
| Supabase CAPTCHA toggle | Non-graph | Dashboard | Turning it on before the demo button sends a token breaks the demo (as Sprint 7 found for sign-in). | `DemoButton` always sends the Turnstile token when the site key is set; runbook order. |
| Free-tier DB size (500 MB) | Non-graph | Demo rows | Bounded: each demo is about 30 rows; hourly purge; 5/h/IP limit + Supabase's anonymous limit (30/h/IP default). | — |
| `docs/ops/environments.md` claim about `CRON_SECRET` | Non-graph | Docs | Already wrong. | Fixed in prompt 12. |

**Known risks in the touched area:**
- Sprint 7: the CAPTCHA toggle must follow the deploy, or all sign-ins break. The same applies to the demo.
- Sprint 9: the keep-alive only works if `/api/health` really queries the DB. SABAY-52 makes failure loud.
- `link_member_by_email` was reachable by anonymous users directly through PostgREST, bypassing the route guard. It now has an `is_anonymous` check in SQL (prompt 13). Other anonymous-reachable RPCs (`create_group`, `claim_member_invite`) are intentionally allowed: `create_group` is how the demo seeds itself, and `claim_member_invite` matches on email, which anonymous users don't have.
- SABAY-47 retro window: only the seeder bypasses it, through an explicit opt-out.

## Units
| Unit | Title | Category | Prompts | Depends | High-stakes | Acceptance criteria |
|---|---|---|---|---|---|---|
| SABAY-52 | Restore prod: admin-key fallback, fail-open rate limiter, loud health | Fixed | 01, 02 | — | yes (shared code, service role) | R1/R2: with only `SUPABASE_SECRET_KEY` set, `createAdminClient()` works; a throwing limiter lets the request through and logs once; `/api/health` failures call `log.error`; all Commands green. |
| SABAY-53 | Dependency + edge hardening | Fixed | 03 | — | no | R5: `npm audit --omit=dev` shows no `@sentry/nextjs` advisory; `shadcn` is under devDependencies; `/monitoring` isn't matched by middleware; `npm run build` passes. |
| SABAY-54 | Demo DB guardrails: purge + invite-RPC lockdown | Added | 04, 13 | — | yes (migrations, `auth.users` deletes, secdef function redefinition) | R3: `purge_stale_demo_users()` deletes only stale anonymous users and their groups; EXECUTE limited to `service_role`; hourly cron job `demo-purge` exists. An anonymous session calling `rpc/link_member_by_email` directly gets 42501 and no rows are written, while a normal driver still invites. No historical migration is modified. The integration suite passes on the `run-rls-tests` label. |
| SABAY-55 | Extract `persistTrip` from the trips route | Changed | 05 | — | yes (money write path) | R3: route behaviour identical (23 existing tests pass unmodified); `persistTrip(..., {enforceRetroWindow:false})` accepts past dates. |
| SABAY-56 | Anonymous-user guardrails | Added | 06, 07, 08 | — | yes (auth, middleware) | R3/R4: anonymous callers get 403 on invite, change-email and Sheets export; middleware sets `x-user-anon` from claims and strips spoofed copies; signed-out `/opengraph-image` isn't redirected. |
| SABAY-57 | Demo start API + seed | Added | 09 | SABAY-54, SABAY-55, SABAY-56 | yes (anonymous sessions) | R3: `POST /api/demo/start` returns 200 with session + group cookies and a seeded group (car, 3 passengers, gas price, fillups, ≥8 trips with payments, some paid); 409 for a real session; 503 when anonymous sign-in is rejected; 500 + signOut on a seed failure. |
| SABAY-58 | Demo UI + portfolio polish | Added | 10, 11 | SABAY-56, SABAY-57 | no | R4/R6: landing and login show the demo CTA; banner visible only to anonymous users; OG preview renders at `/opengraph-image`; privacy policy updated. |
| SABAY-59 | Docs + runbook | Changed | 12 | SABAY-52–SABAY-58 | no | R2/R4: README portfolio section; runbook covers anonymous sign-ins, CAPTCHA order, Upstash, env names; `uptime.md` verify step checks for a 200. |

## Prompts
| # | Title | Unit | Model | Effort | Depends | Group | Files |
|---|---|---|---|---|---|---|---|
| 01 | Admin-key fallback + loud health | SABAY-52 | opus | high | — | A | `lib/supabase/admin.ts`, `lib/supabase/admin.test.ts`, `app/api/health/route.ts`, `app/api/health/route.test.ts` |
| 02 | Fail-open rate limiter | SABAY-52 | opus | high | 01 | B | `lib/rate-limit.ts`, `lib/rate-limit.test.ts` |
| 03 | Sentry bump, tunnel matcher, dependency hygiene | SABAY-53 | sonnet | medium | — | A | `package.json`, `package-lock.json`, `middleware.ts` |
| 04 | Demo purge migration + integration test | SABAY-54 | opus | high | — | A | `supabase/migrations/20261221120000_demo_purge.sql`, `lib/test/rls.integration.test.ts` |
| 13 | `link_member_by_email` rejects anonymous callers (forward migration) + RPC denial test | SABAY-54 | opus | high | 04 | B | `supabase/migrations/20261221130000_link_member_reject_anonymous.sql`, `lib/test/rls.integration.test.ts` |
| 05 | Extract `persistTrip` | SABAY-55 | opus | xhigh | — | A | `lib/trips/persistTrip.ts`, `lib/trips/persistTrip.test.ts`, `app/api/trips/route.ts` |
| 06 | `rejectAnonymous` guard | SABAY-56 | sonnet | high | — | A | `lib/auth/claims.ts`, `lib/auth/requireDriver.ts`, `lib/auth/requireDriver.test.ts` |
| 07 | Apply guard to email/Sheets routes | SABAY-56 | sonnet | medium | 06 | B | `app/api/members/route.ts`, `app/api/members/route.test.ts`, `app/api/sheets/export/route.ts`, `app/api/sheets/export/route.test.ts`, `app/api/account/change-email/route.ts` |
| 08 | Middleware `x-user-anon` + OG allow | SABAY-56 | opus | high | 06 | C | `lib/supabase/middleware.ts`, `lib/supabase/middleware.test.ts` |
| 09 | Demo seed + `/api/demo/start` | SABAY-57 | opus | high | 05, 06 | A | `lib/demo/seed.ts`, `app/api/demo/start/route.ts`, `app/api/demo/start/route.test.ts` |
| 10 | Demo CTA, banner, login link | SABAY-58 | sonnet | medium | 08, 09 | A | `components/landing/DemoButton.tsx`, `components/landing/LandingPage.tsx`, `components/DemoBanner.tsx`, `app/layout.tsx`, `app/auth/login/LoginForm.tsx` |
| 11 | OG image, share metadata, privacy policy | SABAY-58 | sonnet | medium | 10 | B | `app/opengraph-image.tsx`, `app/layout.tsx`, `app/legal/privacy/page.tsx` |
| 12 | Docs + runbook | SABAY-59 | sonnet | medium | 01–11, 13 | A | `README.md`, `docs/ops/launch-config.md`, `docs/ops/uptime.md`, `docs/ops/environments.md`, `.env.example` |

Opus justifications:
- **01:** the service-role admin client is shared code with 8 callers, and SABAY-52 is high-stakes (workflow §6; Codex audit, 2026-12-21).
- **02:** shared code with 24 callers, and it changes the abuse-control policy on the sign-in path.
- **04:** a migration that deletes `auth.users` rows across non-cascading FKs, and a secdef function with grants.
- **13:** redefines a security-definer authorization function in a migration. It must keep the body byte-identical apart from the guard, and it needs a live-DB proof of denial.
- **05:** a refactor of the money write path (snapshot + `trip_payments`). It must be byte-identical in behaviour.
- **08:** the auth-gating middleware and the trusted-header invariant.
- **09:** creates anonymous sessions and seeds through RLS with a bearer-scoped client. It's a new auth path.

Prompt 06 is sonnet: an additive guard copied from the existing guard pattern, and SABAY-56 still gets the code-guardian gate.

## End-to-end verification
```bash
npm run lint
npx tsc --noEmit
npm test
npm run build
# R1 (after Phase 0 + SABAY-52 deploy)
curl -s https://www.sabay.cc/api/health            # → {"status":"ok","db":"ok",...} 200
# manual: password sign-in and magic-link sign-in on https://www.sabay.cc complete and land on the app
# R2
npx vitest run lib/rate-limit.test.ts lib/supabase/admin.test.ts app/api/health/route.test.ts
# R3
npx vitest run lib/trips app/api/trips app/api/demo lib/auth app/api/members app/api/sheets lib/supabase/middleware.test.ts
# RLS suite (PR label run-rls-tests): purge deletes only anonymous users; anonymous direct rpc/link_member_by_email → 42501
#   with no member_invites/passengers/members rows written; a normal driver's invite still succeeds
git diff --name-only origin/develop -- supabase/migrations | grep -v '20261221' && echo "FAIL: historical migration edited" || echo "OK: only new migrations"
diff <(sed -n '/create or replace function public.link_member_by_email/,/^\$\$;/p' supabase/migrations/20260620120000_invite_case_insensitive_self_heal.sql) \
     <(sed -n '/create or replace function public.link_member_by_email/,/^\$\$;/p' supabase/migrations/20261221130000_link_member_reject_anonymous.sql)   # only the guard lines differ
# manual (after the migration is applied to prod): Supabase SQL →
#   select pg_get_functiondef('public.link_member_by_email(uuid,text,text)'::regprocedure) ~ 'is_anonymous';   -- true
# manual (after toggle): https://www.sabay.cc → "Try the live demo" → seeded app with banner; a second browser sees a different group
# manual: Supabase SQL → select jobname, schedule from cron.job where jobname = 'demo-purge';
# R4: paste https://www.sabay.cc into an OG debugger → preview card renders; README renders on GitHub
# R5
npm audit --omit=dev | grep -i sentry || echo "no sentry advisory"
node -e 'const p=require("./package.json");process.exit(p.dependencies.shadcn?1:0)'
# R6: /legal/privacy mentions anonymous demo sessions, 24 h deletion, Resend, Cloudflare Turnstile
```

## Rollback
- **SABAY-52/SABAY-53/SABAY-55/SABAY-56/SABAY-58/SABAY-59:** revert the PR; Vercel "Instant Rollback" to the previous production deployment.
- **SABAY-54:**
  - Purge: `select cron.unschedule('demo-purge'); drop function if exists public.purge_stale_demo_users(interval);` (forward migration if needed). No data migration to undo.
  - Invite RPC: a forward migration re-applying the `link_member_by_email` definition and grants from `20260620120000_invite_case_insensitive_self_heal.sql`. Never revert by editing either file. While the route guard (SABAY-56) stays in place, rolling back only removes the direct-RPC defence.
- **SABAY-57:** revert. Also turn off Anonymous sign-ins in Supabase, which disables the demo even if code is live. The purge reclaims any existing demo users within 25 h.
- **Phase 0:** env changes can be reverted in Vercel; restoring Supabase needs no rollback.

## Outcome
Shipped as v2.5.0 (2026-12-22), 8 PRs (#201–#208), 13 prompts, 0 retries.
- **What shipped:** admin-key fallback, loud health and a fail-open limiter (R2); Sentry/shadcn/audit and edge fixes (R5); the per-visitor anonymous demo with an hourly purge, guarded in the API and SQL (R3); demo UI, OG image and privacy updates (R4, R6); the README and ops runbooks (R4).
- **Deviations:**
  - An extra migration `20261221140000_member_writes_reject_anonymous.sql`, because direct PostgREST writes bypassed the RPC guard.
  - `lib/demo/seed.test.ts` was added.
  - No title template, to avoid doubled "— Sabay" titles.
  - Playwright went to 1.66.1 for the ubuntu-26.04 runner.
  - The RLS work was verified on a local Supabase, because CI's rls-integration has no secrets.
- **Gotchas:**
  - CI never verifies RLS or migrations.
  - `members_update` returns 0 rows for anonymous users, so `.single()` returns a 500 without the route guard.
  - The `/monitoring` prefix is reserved by the middleware matcher.
- **Still open (manual, R1/R3/R4):**
  - Prod checks for all 3 migrations, then turn on CAPTCHA, then the anonymous toggle (see `docs/ops/launch-config.md` §4).
  - The OG debugger and a demo run in a browser.
- **Unowned follow-ups:**
  - RLS secrets and a migration step in CI.
  - The GoTrue `updateUser({email})` bypass for anonymous users.
  - No Origin check on `/api/demo/start`.
  - The Next 16 major (13 audit items left).
  - The Sentry 11 config moves.

## Log
- 2026-12-21: planned. Root causes confirmed live: Supabase paused (keep-alive never reached the DB because of the admin-key name mismatch) and the Upstash DB is gone (rate limiter throws). Decisions: per-visitor demo, defer the Next major, stay on free + harden, Claude runs Phase 0 through MCP.
- 2026-12-21: revised at the user's request. Added prompt 13 (SABAY-54): a forward migration so `link_member_by_email` rejects anonymous callers, with an RLS test of direct-RPC denial and a normal-driver regression. The historical migration is not edited. SABAY-54 is renamed to "Demo DB guardrails"; prompt 12 now depends on 13; verification adds a body-diff check, a no-historical-edit check and a prod `pg_get_functiondef` check. This replaces the earlier "accepted risk" assumption.
- 2026-12-21: audited, 2 fixes applied (Codex audit #2). Prompt 04: the purge no longer assumes `groups` cascades. It has an explicit FK-ordered delete and a populated-demo RLS case with a cross-group reference and zero-residue asserts. Prompt 13's cleanup uses the purge. Prompt 01 is now opus. Status stays `draft` until Codex audit #1 (the `link_member_by_email` BLOCK) gets its own apply run.
- 2026-12-21: applied Codex audit (2 applied, 0 disputed)
- 2026-12-21: audited, 1 fix applied (Codex audit #1). The BLOCK's migration, RLS denial test and SABAY-57→SABAY-54 dependency were already covered by prompt 13. The remaining gap is closed: the anonymous sign-ins toggle now waits for prod checks that both SABAY-54 migrations are applied (prompt 12 runbook, Phase 0 later ops, blast radius). No BLOCK remains → `audited`.
- 2026-12-21: applied Codex audit (1 applied, 0 disputed)
- 2026-12-21: build started on SABAY-52. Rollback point: abbcb1ca29b5bdcf890605a613abe6726ae97151. Unit ids U1–U8 replaced with SABAY-52–SABAY-59.
- 2026-12-21: 01 done (opus, 0 retries): admin key resolves SUPABASE_SECRET_KEY || SUPABASE_SERVICE_ROLE_KEY; /api/health logs each 503 path once; 10 new tests (one extra 'db ping threw' case).
- 2026-12-21: 02 done (opus, 0 retries): limiter fails open on store errors with log.error throttled to 1 per 5 min per instance; success/429 paths unchanged; 4 new test cases.
- 2026-12-21: SABAY-52 approved extra (user request): `@playwright/test` ^1.60.0 → ^1.66.1 (`package.json`, `package-lock.json`, only the Playwright entries). The `ubuntu-latest` CI runner is now Ubuntu 26.04, which Playwright 1.60 can't install Chromium on, so e2e failed on PR #201. SABAY-53 (prompt 03) also edits these files: branch it after SABAY-52 merges.
- 2026-12-21: code-guardian on SABAY-52: APPROVE WITH NITS, 0 blockers. 1 should-fix applied at the user's choice: a limiter result with `reason: "timeout"` (Upstash resolves instead of rejecting on its 5 s timeout) now triggers the throttled `log.error`; +1 test. Nits left as-is (health log not throttled, `not configured` string coupling, `err.cause` not logged, minor test gaps).
- 2026-12-21: SABAY-52 merged (PR #201, db2b7bb).
- 2026-12-21: build started on SABAY-53. Rollback point: 779821b59375ed8f400135ca128ee117bb2219f1.
- 2026-12-21: 03 done (sonnet, 0 retries): `@sentry/nextjs` 10.54.0 → 10.78.2 (latest 10.x), `shadcn` moved to devDependencies (npm rewrote the range to ^4.24.1), `npm audit fix` without --force (next 14.2.35, react 18.3.1, next-pwa 10.2.9 unchanged), and `/monitoring` excluded from the middleware matcher. `npm audit --omit=dev`: 40 (4 crit, 17 high, 19 mod) → 13 (1 crit, 2 high, 10 mod). The tunnel-route bypass advisory is gone. Deviation: the Done-when Sentry grep still matches, because `@sentry/nextjs` is listed as a moderate transitive dependent of a build-time `glob`/`minimatch` advisory (via `@sentry/bundler-plugins`). npm's only fix is Sentry 11 (a major, out of scope). The remaining `next`/`postcss`/`serialize-javascript`/`semver` items need `next` 16 or next-pwa via --force (deferred). Build deprecation warnings, not acted on: `withSentryConfig` should be imported from `@sentry/nextjs/config` (required by v11); `sentry.client.config.ts` → `instrumentation-client.ts` (Turbopack).
- 2026-12-21: SABAY-53 shipped as PR #202 (c423a4f); CI green (lint-and-typecheck, test, e2e, Vercel preview). Gate: CI only (user's choice).
- 2026-12-21: SABAY-53 merged (PR #202, a225caa).
- 2026-12-21: build started on SABAY-54. Rollback point: 0e32a76c222098c8a1a7837e1f14703c370a95ae.
- 2026-12-21: 04 done (opus, 0 retries): `purge_stale_demo_users(interval)` secdef, FK-ordered deletes of anonymous users >p_max_age and their groups, service_role-only EXECUTE, hourly `demo-purge` cron; FK lists confirmed (no extras); populated-demo RLS case with a cross-group trip, zero-residue asserts, and anon + normal permission-denied checks; `anonymousClient()` helper for 13. Not yet run against a DB (needs the run-rls-tests label).
- 2026-12-21: 13 done (opus, 0 retries): forward migration redefines `link_member_by_email` from 20260620120000 byte-for-byte plus the `is_anonymous` 42501 guard (body diff = guard only), grants re-asserted + `revoke … from public`; new RLS describe seeds its own driver/group (deviation: not `ctx`, which only the first describe's beforeAll fills) and covers invite-branch denial, existing-user denial, normal-driver regression; cleanup via the purge.
- 2026-12-21: SABAY-54 shipped as PR #203 (commit on SABAY-54); CI green (lint-and-typecheck, test, e2e, Vercel). Deviation: the `run-rls-tests` CI path can't verify anything. The repo has no RLS_TEST_* secrets (the suite has been silently skipping, even on main), the label doesn't exist, and CI never applies migrations. With the user's OK, verified instead against a throwaway local Supabase stack (CLI 3.7.0, Postgres 17, scratchpad, anonymous sign-ins on): all 41 migrations applied; RLS suite 6/6; `cron.job` has `demo-purge`; purge EXECUTE only postgres + service_role; anonymous test users purged, real users kept. Negative control: re-applying the 20260620120000 definition makes both anonymous-denial cases fail (2/6), and the guard restores 6/6. Follow-up (unowned): wire RLS secrets + a migration-apply step into CI, or drop the label gate.
- 2026-12-21: code-guardian on SABAY-54: REQUEST CHANGES (1 blocker, 5 should-fix, 6 nits). Fixed in e88eb9a. Blocker (a cross-group reference rolls back the whole purge): cross-group detach, per-user subtransaction with a warning, 500-user cap. Should-fix (direct PostgREST writes to member_invites/members bypass the RPC guard): user-approved extra file `20261221140000_member_writes_reject_anonymous.sql` (ALTER POLICY on invites_insert, members_insert, members_update). Tests: cross-group case, 24h cutoff spares a fresh user, direct-write denial + driver regression, anonymous-disabled → skipped, seed errors throw. Verified on a fresh local Supabase: 8/8, with negative controls for each fix and per-user isolation shown via an unhandled FK in a rolled-back txn. Not applied: CI `concurrency` for rls-integration (out of files; moot until RLS secrets exist), explicit row locks (covered by the per-user subtransaction), `audit_log(actor_user_id)` index (nit), normal-user cleanup in the suite (matches the existing style).
- 2026-12-21: code-guardian re-review on SABAY-54: APPROVE WITH NITS, 0 blockers. Nits fixed in a follow-up commit: `(select auth.jwt())` in the 3 policies, purge cap 500 → 100, a positive control for a normal driver's `members` update, a comment fix. Fresh local Supabase: 9/9. Downstream, not this unit's files:
  - **SABAY-56 (prompt 07) must also guard `PATCH` (and `DELETE`) in `app/api/members/route.ts`** with `rejectAnonymous` → 403 `not_available_in_demo`. `members_update` now matches 0 rows for anonymous users, so `.update().select().single()` returns a 500 when a demo visitor changes a role on /admin/members.
  - **SABAY-59 (prompt 12) runbook:** add a skipped-purge check, `select count(*) from auth.users where is_anonymous and created_at < now() - interval '48 hours'` (non-zero means users are being skipped; the warnings only reach the Postgres logs), plus `cron.job_run_details` for `demo-purge`. Also check that the prod verification covers the 3rd migration: `select with_check from pg_policies where policyname = 'invites_insert'` contains `is_anonymous`.
  - **Plan-level, unowned:** an anonymous user can call GoTrue `updateUser({ email })` directly, bypassing the change-email route guard (only Supabase's auth email rate limits apply). Pre-existing: there's no same-group check on `trips.car_id`/`driver_user_id`/`gas_price_id`. CI `rls-integration` has no secrets, no migration step and no concurrency group.
- 2026-12-21: SABAY-54 final gate: CI only (user's choice) on 702b2e7; PR #203 ready to merge.
- 2026-12-21: SABAY-54 merged (PR #203, 12a959a).
- 2026-12-22: SABAY-55 started; rollback point 1e959ee.
- 2026-12-22: 05 done (opus, 0 retries): persistTrip extracted (323 lines moved, 14 error exits 1:1), route tests unchanged and green.
- 2026-12-22: SABAY-55 code-guardian: APPROVE WITH NITS, 0 blockers; applied 2 should-fixes (edit-path retro test, authz/RLS JSDoc; no Database type exists so client type left as is). CI green.
- 2026-12-22: SABAY-55 merged (PR #204).
- 2026-12-22: SABAY-56 started; rollback point 082dbda.
- 2026-12-22: 06 done (sonnet, 0 retries): isRequestAnonymous (cached claims) + rejectAnonymous 403 not_available_in_demo; 4 unit tests.
- 2026-12-22: 07 done (sonnet, 0 retries): rejectAnonymous on members POST/PATCH/DELETE (PATCH/DELETE per SABAY-54 downstream note), sheets export POST, change-email POST; 4 new route tests (change-email has no test file).
- 2026-12-22: 08 done (opus, 0 retries): middleware forwards server-set x-user-anon (client copy always stripped), signed-out /opengraph-image exact-match bypass; 6 new tests.
- 2026-12-22: SABAY-56 code-guardian: APPROVE WITH NITS, 0 blockers; applied 2 should-fixes (exact from() counts in anon PATCH/DELETE tests). Nits left: change-email has no test file; isRequestAnonymous makes a 2nd getClaims call per guarded request.
- 2026-12-22: SABAY-56 merged (PR #205, 950136b).
- 2026-12-22: SABAY-57 build started; rollback point bc00992ca7e6ee1306353a89d3405c79cb151c56
- 2026-12-22: 09 done (opus, 0 retries): lib/demo/seed.ts + POST /api/demo/start (anon sign-in, bearer-client seed via create_group/persistTrip, no admin client); 7 route tests. cars has no group_id.
- 2026-12-22: SABAY-57 code-guardian: APPROVE WITH NITS, 0 blockers; applied should-fix 1 (seed:trip stage no longer carries raw DB error). Open: seed.test.ts (outside declared files), nits (Origin check, half-seeded retry, paid_at uses today).
- 2026-12-22: SABAY-57 should-fix 2 applied: lib/demo/seed.test.ts (11 tests; user-approved extra file).
- 2026-12-22: SABAY-57 merged (PR #206, d239b82).
- 2026-12-22: SABAY-58 started; rollback point b3c5357f481e3470373d08a8324e19f10cf500fa
- 2026-12-22: 10 done (sonnet, 0 retries): DemoButton (hero + footer, onBrand variant), DemoBanner in authed shell via x-user-anon, login demo link. Note: banner 'Exit demo & sign up' links to /auth/login without signing out first (middleware lets /auth through; anon data purged anyway).
- 2026-12-22: 11 done (sonnet, 0 retries): app/opengraph-image.tsx (emits exactly /opengraph-image), OG/twitter metadata, privacy Live demo + Resend/Turnstile. Integration fix: dropped title template '%s — Sabay' (5 child pages already end in '— Sabay', would have doubled).
- 2026-12-22: SABAY-58 PR #207 green; gate: CI only (user); banner sign-up link left as is (user).
- 2026-12-22: SABAY-58 merged (PR #207, b8411a2).
- 2026-12-22: SABAY-59 started; rollback point d7779e6fa5f8129dbb35083e827c468d779474b1
- 2026-12-22: 12 done (sonnet, 0 retries): README portfolio header, launch-config §4 Live demo (3-migration prechecks, skipped-purge check, CAPTCHA order, Upstash), uptime post-mortem, env key renames + NEXT_PUBLIC_SITE_URL.
- 2026-12-22: SABAY-59 PR #208 green; gate: CI only (user).
- 2026-12-22: SABAY-59 merged (PR #208, 7528f10). Sprint 10 rolled up as v2.5.0. Plan done.
