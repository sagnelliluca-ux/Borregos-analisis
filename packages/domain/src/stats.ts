/**
 * Statistics engine: pure functions over the replayed match state.
 *
 * Every number is derived from recorded actions and rallies. Which results count as a
 * kill, an ace, a perfect reception… comes from the dictionary's evaluation tags, so the
 * rules are configurable. Counts, ratios (0..1) and efficiencies (-1..1) are kept as
 * distinct kinds and must not be mixed.
 */
import { findEvaluation, UNRATED, type CodingDictionary, type StatTag } from './dictionary.js';
import type { ActionRecord, MatchState, Side } from './match.js';

export interface PlayerLine {
  side: Side;
  playerId: string | null; // null = team action without a player
  // `unrated`: actions accepted «sin calificar» (from the video detection). They are not attempts: a quality nobody
  // judged would lower every percentage. They are counted apart so nothing disappears.
  serve: { att: number; ace: number; err: number; unrated: number };
  reception: { att: number; perfect: number; positive: number; err: number; unrated: number };
  attack: { att: number; kill: number; err: number; blocked: number; unrated: number };
  block: { point: number; touch: number; err: number; unrated: number };
  dig: { att: number; positive: number; err: number; unrated: number };
  set: { att: number; err: number; unrated: number };
  faults: number;
  /** Points won directly: kills + aces + block points. */
  points: number;
  /** Points given to the opponent by this player's errors. */
  errorsGiven: number;
}

export interface TeamLine extends Omit<PlayerLine, 'playerId'> {
  pointsWon: number;
  /** Points won thanks to opponent errors. */
  pointsFromOpponentErrors: number;
  /** Rallies awarded manually without a recorded action. */
  pointsUnattributed: number;
  sideOut: { opportunities: number; won: number };
  breakPoint: { opportunities: number; won: number };
}

export interface StatsFilter {
  setNumber?: number;
}

/** Transparent formulas. Ratios return null when the denominator is zero (never a fake 0%). */
export const formulas = {
  /** (Kills − Errors − Blocked) / Attempts, range −1..1. */
  attackEfficiency: (a: PlayerLine['attack']) => (a.att ? (a.kill - a.err - a.blocked) / a.att : null),
  /** Kills / Attempts, range 0..1. */
  killPct: (a: PlayerLine['attack']) => (a.att ? a.kill / a.att : null),
  /** Perfect / Attempts. */
  receptionPerfectPct: (r: PlayerLine['reception']) => (r.att ? r.perfect / r.att : null),
  /** (Perfect + Positive) / Attempts. Positive includes perfect via tags. */
  receptionPositivePct: (r: PlayerLine['reception']) => (r.att ? r.positive / r.att : null),
  /** (Positive − Errors) / Attempts, range −1..1. */
  receptionEfficiency: (r: PlayerLine['reception']) => (r.att ? (r.positive - r.err) / r.att : null),
  /** (Aces − Errors) / Attempts, range −1..1. */
  serveEfficiency: (s: PlayerLine['serve']) => (s.att ? (s.ace - s.err) / s.att : null),
  ratio: (x: { opportunities: number; won: number }) => (x.opportunities ? x.won / x.opportunities : null),
};

function emptyLine(side: Side, playerId: string | null): PlayerLine {
  return {
    side, playerId,
    serve: { att: 0, ace: 0, err: 0, unrated: 0 }, reception: { att: 0, perfect: 0, positive: 0, err: 0, unrated: 0 },
    attack: { att: 0, kill: 0, err: 0, blocked: 0, unrated: 0 }, block: { point: 0, touch: 0, err: 0, unrated: 0 },
    dig: { att: 0, positive: 0, err: 0, unrated: 0 }, set: { att: 0, err: 0, unrated: 0 }, faults: 0, points: 0, errorsGiven: 0,
  };
}

const RATED_SKILLS = ['serve', 'reception', 'attack', 'block', 'dig', 'set'] as const;

