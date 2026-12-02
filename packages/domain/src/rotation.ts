/**
 * Volleyball rules engine — rotation (FIVB Official Volleyball Rules 2025-2028, rules 7.3–7.6 and 19).
 *
 * This is the ONLY place where court numbering, diagonals, clockwise rotation, 5-1 role placement,
 * the server, libero replacement and the positional fault check are defined. The match reducer and
 * every screen call these functions; no component computes rotations on its own.
 *
 * Two separate concepts, never mixed:
 *  - ROTATIONAL lineup: who holds each rotational position P1..P6 (service order). Changes only by
 *    rotation (side-out) and by official substitutions. The libero never owns a rotational position.
 *  - TACTICAL positioning: where players actually stand/move (switching, reception formations, defence).
 *    Free after the service hit; only constrained at the instant of the serve (receiving team order).
 */

/** Rotational positions. Seen from the team's own side with the net at the top:
 *   front row (net):   P4 P3 P2
 *   back row (end):    P5 P6 P1      P1 = back right = server. */
export const SLOTS = [1, 2, 3, 4, 5, 6] as const;
export type Slot = (typeof SLOTS)[number];
export const FRONT_ROW: readonly Slot[] = [4, 3, 2];
export const BACK_ROW: readonly Slot[] = [5, 6, 1];
/** Display grid, row by row, exactly as drawn: net on top. */
export const COURT_GRID: readonly (readonly Slot[])[] = [FRONT_ROW, BACK_ROW];

export const isFrontRow = (s: Slot): boolean => s === 2 || s === 3 || s === 4;
export const isBackRow = (s: Slot): boolean => !isFrontRow(s);

/** The three diagonals: P1↔P4, P2↔P5, P3↔P6. */
export const DIAGONAL_PAIRS: readonly (readonly [Slot, Slot])[] = [[1, 4], [2, 5], [3, 6]];
export function diagonalOf(s: Slot): Slot {
  return (((s + 2) % 6) + 1) as Slot;
}
export function diagonalPair(s: Slot): readonly [Slot, Slot] {
  return DIAGONAL_PAIRS.find((p) => p.includes(s))!;
}

/**
 * One clockwise rotation (rule 7.6.2): P2→P1, P1→P6, P6→P5, P5→P4, P4→P3, P3→P2.
 * The new P1 (who was in P2) is the next server.
 */
export function rotateClockwise<T>(l: Record<Slot, T>): Record<Slot, T> {
  return { 1: l[2], 2: l[3], 3: l[4], 4: l[5], 5: l[6], 6: l[1] };
}
export function rotateTimes<T>(l: Record<Slot, T>, n: number): Record<Slot, T> {
  let r = l;
  for (let i = 0; i < ((n % 6) + 6) % 6; i++) r = rotateClockwise(r);
  return r;
}
/** Rotational position a player holds, or null. */
export function slotOf(slots: Partial<Record<Slot, string>>, playerId: string | null | undefined): Slot | null {
  if (!playerId) return null;
  return SLOTS.find((s) => slots[s] === playerId) ?? null;
}

// ───────── Roles (tactical function inside the lineup, not the court position) ─────────
export type LineupRole = 'S' | 'OPP' | 'OH1' | 'OH2' | 'MB1' | 'MB2';
export type LineupSystem = '5-1' | 'custom';
export const ROLES: readonly LineupRole[] = ['S', 'OPP', 'OH1', 'OH2', 'MB1', 'MB2'];
export const ROLE_LABEL: Record<LineupRole, string> = {
  S: 'Colocador', OPP: 'Opuesto', OH1: 'Receptor 1', OH2: 'Receptor 2', MB1: 'Central 1', MB2: 'Central 2',
};
export const ROLE_SHORT: Record<LineupRole, string> = { S: 'C', OPP: 'O', OH1: 'R1', OH2: 'R2', MB1: 'C1', MB2: 'C2' };

export interface RotationalLineup {
  /** Rotational position → player. */
  slots: Partial<Record<Slot, string>>;
  /** Player → role in this lineup (optional for teams scouted without roles). */
  roles?: Record<string, LineupRole>;
  system?: LineupSystem;
}

/** The two diagonals left once the setter's diagonal is taken, in clockwise service order after the setter. */
export function remainingPairs(setterSlot: Slot): [readonly [Slot, Slot], readonly [Slot, Slot]] {
  const sp = diagonalPair(setterSlot);
  const rest = DIAGONAL_PAIRS.filter((p) => p !== sp);
  return [rest[0]!, rest[1]!];
}

export interface Build51 {
  setterId: string;
  setterSlot: Slot;
  oppositeId: string;
  /** Which remaining diagonal the outside hitters occupy (the middles take the other one). */
  outsidePair: readonly [Slot, Slot];
  /** Outside hitters for outsidePair[0] and outsidePair[1]. */
  outsides: [string, string];
  /** Middle blockers for the other pair, in ascending slot order. */
  middles: [string, string];
}

