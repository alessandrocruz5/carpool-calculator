---
type: prompt
plan: "[[2026-12-23-account-recovery]]"
id: 04
unit: SABAY-63
status: done
model: haiku
effort: low
depends_on: [03]
parallel_group: D
files:
  create: []
  modify: [docs/ops/launch-config.md, app/legal/privacy/page.tsx]
  delete: []
---
# 04 · Runbook + privacy policy

## Task
Document the Supabase dashboard settings the new password-reset flow depends on, fix stale text in the launch runbook, and name password-reset emails in the privacy policy. Use the exact text below. Don't renumber sections: other docs refer to "§3" and "§4".

## Context
Repo: `/home/apa/Code/carpool-calculator`. The app now has a password-reset flow. "Forgot password?" on `/auth/login` POSTs to `/api/auth/password-reset`, which calls Supabase `resetPasswordForEmail` with `redirectTo = <site>/auth/confirm?next=/auth/reset-password` and a limit of 3/h per address. `/auth/confirm` recognises recovery links and redirects to `/auth/reset-password`, where the user sets a new password. Other sessions are then signed out. Failures go to `/auth/error?error=<code>&flow=recovery`.

### Edits to `docs/ops/launch-config.md`
The sentences below are hard-wrapped at about 75 columns in the file, so they span several lines. Replace the whole line blocks quoted here, and re-wrap your text to the same width.

1. Lines ~146-149 (in "#### `wrong_browser`: why PKCE links are browser-bound") currently read:
   ```
      Apply the same change to **Invite user** (`type=invite`) and **Change
      Email Address** (`type=email_change`), which route through `/auth/confirm`
      too. Confirm **Site URL** under **Authentication → URL Configuration** is
      the live domain — `{{ .SiteURL }}` renders it verbatim into every link.
   ```
   Insert this sentence after `too.` and before `Confirm **Site URL**`, keeping the 3-space indent and re-wrapping:
   `For **Reset Password** use `type=recovery&next=/auth/reset-password` (full link under "Password reset emails" below).`
2. Lines ~167-170 (in "### Troubleshooting: "SMTP is not working"") currently read:
   ```
   No SMTP credentials or mail code live in this repo. Every email the app
   sends — magic-link sign-in (`/api/auth/magic-link` → `signInWithOtp`),
   group invites (`/api/members` → `admin.inviteUserByEmail`), and email
   changes (`/api/account/change-email` → `updateUser`) — is handed to
   ```
   Change it so the list reads: magic-link sign-in (…), group invites (…), password resets (`/api/auth/password-reset` → `resetPasswordForEmail`), and email changes (…). Re-wrap it, and keep the rest of the paragraph.
3. Add a new subsection at the **end of §1**. That's after the paragraph ending `if SMTP is down, nobody new can get in.` (line ~245) and immediately before the line `## 2. Leaked-password protection`:

```markdown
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
```

(The **Logs** paragraph was added at build time from SABAY-62's Downstream note in TASKS.md. Keep each backticked log name on one line.)

4. "## 2. Leaked-password protection" (lines ~247-258). Replace the intro paragraph, which currently reads:
   ```
   Supabase can reject passwords that appear in known breach databases
   (HaveIBeenPwned k-anonymity check). This app uses magic-link auth only
   (no password sign-in), but the toggle is a cheap, no-downside hardening
   step in case password auth is ever enabled later.
   ```
   with:
   ```
   Supabase can reject passwords that appear in known breach databases
   (HaveIBeenPwned k-anonymity check). Users can set a password (on
   `/account`, or through "Forgot password?") and sign in with it, so this
   check covers every password they choose. Supabase offers it on the Pro
   Plan and above; on the Free plan the toggle is unavailable.
   ```
   Then replace the verify item, which currently reads:
   ```
   - [ ] **Verify**: Supabase dashboard shows the toggle as enabled. No
         user-facing check needed since this app has no password sign-up flow.
   ```
   with:
   ```
   - [ ] **Verify**: Supabase dashboard shows the toggle as enabled. Then try
         to save a well-known leaked password (e.g. `password123`) on
         `/account`; Supabase rejects it.
   ```

5. The Redirect URLs entry, in the 3 places that give it (audit 2026-12-23). Change only the backticked `` `<site>/auth/confirm` `` to `` `<site>/auth/confirm**` `` and leave the rest of each line as it is. This still matches magic-link, invite and email-change links, and it also matches the reset link's `?next=` query:
   - Line ~85 (in "Check the link's `redirect_to` first"): `live origin, and list `<site>/auth/confirm` under **Redirect URLs**.`
   - Line ~161 (the "Always invalid, any browser" row of "The rest" table).
   - Line ~240 (the "Email arrives, but the link lands on the wrong host" row of the SMTP troubleshooting table).

   After this, `grep -c '<site>/auth/confirm`' docs/ops/launch-config.md` (a bare entry followed by a backtick) returns 0.

### Edits to `app/legal/privacy/page.tsx`
- Line ~101: `<li>Resend (sends sign-in and invite emails; processes your email address)</li>` → `<li>Resend (sends sign-in, password-reset and invite emails; processes your email address)</li>`.
- Line 9: set `LAST_UPDATED` to today's date in the same format (e.g. `"December 23, 2026"`).
- Change nothing else.

## Do not
- Touch files outside the `files` list. If you must, stop and report why.
- Renumber or reorder sections, or rewrite text not named above.
- Create or switch branches, commit, or push.

## Done when
```bash
npm run lint
npx tsc --noEmit
grep -n "### Password reset emails" docs/ops/launch-config.md
grep -n "type=recovery&next=/auth/reset-password" docs/ops/launch-config.md
grep -n 'auth/confirm\*\*' docs/ops/launch-config.md                 # → the new checkbox + the 3 updated entries (~85, ~161, ~240)
grep -n 'next=%2Fauth%2Freset-password' docs/ops/launch-config.md   # → the checkbox and Verify step 1
grep -n 'password reset send failed' docs/ops/launch-config.md      # → the Logs paragraph
grep -c "magic-link auth only" docs/ops/launch-config.md   # → 0
grep -c '<site>/auth/confirm`' docs/ops/launch-config.md   # → 0 (every entry now ends in **)
grep -n "password-reset" app/legal/privacy/page.tsx
```
- §1 still ends right before `## 2. Leaked-password protection`, and the section numbers 1–5 are unchanged.
