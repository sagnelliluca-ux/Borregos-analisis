import { describe, expect, it } from 'vitest';
import { decodeChain, type VisionCandidate, type VisionChain, type VisionClass } from './vision.js';
import { clipOf, provisionalCsv, provisionalStats } from './visionStats.js';

let n = 0;
const hi = (k: VisionClass, v = 0.9): Partial<Record<VisionClass, number>> => ({ block: 0.02, defense: 0.02, serve: 0.02, set: 0.02, spike: 0.02, [k]: v });
const cand = (ms: number, side: 'near' | 'far' | null, scores: Partial<Record<VisionClass, number>> | null, extra: Partial<VisionCandidate> = {}): VisionCandidate => {
  n++;
  return { id: `c${n}`, kind: 'contacto', ms, frame: Math.round(ms / 33), track: n, trackConf: 0.9, side, contactConf: 0.9, scores, flags: [], ...extra };
};
const chainOf = (cands: VisionCandidate[], rallies: VisionChain['rallies'], extra: Partial<VisionChain> = {}): VisionChain => ({
  schemaVersion: 1, videoId: 'v', createdAt: '', engine: { mode: 'combined', detector: null, digCovered: false, gameState: { sha256: 'e', rallies: rallies.length } },
  view: 'fondo', calibrated: true,
  reliability: { perClass: { block: 0.8, defense: 0.64, serve: 0.8, set: 0.8, spike: 0.8 }, view: 1, viewName: 'fondo', source: 'conocido', unvalidated: 0.8 },
  flags: [], candidates: cands, rallies, reviews: {}, stats: {}, ...extra,
});