/** Standard 5-1: setter in the chosen position, opposite automatically on the diagonal. */
export function build51(b: Build51): RotationalLineup {
  const pairs = remainingPairs(b.setterSlot);
  const same = (x: readonly [Slot, Slot]) => (x[0] === b.outsidePair[0] && x[1] === b.outsidePair[1]) || (x[0] === b.outsidePair[1] && x[1] === b.outsidePair[0]);
  const oh = pairs.find(same);
  if (!oh) throw new Error('La diagonal de receptores no es válida para esa posición del colocador');
  const mb = pairs.find((x) => x !== oh)!;
  const slots = {} as Record<Slot, string>;
  slots[b.setterSlot] = b.setterId;
  slots[diagonalOf(b.setterSlot)] = b.oppositeId;
  slots[b.outsidePair[0]] = b.outsides[0]; slots[b.outsidePair[1]] = b.outsides[1];
  slots[mb[0]] = b.middles[0]; slots[mb[1]] = b.middles[1];
  return {
    slots, system: '5-1',
    roles: { [b.setterId]: 'S', [b.oppositeId]: 'OPP', [b.outsides[0]]: 'OH1', [b.outsides[1]]: 'OH2', [b.middles[0]]: 'MB1', [b.middles[1]]: 'MB2' },
  };
}

export interface RotationIssue { code: string; message: string }

/** Structural + 5-1 checks. With system 'custom' only the structural checks apply. */
export function validateRotational(l: RotationalLineup): RotationIssue[] {
  const out: RotationIssue[] = [];
  const ids = SLOTS.map((s) => l.slots[s]);
  SLOTS.forEach((s, i) => { if (!ids[i]) out.push({ code: 'empty', message: `P${s} está vacía` }); });
  const seen = new Set<string>();
  for (const id of ids) {
    if (!id) continue;
    if (seen.has(id)) out.push({ code: 'duplicate', message: 'Un jugador aparece en dos posiciones' });
    seen.add(id);
  }
  if (out.length || (l.system ?? '5-1') === 'custom' || !l.roles) return out;

  const slotOfRole = (r: LineupRole) => SLOTS.filter((s) => l.roles![l.slots[s]!] === r);
  for (const r of ROLES) {
    const n = slotOfRole(r).length;
    if (n !== 1) out.push({ code: 'role_count', message: `${ROLE_LABEL[r]}: ${n === 0 ? 'falta asignarlo' : 'asignado a más de un jugador'}` });
  }
  if (out.length) return out;
  const one = (r: LineupRole) => slotOfRole(r)[0]!;
  if (diagonalOf(one('S')) !== one('OPP')) out.push({ code: 'setter_opposite', message: `Colocador (P${one('S')}) y opuesto (P${one('OPP')}) deben estar en diagonal` });
  if (diagonalOf(one('OH1')) !== one('OH2')) out.push({ code: 'outsides', message: `Los receptores (P${one('OH1')}, P${one('OH2')}) deben estar en diagonal` });
  if (diagonalOf(one('MB1')) !== one('MB2')) out.push({ code: 'middles', message: `Los centrales (P${one('MB1')}, P${one('MB2')}) deben estar en diagonal` });
  return out;
}

export function setterOf(l: { slots: Partial<Record<Slot, string>>; roles?: Record<string, LineupRole> | null; setterId?: string | null }): string | null {
  if (l.roles) {
    const id = SLOTS.map((s) => l.slots[s]).find((p) => p && l.roles![p] === 'S');
    if (id) return id;
  }
  return l.setterId ?? null;
}

// ───────── Server and libero ─────────
/** The libero currently replacing a back-row player; the rotational position stays with `replacedId`. */
export interface LiberoIn { liberoId: string; replacedId: string }

/** Players physically on court per rotational position (the libero stands in its replaced player's position). */
export function courtOf(slots: Partial<Record<Slot, string>>, libero: LiberoIn | null | undefined): Partial<Record<Slot, string>> {
  if (!libero) return { ...slots };
  const s = slotOf(slots, libero.replacedId);
  return s ? { ...slots, [s]: libero.liberoId } : { ...slots };
}

/** The server is always the player in rotational position P1 (rule 12.2.1). */
export function serverOf(slots: Partial<Record<Slot, string>>): string | null {
  return slots[1] ?? null;
}

/**
 * After a rotation the libero must leave when its replaced player reaches the front row; and it may not
 * serve unless the competition allows it. Returns true when the replaced player must come back.
 */
export function liberoMustLeave(slots: Partial<Record<Slot, string>>, libero: LiberoIn, serving: boolean, liberoCanServe = false): boolean {
  const s = slotOf(slots, libero.replacedId);
  if (!s) return true;
  if (isFrontRow(s)) return true;
  return serving && s === 1 && !liberoCanServe;
}

// ───────── Positional fault at the service hit (rule 7.4 / 7.5) ─────────
/**
 * Tactical position of a player at a given instant, normalized to the team's own half court as seen
 * from its own side: x 0 = left sideline → 1 = right sideline; y 0 = centre line (net) → 1 = end line.
 * Kept separate from the rotational lineup: it never changes who holds which rotational position.
 */
