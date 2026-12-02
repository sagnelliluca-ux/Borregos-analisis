import { useRef, useState, type ReactNode } from 'react';
import { SERVE_FRAME, fromCourtMetres, normalizeServePath, serveLanding, type ServePath } from '@volleyscope/domain';

const W = SERVE_FRAME.width, L = SERVE_FRAME.length, SX = SERVE_FRAME.side, BK = SERVE_FRAME.back;
/** Receiving-team zone labels in the drawing (receiver faces down: its right is the drawing's left). */
const ZONE_LABELS: { z: number; x: number; y: number }[] = [
  { z: 1, x: 1.5, y: 1.5 }, { z: 6, x: 4.5, y: 1.5 }, { z: 5, x: 7.5, y: 1.5 },
  { z: 2, x: 1.5, y: 7.5 }, { z: 3, x: 4.5, y: 7.5 }, { z: 4, x: 7.5, y: 7.5 },
];

/** Full court in the serve frame (metres, 12 × 24 incl. free zones), receiving team on top, server at the bottom. */
export function ServeCourtSvg({ children, top, bottom, label, onPointer, svgRef, interactive }: {
  children?: ReactNode; top?: string; bottom?: string; label: string;
  onPointer?: Partial<Record<'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel', (e: React.PointerEvent<SVGSVGElement>) => void>>;
  svgRef?: React.Ref<SVGSVGElement>; interactive?: boolean;
}) {
  return (
    <svg ref={svgRef} viewBox={`0 0 ${W} ${L}`} className={`serve-court ${interactive ? 'drawing' : ''}`} role="img" aria-label={label} {...onPointer}>
      <defs>
        <marker id="serve-head" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="context-stroke" /></marker>
      </defs>
      <rect x="0" y="0" width={W} height={L} fill="var(--court-free)" />
      <rect x={SX} y={BK} width="9" height="18" fill="var(--court)" stroke="var(--court-line)" strokeWidth="0.06" />
      <line x1={SX} x2={SX + 9} y1={BK + 6} y2={BK + 6} stroke="var(--court-line)" strokeWidth="0.05" />
      <line x1={SX} x2={SX + 9} y1={BK + 12} y2={BK + 12} stroke="var(--court-line)" strokeWidth="0.05" />
      {[3, 6].map((x) => <line key={x} x1={SX + x} x2={SX + x} y1={BK} y2={BK + 9} stroke="var(--court-line)" strokeOpacity="0.2" strokeWidth="0.04" strokeDasharray="0.2 0.2" />)}
      <line x1={SX - 0.6} x2={SX + 9.6} y1={L / 2} y2={L / 2} stroke="#fff" strokeWidth="0.16" />
      {ZONE_LABELS.map(({ z, x, y }) => (
        <g key={z} transform={`translate(${SX + x} ${BK + y}) scale(0.01)`} style={{ pointerEvents: 'none' }}>
          <text textAnchor="middle" y="35" fontSize="110" fontWeight="700" fill="#fff" opacity="0.16">{z}</text>
        </g>
      ))}
      {top && <g transform={`translate(${W / 2} 1.9) scale(0.01)`} style={{ pointerEvents: 'none' }}><text textAnchor="middle" fontSize="70" fontWeight="700" fill="#fff" opacity="0.75">{top}</text></g>}
      {bottom && <g transform={`translate(${W / 2} ${L - 1}) scale(0.01)`} style={{ pointerEvents: 'none' }}><text textAnchor="middle" fontSize="70" fontWeight="700" fill="#fff" opacity="0.75">{bottom}</text></g>}
      {children}
    </svg>
  );
}

export function ServeArrow({ p, color = '#fff', width = 0.18, opacity = 1, title }: { p: ServePath; color?: string; width?: number; opacity?: number; title?: string }) {
  return (
    <g opacity={opacity}>
      {title && <title>{title}</title>}
      <circle cx={p.x1 * W} cy={p.y1 * L} r={width * 1.6} fill={color} />
      <line x1={p.x1 * W} y1={p.y1 * L} x2={p.x2 * W} y2={p.y2 * L} stroke={color} strokeWidth={width} strokeLinecap="round" markerEnd="url(#serve-head)" />
    </g>
  );
}

export function landingText(p: ServePath | null | undefined): string {
  if (!p) return 'Sin dirección';
  const l = serveLanding(p);
  return l.kind === 'in' ? `Zona ${l.zone} del receptor` : l.kind === 'net' ? 'Red (no cruza)' : 'Fuera';
}

/** Default serve start: behind the server's end line, on the right of the serving team (P1 side). */
const DEFAULT_START = fromCourtMetres(8, 19.2);
/** Default attack start: centre of the attacker's front zone (1.5 m from the net). */
const ATTACK_START = fromCourtMetres(4.5, 10.5);

/**
 * Draw the serve as an arrow: press where the serve starts and drag to where it lands (mouse, finger or
 * Apple Pencil). A single tap draws from the default service position. Draw again to correct it.
 */
