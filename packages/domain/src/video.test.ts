import { describe, expect, it } from 'vitest';
import { DEFAULT_DICTIONARY as D } from './dictionary.js';
import type { MatchOp, OpPayload } from './match.js';
import { DEFAULT_TIMING, buildActionIndex, clipBounds, eventAt, filterActions, mediaPosition, mergeTiming, summarizeActions, type MatchData, type VideoRef } from './video.js';

const T0 = Date.parse('2026-12-01T18:00:00.000Z');
let seq = 0;
const op = (atSec: number, payload: OpPayload, id = `op${++seq}`): MatchOp => ({
  id, deviceId: 'd', deviceSeq: seq, createdAt: new Date(T0 + atSec * 1000).toISOString(), serverSeq: seq, payload,
});
const act = (atSec: number, side: 'H' | 'A', playerId: string | null, skill: string, evaluation: string, extras = {}) =>
  op(atSec, { type: 'action', side, playerId, skill, evaluation, extras });

const timing = mergeTiming({ delayMs: {}, defaultDelayMs: 1000 });
// Every skill delay = 1000 ms for exact arithmetic in tests.
for (const k of Object.keys(timing.delayMs)) timing.delayMs[k] = 1000;

function matchData(ops: MatchOp[], videos: VideoRef[] = []): MatchData {
  return {
    match: {
      id: 'm1', scheduledAt: '2026-12-01T18:00:00.000Z', competition: 'Liga', homeTeamId: 'bor', awayTeamId: 'riv',
      homeName: 'Borregos', awayName: 'Rival', homeShort: 'BOR', awayShort: 'RIV', homeOwn: true, awayOwn: false,
      rules: { bestOf: 5, setPoints: 25, tiebreakPoints: 15 }, dictionary: D,
    },
    ops, videos,
    players: [{ playerId: 'p7', jerseyNumber: 7, firstName: 'Andrés', lastName: 'Mora' }, { playerId: 'p12', jerseyNumber: 12, firstName: 'Juan', lastName: 'Lara' }],
  };
}

describe('three distinct times', () => {
  it('event time = registration − configured delay per skill', () => {
    expect(eventAt(10_000, 'attack', DEFAULT_TIMING)).toBe(8_000);
    expect(eventAt(10_000, 'serve', DEFAULT_TIMING)).toBe(8_500);
    expect(eventAt(10_000, null, DEFAULT_TIMING)).toBe(8_500);
  });
});

describe('video synchronization', () => {
  const v = (o: Partial<VideoRef>): VideoRef => ({ id: 'v1', matchId: 'm1', label: 'Cam', originMs: null, offsetMs: 0, durationMs: 3_600_000, syncPoints: [], ...o });
  it('recording origin maps directly; offset calibrates', () => {
    expect(mediaPosition('x', T0 + 60_000, v({ originMs: T0 }), new Map())).toEqual({ videoId: 'v1', mediaMs: 60_000, pinned: false });
    expect(mediaPosition('x', T0 + 60_000, v({ originMs: T0, offsetMs: -500 }), new Map())!.mediaMs).toBe(59_500);
  });
  it('unsynced uploaded video gives no position (never invented)', () => {
    expect(mediaPosition('x', T0, v({}), new Map())).toBeNull();
  });
  it('events outside the footage have no position', () => {
    expect(mediaPosition('x', T0 - 5_000, v({ originMs: T0 }), new Map())).toBeNull();
    expect(mediaPosition('x', T0 + 4_000_000, v({ originMs: T0 }), new Map())).toBeNull();
  });
  it('sync points pin events and re-anchor later events (camera stopped between sets)', () => {
    const ev = new Map([['a', T0 + 10_000], ['b', T0 + 1_000_000]]);
    // Set 1 starts at media 5 s; the camera was paused ~2 min before set 2, which starts at media 830 s.
    const video = v({ syncPoints: [{ opId: 'a', mediaMs: 5_000 }, { opId: 'b', mediaMs: 830_000 }] });
    expect(mediaPosition('a', T0 + 10_000, video, ev)).toEqual({ videoId: 'v1', mediaMs: 5_000, pinned: true });
    expect(mediaPosition('x', T0 + 70_000, video, ev)!.mediaMs).toBe(65_000);       // follows anchor a
    expect(mediaPosition('y', T0 + 1_030_000, video, ev)!.mediaMs).toBe(860_000);   // follows anchor b
    // Before the first anchor and before second 0 of the footage: no position.
    expect(mediaPosition('z', T0 + 4_000, video, ev)).toBeNull();
  });
});

