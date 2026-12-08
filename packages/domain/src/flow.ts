import type { CodingDictionary } from './dictionary.js';
import { other, type MatchState, type Side } from './match.js';

/**
 * What the controller should ask for next, derived only from the recorded events (so every device
 * agrees and undo/void just works). `skills` are the only actions offered; `evaluations` (per skill)
 * restricts the results when the previous contact determines them.
 */
export interface Expectation {
  side: Side;
  skills: string[];
  evaluations?: Record<string, string[]>;
  /** The rally already ended: this records the other half (e.g. the reception error of an ace). */
  mirror: boolean;
  reason: string;
}

/** Reception results allowed after each serve result. */
const RECEPTION_AFTER_SERVE: Record<string, string[]> = {
  ace: ['error'],
  positive: ['negative', 'positive'],
  neutral: ['perfect', 'positive', 'negative'],
};

/**
 * After an action that keeps the rally going, who plays next and with what. This is the rally grammar: the live
 * controller uses it to offer the next action, and the vision decoder (vision.ts) uses it to judge a sequence.
 */
export function continuation(skill: string, evaluation: string, side: Side): { side: Side; skills: string[] } {
  const same = side, opp = other(side);
  switch (skill) {
    case 'serve': return { side: opp, skills: ['reception'] };
    case 'reception': return { side: same, skills: ['set', 'attack', 'freeball', 'fault'] };
    case 'set': return { side: same, skills: ['attack', 'freeball', 'fault'] };
    case 'attack': return { side: opp, skills: ['block', 'dig', 'fault'] };
    case 'block': return { side: same, skills: ['dig', 'set', 'attack', 'freeball', 'fault'] };
    case 'dig': return { side: same, skills: ['set', 'attack', 'freeball', 'fault'] };
    case 'freeball': return { side: opp, skills: ['dig', 'reception', 'set', 'attack', 'fault'] };
    default: return { side: evaluation === 'error' ? opp : same, skills: ['set', 'attack', 'dig', 'freeball', 'fault'] };
  }
}

export function expectedNext(state: MatchState, dict: CodingDictionary): Expectation | null {
  if (state.phase !== 'in_set') return null;
  const set = state.sets[state.sets.length - 1];
  if (!set) return null;
  const has = (k: string) => dict.skills.some((s) => s.key === k);
  const keep = (e: Expectation): Expectation => ({ ...e, skills: e.skills.filter(has) });
  const byId = new Map(state.actions.map((a) => [a.id, a]));
  const rally = [...state.rallies].reverse().find((r) => r.setNumber === set.number);
  const serve = (): Expectation => keep({ side: set.servingSide, skills: ['serve'], mirror: false, reason: 'Saque' });

  if (!rally) return serve();
  const last = rally.actionIds.map((id) => byId.get(id)).filter((a) => a && !a.mirror).pop();

  if (rally.winner) {
    // Ended by an action that has a counterpart on the other side → ask for that half first.
    const ending = rally.endingActionId ? byId.get(rally.endingActionId) : undefined;
    if (ending && !rally.mirrorAttached) {
      for (const m of dict.mirrors) {
        const hit = m.a.skill === ending.skill && m.a.evaluation === ending.evaluation ? m.b
          : m.b.skill === ending.skill && m.b.evaluation === ending.evaluation ? m.a : null;
        if (hit && has(hit.skill)) {
          return { side: other(ending.side), skills: [hit.skill], evaluations: { [hit.skill]: [hit.evaluation] }, mirror: true,
            reason: `${hit.skill === 'reception' ? 'Recepción del ace' : 'Complemento de la acción anterior'}` };
        }
      }
    }
    return serve();
  }
  if (!last) return serve();
  const next = continuation(last.skill, last.evaluation, last.side);
  const e: Expectation = { ...next, mirror: false, reason: 'Sigue el rally' };
  if (last.skill === 'serve') {
    e.reason = 'Recepción del saque';
    e.evaluations = { reception: RECEPTION_AFTER_SERVE[last.evaluation] ?? dict.skills.find((s) => s.key === 'reception')?.evaluations.map((x) => x.code).filter((c) => c !== 'error') ?? [] };
  }
  return keep(e);
}
