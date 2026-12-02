import { describe, expect, it } from 'vitest';
import { DEFAULT_DICTIONARY as D } from './dictionary.js';
import { replay, type MatchOp, type MatchRules, type OpPayload, type SideLineup } from './match.js';
import { buildMatchReport, fmtDuration, type ReportPlayer } from './report.js';

const RULES: MatchRules = { bestOf: 3, setPoints: 3, tiebreakPoints: 3 };
let n = 0;
const T0 = Date.parse('2026-12-02T19:30:00Z');
const op = (payload: OpPayload, atMin?: number): MatchOp => {
  n++;
  return { id: `o${n}`, deviceId: 'd', deviceSeq: n, serverSeq: n, createdAt: new Date(T0 + (atMin ?? n) * 60000).toISOString(), payload };
};
const mk = (side: string, nums: number[], pos: string[]): ReportPlayer[] =>
  nums.map((j, i) => ({ playerId: `${side}${j}`, jerseyNumber: j, firstName: 'N', lastName: `P${j}`, position: pos[i]!, isCaptain: j === 1 }));
const roster = {
  H: mk('H', [1, 2, 3, 4, 5, 6, 7, 10], ['setter', 'opposite', 'outside_hitter', 'outside_hitter', 'middle_blocker', 'middle_blocker', 'outside_hitter', 'libero']),
  A: mk('A', [1, 2, 3, 4, 5, 6], ['setter', 'opposite', 'outside_hitter', 'outside_hitter', 'middle_blocker', 'middle_blocker']),
};
const LH: SideLineup = { slots: { 1: 'H1', 2: 'H3', 3: 'H5', 4: 'H2', 5: 'H4', 6: 'H6' }, liberos: ['H10'], setterId: 'H1',
  roles: { H1: 'S', H2: 'OPP', H3: 'OH1', H4: 'OH2', H5: 'MB1', H6: 'MB2' }, system: '5-1' };
const LA: SideLineup = { slots: { 1: 'A1', 2: 'A2', 3: 'A3', 4: 'A4', 5: 'A5', 6: 'A6' }, liberos: [] };
const act = (side: 'H' | 'A', playerId: string | null, skill: string, evaluation: string, at?: number) => op({ type: 'action', side, playerId, skill, evaluation }, at);

