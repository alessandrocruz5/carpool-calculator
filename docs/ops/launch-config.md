# Launch configuration runbook

This runbook covers the go-live configuration needed to open the app to
public self-serve signup. Self-serve group creation and onboarding already
ship in the app — what's left is dashboard-level config (no code diff) plus
the CAPTCHA provider setup that SABAY-43 consumes.

Work through the steps in order and check each one off. **Do not flip the
Supabase CAPTCHA toggle (step 3) until SABAY-43 is deployed** — see the
sequencing warning in that section.

## 1. Production SMTP (Resend)

Supabase's built-in email sender is rate-limited and unsuitable for public
signup — every magic-link and invite email must go through a real SMTP
provider with a verified sending domain.

- [ ] Sign up at [resend.com](https://resend.com) (free tier: 3,000
      emails/month, 100/day — re-evaluate before launch if volume is
      expected to exceed that).
- [ ] **Add and verify your sending domain** in Resend → Domains → Add
      Domain. Resend gives you DNS records to add at your domain registrar:
      - **SPF**: a `TXT` record (usually merged into an existing `v=spf1`
        record, or added as `v=spf1 include:amazonses.com ~all`).
      - **DKIM**: one or more `CNAME` records Resend provides.
      - Wait for Resend to show the domain as **Verified** (DNS propagation
        can take up to 24–48h, usually much faster).
- [ ] Create an API key in Resend → API Keys (sending-only scope is
      sufficient).
- [ ] In the Supabase dashboard → **Authentication → Emails → SMTP
      Settings**, enable "Custom SMTP" and fill in:
      | Field | Value |
      | --- | --- |
      | Sender email | e.g. `noreply@yourdomain.com` (must be on the verified domain) |
      | Sender name | e.g. `Sabay` |
      | Host | `smtp.resend.com` |
      | Port | `465` |
      | Username | `resend` |
      | Password | the Resend API key |
