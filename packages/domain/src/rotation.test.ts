import { describe, expect, it } from 'vitest';
import { DEFAULT_DICTIONARY as D } from './dictionary.js';
import { currentServer, onCourt, replay, type MatchOp, type MatchRules, type OpPayload, type SideLineup } from './match.js';
import {
  build51, checkServiceOrder, diagonalOf, remainingPairs, rotateClockwise, rotateTimes, SLOT_ANCHOR,
  validateRotational, slotRoles51, rolesFromSlots, infer51, type Slot, type TacticalLayout,
} from './rotation.js';

const RULES: MatchRules = { bestOf: 5, setPoints: 25, tiebreakPoints: 15 };
const P = ['s', 'opp', 'oh1', 'oh2', 'mb1', 'mb2'] as const;

/** 5-1 lineup with the setter in `slot`, OHs on the first remaining diagonal. */
function lineup51(slot: Slot) {
  const [oh, mb] = remainingPairs(slot);
  return build51({ setterId: 's', setterSlot: slot, oppositeId: 'opp', outsidePair: oh, outsides: ['oh1', 'oh2'], middles: ['mb1', 'mb2'] });
}

let seq = 0;
const op = (payload: OpPayload): MatchOp => {
  seq++;
  return { id: `r${seq}`, deviceId: 'd', deviceSeq: seq, createdAt: new Date(Date.UTC(2026, 11, 2, 18, 0, seq)).toISOString(), serverSeq: seq, payload };
};
const H: SideLineup = { ...lineup51(1), liberos: ['lib'] };
const A: SideLineup = { slots: { 1: 'a1', 2: 'a2', 3: 'a3', 4: 'a4', 5: 'a5', 6: 'a6' }, liberos: [] };
const start = (first: 'H' | 'A') => op({ type: 'set.start', firstServe: first, lineups: { H, A } });
const ace = (side: 'H' | 'A', p: string) => op({ type: 'action', side, playerId: p, skill: 'serve', evaluation: 'ace' });
const kill = (side: 'H' | 'A', p: string) => op({ type: 'action', side, playerId: p, skill: 'attack', evaluation: 'kill' });

describe('5-1 alignment: opposite on the setter diagonal', () => {
  it('TEST 1: setter P1 → opposite P4', () => {
    expect(diagonalOf(1)).toBe(4);
    expect(lineup51(1).slots[4]).toBe('opp');
  });
  it('TEST 2: setter P5 → opposite P2', () => {
    expect(diagonalOf(5)).toBe(2);
    expect(lineup51(5).slots[2]).toBe('opp');
  });
  it('TEST 3: setter P3 → opposite P6', () => {
    expect(diagonalOf(3)).toBe(6);
    expect(lineup51(3).slots[6]).toBe('opp');
  });
  it('every setter start gives a valid 5-1 with all three diagonals correct', () => {
    for (const s of [1, 2, 3, 4, 5, 6] as Slot[]) {
      for (const pair of remainingPairs(s)) {
        const l = build51({ setterId: 's', setterSlot: s, oppositeId: 'opp', outsidePair: pair, outsides: ['oh1', 'oh2'], middles: ['mb1', 'mb2'] });
        expect(validateRotational(l)).toEqual([]);
        expect(new Set(Object.values(l.slots)).size).toBe(6);
      }
    }
  });
  it('rejects non-diagonal setter/opposite, outsides or middles, duplicates and empties', () => {
    const l = lineup51(1);
    const bad = { ...l, slots: { ...l.slots, 4: l.slots[3]!, 3: 'opp' } };
    expect(validateRotational(bad).map((i) => i.code)).toEqual(expect.arrayContaining(['setter_opposite']));
    const swap = { ...l, slots: { ...l.slots, 2: l.slots[3]!, 3: l.slots[2]! } };
    expect(validateRotational(swap).map((i) => i.code)).toEqual(expect.arrayContaining(['outsides', 'middles']));
    expect(validateRotational({ ...l, slots: { ...l.slots, 6: 's' } }).map((i) => i.code)).toContain('duplicate');
    expect(validateRotational({ ...l, slots: { ...l.slots, 6: undefined } }).map((i) => i.code)).toContain('empty');
    // Custom systems skip the 5-1 diagonal rules.
    expect(validateRotational({ ...swap, system: 'custom' })).toEqual([]);
  });
});