describe('match report (P-2 structure)', () => {
  const ops: MatchOp[] = [
    op({ type: 'set.start', firstServe: 'H', lineups: { H: LH, A: LA } }, 0),
    act('H', 'H1', 'serve', 'ace', 2),                                      // H serve point (H1)
    act('H', 'H1', 'serve', 'positive', 4), act('A', 'A3', 'reception', 'positive', 4), act('A', 'A2', 'attack', 'kill', 5), // A attack point
    op({ type: 'substitution', side: 'H', outId: 'H3', inId: 'H7' }, 6),
    act('A', 'A2', 'serve', 'neutral', 7), act('H', 'H7', 'attack', 'kill', 8),  // H attack point by the substitute
    act('H', 'H3', 'serve', 'error', 9),                                    // A: opponent error … (H3 is on the bench, still counted as attempt)
    act('A', 'A2', 'serve', 'neutral', 10), act('H', 'H2', 'attack', 'blocked', 11), act('A', 'A5', 'block', 'point', 11), // A block point (mirror)
    op({ type: 'point', side: 'H' }, 12),                                  // manual point
    act('H', null, 'serve', 'neutral', 13), act('A', null, 'reception', 'error', 13), // only the reception error: counts as H ace (team)
    act('A', null, 'serve', 'neutral', 14), act('H', 'H5', 'block', 'point', 15),     // H block point
  ];
  const state = replay(ops, D, RULES);
  const r = buildMatchReport(state, roster);

  it('sums every point into a scoring category: attack + block + serve + opp. errors + other = score', () => {
    for (const side of ['H', 'A'] as const) {
      const t = r.teams[side];
      const sum = t.skills.attack.won + t.skills.block.won + t.skills.serve.won + t.oppErrors + t.otherPoints;
      expect(sum).toBe(t.totalPoints);
    }
  });

  it('credits points to players by set and skill', () => {
    const h1 = r.teams.H.rows.find((x) => x.playerId === 'H1')!;
    expect(h1.won.serve).toBe(1);
    expect(h1.isCaptain).toBe(true);
    expect(r.teams.H.rows.find((x) => x.playerId === 'H7')!.won.attack).toBe(1);
    expect(r.teams.A.rows.find((x) => x.playerId === 'A5')!.won.block).toBe(1);
    expect(r.teams.H.skills.serve.won).toBe(2); // H1 ace + team ace from the reception error
    expect(r.teams.H.otherPoints).toBe(1);
    expect(r.teams.A.oppErrors).toBe(1);
  });

  it('line-up grid: starting position, substitute with the replaced number, libero', () => {
    const cell = (side: 'H' | 'A', id: string) => r.teams[side].rows.find((x) => x.playerId === id)!.lineup[0];
    expect(cell('H', 'H1')).toEqual({ kind: 'start', slot: 1 });
    expect(cell('H', 'H2')).toEqual({ kind: 'start', slot: 4 });
    expect(cell('H', 'H7')).toEqual({ kind: 'sub', replacedJersey: 3 });
    expect(cell('H', 'H10')).toEqual({ kind: 'libero' });
    expect(r.teams.H.rows.find((x) => x.playerId === 'H1')!.role).toBe('S');
  });

  it('sets, durations and best scorers', () => {
    expect(r.sets[0]!.score).toEqual(state.sets[0]!.score);
    expect(r.startedAt).toBe(ops[0]!.createdAt);
    if (state.sets[0]!.winner) expect(r.sets[0]!.durationMs).toBeGreaterThan(0);
    expect(fmtDuration(2 * 3600000 + 41 * 60000)).toBe('2:41');
    expect(r.teams.H.bestScorers.length).toBeGreaterThan(0);
    expect(r.teams.H.bestScorers[0]!.won).toBeGreaterThanOrEqual(r.teams.H.bestScorers.at(-1)!.won);
  });

  it('box score: points, break points, serve/reception/attack/block columns and assists', () => {
    const rr = buildMatchReport(state, roster, { dict: D });
    const h1 = rr.teams.H.rows.find((x) => x.playerId === 'H1')!;
    expect(h1.box!.serve).toMatchObject({ sum: 2, ace: 1, err: 0 });
    expect(h1.box!.points).toMatchObject({ sum: 1, bp: 1 }); // the ace came while H served
    const h7 = rr.teams.H.rows.find((x) => x.playerId === 'H7')!;
    expect(h7.box!.attack).toMatchObject({ sum: 1, kill: 1, killPct: 1, eff: 1 });
    expect(h7.bp).toBe(0); // H was receiving
    const h2 = rr.teams.H.rows.find((x) => x.playerId === 'H2')!;
    expect(h2.box!.attack.blk).toBe(1);
    expect(h2.box!.points.ratio).toBe(0); // blocked attack is not counted as an error in the ratio
    expect(rr.teams.H.box!.points.sum).toBe(rr.teams.H.skills.attack.won + rr.teams.H.skills.block.won + rr.teams.H.skills.serve.won);
  });

  it('per-set scope: only that set, its score and its line-up', () => {
    const s1 = buildMatchReport(state, roster, { dict: D, setNumber: 1 });
    expect(s1.setNumber).toBe(1);
    expect(s1.sets).toHaveLength(1);
    expect(s1.teams.H.totalPoints).toBe(state.sets[0]!.score.H);
    expect(s1.teams.H.rows.find((x) => x.playerId === 'H1')!.lineup).toEqual([{ kind: 'start', slot: 1 }]);
  });
});

describe('assists and tendencies', () => {
  it('counts an assist when a set is followed by a kill; collects drawn serve arrows by landing zone', () => {
    const o2: MatchOp[] = [
      op({ type: 'set.start', firstServe: 'A', lineups: { H: LH, A: LA } }, 0),
      op({ type: 'action', side: 'A', playerId: 'A1', skill: 'serve', evaluation: 'neutral', extras: { serve: { x1: 0.7, y1: 0.95, x2: 0.2, y2: 0.2 } } }, 1),
      act('H', 'H4', 'reception', 'positive', 1), act('H', 'H1', 'set', 'positive', 1), act('H', 'H2', 'attack', 'kill', 2),
    ];
    const st = replay(o2, D, RULES);
    const rr = buildMatchReport(st, roster, { dict: D });
    expect(rr.teams.H.rows.find((x) => x.playerId === 'H1')!.box!.other.assist).toBe(1);
    expect(rr.teams.A.tendency.serve).toMatchObject({ drawn: 1, total: 1, zones: { '1': 1 } });
  });
});