- [ ] Save, then **verify**: trigger a test signup (magic-link sign-in with
      a fresh email) and a test group invite (`/admin/members` → invite an
      email). Confirm both arrive from the custom sender address, and check
      the message headers show `spf=pass` and `dkim=pass` (Gmail: "Show
      original" on the received email).

### Troubleshooting: "the sign-in link is invalid"

Mail arriving and the link failing are separate problems — a delivered email
means SMTP is working, so stop looking at SMTP.

**First rule out the diagnostic itself.** Links from
`scripts/diagnose-email.ts` are *always* rejected, in both of its modes, and
that is expected. Sign-in pairs the emailed link with a secret the
requesting client keeps: plain `supabase-js` uses the implicit flow, whose
tokens arrive in the URL fragment that browsers never send to a server, and
`--via-app` mints a PKCE code whose verifier cookie goes to the script
process and dies with it. **Only a sign-in started in the browser produces a
clickable link** — so reproduce from the real login form before treating this
as a bug.

#### Check the link's `redirect_to` first

Open the email, copy the link without clicking it, and read the `redirect_to`
parameter:

```
https://<project>.supabase.co/auth/v1/verify?token=pkce_...&type=magiclink
  &redirect_to=https://www.sabay.cc/auth/confirm
                ^^^^^^^^^^^^^^^^^^^ must be the host you signed in from
```

**If that host is not the one you were on, sign-in cannot work and nothing
else in this section applies.** The PKCE code verifier is stored in a cookie,
and cookies belong to one origin: a link returning to a different host arrives
with no verifier, so `/auth/confirm` has nothing to exchange the code with.
This is what a stale hostname looks like — the link is well-formed, the mail
is delivered, and every sign-in still fails.

Two places can put the wrong host there, and both need to be right:

1. **Vercel → Settings → Environment Variables → `NEXT_PUBLIC_SITE_URL`**
   (Production scope). It is baked in at build time, so **redeploy** after
   changing it — editing the variable alone does not reach the running build.
2. **Supabase → Authentication → URL Configuration.** Set **Site URL** to the
   live origin, and list `<site>/auth/confirm**` under **Redirect URLs**.
   Supabase *silently replaces* a `redirect_to` that is not allowlisted with
   its own Site URL, so a correct app can still emit a wrong link. Keep the
   `*.vercel.app` preview pattern in the list if you want preview deployments
   to sign in too.

The app now settles which of the two it is on its own. Every send logs
`magic link sent` with the `emailRedirectTo` it *asked* for: if that line
shows the right host but the email shows the wrong one, Supabase overrode it
and the fix is the allowlist, not the env var. A deployment whose
`NEXT_PUBLIC_SITE_URL` disagrees with the host being browsed also logs
`emailed links point at a different origin than the request` at error level,
which reaches Sentry.

#### Read the error code first

`/auth/confirm` now names the cause instead of collapsing everything into
"invalid". Two places carry it:

- **The URL the user lands on**: `/auth/error?error=<code>`.
- **The platform logs** (Vercel → Deployment → Runtime Logs): a line
  `auth confirm failed: <code>` carrying `stage`, `grant` and the upstream
  `reason` verbatim. Only `invalid` escalates to Sentry — the rest are
  expected in normal use and would drown it, so search the runtime logs, not
  Sentry, when every sign-in is failing.

| Code | Meaning | Where to look |
| --- | --- | --- |
| `wrong_browser` | The link was opened somewhere other than the browser that requested it. The link is fine | The table below — this is the common one |
| `expired` | Link outlived its TTL | **Authentication → Email templates** → raise expiry |
| `used` | The one-time token was already consumed — often by a mail scanner that fetched the URL first | The table below |
| `incomplete` | The link reached us carrying no `code` and no `token_hash`+`type` | Email template is malformed, or the URL was truncated in transit |
| `invalid` | Anything we could not explain. Paged to Sentry | Read the `reason` field on the log line |

#### `wrong_browser`: why PKCE links are browser-bound

This is the default failure and it is not a bug in the link. `signInWithOtp`
stores a PKCE **code verifier** in a cookie belonging to the browser that
requested the link. `/auth/confirm` needs that cookie to exchange the `code`.
Open the mail anywhere else — your email app's in-app browser, or your phone
when you requested the link on a laptop — and the cookie is not there. A link
whose `redirect_to` names a different host does the same thing for the same
reason, so rule that out first with the section above.

Two fixes, and you probably want both:

1. **Immediate, no config**: request the link and open it in the *same*
   browser. The error page now says this and its "Send a new link" button
   lands you on a form in the right browser.
2. **Durable, one dashboard change**: make the link browser-independent by
   switching the Supabase email template to the `token_hash` form.
   `/auth/confirm` already accepts it and verifies it server-side with
   `verifyOtp`, so no code change is needed.

   Supabase dashboard → **Authentication → Email Templates → Magic Link**,
   replace the `{{ .ConfirmationURL }}` link with:

   ```html
   <a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=magiclink">Sign in to Sabay</a>
   ```

   Apply the same change to **Invite user** (`type=invite`) and **Change
   Email Address** (`type=email_change`), which route through `/auth/confirm`
   too. For **Reset Password** use `type=recovery&next=/auth/reset-password`
   (full link under "Password reset emails" below). Confirm **Site URL**
   under **Authentication → URL Configuration** is the live domain —
   `{{ .SiteURL }}` renders it verbatim into every link.

   Trade-off worth knowing: a `token_hash` link works in any browser, which
   is the point, but that also means anyone holding the URL can use it. Keep
   the expiry short (**Authentication → Email templates**), and prefer this
   only if the browser-bound flow is actually costing you sign-ins.

#### The rest

| Symptom | Cause | Fix |
| --- | --- | --- |
| `used`, or fails on first click | A corporate mail scanner (Outlook Safe Links and similar) fetched the URL first and burned the one-time token | The `token_hash` template change above, plus keep link expiry short |
| Always invalid, any browser, no verifier error | The redirect target isn't allowlisted, so Supabase never issues a usable code | **Authentication → URL Configuration**: set Site URL and add `<site>/auth/confirm**` to Redirect URLs |
| Worked, then stopped after a while | Link expired | Send a fresh one; tune expiry under **Authentication → Email templates** |
| Link lands on the old Vercel host | `NEXT_PUBLIC_SITE_URL` in Vercel, or Supabase's Site URL, still points at the previous domain | Update both, then redeploy — env var edits do not reach deployments already built |

### Troubleshooting: "SMTP is not working"

No SMTP credentials or mail code live in this repo. Every email the app
sends — magic-link sign-in (`/api/auth/magic-link` → `signInWithOtp`),
group invites (`/api/members` → `admin.inviteUserByEmail`), password resets
(`/api/auth/password-reset` → `resetPasswordForEmail`), and email changes
(`/api/account/change-email` → `updateUser`) — is handed to
Supabase Auth, which sends it over the SMTP configured above. **So a
delivery failure is dashboard or Resend configuration, not a code
change.**

First, settle the one question that splits the diagnosis in half — did
Supabase **reject** the send, or **accept** it and the mail died downstream?
Those look identical from the browser. Ask Supabase directly:

```bash
npx tsx scripts/diagnose-email.ts you@example.com
```

It prints the raw upstream error and maps it to the dashboard setting
responsible. Then corroborate with:

1. **Supabase dashboard → Logs → Auth logs.** Carries the upstream SMTP
   error verbatim.
2. **Resend → Emails.** If the message is not listed at all, Supabase is
   still using its built-in sender — "Custom SMTP" was never actually
   enabled or saved. If it is listed, read its delivery status there.
3. **Sentry.** `magic link send failed` and `member invite email failed to
   send` both now carry the upstream `reason`.

**If the send is accepted but nothing arrives**, the rejection causes below
are all ruled out — GoTrue sends synchronously, so bad credentials, a
CAPTCHA block and a rate limit would each have returned an error. One test
separates the two remaining causes: send to an address that **is a member
of your Supabase organization** and compare.

- Member address arrives, others don't → **"Custom SMTP" is not actually in
  effect.** Supabase is still on its built-in sender, which only delivers to
  your own org's members and silently drops everything else. This is the
  usual cause of "the API says sent and no mail exists". A checked *Enable
  Custom SMTP* box does not disprove it — an unsaved form, or the setting
  living on a different project than the one you tested, both present
  exactly this way. **Resend → Emails is the authority**: if the send is not
  listed there, Resend was never in the path, whatever the checkbox says.
- Neither arrives → custom SMTP is live but Resend is dropping it. Check
  Resend → Emails for the message's status and that the domain is Verified.

Because of that first case, an org address arriving proves nothing on its
own. Always confirm with an outside address before concluding SMTP works.

**If a direct send arrives but signing in through the app still doesn't**,
the two runs differ only in whose environment they use, so test the app's
own path with its own environment:

```bash
npx tsx scripts/diagnose-email.ts you@example.com --via-app https://your-app.vercel.app
```

A split result means the deployment points at a different Supabase project
than your `.env.local`. Compare `NEXT_PUBLIC_SUPABASE_URL` in Vercel →
Settings → Environment Variables against the URL the script prints, and
confirm a redeploy has happened since it last changed — env var edits do
not reach deployments that were already built.

Then work the common causes:

| Symptom | Cause | Fix |
| --- | --- | --- |
| Send is accepted, but mail only ever reaches your own org's members | "Custom SMTP" is off, so the built-in sender is in use | **Authentication → Emails → SMTP Settings** → enable Custom SMTP and save (§1 above) |
| **Every** send fails, including the very first, with a CAPTCHA-ish error | **Authentication → Attack Protection** has CAPTCHA protection on while the deployment has no `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, so the widget renders nothing and no token is ever sent | Set the Turnstile env vars in Vercel and redeploy, or turn the toggle off until they are set — see the sequencing warning in §3 |
| `535` / auth failed | Username is not literally `resend`, or the password is not a Resend API key | Username must be the literal string `resend`; the password is the API key (`re_…`) |
| `550` / sender rejected | "Sender email" is not on a domain Resend shows as **Verified** | Use an address on the verified domain, or finish DKIM/SPF verification |
| Connection times out | Port `465` (implicit TLS) blocked upstream | Try port `587` (STARTTLS) with the same credentials |
| `429` / "email rate limit exceeded" | Supabase Auth's own per-hour email cap, which applies **even with custom SMTP** | Dashboard → **Authentication → Rate Limits** → raise "Emails sent per hour" |
| Sign-in says "too many requests" but no SMTP error appears | The app's own limit — 3 magic links per hour per address (`/api/auth/magic-link`) — never reached Supabase | Expected; wait out the hour or test with another address |
| Nothing arrives after ~100 messages in a day | Resend free tier caps at 100/day, 3,000/month | Wait for the reset or upgrade the Resend plan |
| Email arrives, but the link lands on the wrong host | `NEXT_PUBLIC_SITE_URL` unset, or the redirect is not allowlisted | Set `NEXT_PUBLIC_SITE_URL`, and add `<site>/auth/confirm**` under **Authentication → URL Configuration → Redirect URLs** |

A group invite whose email fails still records a durable membership — the
invitee is claimed on first sign-in — and `/admin/members` now says so and
prompts the driver to pass the sign-in link on by hand. Magic-link sign-in
has no such fallback: if SMTP is down, nobody new can get in.

### Password reset emails

"Forgot password?" on `/auth/login` sends Supabase's **Reset Password**
email (`/api/auth/password-reset`, 3 per hour per address). The link lands on
`/auth/confirm`, which recognises a recovery link and sends the user to
`/auth/reset-password` to choose a new password; every other session of that
account is then signed out. The response never says whether an account exists.

- [ ] **Authentication → Email Templates → Reset Password**: switch the link to
      the browser-independent form (recommended — the default
      `{{ .ConfirmationURL }}` works only in the browser that requested it, so a
      reset asked for in the installed iOS app and opened from Mail fails as
      `wrong_browser`):

      ```html
      <a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery&next=/auth/reset-password">Reset your password</a>
      ```
- [ ] **Authentication → URL Configuration → Redirect URLs**: reset links ask
      to return to `<site>/auth/confirm?next=%2Fauth%2Freset-password`, so
      every entry this flow can hit must also match the query string. Use
      `<site>/auth/confirm**`, as the steps above now say. An entry without
      the trailing `**` won't match, and a preview pattern ending in `/**`
      already does. If no entry
      matches, Supabase silently sends the link to the Site URL root instead,
      on the same host, which you can only spot by reading the full
      `redirect_to` (step 1 below).
- [ ] **Authentication → Sign In / Providers → Email**: **"Require current
      password when updating"** must be **off**. With it on, Supabase refuses the
      new password on `/auth/reset-password` (and on `/account` for magic-link
      users). "Secure password change" may stay on — a recovery session is fresh.
- [ ] Same page: minimum password length **8 or lower** (the app asks for 8; a
      higher Supabase minimum still works, its message is shown inline).
- [ ] Recommended: **Authentication → Emails → Security notifications → Password
      changed** on, so the owner hears about a reset they didn't make.
- [ ] CAPTCHA protection (§3) also guards reset requests; the reset form renders
      the Turnstile widget, so no extra step.
- [ ] Reset emails share Supabase's "Emails sent per hour" cap and Resend's daily
      quota with sign-in and invite emails.

**Verify** (production, real account):

1. `/auth/login` → **Forgot password?** → submit the address → "If an account
   exists…". The email's subject is "Reset your password". Copy the link
   without clicking it. With the default template, its `redirect_to` must
   read in full `https://<live host>/auth/confirm?next=%2Fauth%2Freset-password`.
   A bare `https://<live host>` means the allowlist entry above is missing,
   even though the host is right. With the `token_hash` template, the link
   must start with `https://<live host>/auth/confirm?token_hash=` and contain
   `type=recovery`.
2. Open it → `/auth/reset-password` → save a new password → you land in the app.
3. Sign out and sign in with the new password; the old one fails.
4. A second browser that was signed in loses its session within an hour.
5. Submit an address with no account: same message, no email arrives.

Failures land on `/auth/error?error=<code>&flow=recovery`; the codes mean the
same as in "Read the error code first" above.

**Logs.** The user always sees "If an account exists…", so a reset that
never went out shows up only on the server. Each request logs
`password reset requested` with the `redirectTo` it asked for (never the
address). A failed send logs `password reset send failed` (Supabase or
SMTP down, or the address rejected at send time), and the project-wide
email cap logs `password reset throttled upstream`; both are errors, and
Sentry is the only place they surface. The per-user send cooldown logs
`password reset throttled upstream` too, but only as a warning in the
Vercel logs.

## 2. Leaked-password protection

Supabase can reject passwords that appear in known breach databases
(HaveIBeenPwned k-anonymity check). Users can set a password (on
`/account`, or through "Forgot password?") and sign in with it, so this
check covers every password they choose. Supabase offers it on the Pro
Plan and above; on the Free plan the toggle is unavailable.

- [ ] Supabase dashboard → **Authentication → Policies** (or **Auth →
      Settings** depending on dashboard version) → enable **"Leaked
      password protection"**.
- [ ] **Verify**: Supabase dashboard shows the toggle as enabled. Then try
      to save a well-known leaked password (e.g. `password123`) on
      `/account`; Supabase rejects it.

## 3. Cloudflare Turnstile (CAPTCHA on sign-in)

SABAY-43 adds Turnstile to the sign-in form to stop bot signups. This step
sets up the Turnstile *provider* side (site key, secret key) — the app
code that sends and verifies the token ships in SABAY-43.

- [ ] Sign in to the [Cloudflare dashboard](https://dash.cloudflare.com) →
      **Turnstile** → **Add a site**.
- [ ] Domain: your production domain (add `localhost` too if you want
      Turnstile to render in local dev — use a test/dev widget mode key,
      not the production one).
- [ ] Widget mode: **Managed** (recommended default — Cloudflare decides
      when to show an interactive challenge vs. running invisibly).
- [ ] Copy the **Site Key** (public) and **Secret Key** (server-only).
- [ ] Add to `.env.local` / Vercel env vars:
      - `NEXT_PUBLIC_TURNSTILE_SITE_KEY` — the site key
      - `TURNSTILE_SECRET_KEY` — the secret key
      (see `.env.example` for the documented shape).

> **Sequencing warning — read before enabling anything in Supabase:**
> Supabase Auth has its own "Enable CAPTCHA protection" toggle under
> **Authentication → Attack Protection**, which — once turned on — requires
> every auth request (magic-link sign-in) to include a valid Turnstile
> token or Supabase rejects it with an error.
>
> **Deploy SABAY-43 to production *before* flipping that toggle.** If the
> toggle is enabled first, the client isn't sending tokens yet and **every
> sign-in breaks** (existing users included) until SABAY-43 ships.
>
> Correct order:
> 1. Set up the Turnstile site above and add the keys to Vercel env vars.
> 2. Deploy SABAY-43 (adds `components/Turnstile.tsx` to the login form and
>    verifies the token server-side in `/api/auth/magic-link`).
> 3. **Then** go to Supabase dashboard → **Authentication → Attack
>    Protection** → enable **"Enable CAPTCHA protection"**, provider
>    **Turnstile**, paste the secret key.
> 4. **Verify**: sign out, attempt sign-in on production. Confirm the
>    Turnstile widget renders on the login form and sign-in still succeeds.
>    Then confirm an automated/no-token request to
>    `/api/auth/magic-link` is rejected (e.g. `curl` the endpoint directly
>    without a token — expect a 4xx).

## 4. Live demo (anonymous sign-ins)

The landing page's "Try the live demo" button calls `POST /api/demo/start`,
which uses Supabase anonymous sign-in and seeds a private "Demo carpool" per
visitor. `public.purge_stale_demo_users()` runs hourly (at :15) through pg_cron
as job `demo-purge` and deletes anonymous users older than 24 h, at most 100
per run. Anonymous users get 403 on invites, change-email and Sheets export.

Responses from `POST /api/demo/start`, for reference:

| Status | Meaning |
| --- | --- |
| 200 | `ok`: demo session created and seeded |
| 409 | `already_signed_in` |
| 429 | rate limited (`demo:start`, 5/h per IP) |
| 503 | `demo_unavailable`: anonymous sign-ins are disabled |
| 500 | `demo_seed_failed` |

### Before enabling

Enable Supabase → **Authentication → Sign In / Providers → Allow anonymous
sign-ins** only after the demo code is deployed **and** all three demo
migrations are confirmed applied in prod. Merging the code does not apply
migrations to prod. Run these in the prod SQL Editor first; if any fails, do
not enable the toggle:

- [ ] `select pg_get_functiondef('public.link_member_by_email(uuid,text,text)'::regprocedure) ~ 'is_anonymous';` → `true`
      (`20261221130000_link_member_reject_anonymous.sql`; without it a demo visitor can invite by calling the RPC directly).
- [ ] `select jobname from cron.job where jobname = 'demo-purge';` → one row
      (`20261221120000_demo_purge.sql`).
- [ ] `select with_check from pg_policies where policyname = 'invites_insert';` → must contain `is_anonymous`
      (`20261221140000_member_writes_reject_anonymous.sql`, which makes `invites_insert`, `members_insert` and `members_update` reject anonymous users).

Also required before enabling:

- [ ] **CAPTCHA (Turnstile) is configured** (see the order below).
- [ ] **Upstash rate limiting is working.** Demo start is limited to 5/h per IP,
      but with Upstash down the limiter fails open and the demo endpoint is unthrottled.
- [ ] Recommended: run the demo seed once against a local Supabase stack
      (`supabase start`, with anonymous sign-ins enabled locally). CI never
      verifies RLS: the `rls-integration` job has no secrets and silently skips.

### CAPTCHA order

Set `NEXT_PUBLIC_TURNSTILE_SITE_KEY` in Vercel and redeploy; **then** turn on
Supabase Attack Protection → CAPTCHA (Turnstile secret). Turning CAPTCHA on
first breaks password sign-in, magic links **and** the demo. This is the
Sprint 7 lesson (see §3), now covering one more surface.

### Verify

- `select jobname, schedule from cron.job where jobname = 'demo-purge';`
- `select count(*) from auth.users where is_anonymous;` stays bounded.
- Skipped purges: `select count(*) from auth.users where is_anonymous and created_at < now() - interval '48 hours';`
  A non-zero count means users are being skipped (per-user warnings only reach
  the Postgres logs). Also inspect `cron.job_run_details` for the `demo-purge`
  job (`select status, return_message, start_time from cron.job_run_details d join cron.job j using (jobid) where j.jobname = 'demo-purge' order by start_time desc limit 10;`).
  The purge handles at most 100 users per hourly run, so a large backlog drains over several runs.

### Disable the demo instantly

Turn the anonymous sign-ins toggle off. The button then shows "temporarily
unavailable" (the endpoint returns 503 `demo_unavailable`).

### Rate limiting (Upstash)

Rate limits (magic links, writes, demo start) are stored in Upstash Redis.
When Upstash is unreachable the limiter **fails open**: requests go through
and a throttled `log.error` (at most once every 5 minutes per instance) alerts
through Sentry. To recover from a deleted or broken DB: create a new Redis
database at [upstash.com](https://upstash.com), replace **both**
`UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in Vercel
(Production scope), and redeploy. If either var is unset, rate limiting is a no-op.

## 5. Uptime monitoring

Already documented in [`docs/ops/uptime.md`](./uptime.md) — the API health
check and homepage monitors described there should be live before opening
signup publicly. This step is just a pointer; no new config here.

- [ ] Confirm both monitors in `docs/ops/uptime.md` are set up and the test
      alert email was received (see that doc's own checklist).

## Rollback

If anything in this runbook causes an incident (e.g. the CAPTCHA toggle
was flipped too early per the warning above):

1. Supabase dashboard → **Authentication → Attack Protection** → disable
   "Enable CAPTCHA protection" immediately restores sign-in.
2. Custom SMTP can be disabled the same way (toggle "Custom SMTP" off) to
   fall back to Supabase's built-in sender if the Resend domain has an
   issue.
