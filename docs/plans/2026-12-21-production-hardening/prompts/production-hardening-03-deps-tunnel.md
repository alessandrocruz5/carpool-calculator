---
type: prompt
plan: "[[2026-12-21-production-hardening]]"
id: 03
unit: SABAY-53
status: todo
model: sonnet
effort: medium
depends_on: []
parallel_group: A
files:
  create: []
  modify: [package.json, package-lock.json, middleware.ts]
  delete: []
---
# 03 · Sentry bump, tunnel matcher, dependency hygiene

## Task
1. Upgrade `@sentry/nextjs` to the latest **10.x** release. It must be newer than 10.75.1, which clears the critical advisory "Sentry-Javascript: Middleware Bypass when using Tunnel route".
2. Move `shadcn` from `dependencies` to `devDependencies`.
3. Run `npm audit fix` **without `--force`**.
4. Exclude the Sentry tunnel path `/monitoring` from the auth middleware matcher.

## Context
Repo: `/home/apa/Code/carpool-calculator`. Current: `next` 14.2.35 (stays; the major upgrade is a non-goal), `@sentry/nextjs` 10.54.0, `shadcn` ^4.7.0 in `dependencies`.

- `shadcn` is the component CLI. Grep finds no import of it in `app/`, `components/` or `lib/`. In prod deps it pulls in `@modelcontextprotocol/sdk`, `hono`, `body-parser`, `express`-family packages and more, which accounts for many of the `npm audit --omit=dev` highs. Vercel installs devDependencies at build time, so moving it is safe.
- `next.config.mjs` uses `withSentryConfig(..., { tunnelRoute: "/monitoring", ... })`. Sentry's docs say the tunnel route must not be matched by middleware.
- Today `middleware.ts:9-12` matches `/monitoring`. Signed-out browsers' error envelopes get a 307 to `/auth/login` (dropped). Signed-in envelopes trigger member lookups in `lib/supabase/middleware.ts`.

**`middleware.ts` matcher (current):**
```ts
"/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|sw\\.js|icon-.*\\.png|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
```
Add `monitoring` to the negative lookahead as a path segment: `…|sw\\.js|monitoring|icon-.*\\.png|…`. Nothing else changes.

Steps:
1. `npm install @sentry/nextjs@^10 --save` (lands on the latest 10.x). Confirm the installed version is > 10.75.1 with `node -e 'console.log(require("@sentry/nextjs/package.json").version)'`. If that `require` path isn't exported, read `node_modules/@sentry/nextjs/package.json` instead.
2. `npm uninstall shadcn && npm install -D shadcn@^4.7.0`.
3. `npm audit fix` (never `--force`; it would jump `next` to 16 and downgrade `next-pwa`).
4. Edit `middleware.ts`.
5. If the Sentry bump prints deprecation warnings for options in `next.config.mjs`, `sentry.*.config.ts` or `instrumentation*.ts`, list them in your report but don't edit those files (out of scope). The build must still pass.

## Do not
- Use `npm audit fix --force`, or upgrade `next`, `react` or `@ducanh2912/next-pwa` across a major.
- Edit `next.config.mjs`, `lib/supabase/middleware.ts` or any Sentry config file.
- Touch files outside the `files` list.
- Create or switch branches, commit, or push.

## Done when
```bash
npm run lint
npx tsc --noEmit
npm test
npm run build
npm audit --omit=dev | grep -i "sentry" || echo "OK: no sentry advisory"
node -e 'const p=require("./package.json");if(p.dependencies.shadcn)process.exit(1);if(!p.devDependencies.shadcn)process.exit(2)'
```
- The matcher regex contains `monitoring`.
- The report lists the before/after `npm audit --omit=dev` counts.
