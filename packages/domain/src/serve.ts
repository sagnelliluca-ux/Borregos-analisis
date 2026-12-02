/**
 * Serve direction drawn by the scout.
 *
 * Frame (normalized, both coordinates in [0, 1]): the whole drawing area = full court (9 m × 18 m) plus
 * 1.5 m free zone on each side and 3 m behind each end line (service zones), i.e. 12 m × 24 m.
 * Seen with the SERVING team at the bottom: x 0 = left → 1 = right, y 0 = top (behind the receiving
 * team's end line) → 1 = bottom (behind the server's end line). The net is at y = 0.5.
 */
import type { ServePath } from './match.js';
import type { Slot } from './rotation.js';

export const SERVE_FRAME = { width: 12, length: 24, side: 1.5, back: 3 } as const;

/** Point in court metres: x 0..9 across, y 0..18 from the receiving end line to the serving end line. */
export function toCourtMetres(x: number, y: number): { x: number; y: number } {
  return { x: x * SERVE_FRAME.width - SERVE_FRAME.side, y: y * SERVE_FRAME.length - SERVE_FRAME.back };
}
export function fromCourtMetres(x: number, y: number): { x: number; y: number } {
  return { x: (x + SERVE_FRAME.side) / SERVE_FRAME.width, y: (y + SERVE_FRAME.back) / SERVE_FRAME.length };
}

export type ServeLanding = { kind: 'in'; zone: Slot } | { kind: 'out' } | { kind: 'net' };

/**
 * Where the drawn serve lands, as the RECEIVING team's zone (its own view: facing the net, zone 1 =
 * back right, 2 front right, 3 front centre, 4 front left, 5 back left, 6 back centre).
 * In this frame the receiver faces down, so its right is the drawing's left.
 */
export function serveLanding(p: ServePath): ServeLanding {
  const e = toCourtMetres(p.x2, p.y2);
  if (e.y >= 9) return { kind: 'net' }; // did not cross the net
  if (e.x < 0 || e.x > 9 || e.y < 0) return { kind: 'out' };
  const col = e.x < 3 ? 'right' : e.x < 6 ? 'centre' : 'left'; // receiver's view
  const front = e.y >= 6; // within 3 m of the net (net at 9 m)
  const zone: Slot = front ? (col === 'right' ? 2 : col === 'centre' ? 3 : 4) : (col === 'right' ? 1 : col === 'centre' ? 6 : 5);
  return { kind: 'in', zone };
}

/** Rounded to 4 decimals (0.3 mm on this frame) and clamped, ready to store. */
export function normalizeServePath(p: ServePath): ServePath {
  const c = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1e4) / 1e4;
  return { x1: c(p.x1), y1: c(p.y1), x2: c(p.x2), y2: c(p.y2) };
}
