/**
 * Phase E, «Visión en vivo»: the camera that records the match proposes actions to the scouter while it is played.
 *
 * The vision service sends numbered events (a 1 s game-state window, a candidate, the rallies, a shirt number, its
 * status); every device of the match keeps the chain so far and names the actions with the same rally rules as the
 * Videoteca (`decodeChain`). Here:
 *   - `applyLiveEvents`: the chain so far from the events, in order and only once each;
 *   - `liveSuggestions`: the actions of the current rally as suggestions — the team comes from the court side and
 *     from which side the serving team served (the match knows who serves), the player from the shirt number read
 *     on that track when it is on the team's roster. Pending actions are suggestions too, marked as doubtful.
 *   - `isScouted`: an action the scouter already entered (same skill and team within a few seconds, or accepted from
 *     this very suggestion) is not suggested again;
 *   - `suggestionAuto`: what the action carries in `extras.auto` when the scouter uses a suggestion.
 * Nothing is written by itself: a suggestion only fills the controller; the scouter's tap on the evaluation saves it.
 */
import { decodeChain, type CourtSide, type DecodedAction, type VisionCandidate, type VisionChain, type VisionSkill } from './vision.js';
import { other, type AutoSource, type MatchState, type Side } from './match.js';

export interface LiveWindow { startMs: number; endMs: number; state: 'service' | 'play' | 'no-play'; conf: number }
export interface LiveNumber { track: number; number: string; conf: number; reads: number; of: number }
export interface LiveStatus {
  videoId: string; matchId: string | null; state: 'starting' | 'loading' | 'running' | 'ending' | 'ended' | 'error';
  error: { code: string; message: string; hint: string | null } | null; notes: string[];
  decodedMs: number; processedMs: number; lagMs: number; fps: number | null; framesProcessed: number;
  windows: number; windowsPlayed: number; windowsGated: number; windowsDropped: number; candidates: number;
  gameState: LiveWindow['state'] | null; timing: Record<string, number>;
}
export interface LiveChain extends VisionChain {
  live: true;
  numbers: Record<string, Omit<LiveNumber, 'track'>>;
  windows: LiveWindow[];
  status: LiveStatus;
  seq: number;
}
export type LiveEvent =
  | { seq: number; kind: 'window'; data: LiveWindow }
  | { seq: number; kind: 'candidate'; data: VisionCandidate }
  | { seq: number; kind: 'rallies'; data: VisionChain['rallies'] }
  | { seq: number; kind: 'number'; data: LiveNumber }
  | { seq: number; kind: 'status'; data: LiveStatus };

/** Events were missed (e.g. while reconnecting): the next new one is not right after the chain's. Ask for the whole chain again. */
export function liveGap(chain: LiveChain, events: LiveEvent[]): boolean {
  const fresh = events.filter((e) => e.seq > chain.seq).map((e) => e.seq);
  return fresh.length > 0 && Math.min(...fresh) > chain.seq + 1;
}

/** The chain after these events (events already applied — seq ≤ chain.seq — are ignored; check `liveGap` first). */
export function applyLiveEvents(chain: LiveChain, events: LiveEvent[]): LiveChain {
  let out = chain;
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.seq <= out.seq) continue;
    out = { ...out, seq: e.seq };
    if (e.kind === 'window') out.windows = [...out.windows, e.data];
    else if (e.kind === 'candidate') out.candidates = [...out.candidates.filter((c) => c.id !== e.data.id), e.data];
    else if (e.kind === 'rallies') out.rallies = e.data;
    else if (e.kind === 'number') { const { track, ...n } = e.data; out.numbers = { ...out.numbers, [String(track)]: n }; }
    else if (e.kind === 'status') out.status = e.data;
  }
  return out;
}

export interface RosterEntry { playerId: string; jerseyNumber: number; lastName: string }
export interface LiveSuggestion {
  /** The candidate id (stable while the session lives). */
  id: string;
  ms: number;
  skill: VisionSkill;
  court: CourtSide | null;
  /** The team, when the side is known and which team is on it too. */
  team: Side | null;
  track: number | null;
  /** Shirt number read on that track, and the roster player with it (on the suggested team). */
  number: string | null;
  playerId: string | null;
  playerLabel: string | null;
  conf: number;
  /** pendiente: the rally rules or the confidence leave it in doubt — check it before using it. */
  status: DecodedAction['status'];
  reasons: string[];
}
export interface LiveContext {
  /** The team serving the rally being played (from the match). */
  servingTeam: Side | null;
  /** Which team was on the near side, as last worked out (kept between rallies of a set). */
  nearTeam: Side | null;
  rosters: { H: RosterEntry[]; A: RosterEntry[] };
}

/** Which team is on the camera's near side: the side the serving team served from in this rally. */
export function nearTeamOf(actions: DecodedAction[], servingTeam: Side | null): Side | null {
  const serve = actions.find((a) => a.skill === 'serve' && a.side);
  if (!serve || !servingTeam) return null;
  return serve.side === 'near' ? servingTeam : other(servingTeam);
}

/** Suggestions for the rally being played (the last rally of the chain), oldest first. */
export function liveSuggestions(chain: VisionChain & { numbers?: LiveChain['numbers'] }, ctx: LiveContext): { suggestions: LiveSuggestion[]; nearTeam: Side | null; rallyStartMs: number | null } {
  const decoded = decodeChain(chain);
  const rally = decoded.rallies.at(-1);
  if (!rally) return { suggestions: [], nearTeam: ctx.nearTeam, rallyStartMs: null };
  const nearTeam = nearTeamOf(rally.actions, ctx.servingTeam) ?? ctx.nearTeam;
  const suggestions = rally.actions.map((a): LiveSuggestion => {
    const team = a.side && nearTeam ? (a.side === 'near' ? nearTeam : other(nearTeam)) : null;
    const number = a.track != null ? chain.numbers?.[String(a.track)]?.number ?? null : null;
    const p = team && number ? ctx.rosters[team].find((r) => String(r.jerseyNumber) === number) : undefined;
    return { id: a.id, ms: a.ms, skill: a.skill, court: a.side, team, track: a.track, number, playerId: p?.playerId ?? null,
      playerLabel: p ? `${p.jerseyNumber} ${p.lastName}` : null, conf: a.conf, status: a.status, reasons: a.reasons };
  });
  return { suggestions, nearTeam, rallyStartMs: rally.startMs };
}

/**
 * Already in the match: accepted from this very suggestion, or the scouter entered the same skill for the same team
 * within `toleranceMs` of the moment (the video's origin + the moment in the video).
 */
export function isScouted(s: LiveSuggestion, state: MatchState, videoId: string, originMs: number | null, toleranceMs = 4000): boolean {
  return state.actions.some((a) => {
    const auto = a.extras.auto;
    if (auto && auto.videoId === videoId && auto.ms === s.ms) return true;
    if (originMs == null || a.skill !== s.skill || (s.team && a.side !== s.team)) return false;
    return Math.abs(Date.parse(a.createdAt) - (originMs + s.ms)) <= toleranceMs;
  });
}

export const LIVE_ENGINE = 'volleyball_analytics';
/** `extras.auto` of an action the scouter saved from a suggestion (they confirmed it by choosing the evaluation). */
export function suggestionAuto(s: LiveSuggestion, videoId: string): AutoSource {
  return { source: 'vision', engine: LIVE_ENGINE, confidence: Math.round(Math.max(0, Math.min(1, s.conf)) * 1000) / 1000, videoId, ms: Math.round(s.ms),
    review: 'confirmada', batchId: `vivo-${videoId}`.slice(0, 64) };
}
