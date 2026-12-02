-- Rotation engine: role of each starter in the saved team lineup (5-1: S, OPP, OH1, OH2, MB1, MB2)
-- and the system. NULL role = lineup saved before roles existed (validated from roster positions).
ALTER TABLE team_default_lineups
  ADD COLUMN role text CHECK (role IN ('S', 'OPP', 'OH1', 'OH2', 'MB1', 'MB2')),
  ADD COLUMN system text CHECK (system IN ('5-1', 'custom'));
