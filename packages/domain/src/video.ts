/**
 * Video ↔ scouting synchronization and action search.
 *
 * Three times are kept apart (see docs/VIDEO-ANALYSIS.md):
 *   registeredAt — when the scout pressed "register" (server clock, ms since epoch)
 *   eventAt      — when the action happened on court = registeredAt − scout input delay
 *   mediaMs      — position inside a given video file
 * Everything here is pure: changing a delay or a sync point recomputes results without touching events.
 */
import { findEvaluation, type CodingDictionary, type StatTag, type Tone, type Outcome } from './dictionary.js';
import { replay, type MatchOp, type MatchRules, type ServePath, type Side } from './match.js';

// ───────────── Timing configuration ─────────────
export interface VideoTiming {
  /** Typical delay between the action and the scout registering it, per skill (ms). */
  delayMs: Record<string, number>;
  defaultDelayMs: number;
  /** Footage kept before / after the action when it is played as a clip (ms), per skill. */
  preRollMs: Record<string, number>;
  postRollMs: Record<string, number>;
  defaultPreRollMs: number;
  defaultPostRollMs: number;
}

export const DEFAULT_TIMING: VideoTiming = {
  delayMs: { serve: 1500, reception: 1500, set: 1500, attack: 2000, block: 2500, dig: 2000, freeball: 1500, fault: 2000 },
  defaultDelayMs: 1500,
  preRollMs: { serve: 1500, reception: 2500, set: 2500, attack: 3000, block: 3000, dig: 3000, freeball: 2500, fault: 3000 },
  postRollMs: { serve: 4000, reception: 3000, set: 3000, attack: 3000, block: 3000, dig: 3000, freeball: 3000, fault: 2000 },
  defaultPreRollMs: 3000,
  defaultPostRollMs: 3000,
};

export function mergeTiming(partial?: Partial<VideoTiming> | null): VideoTiming {
  if (!partial) return DEFAULT_TIMING;
  return {
    ...DEFAULT_TIMING, ...partial,
    delayMs: { ...DEFAULT_TIMING.delayMs, ...(partial.delayMs ?? {}) },
    preRollMs: { ...DEFAULT_TIMING.preRollMs, ...(partial.preRollMs ?? {}) },
    postRollMs: { ...DEFAULT_TIMING.postRollMs, ...(partial.postRollMs ?? {}) },
  };
}

export function eventAt(registeredAt: number, skill: string | null, t: VideoTiming): number {
  const d = skill ? t.delayMs[skill] ?? t.defaultDelayMs : t.defaultDelayMs;
  return registeredAt - d;
}

// ───────────── Videos and synchronization ─────────────
export interface SyncPoint { opId: string; mediaMs: number }
export interface VideoRef {
  id: string;
  matchId: string;
  label: string;
  /** Server-clock ms that corresponds to second 0 of the video (known for in-app recordings). */
  originMs: number | null;
  /** Manual fine calibration added to every computed position. */
  offsetMs: number;
  durationMs: number | null;
  syncPoints: SyncPoint[];
  status?: string;
}

export interface MediaPosition { videoId: string; mediaMs: number; pinned: boolean }

/**
 * Position of an event inside one video. A sync point on the event itself wins; otherwise the origin
 * comes from the latest sync point at or before the event (each point re-anchors from there on, which
 * absorbs camera stops between sets), or from the video's own origin. Returns null when unknown or
 * outside the footage — positions are never invented.
 */
export function mediaPosition(opId: string, eventAtMs: number, v: VideoRef, eventAtById: Map<string, number>): MediaPosition | null {
  const pin = v.syncPoints.find((p) => p.opId === opId);
  if (pin) return { videoId: v.id, mediaMs: pin.mediaMs, pinned: true };
  const anchors = v.syncPoints
    .map((p) => ({ at: eventAtById.get(p.opId), mediaMs: p.mediaMs }))
    .filter((a): a is { at: number; mediaMs: number } => a.at != null)
    .sort((a, b) => a.at - b.at);
  let origin: number | null = v.originMs;
  if (anchors.length) {
    const prev = [...anchors].reverse().find((a) => a.at <= eventAtMs) ?? anchors[0]!;
    origin = prev.at - prev.mediaMs;
  }
  if (origin == null) return null;
  const mediaMs = Math.round(eventAtMs - origin + (v.offsetMs || 0));
  if (mediaMs < 0) return null;
  if (v.durationMs != null && mediaMs > v.durationMs) return null;
  return { videoId: v.id, mediaMs, pinned: false };
}

