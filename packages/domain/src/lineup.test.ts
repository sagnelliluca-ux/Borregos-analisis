import { describe, it, expect } from 'vitest';
import { rotate, oppositeSlot, setterRotation, validateLineup, type Lineup, type RosterEntryLite } from './lineup.js';
import { isValidJersey } from './positions.js';

const roster: RosterEntryLite[] = [
  { playerId: 's', jersey: 1, position: 'setter', active: true },
  { playerId: 'oh1', jersey: 2, position: 'outside_hitter', active: true },
  { playerId: 'mb1', jersey: 3, position: 'middle_blocker', active: true },
  { playerId: 'op', jersey: 4, position: 'opposite', active: true },
  { playerId: 'oh2', jersey: 5, position: 'outside_hitter', active: true },
  { playerId: 'mb2', jersey: 6, position: 'middle_blocker', active: true },
  { playerId: 'l', jersey: 7, position: 'libero', active: true },
  { playerId: 'x', jersey: 8, position: 'outside_hitter', active: false },
];
const good = { 1: 's', 2: 'oh1', 3: 'mb1', 4: 'op', 5: 'oh2', 6: 'mb2' } as Lineup;

describe('rotation helpers', () => {
  it('opposite slots pair 1-4, 2-5, 3-6', () => {
    expect([1, 2, 3, 4, 5, 6].map((s) => oppositeSlot(s as 1))).toEqual([4, 5, 6, 1, 2, 3]);
  });
  it('rotates clockwise and returns after six rotations', () => {
    const r1 = rotate(good);
    expect(r1[1]).toBe('oh1');
    expect(r1[6]).toBe('s');
    let l = good;
    for (let i = 0; i < 6; i++) l = rotate(l);
    expect(l).toEqual(good);
  });
  it('setter rotation follows the setter', () => {
    expect(setterRotation(good, 's')).toBe(1);
    expect(setterRotation(rotate(good), 's')).toBe(6);
  });
});

describe('validateLineup', () => {
  it('accepts a standard 5-1 lineup with no issues', () => {
    expect(validateLineup({ slots: good, liberos: ['l'] }, roster)).toEqual([]);
  });
  it('rejects empty slots, duplicates, liberos in six, inactive players', () => {
    const codes = validateLineup({ slots: { ...good, 2: 's', 3: 'l', 5: 'x', 6: null }, liberos: [] }, roster).map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(['duplicate', 'libero_in_six', 'inactive', 'slot_empty']));
  });
  it('rejects more than two liberos and libero also starting', () => {
    const codes = validateLineup({ slots: good, liberos: ['l', 's', 'oh1'] }, roster).map((i) => i.code);
    expect(codes).toContain('too_many_liberos');
    expect(codes).toContain('libero_in_six');
  });
  it('warns when the setter is not opposite the opposite', () => {
    const issues = validateLineup({ slots: { ...good, 4: 'oh2', 5: 'op' }, liberos: [] }, roster);
    expect(issues.every((i) => i.level === 'warning')).toBe(true);
    expect(issues.map((i) => i.code)).toContain('setter_opposite');
  });
});

describe('jersey validation', () => {
  it('accepts 0-99 integers only', () => {
    expect([0, 1, 99].every(isValidJersey)).toBe(true);
    expect([-1, 100, 1.5, '7'].some(isValidJersey)).toBe(false);
  });
});
