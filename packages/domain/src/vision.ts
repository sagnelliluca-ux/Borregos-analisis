/**
 * Decoding the action candidates found on a video (chain.json, written by the vision module) with the rally rules.
 *
 * The vision module only says, for each candidate (a ball contact, or a run of detector boxes on one player), how
 * much the action model (volleyball_analytics) believes it was a block, a dig/reception, a serve, a set or an attack.
 * The rallies come from the game state (saque → juego → sin juego) when the analysis has it; a contact during
 * «sin juego» is listed apart (`outOfPlay`) and never decoded as an action. The sequence is decided
 * here with the same grammar the live controller uses (`continuation` in flow.ts): a rally starts with a serve, the
 * reception is the other side's first contact, then set and attack on that side, then block or dig on the other…
 * The decoder picks, for each rally, the labelling with the best evidence that breaks the fewest rules (dynamic
 * programming over the candidates; a candidate may also be «not an action»). «defense» becomes `reception` right
 * after the other side's serve, `dig` elsewhere — the detector cannot tell them apart, the sequence can.
 *
 * What is not sure goes to the pending queue with its reasons: low confidence, two actions with close scores, a
 * step the rules do not allow, or a contact the sequence had to discard although it looked like an action. Your
 * reviews (confirm / correct / discard) always win. Nothing here touches the match.
 */
import { continuation } from './flow.js';
import type { Side } from './match.js';

export const VISION_CLASSES = ['block', 'defense', 'serve', 'set', 'spike'] as const;
export type VisionClass = (typeof VISION_CLASSES)[number];
export const VISION_LABEL: Record<VisionClass, string> = {
  block: 'Bloqueo', defense: 'Defensa / recepción', serve: 'Saque', set: 'Colocación', spike: 'Ataque',
};
/** Domain skills the decoder can produce (dictionary keys). */
export type VisionSkill = 'serve' | 'reception' | 'set' | 'attack' | 'block' | 'dig';
export const SKILL_OF: Record<VisionSkill, VisionClass> = { serve: 'serve', reception: 'defense', set: 'set', attack: 'spike', block: 'block', dig: 'defense' };
export const VISION_SKILL_LABEL: Record<VisionSkill, string> = { serve: 'Saque', reception: 'Recepción', set: 'Colocación', attack: 'Ataque', block: 'Bloqueo', dig: 'Defensa' };
const SKILLS: VisionSkill[] = ['serve', 'reception', 'set', 'attack', 'block', 'dig'];

export type CourtSide = 'near' | 'far';
/** contacto: a ball contact (the trigger); detector: a run of detector boxes on one player (engine «detector»);
 * sin-jugador: a contact with nobody near; sin-contacto: a strong detector action no ball contact explains (only
 * ever pending, never part of the sequence). */
export type CandidateKind = 'contacto' | 'detector' | 'sin-jugador' | 'sin-contacto';
/** One engine's best action on a candidate. */
export interface EngineOpinion { engine: string; label: string; class: VisionClass; score: number }