describe('action index & search', () => {
  seq = 0;
  const ops = [
    op(0, { type: 'set.start', firstServe: 'H', lineups: { H: null, A: null } }),
    act(10, 'H', 'p7', 'serve', 'positive', {}),
    act(12, 'A', null, 'reception', 'negative'),
    act(14, 'A', null, 'attack', 'kill', { startZone: 4, endZone: 1 }),       // rival K1 kill → point A
    act(30, 'A', null, 'serve', 'error'),                                     // point H
    act(50, 'H', 'p7', 'serve', 'ace'),                                       // point H
    act(70, 'H', 'p7', 'serve', 'positive'),
    act(73, 'A', null, 'attack', 'dug', { startZone: 2 }),
    act(75, 'H', 'p12', 'attack', 'kill', { startZone: 2, endZone: 5 }),    // H transition kill
  ];
  const rec: VideoRef = { id: 'v1', matchId: 'm1', label: 'Cam', originMs: T0, offsetMs: 0, durationMs: 3_600_000, syncPoints: [] };
  const idx = buildActionIndex([matchData(ops, [rec])], timing);

  it('indexes every action with team, player, rotation, phase, rally result and video position', () => {
    expect(idx).toHaveLength(8);
    const s = idx[0]!;
    expect(s).toMatchObject({ teamShort: 'BOR', own: true, jerseyNumber: 7, playerName: 'Andrés Mora', skill: 'serve', category: 'positive', setNumber: 1, rotation: 1, phase: 'breakpoint', rallyWon: false });
    expect(s.media).toEqual({ videoId: 'v1', mediaMs: 9_000, pinned: false });
    expect(s.registeredAt - s.eventAt).toBe(1000);
    const rivalKill = idx.find((a) => a.skill === 'attack' && a.side === 'A' && a.evaluation === 'kill')!;
    expect(rivalKill).toMatchObject({ attackPhase: 'K1', phase: 'sideout', rallyWon: true, startZone: 4, endZone: 1, outcome: 'point' });
    expect(idx.find((a) => a.playerId === 'p12')!.attackPhase).toBe('transition');
  });

  it('combines filters (AND across, OR within)', () => {
    expect(filterActions(idx, { team: 'own', playerIds: ['p7'], skills: ['serve'], categories: ['positive'], sets: [1] })).toHaveLength(2);
    expect(filterActions(idx, { team: 'own', playerIds: ['p7'], skills: ['serve'], categories: ['positive', 'point'] })).toHaveLength(3);
    expect(filterActions(idx, { team: 'rival', skills: ['attack'], startZones: [2] }).map((a) => a.evaluation)).toEqual(['dug']);
    expect(filterActions(idx, { attackPhase: 'K1' }).map((a) => a.evaluation)).toEqual(['kill', 'dug']); // both rival first attacks after receiving
    expect(filterActions(idx, { categories: ['error'] }).map((a) => a.skill)).toEqual(['serve']);
    expect(filterActions(idx, { sets: [2] })).toHaveLength(0);
    // Borregos rotated to P6 after winning the side-out; both of its won serves happen there.
    expect(filterActions(idx, { rotations: [6], team: 'own', rallyResult: 'won', skills: ['serve'] }).map((a) => a.evaluation)).toEqual(['ace', 'positive']);
    expect(filterActions(idx, { rotations: [1], team: 'own', rallyResult: 'won', skills: ['serve'] })).toHaveLength(0);
    expect(filterActions(idx, { withVideo: true })).toHaveLength(8);
  });

  it('works without any video (statistics never depend on video)', () => {
    const noVideo = buildActionIndex([matchData(ops)], timing);
    expect(noVideo).toHaveLength(8);
    expect(noVideo.every((a) => a.media === null)).toBe(true);
    expect(filterActions(noVideo, { withVideo: true })).toHaveLength(0);
  });

  it('clip bounds use per-skill pre/post roll and clamp to the footage', () => {
    const t = mergeTiming({ preRollMs: { serve: 2000 }, postRollMs: { serve: 5000 } });
    expect(clipBounds({ skill: 'serve', media: { videoId: 'v1', mediaMs: 9_000, pinned: false } }, t)).toEqual({ startMs: 7_000, endMs: 14_000 });
    expect(clipBounds({ skill: 'serve', media: { videoId: 'v1', mediaMs: 1_000, pinned: false } }, t, 4_000)).toEqual({ startMs: 0, endMs: 4_000 });
    expect(clipBounds({ skill: 'serve', media: null }, t)).toBeNull();
  });

  it('summarizes player actions with the dictionary tags', () => {
    const s = summarizeActions(filterActions(idx, { playerIds: ['p7'] }));
    expect(s.serve).toEqual({ att: 3, ace: 1, positive: 3, err: 0 });
  });
});
