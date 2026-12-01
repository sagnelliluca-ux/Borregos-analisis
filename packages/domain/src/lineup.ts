import type { Position } from './positions.js';

/** Court slots in standard volleyball numbering: 1 = right-back (server), counter-clockwise to 6 = middle-back. */
export const SLOTS = [1, 2, 3, 4, 5, 6] as const;
export type Slot = (typeof SLOTS)[number];

/** Mapping slot -> player id. */
export type Lineup = Record<Slot, string>;

export interface RosterEntryLite {
  playerId: string;
  jersey: number;
  position: Position;
  active: boolean;
}

export interface LineupInput {
  slots: Partial<Record<Slot, string | null>>;
  liberos: string[];
}

export interface LineupIssue {
  level: 'error' | 'warning';
  code: string;
  message: string;
}

/** Slot directly opposite (across the court) a given slot. */
export function oppositeSlot(slot: Slot): Slot {
  return (((slot + 2) % 6) + 1) as Slot;
}

/**
 * Rotate one position clockwise after a side-out:
 * player in 2 moves to 1, 1 -> 6, 6 -> 5, 5 -> 4, 4 -> 3, 3 -> 2.
 */
export function rotate(l: Lineup): Lineup {
  return { 1: l[2], 2: l[3], 3: l[4], 4: l[5], 5: l[6], 6: l[1] };
}

/** Rotation number by convention = slot currently occupied by the setter (P1..P6). */
export function setterRotation(l: Lineup, setterId: string): Slot | null {
  for (const s of SLOTS) if (l[s] === setterId) return s;
  return null;
}

export function isFrontRow(slot: Slot): boolean {
  return slot === 2 || slot === 3 || slot === 4;
}

/**
 * Validate a starting lineup against a team roster.
 * Errors block saving; warnings are surfaced to the user but allowed
 * (teams legitimately play unusual systems).
 */
export function validateLineup(input: LineupInput, roster: RosterEntryLite[]): LineupIssue[] {
  const issues: LineupIssue[] = [];
  const byId = new Map(roster.map((r) => [r.playerId, r]));
  const used = new Set<string>();

  for (const s of SLOTS) {
    const id = input.slots[s];
    if (!id) {
      issues.push({ level: 'error', code: 'slot_empty', message: `La posición ${s} está vacía` });
      continue;
    }
    const r = byId.get(id);
    if (!r) {
      issues.push({ level: 'error', code: 'not_in_roster', message: `Posición ${s}: el jugador no está en la plantilla` });
      continue;
    }
    if (!r.active) issues.push({ level: 'error', code: 'inactive', message: `#${r.jersey} no está activo en la plantilla` });
    if (used.has(id)) issues.push({ level: 'error', code: 'duplicate', message: `#${r.jersey} aparece más de una vez` });
    if (r.position === 'libero')
      issues.push({ level: 'error', code: 'libero_in_six', message: `#${r.jersey} es líbero y no puede estar entre los seis iniciales` });
    used.add(id);
  }

  if (input.liberos.length > 2)
    issues.push({ level: 'error', code: 'too_many_liberos', message: 'Se pueden designar como máximo dos líberos' });
  const libSet = new Set<string>();
  for (const id of input.liberos) {
    const r = byId.get(id);
    if (!r) {
      issues.push({ level: 'error', code: 'libero_not_in_roster', message: 'El líbero no está en la plantilla' });
      continue;
    }
    if (used.has(id)) issues.push({ level: 'error', code: 'libero_in_six', message: `#${r.jersey} no puede ser titular y líbero a la vez` });
    if (libSet.has(id)) issues.push({ level: 'error', code: 'duplicate_libero', message: `#${r.jersey} está designado dos veces como líbero` });
    libSet.add(id);
  }

  // Tactical sanity checks (warnings only).
  if (!issues.some((i) => i.level === 'error')) {
    const filled = input.slots as Lineup;
    const setters = SLOTS.filter((s) => byId.get(filled[s])?.position === 'setter');
    if (setters.length === 0) issues.push({ level: 'warning', code: 'no_setter', message: 'No hay colocador entre los seis iniciales' });
    if (setters.length === 1) {
      const s = setters[0]!;
      const opp = byId.get(filled[oppositeSlot(s)]);
      if (opp && opp.position !== 'opposite')
        issues.push({ level: 'warning', code: 'setter_opposite', message: `El jugador frente al colocador (posición ${oppositeSlot(s)}) no es opuesto` });
    }
    const mbs = SLOTS.filter((s) => byId.get(filled[s])?.position === 'middle_blocker');
    if (mbs.length === 2 && oppositeSlot(mbs[0]!) !== mbs[1])
      issues.push({ level: 'warning', code: 'middles_adjacent', message: 'Los centrales no están enfrentados' });
  }
  return issues;
}