export interface VisionCandidate {
  id: string;
  kind: CandidateKind;
  ms: number;
  frame: number;
  track: number | null;
  trackConf?: number | null;
  side: CourtSide | null;
  contactConf: number | null;
  ball?: [number, number] | null;
  box?: [number, number, number, number] | null;
  runnerUp?: { track: number; conf: number } | null;
  det?: Partial<Record<VisionClass, number>> | null;
  /** Each detector's own opinion (combined engine with one or several detectors). */
  dets?: Record<string, Partial<Record<VisionClass, number>> | null> | null;
  /** The best action of each engine that had an opinion. */
  opinions?: EngineOpinion[] | null;
  /** Engines that saw «defense» here and can tell a dig (volleyball_analytics only sees receptions). */
  digBy?: string[] | null;
  /** Only in chains written before the volleyball_analytics stack (pose prototypes). */
  pose?: { probs: Partial<Record<VisionClass, number>>; similarity: number; frames: number } | null;
  raw?: Partial<Record<VisionClass, number>> | null;
  /** After the reliability factors (weak action, side camera). */
  scores: Partial<Record<VisionClass, number>> | null;
  flags: string[];
}
export type ReviewDecision = 'confirm' | 'discard' | VisionClass;
/** A rally: from the game state (serviceMs: where the serve was seen; flags e.g. «sin saque visto»), else from the contacts. */
export interface VisionRally { startMs: number; endMs: number; ids: string[]; serviceMs?: number | null; flags?: string[] }
export interface VisionChain {
  schemaVersion: number;
  videoId: string;
  createdAt: string;
  engine: {
    /** «pose» only in chains written before the volleyball_analytics stack. */
    mode: 'pose' | 'detector' | 'combined';
    detector: { key: string; label: string; sha256: string; imgsz: number } | null;
    detectors?: { key: string; label: string; sha256: string; imgsz: number; origin?: string | null; partial?: Partial<Record<VisionClass, string>> }[];
    /** false: the action model cannot tell a dig (volleyball_analytics has no dig class: «receive» is a reception). */
    digCovered?: boolean;
    pose?: { sha256: string; prototypes: Record<string, number> } | null;
    /** The game state the rallies come from (null: the analysis has none, rallies from the ball contacts). */
    gameState?: { sha256: string | null; rallies: number } | null;
  };
  view: 'fondo' | 'lateral' | 'desconocida';
  calibrated: boolean;
  reliability: { perClass: Record<VisionClass, number>; view: number; viewName: string; source: string; unvalidated?: number; unvalidatedEngines?: string[] };
  flags: string[];
  candidates: VisionCandidate[];
  rallies: VisionRally[];
  /** Contacts during «sin juego» (game state): shown apart, never part of a rally. */
  outOfPlay?: string[];
  /** `pred`: what the app had predicted before you looked (for the calibration of your reviews). */
  reviews: Record<string, { decision: ReviewDecision; at: string; carried?: boolean; pred?: { cls: VisionClass; conf: number } }>;
  stats: Record<string, number>;
  /** Your measured thresholds (vision/borregos_vision/actions/calibration.py), attached when the chain is served. */
  calibration?: VisionCalibration | null;
}

/** Per action, over all your reviewed videos: how often the app was right, and from what confidence it is right
 * `target` of the times (at least `minSamples` reviews above it). */
export interface ClassCalibration {
  reviews: number; right: number; precision: number | null;
  threshold: number | null; precisionAbove: number | null; above: number; missing: number;
}
export interface VisionCalibration {
  target: number;
  minSamples: number;
  reviews: number;
  perClass: Partial<Record<VisionClass, ClassCalibration>>;
  thresholds: Partial<Record<VisionClass, number>>;
}
/** medida: has a threshold; sin-medir: not enough reviews yet (default rule); bajo-objetivo: enough reviews but no
 * confidence reaches the target (every action of that kind goes to review). */
export type CalibrationState = 'medida' | 'sin-medir' | 'bajo-objetivo';
export function calibrationFor(cal: VisionCalibration | null | undefined, k: VisionClass): { state: CalibrationState; threshold: number | null; target: number } {
  const target = cal?.target ?? 0.9;
  const t = cal?.thresholds?.[k];
  if (typeof t === 'number') return { state: 'medida', threshold: t, target };
  const pc = cal?.perClass?.[k];
  if (pc && pc.reviews >= (cal?.minSamples ?? 10)) return { state: 'bajo-objetivo', threshold: null, target };
  return { state: 'sin-medir', threshold: null, target };
}

export type DecodedStatus = 'auto' | 'pendiente' | 'confirmada' | 'corregida';
export type ConfidenceLevel = 'alta' | 'media' | 'baja';
export interface DecodedAction {
  id: string;
  ms: number;
  rally: number;
  track: number | null;
  side: CourtSide | null;
  visionClass: VisionClass;
  skill: VisionSkill;
  /** 0..1: the evidence for this action and for there being a contact at all. */
  conf: number;
  level: ConfidenceLevel;
  status: DecodedStatus;
  reasons: string[];
  /** Information that does not make it pending (e.g. the engines disagreed and the rally rules settled it). */
  notes: string[];
  /** Your measured threshold for this kind of action (see `calibrationFor`). */
  calibration: CalibrationState;
  /** The other actions, best first (for one-click correction). */
  alternatives: { visionClass: VisionClass; score: number }[];
  flags: string[];
  candidate: VisionCandidate;
}
export interface DecodeOptions {
  /** Below this confidence an action is pending. */
  minConf: number;
  /** Below this gap between the best and the second action, pending. */
  minMargin: number;
}
export const DEFAULT_DECODE: DecodeOptions = { minConf: 0.5, minMargin: 0.15 };

