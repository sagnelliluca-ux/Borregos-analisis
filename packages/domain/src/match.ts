/**
 * Match reducer: a pure function from the ordered operation log to the match state.
 *
 * Nothing here is stored as input except operations. Score, rallies, serving team,
 * rotations and set/match results are always recomputed by replaying the log, so the
 * scoreboard cannot disagree with the rallies, and corrections (void / amend) update
 * everything that depends on them. The same code runs on every device and the server.
 */
import { rotate, type Lineup, type Slot, SLOTS } from './lineup.js';
import { findEvaluation, isMirror, type CodingDictionary, type Outcome } from './dictionary.js';

export type Side = 'H' | 'A';
export const other = (s: Side): Side => (s === 'H' ? 'A' : 'H');

export interface MatchRules {
  bestOf: 1 | 3 | 5;
  setPoints: number;
  tiebreakPoints: number;
}

export interface SideLineup {
  slots: Partial<Record<Slot, string>>;
  liberos: string[];
  setterId?: string | null;
}

export interface ActionExtras {
  startZone?: number | null;
  endZone?: number | null;
  type?: string | null;
  blockers?: number | null;
  note?: string | null;
}

export type OpPayload =
  | { type: 'set.start'; firstServe: Side; lineups: { H: SideLineup | null; A: SideLineup | null } }
  | { type: 'action'; side: Side; playerId: string | null; skill: string; evaluation: string; extras?: ActionExtras }
  | { type: 'point'; side: Side; reason?: string }
  | { type: 'substitution'; side: Side; outId: string; inId: string }
  | { type: 'void'; targetId: string }
  | { type: 'amend'; targetId: string; changes: { playerId?: string | null; evaluation?: string; extras?: ActionExtras } };

export type OpType = OpPayload['type'];
export const OP_TYPES: OpType[] = ['set.start', 'action', 'point', 'substitution', 'void', 'amend'];

export interface MatchOp {
  /** Globally unique, generated on the device that created it. */
  id: string;
  deviceId: string;
  /** Monotonic per-device counter: (deviceId, deviceSeq) is unique too. */
  deviceSeq: number;
  /** ISO timestamp on the creating device. */
  createdAt: string;
  /** Assigned by the server on receipt; null while still pending on a device. */
  serverSeq?: number | null;
  payload: OpPayload;
}

export interface ActionRecord {
  id: string;
  rallyId: string;
  setNumber: number;
  side: Side;
  playerId: string | null;
  skill: string;
  evaluation: string;
  outcome: Outcome;
  extras: ActionExtras;
  rotation: number;
  servingSide: Side;
  scoreBefore: { H: number; A: number };
  createdAt: string;
  deviceId: string;
  pending: boolean;
  /** Recorded as the other half of an already-ended rally (e.g. reception error after an ace). */
  mirror: boolean;
  amended: boolean;
}

export interface RallyRecord {
  id: string;
  setNumber: number;
  number: number;
  servingSide: Side;
  rotation: { H: number; A: number };
  scoreBefore: { H: number; A: number };
  winner: Side | null;
  actionIds: string[];
  /** The action that ended the rally, or null if ended by a manual point. */
  endingActionId: string | null;
  mirrorAttached: boolean;
}

export interface SetState {
  number: number;
  firstServe: Side;
  score: { H: number; A: number };
  winner: Side | null;
  servingSide: Side;
  lineups: { H: SideLineup | null; A: SideLineup | null };
  rotations: { H: number; A: number };
}

export type MatchPhase = 'not_started' | 'in_set' | 'between_sets' | 'finished';

export interface OpIssue {
  opId: string;
  message: string;
}

export interface MatchState {
  rules: MatchRules;
  phase: MatchPhase;
  sets: SetState[];
  setsWon: { H: number; A: number };
  rallies: RallyRecord[];
  actions: ActionRecord[];
  /** Ops that could not be applied (kept in the log, ignored by the state). */
  rejected: OpIssue[];
  /** Applied, but suspicious (e.g. the same action recorded by two devices). */
  warnings: OpIssue[];
  voided: string[];
}

const DUPLICATE_WINDOW_MS = 6000;

/** Canonical order: server-confirmed ops by server sequence, then pending ops by creation. */
export function orderOps(ops: MatchOp[]): MatchOp[] {
  const confirmed = ops.filter((o) => o.serverSeq != null).sort((a, b) => a.serverSeq! - b.serverSeq!);
  const pending = ops
    .filter((o) => o.serverSeq == null)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.deviceSeq - b.deviceSeq || a.id.localeCompare(b.id));
  return [...confirmed, ...pending];
}

export function setTarget(rules: MatchRules, setNumber: number): number {
  return setNumber === rules.bestOf ? rules.tiebreakPoints : rules.setPoints;
}

