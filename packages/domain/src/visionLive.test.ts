import { describe, expect, it } from 'vitest';
import { DEFAULT_DICTIONARY } from './dictionary.js';
import { replay, type MatchOp, type MatchRules } from './match.js';
import type { VisionCandidate, VisionChain, VisionClass } from './vision.js';
import { applyLiveEvents, isScouted, liveGap, liveSuggestions, nearTeamOf, suggestionAuto, type LiveChain, type LiveEvent } from './visionLive.js';
import { decodeChain } from './vision.js';

const RULES: MatchRules = { bestOf: 3, setPoints: 25, tiebreakPoints: 15 };
let n = 0;
const hi = (k: VisionClass, v = 0.95): Partial<Record<VisionClass, number>> => ({ block: 0.01, defense: 0.01, serve: 0.01, set: 0.01, spike: 0.01, [k]: v });
const cand = (ms: number, side: 'near' | 'far' | null, k: VisionClass, v = 0.95): VisionCandidate => {
  n++;
  return { id: `v${n}`, kind: 'contacto', ms, frame: Math.round(ms / 33), track: 10 + n, trackConf: 1, side, contactConf: 1, scores: hi(k, v), flags: [] };
};
const empty = (): LiveChain => ({
  schemaVersion: 1, videoId: 'vid-1', createdAt: '', engine: { mode: 'combined', detector: null, digCovered: false, gameState: { sha256: 'e', rallies: 0 } },
  view: 'fondo', calibrated: true, reliability: { perClass: { block: 1, defense: 1, serve: 1, set: 1, spike: 1 }, view: 1, viewName: 'fondo', source: 'mis-videos' },
  flags: [], candidates: [], rallies: [], reviews: {}, stats: {}, live: true, numbers: {}, windows: [], seq: 0,
  status: { videoId: 'vid-1', matchId: 'm', state: 'running', error: null, notes: [], decodedMs: 0, processedMs: 0, lagMs: 0, fps: null, framesProcessed: 0,
    windows: 0, windowsPlayed: 0, windowsGated: 0, windowsDropped: 0, candidates: 0, gameState: null, timing: {} },
} as LiveChain);
const rosters = { H: [{ playerId: 'h-9', jerseyNumber: 9, lastName: 'Garza' }], A: [{ playerId: 'a-16', jerseyNumber: 16, lastName: 'Rossi' }] };

