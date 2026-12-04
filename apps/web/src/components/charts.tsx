import { useEffect, useMemo, useRef, useState } from 'react';
import type { MatchState, Side } from '@volleyscope/domain';

/**
 * Lead chart: how far ahead the reference team was after every rally.
 * One measure, one axis, zero baseline. The area above zero (reference team ahead)
 * and below zero (opponent ahead) use the validated own/rival pair; the legend names
 * both, and the hover readout gives the exact score, so colour is never the only cue.
 */
export function LeadChart({ state, refSide, refName, otherName, setNumber }: {
  state: MatchState; refSide: Side; refName: string; otherName: string; setNumber: number | null;
}) {
  const other: Side = refSide === 'H' ? 'A' : 'H';
  const points = useMemo(() => {
    const out: { i: number; set: number; rally: number; lead: number; H: number; A: number }[] = [];
    const sets = state.sets.filter((s) => setNumber == null || s.number === setNumber);
    let i = 0;
    for (const s of sets) {
      const score = { H: 0, A: 0 };
      out.push({ i: i++, set: s.number, rally: 0, lead: 0, H: 0, A: 0 });
      for (const r of state.rallies.filter((x) => x.setNumber === s.number && x.winner)) {
        score[r.winner!]++;
        out.push({ i: i++, set: s.number, rally: r.number, lead: score[refSide] - score[other], H: score.H, A: score.A });
      }
    }
    return out;
  }, [state, refSide, other, setNumber]);

  const [hover, setHover] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // Draw at the real pixel width so labels keep their true size at any layout width.
  const [width, setWidth] = useState(800);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, Math.round(e!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [points.length >= 2]);
  if (points.length < 2) return <div className="faint" style={{ fontSize: 14, padding: '24px 0' }}>El gráfico aparecerá en cuanto se jueguen los primeros rallies.</div>;

  const W = width, H = 220, PL = 34, PR = 8, PT = 10, PB = 24;
  const maxAbs = Math.max(3, ...points.map((p) => Math.abs(p.lead)));
  const x = (i: number) => PL + (i / Math.max(1, points.length - 1)) * (W - PL - PR);
  const y = (v: number) => PT + ((maxAbs - v) / (2 * maxAbs)) * (H - PT - PB);
  const zero = y(0);
  const line = points.map((p, k) => `${k ? 'L' : 'M'}${x(p.i).toFixed(1)},${y(p.lead).toFixed(1)}`).join('');
  const area = `${line}L${x(points[points.length - 1]!.i)},${zero}L${x(0)},${zero}Z`;
  const ticks = [maxAbs, Math.round(maxAbs / 2), 0, -Math.round(maxAbs / 2), -maxAbs].filter((v, k, a) => a.indexOf(v) === k);
  const setStarts = points.filter((p, k) => k > 0 && p.rally === 0);
  const hp = hover != null ? points[hover] : null;
  const last = points[points.length - 1]!;
  const peak = points.reduce((m, p) => (p.lead > m ? p.lead : m), 0);
  const trough = points.reduce((m, p) => (p.lead < m ? p.lead : m), 0);

  function onMove(e: React.PointerEvent) {
    const r = box.current!.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const k = Math.round(((px - PL) / (W - PL - PR)) * (points.length - 1));
    setHover(Math.max(0, Math.min(points.length - 1, k)));
  }

  return (
    <div className="chart" ref={box}>
      <div className="legend" style={{ marginBottom: 10 }}>
        <span><i style={{ background: 'var(--series-own)' }} />Ventaja {refName}</span>
        <span><i style={{ background: 'var(--series-rival)' }} />Ventaja {otherName}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img"
        aria-label={`Evolución del marcador. Máxima ventaja de ${refName}: ${peak}; de ${otherName}: ${-trough}. Situación final: ${last.H}–${last.A}.`}
        onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        <defs>
          <clipPath id="lead-above"><rect x="0" y="0" width={W} height={zero} /></clipPath>
          <clipPath id="lead-below"><rect x="0" y={zero} width={W} height={H - zero} /></clipPath>
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line className={t === 0 ? 'zero-line' : 'grid-line'} x1={PL} x2={W - PR} y1={y(t)} y2={y(t)} />
            <text className="axis-label" x={PL - 8} y={y(t) + 4} textAnchor="end">{t > 0 ? `+${t}` : t}</text>
          </g>
        ))}
        {setStarts.map((p) => <line key={p.i} className="set-sep" x1={x(p.i)} x2={x(p.i)} y1={PT} y2={H - PB} />)}
        {(setNumber == null ? state.sets : state.sets.filter((s) => s.number === setNumber)).map((s) => {
          const first = points.find((p) => p.set === s.number)!;
          return <text key={s.number} className="axis-label" x={x(first.i) + 4} y={H - 6}>Set {s.number}</text>;
        })}
        <path className="area-own" d={area} clipPath="url(#lead-above)" />
        <path className="area-rival" d={area} clipPath="url(#lead-below)" />
        <path className="series" d={line} />
        {hp && (
          <g>
            <line className="hover-line" x1={x(hp.i)} x2={x(hp.i)} y1={PT} y2={H - PB} />
            <circle className="hover-dot" cx={x(hp.i)} cy={y(hp.lead)} r={5} />
          </g>
        )}
        <rect x={PL} y={0} width={W - PL - PR} height={H} fill="transparent" />
      </svg>
      {hp && (
        <div className="chart-tip" style={{ left: `${(x(hp.i) / W) * 100}%`, top: `${(y(hp.lead) / H) * 100}%` }}>
          <div className="faint" style={{ fontSize: 12 }}>Set {hp.set}{hp.rally ? ` · rally ${hp.rally}` : ' · inicio'}</div>
          <b className="num" style={{ fontSize: 15 }}>{hp.H}–{hp.A}</b>
        </div>
      )}
    </div>
  );
}