export function ServeDraw({ value, onChange, receiver, server, color, fill, mode = 'serve' }: {
  value: ServePath | null; onChange: (p: ServePath | null) => void; receiver: string; server: string; color: string;
  /** Take all the remaining height of the column (controller arrow step). */
  fill?: boolean;
  /** 'attack': drawn from the attacker's side of the net; a tap starts at the centre of the attack zone. */
  mode?: 'serve' | 'attack';
}) {
  const svg = useRef<SVGSVGElement>(null);
  const [live, setLive] = useState<ServePath | null>(null);
  // Map the pointer through the SVG's own transform (exact even when the drawing is letter-boxed).
  const pt = (e: React.PointerEvent) => {
    const el = svg.current!;
    const m = el.getScreenCTM();
    if (!m) { const r = el.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; }
    const q = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { x: q.x / W, y: q.y / L };
  };
  const shown = live ?? value;
  return (
    <div className={`serve-draw ${fill ? 'fill' : ''}`} data-testid="serve-draw">
      <ServeCourtSvg svgRef={svg} interactive label={mode === 'attack' ? 'Dibuja la dirección del remate' : 'Dibuja la dirección del saque'} top={receiver} bottom={`${server} · ${mode === 'attack' ? 'remate' : 'saque'}`}
        onPointer={{
          onPointerDown: (e) => { e.preventDefault(); svg.current!.setPointerCapture(e.pointerId); const p = pt(e); setLive({ x1: p.x, y1: p.y, x2: p.x, y2: p.y }); },
          onPointerMove: (e) => { if (!live) return; const p = pt(e); setLive({ ...live, x2: p.x, y2: p.y }); },
          onPointerUp: (e) => {
            if (!live) return;
            const p = pt(e);
            const dist = Math.hypot((p.x - live.x1) * W, (p.y - live.y1) * L);
            // A tap (no drag) marks only the landing point, from the default service position.
            const st = mode === 'attack' ? ATTACK_START : DEFAULT_START;
            const path = dist < 0.6 ? { x1: st.x, y1: st.y, x2: p.x, y2: p.y } : { ...live, x2: p.x, y2: p.y };
            setLive(null);
            onChange(normalizeServePath(path));
          },
          onPointerCancel: () => setLive(null),
        }}>
        {shown && <ServeArrow p={shown} color={color} width={0.22} />}
      </ServeCourtSvg>
      <div className="serve-draw-bar">
        <span data-testid="serve-landing">{value ? landingText(value) : (mode === 'attack' ? 'Arrastra desde el remate hasta donde cae el balón (o toca el punto de caída)' : 'Arrastra desde el saque hasta donde cae el balón (o toca el punto de caída)')}</span>
        {value && <button type="button" className="chip" onClick={() => onChange(null)}>Borrar</button>}
      </div>
    </div>
  );
}

export const TONE_COLOR: Record<string, string> = { great: '#30d158', good: '#64d2ff', neutral: '#ffffff', poor: '#ff9f0a', bad: '#ff453a' };
const ZONE_RECT: Record<number, { x: number; y: number; w: number; h: number }> = {
  1: { x: 0, y: 0, w: 3, h: 6 }, 6: { x: 3, y: 0, w: 3, h: 6 }, 5: { x: 6, y: 0, w: 3, h: 6 },
  2: { x: 0, y: 6, w: 3, h: 3 }, 3: { x: 3, y: 6, w: 3, h: 3 }, 4: { x: 6, y: 6, w: 3, h: 3 },
};

/**
 * Tendency: where a team serves or attacks. Each receiving zone is shaded by its share of the drawn
 * arrows (with the %), the arrows on top, coloured by evaluation. Zones are seen from the receiving team.
 */
export function TendencyCourt({ paths, zones, label, top, bottom, onPick, arrows = true, testId }: {
  paths: { path: ServePath; tone: string; id?: string; title?: string }[];
  zones: Record<string, number>; label: string; top?: string; bottom?: string;
  onPick?: (id: string) => void; arrows?: boolean; testId?: string;
}) {
  const total = Object.values(zones).reduce((a, b) => a + b, 0);
  const pct = (n: number) => (total ? Math.round((n / total) * 100) : 0);
  const max = Math.max(1, ...Object.entries(zones).filter(([k]) => /^\d$/.test(k)).map(([, v]) => v));
  return (
    <div className="tendency" data-testid={testId}>
      <ServeCourtSvg label={label} top={top} bottom={bottom}>
        {[1, 2, 3, 4, 5, 6].map((z) => {
          const n = zones[String(z)] ?? 0;
          const r = ZONE_RECT[z]!;
          return (
            <g key={z} data-zone={z} data-count={n}>
              <rect x={SX + r.x} y={BK + r.y} width={r.w} height={r.h} fill="#ff9f0a" opacity={n ? 0.12 + 0.55 * (n / max) : 0} />
              {n > 0 && (
                <g transform={`translate(${SX + r.x + r.w / 2} ${BK + r.y + r.h / 2 + 0.5}) scale(0.01)`} style={{ pointerEvents: 'none' }}>
                  <text textAnchor="middle" fontSize="120" fontWeight="800" fill="#fff" style={{ paintOrder: 'stroke' }} stroke="rgba(0,0,0,0.45)" strokeWidth="14">{pct(n)}%</text>
                </g>
              )}
            </g>
          );
        })}
        {arrows && paths.map((p, i) => (
          <g key={p.id ?? i} onClick={p.id && onPick ? () => onPick(p.id!) : undefined} style={{ cursor: onPick ? 'pointer' : undefined }} data-testid="tendency-arrow">
            <ServeArrow p={p.path} color={TONE_COLOR[p.tone] ?? '#fff'} width={0.12} opacity={0.85} title={p.title} />
          </g>
        ))}
      </ServeCourtSvg>
      <div className="tendency-legend">
        {total ? <>
          <span>{total} con dirección</span>
          {(zones.out ?? 0) > 0 && <span>Fuera {pct(zones.out!)}%</span>}
          {(zones.net ?? 0) > 0 && <span>Red {pct(zones.net!)}%</span>}
        </> : <span>Sin direcciones registradas</span>}
      </div>
    </div>
  );
}