function addAction(line: PlayerLine, a: ActionRecord, tags: StatTag[]) {
  if (a.evaluation === UNRATED) {
    if ((RATED_SKILLS as readonly string[]).includes(a.skill)) line[a.skill as (typeof RATED_SKILLS)[number]].unrated++;
    return;
  }
  const has = (t: StatTag) => tags.includes(t);
  switch (a.skill) {
    case 'serve': line.serve.att++; if (has('ace')) line.serve.ace++; if (has('serve_error')) line.serve.err++; break;
    case 'reception':
      line.reception.att++;
      if (has('rec_perfect')) line.reception.perfect++;
      if (has('rec_positive')) line.reception.positive++;
      if (has('rec_error')) line.reception.err++;
      break;
    case 'attack':
      line.attack.att++;
      if (has('kill')) line.attack.kill++;
      if (has('attack_error')) line.attack.err++;
      if (has('blocked')) line.attack.blocked++;
      break;
    case 'block': if (has('block_point')) line.block.point++; if (has('block_touch')) line.block.touch++; if (has('block_error')) line.block.err++; break;
    case 'dig': line.dig.att++; if (has('dig_positive')) line.dig.positive++; if (has('dig_error')) line.dig.err++; break;
    case 'set': line.set.att++; if (has('set_error')) line.set.err++; break;
  }
  if (has('fault')) line.faults++;
  if (has('kill') || has('ace') || has('block_point')) line.points++;
  // A mirrored error (e.g. reception error after a recorded ace) did not create a separate point.
  if (a.outcome === 'error') line.errorsGiven++;
}

function sumInto(t: PlayerLine, l: PlayerLine) {
  for (const k of ['serve', 'reception', 'attack', 'block', 'dig', 'set'] as const) {
    const dst = t[k] as Record<string, number>;
    const src = l[k] as Record<string, number>;
    for (const f of Object.keys(src)) dst[f] = (dst[f] ?? 0) + src[f]!;
  }
  t.faults += l.faults;
  t.points += l.points;
  t.errorsGiven += l.errorsGiven;
}

export interface MatchStats {
  players: PlayerLine[];
  teams: Record<Side, TeamLine>;
}

/** Actions «sin calificar» of a line (all skills): shown next to the numbers, never inside them. */
export function unratedOf(l: Pick<PlayerLine, (typeof RATED_SKILLS)[number]>): number {
  return RATED_SKILLS.reduce((n, k) => n + l[k].unrated, 0);
}

export function computeStats(state: MatchState, dict: CodingDictionary, filter: StatsFilter = {}): MatchStats {
  const inScope = <T extends { setNumber: number }>(x: T) => filter.setNumber == null || x.setNumber === filter.setNumber;
  const lines = new Map<string, PlayerLine>();
  for (const a of state.actions.filter(inScope)) {
    const key = `${a.side}:${a.playerId ?? 'team'}`;
    let line = lines.get(key);
    if (!line) lines.set(key, (line = emptyLine(a.side, a.playerId)));
    addAction(line, a, findEvaluation(dict, a.skill, a.evaluation)?.tags ?? []);
  }

  const team = (side: Side): TeamLine => {
    const { playerId: _p, ...base } = emptyLine(side, null);
    return { ...base, pointsWon: 0, pointsFromOpponentErrors: 0, pointsUnattributed: 0, sideOut: { opportunities: 0, won: 0 }, breakPoint: { opportunities: 0, won: 0 } };
  };
  const teams: Record<Side, TeamLine> = { H: team('H'), A: team('A') };
  for (const l of lines.values()) sumInto(teams[l.side] as unknown as PlayerLine, l);

  const actionsById = new Map(state.actions.map((a) => [a.id, a]));
  for (const r of state.rallies.filter(inScope)) {
    if (!r.winner) continue;
    for (const side of ['H', 'A'] as const) {
      const bucket = r.servingSide === side ? teams[side].breakPoint : teams[side].sideOut;
      bucket.opportunities++;
      if (r.winner === side) bucket.won++;
    }
    const w = teams[r.winner];
    w.pointsWon++;
    const ending = r.endingActionId ? actionsById.get(r.endingActionId) : null;
    // If the winner also recorded its own half of the rally (e.g. block point after "attack blocked"),
    // the point is earned, not a gift from an opponent error.
    const ownWinningAction = r.actionIds.some((id) => {
      const a = actionsById.get(id);
      return a && a.side === r.winner && a.outcome === 'point';
    });
    if (!ending) w.pointsUnattributed++;
    else if (ending.side !== r.winner && !ownWinningAction) w.pointsFromOpponentErrors++;
  }

  const order = (l: PlayerLine) => (l.playerId ? 0 : 1);
  return { players: [...lines.values()].sort((a, b) => order(a) - order(b) || b.points - a.points), teams };
}
