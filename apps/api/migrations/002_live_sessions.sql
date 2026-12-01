-- Multi-device live scouting: shared match sessions, connected devices, realtime notification.

-- One shareable session per match. The 6-digit code is typed by hand; the secret is
-- embedded in the QR code so a scan needs no rate-limited code guessing.
CREATE TABLE live_sessions (
  match_id     uuid PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
  join_code    char(6) NOT NULL CHECK (join_code ~ '^[0-9]{6}$'),
  join_secret  text NOT NULL,
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz
);
-- A code is unique among sessions that are still usable.
CREATE UNIQUE INDEX live_sessions_code_uq ON live_sessions(join_code) WHERE revoked_at IS NULL;

CREATE TABLE match_devices (
  match_id      uuid NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  device_id     uuid NOT NULL,
  label         text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('desktop', 'phone', 'tablet')),
  user_id       uuid REFERENCES users(id) ON DELETE SET NULL,
  joined_at     timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz,
  PRIMARY KEY (match_id, device_id)
);

-- Every committed op is announced with its exact server_seq, so listeners fetch precisely
-- the rows that were committed (no gaps from concurrent transactions).
CREATE FUNCTION notify_match_op() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('match_ops', json_build_object('m', NEW.match_id, 's', NEW.server_seq)::text);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER match_ops_notify AFTER INSERT ON match_ops
  FOR EACH ROW EXECUTE FUNCTION notify_match_op();
