# Phase 1 — Foundation: completed

## Delivered

**Architecture & schema**
- pnpm monorepo: `packages/domain` (shared rules), `apps/api`, `apps/web`.
- Complete PostgreSQL schema for the whole platform in `001_initial_schema.sql`
  (identity, teams, rosters, lineups, coding dictionaries, matches, the
  append-only `match_ops` event log, rebuildable projections `match_sets` /
  `rallies` / `actions`, stat snapshot cache, video subsystem, reports), with
  constraints and indexes. Transactional migration runner with history table.

**Authentication & access control**
- Organization (club) workspaces; every query scoped by `org_id`.
- bcrypt passwords (min 10 chars), JWT session in `httpOnly` + `SameSite=Strict`
  cookie, JSON-only mutations (CSRF defence in depth), constant-time-ish login
  for unknown emails.
- Roles `admin` / `analyst` / `coach` / `viewer`, re-read from the DB on every
  request so role changes take effect immediately. Admin member management.

**Team & player management**
- Seasons (create/edit; delete blocked once used).
- Teams: own vs. opponent, short code, colour, club, category, archive/restore.
- Players: personal data, primary position, height, hand, notes, archive;
  search and position filter; profile with full team/season history.
- Rosters per team & season: jersey numbers (0–99, unique among active
  players — enforced by a partial unique index), team-specific role,
  single captain, activate/deactivate, remove.
- Default starting lineup editor on an SVG court: slot assignment with swap,
  up to two liberos, rotate, instant validation with the same domain rules
  the server enforces (errors block save; tactical warnings such as
  "setter not opposite the opposite" are shown but allowed). Saved lineups
  are re-validated on read, and deactivated/removed players are dropped.

**Dashboard** — real counts, own/opponent teams with active roster sizes,
upcoming and recently analysed matches (queries are live; they fill once
Phase 2 creates matches), onboarding checklist.

## Verification

| Check | Result |
|---|---|
| Domain unit tests (`packages/domain`) | 8 passed |
| API integration tests on real PostgreSQL (`apps/api/test`) | 19 passed — auth, roles, CSRF guard, jersey/captain rules, lineup validation & re-validation, tenant isolation, dashboard |
| Type checks (all packages) | clean |
| Production web build | OK |
| Browser E2E (`e2e/phase1.mjs`) | passed: register → season → team → 8 players (duplicate jersey rejected) → lineup save/rotate/reload → player profile → dashboard → tablet width, no console errors |
| Migrations idempotent | re-run reports "up to date" |

## Known limitations (intentional, scheduled)
- No password reset / email invitations yet (admins set an initial password).
- Player statistics across matches appear once scouting (Phase 2) and the
  stats engine (Phase 3) exist; the profile already counts scouted matches
  from the `actions` table.
- Management screens are online-only; offline-first applies to live scouting (Phase 2/6).

## Next: Phase 2
1. Coding dictionary format + default dictionary (skills, evaluation scales,
   attack combinations, set calls, keyboard map) and its validator in `domain`.
2. Match reducer in `domain`: `match_ops` → sets, rallies, score, serving team,
   rotations, substitutions, libero swaps; property tests that the score
   always equals the sum of rally outcomes.
3. Match creation (teams, rules, lineups prefilled from defaults).
4. Live scouting screen: keyboard code parser, court click for start/end
   zones, scoreboard, rally list with amend/void, undo.
5. Local IndexedDB event store + outbox and idempotent `POST /matches/:id/ops`.
