-- Borregos Performance desktop schema (SQLite). Mirrors apps/api/migrations for every table the app uses.
-- Timestamps are ISO-8601 UTC strings ('YYYY-MM-DDTHH:MM:SS.sssZ'); ids are UUID strings; JSON is TEXT.

CREATE TABLE IF NOT EXISTS organizations (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL CHECK (length(trim(name)) > 0),
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email          TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash  TEXT NOT NULL,
  display_name   TEXT NOT NULL,
  role           TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('admin','analyst','coach','viewer')),
  created_at     TEXT NOT NULL,
  last_login_at  TEXT
);
CREATE INDEX IF NOT EXISTS users_org_idx ON users(org_id);

CREATE TABLE IF NOT EXISTS seasons (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  starts_on  TEXT NOT NULL,
  ends_on    TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (ends_on >= starts_on),
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS teams (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name         TEXT NOT NULL CHECK (length(trim(name)) > 0),
  short_name   TEXT NOT NULL CHECK (length(trim(short_name)) BETWEEN 1 AND 4),
  club         TEXT,
  category     TEXT,
  is_own_team  INTEGER NOT NULL DEFAULT 0,
  color        TEXT NOT NULL DEFAULT '#3b82f6',
  created_at   TEXT NOT NULL,
  archived_at  TEXT
);
CREATE INDEX IF NOT EXISTS teams_org_idx ON teams(org_id);

CREATE TABLE IF NOT EXISTS players (
  id                TEXT PRIMARY KEY,
  org_id            TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  first_name        TEXT NOT NULL,
  last_name         TEXT NOT NULL,
  birth_date        TEXT,
  height_cm         INTEGER CHECK (height_cm BETWEEN 120 AND 250),
  dominant_hand     TEXT CHECK (dominant_hand IN ('R','L')),
  primary_position  TEXT NOT NULL CHECK (primary_position IN ('setter','outside_hitter','opposite','middle_blocker','libero')),
  notes             TEXT,
  created_at        TEXT NOT NULL,
  archived_at       TEXT
);
CREATE INDEX IF NOT EXISTS players_org_idx ON players(org_id);

CREATE TABLE IF NOT EXISTS team_roster (
  id             TEXT PRIMARY KEY,
  team_id        TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  season_id      TEXT NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  player_id      TEXT NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
  jersey_number  INTEGER NOT NULL CHECK (jersey_number BETWEEN 0 AND 99),
  position       TEXT NOT NULL CHECK (position IN ('setter','outside_hitter','opposite','middle_blocker','libero')),
  is_captain     INTEGER NOT NULL DEFAULT 0,
  is_active      INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL,
  UNIQUE (team_id, season_id, player_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS team_roster_jersey_uq ON team_roster(team_id, season_id, jersey_number) WHERE is_active = 1;
CREATE UNIQUE INDEX IF NOT EXISTS team_roster_captain_uq ON team_roster(team_id, season_id) WHERE is_captain = 1 AND is_active = 1;
CREATE INDEX IF NOT EXISTS team_roster_player_idx ON team_roster(player_id);

CREATE TABLE IF NOT EXISTS team_default_lineups (
  team_id    TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  season_id  TEXT NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  slot       INTEGER NOT NULL CHECK (slot BETWEEN 1 AND 6),
  player_id  TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, season_id, slot),
  UNIQUE (team_id, season_id, player_id)
);

CREATE TABLE IF NOT EXISTS team_default_liberos (
  team_id    TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  season_id  TEXT NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  player_id  TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, season_id, player_id)
);

CREATE TABLE IF NOT EXISTS coding_dictionaries (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  version     INTEGER NOT NULL CHECK (version > 0),
  definition  TEXT NOT NULL,
  is_default  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  UNIQUE (org_id, name, version)
);

CREATE TABLE IF NOT EXISTS matches (
  id               TEXT PRIMARY KEY,
  org_id           TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  season_id        TEXT REFERENCES seasons(id) ON DELETE SET NULL,
  home_team_id     TEXT NOT NULL REFERENCES teams(id) ON DELETE RESTRICT,
  away_team_id     TEXT NOT NULL REFERENCES teams(id) ON DELETE RESTRICT,
  scheduled_at     TEXT NOT NULL,
  venue            TEXT,
  competition      TEXT,
  best_of          INTEGER NOT NULL DEFAULT 5 CHECK (best_of IN (1,3,5)),
  set_points       INTEGER NOT NULL DEFAULT 25 CHECK (set_points BETWEEN 5 AND 50),
  tiebreak_points  INTEGER NOT NULL DEFAULT 15 CHECK (tiebreak_points BETWEEN 5 AND 50),
  status           TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','live','finished','abandoned')),
  dictionary_id    TEXT REFERENCES coding_dictionaries(id) ON DELETE RESTRICT,
  created_by       TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at       TEXT NOT NULL,
  CHECK (home_team_id <> away_team_id)
);
CREATE INDEX IF NOT EXISTS matches_org_date_idx ON matches(org_id, scheduled_at DESC);

-- Append-only, idempotent event log: the source of truth for everything scouted.
CREATE TABLE IF NOT EXISTS match_ops (
  server_seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  id                 TEXT NOT NULL UNIQUE,
  match_id           TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  device_id          TEXT NOT NULL,
  device_seq         INTEGER NOT NULL CHECK (device_seq >= 0),
  op_type            TEXT NOT NULL,
  payload            TEXT NOT NULL,
  author_id          TEXT REFERENCES users(id) ON DELETE SET NULL,
  client_created_at  TEXT NOT NULL,
  received_at        TEXT NOT NULL,
  UNIQUE (match_id, device_id, device_seq)
);
CREATE INDEX IF NOT EXISTS match_ops_match_seq_idx ON match_ops(match_id, server_seq);

CREATE TABLE IF NOT EXISTS live_sessions (
  match_id     TEXT PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
  join_code    TEXT NOT NULL CHECK (length(join_code) = 6),
  join_secret  TEXT NOT NULL,
  created_by   TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  revoked_at   TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS live_sessions_code_uq ON live_sessions(join_code) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS match_devices (
  match_id      TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  device_id     TEXT NOT NULL,
  label         TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('desktop','phone','tablet')),
  user_id       TEXT REFERENCES users(id) ON DELETE SET NULL,
  joined_at     TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  revoked_at    TEXT,
  PRIMARY KEY (match_id, device_id)
);
