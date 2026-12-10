/**
 * Phase C: accepting the actions found on a video into a match.
 *
 * The match is an append-only operation log replayed in order (match.ts), so accepted actions go in rally by rally,
 * in the order of the video. For each rally this module plans the operations:
 *   - one `action` per accepted action: the team from the court side (which team is on the camera's near side in
 *     this set is your choice), the player when its track is identified (else «sin identificar»), the skill from the detection, the evaluation you
 *     chose or «sin calificar», and `extras.auto` (engine, confidence, video, moment, review, batch);
 *   - the rally's `point`, for the team that won it — deduced from the rules (the team that wins a rally serves the
 *     next one) and confirmed by you — unless the last written action already ends the rally (an ace, a kill…).
 * Nothing is decided here that the video did not show or you did not confirm: pending actions are never written,
 * an action without a known side needs you to say it, and a rally whose winner cannot be deduced needs you to say it.
 *
 * Batches («lote») accept several consecutive rallies at once, only when every action in them counts (automatic or
 * reviewed), is at or above your confidence threshold, has a side, and the winner is deducible; they stop at the end
 * of a set. The whole batch can be undone (void operations).
 */
import { findEvaluation, UNRATED, type CodingDictionary } from './dictionary.js';
import { other, replay, type AutoSource, type MatchOp, type MatchRules, type MatchState, type OpPayload, type Side } from './match.js';
import type { CourtSide, DecodedAction, DecodedChain } from './vision.js';

export type AcceptRally = DecodedChain['rallies'][number];
/** Which team is on the camera's near side in the set being accepted. */
export interface AcceptSetup { nearTeam: Side }
export interface AcceptContext {
  videoId: string;
  engine: string;
  batchId: string;
  /** An operation's time = this + the moment in the video (ms since epoch): the video's origin when known. */
  baseMs: number;
}
export interface RallyChoice {
  /** Decoded action ids to write (pending ones are refused). */
  include: string[];
  /** Evaluation code per action id; default «sin calificar». */
  evaluations?: Record<string, string>;
  /** Court side of an action the detection could not place. */
  sides?: Record<string, CourtSide>;
  /** The player of an action, when its track is identified (you confirmed who it is); default «sin identificar». */
  players?: Record<string, string | null>;
  /** Who won the rally, unless the last written action already ends it. */
  winner: CourtSide | null;
}
export interface PlannedOp { payload: OpPayload; createdAt: string }
export interface PlannedAction { action: DecodedAction; writable: boolean; why: string | null }

export const teamOf = (court: CourtSide, setup: AcceptSetup): Side => (court === 'near' ? setup.nearTeam : other(setup.nearTeam));
export const courtOfTeam = (team: Side, setup: AcceptSetup): CourtSide => (team === setup.nearTeam ? 'near' : 'far');

/** A track you identified on the video: who it is (null: only the team is known) and their team. */
export interface TrackIdentity { playerId: string | null; team: Side }

/**
 * The player of each action whose track you identified — only when the identity's team is the team on the action's
 * side. When they disagree the action stays «sin identificar» (the screen shows the mismatch; nothing is guessed).
 */
export function playersFor(r: AcceptRally, sides: Record<string, CourtSide> | undefined, setup: AcceptSetup, ids: Record<number, TrackIdentity>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of r.actions) {
    const w = a.track != null ? ids[a.track] : undefined;
    const court = a.side ?? sides?.[a.id] ?? null;
    if (w?.playerId && court && teamOf(court, setup) === w.team) out[a.id] = w.playerId;
  }
  return out;
}
const at =(ctx: AcceptContext, ms: number) => new Date(ctx.baseMs + Math.max(0, ms)).toISOString();

/** Which actions of a rally can be written as they are, and why not. */
export function planRally(r: AcceptRally): PlannedAction[] {
  return r.actions.map((a) => ({
    action: a,
    writable: a.status !== 'pendiente' && a.side != null,
    why: a.status === 'pendiente' ? 'Pendiente: revísala antes de aceptarla' : a.side == null ? 'Sin lado: indica de qué lado es' : null,
  }));
}

