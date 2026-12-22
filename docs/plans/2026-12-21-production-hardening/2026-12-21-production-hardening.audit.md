## Audit · production-hardening · 2026-12-21 · Codex (GPT-6) · BLOCK
Status: applied 2026-12-21: 1 applied, 0 disputed

Graph built: none · Symbols traversed: 0 · Missed blast-radius items: 1

| Sev | Check | Finding | Evidence | Fix |
|---|---|---|---|---|
| BLOCK | Notes & constraints / Breakage | The application guard does not protect the demo group from direct RPC calls. Anonymous Supabase users use the `authenticated` Postgres role, and `link_member_by_email` is executable by `authenticated`; it only checks whether the caller is a driver in the supplied group. `create_group` makes the demo user a member with role `both`, so a demo visitor can call the RPC directly and add an existing account to the private demo group (or create a pending invite). That breaks R3's per-visitor privacy and contradicts the planned invite restriction. | `supabase/migrations/20260522023800_group_rpcs.sql:49-91` grants `link_member_by_email` to `authenticated` and authorizes by `is_group_driver(p_group_id)`; `supabase/migrations/20260522023800_group_rpcs.sql:11-42` creates the owner membership; prompt 07 only guards `app/api/members/route.ts`; prompt 09 creates a user with `signInAnonymously`; plan assumption at `2026-12-21-production-hardening.md:118` explicitly accepts the direct RPC exposure. | Add an `is_anonymous` rejection in the security-definer RPC (in a new migration, preserving migration immutability), and cover direct RPC denial for an anonymous session in the RLS integration suite. Include the migration/test files in the change list and prompt files, and make U5/U6 dependencies ensure the guard is deployed before the demo is enabled. |

**Bloat estimate:** planned ~35 files / ~700 LOC; minimal viable ~35 files / ~700 LOC. The scope is proportionate to the six requirements; the required RPC fix adds one migration and integration coverage.
**Model cost:** 01–12: retain current mix; security-definer migration/RLS and shared auth prompts appropriately use opus, docs/UI use sonnet. No cost-only downgrade recommended.

### Prompt for Claude
Run: `/apply-review production-hardening`

Or, without claude-config, paste:
~~~text
In `/home/apa/Code/carpool-calculator`, update the production-hardening plan and prompts to close this BLOCK finding:
- `supabase/migrations/20260522023800_group_rpcs.sql:49-91`: the authenticated `link_member_by_email` security-definer RPC allows a Supabase anonymous demo user (who has the authenticated database role and is a driver in their demo group) to add an existing account or create a pending invite directly, bypassing the API guard. Add a forward migration that rejects anonymous callers in the RPC, add direct-RPC denial coverage for an anonymous session in the RLS integration suite, and update the plan's scope, declared files, dependencies and verification instructions accordingly. Do not edit the historical migration.
Files Claude may touch: the audit finding's applicable plan and prompt files, plus the forward migration and integration test called for in the finding. Never create or switch branches, commit or push unless this is build-unit's pr fix loop. Done when the plan explicitly closes the direct RPC path and the test proves an anonymous caller is rejected.
~~~

## Audit · production-hardening · 2026-12-21 · Codex (GPT-6) · BLOCK
Status: applied 2026-12-21: 2 applied, 0 disputed

Graph built: none · Symbols traversed: 0 · Missed blast-radius items: 0

| Sev | Check | Finding | Evidence | Fix |
|---|---|---|---|---|
| BLOCK | Usability / Breakage | The purge integration test does not exercise the rows whose foreign keys make this deletion hazardous. It creates only an anonymous group, then asserts that the group and user disappear. The migration prompt itself identifies non-cascading references from `cars`, `trips`, `fillups` and `member_invites`, plus a possible `trips.car_id` reference, but the test never creates those dependent rows. A successful test therefore does not prove the cleanup order works against a populated demo, and the hourly job could fail on exactly the seeded data it must remove. | `production-hardening-04-demo-purge-migration.md:36-43,55-68` lists these constraints; `:80-86` sets up only a group and checks its deletion and user deletion. The real demo seeder in `production-hardening-09-demo-seed-start.md:56-69` creates a car, passengers, gas price, fillups and trips. | Extend the RLS integration case to create representative seeded dependent rows (at minimum car, fillup, trip/payment and any applicable invite reference), invoke purge, and assert deletion succeeds and no dependent rows remain. Keep the normal user's group preservation assertion. |
| FIX | Model fit | Prompt 01 is assigned Sonnet even though the plan classifies the admin client as shared code with eight callers and the workflow says shared code uses Opus. The change is small, but the declared shared blast radius makes this a direct model-policy mismatch. | `2026-12-21-production-hardening.md:183-184` identifies shared admin-client code and eight callers; `:234` and `production-hardening-01-admin-key-health.md:7` assign Sonnet. Workflow §6 says any `Shared code:` uses Opus. | Assign Opus to prompt 01 and update its model row/justification, or narrow the stated shared-code classification with evidence that this path is not shared. |

**Bloat estimate:** planned ~37 files / ~750 LOC; minimal viable ~37 files / ~750 LOC. Scope is proportionate; the purge test needs stronger realistic setup, not broader product scope.
**Model cost:** 01: Sonnet → Opus (shared admin-client callers); 02–13: retain current mix.

### Prompt for Claude
Run: `/apply-review production-hardening`

Or, without claude-config, paste:
~~~text
In `/home/apa/Code/carpool-calculator`, apply these audit findings to the production-hardening plan and prompts:
- `docs/plans/2026-12-21-production-hardening/prompts/production-hardening-04-demo-purge-migration.md:80-86`: the purge integration test creates only a group, so it does not exercise the non-cascading `cars`, `trips`, `fillups` and `member_invites` references described at `:36-68`, or prove a populated seeded demo can be purged. Add representative dependent rows to the test and assert purge succeeds with no residual rows while preserving the normal user's group.
- `docs/plans/2026-12-21-production-hardening/prompts/production-hardening-01-admin-key-health.md:7` and `docs/plans/2026-12-21-production-hardening/2026-12-21-production-hardening.md:234`: prompt 01 is Sonnet although the admin client is classified as shared code with eight callers at plan `:183-184`; assign Opus and update the prompt table/justification.
Files Claude may touch: the named plan and prompt files, plus any prompt file list or verification text needed to make these fixes self-contained. Never create or switch branches, commit or push unless this is build-unit's pr fix loop. Done when the RLS purge case exercises representative dependent rows and prompt 01's model matches workflow §6.
~~~
