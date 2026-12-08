import { useEffect, useRef, useState } from 'react';

export interface EpochSeries { label: string; color: string; values: (number | null)[] }

/**
 * One measure per chart, epoch on x (small multiples instead of a dual axis).
 * Two series at most: legend + labels at the line ends; crosshair with the exact values on hover.
 * Colors: the app's validated categorical pair (--series-1 / --series-2), text always in text inks.
 */
export function EpochChart({ title, epochs, series, yMax, format, testId }: {
  title: string; epochs: number[]; series: EpochSeries[]; yMax?: number; format: (v: number) => string; testId?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(360);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(240, Math.round(e!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const all = series.flatMap((s) => s.values.filter((v): v is number => v != null && Number.isFinite(v)));
  const top = yMax ?? niceMax(Math.max(0, ...all));
  const W = width, H = 170, PL = 40, PR = 64, PT = 10, PB = 22;
  const n = epochs.length;
  const x = (i: number) => PL + (n <= 1 ? (W - PL - PR) / 2 : (i / (n - 1)) * (W - PL - PR));
  const y = (v: number) => PT + (1 - Math.min(1, v / (top || 1))) * (H - PT - PB);
  const yTicks = [0, top / 4, top / 2, (3 * top) / 4, top];
  const xStep = Math.max(1, Math.ceil(n / 6));
  const path = (vals: (number | null)[]) => {
    let d = '';
    let pen = false;
    vals.forEach((v, i) => {
      if (v == null || !Number.isFinite(v)) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  // End labels: keep them 14 px apart when the lines finish close together.
  const ends = series.map((s, k) => {
    const i = lastIndex(s.values);
    return i < 0 ? null : { k, i, v: s.values[i]!, ly: y(s.values[i]!) };
  }).filter((e): e is { k: number; i: number; v: number; ly: number } => !!e).sort((a, b) => a.ly - b.ly);
  for (let j = 1; j < ends.length; j++) if (ends[j]!.ly - ends[j - 1]!.ly < 14) ends[j]!.ly = ends[j - 1]!.ly + 14;
  // …and inside the plot: if the lowest one would sit on the x-axis labels, move the stack up.
  const floor = H - PB - 2;
  for (let j = ends.length - 1; j >= 0; j--) {
    const limit = j === ends.length - 1 ? floor : ends[j + 1]!.ly - 14;
    if (ends[j]!.ly > limit) ends[j]!.ly = limit;
  }

  function onMove(e: React.PointerEvent) {
    if (!n) return;
    const r = box.current!.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    setHover(Math.max(0, Math.min(n - 1, Math.round(((px - PL) / Math.max(1, W - PL - PR)) * (n - 1)))));
  }

  return (
    <div className="vchart" data-testid={testId}>
      <div className="vchart-head">
        <b>{title}</b>
        <div className="legend">
          {series.map((s) => <span key={s.label}><i style={{ background: s.color }} />{s.label}</span>)}
        </div>
      </div>
      <div className="chart" ref={box}>
        {!n ? <div className="faint vchart-empty">Aparece al terminar la primera época.</div> : (
          <svg viewBox={`0 0 ${W} ${H}`} role="img" onPointerMove={onMove} onPointerLeave={() => setHover(null)}
            aria-label={`${title}. ${series.map((s) => { const i = lastIndex(s.values); return `${s.label}: ${i < 0 ? 'sin datos' : format(s.values[i]!)}`; }).join('; ')} en la época ${epochs[n - 1]}.`}>
            {yTicks.map((t, k) => (
              <g key={k}>
                <line className={k === 0 ? 'zero-line' : 'grid-line'} x1={PL} x2={W - PR} y1={y(t)} y2={y(t)} />
                <text className="axis-label" x={PL - 6} y={y(t) + 4} textAnchor="end">{format(t)}</text>
              </g>
            ))}
            {epochs.map((ep, i) => (i % xStep === 0 || i === n - 1) && (
              <text key={ep} className="axis-label" x={x(i)} y={H - 6} textAnchor="middle">{ep}</text>
            ))}
            {series.map((s) => <path key={s.label} d={path(s.values)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />)}
            {n === 1 && series.map((s) => s.values[0] != null && <circle key={s.label} cx={x(0)} cy={y(s.values[0]!)} r={4} fill={s.color} stroke="var(--bg-elev)" strokeWidth={2} />)}
            {ends.map((e) => (
              <g key={e.k}>
                <line x1={x(e.i) + 4} x2={x(e.i) + 12} y1={e.ly} y2={e.ly} stroke={series[e.k]!.color} strokeWidth={2} strokeLinecap="round" />
                <text className="vchart-end" x={x(e.i) + 15} y={e.ly + 4}>{format(e.v)}</text>
              </g>
            ))}
            {hover != null && (
              <g>
                <line className="hover-line" x1={x(hover)} x2={x(hover)} y1={PT} y2={H - PB} />
                {series.map((s) => s.values[hover] != null && <circle key={s.label} className="hover-dot" cx={x(hover)} cy={y(s.values[hover]!)} r={4.5} style={{ fill: s.color }} />)}
              </g>
            )}
            <rect x={PL} y={0} width={Math.max(0, W - PL - PR)} height={H} fill="transparent" />
          </svg>
        )}
        {hover != null && n > 0 && (
          <div className="chart-tip" style={{ left: `${(x(hover) / W) * 100}%`, top: '8px' }}>
            <div className="faint" style={{ fontSize: 12 }}>Época {epochs[hover]}</div>
            {series.map((s) => (
              <div key={s.label} className="vchart-tip-row"><i style={{ background: s.color }} />{s.label} <b className="num">{s.values[hover] == null ? '—' : format(s.values[hover]!)}</b></div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function lastIndex(vals: (number | null)[]) {
  for (let i = vals.length - 1; i >= 0; i--) if (vals[i] != null && Number.isFinite(vals[i]!)) return i;
  return -1;
}

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
