-- VolleyScope initial schema.
-- Source-of-truth tables: organizations..match_ops, videos, video_sync_points, clips.
-- Projection tables (match_sets, rallies, actions) are rebuilt from match_ops.
-- Cache tables (stat_snapshots) are disposable.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TYPE user_role AS ENUM ('admin', 'analyst', 'coach', 'viewer');
CREATE TYPE player_position AS ENUM ('setter', 'outside_hitter', 'opposite', 'middle_blocker', 'libero');
CREATE TYPE match_status AS ENUM ('scheduled', 'live', 'finished', 'abandoned');

-- ───────────── Identity ─────────────
CREATE TABLE organizations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email          citext NOT NULL UNIQUE,
  password_hash  text NOT NULL,
  display_name   text NOT NULL,
  role           user_role NOT NULL DEFAULT 'viewer',
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_login_at  timestamptz
);
CREATE INDEX users_org_idx ON users(org_id);

-- ───────────── Team management ─────────────
CREATE TABLE seasons (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name       text NOT NULL,
  starts_on  date NOT NULL,
  ends_on    date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on >= starts_on),
  UNIQUE (org_id, name)
);

CREATE TABLE teams (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(trim(name)) > 0),
  short_name   varchar(4) NOT NULL CHECK (length(trim(short_name)) > 0),
  club         text,
  category     text,
  is_own_team  boolean NOT NULL DEFAULT false,
  color        varchar(7) NOT NULL DEFAULT '#3b82f6' CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  archived_at  timestamptz
);
CREATE INDEX teams_org_idx ON teams(org_id) WHERE archived_at IS NULL;

CREATE TABLE players (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  first_name        text NOT NULL,
  last_name         text NOT NULL,
  birth_date        date,
  height_cm         smallint CHECK (height_cm BETWEEN 120 AND 250),
  dominant_hand     char(1) CHECK (dominant_hand IN ('R', 'L')),
  primary_position  player_position NOT NULL,
  notes             text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  archived_at       timestamptz
);
CREATE INDEX players_org_idx ON players(org_id) WHERE archived_at IS NULL;
CREATE INDEX players_name_idx ON players(org_id, lower(last_name), lower(first_name));

CREATE TABLE team_roster (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id        uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  season_id      uuid NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  player_id      uuid NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
  jersey_number  smallint NOT NULL CHECK (jersey_number BETWEEN 0 AND 99),
  position       player_position NOT NULL,
  is_captain     boolean NOT NULL DEFAULT false,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (team_id, season_id, player_id)
);
-- A jersey number is unique among the active players of a team in a season.
CREATE UNIQUE INDEX team_roster_jersey_uq ON team_roster(team_id, season_id, jersey_number) WHERE is_active;
-- At most one captain per team-season.
CREATE UNIQUE INDEX team_roster_captain_uq ON team_roster(team_id, season_id) WHERE is_captain AND is_active;
CREATE INDEX team_roster_player_idx ON team_roster(player_id);

CREATE TABLE team_default_lineups (
  team_id    uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  season_id  uuid NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  slot       smallint NOT NULL CHECK (slot BETWEEN 1 AND 6),
  player_id  uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, season_id, slot),
  UNIQUE (team_id, season_id, player_id)
);

CREATE TABLE team_default_liberos (
  team_id    uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  season_id  uuid NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  player_id  uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, season_id, player_id)
);

-- ───────────── Scouting configuration ─────────────
CREATE TABLE coding_dictionaries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name        text NOT NULL,
  version     integer NOT NULL CHECK (version > 0),
  definition  jsonb NOT NULL,
  is_default  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, name, version)
);
CREATE UNIQUE INDEX coding_dictionaries_default_uq ON coding_dictionaries(org_id) WHERE is_default;

-- ───────────── Matches & event log ─────────────
CREATE TABLE matches (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  season_id        uuid REFERENCES seasons(id) ON DELETE SET NULL,
  home_team_id     uuid NOT NULL REFERENCES teams(id) ON DELETE RESTRICT,
  away_team_id     uuid NOT NULL REFERENCES teams(id) ON DELETE RESTRICT,
  scheduled_at     timestamptz NOT NULL,
  venue            text,
  competition      text,
  best_of          smallint NOT NULL DEFAULT 5 CHECK (best_of IN (1, 3, 5)),
  set_points       smallint NOT NULL DEFAULT 25 CHECK (set_points BETWEEN 5 AND 50),
  tiebreak_points  smallint NOT NULL DEFAULT 15 CHECK (tiebreak_points BETWEEN 5 AND 50),
  status           match_status NOT NULL DEFAULT 'scheduled',
  dictionary_id    uuid REFERENCES coding_dictionaries(id) ON DELETE RESTRICT,
  created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (home_team_id <> away_team_id)
);
CREATE INDEX matches_org_date_idx ON matches(org_id, scheduled_at DESC);
CREATE INDEX matches_home_idx ON matches(home_team_id);
CREATE INDEX matches_away_idx ON matches(away_team_id);

-- Per-side scouting lock: one device writes each side, removing merge conflicts.
CREATE TABLE match_scout_locks (
  match_id   uuid NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  side       char(1) NOT NULL CHECK (side IN ('H', 'A', '*')),
  device_id  uuid NOT NULL,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  locked_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, side)
);