export interface MeterMetric {
  name: string;
  hint: string;
  kind: 'ratio' | 'efficiency' | 'count';
  own: number | null;
  rival: number | null;
  ownDetail?: string;
  rivalDetail?: string;
}

/**
 * Comparison meters: one row per metric, own team vs rival, same scale per row.
 * Ratios run 0–100 %, efficiencies are diverging around a centred zero (−1…+1),
 * counts share the larger of the two as full scale. Values are always printed.
 */
export function ComparisonMeters({ metrics, ownLabel, rivalLabel, compact }: { metrics: MeterMetric[]; ownLabel: string; rivalLabel: string; compact?: boolean }) {
  const fmt = (m: MeterMetric, v: number | null) => {
    if (v == null) return '—';
    if (m.kind === 'ratio') return `${Math.round(v * 100)}%`;
    if (m.kind === 'efficiency') return (v >= 0 ? '+' : '') + v.toFixed(2);
    return String(v);
  };
  const bar = (m: MeterMetric, v: number | null, cls: 'own' | 'rival') => {
    if (v == null) return <div className="meter-track" />;
    if (m.kind === 'efficiency') {
      const w = Math.min(1, Math.abs(v)) * 50;
      return <div className="meter-track diverging"><div className={`meter-fill ${cls}`} style={{ left: v >= 0 ? '50%' : `${50 - w}%`, width: `${w}%` }} /></div>;
    }
    const max = m.kind === 'ratio' ? 1 : Math.max(1, m.own ?? 0, m.rival ?? 0);
    return <div className="meter-track"><div className={`meter-fill ${cls}`} style={{ width: `${(v / max) * 100}%` }} /></div>;
  };
  // Compact: one line per metric — own value · both bars · rival value (the hint goes in the tooltip).
  if (compact) {
    return (
      <div className="meters compact" role="table" aria-label={`Comparativa ${ownLabel} y ${rivalLabel}`}>
        {metrics.map((m) => (
          <div key={m.name} className="cmeter" role="row" title={m.hint}>
            <span className="cmeter-n" role="rowheader">{m.name}</span>
            <span className="cmeter-v own" role="cell" title={m.ownDetail}>{fmt(m, m.own)}</span>
            <span className="cmeter-bars" aria-hidden>{bar(m, m.own, 'own')}{bar(m, m.rival, 'rival')}</span>
            <span className="cmeter-v rival" role="cell" title={m.rivalDetail}>{fmt(m, m.rival)}</span>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="meters">
      <div className="legend">
        <span><i style={{ background: 'var(--series-own)' }} />{ownLabel}</span>
        <span><i style={{ background: 'var(--series-rival)' }} />{rivalLabel}</span>
      </div>
      {metrics.map((m) => (
        <div key={m.name} className="meter-row">
          <div className="meter-name">{m.name}<small>{m.hint}</small></div>
          <div className="meter-pair">
            <div className="meter-line" title={m.ownDetail}><span className="who">{ownLabel}</span>{bar(m, m.own, 'own')}<span className="val">{fmt(m, m.own)}</span></div>
            <div className="meter-line" title={m.rivalDetail}><span className="who">{rivalLabel}</span>{bar(m, m.rival, 'rival')}<span className="val">{fmt(m, m.rival)}</span></div>
          </div>
        </div>
      ))}
    </div>
  );
}