/** Resolve against several videos (cameras): the preferred one first, then the rest in order. */
export function resolveMedia(opId: string, eventAtMs: number, videos: VideoRef[], eventAtById: Map<string, number>, preferredId?: string | null): MediaPosition | null {
  const ordered = preferredId ? [...videos.filter((v) => v.id === preferredId), ...videos.filter((v) => v.id !== preferredId)] : videos;
  for (const v of ordered) {
    const p = mediaPosition(opId, eventAtMs, v, eventAtById);
    if (p) return p;
  }
  return null;
}

// ───────────── Action index ─────────────
export type EvalCategory = 'excellent' | 'positive' | 'neutral' | 'negative' | 'error';
export const TONE_CATEGORY: Record<Tone, EvalCategory> = { great: 'excellent', good: 'positive', neutral: 'neutral', poor: 'negative', bad: 'error' };

export interface MatchInfo {
  id: string;
  scheduledAt: string;
  competition: string | null;
  homeTeamId: string; awayTeamId: string;
  homeName: string; awayName: string; homeShort: string; awayShort: string;
  homeOwn: boolean; awayOwn: boolean;
  rules: MatchRules;
  dictionary: CodingDictionary;
}
export interface PlayerInfo { playerId: string; jerseyNumber: number | null; firstName: string; lastName: string; position?: string }
export interface MatchData { match: MatchInfo; ops: MatchOp[]; videos: VideoRef[]; players: PlayerInfo[] }

export interface AnalysisAction {
  id: string;
  matchId: string;
  matchDate: string;
  competition: string | null;
  rallyId: string;
  setNumber: number;
  rallyNumber: number;
  side: Side;
  teamId: string;
  teamName: string;
  teamShort: string;
  own: boolean;
  opponentId: string;
  opponentName: string;
  playerId: string | null;
  jerseyNumber: number | null;
  playerName: string | null;
  skill: string;
  skillLabel: string;
  evaluation: string;
  evaluationLabel: string;
  tone: Tone;
  category: EvalCategory;
  outcome: Outcome;
  tags: StatTag[];
  rotation: number;
  /** Rotational position of the player when the action happened (the libero: its replaced player's). */
  slot: number | null;
  /** Serve direction drawn by the scout (normalized serve frame, see serve.ts). */
  servePath: ServePath | null;
  /** Attack direction drawn by the scout. */
  attackPath: ServePath | null;
  startZone: number | null;
  endZone: number | null;
  type: string | null;
  serving: boolean;
  /** 'sideout' when the team was receiving serve in this rally, 'breakpoint' when serving. */
  phase: 'sideout' | 'breakpoint';
  /** Attacks only: K1 = first attack after receiving serve, transition = any later attack. */
  attackPhase: 'K1' | 'transition' | null;
  rallyWinner: Side | null;
  rallyWon: boolean | null;
  scoreBefore: { H: number; A: number };
  mirror: boolean;
  registeredAt: number;
  eventAt: number;
  media: MediaPosition | null;
}

