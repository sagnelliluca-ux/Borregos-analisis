/**
 * Match report (structure of the FIVB "P-2 Match result" sheet), computed from the replayed match.
 * Pure function: the same event log always gives the same report.
 */
import { findEvaluation, UNRATED, type CodingDictionary, type Tone } from './dictionary.js';
import type { MatchState, ServePath, Side } from './match.js';
import { SLOTS, type Slot } from './rotation.js';
import { serveLanding } from './serve.js';
import { computeStats, formulas, type PlayerLine } from './stats.js';

/** Per-player statistics line (columns of a box score: points, serve, reception, attack, block, other). */
export interface BoxLine {
  points: { sum: number; bp: number; ratio: number };
  serve: { sum: number; err: number; ace: number; eff: number | null };
  reception: { sum: number; err: number; pos: number | null; perf: number | null };
  attack: { sum: number; err: number; blk: number; kill: number; killPct: number | null; eff: number | null };
  block: { pts: number; touch: number };
  other: { dig: number; assist: number };
}

/** Where a team serves / attacks: every drawn arrow and the landing count per receiving zone. */
export interface Tendency {
  paths: { path: ServePath; tone: Tone; playerId: string | null; setNumber: number }[];
  zones: Record<string, number>; // '1'..'6', 'out', 'net'
  drawn: number;
  total: number;
}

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
  /** Points won while the own team was serving (break points). */
  bp: number;
  /** Box-score line (needs the dictionary). */
  box: BoxLine | null;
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
  /** Actions accepted «sin calificar» (from the video): not attempts, counted apart. */
  unrated: number;
  totalAtts: number;
  bestScorers: { jerseyNumber: number; name: string; won: number; atts: number }[];
  /** Team totals of the box score (team actions without a player included). */
  box: BoxLine | null;
  tendency: { serve: Tendency; attack: Tendency };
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
  /** null = whole match; otherwise the set this report covers. */
  setNumber: number | null;
  teams: Record<Side, TeamReport>;
}

/** The match restricted to one set (same shape, so every table works per set). */
export function scopeToSet(state: MatchState, n: number): MatchState {
  const set = state.sets[n - 1];
  if (!set) throw new Error(`El set ${n} no existe`);
  return {
    ...state,
    sets: [set],
    setsWon: { H: set.winner === 'H' ? 1 : 0, A: set.winner === 'A' ? 1 : 0 },
    rallies: state.rallies.filter((r) => r.setNumber === n),
    actions: state.actions.filter((a) => a.setNumber === n),
    phase: set.winner ? 'between_sets' : 'in_set',
  };
}

function boxFrom(l: PlayerLine | undefined, points: number, bp: number, assist: number): BoxLine {
  const z = { serve: { att: 0, ace: 0, err: 0 }, reception: { att: 0, perfect: 0, positive: 0, err: 0 }, attack: { att: 0, kill: 0, err: 0, blocked: 0 }, block: { point: 0, touch: 0, err: 0 }, dig: { att: 0, positive: 0, err: 0 }, errorsGiven: 0 };
  const x = l ?? (z as unknown as PlayerLine);
  return {
    // Ratio = points won − errors committed (blocked attacks are not counted as the attacker's error).
    points: { sum: points, bp, ratio: points - (x.errorsGiven - x.attack.blocked) },
    serve: { sum: x.serve.att, err: x.serve.err, ace: x.serve.ace, eff: formulas.serveEfficiency(x.serve) },
    reception: { sum: x.reception.att, err: x.reception.err, pos: formulas.receptionPositivePct(x.reception), perf: formulas.receptionPerfectPct(x.reception) },
    attack: { sum: x.attack.att, err: x.attack.err, blk: x.attack.blocked, kill: x.attack.kill, killPct: formulas.killPct(x.attack), eff: formulas.attackEfficiency(x.attack) },
    block: { pts: x.block.point, touch: x.block.touch },
    other: { dig: x.dig.att - x.dig.err, assist },
  };
}

const ms = (a: string | null, b: string | null) => (a && b ? Math.max(0, Date.parse(b) - Date.parse(a)) : null);
const zero = (): Record<ScoringSkill, number> => ({ attack: 0, block: 0, serve: 0 });

