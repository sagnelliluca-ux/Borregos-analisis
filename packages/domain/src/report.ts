/**
 * Match report (structure of the FIVB "P-2 Match result" sheet), computed from the replayed match.
 * Pure function: the same event log always gives the same report.
 */
import type { MatchState, Side } from './match.js';
import { SLOTS, type Slot } from './rotation.js';

export interface ReportPlayer { playerId: string; jerseyNumber: number; firstName: string; lastName: string; position: string; isCaptain?: boolean }

/** One cell of the line-up grid for a player and a set. */
export type LineupCell =
  | { kind: 'start'; slot: Slot }               // starter, with the starting rotational position
  | { kind: 'sub'; replacedJersey: number | null } // entered as substitute, number of the player replaced
  | { kind: 'libero' }                           // libero designated for the set
  | null;

export type ScoringSkill = 'attack' | 'block' | 'serve';
export const SCORING_SKILLS: readonly ScoringSkill[] = ['attack', 'block', 'serve'];

export interface ReportRow {
  playerId: string;
  jerseyNumber: number;
  name: string;
  position: string;
  role: string | null;
  isCaptain: boolean;
  isLibero: boolean;
  lineup: LineupCell[];
  pointsBySet: (number | null)[];
  total: number;
  won: Record<ScoringSkill, number>;
  atts: Record<ScoringSkill, number>;
}

export interface SkillTable { won: number; atts: number; top: { jerseyNumber: number; name: string; won: number; atts: number }[] }

export interface TeamReport {
  side: Side;
  setsWon: number;
  pointsBySet: number[];
  totalPoints: number;
  rows: ReportRow[];
  skills: Record<ScoringSkill, SkillTable>;
  /** Points won by opponent errors. */
  oppErrors: number;
  /** Points entered by hand without an action (no cause recorded). */
  otherPoints: number;
  totalAtts: number;
  bestScorers: { jerseyNumber: number; name: string; won: number; atts: number }[];
}

export interface MatchReport {
  sets: { number: number; score: { H: number; A: number }; winner: Side | null; durationMs: number | null }[];
  startedAt: string | null;
  endedAt: string | null;
  /** Sum of the set durations (playing time). */
  playingMs: number | null;
  /** From the first serve of set 1 to the end of the last set (breaks included). */
  totalMs: number | null;
  finished: boolean;
  teams: Record<Side, TeamReport>;
}

const ms = (a: string | null, b: string | null) => (a && b ? Math.max(0, Date.parse(b) - Date.parse(a)) : null);
const zero = (): Record<ScoringSkill, number> => ({ attack: 0, block: 0, serve: 0 });

