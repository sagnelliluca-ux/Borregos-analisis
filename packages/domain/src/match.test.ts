import { describe, expect, it } from 'vitest';
import { DEFAULT_DICTIONARY as D, validateDictionary } from './dictionary.js';
import { replay, type MatchOp, type OpPayload, type MatchRules, type SideLineup } from './match.js';
import { computeStats, formulas } from './stats.js';

const RULES: MatchRules = { bestOf: 5, setPoints: 25, tiebreakPoints: 15 };
const H: SideLineup = { slots: { 1: 'hS', 2: 'hO1', 3: 'hM1', 4: 'hOP', 5: 'hO2', 6: 'hM2' }, liberos: ['hL'], setterId: 'hS' };

let seq = 0;
let t = Date.parse('2026-12-01T18:00:00Z');
function op(payload: OpPayload, o: Partial<MatchOp> = {}): MatchOp {
  seq++;
  t += 1000;
  return { id: `op${seq}`, deviceId: 'dev1', deviceSeq: seq, createdAt: new Date(t).toISOString(), serverSeq: seq, payload, ...o };
}
const start = (firstServe: 'H' | 'A' = 'H') => op({ type: 'set.start', firstServe, lineups: { H, A: null } });
const act = (side: 'H' | 'A', skill: string, evaluation: string, playerId: string | null = null, o: Partial<MatchOp> = {}) =>
  op({ type: 'action', side, playerId, skill, evaluation }, o);
const pt = (side: 'H' | 'A') => op({ type: 'point', side });

describe('default dictionary', () => {
  it('is structurally valid', () => expect(validateDictionary(D)).toEqual([]));
  it('detects a broken mirror', () => {
    const bad = { ...D, mirrors: [{ a: { skill: 'serve', evaluation: 'ace' }, b: { skill: 'attack', evaluation: 'kill' } }] };
    expect(validateDictionary(bad)[0]).toMatch(/must pair/);
  });
});

describe('replay: rallies and score', () => {
  it('rejects actions before a set starts', () => {
    const s = replay([act('H', 'serve', 'ace')], D, RULES);
    expect(s.rejected).toHaveLength(1);
    expect(s.actions).toHaveLength(0);
  });

  it('continues a rally until a terminal result and awards the point', () => {
    const s = replay([start('H'), act('H', 'serve', 'positive', 'hS'), act('A', 'reception', 'negative'), act('A', 'attack', 'kill')], D, RULES);
    expect(s.rallies).toHaveLength(1);
    expect(s.rallies[0]!.actionIds).toHaveLength(3);
    expect(s.sets[0]!.score).toEqual({ H: 0, A: 1 });
    expect(s.sets[0]!.servingSide).toBe('A');
  });

  it('errors give the point to the opponent', () => {
    const s = replay([start('H'), act('H', 'serve', 'error', 'hS')], D, RULES);
    expect(s.sets[0]!.score).toEqual({ H: 0, A: 1 });
  });

  it('rotates the team that wins a side-out, not the serving team', () => {
    const s = replay([start('A'), act('H', 'attack', 'kill', 'hO1')], D, RULES);
    const set = s.sets[0]!;
    expect(set.servingSide).toBe('H');
    expect(set.lineups.H!.slots[1]).toBe('hO1'); // player from slot 2 now serves
    expect(set.lineups.H!.slots[6]).toBe('hS');
    expect(s.rallies[0]!.rotation.H).toBe(1); // rotation recorded at rally start
    // next rally is in rotation 6 (setter in slot 6)
    const s2 = replay([start('A'), act('H', 'attack', 'kill', 'hO1'), act('H', 'serve', 'ace', 'hO1')], D, RULES);
    expect(s2.rallies[1]!.rotation.H).toBe(6);
    expect(s2.actions[1]!.rotation).toBe(6);
  });

  it('serving team winning does not rotate', () => {
    const s = replay([start('H'), act('H', 'serve', 'ace', 'hS'), act('H', 'serve', 'ace', 'hS')], D, RULES);
    expect(s.sets[0]!.rotations.H).toBe(0);
    expect(s.sets[0]!.score.H).toBe(2);
  });

  it('attaches the mirror half of a rally without a second point', () => {
    const s = replay([start('H'), act('H', 'serve', 'ace', 'hS'), act('A', 'reception', 'error')], D, RULES);
    expect(s.rallies).toHaveLength(1);
    expect(s.sets[0]!.score).toEqual({ H: 1, A: 0 });
    expect(s.actions[1]!.mirror).toBe(true);
    // Recorded in the opposite order (block point first), same result.
    const s2 = replay([start('H'), act('H', 'serve', 'neutral'), act('A', 'block', 'point'), act('H', 'attack', 'blocked', 'hOP')], D, RULES);
    expect(s2.rallies).toHaveLength(1);
    expect(s2.sets[0]!.score).toEqual({ H: 0, A: 1 });
  });

  it('a non-mirror action after a finished rally starts a new rally', () => {
    const s = replay([start('H'), act('H', 'serve', 'ace', 'hS'), act('H', 'serve', 'error', 'hS')], D, RULES);
    expect(s.rallies).toHaveLength(2);
    expect(s.sets[0]!.score).toEqual({ H: 1, A: 1 });
  });

  it('manual points close the open rally', () => {
    const s = replay([start('H'), act('H', 'serve', 'positive'), pt('A'), pt('A')], D, RULES);
    expect(s.rallies).toHaveLength(2);
    expect(s.rallies[0]!.actionIds).toHaveLength(1);
    expect(s.sets[0]!.score).toEqual({ H: 0, A: 2 });
  });

  it('ends a set at 25 with a 2-point lead, and supports deuce', () => {
    const ops = [start('H'), ...Array.from({ length: 24 }, () => pt('H')), ...Array.from({ length: 24 }, () => pt('A')), pt('H')];
    let s = replay(ops, D, RULES);
    expect(s.phase).toBe('in_set');
    expect(s.sets[0]!.score).toEqual({ H: 25, A: 24 });
    s = replay([...ops, pt('H')], D, RULES);
    expect(s.sets[0]!.winner).toBe('H');
    expect(s.phase).toBe('between_sets');
    // further actions are rejected until the next set starts
    s = replay([...ops, pt('H'), pt('A')], D, RULES);
    expect(s.rejected).toHaveLength(1);
  });

  it('finishes the match and uses tiebreak points for the deciding set', () => {
    const rules: MatchRules = { bestOf: 3, setPoints: 3, tiebreakPoints: 2 };
    const set = (w: 'H' | 'A', n: number) => [start('H'), ...Array.from({ length: n }, () => pt(w))];
    const s = replay([...set('H', 3), ...set('A', 3), ...set('H', 2)], D, rules);
    expect(s.setsWon).toEqual({ H: 2, A: 1 });
    expect(s.phase).toBe('finished');
    expect(replay([...set('H', 3), ...set('H', 3), start('H')], D, rules).rejected).toHaveLength(1);
  });
});