describe('rotation during the set', () => {
  it('TEST 4: serving team wins 3 rallies → same server, no rotation', () => {
    const s = replay([start('H'), ace('H', 's'), ace('H', 's'), ace('H', 's')], D, RULES);
    expect(s.sets[0]!.score.H).toBe(3);
    expect(s.sets[0]!.rotations.H).toBe(0);
    expect(s.sets[0]!.lineups.H!.slots).toEqual(H.slots);
    expect(currentServer(s)).toMatchObject({ side: 'H', playerId: 's' });
    expect(s.warnings).toEqual([]);
  });

  it('TEST 5: receiving team wins → it rotates exactly once', () => {
    const s = replay([start('A'), kill('H', 'oh1')], D, RULES);
    expect(s.sets[0]!.rotations).toEqual({ H: 1, A: 0 });
    expect(s.sets[0]!.lineups.H!.slots).toEqual(rotateClockwise(H.slots as Record<Slot, string>));
    expect(s.sets[0]!.lineups.A!.slots).toEqual(A.slots); // the team that lost the serve does not move
  });

  it('TEST 6: the former P2 becomes P1 and serves', () => {
    const formerP2 = H.slots[2]!;
    const s = replay([start('A'), kill('H', 'oh1')], D, RULES);
    expect(s.sets[0]!.lineups.H!.slots[1]).toBe(formerP2);
    expect(currentServer(s)).toMatchObject({ side: 'H', playerId: formerP2 });
    // The setter moved P1 → P6 (rotation 6).
    expect(currentServer(s)!.rotation).toBe(6);
  });

  it('TEST 7: six rotations bring everyone back to the original position', () => {
    expect(rotateTimes(H.slots as Record<Slot, string>, 6)).toEqual(H.slots);
    // Through the reducer: alternate side-outs, H rotates 6 times.
    const ops = [start('A')];
    for (let i = 0; i < 6; i++) { ops.push(kill('H', 'oh1')); ops.push(kill('A', 'a1')); }
    const s = replay(ops, D, RULES);
    expect(s.sets[0]!.rotations.H).toBe(6);
    expect(s.sets[0]!.lineups.H!.slots).toEqual(H.slots);
  });

  it('never rotates twice in one rally (mirror half attaches to the ended rally)', () => {
    const s = replay([start('A'), kill('H', 'oh1'), op({ type: 'action', side: 'A', playerId: 'a3', skill: 'block', evaluation: 'error' })], D, RULES);
    expect(s.sets[0]!.rotations.H).toBe(1);
  });
});

describe('libero', () => {
  // H with setter in P1: middles hold the diagonal [3,6] → MB in P6 is back row.
  const mbBack = H.slots[6]!;

  it('TEST 8: the libero inherits the replaced middle blocker\'s rotational position', () => {
    const s = replay([start('A'), op({ type: 'libero', side: 'H', direction: 'in', liberoId: 'lib', playerId: mbBack })], D, RULES);
    expect(s.rejected).toEqual([]);
    const l = s.sets[0]!.lineups.H!;
    expect(l.slots[6]).toBe(mbBack); // rotational lineup unchanged: the libero is not a 7th position
    expect(l.libero).toEqual({ liberoId: 'lib', replacedId: mbBack });
    expect(onCourt(s, 'H')).toContain('lib');
    expect(onCourt(s, 'H')).not.toContain(mbBack);
    // An action by the libero records the replaced player's position.
    const s2 = replay([start('A'), op({ type: 'libero', side: 'H', direction: 'in', liberoId: 'lib', playerId: mbBack }),
      op({ type: 'action', side: 'H', playerId: 'lib', skill: 'reception', evaluation: 'positive' })], D, RULES);
    expect(s2.actions[0]!.slot).toBe(6);
  });

  it('the libero cannot replace a front-row player, leaves when its player reaches the front row, and only that player returns', () => {
    const front = replay([start('A'), op({ type: 'libero', side: 'H', direction: 'in', liberoId: 'lib', playerId: H.slots[3]! })], D, RULES);
    expect(front.rejected).toHaveLength(1);
    const inOp = () => op({ type: 'libero', side: 'H', direction: 'in', liberoId: 'lib', playerId: H.slots[5]! });
    const st = start('A');
    const wrongBack = replay([st, inOp(), op({ type: 'libero', side: 'H', direction: 'out', liberoId: 'lib', playerId: H.slots[6]! })], D, RULES);
    expect(wrongBack.rejected, JSON.stringify(wrongBack.rejected)).toHaveLength(1);
    // P5 → P4 after one side-out: the libero must leave automatically.
    const st2 = start('A');
    const s = replay([st2, inOp(), kill('H', 'oh1')], D, RULES);
    expect(s.sets[0]!.lineups.H!.libero).toBeNull();
  });

  it('the libero cannot serve or block (FIVB 19.3.1.3) — flagged as warnings', () => {
    const s = replay([start('A'), op({ type: 'libero', side: 'H', direction: 'in', liberoId: 'lib', playerId: mbBack }),
      op({ type: 'action', side: 'H', playerId: 'lib', skill: 'block', evaluation: 'point' })], D, RULES);
    expect(s.warnings.some((w) => /líbero no puede bloquear/.test(w.message))).toBe(true);
    const serve = replay([start('H'), ace('H', 'lib')], D, RULES);
    expect(serve.warnings.some((w) => /líbero no puede sacar/.test(w.message))).toBe(true);
  });
});