export function buildActionIndex(data: MatchData[], timing: VideoTiming = DEFAULT_TIMING, preferredVideo?: Record<string, string>): AnalysisAction[] {
  const out: AnalysisAction[] = [];
  for (const d of data) {
    const m = d.match;
    const state = replay(d.ops, m.dictionary, m.rules);
    const players = new Map(d.players.map((p) => [p.playerId, p]));
    const ralliesById = new Map(state.rallies.map((r) => [r.id, r]));
    const actionsById = new Map(state.actions.map((a) => [a.id, a]));
    // Event times for every op (sync points may reference any op, e.g. a manual point).
    const eventAtById = new Map<string, number>();
    for (const op of d.ops) {
      const skill = op.payload.type === 'action' ? op.payload.skill : null;
      eventAtById.set(op.id, eventAt(Date.parse(op.createdAt), skill, timing));
    }
    for (const a of state.actions) {
      const rally = ralliesById.get(a.rallyId)!;
      const home = a.side === 'H';
      const ev = findEvaluation(m.dictionary, a.skill, a.evaluation);
      const skillDef = m.dictionary.skills.find((s) => s.key === a.skill);
      const p = a.playerId ? players.get(a.playerId) : undefined;
      let attackPhase: AnalysisAction['attackPhase'] = null;
      if (a.skill === 'attack') {
        const earlier = rally.actionIds.slice(0, rally.actionIds.indexOf(a.id)).map((id) => actionsById.get(id)).filter((x) => x && x.side === a.side && x.skill === 'attack');
        attackPhase = rally.servingSide !== a.side && earlier.length === 0 ? 'K1' : 'transition';
      }
      const at = eventAtById.get(a.id)!;
      out.push({
        id: a.id, matchId: m.id, matchDate: m.scheduledAt, competition: m.competition,
        rallyId: a.rallyId, setNumber: a.setNumber, rallyNumber: rally.number, side: a.side,
        teamId: home ? m.homeTeamId : m.awayTeamId, teamName: home ? m.homeName : m.awayName, teamShort: home ? m.homeShort : m.awayShort,
        own: home ? m.homeOwn : m.awayOwn,
        opponentId: home ? m.awayTeamId : m.homeTeamId, opponentName: home ? m.awayName : m.homeName,
        playerId: a.playerId, jerseyNumber: p?.jerseyNumber ?? null, playerName: p ? `${p.firstName} ${p.lastName}` : null,
        skill: a.skill, skillLabel: skillDef?.label ?? a.skill, evaluation: a.evaluation, evaluationLabel: ev?.label ?? a.evaluation,
        tone: ev?.tone ?? 'neutral', category: TONE_CATEGORY[ev?.tone ?? 'neutral'], outcome: a.outcome, tags: ev?.tags ?? [],
        rotation: a.rotation, slot: a.slot, servePath: a.extras.serve ?? null, attackPath: a.extras.attack ?? null, startZone: a.extras.startZone ?? null, endZone: a.extras.endZone ?? null, type: a.extras.type ?? null,
        serving: a.servingSide === a.side, phase: a.servingSide === a.side ? 'breakpoint' : 'sideout', attackPhase,
        rallyWinner: rally.winner, rallyWon: rally.winner ? rally.winner === a.side : null,
        scoreBefore: a.scoreBefore, mirror: a.mirror,
        registeredAt: Date.parse(a.createdAt), eventAt: at,
        // An action accepted from the video knows its exact moment in that video.
        media: a.extras.auto && d.videos.some((x) => x.id === a.extras.auto!.videoId)
          ? { videoId: a.extras.auto.videoId, mediaMs: a.extras.auto.ms, pinned: true }
          : resolveMedia(a.id, at, d.videos, eventAtById, preferredVideo?.[m.id]),
      });
    }
  }
  return out.sort((x, y) => x.matchDate.localeCompare(y.matchDate) || x.eventAt - y.eventAt);
}

// ───────────── Search ─────────────
export type CategoryFilter = EvalCategory | 'point';
export interface ActionFilters {
  matchIds?: string[];
  team?: 'own' | 'rival' | 'all';
  teamIds?: string[];
  playerIds?: string[];
  skills?: string[];
  categories?: CategoryFilter[];
  evaluations?: string[];
  sets?: number[];
  rotations?: number[];
  startZones?: number[];
  endZones?: number[];
  types?: string[];
  rallyResult?: 'won' | 'lost' | 'all';
  phase?: 'sideout' | 'breakpoint' | 'all';
  attackPhase?: 'K1' | 'transition' | 'all';
  opponentIds?: string[];
  dateFrom?: string;
  dateTo?: string;
  withVideo?: boolean;
}

