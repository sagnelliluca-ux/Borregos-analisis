import { describe, expect, it } from 'vitest';
import { allowedAfter, confirmDecision, decodeChain, predictionOf, reviewQueue, type VisionCandidate, type VisionChain, type VisionClass } from './vision.js';

let n = 0;
const cand = (side: 'near' | 'far' | null, scores: Partial<Record<VisionClass, number>> | null, extra: Partial<VisionCandidate> = {}): VisionCandidate => {
  n++;
  return { id: `c${n}`, kind: 'contacto', ms: n * 1000, frame: n * 30, track: n, trackConf: 0.9, side, contactConf: 0.9, scores, flags: [], ...extra };
};
const chain = (cands: VisionCandidate[], reviews: VisionChain['reviews'] = {}): VisionChain => ({
  schemaVersion: 1, videoId: 'v', createdAt: '', engine: { mode: 'combined', detector: null }, view: 'fondo', calibrated: true,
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

  it('engines that disagree: the rally rules settle it when only one answer fits, otherwise it stays pending', () => {
    const op = (label: string, k: VisionClass, score = 0.7) => ({ engine: label, label, class: k, score });
    // After the other side's serve only a reception fits: «VA says set» is overruled by the sequence (a note, not pending).
    const settled = decodeChain(chain([cand('near', hi('serve')), cand('far', hi('defense', 0.8), { opinions: [op('VolleyVision', 'defense'), op('VolleyballAnalytics', 'set')] }),
      cand('far', hi('set'))]));
    const r = settled.actions[1]!;
    expect(r.skill).toBe('reception');
    expect(r.status).toBe('auto');
    expect(r.notes[0]).toMatch(/Motores en desacuerdo .*decidió la secuencia/);
    // After its own set, «VA says block» does not fit (a side cannot block its own set): settled, automatic.
    const open = decodeChain(chain([cand('near', hi('serve')), cand('far', hi('defense')), cand('far', hi('set')),
      cand('far', hi('spike', 0.8), { opinions: [op('VolleyVision', 'spike'), op('VolleyballAnalytics', 'block')] })]));
    const a = open.actions[3]!;
    expect(a.skill).toBe('attack');
    expect(a.status).toBe('auto');
    // After an attack, a block and a dig both fit: the disagreement stays open → pending.
    const ambiguous = decodeChain(chain([cand('near', hi('serve')), cand('far', hi('defense')), cand('far', hi('set')), cand('far', hi('spike')),
      cand(null, hi('block', 0.8), { opinions: [op('VolleyVision', 'block'), op('VolleyballAnalytics', 'defense')] })]));
    const b = ambiguous.actions[4]!;
    expect(b.status).toBe('pendiente');
    expect(b.reasons.some((x) => /Motores en desacuerdo .*también permite defensa/.test(x))).toBe(true);
  });

  it('a dig the action model «saw» (it has no dig class) is pending and says why', () => {
    const base = [cand('near', hi('serve')), cand('far', hi('defense')), cand('far', hi('set')), cand('far', hi('spike'))];
    const dig = cand('near', hi('defense'), { digBy: [] });
    const c = chain([...base, dig]);
    c.engine = { ...c.engine, digCovered: false };
    const d = decodeChain(c);
    expect(d.actions[4]!.skill).toBe('dig');
    expect(d.actions[4]!.status).toBe('pendiente');
    expect(d.actions[4]!.reasons).toContain('Defensa sin cubrir: el modelo de acciones no tiene clase de defensa («receive» es recepción): confírmala');
    // The reception (first contact after the serve) is fine with the same engine.
    expect(d.actions[1]!.skill).toBe('reception');
    // A dig that an engine able to tell digs confirms is not affected.
    const ok = decodeChain(chain([...base.map((x) => ({ ...x })), { ...dig, digBy: ['Otro motor'] }]));
    expect(ok.actions[4]!.status).toBe('auto');
  });

  it('a strong action without a ball contact is always pending, outside the sequence, and can be reviewed', () => {
    const serve = cand('near', hi('serve'));
    const rec = cand('far', hi('defense'));
    const ghost = cand('far', hi('spike', 0.95), { kind: 'sin-contacto', contactConf: null, ms: rec.ms + 300, flags: ['sin contacto', 'balón visto por VolleyballAnalytics'] });
    const set = cand('far', hi('set'));
    const c = chain([serve, rec, ghost, set]);
    const d = decodeChain(c);
    expect(d.actions.map((a) => a.skill)).toEqual(['serve', 'reception', 'attack', 'set']);
    const g = d.actions.find((a) => a.id === ghost.id)!;
    expect(g.status).toBe('pendiente');
    expect(g.reasons).toEqual(['Posible acción sin contacto con el balón']);
    expect(g.flags).toContain('balón visto por VolleyballAnalytics');
    // The real sequence is untouched by it: the set after the reception is automatic.
    expect(d.actions.find((a) => a.id === set.id)!.status).toBe('auto');
    expect(decodeChain({ ...c, reviews: { [ghost.id]: { decision: 'discard', at: '' } } }).discarded.map((x) => x.candidate.id)).toContain(ghost.id);
    expect(decodeChain({ ...c, reviews: { [ghost.id]: { decision: 'set', at: '' } } }).actions.find((a) => a.id === ghost.id)!.status).toBe('corregida');
  });
  it('the game state is the gate: contacts during «sin juego» are listed apart, its rallies keep their serve', () => {
    const warm = cand('near', hi('spike', 0.95));          // warm-up hit before the rally
    const serve = cand('near', hi('serve'));
    const rec = cand('far', hi('defense'));
    const after = cand('far', hi('spike', 0.95));          // ball hit back after the point
    const c = chain([warm, serve, rec, after]);
    c.rallies = [{ startMs: serve.ms - 200, endMs: rec.ms + 500, serviceMs: serve.ms - 200, flags: [], ids: [serve.id, rec.id] }];
    c.outOfPlay = [warm.id, after.id];
    const d = decodeChain(c);
    expect(d.actions.map((a) => a.skill)).toEqual(['serve', 'reception']);
    expect(d.outOfPlay.map((x) => x.id)).toEqual([warm.id, after.id]);
    expect(d.summary.outOfPlay).toBe(2);
    expect(d.rallies[0]!.serviceMs).toBe(serve.ms - 200);
    // Without rallies at all, the out-of-play contacts still stay out of the sequence.
    const d2 = decodeChain({ ...c, rallies: [] });
    expect(d2.actions.map((a) => a.id)).toEqual([serve.id, rec.id]);
  });

  it('your measured thresholds replace the default confidence rule, per action', () => {
    const cal = (thresholds: Partial<Record<VisionClass, number>>, perClass: Record<string, number> = {}): VisionChain['calibration'] => ({
      target: 0.9, minSamples: 10, reviews: 0, thresholds,
      perClass: Object.fromEntries(Object.entries(perClass).map(([k, n]) => [k, { reviews: n, right: 0, precision: 0, threshold: null, precisionAbove: null, above: 0, missing: 0 }])),
    });
    const mk = () => [cand('near', hi('serve')), cand('far', hi('defense')), cand('far', hi('set', 0.45)), cand('far', hi('spike', 0.7))];
    // Without reviews: the default rule (0.5) sends the 0.45 set to review; nothing is measured.
    const plain = decodeChain(chain(mk()));
    expect(plain.actions[2]!.reasons).toContain('Confianza baja');
    expect(plain.actions.every((a) => a.calibration === 'sin-medir')).toBe(true);
    // Measured: sets are right 9 of 10 times from 0.4 → automatic; attacks only from 0.8 → the 0.7 one goes to review.
    const c = chain(mk());
    c.calibration = cal({ set: 0.4, spike: 0.8 });
    const d = decodeChain(c);
    expect(d.actions[2]).toMatchObject({ status: 'auto', calibration: 'medida' });
    expect(d.actions[3]).toMatchObject({ status: 'pendiente', calibration: 'medida' });
    expect(d.actions[3]!.reasons).toContain('Por debajo de tu umbral medido (80 %)');
    // Enough reviews but never 90 % right: every action of that kind goes to review, even a confident one.
    const c2 = chain([cand('near', hi('serve', 0.97)), cand('far', hi('defense'))]);
    c2.calibration = cal({}, { serve: 14 });
    const d2 = decodeChain(c2);
    expect(d2.actions[0]).toMatchObject({ status: 'pendiente', calibration: 'bajo-objetivo' });
    expect(d2.actions[0]!.reasons[0]).toMatch(/aún no acierta el 90 %/);
    expect(d2.actions[1]).toMatchObject({ status: 'auto', calibration: 'sin-medir' });
  });

  it('quick review: every pending action plus a few automatic ones as a control, in video order', () => {
    const cs = [cand('near', hi('serve')), cand('far', hi('defense')), cand('far', hi('set', 0.45)), cand('far', hi('spike')),
      cand('near', hi('serve')), cand('far', hi('defense')), cand('far', hi('set')), cand('far', hi('spike'))];
    const c = chain(cs);
    c.rallies = [{ startMs: cs[0]!.ms, endMs: cs[3]!.ms, ids: cs.slice(0, 4).map((x) => x.id) }, { startMs: cs[4]!.ms, endMs: cs[7]!.ms, ids: cs.slice(4).map((x) => x.id) }];
    const d = decodeChain(c);
    const q = reviewQueue(d, null);
    expect(q.filter((x) => !x.control).map((x) => x.id)).toEqual([cs[2]!.id]);          // the 0.45 set
    // Nothing measured yet: automatic ones of each action are checked too (two serves, two receptions…).
    expect(q.filter((x) => x.control).length).toBe(6);
    expect(q.map((x) => d.actions.find((a) => a.id === x.id)!.ms)).toEqual([...q.map((x) => d.actions.find((a) => a.id === x.id)!.ms)].sort((a, b) => a - b));
    // All measured: only the pending one (fewer than 5 automatic per action: no control).
    const all = { target: 0.9, minSamples: 10, reviews: 50, perClass: {}, thresholds: { block: 0.5, defense: 0.5, serve: 0.5, set: 0.5, spike: 0.5 } };
    expect(reviewQueue(decodeChain({ ...c, calibration: all }), all)).toEqual([{ id: cs[2]!.id, control: false }]);
    // What is kept with the review, and «correct» keeps the action you saw even when the sequence changed it.
    const a = d.actions[2]!;
    expect(predictionOf(a)).toEqual({ cls: 'set', conf: 0.45 });
    expect(confirmDecision(a)).toBe('confirm');
    expect(confirmDecision({ ...a, visionClass: 'spike' })).toBe('spike');
    expect(predictionOf({ ...a, status: 'confirmada' })).toBeNull();
  });
});