describe('provisional statistics of a video (phase B)', () => {
  // Rally 1 (2–10 s): serve near, reception far, set far, attack far (weak → pending), dig near (no dig class → pending).
  // Rally 2 (19–25 s): serve far, reception near, set near. A contact at 15 s is out of play.
  const s1 = cand(2_100, 'near', hi('serve'));
  const r1 = cand(3_000, 'far', hi('defense'));
  const t1 = cand(4_000, 'far', hi('set'));
  const a1 = cand(4_900, 'far', { ...hi('spike', 0.4), block: 0.3 });
  const d1 = cand(6_000, 'near', hi('defense'), { digBy: [] });
  const warm = cand(15_000, 'near', hi('spike'));
  const s2 = cand(19_200, 'far', hi('serve'));
  const r2 = cand(20_000, 'near', hi('defense'));
  const t2 = cand(21_000, 'near', hi('set'));
  const chain = chainOf([s1, r1, t1, a1, d1, warm, s2, r2, t2], [
    { startMs: 2_000, endMs: 10_000, serviceMs: 2_000, flags: [], ids: [s1.id, r1.id, t1.id, a1.id, d1.id] },
    { startMs: 19_000, endMs: 25_000, serviceMs: 19_000, flags: [], ids: [s2.id, r2.id, t2.id] },
  ], { outOfPlay: [warm.id] });

  it('counts automatic and reviewed actions by skill and side; pending apart; out of play never', () => {
    const st = provisionalStats(chain);
    expect(st.cells.serve.near.counted.map((a) => a.id)).toEqual([s1.id]);
    expect(st.cells.serve.far.counted.map((a) => a.id)).toEqual([s2.id]);
    expect(st.cells.reception.far.counted.map((a) => a.id)).toEqual([r1.id]);
    expect(st.cells.reception.near.counted.map((a) => a.id)).toEqual([r2.id]);
    expect(st.bySkill.set.counted).toHaveLength(2);
    expect(st.cells.dig.near.pending.map((a) => a.id)).toEqual([d1.id]);  // no dig class: never counts by itself
    expect(st.bySkill.dig.counted).toHaveLength(0);
    expect(st.totals).toMatchObject({ counted: 6, outOfPlay: 1, reviewed: 0 });
    expect(st.totals.pending).toBe(st.bySide.near.pending.length + st.bySide.far.pending.length + st.bySide.unknown.pending.length);
    const all = Object.values(st.bySkill).flatMap((c) => [...c.counted, ...c.pending]).map((a) => a.id);
    expect(all).not.toContain(warm.id);
    expect(st.levels.alta + st.levels.media + st.levels.baja).toBe(st.totals.auto);
  });

  it('your reviews count: a confirmed dig counts, a correction moves the action, a discard removes it', () => {
    const st = provisionalStats({ ...chain, reviews: { [d1.id]: { decision: 'confirm', at: '' }, [a1.id]: { decision: 'spike', at: '' }, [t2.id]: { decision: 'discard', at: '' } } });
    expect(st.cells.dig.near.counted.map((a) => a.id)).toEqual([d1.id]);
    expect(st.cells.attack.far.counted.map((a) => a.id)).toEqual([a1.id]);
    expect(st.bySkill.set.counted.map((a) => a.id)).toEqual([t1.id]);
    expect(st.totals.reviewed).toBe(2);
    expect(st.totals.discarded).toBeGreaterThanOrEqual(1);
  });

  it('rallies come from the game state, with their length and who served', () => {
    const st = provisionalStats(chain);
    expect(st.rallies).toMatchObject({ fromGameState: true, count: 2, withServe: 2, meanS: 7, longestS: 8 });
    expect(st.rallies.items.map((r) => r.serveSide)).toEqual(['near', 'far']);
    expect(st.rallies.serveSide).toEqual({ near: 1, far: 1, unknown: 0 });
    // Without game state (and without rallies) nothing about rallies is invented.
    const bare = provisionalStats({ ...chain, rallies: [], outOfPlay: [], engine: { ...chain.engine, gameState: null } });
    expect(bare.rallies).toMatchObject({ fromGameState: false, count: 0, meanS: null });
    expect(bare.caveats.some((c) => c.startsWith('Sin estado de juego'))).toBe(true);
  });

  it('says what it cannot say', () => {
    const two = [cand(2_100, null, hi('serve')), cand(3_000, 'far', hi('defense'))];
    const st = provisionalStats(chainOf(two, [{ startMs: 2_000, endMs: 5_000, serviceMs: 2_000, flags: [], ids: two.map((c) => c.id) }], { calibrated: false }));
    expect(st.caveats[0]).toMatch(/^Provisional: no está en el partido/);
    expect(st.caveats.some((c) => c.startsWith('Defensas: el modelo no tiene esa clase'))).toBe(true);
    expect(st.caveats.some((c) => c.includes('×0,8'))).toBe(true);
    expect(st.caveats).toContain('1 de 2 acciones sin lado: el lado sale de dónde pisa el jugador, así que hace falta calibrar la cancha.');
    expect(provisionalStats(chain).caveats.some((c) => c.includes('sin lado'))).toBe(false);
    const validated = provisionalStats({ ...chain, reliability: { ...chain.reliability, source: 'mis-videos', unvalidated: 1 } });
    expect(validated.caveats.some((c) => c.includes('×0,8'))).toBe(false);
  });

  it('every action has its clip and a CSV row', () => {
    expect(clipOf({ ms: 1_000 })).toEqual({ startMs: 0, endMs: 2_500 });
    expect(clipOf({ ms: 20_000 })).toEqual({ startMs: 18_000, endMs: 21_500 });
    const d = decodeChain(chain);
    const csv = provisionalCsv(d);
    const lines = csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe('tiempo;ms;rally;accion;lado;estado;cuenta;confianza_pct;seguimiento_jugador;clip_inicio_ms;clip_fin_ms;motivos');
    expect(lines).toHaveLength(d.actions.length + 1);
    expect(lines[1]).toMatch(/^0:02\.1;2100;1;Saque;Lado cercano;automática;sí;\d+;\d+;100;3600;$/);
    expect(csv).not.toContain(String(warm.ms));
    // A reason with the separator is quoted.
    expect(lines.find((l) => l.includes(`;${d1.ms};`))).toMatch(/;"?Defensa sin cubrir/);
  });
});
