import { describe, expect, it } from 'vitest';
import { DEFAULT_DICTIONARY, UNRATED } from './dictionary.js';
import { replay, type MatchOp, type MatchRules } from './match.js';
import { computeStats, unratedOf } from './stats.js';
import { buildActionIndex, type MatchData } from './video.js';
import { decodeChain, type VisionCandidate, type VisionChain, type VisionClass } from './vision.js';
import {
  deduceWinner, firstServeOf, foreignActions, lotPlan, nextRallyIndex, planRally, playersFor, rallyOps, setStartOp, simulate, type AcceptContext, type PlannedOp,
} from './visionAccept.js';

const D = DEFAULT_DICTIONARY;
const RULES: MatchRules = { bestOf: 3, setPoints: 25, tiebreakPoints: 15 };
const CTX: AcceptContext = { videoId: 'vid-1', engine: 'volleyball_analytics', batchId: 'b1', baseMs: Date.parse('2026-12-01T18:00:00Z') };
let n = 0;
const hi = (k: VisionClass, v = 0.95): Partial<Record<VisionClass, number>> => ({ block: 0.01, defense: 0.01, serve: 0.01, set: 0.01, spike: 0.01, [k]: v });
const cand = (ms: number, side: 'near' | 'far' | null, k: VisionClass, v = 0.95): VisionCandidate => {
  n++;
  return { id: `c${n}`, kind: 'contacto', ms, frame: Math.round(ms / 33), track: n, trackConf: 1, side, contactConf: 1, scores: hi(k, v), flags: [] };
};
const rally = (startMs: number, endMs: number, cs: VisionCandidate[]) => ({ startMs, endMs, serviceMs: startMs, flags: [], ids: cs.map((c) => c.id) });
const chainOf = (cands: VisionCandidate[], rallies: VisionChain['rallies']): VisionChain => ({
  schemaVersion: 1, videoId: 'vid-1', createdAt: '', engine: { mode: 'combined', detector: null, digCovered: false, gameState: { sha256: 'e', rallies: rallies.length } },
  view: 'fondo', calibrated: true, reliability: { perClass: { block: 1, defense: 1, serve: 1, set: 1, spike: 1 }, view: 1, viewName: 'fondo', source: 'mis-videos' },
  flags: [], candidates: cands, rallies, reviews: {}, stats: {},
});
const asOps = (planned: PlannedOp[], from = 1): MatchOp[] => planned.map((p, i) => ({ id: `op${from + i}`, deviceId: 'dev', deviceSeq: i, createdAt: p.createdAt, serverSeq: from + i, payload: p.payload }));

// Rally 1: near serves, far receives, sets and attacks. Rally 2: far serves (so far won rally 1), near receives.
// Rally 3: near serves (near won rally 2). Rally 4: far serves; its reception is weak (pending).
const r1 = [cand(1_000, 'near', 'serve'), cand(2_000, 'far', 'defense'), cand(3_000, 'far', 'set'), cand(4_000, 'far', 'spike')];
const r2 = [cand(10_000, 'far', 'serve'), cand(11_000, 'near', 'defense'), cand(12_000, 'near', 'set', 0.7)];
const r3 = [cand(20_000, 'near', 'serve')];
const r4 = [cand(30_000, 'far', 'serve'), cand(31_000, 'near', 'defense', 0.3)];
const chain = chainOf([...r1, ...r2, ...r3, ...r4], [rally(500, 6_000, r1), rally(9_500, 15_000, r2), rally(19_500, 25_000, r3), rally(29_500, 35_000, r4)]);
const decoded = decodeChain(chain);