/** Rotation number of a side. With a known setter: the slot the setter stands in (P1..P6). */
export function rotationOf(set: SetState, side: Side): number {
  const l = set.lineups[side];
  if (l?.setterId) {
    for (const s of SLOTS) if (l.slots[s] === l.setterId) return s;
  }
  // Unknown setter: follow the same 1 → 6 → 5 → … sequence from the starting rotation.
  return ((((0 - set.rotations[side]) % 6) + 6) % 6) + 1;
}

function isFull(slots: Partial<Record<Slot, string>>): slots is Lineup {
  return SLOTS.every((s) => !!slots[s]);
}

export function replay(allOps: MatchOp[], dict: CodingDictionary, rules: MatchRules): MatchState {
  const ops = orderOps(dedupeById(allOps));
  const state: MatchState = {
    rules, phase: 'not_started', sets: [], setsWon: { H: 0, A: 0 },
    rallies: [], actions: [], rejected: [], warnings: [], voided: [],
  };
  const byId = new Map(ops.map((o) => [o.id, o]));

  // Pass 1: corrections. A void removes its target; amends are merged in log order.
  const voided = new Set<string>();
  for (const op of ops) {
    if (op.payload.type !== 'void') continue;
    const target = byId.get(op.payload.targetId);
    if (!target) state.rejected.push({ opId: op.id, message: 'La anulación hace referencia a un evento desconocido' });
    else if (target.payload.type === 'void') state.rejected.push({ opId: op.id, message: 'Una anulación no se puede anular' });
    else voided.add(target.id);
  }
  const amends = new Map<string, Extract<OpPayload, { type: 'amend' }>['changes']>();
  for (const op of ops) {
    if (op.payload.type !== 'amend' || voided.has(op.id)) continue;
    const target = byId.get(op.payload.targetId);
    if (!target || target.payload.type !== 'action') {
      state.rejected.push({ opId: op.id, message: 'La corrección debe aplicarse a una acción' });
      continue;
    }
    const prev = amends.get(target.id) ?? {};
    amends.set(target.id, { ...prev, ...op.payload.changes, extras: { ...prev.extras, ...op.payload.changes.extras } });
  }
  state.voided = [...voided];

  // Pass 2: replay.
  const actionsById = new Map<string, ActionRecord>();
  let openRally: RallyRecord | null = null;
  const cur = () => state.sets[state.sets.length - 1] ?? null;
  const reject = (op: MatchOp, message: string) => state.rejected.push({ opId: op.id, message });

  const newRally = (id: string, set: SetState): RallyRecord => {
    const r: RallyRecord = {
      id, setNumber: set.number, number: state.rallies.filter((x) => x.setNumber === set.number).length + 1,
      servingSide: set.servingSide, rotation: { H: rotationOf(set, 'H'), A: rotationOf(set, 'A') },
      scoreBefore: { ...set.score }, winner: null, actionIds: [], endingActionId: null, mirrorAttached: false,
    };
    state.rallies.push(r);
    return r;
  };

  const endRally = (rally: RallyRecord, set: SetState, winner: Side) => {
    rally.winner = winner;
    set.score[winner]++;
    if (winner !== set.servingSide) {
      // Side-out: the receiving team wins the serve and rotates.
      set.rotations[winner]++;
      const l = set.lineups[winner];
      if (l && isFull(l.slots)) l.slots = rotate(l.slots);
      set.servingSide = winner;
    }
    const target = setTarget(rules, set.number);
    if (set.score[winner] >= target && set.score[winner] - set.score[other(winner)] >= 2) {
      set.winner = winner;
      state.setsWon[winner]++;
      state.phase = state.setsWon[winner] >= Math.ceil(rules.bestOf / 2) ? 'finished' : 'between_sets';
    }
    openRally = null;
  };

  for (const op of ops) {
    if (voided.has(op.id)) continue;
    const p = op.payload;
    switch (p.type) {
      case 'void':
      case 'amend':
        break;

      case 'set.start': {
        if (state.phase === 'in_set') { reject(op, 'Ya hay un set en juego'); break; }
        if (state.phase === 'finished') { reject(op, 'El partido ya terminó'); break; }
        if (p.firstServe !== 'H' && p.firstServe !== 'A') { reject(op, 'Equipo al saque no válido'); break; }
        const clone = (l: SideLineup | null): SideLineup | null =>
          l ? { slots: { ...l.slots }, liberos: [...(l.liberos ?? [])], setterId: l.setterId ?? null } : null;
        state.sets.push({
          number: state.sets.length + 1, firstServe: p.firstServe, score: { H: 0, A: 0 }, winner: null,
          servingSide: p.firstServe, lineups: { H: clone(p.lineups?.H ?? null), A: clone(p.lineups?.A ?? null) }, rotations: { H: 0, A: 0 },
        });
        state.phase = 'in_set';
        openRally = null;
        break;
      }

      case 'action': {
        const ch = amends.get(op.id);
        const a = {
          side: p.side, skill: p.skill,
          playerId: ch && 'playerId' in ch ? ch.playerId ?? null : p.playerId,
          evaluation: ch?.evaluation ?? p.evaluation,
          extras: { ...(p.extras ?? {}), ...(ch?.extras ?? {}) },
        };
        if (a.side !== 'H' && a.side !== 'A') { reject(op, 'Equipo no válido'); break; }
        const ev = findEvaluation(dict, a.skill, a.evaluation);
        if (!ev) { reject(op, `Resultado desconocido ${a.skill}.${a.evaluation}`); break; }
        const set = cur();
        if (!set) { reject(op, 'No se ha iniciado ningún set'); break; }

        // The other half of the rally that just ended (e.g. block point after "attack blocked").
        const last = state.rallies[state.rallies.length - 1];
        if (!openRally && last && last.setNumber === set.number && !last.mirrorAttached && last.endingActionId) {
          const ending = actionsById.get(last.endingActionId)!;
          if (ending.side !== a.side && isMirror(dict, ending, a)) {
            const rec = makeAction(op, a, ev.outcome, last, set, true, !!ch);
            rec.rotation = last.rotation[a.side];
            rec.scoreBefore = { ...last.scoreBefore };
            rec.servingSide = last.servingSide;
            last.actionIds.push(op.id);
            last.mirrorAttached = true;
            state.actions.push(rec);
            actionsById.set(op.id, rec);
            break;
          }
        }
        if (state.phase !== 'in_set') { reject(op, state.phase === 'finished' ? 'El partido ya terminó' : 'El set terminó: inicia el siguiente'); break; }

        const rally = openRally ?? (openRally = newRally(op.id, set));
        const rec = makeAction(op, a, ev.outcome, rally, set, false, !!ch);
        const dup = rally.actionIds
          .map((id) => actionsById.get(id)!)
          .find((x) => x.deviceId !== rec.deviceId && x.side === rec.side && x.playerId === rec.playerId && x.skill === rec.skill
            && x.evaluation === rec.evaluation && Math.abs(Date.parse(x.createdAt) - Date.parse(rec.createdAt)) < DUPLICATE_WINDOW_MS);
        if (dup) state.warnings.push({ opId: op.id, message: 'Posible duplicado: la misma acción se registró desde otro dispositivo' });
        rally.actionIds.push(op.id);
        state.actions.push(rec);
        actionsById.set(op.id, rec);
        if (ev.outcome !== 'continue') {
          rally.endingActionId = op.id;
          endRally(rally, set, ev.outcome === 'point' ? a.side : other(a.side));
        }
        break;
      }

      case 'point': {
        const set = cur();
        if (state.phase !== 'in_set' || !set) { reject(op, 'No hay ningún set en juego'); break; }
        if (p.side !== 'H' && p.side !== 'A') { reject(op, 'Equipo no válido'); break; }
        const rally = openRally ?? newRally(op.id, set);
        endRally(rally, set, p.side);
        break;
      }

      case 'substitution': {
        const set = cur();
        if (state.phase !== 'in_set' || !set) { reject(op, 'No hay ningún set en juego'); break; }
        const l = set.lineups[p.side];
        if (!l) { reject(op, 'No hay alineación registrada para este equipo'); break; }
        const slot = SLOTS.find((s) => l.slots[s] === p.outId);
        if (!slot) { reject(op, 'El jugador que sale no está en pista'); break; }
        if (SLOTS.some((s) => l.slots[s] === p.inId)) { reject(op, 'El jugador que entra ya está en pista'); break; }
        l.slots = { ...l.slots, [slot]: p.inId };
        if (l.setterId === p.outId) l.setterId = p.inId;
        break;
      }

      default:
        reject(op, `Operación desconocida ${(p as { type: string }).type}`);
    }
  }
  return state;

  function makeAction(op: MatchOp, a: { side: Side; playerId: string | null; skill: string; evaluation: string; extras: ActionExtras },
    outcome: Outcome, rally: RallyRecord, set: SetState, mirror: boolean, amended: boolean): ActionRecord {
    return {
      id: op.id, rallyId: rally.id, setNumber: set.number, side: a.side, playerId: a.playerId, skill: a.skill,
      evaluation: a.evaluation, outcome, extras: a.extras, rotation: rotationOf(set, a.side), servingSide: set.servingSide,
      scoreBefore: { ...set.score }, createdAt: op.createdAt, deviceId: op.deviceId, pending: op.serverSeq == null, mirror, amended,
    };
  }
}

function dedupeById(ops: MatchOp[]): MatchOp[] {
  const m = new Map<string, MatchOp>();
  for (const o of ops) {
    const prev = m.get(o.id);
    // Prefer the server-confirmed copy of an op.
    if (!prev || (prev.serverSeq == null && o.serverSeq != null)) m.set(o.id, o);
  }
  return [...m.values()];
}

/** Players currently on court for a side (empty if no lineup recorded). */
export function onCourt(state: MatchState, side: Side): string[] {
  const set = state.sets[state.sets.length - 1];
  const l = set?.lineups[side];
  if (!l) return [];
  return SLOTS.map((s) => l.slots[s]).filter((x): x is string => !!x);
}
