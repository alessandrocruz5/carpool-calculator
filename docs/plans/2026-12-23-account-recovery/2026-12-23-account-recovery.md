---
type: plan
kind: feature
status: done
repo: carpool-calculator
delivery: pr
base: develop
sprint: 11
epic: SABAY-61
created: 2026-12-23
risk: medium
prompts: 4
graph_built: none
tags: [plan]
---
# Password recovery

## Request
> we need a password recovery path

| # | Requirement |
|---|---|
| R1 | A signed-out user who forgot their password can ask for a reset from the login page with only their email. The request carries a Turnstile token when CAPTCHA is configured. They receive Supabase's **"Reset your password"** (recovery) email, not a magic-link sign-in. |
| R2 | The email link lands on `/auth/reset-password`, where they enter a new password and confirm it (at least 8 characters, matching `/account`). After saving they stay signed in and go to `/`, and the middleware routes them to `/onboarding` or `/groups` as usual. This holds for any membership state, including users with 0 groups. |
| R3 | Abuse-safe: rate-limited to 3 per hour per email. The response never reveals whether an account exists: the same `{ok:true}` and the same "If an account exists…" copy, and Supabase's per-user send-cooldown 429 is not surfaced to the client. No email address or password is ever logged. |
| R4 | Every failure has a clear state. A recovery link that fails (`expired`, `used`, `wrong_browser`, `incomplete`, `invalid`) shows recovery-specific copy with one click to "Request a new reset link". Opening `/auth/reset-password` without a valid session (signed out, or an anonymous demo session) explains why and links back. A rejection on save (weak, leaked or same password, too short) shows inline. |
| R5 | A successful reset signs the account out on all other devices (`signOut({ scope: 'others' })`). |
| R6 | Ops and compliance. The runbook covers the Supabase dashboard config the flow depends on: the Reset Password template, CAPTCHA on `/recover`, the "Require current password" toggle, password length, the password-changed notification, and the shared email quota. It also corrects the stale "magic-link only" text. The privacy policy names password-reset emails among what Resend sends. |

