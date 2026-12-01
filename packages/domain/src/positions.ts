export const POSITIONS = ['setter', 'outside_hitter', 'opposite', 'middle_blocker', 'libero'] as const;
export type Position = (typeof POSITIONS)[number];

export const POSITION_LABEL: Record<Position, string> = {
  setter: 'Setter',
  outside_hitter: 'Outside hitter',
  opposite: 'Opposite',
  middle_blocker: 'Middle blocker',
  libero: 'Libero',
};

export const POSITION_ABBR: Record<Position, string> = {
  setter: 'S',
  outside_hitter: 'OH',
  opposite: 'OP',
  middle_blocker: 'MB',
  libero: 'L',
};

export function isPosition(v: unknown): v is Position {
  return typeof v === 'string' && (POSITIONS as readonly string[]).includes(v);
}

export const JERSEY_MIN = 0;
export const JERSEY_MAX = 99;

export function isValidJersey(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= JERSEY_MIN && n <= JERSEY_MAX;
}

export const USER_ROLES = ['admin', 'analyst', 'coach', 'viewer'] as const;
export type UserRole = (typeof USER_ROLES)[number];

/** Roles allowed to create/modify teams, players, matches and scouting data. */
export function canEdit(role: UserRole): boolean {
  return role === 'admin' || role === 'analyst';
}
