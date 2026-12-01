import type { Slot } from '@volleyscope/domain';
import type { ReactNode } from 'react';

/**
 * One half of a volleyball court in metres (9 m wide × 9 m deep), net at the top.
 * Standard slot layout seen from behind the baseline: front row 4-3-2, back row 5-6-1.
 * Reused by the scouting court in Phase 2.
 */
export const SLOT_CENTER: Record<Slot, { x: number; y: number }> = {
  4: { x: 1.5, y: 1.35 }, 3: { x: 4.5, y: 1.35 }, 2: { x: 7.5, y: 1.35 },
  5: { x: 1.5, y: 6.2 }, 6: { x: 4.5, y: 6.2 }, 1: { x: 7.5, y: 6.2 },
};

const M = 0.8; // free-zone margin rendered around the court

export function HalfCourt({ children, label }: { children?: ReactNode; label?: string }) {
  return (
    <svg viewBox={`${-M} ${-M} ${9 + 2 * M} ${9 + 2 * M}`} role="img" aria-label={label ?? 'Media pista de voleibol'}>
      <rect x={-M} y={-M} width={9 + 2 * M} height={9 + 2 * M} fill="var(--court-free)" />
      <defs><linearGradient id="court-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--court)" /><stop offset="1" stopColor="var(--court-2)" /></linearGradient></defs>
      <rect x="0" y="0" width="9" height="9" fill="url(#court-fill)" stroke="var(--court-line)" strokeWidth="0.05" />
      {/* attack line, 3 m from the net */}
      <line x1="0" y1="3" x2="9" y2="3" stroke="var(--court-line)" strokeWidth="0.05" />
      {/* net */}
      <line x1={-0.5} y1="0" x2="9.5" y2="0" stroke="#fff" strokeWidth="0.14" />
      <g transform="translate(4.5 -0.3) scale(0.01)"><text textAnchor="middle" fontSize="30" fontWeight="600" fill="#dbe7ef" style={{ letterSpacing: '0.3em' }}>RED</text></g>
      {/* zone guides */}
      {[3, 6].map((x) => (
        <line key={x} x1={x} y1="0" x2={x} y2="9" stroke="var(--court-line)" strokeOpacity="0.15" strokeWidth="0.03" strokeDasharray="0.15 0.15" />
      ))}
      {children}
    </svg>
  );
}