export interface DecodedChain {
  rallies: { index: number; startMs: number; endMs: number; serviceMs: number | null; flags: string[]; actions: DecodedAction[] }[];
  actions: DecodedAction[];
  pending: DecodedAction[];
  /** Candidates the sequence (or you) set aside as «not an action». */
  discarded: { candidate: VisionCandidate; byYou: boolean; reasons: string[] }[];
  /** Contacts during «sin juego» (game state): not actions, listed so nothing disappears silently. */
  outOfPlay: VisionCandidate[];
  summary: { actions: number; auto: number; pending: number; confirmed: number; corrected: number; discarded: number; outOfPlay: number;
    byClass: Record<VisionClass, number>; bySkill: Record<VisionSkill, number>; levels: Record<ConfidenceLevel, number> };
}

const NONE = -1;
const LOG_FLOOR = Math.log(0.01);
const BREAK = Math.log(0.05);      // a step the rally rules do not allow
const NO_SERVE_START = Math.log(0.15); // a rally that does not start with a serve (the video may start mid-rally)
const clamp = (x: number) => Math.min(0.99, Math.max(0.01, x));
const H = (s: CourtSide | null): Side | null => (s == null ? null : s === 'near' ? 'H' : 'A');

/** Does the rally grammar allow `next` (by side `nextSide`) right after `prev` (by `prevSide`)? Unknown sides pass. */
export function allowedAfter(prev: VisionSkill, prevSide: CourtSide | null, next: VisionSkill, nextSide: CourtSide | null): boolean {
  const c = continuation(prev, 'positive', H(prevSide) ?? 'H');
  if (!c.skills.includes(next)) return false;
  if (prevSide == null || nextSide == null) return true;
  return H(nextSide) === c.side;
}

function evidence(c: VisionCandidate, review: ReviewDecision | undefined): { presence: number; s: Record<VisionClass, number> } {
  const s = {} as Record<VisionClass, number>;
  const sc = c.scores;
  for (const k of VISION_CLASSES) s[k] = sc ? Math.max(0, sc[k] ?? 0) : 0.15; // no opinion at all: everything weak
  let presence = c.kind === 'contacto' ? clamp((c.contactConf ?? 0.5) * (0.6 + 0.4 * Math.min(1, c.trackConf ?? 0.5))) : 0.9;
  if (review && review !== 'discard') {
    const fixed: VisionClass = review === 'confirm' ? topClass(s) : review;
    for (const k of VISION_CLASSES) s[k] = k === fixed ? 1 : 0;
    presence = 1;
  }
  return { presence, s };
}

function topClass(s: Record<VisionClass, number>): VisionClass {
  return VISION_CLASSES.reduce((a, b) => (s[b] > s[a] ? b : a), VISION_CLASSES[0]);
}

/** Probability that the candidate is an action at all: a contact (or a run of boxes) and a best score of 0.5 or more
 * is a clear action; below, proportionally less. */
function actionProb(e: { presence: number; s: Record<VisionClass, number> }): number {
  const top = Math.max(...VISION_CLASSES.map((k) => e.s[k]));
  return e.presence * Math.min(1, top / 0.5);
}

function emission(e: { presence: number; s: Record<VisionClass, number> }, skill: VisionSkill | typeof NONE): number {
  const a = actionProb(e);
  if (skill === NONE) return Math.log(clamp(1 - a));
  const sum = VISION_CLASSES.reduce((acc, k) => acc + e.s[k], 0) || 1;
  return Math.log(clamp((a * e.s[SKILL_OF[skill]]) / sum));
}