## Context used
- Profile: `.claude/CLAUDE.md` (Commands, conventions: UI → store → API, optional integrations degrade, Sentry scrub). `.claude/shared-context.md` gives Jira key `SABAY`. TASKS.md Sprint 10 `Branch base: develop` → base `develop`, next sprint 11. There is no `## Review constraints`, `## High-stakes paths` or `## Hidden coupling`, so auth is high-stakes by judgement.
- Code: `app/auth/login/LoginForm.tsx:29,46-51` has two modes (`password | magic`) that share the `email`/`status`/`captchaToken` state and the Turnstile handling. `:72` "If you haven't set a password yet, use the email link option" and `:184-185` "First time here, or forgot your password? Use this." are the only recovery path today: sign in by magic link, then set a password on `/account`.
- Code: `app/account/AccountForm.tsx:25-52` sets a password with client-side `supabase.auth.updateUser({ password })`, after an 8-character check and a match check. That is the precedent for client-side auth calls (and so is `signInWithPassword` in LoginForm), an accepted exception to the UI → store → API rule.
- Code: `app/api/auth/magic-link/route.ts:9-60` is the pattern for the new route: email regex, `enforceRateLimit("auth-magic-link", "email:<e>", {requests:3, window:"1 h"})`, `resolveSiteUrl(req)`, captchaToken passthrough, upstream 4xx forwarded with a warn log, 5xx logged as error, `log.info(... { emailRedirectTo })`, `{ok:true}`. Its test pattern is `app/api/auth/magic-link/route.test.ts:1-104`.
- Code: `app/auth/confirm/route.ts:69-138` handles `code` (`exchangeCodeForSession`) and `token_hash`+`type` (`verifyOtp`). On success it calls `claim_member_invite`, then `resolvePostConfirmRedirect`, which **sends 0-membership users to `/onboarding` and ignores `next`** (`lib/auth/resolvePostConfirmRedirect.ts:54-56`). So recovery can't rely on `next` alone. `errorRedirect` (`:44-48`) feeds `/auth/error?error=<code>`.
- Code: `node_modules/@supabase/auth-js` 2.106.2. `resetPasswordForEmail` stores the PKCE verifier with a `/recovery` suffix (`lib/helpers.js:241-251`), and `_exchangeCodeForSession` returns `data.redirectType === 'recovery'` (`GoTrueClient.js:1465-1495`). Recovery is therefore detectable on the `code` path without trusting `next`. `signOut({ scope: 'others' })` exists (`lib/types.d.ts:1566`), and so does `User.is_anonymous` (`:382`).
- Code: `lib/supabase/middleware.ts:63-78,85-88`. Signed-out visitors may reach any `/auth*` and `/api*` path, and `isPageRoute` excludes `/auth`. So `/auth/reset-password` gets no group/onboarding redirects and no member lookups, and the new `/api/auth/password-reset` passes through. **No middleware change.**
- Code: `app/layout.tsx:90-125` renders `/auth/*` pages in the app shell. `components/HydrateStores.tsx:23` no-ops without an active group, the same as for `/auth/login` today.
- Code: `app/auth/error/page.tsx:9-77` has a static `ERRORS` map and a "Send a new link" button to `/auth/login`. All of its copy says "sign-in link".
- Code: `app/auth/confirm/route.test.ts:13-16`. The `exchangeCodeForSession` mock returns `{ error }` only, so the route must read `data?.redirectType` defensively.
- Code: `e2e/smoke.spec.ts` (1 test, signed-out) and `playwright.config.ts:22-28` (`webServer: npm run start`, so it needs a build). `vitest.config.ts:13` uses `environment: "node"`, with no component-test setup.
- Note: `docs/ops/launch-config.md` §1 "wrong_browser: why PKCE links are browser-bound" (`:119-154`). PKCE links only work in the requesting browser. The durable fix is the `token_hash` template, which `/auth/confirm` already accepts. That section names Magic Link, Invite and Change Email but not Reset Password. `:167-173` lists "every email the app sends" (to extend). §2 (`:247-258`) says "This app uses magic-link auth only (no password sign-in)", which is stale.
- Note: `docs/ops/launch-config.md` §3 Turnstile sequencing. Once dashboard CAPTCHA protection is on, every auth request needs a token, and that includes `/recover`.
- Docs (Supabase MCP `search_docs`): the "Password-based Auth → Resetting a password (PKCE)" recipe is a `token_hash` template with `type=recovery&next=…` handled by `/auth/confirm` + `verifyOtp`, which matches our route. "Password security": "Require reauthentication" only bites sessions older than 24 h, and "Require current password when changing password" makes `updateUser` demand `current_password`. Leaked-password protection is on the Pro Plan and above. Templates: `auth.email.template.recovery` (subject "Reset your password"), and a `password_changed` security notification exists.
- Code: `app/legal/privacy/page.tsx:9,101`: `LAST_UPDATED`, and "Resend (sends sign-in and invite emails…)".
- Code: `lib/sentry-scrub.ts:4` scrubs `password` and `email` keys.

## Options
| Option | Cost | Time | Risk | Maintenance | Compliance |
|---|---|---|---|---|---|
| **A. Dedicated reset flow**: forgot form → `POST /api/auth/password-reset` → recovery email → `/auth/confirm` detects recovery → `/auth/reset-password` | About 10 files, 2 PRs | ~1 day | Medium: touches `/auth/confirm`, which every emailed link goes through | Supabase's documented pattern, its own email template | Enumeration-safe. No new processor |
| B. Relabel magic link: "Forgot password?" sends a magic link to `/account` | About 3 files, 1 PR | Hours | Low code risk, but `signInWithOtp` creates accounts for unknown emails, and `/account` bounces to `/groups` without a group cookie | Keeps the indirect path. The email says "sign in" | Signs up strangers on a "forgot password" request |
| C. 6-digit OTP: the code plus a new password on one screen | About the same as A | ~1 day | The Reset Password template must change or the flow breaks. A 6-digit guess surface | More UI states | Same as A |

**Recommendation:** A. It is Supabase's documented flow, needs no dashboard change to work (the default template uses the `code` path), and becomes cross-browser (PWA → Safari) with the `token_hash` template that `/auth/confirm` already supports. **Chosen:** A (user, 2026-12-23).

