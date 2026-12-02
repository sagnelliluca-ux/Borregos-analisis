import type { LineupRole, LineupSystem, Position, UserRole } from '@volleyscope/domain';

export interface User { id: string; email: string; displayName: string; role: UserRole; organizationName?: string; orgId?: string; lastLoginAt?: string | null }
export interface Season { id: string; name: string; startsOn: string; endsOn: string }
export interface Team {
  id: string; name: string; shortName: string; club: string | null; category: string | null;
  isOwnTeam: boolean; color: string; archivedAt: string | null; rosterSize?: number;
}
export interface Player {
  id: string; firstName: string; lastName: string; birthDate: string | null; heightCm: number | null;
  dominantHand: 'R' | 'L' | null; primaryPosition: Position; notes: string | null; archivedAt: string | null;
  teams?: { teamId: string; teamShort: string; teamColor: string; jerseyNumber: number; seasonId: string }[];
}
export interface RosterEntry {
  id: string; seasonId: string; playerId: string; jerseyNumber: number; position: Position;
  isCaptain: boolean; isActive: boolean; firstName: string; lastName: string; heightCm: number | null; dominantHand: 'R' | 'L' | null;
}
export interface LineupIssue { level: 'error' | 'warning'; code: string; message: string }
export interface TeamLineup { slots: Record<string, string | null>; liberos: string[]; roles?: Record<string, LineupRole> | null; system?: LineupSystem | null; isSet: boolean; issues: LineupIssue[] }
export interface Membership {
  id: string; teamId: string; teamName: string; teamShort: string; teamColor: string; seasonId: string; seasonName: string;
  jerseyNumber: number; position: Position; isCaptain: boolean; isActive: boolean;
}
