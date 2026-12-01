import { describe, expect, it } from 'vitest';
import { DEFAULT_DICTIONARY as D } from './dictionary.js';
import { replay, type MatchOp, type OpPayload, type MatchRules } from './match.js';
import { expectedNext } from './flow.js';

const RULES: MatchRules = { bestOf: 5, setPoints: 25, tiebreakPoints: 15 };
let seq = 0;
const op = (payload: OpPayload): MatchOp => { seq++; return { id: `f${seq}`, deviceId: 'd', deviceSeq: seq, createdAt: new Date(1_800_000_000_000 + seq * 1000).toISOString(), serverSeq: seq, payload }; };
const start = (s: 'H' | 'A' = 'H') => op({ type: 'set.start', firstServe: s, lineups: { H: null, A: null } });
const act = (side: 'H' | 'A', skill: string, evaluation: string) => op({ type: 'action', side, playerId: null, skill, evaluation });
const next = (ops: MatchOp[]) => expectedNext(replay(ops, D, RULES), D)!;

describe('expectedNext: automatic team switching', () => {
  it('starts with the serving team, serve only', () => {
    expect(next([start('A')])).toMatchObject({ side: 'A', skills: ['serve'], mirror: false });
  });
  it('after a serve, the other team must receive', () => {
    const e = next([start('H'), act('H', 'serve', 'neutral')]);
    expect(e).toMatchObject({ side: 'A', skills: ['reception'] });
    expect(e.evaluations?.reception).toEqual(['perfect', 'positive', 'negative']);
  });
  it('a positive serve limits the reception to negative/positive', () => {
    expect(next([start('H'), act('H', 'serve', 'positive')]).evaluations?.reception).toEqual(['negative', 'positive']);
  });
  it('an ace forces the reception error of the other team (and nothing else)', () => {
    const e = next([start('H'), act('H', 'serve', 'ace')]);
    expect(e).toMatchObject({ side: 'A', skills: ['reception'], evaluations: { reception: ['error'] }, mirror: true });
  });
  it('once the ace reception is recorded, the scoring team serves again; the point counts once', () => {
    const ops = [start('H'), act('H', 'serve', 'ace'), act('A', 'reception', 'error')];
    const s = replay(ops, D, RULES);
    expect(s.sets[0]!.score).toEqual({ H: 1, A: 0 });
    expect(next(ops)).toMatchObject({ side: 'H', skills: ['serve'], mirror: false });
  });
  it('a serve error gives the point and the serve to the other team', () => {
    expect(next([start('H'), act('H', 'serve', 'error')])).toMatchObject({ side: 'A', skills: ['serve'] });
  });
  it('follows the whole rally: reception → set → attack → block/dig on the other side', () => {
    const base = [start('H'), act('H', 'serve', 'neutral'), act('A', 'reception', 'positive')];
    expect(next(base)).toMatchObject({ side: 'A', skills: ['set', 'attack', 'freeball', 'fault'] });
    const set = [...base, act('A', 'set', 'positive')];
    expect(next(set)).toMatchObject({ side: 'A', skills: ['attack', 'freeball', 'fault'] });
    const att = [...set, act('A', 'attack', 'dug')];
    expect(next(att)).toMatchObject({ side: 'H', skills: ['block', 'dig', 'fault'] });
    expect(next([...att, act('H', 'dig', 'positive')])).toMatchObject({ side: 'H', skills: ['set', 'attack', 'freeball', 'fault'] });
  });
  it('a blocked attack asks for the block point of the other team', () => {
    const ops = [start('H'), act('H', 'serve', 'neutral'), act('A', 'reception', 'positive'), act('A', 'attack', 'blocked')];
    expect(next(ops)).toMatchObject({ side: 'H', skills: ['block'], evaluations: { block: ['point'] }, mirror: true });
  });
  it('a kill ends the rally: the winner serves next', () => {
    const ops = [start('H'), act('H', 'serve', 'neutral'), act('A', 'reception', 'positive'), act('A', 'attack', 'kill')];
    expect(next(ops)).toMatchObject({ side: 'A', skills: ['serve'] });
  });
  it('is null outside a set', () => {
    expect(expectedNext(replay([], D, RULES), D)).toBeNull();
  });
});