export interface CourtPoint { x: number; y: number }
export type TacticalLayout = Record<string, CourtPoint>;

/** Nominal centre of each rotational zone (a starting reference only, not a constraint). */
export const SLOT_ANCHOR: Record<Slot, CourtPoint> = {
  4: { x: 1 / 6, y: 1 / 6 }, 3: { x: 0.5, y: 1 / 6 }, 2: { x: 5 / 6, y: 1 / 6 },
  5: { x: 1 / 6, y: 2 / 3 }, 6: { x: 0.5, y: 2 / 3 }, 1: { x: 5 / 6, y: 2 / 3 },
};

export interface OverlapFault { a: Slot; b: Slot; kind: 'front_back' | 'left_right'; message: string }

/** Front player must be nearer the net than the back player of the same column. */
const COLUMN_PAIRS: readonly (readonly [Slot, Slot])[] = [[4, 5], [3, 6], [2, 1]];
/** In each row, the left player must be left of the centre player, who must be left of the right player. */
const ROW_PAIRS: readonly (readonly [Slot, Slot])[] = [[4, 3], [3, 2], [5, 6], [6, 1]];

/**
 * Checks the RECEIVING team's order at the service contact using the players' actual positions.
 * Only the relative relationships of rule 7.4.3 are checked (not fixed zones). The serving team is free:
 * do not call this for it. `court` = who is on court in each rotational position (libero included).
 */
export function checkServiceOrder(court: Partial<Record<Slot, string>>, pos: TacticalLayout): OverlapFault[] {
  const faults: OverlapFault[] = [];
  const p = (s: Slot) => { const id = court[s]; return id ? pos[id] : undefined; };
  for (const [front, back] of COLUMN_PAIRS) {
    const f = p(front), b = p(back);
    if (f && b && !(f.y < b.y)) faults.push({ a: front, b: back, kind: 'front_back', message: `P${front} debe estar más cerca de la red que P${back}` });
  }
  for (const [left, right] of ROW_PAIRS) {
    const l = p(left), r = p(right);
    if (l && r && !(l.x < r.x)) faults.push({ a: left, b: right, kind: 'left_right', message: `P${left} debe estar a la izquierda de P${right}` });
  }
  return faults;
}

// ───────── Lineup builder helpers (used by every lineup screen; no UI computes roles itself) ─────────
/** Role of each rotational position in a 5-1 given the setter's start and the outside hitters' diagonal. */
export function slotRoles51(setterSlot: Slot, outsidePair: readonly [Slot, Slot]): Record<Slot, LineupRole> {
  const pairs = remainingPairs(setterSlot);
  const oh = pairs.find((p) => p.includes(outsidePair[0]) && p.includes(outsidePair[1]));
  if (!oh) throw new Error('La diagonal de receptores no es válida para esa posición del colocador');
  const mb = pairs.find((p) => p !== oh)!;
  const r = {} as Record<Slot, LineupRole>;
  r[setterSlot] = 'S'; r[diagonalOf(setterSlot)] = 'OPP';
  r[oh[0]] = 'OH1'; r[oh[1]] = 'OH2'; r[mb[0]] = 'MB1'; r[mb[1]] = 'MB2';
  return r;
}

/** Player → role from a position → role map (only filled positions). */
export function rolesFromSlots(slots: Partial<Record<Slot, string>>, slotRoles: Record<Slot, LineupRole>): Record<string, LineupRole> {
  const out: Record<string, LineupRole> = {};
  for (const s of SLOTS) { const id = slots[s]; if (id) out[id] = slotRoles[s]; }
  return out;
}

/**
 * Recover the 5-1 structure (setter start + outside diagonal) of an existing lineup, from its roles or,
 * without roles, from the players' roster positions. Null when it is not a valid 5-1.
 */
export function infer51(slots: Partial<Record<Slot, string>>, roles?: Record<string, LineupRole> | null,
  positions?: (id: string) => string | undefined): { setterSlot: Slot; outsidePair: readonly [Slot, Slot] } | null {
  const roleAt = (s: Slot): string | undefined => {
    const id = slots[s]; if (!id) return undefined;
    if (roles) return roles[id];
    const p = positions?.(id);
    return p === 'setter' ? 'S' : p === 'opposite' ? 'OPP' : p === 'outside_hitter' ? 'OH' : p === 'middle_blocker' ? 'MB' : undefined;
  };
  const setterSlot = SLOTS.find((s) => roleAt(s) === 'S');
  if (!setterSlot) return null;
  for (const pair of remainingPairs(setterSlot)) {
    if (pair.every((s) => /^OH/.test(roleAt(s) ?? ''))) return { setterSlot, outsidePair: pair };
  }
  for (const pair of remainingPairs(setterSlot)) {
    const other = remainingPairs(setterSlot).find((p) => p !== pair)!;
    if (other.every((s) => /^MB/.test(roleAt(s) ?? ''))) return { setterSlot, outsidePair: pair };
  }
  return { setterSlot, outsidePair: remainingPairs(setterSlot)[0] };
}
