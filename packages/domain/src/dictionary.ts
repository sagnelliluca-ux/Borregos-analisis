/**
 * Configurable coding dictionary.
 *
 * Everything the scout can record — skills, the results available for each skill,
 * which results end the rally and for whom, which optional details to ask for,
 * and which results count towards which statistic — lives in this data structure,
 * not in code. A match pins the dictionary version it was scouted with.
 */

export type Outcome =
  | 'point'     // the acting team wins the rally
  | 'error'     // the opponent wins the rally
  | 'continue'; // the rally goes on

export type Tone = 'great' | 'good' | 'neutral' | 'poor' | 'bad';

/** Statistic tags an evaluation contributes to (used by the stats engine). */
export type StatTag =
  | 'kill' | 'attack_error' | 'blocked'
  | 'ace' | 'serve_error'
  | 'rec_perfect' | 'rec_positive' | 'rec_error'
  | 'block_point' | 'block_touch' | 'block_error'
  | 'dig_positive' | 'dig_error'
  | 'set_error'
  | 'fault';

export interface EvaluationDef {
  code: string;
  label: string;
  short: string;
  outcome: Outcome;
  tone: Tone;
  tags?: StatTag[];
}

export type ExtraKey = 'startZone' | 'endZone' | 'type' | 'blockers';

export interface SkillDef {
  key: string;
  label: string;
  short: string;
  evaluations: EvaluationDef[];
  /** Optional details that may be asked after the result (each device decides whether to ask). */
  extras: ExtraKey[];
  types?: { code: string; label: string }[];
  /** Skills recorded by "team" without a player (e.g. a generic fault) are allowed. */
  allowTeam?: boolean;
}

/**
 * Two actions that describe the SAME rally ending from both sides
 * (e.g. an ace and the reception error it caused). When both teams are scouted,
 * the second one is attached to the already-closed rally instead of
 * starting a new rally and awarding a second point.
 */
export interface MirrorPair {
  a: { skill: string; evaluation: string };
  b: { skill: string; evaluation: string };
}

export interface CodingDictionary {
  id: string;
  name: string;
  version: number;
  skills: SkillDef[];
  mirrors: MirrorPair[];
}