## Decisions
- **Approach A**, chosen by the user.
- **After saving, stay signed in and go to `/`** (user). Use a full reload (`window.location.assign("/")`) so the middleware does group routing.
- **Sign out every other session on success** (user): `supabase.auth.signOut({ scope: "others" })`, best-effort after `updateUser` succeeds. It doesn't depend on whether GoTrue revokes sessions itself. Other devices lose access at the next refresh, within one access-token lifetime (≤ 1 h).
- **Recovery detection in `/auth/confirm`** is one predicate: `type === "recovery" || data.redirectType === "recovery" || next === RESET_PASSWORD_PATH`. A recovery link always goes to `/auth/reset-password` and bypasses `resolvePostConfirmRedirect`, so 0-group users aren't sent to `/onboarding` first. Honouring `next === RESET_PASSWORD_PATH` on a non-recovery link only lands a signed-in user on a set-password page, the same power `/account` already gives, so it isn't an escalation. `claim_member_invite` still runs first (idempotent, unchanged order).
- **On failure, the recovery hint** (`type === "recovery" || next === RESET_PASSWORD_PATH`) adds `flow=recovery` to `/auth/error`, which switches to recovery copy and a "Request a new reset link" → `/auth/login?mode=reset` button. On the `code` path `redirectType` isn't known when the exchange fails, which is why the route's `redirectTo` carries `next`.
- **`RESET_PASSWORD_PATH = "/auth/reset-password"` is exported from `lib/auth/resolvePostConfirmRedirect.ts`** (modify, don't create). That module already owns post-confirm destinations, and the confirm route already imports it.
- **The reset page lives under `/auth/`.** That gives no middleware change, signed-out access (it explains the expired link) and no group redirects.
- **The forgot form is a third LoginForm mode (`reset`)**, not a new page. It reuses the email/status/Turnstile state, so the typed email carries over from password mode. `?mode=reset` opens it directly, for the error-page and reset-page links.
- **The new route masks an upstream 429** (`over_email_send_rate_limit`, Supabase's per-user cooldown, which only fires for existing accounts) as `{ok:true}` plus `log.warn`. Every other upstream 4xx is forwarded (for example a CAPTCHA rejection), matching the magic-link route. A 5xx is `log.error`. The app's own 3/h limiter still returns 429, which is existence-independent, so that's fine.
- **No `rejectAnonymous` on `/api/auth/password-reset`.** It's a public, signed-out route like `/api/auth/magic-link`, and an anonymous caller could just drop cookies. The SABAY-56 downstream note targets authed email routes, "after its auth guard". The reset page refuses anonymous sessions instead (R4).
- **The reset page calls `updateUser` client-side**, the same as `AccountForm` (an accepted auth exception to UI → store → API). Requests use plain `fetch`, not `resilientFetch`: auth must never be queued offline.
- **The password form is duplicated, not extracted.** The ~30 lines of validation are copied from `AccountForm` instead of refactoring `/account` (no adjacent refactor).
- **2 units.** SABAY-62 is the server routing plus the landing page (high-stakes, code-guardian) and works end to end via a direct POST. SABAY-63 is the user-visible entry point plus docs (CI only).

**Accepted audit mitigations** (`/audit-plan`, 2026-12-23, see [[2026-12-23-account-recovery.audit]]):
- **`redirectType` is read through a narrow cast:** `(data as { redirectType?: string | null } | null)?.redirectType`. auth-js returns the field at runtime, but its d.ts types the exchange result as `{ user, session }`, so a bare `data?.redirectType` fails `tsc` with TS2339. No `any` or `@ts-ignore`.
- **Every upstream 429 is still answered `{ok:true}`, but logged by cause.** The per-user cooldown (`/for security purposes/i`) goes to `log.warn`. Any other 429, most likely the project-wide email cap, goes to `log.error` so it reaches Sentry (`lib/log.ts:75-78`). Otherwise every reset would silently report "sent".
- **Redirect allowlist:** prompt 04 changes the runbook's three `<site>/auth/confirm` entries to `<site>/auth/confirm**` and adds a reset-specific checkbox. Verify steps check the full `redirect_to`, because a substitution keeps the same host.
- **Test coverage:** confirm case 10 covers the upstream error redirect on a recovery link (expired link, default template). Prompt 02 gets grep checks for R5 (`scope: "others"` after `updateUser`) and the anonymous refusal, and SABAY-62's code-guardian gate checks both explicitly.
- **The reset form is resilient:** a failed `getUser()` goes to the no-session state, and `updateUser` sits in a `try/catch` (`AccountForm.tsx:39-51`), so the page never stays on "Checking…" or "Saving...".
- **Sign-in regression:** prompt 03 adds a manual check that password and magic-link sign-in still work, since SABAY-63 edits the only sign-in form and the e2e smoke tests never submit it.
- **Slug renamed** `password-recovery` → `account-recovery`, so no plan or prompt file name matches the workflow's §3 secrets filename rule.

**Assumptions:** (for `/audit-plan` to challenge)
- Supabase **"Require current password when changing password" is OFF**. If it's on, `updateUser({password})` without `current_password` fails both here and on `/account` today. It isn't known whether GoTrue exempts recovery sessions. The runbook checks it.
- **"Require reauthentication"** doesn't block: a recovery session is minutes old (< 24 h).
- **Redirect allowlist:** GoTrue accepts any `redirect_to` on the Site URL host, so `https://www.sabay.cc/auth/confirm?next=%2Fauth%2Freset-password` needs no new entry in prod. *Audit 2026-12-23:* that shortcut doesn't cover previews or secondary hosts, and the runbook's documented entry is the exact `<site>/auth/confirm`, which doesn't match the `?next=` query. Prompt 04 therefore changes every documented entry to `<site>/auth/confirm**` and adds a checkbox. A substituted redirect lands on the Site URL root on the **same host**, so the verify steps read the full `redirect_to`, not only its host. The route logs `redirectTo` (like `magic link sent`).
- **GoTrue `/recover` returns 200 for unknown emails** and sends nothing, which is Supabase's documented no-enumeration behaviour.
- The Supabase **minimum password length is ≤ 8**. If it's higher, Supabase's message is shown inline.
- **A recovery session is a full session** (the Supabase model). Inbox access already grants a magic-link sign-in, so recovery adds no capability.
- **Mail scanners** that prefetch a `token_hash` link burn it (`used`), the same as magic links today. That's accepted and documented. An interstitial click-through page is a non-goal.
- There are **no component tests**, because Vitest runs in `node`. The UI is verified by typecheck, lint, build, e2e smoke checks and the manual steps.

**Non-goals:** password sign-up (accounts are still created by magic link or invite); changing the magic-link or invite flows; refactoring `/account`'s password section; MFA/reauthentication UI; admin-triggered resets; app-side password-strength rules beyond the 8-character minimum; sending email ourselves (Supabase → Resend sends it); an anti-scanner interstitial; editing the Supabase dashboard (the runbook lists it and the user does it); README changes.

## Change list
| File | Action | Why | Req | Prompt |
|---|---|---|---|---|
| `lib/auth/resolvePostConfirmRedirect.ts` | M | Export `RESET_PASSWORD_PATH` (additive) | R1, R2 | 01 |
| `app/api/auth/password-reset/route.ts` | C | `POST {email, captchaToken?}`: validate, rate-limit `auth-password-reset` 3/h per email, `resetPasswordForEmail(email, { redirectTo: <site>/auth/confirm?next=<RESET>, captchaToken })`, mask every upstream 429 as `{ok:true}` (cooldown → warn, any other 429 → error), forward other 4xx, 5xx → 500, `{ok:true}` | R1, R3 | 01 |
| `app/api/auth/password-reset/route.test.ts` | C | Validation, captcha passthrough, redirectTo, own limiter, 429 masking (cooldown → warn, project cap → error), 4xx/5xx, no email in logs | R1, R3 | 01 |
| `app/auth/confirm/route.ts` | M | Recovery predicate (reads `redirectType` through a narrow cast) → redirect to `RESET_PASSWORD_PATH`. The recovery hint adds `flow=recovery` to every error redirect | R2, R4 | 01 |
| `app/auth/confirm/route.test.ts` | M | Mock returns `data.redirectType`. Recovery success paths (code, token_hash, next, 0-group), `flow=recovery` on failures including the upstream error redirect, none on normal links | R2, R4 | 01 |
| `app/auth/reset-password/page.tsx` | C | Server wrapper with `robots: noindex` and a title | R2 | 02 |
| `app/auth/reset-password/ResetPasswordForm.tsx` | C | Session check (none/anonymous/failed → explain + link), new password + confirm, `updateUser` in try/catch, `signOut({scope:'others'})`, `assign("/")` | R2, R4, R5 | 02 |
| `e2e/smoke.spec.ts` | M | Signed-out `/auth/reset-password` shows the expired-link state and isn't redirected | R4 | 02 |
| `app/auth/login/LoginForm.tsx` | M | `reset` mode (a "Forgot password?" entry, email + Turnstile, POST, "If an account exists" sent screen), `?mode=reset`, two copy updates | R1, R3, R4 | 03 |
| `app/auth/error/page.tsx` | M | With `flow=recovery`: recovery copy plus "Request a new reset link" → `/auth/login?mode=reset` | R4 | 03 |
| `e2e/smoke.spec.ts` | M | "Forgot password?" opens the reset form, and the error page's recovery variant renders | R1, R4 | 03 |
| `docs/ops/launch-config.md` | M | §1: recovery in the email list, the Reset Password `token_hash` template, a new "Password reset emails" checklist (including the Redirect URLs glob) and a verify step that reads the full `redirect_to`, plus the 3 `<site>/auth/confirm` entries → `<site>/auth/confirm**`. §2: stale text fixed, Pro-plan note | R6 | 04 |
| `app/legal/privacy/page.tsx` | M | The Resend line adds password-reset emails; `LAST_UPDATED` | R6 | 04 |

## Blast radius
**Risk:** medium. This is additive, with no schema and no money paths, but `/auth/confirm` is on the critical path of every emailed sign-in, invite and email change, and auth is high-stakes by judgement.

| Affected | Kind | Via | Breaks? | Mitigation |
|---|---|---|---|---|
| `app/auth/confirm/route.ts` GET: magic links (`/api/auth/magic-link` emailRedirectTo) | Direct | Emailed links | No. Without `type=recovery`, a `recovery` redirectType or `next=/auth/reset-password`, the code path is unchanged | Existing 14 tests must pass, with only the mock shape changed |
| `/auth/confirm`: invites (`app/api/members/route.ts:142`, `redirectTo: <site>/auth/confirm`) and email change (`token_hash&type=email_change`, `docs/ops/email-change.md`) | Direct (non-graph) | Supabase emails | No. Neither type is `recovery` | Regression test: a normal token_hash link has no `flow` param |
| `app/auth/confirm/route.test.ts` mock | Direct | `exchangeCodeForSession` returns `{error}` only | Would break if the route destructured `data` strictly | The route reads `redirectType` through optional chaining on a cast, and the mock is extended |
| auth-js types: `exchangeCodeForSession(): Promise<AuthTokenResponse>` (`GoTrueClient.d.ts:765`, `lib/types.d.ts:210-213`) | Direct (type) | Data typed `{ user; session }`, with no `redirectType` | **Yes:** a bare `data?.redirectType` fails `tsc` (TS2339) *(audit)* | Narrow cast `(data as { redirectType?: string \| null } \| null)?.redirectType`, and the Done-when grep bans `any`/`@ts-ignore` |
| `lib/auth/resolvePostConfirmRedirect.ts` | Direct | Imported by the confirm route and its test | No, the export is additive | — |
| `app/auth/login/LoginForm.tsx` (sole importer `app/auth/login/page.tsx`) | Direct | Mode union widened | No. Password and magic behaviour is unchanged apart from 2 copy strings | e2e smoke and build |
| `app/auth/error/page.tsx` | Direct | Linked from the confirm route only | No. Without `flow` the output is identical | — |
| `lib/supabase/middleware.ts` | Transitive | Path allowances | No. `/auth/*` is allowed signed-out and isn't a page route; `/api/*` passes | Smoke test asserts no redirect |
| `app/layout.tsx` shell + `HydrateStores` | Transitive | Renders `/auth/*` | No. It no-ops without an active group, as on `/auth/login` | — |
| `lib/rate-limit.ts` (fails open since SABAY-52) | Transitive | New key `auth-password-reset` | No. It's a separate quota from `auth-magic-link` | — |
| `lib/sentry-scrub.ts` | Transitive | Logs | No. The new logs carry no address or password | Test asserts no email in log calls |
| `lib/log.ts` → Sentry (only `error` is captured, `:75-78`) | Transitive | Masked 429 | A `warn` for the project-wide email cap would never page *(audit)* | Any 429 other than the per-user cooldown → `log.error`. Test 11 |
| next-pwa runtime caching | Non-graph | The SW caches GET navigations | No. The POST isn't cached, and the reset page is NetworkFirst with client-side data | — |
| Supabase **Reset Password template** | Non-graph | Dashboard | No. The default `{{ .ConfirmationURL }}` works through the `code` path (same browser). The `token_hash` form makes it cross-browser | Runbook (04) |
| Supabase **CAPTCHA protection** | Non-graph | Applies to `/recover` | No. The token is forwarded, and Turnstile renders in reset mode | Prompt 03 mounts `<Turnstile>` in reset mode |
| Supabase **"Require current password"** | Non-graph | `updateUser` | **Yes if ON** | Assumption, plus a runbook check that it's OFF |
| Supabase "Emails sent per hour" + Resend 100/day | Non-graph | Shared quota | Adds a new email type to the same budget | The app limit of 3/h per address, plus a runbook note |
| HTTP contract `POST /api/auth/password-reset` | Non-graph | New | New route, only LoginForm calls it | — |
| `NEXT_PUBLIC_SITE_URL` via `resolveSiteUrl` | Non-graph | Reused | No new env vars | — |
| Supabase **Redirect URLs** allowlist (runbook gives the exact `<site>/auth/confirm`, `launch-config.md:85,161,240`) | Non-graph | `redirectTo` now carries `?next=` | **Yes on non-Site-URL hosts** (previews, secondary domains): Supabase sends the link to the Site URL root *(audit)* | Prompt 04: entries → `<site>/auth/confirm**`, a reset checkbox, and a verify step that reads the full `redirect_to` |
| `e2e/smoke.spec.ts` | Test | Edited in SABAY-62 and SABAY-63 | The units are sequential, SABAY-63 branched after SABAY-62 merges | — |

**Known risks in the touched area:**
- **PKCE browser binding** (`docs/ops/launch-config.md` "wrong_browser"). An installed iOS PWA has a separate cookie jar from Safari, so a reset requested in the app and opened from Mail fails with `wrong_browser` unless the Reset Password template uses `token_hash`. Mitigation: the runbook recommends the `token_hash` template, and the error copy tells the user what works.
- **Mail scanners burn one-time links** (`used`). This is documented and accepted.
- **SMTP/Resend dependency** (`docs/ops/launch-config.md` §1): if SMTP is down, no reset email arrives. Upstream 5xx is logged at `error`, so it reaches Sentry.
- **Masking the upstream 429** also hides a project-wide "emails per hour" cap from reset users (they see "sent"). The magic-link route still surfaces it. *Audit:* any 429 that isn't the per-user cooldown is logged at `error`, so it reaches Sentry. Only the cooldown stays at `warn`.
- **Turnstile sequencing** (§3): already satisfied, since the reset form renders the widget.

## Units
| Unit | Title | Category | Prompts | Depends | High-stakes | Acceptance criteria |
|---|---|---|---|---|---|---|
| SABAY-62 | Password recovery: reset API, confirm routing, reset page | Added | 01, 02 | — | yes (auth: `/auth/confirm` session routing, password update, session revocation → code-guardian) | R1/R3: `POST /api/auth/password-reset` returns `{ok:true}` for known and unknown emails and for every upstream 429 (cooldown → `log.warn`, any other 429 → `log.error`), 429 from its own limiter, forwards other 4xx, logs no address, and sends `redirectTo` = `<site>/auth/confirm?next=%2Fauth%2Freset-password`. R2/R4: a recovery `code` (redirectType `recovery`), a `token_hash&type=recovery`, or `next=/auth/reset-password` redirects to `/auth/reset-password` for users with 0 or more groups. Recovery failures carry `flow=recovery`, including an upstream `?error=…&next=/auth/reset-password` redirect, and non-recovery links are unchanged (all existing confirm tests green). `tsc` passes with no `any`/`@ts-ignore`. R2/R4/R5: `/auth/reset-password` signed-out or anonymous shows "Request a new reset link". With a session, it validates ≥ 8 characters and a match, calls `updateUser`, then `signOut({scope:'others'})`, then goes to `/`. A failed `getUser`/`updateUser` never leaves the page stuck. Code-guardian checks R5's order and the anonymous refusal explicitly. All Commands green. |
| SABAY-63 | Password recovery: "Forgot password?" entry, recovery error copy, runbook | Added | 03, 04 | SABAY-62 | no | R1/R3/R4: the login page has "Forgot password?" → reset form (email + Turnstile) → `POST /api/auth/password-reset` → "If an account exists for <email>…". `/auth/login?mode=reset` opens it directly. `/auth/error?error=<code>&flow=recovery` shows recovery copy and a "Request a new reset link" button to `/auth/login?mode=reset`. R6: the runbook covers the template, toggles, the Redirect URLs glob (`<site>/auth/confirm**` everywhere), a verify step that reads the full `redirect_to`, and the §2 fix. The privacy policy names password-reset emails. Manual: password sign-in and magic link still work. All Commands green. |

## Prompts
| # | Title | Unit | Model | Effort | Depends | Group | Files |
|---|---|---|---|---|---|---|---|
| 01 | Reset API + `/auth/confirm` recovery routing | SABAY-62 | opus | high | — | A | `lib/auth/resolvePostConfirmRedirect.ts`, `app/api/auth/password-reset/route.ts` (+test), `app/auth/confirm/route.ts` (+test) |
| 02 | `/auth/reset-password` page | SABAY-62 | sonnet | high | 01 | B | `app/auth/reset-password/page.tsx`, `app/auth/reset-password/ResetPasswordForm.tsx`, `e2e/smoke.spec.ts` |
| 03 | "Forgot password?" mode + recovery error copy | SABAY-63 | sonnet | medium | 01, 02 | C | `app/auth/login/LoginForm.tsx`, `app/auth/error/page.tsx`, `e2e/smoke.spec.ts` |
| 04 | Runbook + privacy policy | SABAY-63 | haiku | low | 03 | D | `docs/ops/launch-config.md`, `app/legal/privacy/page.tsx` |

- 01 is `opus` because it changes `/auth/confirm`, the session-establishing route behind every emailed sign-in, invite and email change, and defines the enumeration-safe contract of a public auth endpoint. A regression locks users out.
- 02 is `sonnet` rather than `opus`: it's a client form that mirrors `AccountForm.tsx:25-52`, with no server authz. Its session-sensitive bits (refuse anonymous, `signOut({scope:'others'})`) are spelled out verbatim, and SABAY-62's code-guardian gate reviews it.

## End-to-end verification
```bash
npm run lint
npx tsc --noEmit
npm test
npm run build
npm run e2e                      # needs .env.local per e2e/README.md; CI runs it on the PR

# R1/R3: route contract
npx vitest run app/api/auth/password-reset/route.test.ts
# R2/R4: recovery routing + flow=recovery, and no regressions for magic link / invite / email change
npx vitest run app/auth/confirm/route.test.ts
# R4: signed-out reset page + recovery error copy + forgot mode (SABAY-62 adds 1, SABAY-63 adds 2)
npm run build && npx playwright test e2e/smoke.spec.ts

# R3 manual, local (npm run dev): same body for a real and an unknown address
curl -s -X POST localhost:3000/api/auth/password-reset -H 'content-type: application/json' -d '{"email":"nobody-xyz@example.com"}'   # → {"ok":true}
```
Manual, on a preview or local build with a real account (R1, R2, R5):
1. `/auth/login` → "Forgot password?" → submit the account email → "If an account exists…". The email subject is "Reset your password". Read the link's full `redirect_to`: it must be `https://<host you're on>/auth/confirm?next=%2Fauth%2Freset-password`. A bare host means Supabase replaced it (allowlist), even though the host matches.
2. Open the link in the same browser → `/auth/reset-password` → save a new password → you land on `/` (or `/groups`/`/onboarding`), signed in.
3. Sign out, then sign in with the new password: it works, and the old password fails.
4. With a second browser signed in beforehand: within ≤ 1 h (or after a reload past token refresh) it's signed out.
5. Open a used link again → `/auth/error?error=used&flow=recovery` → "Request a new reset link" → the reset form.
6. Visit `/auth/reset-password` signed out, and again as a demo user → the expired-link state, with no form.

## Rollback
- **Order: revert SABAY-63 before SABAY-62.** Reverting SABAY-62 while SABAY-63 is live leaves "Forgot password?" POSTing to a 404.
- SABAY-63: revert the PR. The "Forgot password?" entry and the recovery copy disappear. SABAY-62's route and page stay but nothing links to them, which is harmless.
- SABAY-62: revert the PR (after SABAY-63). For in-flight links, 0-group users land signed in on `/onboarding`. Users with ≥ 1 group are sent to `next=/auth/reset-password`, which `resolvePostConfirmRedirect` honours (`:59-61`), so they hit a 404 but stay signed in. Either way they can set a password on `/account`. There's no schema or data change.
- Dashboard: if the `token_hash` Reset Password template misbehaves, restore `{{ .ConfirmationURL }}`.

## Outcome
Shipped as v2.6.0 (2026-12-23), 2 PRs (#211, #212), 4 prompts, 0 retries.
- **What shipped:** `POST /api/auth/password-reset` (enumeration-safe, 3/h per email) and `/auth/confirm` recovery routing with `flow=recovery` failures (R1, R2, R3, R4); `/auth/reset-password` with `updateUser` → `signOut({scope:"others"})` (R2, R4, R5); the "Forgot password?" mode, `?mode=reset` and recovery error copy (R1, R4); the runbook's "Password reset emails" section, the `<site>/auth/confirm**` Redirect URL glob, the §2 rewrite and the privacy policy line (R6).
- **Deviations:**
  - **AC change (SABAY-62, user-approved):** an upstream 5xx and send-time email rejections are masked as `{ok:true}` + `log.error`, not a 500, so an SMTP outage can't reveal which accounts exist. Only a status-less GoTrue error still returns 500.
  - Prompt 04 gained a **Logs** paragraph (log line names; send failures surface only in Sentry) from SABAY-62's Downstream note.
  - The plan stayed `audited` through SABAY-62; it was set to `in-progress` when SABAY-63 started.
  - Gates: SABAY-62 CI + code-guardian (APPROVE WITH NITS); SABAY-63 CI only.
- **Gotchas:**
  - Local Playwright browsers are out of date, so the e2e smoke tests ran only in CI; locally the pages were checked with curl against `next start`.
  - Users always see "sent", so a broken reset email is visible only in Sentry (`password reset send failed`, or `password reset throttled upstream` at error level).
  - Supabase silently replaces a non-allowlisted `redirect_to` with the Site URL on the same host; only the full `redirect_to` shows it. Hence `<site>/auth/confirm**`.
- **Still open (manual, after the main deploy):**
  - Password and magic-link sign-in regression check, and end-to-end verification steps 1–6 on production.
  - Supabase dashboard: the Reset Password `token_hash` template, the `<site>/auth/confirm**` Redirect URL, "Require current password when updating" off, minimum length ≤ 8 (`docs/ops/launch-config.md` → "Password reset emails").
  - Unowned follow-up: server/edge Sentry has `sendDefaultPii: true` and no `scrubPII` `beforeSend`.

## Log
- 2026-12-23: planned (approach A; stay signed in after reset; sign out other sessions, all chosen by the user)
- 2026-12-23: audited, 9 fixes applied (1 BLOCK, 5 FIX, 3 NOTE); slug renamed password-recovery → account-recovery
- 2026-12-23: tickets created: SABAY-61 (epic), SABAY-62 (prompts 01–02), SABAY-63 (prompts 03–04); Sprint 11 written to TASKS.md
- 2026-12-23: SABAY-62 started on branch SABAY-62; rollback point 7c9fb28b866329277104ed9095f4c710346d6600
- 2026-12-23: 01 done (opus, 0 retries): reset API (11 tests) + /auth/confirm recovery routing (14 existing + 10 new tests); redirectType read through the narrow cast.
- 2026-12-23: 02 done (opus, 0 retries): /auth/reset-password page + smoke test. Local e2e not run (Playwright browsers outdated); verified against `next start` (200, no redirect, noindex) and CI e2e green.
- 2026-12-23: SABAY-62 PR #211 green; gate: CI + code-guardian (user). code-guardian: APPROVE WITH NITS, 0 blockers. User applied should-fixes 1 (redact address, mask email_address_invalid/not_authorized), 2 (**AC change:** upstream 5xx masked as `{ok:true}` + log.error instead of 500, to keep an SMTP outage from revealing accounts), 4 + nits (claim-first and next routing tests, re-check session at submit, session-gone → no-session state, non-string email 400, log renamed `password reset requested`) in 6115d9f. Open: server/edge Sentry PII scrub (follow-up, out of scope).
- 2026-12-23: SABAY-62 merged (PR #211, fc1ded7). Prompt 03's route contract updated to the merged behaviour.
- 2026-12-23: SABAY-63 started on branch SABAY-63; rollback point ce88c7cdcd41a4f2dc4f7959e5162599f0f4361e. Plan status set to in-progress (missed on SABAY-62's first run). Prompt 04 amended with a **Logs** paragraph from SABAY-62's Downstream note (log lines + send failures surface only in Sentry). Pre-existing uncommitted `.claude/shared-context.md` change left untouched, not staged.
- 2026-12-23: 03 done (sonnet, 0 retries): reset mode + `?mode=reset`, recovery copy on /auth/error, 2 smoke tests. lint/tsc/test (391)/build green; local Playwright can't launch (outdated browsers), so verified with curl against `next start` (recovery + plain error pages, `?mode=reset`, "Forgot password?"); CI runs e2e. Manual sign-in regression still owed by the user.
- 2026-12-23: 04 done (haiku, 0 retries): runbook "Password reset emails" subsection (+ Logs paragraph), `<site>/auth/confirm**` in all 3 entries, §2 rewrite, SMTP list; privacy policy names password-reset emails, LAST_UPDATED December 23, 2026. All Done-when greps + lint/tsc green.
- 2026-12-23: SABAY-63 committed 6d6ad52, pushed (one-off HTTPS via gh, user-approved; SSH key refused), PR #212 → develop. CI green: lint-and-typecheck, test, e2e (new smoke tests pass), Vercel preview; rls-integration skipped.
- 2026-12-23: SABAY-63 gate: CI only (user). Awaiting merge; manual sign-in regression check (password + magic link) owed by the user before merge.
- 2026-12-23: SABAY-63 merged (PR #212, 418e73a). Sprint 11 released as v2.6.0. Plan done.
