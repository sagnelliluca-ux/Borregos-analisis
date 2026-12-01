-- v2: video analysis (mirrors apps/api/migrations/003_video_analysis.sql).
CREATE TABLE IF NOT EXISTS videos (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  match_id     TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  label        TEXT NOT NULL,
  source       TEXT NOT NULL CHECK (source IN ('upload','recording','url')),
  url          TEXT,
  file_name    TEXT NOT NULL,
  mime         TEXT,
  size_bytes   INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading','processing','ready','error')),
  duration_ms  INTEGER,
  origin_ms    INTEGER,
  offset_ms    INTEGER NOT NULL DEFAULT 0,
  created_by   TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS videos_match_idx ON videos(match_id);

CREATE TABLE IF NOT EXISTS video_sync_points (
  video_id   TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  op_id      TEXT NOT NULL REFERENCES match_ops(id) ON DELETE CASCADE,
  video_ms   INTEGER NOT NULL CHECK (video_ms >= 0),
  created_at TEXT NOT NULL,
  PRIMARY KEY (video_id, op_id)
);

CREATE TABLE IF NOT EXISTS video_clips (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  match_id    TEXT REFERENCES matches(id) ON DELETE CASCADE,
  video_id    TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  action_ref  TEXT,
  start_ms    INTEGER NOT NULL CHECK (start_ms >= 0),
  end_ms      INTEGER NOT NULL,
  title       TEXT NOT NULL,
  player_id   TEXT REFERENCES players(id) ON DELETE SET NULL,
  skill       TEXT,
  tags        TEXT NOT NULL DEFAULT '[]',
  notes       TEXT,
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL,
  CHECK (end_ms > start_ms)
);
CREATE INDEX IF NOT EXISTS video_clips_match_idx ON video_clips(match_id);

CREATE TABLE IF NOT EXISTS playlists (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT,
  items       TEXT NOT NULL DEFAULT '[]',
  settings    TEXT NOT NULL DEFAULT '{}',
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS analysis_settings (
  org_id     TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  timing     TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS video_exports (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','error')),
  progress    REAL NOT NULL DEFAULT 0,
  items       TEXT NOT NULL,
  size_bytes  INTEGER,
  error       TEXT,
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL,
  finished_at TEXT
);