describe('accepting video actions into the match (phase C)', () => {
  it('deduces who won a rally from who serves the next one, and says when it cannot', () => {
    expect(deduceWinner(decoded, 0).court).toBe('far');
    expect(deduceWinner(decoded, 1).court).toBe('near');
    expect(deduceWinner(decoded, 3)).toEqual({ court: null, reason: 'Es el último rally del video: elige quién ganó el punto.' });
    expect(firstServeOf(decoded.rallies[0]!)).toBe('near');
    expect(planRally(decoded.rallies[3]!).filter((p) => !p.writable).map((p) => p.why)).toEqual(['Pendiente: revísala antes de aceptarla']);
  });

  it('writes one rally: teams from the court side, player «sin identificar», «sin calificar», traceable to the video; then the point', () => {
    const r = decoded.rallies[0]!;
    const plan = rallyOps(r, { include: r.actions.map((a) => a.id), winner: 'far' }, { nearTeam: 'H' }, D, CTX);
    expect(plan.problems).toEqual([]);
    expect(plan.winner).toBe('A');
    const kinds = plan.ops.map((o) => (o.payload.type === 'action' ? `${o.payload.side}:${o.payload.skill}` : o.payload.type));
    expect(kinds).toEqual(['H:serve', 'A:reception', 'A:set', 'A:attack', 'point']);
    const first = plan.ops[0]!.payload as Extract<PlannedOp['payload'], { type: 'action' }>;
    expect(first).toMatchObject({ playerId: null, evaluation: UNRATED, extras: { auto: { source: 'vision', engine: 'volleyball_analytics', videoId: 'vid-1', ms: 1_000, review: 'auto', batchId: 'b1' } } });
    expect(plan.ops[0]!.createdAt).toBe('2026-12-01T18:00:01.000Z');
    // In the match: a set started by the near team (H), the rally won by A.
    const ops = asOps([setStartOp('H', plan.ops[0]!.createdAt), ...plan.ops]);
    const st = replay(ops, D, RULES);
    expect(st.rejected).toEqual([]);
    expect(st.sets[0]!.score).toEqual({ H: 0, A: 1 });
    expect(st.rallies[0]).toMatchObject({ servingSide: 'H', winner: 'A', endingActionId: null });
    // «Sin calificar» is counted apart: never an attempt, never inside a percentage.
    const stats = computeStats(st, D);
    expect(stats.teams.A.reception).toMatchObject({ att: 0, unrated: 1 });
    expect(stats.teams.A.attack).toMatchObject({ att: 0, kill: 0, unrated: 1 });
    expect(unratedOf(stats.teams.A)).toBe(3);
    expect(stats.teams.A.sideOut).toEqual({ opportunities: 1, won: 1 });
    expect(foreignActions(st)).toBe(0);
  });

  it('a rating you choose for the last action can end the rally (no extra point), but only the last one', () => {
    const r = decoded.rallies[0]!;
    const ids = r.actions.map((a) => a.id);
    const kill = rallyOps(r, { include: ids, winner: null, evaluations: { [ids[3]!]: 'kill' } }, { nearTeam: 'H' }, D, CTX);
    expect(kill.problems).toEqual([]);
    expect(kill.winner).toBe('A');
    expect(kill.ops.map((o) => o.payload.type)).toEqual(['action', 'action', 'action', 'action']);
    expect(rallyOps(r, { include: ids, winner: 'near', evaluations: { [ids[3]!]: 'kill' } }, { nearTeam: 'H' }, D, CTX).problems)
      .toContain('El ganador elegido no coincide con la calificación de la última acción');
    expect(rallyOps(r, { include: ids, winner: 'far', evaluations: { [ids[1]!]: 'error' } }, { nearTeam: 'H' }, D, CTX).problems)
      .toContain('Solo la última acción del rally puede terminarlo (punto o error)');
    expect(rallyOps(r, { include: ids, winner: null }, { nearTeam: 'H' }, D, CTX).problems).toEqual(['Falta quién ganó el punto']);
    // An identified track gives the action its player; the others stay «sin identificar».
    const withPlayer = rallyOps(r, { include: ids, winner: 'far', players: { [ids[0]!]: 'p-16' } }, { nearTeam: 'H' }, D, CTX);
    expect(withPlayer.ops.map((o) => ('playerId' in o.payload ? o.payload.playerId : 'point'))).toEqual(['p-16', null, null, null, 'point']);
    // Identities by track: the player goes in only when the identity's team is the team on that side.
    const tr = r.actions.map((a) => a.track!);
    const idents = { [tr[0]!]: { playerId: 'p-16', team: 'H' as const }, [tr[3]!]: { playerId: 'p-8', team: 'H' as const }, [tr[1]!]: { playerId: null, team: 'A' as const } };
    expect(playersFor(r, undefined, { nearTeam: 'H' }, idents)).toEqual({ [ids[0]!]: 'p-16' });  // #4 is far (A) but identified as H: left out
    expect(playersFor(r, undefined, { nearTeam: 'A' }, idents)).toEqual({ [ids[3]!]: 'p-8' });
    // Swapping which team is near swaps every team.
    const swapped = rallyOps(r, { include: ids, winner: 'far' }, { nearTeam: 'A' }, D, CTX);
    expect(swapped.ops.map((o) => ('side' in o.payload ? o.payload.side : null))).toEqual(['A', 'H', 'H', 'H', 'H']);
  });

  it('never writes a pending action, and an action without side needs you to say it', () => {
    const r4d = decoded.rallies[3]!;
    expect(rallyOps(r4d, { include: r4d.actions.map((a) => a.id), winner: 'near' }, { nearTeam: 'H' }, D, CTX).problems[0]).toMatch(/pendiente: revísala/);
    const c = [cand(40_000, null, 'serve')];
    const d2 = decodeChain(chainOf(c, [rally(39_500, 45_000, c)]));
    const r = d2.rallies[0]!;
    expect(rallyOps(r, { include: [c[0]!.id], winner: 'near' }, { nearTeam: 'H' }, D, CTX).problems[0]).toMatch(/Falta el lado/);
    expect(rallyOps(r, { include: [c[0]!.id], winner: 'near', sides: { [c[0]!.id]: 'far' } }, { nearTeam: 'H' }, D, CTX).ops[0]!.payload).toMatchObject({ side: 'A' });
  });

  it('a batch takes consecutive rallies above the threshold with a known winner, and says where it stops', () => {
    const start = [setStartOp('H', new Date(CTX.baseMs).toISOString())];
    const lot = lotPlan(decoded, 0, 0.8, { nearTeam: 'H' }, D, RULES, [], CTX, start);
    expect(lot.rallies.map((r) => r.index)).toEqual([0]);  // rally 2 has a 70 % action (with the ×0.8 already in)
    expect(lot.stop).toMatch(/^Rally 2: una acción tiene \d+ %, por debajo del umbral \(80 %\)$/);
    const low = lotPlan(decoded, 0, 0.5, { nearTeam: 'H' }, D, RULES, [], CTX, start);
    expect(low.rallies.map((r) => r.index)).toEqual([0, 1, 2]);  // rally 3's winner comes from rally 4's serve
    expect(lotPlan(decoded, 3, 0.1, { nearTeam: 'H' }, D, RULES, [], CTX).stop).toMatch(/^Rally 4: 1 acción pendiente$/);
    const st = simulate([], low.ops, D, RULES);
    expect(st.sets[0]!.score).toEqual({ H: 1, A: 2 });
    // Identified tracks give their player in a batch too.
    const server = decoded.rallies[0]!.actions[0]!;
    const named = lotPlan(decoded, 0, 0.8, { nearTeam: 'H' }, D, RULES, [], CTX, start, { [server.track!]: { playerId: 'p-16', team: 'H' } });
    expect(named.ops.filter((o) => o.payload.type === 'action').map((o) => ('playerId' in o.payload ? o.payload.playerId : '-'))).toEqual(['p-16', null, null, null]);
  });

  it('a batch stops after the rally that ends the set', () => {
    // A set at 24-20 for A (manual points), then rally 1 (won by A) ends it.
    const base = [setStartOp('H', new Date(CTX.baseMs).toISOString())];
    for (let i = 0; i < 24; i++) base.push({ payload: { type: 'point', side: 'A' }, createdAt: new Date(CTX.baseMs + i).toISOString() });
    for (let i = 0; i < 20; i++) base.push({ payload: { type: 'point', side: 'H' }, createdAt: new Date(CTX.baseMs + 100 + i).toISOString() });
    const existing = asOps(base);
    const lot = lotPlan(decoded, 0, 0.1, { nearTeam: 'H' }, D, RULES, existing, CTX);
    expect(lot.rallies.map((r) => r.index)).toEqual([0]);
    expect(lot.stop).toBe('Con el rally 1 termina el set 1 (20-25): empieza el siguiente antes de seguir');
  });

  it('knows which rally comes next after the ones accepted or skipped', () => {
    expect(nextRallyIndex(decoded, [])).toBe(0);
    expect(nextRallyIndex(decoded, [{ startMs: 500, endMs: 6_000 }])).toBe(1);
    expect(nextRallyIndex(decoded, [{ startMs: 500, endMs: 6_000 }, { startMs: 9_500, endMs: 15_000 }, { startMs: 19_500, endMs: 25_000 }, { startMs: 29_500, endMs: 35_000 }])).toBe(-1);
  });

  it('an accepted action is found on its video at its exact moment', () => {
    const r = decoded.rallies[0]!;
    const plan = rallyOps(r, { include: r.actions.map((a) => a.id), winner: 'far' }, { nearTeam: 'H' }, D, CTX);
    const ops = asOps([setStartOp('H', plan.ops[0]!.createdAt), ...plan.ops]);
    const data: MatchData = {
      match: { id: 'm', scheduledAt: '2026-12-01T18:00:00Z', competition: null, homeTeamId: 'h', awayTeamId: 'a', homeName: 'Borregos', awayName: 'Halcones',
        homeShort: 'BOR', awayShort: 'HAL', homeOwn: true, awayOwn: false, dictionary: D, rules: RULES } as MatchData['match'],
      ops, players: [],
      videos: [{ id: 'vid-1', matchId: 'm', label: 'Cámara', originMs: null, offsetMs: 0, durationMs: 60_000, syncPoints: [] }],
    };
    const idx = buildActionIndex([data]);
    expect(idx.map((a) => a.media)).toEqual(r.actions.map((a) => ({ videoId: 'vid-1', mediaMs: a.ms, pinned: true })));
    expect(idx[0]!.evaluationLabel).toBe('Sin calificar');
  });
});
