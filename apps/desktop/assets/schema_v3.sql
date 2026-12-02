-- Rotation engine: role of each starter in the saved team lineup and the system (see Postgres 004).
ALTER TABLE team_default_lineups ADD COLUMN role TEXT CHECK (role IN ('S', 'OPP', 'OH1', 'OH2', 'MB1', 'MB2'));
ALTER TABLE team_default_lineups ADD COLUMN system TEXT CHECK (system IN ('5-1', 'custom'));