export function buildMatchReport(state: MatchState, roster: Record<Side, ReportPlayer[]>): MatchReport {
  const nSets = state.sets.length;
  const actions = new Map(state.actions.map((a) => [a.id, a]));
  const teams = {} as Record<Side, TeamReport>;

  for (const side of ['H', 'A'] as const) {
    const players = roster[side];
    const byId = new Map(players.map((p) => [p.playerId, p]));
    const rows = new Map<string, ReportRow>();
    const row = (id: string): ReportRow | null => {
      const p = byId.get(id);
      if (!p) return null;
      let r = rows.get(id);
      if (!r) {
        r = {
          playerId: id, jerseyNumber: p.jerseyNumber, name: `${p.lastName}`, position: p.position, role: null, isCaptain: !!p.isCaptain,
          isLibero: p.position === 'libero', lineup: Array(nSets).fill(null), pointsBySet: Array(nSets).fill(null), total: 0,
          won: zero(), atts: zero(),
        };
        rows.set(id, r);
      }
      return r;
    };
    // Every rostered player appears, even without playing (as in the official sheet).
    for (const p of players) row(p.playerId);

    // Line-up grid per set.
    state.sets.forEach((set, i) => {
      const start = set.startLineups?.[side];
      if (start) {
        for (const s of SLOTS) {
          const id = start.slots[s];
          const r = id ? row(id) : null;
          if (r) { r.lineup[i] = { kind: 'start', slot: s }; if (!r.role && start.roles?.[id!]) r.role = start.roles[id!]!; }
        }
        for (const id of start.liberos ?? []) { const r = row(id); if (r) { r.lineup[i] = { kind: 'libero' }; r.isLibero = true; } }
      }
      for (const sub of set.substitutions ?? []) {
        if (sub.side !== side) continue;
        const r = row(sub.inId);
        if (r && !r.lineup[i]) r.lineup[i] = { kind: 'sub', replacedJersey: byId.get(sub.outId)?.jerseyNumber ?? null };
      }
    });

    // Attempts: every attack, block and serve action of the team.
    const skills: Record<ScoringSkill, SkillTable> = { attack: { won: 0, atts: 0, top: [] }, block: { won: 0, atts: 0, top: [] }, serve: { won: 0, atts: 0, top: [] } };
    for (const a of state.actions) {
      if (a.side !== side || !(SCORING_SKILLS as readonly string[]).includes(a.skill)) continue;
      const k = a.skill as ScoringSkill;
      skills[k].atts++;
      const r = a.playerId ? row(a.playerId) : null;
      if (r) r.atts[k]++;
    }

    // Points: for each rally the team won, credit the winning action of the team (also when it was
    // recorded as the mirror half), else an opponent error, else a manual point.
    let oppErrors = 0, otherPoints = 0;
    for (const rally of state.rallies) {
      if (rally.winner !== side) continue;
      const acts = rally.actionIds.map((id) => actions.get(id)).filter((a): a is NonNullable<typeof a> => !!a);
      const own = acts.find((a) => a.side === side && a.outcome === 'point');
      if (own && (SCORING_SKILLS as readonly string[]).includes(own.skill)) {
        const k = own.skill as ScoringSkill;
        skills[k].won++;
        const r = own.playerId ? row(own.playerId) : null;
        if (r) {
          r.won[k]++;
          r.total++;
          const i = rally.setNumber - 1;
          r.pointsBySet[i] = (r.pointsBySet[i] ?? 0) + 1;
        }
      } else {
        // Only the opponent's half was recorded: a reception error is the server's ace, a blocked attack is a
        // block point (FIVB scoring), credited to the team; any other opponent error is an "opp. error".
        const err = acts.find((a) => a.side !== side && a.outcome === 'error');
        if (err?.skill === 'reception') skills.serve.won++;
        else if (err?.skill === 'attack' && err.evaluation === 'blocked') skills.block.won++;
        else if (err) oppErrors++;
        else otherPoints++;
      }
    }

    const list = [...rows.values()].sort((a, b) => a.jerseyNumber - b.jerseyNumber);
    const scorers = (k: ScoringSkill) => list.filter((r) => r.won[k] > 0 || r.atts[k] > 0)
      .sort((a, b) => b.won[k] - a.won[k] || a.atts[k] - b.atts[k] || a.jerseyNumber - b.jerseyNumber)
      .slice(0, 3).map((r) => ({ jerseyNumber: r.jerseyNumber, name: r.name, won: r.won[k], atts: r.atts[k] }));
    for (const k of SCORING_SKILLS) skills[k].top = scorers(k);
    const attsOf = (r: ReportRow) => r.atts.attack + r.atts.block + r.atts.serve;

    teams[side] = {
      side, setsWon: state.setsWon[side],
      pointsBySet: state.sets.map((s) => s.score[side]),
      totalPoints: state.sets.reduce((n, s) => n + s.score[side], 0),
      rows: list, skills, oppErrors, otherPoints,
      totalAtts: skills.attack.atts + skills.block.atts + skills.serve.atts,
      bestScorers: list.filter((r) => r.total > 0).sort((a, b) => b.total - a.total || attsOf(a) - attsOf(b) || a.jerseyNumber - b.jerseyNumber)
        .slice(0, 3).map((r) => ({ jerseyNumber: r.jerseyNumber, name: r.name, won: r.total, atts: attsOf(r) })),
    };
  }

  const sets = state.sets.map((s) => ({ number: s.number, score: { ...s.score }, winner: s.winner, durationMs: ms(s.startedAt, s.endedAt) }));
  const startedAt = state.sets[0]?.startedAt ?? null;
  const endedAt = [...state.sets].reverse().find((s) => s.endedAt)?.endedAt ?? null;
  const durs = sets.map((s) => s.durationMs).filter((x): x is number => x != null);
  return {
    sets, startedAt, endedAt, playingMs: durs.length ? durs.reduce((a, b) => a + b, 0) : null,
    totalMs: ms(startedAt, endedAt), finished: state.phase === 'finished', teams,
  };
}

/** h:mm, as in the official sheet. */
export function fmtDuration(msv: number | null): string {
  if (msv == null) return '—';
  const m = Math.round(msv / 60000);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}