export const DEFAULT_DICTIONARY: CodingDictionary = {
  id: 'volleyscope-standard-es',
  name: 'VolleyScope estándar (ES)',
  version: 1,
  skills: [
    {
      key: 'serve', label: 'Saque', short: 'S',
      extras: ['type', 'startZone', 'endZone'],
      types: [{ code: 'float', label: 'Flotante' }, { code: 'jump', label: 'En suspensión' }, { code: 'jump_float', label: 'Flotante en salto' }],
      evaluations: [
        { code: 'ace', label: 'Ace', short: 'Ace', outcome: 'point', tone: 'great', tags: ['ace'] },
        { code: 'positive', label: 'Saque positivo', short: 'Pos', outcome: 'continue', tone: 'good' },
        { code: 'neutral', label: 'Permite organizar', short: 'Neu', outcome: 'continue', tone: 'neutral' },
        { code: 'error', label: 'Error de saque', short: 'Err', outcome: 'error', tone: 'bad', tags: ['serve_error'] },
      ],
    },
    {
      key: 'reception', label: 'Recepción', short: 'R',
      extras: ['endZone'],
      evaluations: [
        { code: 'perfect', label: 'Perfecta', short: 'Perf', outcome: 'continue', tone: 'great', tags: ['rec_perfect', 'rec_positive'] },
        { code: 'positive', label: 'Positiva', short: 'Pos', outcome: 'continue', tone: 'good', tags: ['rec_positive'] },
        { code: 'negative', label: 'Negativa', short: 'Neg', outcome: 'continue', tone: 'poor' },
        { code: 'error', label: 'Error', short: 'Err', outcome: 'error', tone: 'bad', tags: ['rec_error'] },
      ],
    },
    {
      key: 'set', label: 'Colocación', short: 'C',
      extras: ['type'],
      types: [{ code: 'high', label: 'Alta' }, { code: 'quick', label: 'Rápida' }, { code: 'back', label: 'Atrás' }, { code: 'pipe', label: 'Zaguero' }],
      evaluations: [
        { code: 'perfect', label: 'Perfecta', short: 'Perf', outcome: 'continue', tone: 'great' },
        { code: 'positive', label: 'Positiva', short: 'Pos', outcome: 'continue', tone: 'good' },
        { code: 'imperfect', label: 'Imperfecta', short: 'Imp', outcome: 'continue', tone: 'poor' },
        { code: 'error', label: 'Error', short: 'Err', outcome: 'error', tone: 'bad', tags: ['set_error'] },
      ],
    },
    {
      key: 'attack', label: 'Ataque', short: 'A',
      extras: ['type', 'startZone', 'endZone', 'blockers'],
      types: [{ code: 'spike', label: 'Remate' }, { code: 'tip', label: 'Finta' }, { code: 'roll', label: 'Colocada' }, { code: 'quick', label: 'Rápido' }],
      evaluations: [
        { code: 'kill', label: 'Punto directo', short: 'Pto', outcome: 'point', tone: 'great', tags: ['kill'] },
        { code: 'positive', label: 'Ataque positivo', short: 'Pos', outcome: 'continue', tone: 'good' },
        { code: 'dug', label: 'Defendido', short: 'Def', outcome: 'continue', tone: 'neutral' },
        { code: 'blocked', label: 'Bloqueado', short: 'Blq', outcome: 'error', tone: 'bad', tags: ['blocked'] },
        { code: 'error', label: 'Error', short: 'Err', outcome: 'error', tone: 'bad', tags: ['attack_error'] },
      ],
    },
    {
      key: 'block', label: 'Bloqueo', short: 'B',
      extras: ['startZone'],
      evaluations: [
        { code: 'point', label: 'Punto directo', short: 'Pto', outcome: 'point', tone: 'great', tags: ['block_point'] },
        { code: 'touch', label: 'Toque de bloqueo', short: 'Toq', outcome: 'continue', tone: 'good', tags: ['block_touch'] },
        { code: 'cover', label: 'Permite defender', short: 'Def', outcome: 'continue', tone: 'neutral' },
        { code: 'error', label: 'Error', short: 'Err', outcome: 'error', tone: 'bad', tags: ['block_error'] },
      ],
    },
    {
      key: 'dig', label: 'Defensa', short: 'D',
      extras: ['startZone'],
      evaluations: [
        { code: 'perfect', label: 'Defensa perfecta', short: 'Perf', outcome: 'continue', tone: 'great', tags: ['dig_positive'] },
        { code: 'positive', label: 'Defensa positiva', short: 'Pos', outcome: 'continue', tone: 'good', tags: ['dig_positive'] },
        { code: 'negative', label: 'Defensa negativa', short: 'Neg', outcome: 'continue', tone: 'poor' },
        { code: 'error', label: 'Error', short: 'Err', outcome: 'error', tone: 'bad', tags: ['dig_error'] },
      ],
    },
    {
      key: 'freeball', label: 'Free ball', short: 'F',
      extras: [],
      evaluations: [
        { code: 'good', label: 'Buena', short: 'Buena', outcome: 'continue', tone: 'good' },
        { code: 'poor', label: 'Mala', short: 'Mala', outcome: 'continue', tone: 'poor' },
        { code: 'error', label: 'Error', short: 'Err', outcome: 'error', tone: 'bad' },
      ],
    },
    {
      key: 'fault', label: 'Error', short: 'E', allowTeam: true,
      extras: [],
      evaluations: [
        { code: 'net', label: 'Toque de red', short: 'Red', outcome: 'error', tone: 'bad', tags: ['fault'] },
        { code: 'line', label: 'Invasión', short: 'Inv', outcome: 'error', tone: 'bad', tags: ['fault'] },
        { code: 'handling', label: 'Doble / retención', short: 'Dbl', outcome: 'error', tone: 'bad', tags: ['fault'] },
        { code: 'rotation', label: 'Falta de rotación', short: 'Rot', outcome: 'error', tone: 'bad', tags: ['fault'] },
        { code: 'other', label: 'Otro error', short: 'Otro', outcome: 'error', tone: 'bad', tags: ['fault'] },
      ],
    },
  ],
  mirrors: [
    { a: { skill: 'serve', evaluation: 'ace' }, b: { skill: 'reception', evaluation: 'error' } },
    { a: { skill: 'attack', evaluation: 'blocked' }, b: { skill: 'block', evaluation: 'point' } },
  ],
};