/** The winner of rally k from the rules: whoever wins a rally serves the next one. */
export function deduceWinner(decoded: DecodedChain, k: number): { court: CourtSide | null; reason: string } {
  const next = decoded.rallies[k + 1];
  if (!next) return { court: null, reason: 'Es el último rally del video: elige quién ganó el punto.' };
  const serve = next.actions.find((a) => a.skill === 'serve');
  if (!serve || serve.status === 'pendiente' || !serve.side) {
    return { court: null, reason: 'No se sabe quién saca el rally siguiente: elige quién ganó el punto.' };
  }
  return { court: serve.side, reason: `El rally siguiente lo saca el lado ${serve.side === 'near' ? 'cercano' : 'lejano'}.` };
}

/** Who serves first in a set that starts with rally r (its serve's side), when known. */
export function firstServeOf(r: AcceptRally): CourtSide | null {
  const s = r.actions.find((a) => a.skill === 'serve' && a.status !== 'pendiente');
  return s?.side ?? null;
}

export function setStartOp(firstServe: Side, createdAt: string): PlannedOp {
  return { payload: { type: 'set.start', firstServe, lineups: { H: null, A: null } }, createdAt };
}

/** The operations of one rally, or the problems that stop it. */
export function rallyOps(r: AcceptRally, choice: RallyChoice, setup: AcceptSetup, dict: CodingDictionary, ctx: AcceptContext):
  { ops: PlannedOp[]; winner: Side | null; problems: string[] } {
  const problems: string[] = [];
  const chosen = r.actions.filter((a) => choice.include.includes(a.id)).sort((x, y) => x.ms - y.ms);
  for (const id of choice.include) if (!r.actions.some((a) => a.id === id)) problems.push('Una acción elegida no es de este rally');
  const ops: PlannedOp[] = [];
  let endsWith: { team: Side; outcome: 'point' | 'error' } | null = null;
  chosen.forEach((a, i) => {
    if (a.status === 'pendiente') { problems.push(`${a.skill} en ${(a.ms / 1000).toFixed(1)} s está pendiente: revísala antes`); return; }
    const court = a.side ?? choice.sides?.[a.id] ?? null;
    if (!court) { problems.push(`Falta el lado de la acción en ${(a.ms / 1000).toFixed(1)} s`); return; }
    const evaluation = choice.evaluations?.[a.id] ?? UNRATED;
    const ev = findEvaluation(dict, a.skill, evaluation);
    if (!ev) { problems.push(`El diccionario del partido no tiene «${a.skill}.${evaluation}»`); return; }
    if (ev.outcome !== 'continue' && i !== chosen.length - 1) { problems.push('Solo la última acción del rally puede terminarlo (punto o error)'); return; }
    const team = teamOf(court, setup);
    const auto: AutoSource = {
      source: 'vision', engine: ctx.engine, confidence: Math.round(Math.min(1, Math.max(0, a.conf)) * 1000) / 1000, videoId: ctx.videoId, ms: a.ms,
      review: a.status === 'auto' ? 'auto' : a.status, batchId: ctx.batchId,
    };
    ops.push({ payload: { type: 'action', side: team, playerId: choice.players?.[a.id] ?? null, skill: a.skill, evaluation, extras: { auto } }, createdAt: at(ctx, a.ms) });
    if (ev.outcome !== 'continue') endsWith = { team, outcome: ev.outcome };
  });
  let winner: Side | null = null;
  const ends = endsWith as { team: Side; outcome: 'point' | 'error' } | null;
  if (ends) {
    winner = ends.outcome === 'point' ? ends.team : other(ends.team);
    if (choice.winner && teamOf(choice.winner, setup) !== winner) problems.push('El ganador elegido no coincide con la calificación de la última acción');
  } else if (choice.winner) {
    winner = teamOf(choice.winner, setup);
    ops.push({ payload: { type: 'point', side: winner, reason: 'visión' }, createdAt: at(ctx, Math.max(r.endMs, chosen.at(-1)?.ms ?? 0) + 1) });
  } else {
    problems.push('Falta quién ganó el punto');
  }
  return { ops: problems.length ? [] : ops, winner, problems };
}