/** Best labelling of one rally (skill index per candidate, or NONE) and which steps broke the rules. */
function decodeRally(cands: VisionCandidate[], evs: { presence: number; s: Record<VisionClass, number> }[]): { labels: (VisionSkill | typeof NONE)[]; broken: boolean[] } {
  // State = the last real action so far: (its skill, its candidate index), or START.
  type St = { score: number; back: { prevKey: string; label: VisionSkill | typeof NONE } | null };
  let layer = new Map<string, St>([['start', { score: 0, back: null }]]);
  const layers: Map<string, St>[] = [];
  const parse = (key: string) => (key === 'start' ? null : { skill: key.split('@')[0] as VisionSkill, idx: Number(key.split('@')[1]) });
  cands.forEach((c, i) => {
    const next = new Map<string, St>();
    const put = (key: string, score: number, prevKey: string, label: VisionSkill | typeof NONE) => {
      const cur = next.get(key);
      if (!cur || score > cur.score) next.set(key, { score, back: { prevKey, label } });
    };
    for (const [key, st] of layer) {
      put(key, st.score + emission(evs[i]!, NONE), key, NONE);
      const last = parse(key);
      for (const sk of SKILLS) {
        let step = emission(evs[i]!, sk);
        if (!last) step += sk === 'serve' ? 0 : NO_SERVE_START;
        else if (!allowedAfter(last.skill, cands[last.idx]!.side, sk, c.side)) step += BREAK;
        put(`${sk}@${i}`, st.score + step, key, sk);
      }
    }
    layers.push(next);
    layer = next;
  });
  // Backtrack from the best final state.
  let bestKey = 'start', best = -Infinity;
  for (const [k, st] of layer) if (st.score > best) { best = st.score; bestKey = k; }
  const labels: (VisionSkill | typeof NONE)[] = new Array(cands.length).fill(NONE);
  let key = bestKey;
  for (let i = cands.length - 1; i >= 0; i--) {
    const st = layers[i]!.get(key)!;
    labels[i] = st.back!.label;
    key = st.back!.prevKey;
  }
  const broken = labels.map(() => false);
  let lastI = -1;
  labels.forEach((l, i) => {
    if (l === NONE) return;
    if (lastI < 0) broken[i] = l !== 'serve';
    else broken[i] = !allowedAfter(labels[lastI] as VisionSkill, cands[lastI]!.side, l, cands[i]!.side);
    lastI = i;
  });
  return { labels, broken };
}

/** Would action class `k` at position i also fit between the real actions decoded before and after it? */
function fitsSequence(k: VisionClass, i: number, labels: (VisionSkill | typeof NONE)[], cands: VisionCandidate[]): boolean {
  const skills: VisionSkill[] = k === 'defense' ? ['reception', 'dig'] : [(Object.keys(SKILL_OF) as VisionSkill[]).find((s) => SKILL_OF[s] === k)!];
  let p = i - 1; while (p >= 0 && labels[p] === NONE) p--;
  let n = i + 1; while (n < labels.length && labels[n] === NONE) n++;
  const c = cands[i]!;
  // Nothing before it: any action fits (the video may start mid-rally).
  return skills.some((sk) => (p < 0 || allowedAfter(labels[p] as VisionSkill, cands[p]!.side, sk, c.side))
    && (n >= labels.length || allowedAfter(sk, c.side, labels[n] as VisionSkill, cands[n]!.side)));
}

export function levelOf(conf: number): ConfidenceLevel {
  return conf >= 0.75 ? 'alta' : conf >= 0.5 ? 'media' : 'baja';
}

