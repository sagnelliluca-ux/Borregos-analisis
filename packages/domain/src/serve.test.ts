import { describe, expect, it } from 'vitest';
import { fromCourtMetres, normalizeServePath, serveLanding, toCourtMetres } from './serve.js';

const path = (x: number, y: number) => { const s = fromCourtMetres(7.5, 19.5), e = fromCourtMetres(x, y); return { x1: s.x, y1: s.y, x2: e.x, y2: e.y }; };

describe('serve path', () => {
  it('round-trips between normalized frame and court metres', () => {
    const p = fromCourtMetres(4.5, 9);
    expect(p).toEqual({ x: 0.5, y: 0.5 });
    expect(toCourtMetres(p.x, p.y)).toEqual({ x: 4.5, y: 9 });
  });
  it('lands in the receiving team zones seen from the receiver', () => {
    expect(serveLanding(path(1.5, 1.5))).toEqual({ kind: 'in', zone: 1 }); // drawing left, deep = receiver back right
    expect(serveLanding(path(7.5, 1.5))).toEqual({ kind: 'in', zone: 5 });
    expect(serveLanding(path(4.5, 4))).toEqual({ kind: 'in', zone: 6 });
    expect(serveLanding(path(1.5, 7.5))).toEqual({ kind: 'in', zone: 2 });
    expect(serveLanding(path(4.5, 7.5))).toEqual({ kind: 'in', zone: 3 });
    expect(serveLanding(path(7.5, 7.5))).toEqual({ kind: 'in', zone: 4 });
  });
  it('detects out and net', () => {
    expect(serveLanding(path(-0.5, 3))).toEqual({ kind: 'out' });
    expect(serveLanding(path(4.5, -1))).toEqual({ kind: 'out' });
    expect(serveLanding(path(4.5, 11))).toEqual({ kind: 'net' });
  });
  it('normalizes into [0,1] with 4 decimals', () => {
    expect(normalizeServePath({ x1: -0.2, y1: 1.3, x2: 0.123456, y2: 0.5 })).toEqual({ x1: 0, y1: 1, x2: 0.1235, y2: 0.5 });
  });
});