export function findSkill(d: CodingDictionary, skill: string): SkillDef | undefined {
  return d.skills.find((s) => s.key === skill);
}

/**
 * «Sin calificar»: an action whose quality nobody judged (accepted from the video detection without a rating). Valid
 * for every skill of any dictionary, it continues the rally, has no statistic tags, and the stats engine keeps it out
 * of attempts and percentages (it is counted apart). It is not offered on the live controller.
 */
export const UNRATED = 'sin-calificar';
export const UNRATED_DEF: EvaluationDef = { code: UNRATED, label: 'Sin calificar', short: 'S/C', outcome: 'continue', tone: 'neutral' };

export function findEvaluation(d: CodingDictionary, skill: string, evaluation: string): EvaluationDef | undefined {
  const s = findSkill(d, skill);
  return s?.evaluations.find((e) => e.code === evaluation) ?? (s && evaluation === UNRATED ? UNRATED_DEF : undefined);
}

export function isMirror(d: CodingDictionary, x: { skill: string; evaluation: string }, y: { skill: string; evaluation: string }): boolean {
  const eq = (p: { skill: string; evaluation: string }, q: { skill: string; evaluation: string }) => p.skill === q.skill && p.evaluation === q.evaluation;
  return d.mirrors.some((m) => (eq(m.a, x) && eq(m.b, y)) || (eq(m.b, x) && eq(m.a, y)));
}

/** Structural validation for user-supplied dictionaries. Returns a list of problems (empty = valid). */
export function validateDictionary(d: CodingDictionary): string[] {
  const problems: string[] = [];
  const keys = new Set<string>();
  if (!d.skills?.length) problems.push('Dictionary has no skills');
  for (const s of d.skills ?? []) {
    if (keys.has(s.key)) problems.push(`Duplicate skill ${s.key}`);
    keys.add(s.key);
    if (!s.evaluations.length) problems.push(`Skill ${s.key} has no evaluations`);
    const codes = new Set<string>();
    for (const e of s.evaluations) {
      if (codes.has(e.code)) problems.push(`Duplicate evaluation ${s.key}.${e.code}`);
      codes.add(e.code);
      if (!['point', 'error', 'continue'].includes(e.outcome)) problems.push(`Invalid outcome on ${s.key}.${e.code}`);
    }
  }
  for (const m of d.mirrors ?? []) {
    for (const side of [m.a, m.b]) {
      if (!findEvaluation(d, side.skill, side.evaluation)) problems.push(`Mirror references unknown ${side.skill}.${side.evaluation}`);
    }
    const ea = findEvaluation(d, m.a.skill, m.a.evaluation);
    const eb = findEvaluation(d, m.b.skill, m.b.evaluation);
    // A mirror must describe one rally ending: one side wins (point), the other loses (error).
    if (ea && eb && !((ea.outcome === 'point' && eb.outcome === 'error') || (ea.outcome === 'error' && eb.outcome === 'point'))) {
      problems.push(`Mirror ${m.a.skill}.${m.a.evaluation} ↔ ${m.b.skill}.${m.b.evaluation} must pair a point with an error`);
    }
  }
  return problems;
}