export function decodeChain(chain: VisionChain, opts: DecodeOptions = DEFAULT_DECODE): DecodedChain {
  const byId = new Map(chain.candidates.map((c) => [c.id, c]));
  const reviews = chain.reviews ?? {};
  const rallies: DecodedChain['rallies'] = [];
  const discarded: DecodedChain['discarded'] = [];
  const out = new Set(chain.outOfPlay ?? []);
  const outOfPlay = chain.candidates.filter((c) => out.has(c.id));
  const groups: VisionRally[] = (chain.rallies?.length ? chain.rallies : [{ startMs: 0, endMs: 0, ids: chain.candidates.map((c) => c.id) }])
    .map((g) => ({ ...g, ids: g.ids.filter((id) => !out.has(id)) }));
  groups.forEach((g, ri) => {
    const inRally = g.ids.map((id) => byId.get(id)).filter((c): c is VisionCandidate => !!c);
    const all = inRally.filter((c) => c.kind !== 'sin-jugador' && c.kind !== 'sin-contacto').sort((a, b) => a.ms - b.ms);
    const noContact = inRally.filter((c) => c.kind === 'sin-contacto').sort((a, b) => a.ms - b.ms);
    // Attack and block are seen at the same instant: the attack comes first.
    for (let i = 0; i + 1 < all.length; i++) {
      const a = all[i]!, b = all[i + 1]!;
      if (b.ms - a.ms <= 150 && a.scores && b.scores && topClass(a.scores as Record<VisionClass, number>) === 'block' && topClass(b.scores as Record<VisionClass, number>) === 'spike') {
        all[i] = b; all[i + 1] = a;
      }
    }
    const mine = all.filter((c) => reviews[c.id]?.decision !== 'discard');
    for (const c of all) if (reviews[c.id]?.decision === 'discard') discarded.push({ candidate: c, byYou: true, reasons: ['Descartada por ti'] });
    const evs = mine.map((c) => evidence(c, reviews[c.id]?.decision));
    const { labels, broken } = decodeRally(mine, evs);
    const actions: DecodedAction[] = [];
    mine.forEach((c, i) => {
      const e = evs[i]!;
      const rv = reviews[c.id]?.decision;
      const raw = c.scores ?? null;
      const top = raw ? topClass(Object.fromEntries(VISION_CLASSES.map((k) => [k, raw[k] ?? 0])) as Record<VisionClass, number>) : null;
      const l = labels[i]!;
      if (l === NONE) {
        // A strong action the rules had to drop is not hidden: it goes to the pending queue as its own best guess.
        const strong = raw && top && (raw[top] ?? 0) * e.presence >= opts.minConf;
        if (!strong || !top) {
          discarded.push({ candidate: c, byYou: false, reasons: ['Evidencia débil: probablemente no es un toque'] });
          return;
        }
      }
      const skill: VisionSkill = l === NONE ? (top === 'defense' ? 'dig' : (Object.keys(SKILL_OF) as VisionSkill[]).find((k) => SKILL_OF[k] === top)!) : l;
      const vc = SKILL_OF[skill];
      const s = e.s;
      const alternatives = VISION_CLASSES.filter((k) => k !== vc).map((k) => ({ visionClass: k, score: Math.round((raw?.[k] ?? 0) * 1000) / 1000 }))
        .sort((a, b) => b.score - a.score);
      const conf = Math.round(Math.min(s[vc], e.presence) * 1000) / 1000;
      const margin = s[vc] - Math.max(0, ...VISION_CLASSES.filter((k) => k !== vc).map((k) => s[k]));
      const reasons: string[] = [];
      const notes: string[] = [];
      let status: DecodedStatus = 'auto';
      if (rv && rv !== 'discard') {
        status = rv === 'confirm' || rv === top ? 'confirmada' : 'corregida';
      } else {
        if (l === NONE) reasons.push('No encaja en la secuencia del rally');
        else if (broken[i]) reasons.push(i === 0 || labels.slice(0, i).every((x) => x === NONE) ? 'El rally no empieza con un saque' : 'No encaja en la secuencia del rally');
        // Measured on your reviews: the threshold from which this kind of action is right 9 times out of 10 replaces
        // the default confidence rules. Without enough reviews, the default rules.
        const cal = calibrationFor(chain.calibration, vc);
        const pct = Math.round(cal.target * 100);
        if (cal.state === 'medida') {
          if (conf < cal.threshold!) reasons.push(`Por debajo de tu umbral medido (${Math.round(cal.threshold! * 100)} %)`);
        } else if (cal.state === 'bajo-objetivo') {
          reasons.push(`${VISION_LABEL[vc]}: en tus revisiones aún no acierta el ${pct} %`);
        } else {
          if (conf < opts.minConf) reasons.push('Confianza baja');
          if (margin < opts.minMargin) reasons.push('Dos acciones con puntuación parecida');
        }
        if (raw && top && top !== vc && l !== NONE) reasons.push(`El motor decía ${VISION_LABEL[top].toLowerCase()}; la secuencia dice ${VISION_SKILL_LABEL[skill].toLowerCase()}`);
        if (c.flags.includes('dos jugadores cerca')) reasons.push('Dos jugadores cerca del balón');
        // Engines that disagree: the rally rules decide; if they also allow another engine's action, it stays open.
        const ops = c.opinions ?? [];
        if (l !== NONE && new Set(ops.map((o) => o.class)).size > 1) {
          const others = [...new Set(ops.map((o) => o.class))].filter((k) => k !== vc);
          const fits = others.filter((k) => fitsSequence(k, i, labels, mine));
          const who = ops.map((o) => `${o.label}: ${VISION_LABEL[o.class].toLowerCase()}`).join(', ');
          if (fits.length) reasons.push(`Motores en desacuerdo (${who}) y la secuencia también permite ${fits.map((k) => VISION_LABEL[k].toLowerCase()).join(' o ')}`);
          else notes.push(`Motores en desacuerdo (${who}): decidió la secuencia del rally`);
        }
        // A dig only an engine without a dig class saw (volleyball_analytics' «receive» is a reception).
        if (skill === 'dig' && Array.isArray(c.digBy) && c.digBy.length === 0) {
          reasons.push(chain.engine.digCovered === false
            ? 'Defensa sin cubrir: el modelo de acciones no tiene clase de defensa («receive» es recepción): confírmala'
            : 'Defensa vista solo por un motor que no detecta defensas: confírmala');
        }
        if (reasons.length) status = 'pendiente';
      }
      actions.push({ id: c.id, ms: c.ms, rally: ri, track: c.track, side: c.side, visionClass: vc, skill, conf: status === 'confirmada' || status === 'corregida' ? 1 : conf,
        calibration: calibrationFor(chain.calibration, vc).state, level: status === 'confirmada' || status === 'corregida' ? 'alta' : levelOf(conf), status, reasons, notes, alternatives, flags: c.flags, candidate: c });
    });
    // Strong detector actions with no ball contact: always shown as pending (or as you reviewed them), never
    // part of the sequence and never automatic.
    for (const c of noContact) {
      const rv = reviews[c.id]?.decision;
      if (rv === 'discard') { discarded.push({ candidate: c, byYou: true, reasons: ['Descartada por ti'] }); continue; }
      const e = evidence(c, rv);
      const raw = c.scores ?? null;
      const top = raw ? topClass(Object.fromEntries(VISION_CLASSES.map((k) => [k, raw[k] ?? 0])) as Record<VisionClass, number>) : 'spike';
      const vc: VisionClass = rv && rv !== 'confirm' ? rv : top;
      const skill: VisionSkill = vc === 'defense' ? 'dig' : (Object.keys(SKILL_OF) as VisionSkill[]).find((k) => SKILL_OF[k] === vc)!;
      const reviewed = !!rv;
      const conf = reviewed ? 1 : Math.round(Math.min(e.s[vc], e.presence) * 1000) / 1000;
      const alternatives = VISION_CLASSES.filter((k) => k !== vc).map((k) => ({ visionClass: k, score: Math.round((raw?.[k] ?? 0) * 1000) / 1000 }))
        .sort((a, b) => b.score - a.score);
      actions.push({ id: c.id, ms: c.ms, rally: ri, track: c.track, side: c.side, visionClass: vc, skill, conf,
        calibration: calibrationFor(chain.calibration, vc).state, level: reviewed ? 'alta' : levelOf(conf), status: reviewed ? (rv === 'confirm' || rv === top ? 'confirmada' : 'corregida') : 'pendiente',
        reasons: reviewed ? [] : ['Posible acción sin contacto con el balón'], notes: [], alternatives, flags: c.flags, candidate: c });
    }
    actions.sort((a, b) => a.ms - b.ms);
    rallies.push({ index: ri, startMs: g.startMs, endMs: g.endMs, serviceMs: g.serviceMs ?? null, flags: g.flags ?? [], actions });
  });
  const actions = rallies.flatMap((r) => r.actions);
  const byClass = Object.fromEntries(VISION_CLASSES.map((k) => [k, 0])) as Record<VisionClass, number>;
  const bySkill = Object.fromEntries(SKILLS.map((k) => [k, 0])) as Record<VisionSkill, number>;
  const levels: Record<ConfidenceLevel, number> = { alta: 0, media: 0, baja: 0 };
  for (const a of actions) { byClass[a.visionClass]++; bySkill[a.skill]++; levels[a.level]++; }
  return {
    rallies, actions, pending: actions.filter((a) => a.status === 'pendiente'), discarded, outOfPlay,
    summary: {
      actions: actions.length, auto: actions.filter((a) => a.status === 'auto').length, pending: actions.filter((a) => a.status === 'pendiente').length,
      confirmed: actions.filter((a) => a.status === 'confirmada').length, corrected: actions.filter((a) => a.status === 'corregida').length,
      discarded: discarded.length, outOfPlay: outOfPlay.length, byClass, bySkill, levels,
    },
  };
}

