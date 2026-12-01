# VolleyScope — Architecture & Implementation Plan

VolleyScope is an original volleyball scouting and performance-analysis platform.
It provides functionality comparable in scope to professional scouting suites
(live coding, rotation analysis, video sync, reports) with its own design,
its own configurable coding system and its own implementation.

---

## 1. Requirements analysis

The brief describes ten modules (A–J). They are not equal: everything in
E, F, G, I and J is a *derived view* over one thing — the structured event
stream produced by C (live scouting). H (video) attaches timestamps to the
same events. So the system is built around one core idea:

> **The match event log is the single source of truth.** Scores, rallies,
> rotations, statistics, heatmaps, clip lists and reports are all pure,
> reproducible functions of that log.

Consequences that shape every decision below:

| Requirement | Design consequence |
|---|---|
| Live scouting must be instant and work offline | Scouting runs entirely in the browser against a local store (IndexedDB). The server is a sync target, never in the input loop. |
| Scoreboard must always agree with rally results | The score is never stored as an input. It is *computed* by replaying rally outcomes. There is no way to type a score that disagrees. |
| Corrections must update dependent statistics | Corrections are new events (`amend`, `void`) appended to the log. Projections and stats are recomputed, so nothing goes stale. |
| History of corrections | The log is append-only; the full edit history is the log itself. |
| No duplicate events on sync | Every operation carries a client-generated UUID and a per-device sequence number; the server insert is idempotent. |
| Statistics reproducible from events | Stats are computed by a pure engine in a shared package; cached snapshots record the log position they were computed from. |
| Configurable coding, not a proprietary notation | Skills, evaluations, types and combination codes live in a versioned *coding dictionary* (JSON) stored in the DB; the parser and keyboard map are driven by it. |
| Transparent formulas, configurable evaluation rules | Each metric is declared with a formula and the evaluation codes it counts are taken from the dictionary (e.g. "which reception grades count as *perfect*"). |
| Video independent of scouting | Video is a separate subsystem that only *references* action IDs and stores offsets. Deleting or never loading video never affects scouting. |

## 2. Architecture

```
volleyscope/
├─ packages/domain     Pure TypeScript, no I/O. Shared by API and web.
│                      Positions, roster/lineup rules, coding dictionary,
│                      match reducer (log → state), rotation logic,
│                      statistics engine. 100% unit-testable.
├─ apps/api            Fastify + PostgreSQL (node-postgres, raw SQL).
│                      Auth, CRUD, op-log ingestion, projections,
│                      stat snapshots, report/CSV export.
└─ apps/web            React + Vite SPA. TanStack Query for server state,
                       IndexedDB for offline scouting, SVG court.
```

**Why this stack**

- **TypeScript end-to-end** lets the exact same reducer and stats engine run
  in the browser (live scoreboard, offline stats) and on the server
  (authoritative projections, reports). One implementation of the rules —
  no drift between "what the scout saw" and "what the report says".
- **Raw SQL + hand-written migrations** keep the schema explicit, reviewable
  and index-tuned; no ORM magic between analysts' queries and the data.
- **Fastify** for low-overhead JSON APIs with schema-validated input (zod).
- **SVG** for the court: resolution-independent, exact proportions,
  hit-testing for free, trivially exported into PDF reports.

**Auth**: email + password (bcrypt), JWT in an `httpOnly`, `SameSite=Strict`
cookie. All data is scoped to an **organization** (club / federation), so the
platform can host many clubs safely. Roles: `admin`, `analyst` (can scout and
edit), `coach` (read + annotate), `viewer` (read-only).

**Scouting concurrency**: one device holds the *scouting lock* of a match
(per team side, so two scouts can split home/away). This removes multi-writer
merge conflicts by construction; other devices are read-only followers.

## 3. Database schema (PostgreSQL)

All primary keys are UUIDs. Every org-owned row carries `org_id` and every
query is filtered by it. Full DDL: `apps/api/migrations/`.

**Identity & organisation**
- `organizations(id, name)`
- `users(id, org_id, email UNIQUE, password_hash, display_name, role)`

**Team management**
- `seasons(id, org_id, name, starts_on, ends_on)`
- `teams(id, org_id, name, short_name, club, category, is_own_team, color)`
- `players(id, org_id, first_name, last_name, birth_date, height_cm,
  dominant_hand, primary_position, notes)` — a person, independent of team.
- `team_roster(id, team_id, season_id, player_id, jersey_number, position,
  is_captain, is_active)` — membership; jersey unique per team+season among
  active entries (partial unique index).
- `team_default_lineups(team_id, season_id, slot 1-6, player_id)` +
  `team_default_liberos` — the preferred starting six, used to prefill matches.

**Scouting configuration**
- `coding_dictionaries(id, org_id, name, version, definition JSONB,
  is_default)` — skills, evaluations, types, zones, combination codes,
  keyboard map, metric rules.

**Matches & event log (source of truth)**
- `matches(id, org_id, season_id, home_team_id, away_team_id, scheduled_at,
  venue, competition, best_of, set_points, tiebreak_points, status,
  dictionary_id)`