describe('replay: corrections and sync', () => {
  it('void removes an action and everything that depended on it', () => {
    const s0 = start('H');
    const a = act('H', 'serve', 'ace', 'hS');
    const s = replay([s0, a, op({ type: 'void', targetId: a.id })], D, RULES);
    expect(s.actions).toHaveLength(0);
    expect(s.sets).toHaveLength(1);
    expect(s.sets[0]!.score).toEqual({ H: 0, A: 0 });
  });

  it('amend changes the result and the score follows', () => {
    const s0 = start('H');
    const a = act('H', 'attack', 'kill', 'hOP');
    const s = replay([s0, a, op({ type: 'amend', targetId: a.id, changes: { evaluation: 'error' } })], D, RULES);
    expect(s.sets[0]!.score).toEqual({ H: 0, A: 1 });
    expect(s.actions[0]!.amended).toBe(true);
  });

  it('ignores duplicate deliveries of the same op id (idempotent)', () => {
    const s0 = start('H');
    const a = act('H', 'serve', 'ace', 'hS');
    const s = replay([s0, a, { ...a, serverSeq: null }, { ...a }], D, RULES);
    expect(s.actions).toHaveLength(1);
    expect(s.sets[0]!.score.H).toBe(1);
  });

  it('orders confirmed ops by server sequence and pending ops after them', () => {
    const s0 = start('H');
    const pending = act('H', 'serve', 'error', 'hS', { serverSeq: null, deviceId: 'phone' });
    const confirmed = act('H', 'serve', 'ace', 'hS', { serverSeq: 1000 });
    const s = replay([pending, confirmed, s0], D, RULES);
    expect(s.actions.map((x) => x.evaluation)).toEqual(['ace', 'error']);
    expect(s.actions[1]!.pending).toBe(true);
  });

  it('flags the same action recorded by two devices as a possible duplicate', () => {
    const s = replay([start('H'), act('H', 'serve', 'positive', 'hS', { deviceId: 'phone' }), act('H', 'serve', 'positive', 'hS', { deviceId: 'ipad' })], D, RULES);
    expect(s.warnings).toHaveLength(1);
  });

  it('substitution replaces the player on court and keeps rotation consistent', () => {
    const s = replay([start('H'), op({ type: 'substitution', side: 'H', outId: 'hOP', inId: 'hX' }), op({ type: 'substitution', side: 'H', outId: 'nobody', inId: 'hY' })], D, RULES);
    expect(s.sets[0]!.lineups.H!.slots[4]).toBe('hX');
    expect(s.rejected).toHaveLength(1);
  });
});