/** The review decision that means «correct, it is what the app says» for a decoded action. «confirm» fixes the
 * engine's own top action; when the rally rules changed it (e.g. the engine said set, the sequence says attack),
 * the action itself is sent so that confirming keeps what you saw. */
export function confirmDecision(a: DecodedAction): ReviewDecision {
  const raw = a.candidate.scores;
  if (!raw) return a.visionClass;
  const top = topClass(Object.fromEntries(VISION_CLASSES.map((k) => [k, raw[k] ?? 0])) as Record<VisionClass, number>);
  return top === a.visionClass ? 'confirm' : a.visionClass;
}

/** What the app predicted before you looked (kept with your review for the calibration), or null when the action
 * is already reviewed or is a «sin contacto» one (always pending, never automatic). */
export function predictionOf(a: DecodedAction): { cls: VisionClass; conf: number } | null {
  if (a.status !== 'auto' && a.status !== 'pendiente') return null;
  if (a.candidate.kind === 'sin-contacto') return null;
  return { cls: a.visionClass, conf: a.conf };
}

export interface ReviewItem { id: string; control: boolean }
/** «Revisión rápida»: what to look at on this video, in video order. Every pending action, plus a few automatic
 * ones as a control — up to 3 per action not measured yet (so it gets its 10 reviews sooner) and 1 per measured
 * action with 5 or more automatic ones (so the 90 % of what is automatic keeps being checked); at most `maxControl`. */
export function reviewQueue(d: DecodedChain, cal: VisionCalibration | null | undefined, maxControl = 6): ReviewItem[] {
  const items: ReviewItem[] = d.pending.map((a) => ({ id: a.id, control: false }));
  const control: ReviewItem[] = [];
  for (const k of VISION_CLASSES) {
    const autos = d.actions.filter((a) => a.status === 'auto' && a.visionClass === k);
    const c = calibrationFor(cal, k);
    const missing = cal?.perClass?.[k]?.missing ?? cal?.minSamples ?? 10;
    const n = c.state === 'sin-medir' ? Math.min(3, Math.max(1, missing)) : c.state === 'medida' && autos.length >= 5 ? 1 : 0;
    // Evenly spaced over the video, not the first ones.
    for (let i = 0; i < Math.min(n, autos.length); i++) control.push({ id: autos[Math.floor(((i + 0.5) * autos.length) / Math.min(n, autos.length))]!.id, control: true });
  }
  items.push(...control.slice(0, maxControl));
  const ms = new Map(d.actions.map((a) => [a.id, a.ms]));
  return items.sort((x, y) => (ms.get(x.id) ?? 0) - (ms.get(y.id) ?? 0));
}