- `match_ops(id UUID, match_id, device_id, device_seq, op_type, payload JSONB,
  client_created_at, received_at, server_seq BIGSERIAL)`
  UNIQUE(match_id, device_id, device_seq) — idempotent ingestion.
  Op types: `match.start`, `set.start` (with lineups), `rally.action`,
  `rally.end`, `action.amend`, `action.void`, `rally.void`, `substitution`,
  `libero.swap`, `timeout`, `rotation.correct`, `set.end`, `match.end`.

**Projections (rebuildable from `match_ops`, never hand-edited)**
- `match_sets(id, match_id, number, home_points, away_points, winner_team_id,
  home_lineup JSONB, away_lineup JSONB)`
- `rallies(id, match_id, set_id, number, serving_team_id, home_rotation,
  away_rotation, home_score_before, away_score_before, point_team_id,
  is_sideout)`
- `actions(id, match_id, set_id, rally_id, team_id, player_id, seq, skill,
  skill_type, evaluation, start_zone, end_zone, end_subzone,
  start_x, start_y, end_x, end_y, combination, set_call, blockers,
  team_rotation, extras JSONB, source_op_id, revision)`
  Indexes on (match_id), (player_id, skill), (team_id, skill, evaluation),
  (set_id, team_rotation).

**Statistics cache** — `stat_snapshots(scope, scope_id, dictionary_version,
computed_through_server_seq, payload JSONB)`. A snapshot is valid only if its
`computed_through_server_seq` equals the match's latest op seq; otherwise it
is recomputed. Raw events are never overwritten by stats.

**Video subsystem (separate)**
- `videos(id, org_id, match_id, storage_key, duration_ms, fps)`
- `video_sync_points(video_id, action_id, video_ms)` — anchor points; offsets
  for other actions are interpolated from clock time between anchors.
- `video_clips(id, video_id, action_id NULL, start_ms, end_ms, title)`
- `clip_annotations(clip_id, at_ms, kind, data JSONB, author_id)`

**Reports** — `reports(id, org_id, kind, params JSONB, created_by)`; rendered
on demand from current data, so a report is always reproducible.

## 4. Main user workflows

1. **Setup (Phase 1)** — Admin registers the club → creates a season → creates
   own team and opponents → adds players with jersey numbers & positions →
   sets the default starting six and liberos on the court diagram.
2. **Pre-match** — Create match (teams, date, rules) → confirm starting
   lineups per set (prefilled from defaults) → choose serving team.
3. **Live scouting** — Scout types compact codes (dictionary-driven), e.g.
   `7SQ+` *(#7 serve, float, positive)* then clicks the court for start/end
   zone. Keys commit immediately; the scoreboard and rotation update from the
   reducer; `Ctrl+Z` voids the last op; any action can be amended from the
   rally list. Rally end is inferred from terminal evaluations (ace, kill,
   error, block point) and can be overridden.
4. **Post-match** — Stats/rotation/zone views computed instantly; link video
   with two sync anchors; build playlists by filter; export PDF/CSV.
5. **Opponent prep** — Select opponent + several matches → tendencies,
   setter distribution per rotation, serve targets, weakest receivers.

## 5. Technical risks & mitigations

| Risk | Mitigation |
|---|---|
| Scoreboard/event drift after corrections | Score is derived, never stored as input; property tests replay random logs. |
| Offline duplicates / lost events | Client UUIDs + device seq; idempotent upsert; local outbox persisted in IndexedDB before UI acknowledges. |
| Concurrent editing of one match | Per-side scouting lock; followers read-only. |
| Rotation errors (wrong server, missing substitution) | Reducer validates server vs. rotation; explicit `rotation.correct` op instead of silent fixes; warnings surfaced in UI. |
| Metric ambiguity (efficiency vs. % vs. points) | Metrics typed by *kind* (`ratio`, `efficiency`, `count`) and declared with their formula; UI formats each kind differently. |
| Scout speed under pressure | Keyboard-first parser, no modal dialogs in the input loop, < 16 ms render budget, everything local. |
| Large video files | Video never uploaded through the API process; stored by key, played via range requests; scouting has no video dependency. |
| Dictionary changes breaking old matches | Each match pins the dictionary *version* it was scouted with. |

## 6. Roadmap

| Phase | Scope | Exit criteria |
|---|---|---|
| **1** | Monorepo, full schema + migrations, auth & roles, seasons, teams, players, rosters, default lineups, dashboard shell | API integration tests on real Postgres, domain unit tests, web build, browser smoke test |
| **2** | Coding dictionary, match creation, reducer (score/rotation/serve), live scouting UI, court input, undo/amend, local event store | Replay tests: score always equals rally outcomes; scouting a full set by keyboard only |
| **3** | Stats engine (player/team/set), rotation analysis, zone/direction heatmaps with filters | Stats recomputed from log equal hand-computed fixtures |
| **4** | Video import, sync anchors, rally/player/skill search, clips, annotations | Scouting unaffected with video absent |
| **5** | Opponent analysis, season history, reports, PDF/CSV export | Report numbers equal stats-engine numbers |
| **6** | Offline sync hardening, performance, E2E suite, deployment | Airplane-mode scouting test; load test; production build |