const inList = <T,>(list: T[] | undefined, v: T) => !list || list.length === 0 || list.includes(v);

/** Every filter combines with AND; values inside one filter combine with OR. Empty filter = no restriction. */
export function filterActions(actions: AnalysisAction[], f: ActionFilters): AnalysisAction[] {
  return actions.filter((a) =>
    inList(f.matchIds, a.matchId)
    && (!f.team || f.team === 'all' || (f.team === 'own') === a.own)
    && inList(f.teamIds, a.teamId)
    && (!f.playerIds?.length || (a.playerId != null && f.playerIds.includes(a.playerId)))
    && inList(f.skills, a.skill)
    && (!f.categories?.length || f.categories.includes(a.category) || (f.categories.includes('point') && a.outcome === 'point'))
    && (!f.evaluations?.length || f.evaluations.includes(`${a.skill}.${a.evaluation}`))
    && inList(f.sets, a.setNumber)
    && inList(f.rotations, a.rotation)
    && (!f.startZones?.length || (a.startZone != null && f.startZones.includes(a.startZone)))
    && (!f.endZones?.length || (a.endZone != null && f.endZones.includes(a.endZone)))
    && (!f.types?.length || (a.type != null && f.types.includes(a.type)))
    && (!f.rallyResult || f.rallyResult === 'all' || (a.rallyWon === (f.rallyResult === 'won')))
    && (!f.phase || f.phase === 'all' || a.phase === f.phase)
    && (!f.attackPhase || f.attackPhase === 'all' || a.attackPhase === f.attackPhase)
    && inList(f.opponentIds, a.opponentId)
    && (!f.dateFrom || a.matchDate.slice(0, 10) >= f.dateFrom)
    && (!f.dateTo || a.matchDate.slice(0, 10) <= f.dateTo)
    && (!f.withVideo || a.media != null),
  );
}

/** Clip boundaries for an action, from the per-skill pre/post roll. */
export function clipBounds(a: Pick<AnalysisAction, 'skill' | 'media'>, t: VideoTiming, durationMs?: number | null): { startMs: number; endMs: number } | null {
  if (!a.media) return null;
  const pre = t.preRollMs[a.skill] ?? t.defaultPreRollMs;
  const post = t.postRollMs[a.skill] ?? t.defaultPostRollMs;
  const startMs = Math.max(0, a.media.mediaMs - pre);
  const endMs = durationMs != null ? Math.min(durationMs, a.media.mediaMs + post) : a.media.mediaMs + post;
  return endMs > startMs ? { startMs, endMs } : null;
}

/** Per-player counters used by player video pages (same tag rules as the stats engine). */
export function summarizeActions(actions: AnalysisAction[]) {
  const s = {
    serve: { att: 0, ace: 0, positive: 0, err: 0 }, attack: { att: 0, kill: 0, err: 0, blocked: 0 },
    block: { point: 0, touch: 0 }, reception: { att: 0, perfect: 0, positive: 0, err: 0 }, dig: { att: 0, positive: 0, err: 0 },
  };
  for (const a of actions) {
    const has = (t: StatTag) => a.tags.includes(t);
    if (a.skill === 'serve') { s.serve.att++; if (has('ace')) s.serve.ace++; if (has('serve_error')) s.serve.err++; if (a.category === 'positive' || a.category === 'excellent') s.serve.positive++; }
    if (a.skill === 'attack') { s.attack.att++; if (has('kill')) s.attack.kill++; if (has('attack_error')) s.attack.err++; if (has('blocked')) s.attack.blocked++; }
    if (a.skill === 'block') { if (has('block_point')) s.block.point++; if (has('block_touch')) s.block.touch++; }
    if (a.skill === 'reception') { s.reception.att++; if (has('rec_perfect')) s.reception.perfect++; if (has('rec_positive')) s.reception.positive++; if (has('rec_error')) s.reception.err++; }
    if (a.skill === 'dig') { s.dig.att++; if (has('dig_positive')) s.dig.positive++; if (has('dig_error')) s.dig.err++; }
  }
  return s;
}
