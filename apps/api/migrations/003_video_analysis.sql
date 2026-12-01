-- Video analysis: sources, synchronization, clips, playlists, export jobs.
-- Events (match_ops) are never modified: video is a separate subsystem that only references them.

ALTER TABLE videos
  ADD COLUMN label       text   NOT NULL DEFAULT 'Video principal',
  ADD COLUMN source      text   NOT NULL DEFAULT 'upload' CHECK (source IN ('upload', 'recording', 'url')),
  ADD COLUMN url         text,
  ADD COLUMN mime        text,
  ADD COLUMN size_bytes  bigint NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  ADD COLUMN status      text   NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'processing', 'ready', 'error')),
  -- Server-clock epoch ms that corresponds to second 0 of the video (in-app recordings know it).
  ADD COLUMN origin_ms   bigint,
  -- Manual calibration added to every computed position.
  ADD COLUMN offset_ms   integer NOT NULL DEFAULT 0,
  ADD COLUMN created_by  uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE videos ALTER COLUMN storage_key DROP NOT NULL;
CREATE INDEX videos_org_idx ON videos(org_id, created_at DESC);

ALTER TABLE video_sync_points ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE video_clips
  ADD COLUMN org_id    uuid REFERENCES organizations(id) ON DELETE CASCADE,
  ADD COLUMN match_id  uuid REFERENCES matches(id) ON DELETE CASCADE,
  ADD COLUMN player_id uuid REFERENCES players(id) ON DELETE SET NULL,
  ADD COLUMN skill     text,
  ADD COLUMN tags      jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN notes     text;
CREATE INDEX video_clips_match_idx ON video_clips(match_id);
CREATE INDEX video_clips_org_idx ON video_clips(org_id, created_at DESC);

CREATE TABLE playlists (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  description text,
  -- [{kind:'action', matchId, opId} | {kind:'clip', clipId}]
  items       jsonb NOT NULL DEFAULT '[]'::jsonb,
  settings    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX playlists_org_idx ON playlists(org_id, updated_at DESC);

-- Scout input delays and clip pre/post roll per skill (see packages/domain/src/video.ts).
CREATE TABLE analysis_settings (
  org_id     uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  timing     jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE video_exports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  title       text NOT NULL,
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'error')),
  progress    real NOT NULL DEFAULT 0,
  items       jsonb NOT NULL,
  size_bytes  bigint,
  error       text,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX video_exports_org_idx ON video_exports(org_id, created_at DESC);