describe('undo', () => {
  it('TEST 9: voiding a rally with point + rotation restores score, server and rotation exactly', () => {
    const base = [start('A'), kill('A', 'a4')];
    const before = replay(base, D, RULES);
    const k = kill('H', 'oh1');
    const after = replay([...base, k], D, RULES);
    expect(after.sets[0]!.rotations.H).toBe(1);
    const undone = replay([...base, k, op({ type: 'void', targetId: k.id })], D, RULES);
    expect(undone.sets[0]!.score).toEqual(before.sets[0]!.score);
    expect(undone.sets[0]!.rotations).toEqual(before.sets[0]!.rotations);
    expect(undone.sets[0]!.servingSide).toBe(before.sets[0]!.servingSide);
    expect(undone.sets[0]!.lineups).toEqual(before.sets[0]!.lineups);
    expect(currentServer(undone)).toEqual(currentServer(before));
  });
});

describe('receiving-team order at the service hit (rotational vs tactical)', () => {
  const court = H.slots;
  const anchors = (): TacticalLayout => Object.fromEntries(([1, 2, 3, 4, 5, 6] as Slot[]).map((s) => [court[s]!, { ...SLOT_ANCHOR[s] }]));

  it('TEST 10a: the correct order is accepted (including a legal reception formation)', () => {
    expect(checkServiceOrder(court, anchors())).toEqual([]);
    // Typical setter-penetration formation: P1 setter close to the net but still right of P6 and behind P2.
    const pos = anchors();
    pos[court[1]!] = { x: 0.95, y: 0.4 };
    pos[court[2]!] = { x: 0.9, y: 0.1 };
    expect(checkServiceOrder(court, pos)).toEqual([]);
  });

  it('TEST 10b: overlaps are detected (front/back and left/right)', () => {
    const pos = anchors();
    pos[court[1]!] = { x: 0.9, y: 0.05 }; // P1 in front of P2
    pos[court[2]!] = { x: 0.85, y: 0.2 };
    const f = checkServiceOrder(court, pos);
    expect(f).toContainEqual(expect.objectContaining({ a: 2, b: 1, kind: 'front_back' }));
    const pos2 = anchors();
    pos2[court[3]!] = { x: 0.1, y: 0.15 }; // P3 left of P4
    expect(checkServiceOrder(court, pos2)).toContainEqual(expect.objectContaining({ a: 4, b: 3, kind: 'left_right' }));
  });
});

void P;

describe('builder helpers', () => {
  it('slotRoles51 matches build51 and infer51 recovers the structure', () => {
    for (const s of [1, 2, 3, 4, 5, 6] as Slot[]) for (const pair of remainingPairs(s)) {
      const l = build51({ setterId: 's', setterSlot: s, oppositeId: 'opp', outsidePair: pair, outsides: ['oh1', 'oh2'], middles: ['mb1', 'mb2'] });
      const sr = slotRoles51(s, pair);
      expect(rolesFromSlots(l.slots, sr)).toEqual(l.roles);
      expect(infer51(l.slots, l.roles)).toEqual({ setterSlot: s, outsidePair: pair });
      const pos: Record<string, string> = { s: 'setter', opp: 'opposite', oh1: 'outside_hitter', oh2: 'outside_hitter', mb1: 'middle_blocker', mb2: 'middle_blocker' };
      expect(infer51(l.slots, null, (id) => pos[id])?.setterSlot).toBe(s);
    }
  });
});