describe('live vision (phase E)', () => {
  const serve = cand(1_000, 'near', 'serve');
  const rec = cand(2_000, 'far', 'defense');
  const set = cand(3_000, 'far', 'set');
  const events: LiveEvent[] = [
    { seq: 1, kind: 'window', data: { startMs: 0, endMs: 1000, state: 'service', conf: 0.9 } },
    { seq: 2, kind: 'candidate', data: serve },
    { seq: 3, kind: 'candidate', data: rec },
    { seq: 4, kind: 'rallies', data: [{ startMs: 0, endMs: 2500, serviceMs: 0, flags: ['en curso'], ids: [serve.id, rec.id] }] },
    { seq: 5, kind: 'number', data: { track: rec.track!, number: '16', conf: 0.9, reads: 3, of: 3 } },
  ];

  it('builds the chain from numbered events, in order and only once', () => {
    const a = applyLiveEvents(empty(), events);
    expect(a.seq).toBe(5);
    expect(a.candidates.map((c) => c.id)).toEqual([serve.id, rec.id]);
    expect(a.windows).toHaveLength(1);
    expect(a.numbers[String(rec.track)]?.number).toBe('16');
    // Out of order within a batch: the same chain. Replayed: nothing changes (the very same object).
    expect(applyLiveEvents(empty(), [...events].reverse())).toEqual(a);
    expect(applyLiveEvents(a, events)).toBe(a);
    // A missed event (seq 3 never arrived) is a gap: the device asks for the whole chain instead.
    const partial = applyLiveEvents(empty(), events.slice(0, 2));
    expect(liveGap(partial, events.slice(3))).toBe(true);
    expect(liveGap(partial, events.slice(2))).toBe(false);
    expect(liveGap(a, events)).toBe(false);
  });

  it('suggests the actions of the rally being played, with the team from the serving side and the player by number', () => {
    let ch = applyLiveEvents(empty(), events);
    // H serves; the serve was on the near side → H is near, A far.
    const s = liveSuggestions(ch, { servingTeam: 'H', nearTeam: null, rosters });
    expect(s.nearTeam).toBe('H');
    expect(s.suggestions.map((x) => [x.skill, x.team, x.playerId, x.status])).toEqual([['serve', 'H', null, 'auto'], ['reception', 'A', 'a-16', 'auto']]);
    expect(s.suggestions[1]!.playerLabel).toBe('16 Rossi');
    // A serves from the near side instead → A is near.
    expect(liveSuggestions(ch, { servingTeam: 'A', nearTeam: null, rosters }).suggestions.map((x) => x.team)).toEqual(['A', 'H']);
    // Next rally, no serve seen yet: the last known mapping is kept.
    ch = applyLiveEvents(ch, [{ seq: 6, kind: 'candidate', data: set },
      { seq: 7, kind: 'rallies', data: [{ startMs: 0, endMs: 2500, serviceMs: 0, flags: [], ids: [serve.id, rec.id] }, { startMs: 2800, endMs: 3500, serviceMs: null, flags: ['en curso'], ids: [set.id] }] }]);
    const t = liveSuggestions(ch, { servingTeam: 'A', nearTeam: 'H', rosters });
    expect(t.nearTeam).toBe('H');
    expect(t.suggestions.map((x) => [x.skill, x.team])).toEqual([[decodeChain(ch).rallies.at(-1)!.actions[0]!.skill, 'A']]);
    // A doubtful action is still suggested, marked pending; without a side there is no team.
    const weak = cand(4_000, null, 'spike', 0.4);
    const w = applyLiveEvents(ch, [{ seq: 8, kind: 'candidate', data: weak }, { seq: 9, kind: 'rallies', data: [{ startMs: 2800, endMs: 4500, serviceMs: null, flags: [], ids: [set.id, weak.id] }] }]);
    const last = liveSuggestions(w, { servingTeam: 'A', nearTeam: 'H', rosters }).suggestions.at(-1)!;
    expect([last.status, last.team]).toEqual(['pendiente', null]);
    expect(liveSuggestions(empty(), { servingTeam: 'H', nearTeam: null, rosters }).suggestions).toEqual([]);
    expect(nearTeamOf([], 'H')).toBeNull();
  });

  it('does not suggest what the scouter already entered, and marks what came from a suggestion', () => {
    const origin = Date.parse('2026-12-10T18:00:00Z');
    const ch = applyLiveEvents(empty(), events);
    const [sv, rc] = liveSuggestions(ch, { servingTeam: 'H', nearTeam: null, rosters }).suggestions;
    const at = (ms: number) => new Date(origin + ms).toISOString();
    const ops: MatchOp[] = [
      { id: 'o1', deviceId: 'd', deviceSeq: 0, createdAt: at(0), serverSeq: 1, payload: { type: 'set.start', firstServe: 'H', lineups: { H: null, A: null } } },
      // The scouter entered the serve by hand 1.5 s after it happened.
      { id: 'o2', deviceId: 'd', deviceSeq: 1, createdAt: at(2_500), serverSeq: 2, payload: { type: 'action', side: 'H', playerId: null, skill: 'serve', evaluation: 'sin-calificar' } },
    ];
    const st = replay(ops, DEFAULT_DICTIONARY, RULES);
    expect(isScouted(sv!, st, 'vid-1', origin)).toBe(true);
    expect(isScouted(rc!, st, 'vid-1', origin)).toBe(false);
    expect(isScouted(sv!, st, 'vid-1', null)).toBe(false);  // no origin: only an accepted suggestion counts
    // Accepted from the suggestion: extras.auto says so (confirmed by the scouter), and it is not suggested again.
    const auto = suggestionAuto(rc!, 'vid-1');
    expect(auto).toEqual({ source: 'vision', engine: 'volleyball_analytics', confidence: expect.any(Number), videoId: 'vid-1', ms: rc!.ms, review: 'confirmada', batchId: 'vivo-vid-1' });
    const st2 = replay([...ops, { id: 'o3', deviceId: 'd', deviceSeq: 2, createdAt: at(30_000), serverSeq: 3,
      payload: { type: 'action', side: 'A', playerId: 'a-16', skill: 'reception', evaluation: 'sin-calificar', extras: { auto } } }], DEFAULT_DICTIONARY, RULES);
    expect(isScouted(rc!, st2, 'vid-1', origin)).toBe(true);
  });
});

export type { VisionChain };