export function buildMatchReport(full: MatchState, roster: Record<Side, ReportPlayer[]>, opts: { dict?: CodingDictionary; setNumber?: number | null } = {}): MatchReport {
  const state = opts.setNumber ? scopeToSet(full, opts.setNumber) : full;
  const dict = opts.dict;
  const stats = dict ? computeStats(state, dict) : null;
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
          won: zero(), atts: zero(), bp: 0, box: null,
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
    const unrated = state.actions.filter((a) => a.side === side && a.evaluation === UNRATED).length;
    for (const a of state.actions) {
      if (a.side !== side || !(SCORING_SKILLS as readonly string[]).includes(a.skill)) continue;
      if (a.evaluation === UNRATED) continue;  // quality unknown: not an attempt (as in stats.ts)
      const k = a.skill as ScoringSkill;
      skills[k].atts++;
      const r = a.playerId ? row(a.playerId) : null;
      if (r) r.atts[k]++;
    }

    // Points: for each rally the team won, credit the winning action of the team (also when it was
    // recorded as the mirror half), else an opponent error, else a manual point.
    let oppErrors = 0, otherPoints = 0, teamBp = 0;
    for (const rally of state.rallies) {
      if (rally.winner !== side) continue;
      const acts = rally.actionIds.map((id) => actions.get(id)).filter((a): a is NonNullable<typeof a> => !!a);
      const own = acts.find((a) => a.side === side && a.outcome === 'point');
      if (own && (SCORING_SKILLS as readonly string[]).includes(own.skill)) {
        const k = own.skill as ScoringSkill;
        skills[k].won++;
        const r = own.playerId ? row(own.playerId) : null;
        if (rally.servingSide === side) teamBp++;
        if (r) {
          r.won[k]++;
          r.total++;
          if (rally.servingSide === side) r.bp++;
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

    // Assists: a set immediately followed, in the same rally, by a kill of the same team.
    const assists = new Map<string, number>();
    for (const rally of state.rallies) {
      const acts = rally.actionIds.map((id) => actions.get(id)).filter((a): a is NonNullable<typeof a> => !!a && a.side === side);
      acts.forEach((a, i) => {
        const next = acts[i + 1];
        if (a.skill === 'set' && a.playerId && next?.skill === 'attack' && next.outcome === 'point') assists.set(a.playerId, (assists.get(a.playerId) ?? 0) + 1);
      });
    }
    const list = [...rows.values()].sort((a, b) => a.jerseyNumber - b.jerseyNumber);
    if (stats) {
      for (const r of list) r.box = boxFrom(stats.players.find((l) => l.side === side && l.playerId === r.playerId), r.total, r.bp, assists.get(r.playerId) ?? 0);
    }

    // Serve and attack tendencies from the drawn arrows (landing zone seen from the receiving team).
    const tendency = (skill: 'serve' | 'attack'): Tendency => {
      const t: Tendency = { paths: [], zones: {}, drawn: 0, total: 0 };
      for (const a of state.actions) {
        if (a.side !== side || a.skill !== skill || a.mirror) continue;
        t.total++;
        const path = skill === 'serve' ? a.extras.serve : a.extras.attack;
        if (!path) continue;
        t.drawn++;
        const tone = (dict && findEvaluation(dict, a.skill, a.evaluation)?.tone) || 'neutral';
        t.paths.push({ path, tone, playerId: a.playerId, setNumber: a.setNumber });
        const l = serveLanding(path);
        const key = l.kind === 'in' ? String(l.zone) : l.kind;
        t.zones[key] = (t.zones[key] ?? 0) + 1;
      }
      return t;
    };
    const scorers = (k: ScoringSkill) => list.filter((r) => r.won[k] > 0 || r.atts[k] > 0)
      .sort((a, b) => b.won[k] - a.won[k] || a.atts[k] - b.atts[k] || a.jerseyNumber - b.jerseyNumber)
      .slice(0, 3).map((r) => ({ jerseyNumber: r.jerseyNumber, name: r.name, won: r.won[k], atts: r.atts[k] }));
    for (const k of SCORING_SKILLS) skills[k].top = scorers(k);
    const attsOf = (r: ReportRow) => r.atts.attack + r.atts.block + r.atts.serve;

    teams[side] = {
      side, setsWon: state.setsWon[side],
      pointsBySet: state.sets.map((s) => s.score[side]),
      totalPoints: state.sets.reduce((n, s) => n + s.score[side], 0),
      rows: list, skills, oppErrors, otherPoints, unrated,
      totalAtts: skills.attack.atts + skills.block.atts + skills.serve.atts,
      box: stats ? boxFrom(stats.teams[side] as unknown as PlayerLine, skills.attack.won + skills.block.won + skills.serve.won, teamBp, [...assists.values()].reduce((a, b) => a + b, 0)) : null,
      tendency: { serve: tendency('serve'), attack: tendency('attack') },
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
    totalMs: ms(startedAt, endedAt), finished: full.phase === 'finished', setNumber: opts.setNumber ?? null, teams,
  };
}

/** h:mm, as in the official sheet. */
export function fmtDuration(msv: number | null): string {
  if (msv == null) return '—';
  const m = Math.round(msv / 60000);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}
