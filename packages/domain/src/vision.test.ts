import { describe, expect, it } from 'vitest';
import { allowedAfter, decodeChain, type VisionCandidate, type VisionChain, type VisionClass } from './vision.js';

let n = 0;
const cand = (side: 'near' | 'far' | null, scores: Partial<Record<VisionClass, number>> | null, extra: Partial<VisionCandidate> = {}): VisionCandidate => {
  n++;
  return { id: `c${n}`, kind: 'contacto', ms: n * 1000, frame: n * 30, track: n, trackConf: 0.9, side, contactConf: 0.9, scores, flags: [], ...extra };
};
const chain = (cands: VisionCandidate[], reviews: VisionChain['reviews'] = {}): VisionChain => ({
  schemaVersion: 1, videoId: 'v', createdAt: '', engine: { mode: 'combined', detector: null, pose: null }, view: 'fondo', calibrated: true,
  reliability: { perClass: { block: 1, defense: 0.8, serve: 1, set: 1, spike: 1 }, view: 1, viewName: 'fondo', source: 'conocido' }, flags: [],
  candidates: cands, rallies: [{ startMs: cands[0]?.ms ?? 0, endMs: cands.at(-1)?.ms ?? 0, ids: cands.map((c) => c.id) }], reviews, stats: {},
});
const hi = (k: VisionClass, v = 0.9): Partial<Record<VisionClass, number>> => ({ block: 0.02, defense: 0.02, serve: 0.02, set: 0.02, spike: 0.02, [k]: v });

describe('vision decoder: the rally rules of flow.ts decide the sequence', () => {
  it('uses the same grammar as the live controller (sides relative)', () => {
    expect(allowedAfter('serve', 'near', 'reception', 'far')).toBe(true);
    expect(allowedAfter('serve', 'near', 'reception', 'near')).toBe(false);
    expect(allowedAfter('serve', 'near', 'dig', 'far')).toBe(false);
    expect(allowedAfter('set', 'far', 'attack', 'far')).toBe(true);
    expect(allowedAfter('attack', 'far', 'block', 'near')).toBe(true);
    expect(allowedAfter('set', null, 'attack', null)).toBe(true);
  });

  it('a clean rally: serve, reception (not «defense»), set, attack, dig — all automatic', () => {
    const d = decodeChain(chain([cand('near', hi('serve')), cand('far', hi('defense')), cand('far', hi('set')), cand('far', hi('spike')), cand('near', hi('defense'))]));
    expect(d.actions.map((a) => a.skill)).toEqual(['serve', 'reception', 'set', 'attack', 'dig']);
    expect(d.actions.every((a) => a.status === 'auto' && a.level === 'alta')).toBe(true);
    expect(d.summary).toMatchObject({ actions: 5, auto: 5, pending: 0 });
  });

  it('two close scores go to the pending queue with the reason and the alternatives', () => {
    const d = decodeChain(chain([cand('near', hi('serve')), cand('far', hi('defense')), cand('far', { set: 0.55, spike: 0.5, block: 0.02, defense: 0.02, serve: 0.02 })]));
    const a = d.actions[2]!;
    expect(a.status).toBe('pendiente');
    expect(a.reasons).toContain('Dos acciones con puntuación parecida');
    expect(a.alternatives[0]).toEqual({ visionClass: 'spike', score: 0.5 });
  });

  it('the sequence overrides a weak engine answer, and says so', () => {
    // The engine leans to «attack» on the first contact after the serve; the rules say it is the reception.
    const d = decodeChain(chain([cand('near', hi('serve')), cand('far', { spike: 0.5, defense: 0.42, block: 0.02, set: 0.02, serve: 0.02 }), cand('far', hi('set'))]));
    expect(d.actions[1]!.skill).toBe('reception');
    expect(d.actions[1]!.status).toBe('pendiente');
    expect(d.actions[1]!.reasons.join(' ')).toMatch(/El motor decía ataque; la secuencia dice recepción/);
  });

  it('a step against the rules is kept but pending (e.g. the serving side «receives» its own serve)', () => {
    const d = decodeChain(chain([cand('near', hi('serve')), cand('near', hi('defense', 0.95))]));
    expect(d.actions[1]!.status).toBe('pendiente');
    expect(d.actions[1]!.reasons).toContain('No encaja en la secuencia del rally');
  });

  it('a rally that does not start with a serve is flagged', () => {
    const d = decodeChain(chain([cand('far', hi('set')), cand('far', hi('spike'))]));
    expect(d.actions[0]!.reasons).toContain('El rally no empieza con un saque');
  });

  it('weak contacts are discarded as «not a touch»; strong ones never disappear silently', () => {
    const weak = cand('far', { block: 0.05, defense: 0.05, serve: 0.05, set: 0.05, spike: 0.05 }, { contactConf: 0.15 });
    const d = decodeChain(chain([cand('near', hi('serve')), weak, cand('far', hi('defense')), cand('far', hi('set'))]));
    expect(d.actions.map((a) => a.id)).not.toContain(weak.id);
    expect(d.discarded).toEqual([{ candidate: weak, byYou: false, reasons: ['Evidencia débil: probablemente no es un toque'] }]);
    // A confident second serve inside a rally cannot be placed: it shows up as pending, not hidden.
    const s2 = cand('far', hi('serve', 0.95));
    const d2 = decodeChain(chain([cand('near', hi('serve')), cand('far', hi('defense')), s2]));
    const a = d2.actions.find((x) => x.id === s2.id)!;
    expect(a.status).toBe('pendiente');
  });

  it('your reviews always win: confirm, correct, discard', () => {
    const c1 = cand('near', hi('serve')), c2 = cand('far', { set: 0.55, spike: 0.5 }), c3 = cand('far', hi('set'));
    const d = decodeChain(chain([c1, c2, c3], {
      [c1.id]: { decision: 'confirm', at: '' }, [c2.id]: { decision: 'defense', at: '' }, [c3.id]: { decision: 'discard', at: '' },
    }));
    expect(d.actions.map((a) => [a.skill, a.status])).toEqual([['serve', 'confirmada'], ['reception', 'corregida']]);
    expect(d.actions[1]!.conf).toBe(1);
    expect(d.discarded[0]).toMatchObject({ byYou: true });
    expect(d.summary).toMatchObject({ confirmed: 1, corrected: 1, discarded: 1, pending: 0 });
  });

  it('an attack and its block seen at the same instant are put in rally order', () => {
    // Far serves, near receives and sets, near attacks and far blocks — listed with the block first (same frame).
    const s = cand('far', hi('serve')), r = cand('near', hi('defense')), st = cand('near', hi('set'));
    const blk = cand('far', hi('block')), atk = cand('near', hi('spike'));
    const d = decodeChain(chain([s, r, st, blk, atk].map((c, i) => ({ ...c, ms: i < 3 ? i * 1000 : 3000 }))));
    expect(d.actions.map((a) => a.skill)).toEqual(['serve', 'reception', 'set', 'attack', 'block']);
    expect(d.pending).toHaveLength(0);
  });

  it('without a known court side only the order of skills is checked', () => {
    const d = decodeChain(chain([cand(null, hi('serve')), cand(null, hi('defense')), cand(null, hi('set')), cand(null, hi('spike')), cand(null, hi('block'))]));
    expect(d.actions.map((a) => a.skill)).toEqual(['serve', 'reception', 'set', 'attack', 'block']);
    expect(d.pending).toHaveLength(0);
  });
});