/** The match state with some planned operations appended (to see the score and whether a set ends). */
export function simulate(existing: MatchOp[], planned: PlannedOp[], dict: CodingDictionary, rules: MatchRules): MatchState {
  const top = existing.reduce((m, o) => Math.max(m, o.serverSeq ?? 0), 0);
  const fake: MatchOp[] = planned.map((p, i) => ({ id: `sim-${i}`, deviceId: 'sim', deviceSeq: i, createdAt: p.createdAt, serverSeq: top + 1 + i, payload: p.payload }));
  return replay([...existing, ...fake], dict, rules);
}

export interface LotPlan { rallies: { index: number; choice: RallyChoice }[]; ops: PlannedOp[]; stop: string | null }
export const MAX_LOT = 60;

/**
 * A batch from rally `from` on: consecutive rallies whose every action counts, has a side and reaches the threshold,
 * with a deducible winner. Stops at the first rally that does not qualify (and says why), or after the rally that
 * ends a set. `prefix` are operations that go first (e.g. the set start).
 */
export function lotPlan(decoded: DecodedChain, from: number, threshold: number, setup: AcceptSetup, dict: CodingDictionary, rules: MatchRules,
  existing: MatchOp[], ctx: AcceptContext, prefix: PlannedOp[] = [], ids: Record<number, TrackIdentity> = {}): LotPlan {
  const out: LotPlan = { rallies: [], ops: [...prefix], stop: null };
  for (let k = from; k < decoded.rallies.length && out.rallies.length < MAX_LOT; k++) {
    const r = decoded.rallies[k]!;
    const label = `Rally ${k + 1}`;
    const pend = r.actions.filter((a) => a.status === 'pendiente').length;
    if (!r.actions.length) { out.stop = `${label}: sin acciones detectadas, revísalo a mano`; break; }
    if (pend) { out.stop = `${label}: ${pend} ${pend === 1 ? 'acción pendiente' : 'acciones pendientes'}`; break; }
    if (r.actions.some((a) => !a.side)) { out.stop = `${label}: hay acciones sin lado`; break; }
    const weak = r.actions.find((a) => a.status === 'auto' && a.conf < threshold);
    if (weak) { out.stop = `${label}: una acción tiene ${Math.round(weak.conf * 100)} %, por debajo del umbral (${Math.round(threshold * 100)} %)`; break; }
    const w = deduceWinner(decoded, k);
    if (!w.court) { out.stop = `${label}: ${w.reason.replace(/: elige.*$/, '')}`; break; }
    const choice: RallyChoice = { include: r.actions.map((a) => a.id), winner: w.court, players: playersFor(r, undefined, setup, ids) };
    const planned = rallyOps(r, choice, setup, dict, ctx);
    if (planned.problems.length) { out.stop = `${label}: ${planned.problems[0]}`; break; }
    const state = simulate(existing, [...out.ops, ...planned.ops], dict, rules);
    const rejected = state.rejected.find((x) => x.opId.startsWith('sim-'));
    if (rejected) { out.stop = `${label}: ${rejected.message}`; break; }
    out.rallies.push({ index: k, choice });
    out.ops.push(...planned.ops);
    if (state.phase !== 'in_set') {
      const set = state.sets.at(-1)!;
      out.stop = `Con el ${label.toLowerCase()} termina el set ${set.number} (${set.score.H}-${set.score.A}): empieza el siguiente antes de seguir`;
      break;
    }
  }
  if (!out.rallies.length && !out.stop) out.stop = 'No quedan rallies por aceptar';
  return out;
}

/** Index of the next rally to accept: the first one after every rally already accepted or skipped (-1: none left). */
export function nextRallyIndex(decoded: DecodedChain, processed: { startMs: number; endMs: number }[]): number {
  const lastEnd = processed.reduce((m, r) => Math.max(m, r.endMs), -Infinity);
  return decoded.rallies.findIndex((r) => r.startMs >= lastEnd - 300 && !processed.some((p) => Math.abs(p.startMs - r.startMs) <= 300));
}

/** Actions of the match that did not come from a video (live scouting): accepting adds to them, at the end of the log. */
export function foreignActions(state: MatchState): number {
  return state.actions.filter((a) => !a.extras.auto).length;
}

/** Accepted vision actions of one video still in the match (not voided). */
export function acceptedFromVideo(state: MatchState, videoId: string) {
  return state.actions.filter((a) => a.extras.auto?.videoId === videoId);
}