-- Append-only, idempotent event log: THE source of truth for everything scouted.
CREATE TABLE match_ops (
  id                 uuid PRIMARY KEY,                -- generated on the client
  match_id           uuid NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  device_id          uuid NOT NULL,
  device_seq         integer NOT NULL CHECK (device_seq >= 0),
  op_type            text NOT NULL,
  payload            jsonb NOT NULL,
  author_id          uuid REFERENCES users(id) ON DELETE SET NULL,
  client_created_at  timestamptz NOT NULL,
  received_at        timestamptz NOT NULL DEFAULT now(),
  server_seq         bigserial NOT NULL UNIQUE,
  UNIQUE (match_id, device_id, device_seq)
);
CREATE INDEX match_ops_match_seq_idx ON match_ops(match_id, server_seq);

-- ───────────── Projections (rebuilt from match_ops) ─────────────
CREATE TABLE match_sets (
  id              uuid PRIMARY KEY,
  match_id        uuid NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  number          smallint NOT NULL CHECK (number BETWEEN 1 AND 5),
  home_points     smallint NOT NULL DEFAULT 0,
  away_points     smallint NOT NULL DEFAULT 0,
  winner_team_id  uuid REFERENCES teams(id),
  home_lineup     jsonb NOT NULL,
  away_lineup     jsonb NOT NULL,
  first_serve_team_id uuid NOT NULL REFERENCES teams(id),
  UNIQUE (match_id, number)
);

CREATE TABLE rallies (
  id                  uuid PRIMARY KEY,
  match_id            uuid NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  set_id              uuid NOT NULL REFERENCES match_sets(id) ON DELETE CASCADE,
  number              integer NOT NULL,
  serving_team_id     uuid NOT NULL REFERENCES teams(id),
  home_rotation       smallint NOT NULL CHECK (home_rotation BETWEEN 1 AND 6),
  away_rotation       smallint NOT NULL CHECK (away_rotation BETWEEN 1 AND 6),
  home_score_before   smallint NOT NULL,
  away_score_before   smallint NOT NULL,
  point_team_id       uuid REFERENCES teams(id),
  is_sideout          boolean,
  UNIQUE (set_id, number)
);
CREATE INDEX rallies_match_idx ON rallies(match_id);

CREATE TABLE actions (
  id             uuid PRIMARY KEY,
  match_id       uuid NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  set_id         uuid NOT NULL REFERENCES match_sets(id) ON DELETE CASCADE,
  rally_id       uuid NOT NULL REFERENCES rallies(id) ON DELETE CASCADE,
  team_id        uuid NOT NULL REFERENCES teams(id),
  player_id      uuid REFERENCES players(id),
  seq            smallint NOT NULL,
  skill          text NOT NULL,
  skill_type     text,
  evaluation     text NOT NULL,
  start_zone     smallint CHECK (start_zone BETWEEN 1 AND 9),
  end_zone       smallint CHECK (end_zone BETWEEN 1 AND 9),
  end_subzone    char(1) CHECK (end_subzone IN ('A', 'B', 'C', 'D')),
  start_x        real, start_y real,
  end_x          real, end_y   real,
  combination    text,
  set_call       text,
  blockers       smallint CHECK (blockers BETWEEN 0 AND 3),
  team_rotation  smallint NOT NULL CHECK (team_rotation BETWEEN 1 AND 6),
  extras         jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_op_id   uuid NOT NULL REFERENCES match_ops(id) ON DELETE CASCADE,
  revision       integer NOT NULL DEFAULT 1,
  UNIQUE (rally_id, seq)
);
CREATE INDEX actions_match_idx ON actions(match_id);
CREATE INDEX actions_player_skill_idx ON actions(player_id, skill, evaluation);
CREATE INDEX actions_team_skill_idx ON actions(team_id, skill, evaluation);
CREATE INDEX actions_rotation_idx ON actions(set_id, team_id, team_rotation);

-- ───────────── Statistics cache (disposable) ─────────────
CREATE TABLE stat_snapshots (
  scope                         text NOT NULL,       -- 'match' | 'player_season' | 'team_season' ...
  scope_id                      text NOT NULL,
  dictionary_version            integer NOT NULL,
  computed_through_server_seq   bigint NOT NULL,
  payload                       jsonb NOT NULL,
  computed_at                   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, scope_id, dictionary_version)
);

-- ───────────── Video subsystem (independent of scouting) ─────────────
CREATE TABLE videos (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  match_id     uuid REFERENCES matches(id) ON DELETE SET NULL,
  storage_key  text NOT NULL,
  file_name    text NOT NULL,
  duration_ms  integer CHECK (duration_ms >= 0),
  fps          real,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX videos_match_idx ON videos(match_id);

CREATE TABLE video_sync_points (
  video_id   uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  op_id      uuid NOT NULL REFERENCES match_ops(id) ON DELETE CASCADE,
  video_ms   integer NOT NULL CHECK (video_ms >= 0),
  PRIMARY KEY (video_id, op_id)
);

CREATE TABLE video_clips (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id    uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  action_ref  uuid,                       -- references actions.id; soft link because actions are rebuildable
  start_ms    integer NOT NULL CHECK (start_ms >= 0),
  end_ms      integer NOT NULL,
  title       text NOT NULL,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (end_ms > start_ms)
);

CREATE TABLE clip_annotations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clip_id     uuid NOT NULL REFERENCES video_clips(id) ON DELETE CASCADE,
  at_ms       integer NOT NULL CHECK (at_ms >= 0),
  kind        text NOT NULL CHECK (kind IN ('text', 'arrow', 'circle', 'freehand')),
  data        jsonb NOT NULL,
  author_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ───────────── Reports ─────────────
CREATE TABLE reports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind        text NOT NULL,
  title       text NOT NULL,
  params      jsonb NOT NULL,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reports_org_idx ON reports(org_id, created_at DESC);