describe('property: the scoreboard always equals the rally outcomes', () => {
  it('holds for 300 random scouting sessions with corrections', () => {
    let rnd = 42;
    const rand = () => ((rnd = (rnd * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;
    for (let n = 0; n < 300; n++) {
      const ops: MatchOp[] = [start(pick(['H', 'A'] as const))];
      for (let i = 0; i < 150; i++) {
        const r = rand();
        if (r < 0.05) ops.push(start(pick(['H', 'A'] as const)));
        else if (r < 0.1) ops.push(pt(pick(['H', 'A'] as const)));
        else if (r < 0.15 && ops.length > 1) ops.push(op({ type: 'void', targetId: pick(ops).id }));
        else {
          const skill = pick(D.skills);
          ops.push(act(pick(['H', 'A'] as const), skill.key, pick(skill.evaluations).code, pick(['hS', 'hOP', null])));
        }
      }
      const s = replay(ops, D, { bestOf: 5, setPoints: 25, tiebreakPoints: 15 });
      for (const set of s.sets) {
        const rallies = s.rallies.filter((r) => r.setNumber === set.number);
        expect(set.score.H).toBe(rallies.filter((r) => r.winner === 'H').length);
        expect(set.score.A).toBe(rallies.filter((r) => r.winner === 'A').length);
      }
      expect(s.setsWon.H).toBe(s.sets.filter((x) => x.winner === 'H').length);
      const st = computeStats(s, D);
      const totalRalliesWon = s.rallies.filter((r) => r.winner).length;
      expect(st.teams.H.pointsWon + st.teams.A.pointsWon).toBe(totalRalliesWon);
    }
  });
});

describe('stats', () => {
  const ops = [
    start('H'),
    act('H', 'serve', 'positive', 'hS'), act('A', 'reception', 'positive', 'a7'), act('A', 'attack', 'dug', 'a9'), act('H', 'dig', 'perfect', 'hL'), act('H', 'attack', 'kill', 'hOP'),
    act('H', 'serve', 'error', 'hS'),
    act('A', 'serve', 'positive', 'a1'), act('H', 'reception', 'perfect', 'hO1'), act('H', 'attack', 'blocked', 'hOP'), act('A', 'block', 'point', 'a3'),
    act('A', 'serve', 'ace', 'a1'), act('H', 'reception', 'error', 'hO1'),
    act('A', 'serve', 'neutral', 'a1'), act('H', 'reception', 'negative', 'hO2'), act('H', 'attack', 'error', 'hO2'),
  ];
  const s = replay(ops, D, RULES);
  const st = computeStats(s, D);
  const line = (id: string) => st.players.find((p) => p.playerId === id)!;

  it('scores 1-4 with mirrored halves not double counted', () => {
    expect(s.sets[0]!.score).toEqual({ H: 1, A: 4 });
  });
  it('computes attack efficiency with the published formula', () => {
    const a = line('hOP').attack;
    expect(a).toEqual({ att: 2, kill: 1, err: 0, blocked: 1, unrated: 0 });
    expect(formulas.attackEfficiency(a)).toBe(0);
    expect(formulas.killPct(a)).toBe(0.5);
    expect(formulas.attackEfficiency(line('hO2').attack)).toBe(-1);
  });
  it('counts reception, serve, block and points', () => {
    expect(line('hO1').reception).toEqual({ att: 2, perfect: 1, positive: 1, err: 1, unrated: 0 });
    expect(formulas.receptionPerfectPct(line('hO1').reception)).toBe(0.5);
    expect(line('a1').serve).toEqual({ att: 3, ace: 1, err: 0, unrated: 0 });
    expect(line('a3').block.point).toBe(1);
    expect(line('a3').points).toBe(1);
    expect(line('hS').serve.err).toBe(1);
  });
  it('computes side-out and break-point from rallies', () => {
    // H served rallies 1-2 (won 1), A served rallies 3-5 (H won 0).
    expect(st.teams.H.breakPoint).toEqual({ opportunities: 2, won: 1 });
    expect(st.teams.H.sideOut).toEqual({ opportunities: 3, won: 0 });
    expect(st.teams.A.sideOut).toEqual({ opportunities: 2, won: 1 });
    expect(formulas.ratio(st.teams.A.breakPoint)).toBe(1);
    expect(st.teams.A.pointsFromOpponentErrors).toBe(2); // serve error + attack error
  });
  it('returns null (not 0) for ratios without attempts', () => {
    expect(formulas.attackEfficiency({ att: 0, kill: 0, err: 0, blocked: 0, unrated: 0 })).toBeNull();
  });
  it('filters by set', () => {
    expect(computeStats(s, D, { setNumber: 2 }).players).toHaveLength(0);
  });
});
