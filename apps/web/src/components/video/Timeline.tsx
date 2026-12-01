import { useMemo, useRef, useState } from 'react';
import type { AnalysisAction } from '@volleyscope/domain';
import { fmtMs } from '../../lib/video/api';
import { Segmented } from '../ui';

export const SKILL_META: Record<string, { letter: string; cls: string }> = {
  serve: { letter: 'S', cls: 'sk-serve' }, reception: { letter: 'R', cls: 'sk-reception' }, set: { letter: 'C', cls: 'sk-set' },
  attack: { letter: 'A', cls: 'sk-attack' }, block: { letter: 'B', cls: 'sk-block' }, dig: { letter: 'D', cls: 'sk-dig' },
  freeball: { letter: 'F', cls: 'sk-freeball' }, fault: { letter: 'E', cls: 'sk-fault' },
};
const WINDOWS = [{ value: 0, label: 'Todo' }, { value: 600_000, label: '10 min' }, { value: 120_000, label: '2 min' }, { value: 30_000, label: '30 s' }];

/**
 * Interactive timeline: one marker per action at its video position, coloured by skill with the skill
 * letter as a second cue; points get a ring, errors are dimmed and struck. Click a marker to jump
 * (Shift/Ctrl adds to the selection), click the track to seek, zoom follows the playhead.
 */
export function Timeline({ actions, durationMs, currentMs, selected, onSeek, onSelect, visibleSkills }: {
  actions: AnalysisAction[]; durationMs: number; currentMs: number; selected: Set<string>;
  onSeek: (ms: number) => void; onSelect: (a: AnalysisAction, additive: boolean) => void; visibleSkills?: Set<string>;
}) {
  const [win, setWin] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  const span = win && durationMs > win ? win : durationMs || 1;
  // Page the window so the playhead stays visible.
  const start = win && durationMs > win ? Math.min(Math.max(0, Math.floor(currentMs / span) * span), Math.max(0, durationMs - span)) : 0;
  const pct = (ms: number) => ((ms - start) / span) * 100;
  const shown = useMemo(() => actions.filter((a) => a.media && (!visibleSkills || visibleSkills.has(a.skill))), [actions, visibleSkills]);
  const inWindow = shown.filter((a) => a.media!.mediaMs >= start && a.media!.mediaMs <= start + span);
  const rallies = useMemo(() => {
    const firsts = new Map<string, number>();
    for (const a of shown) { const t = a.media!.mediaMs; if (!firsts.has(a.rallyId) || t < firsts.get(a.rallyId)!) firsts.set(a.rallyId, t); }
    return [...firsts.values()].sort((x, y) => x - y);
  }, [shown]);
  const setStarts = useMemo(() => {
    const m = new Map<number, number>();
    for (const a of shown) if (!m.has(a.setNumber) || a.media!.mediaMs < m.get(a.setNumber)!) m.set(a.setNumber, a.media!.mediaMs);
    return [...m.entries()];
  }, [shown]);
  const prevRally = () => { const t = [...rallies].reverse().find((r) => r < currentMs - 1500); if (t != null) onSeek(t); };
  const nextRally = () => { const t = rallies.find((r) => r > currentMs + 500); if (t != null) onSeek(t); };
  const ticks = useMemo(() => {
    const step = span > 1_800_000 ? 600_000 : span > 600_000 ? 120_000 : span > 120_000 ? 30_000 : 5_000;
    const out = [];
    for (let t = Math.ceil(start / step) * step; t <= start + span; t += step) out.push(t);
    return out;
  }, [start, span]);

  return (
    <div className="timeline" data-testid="timeline">
      <div className="timeline-head">
        <button className="btn btn-sm btn-ghost" onClick={prevRally} disabled={!rallies.length}>‹ Rally anterior</button>
        <button className="btn btn-sm btn-ghost" onClick={nextRally} disabled={!rallies.length}>Rally siguiente ›</button>
        <span className="faint num" style={{ fontSize: 12 }}>{inWindow.length} de {shown.length} acciones visibles</span>
        <span style={{ flex: 1 }} />
        <Segmented label="Zoom" value={win} options={WINDOWS} onChange={setWin} />
      </div>
      <div
        ref={track} className="timeline-track" role="slider" aria-label="Línea de tiempo del partido" aria-valuemin={0} aria-valuemax={Math.round(durationMs)} aria-valuenow={Math.round(currentMs)}
        onClick={(e) => { if (e.target !== e.currentTarget && !(e.target as HTMLElement).classList.contains('timeline-axis')) return; const r = track.current!.getBoundingClientRect(); onSeek(start + ((e.clientX - r.left) / r.width) * span); }}
      >
        {ticks.map((t) => <span key={t} className="timeline-tick" style={{ left: `${pct(t)}%` }}><i>{fmtMs(t)}</i></span>)}
        {setStarts.filter(([, t]) => t >= start && t <= start + span).map(([n, t]) => <span key={n} className="timeline-set" style={{ left: `${pct(t)}%` }}>Set {n}</span>)}
        {inWindow.map((a) => {
          const meta = SKILL_META[a.skill] ?? { letter: '·', cls: 'sk-fault' };
          return (
            <button
              key={a.id} className={`timeline-marker ${meta.cls} ${a.outcome === 'point' ? 'is-point' : ''} ${a.outcome === 'error' ? 'is-error' : ''} ${selected.has(a.id) ? 'is-selected' : ''} ${a.own ? '' : 'is-rival'}`}
              style={{ left: `${pct(a.media!.mediaMs)}%` }}
              onClick={(e) => { e.stopPropagation(); onSelect(a, e.shiftKey || e.ctrlKey || e.metaKey); }}
              title={`${fmtMs(a.media!.mediaMs)} · ${a.teamShort} ${a.jerseyNumber != null ? `#${a.jerseyNumber} ` : ''}${a.skillLabel} · ${a.evaluationLabel}`}
              aria-label={`${a.skillLabel} ${a.evaluationLabel}, ${a.teamShort}, ${fmtMs(a.media!.mediaMs)}`}
            >{meta.letter}</button>
          );
        })}
        <span className="timeline-axis" />
        <span className="timeline-playhead" style={{ left: `${Math.min(100, Math.max(0, pct(currentMs)))}%` }} />
      </div>
      <div className="legend" style={{ marginTop: 8 }}>
        {Object.entries(SKILL_META).map(([k, m]) => <span key={k}><i className={m.cls} style={{ background: 'var(--sk)' }} />{m.letter} · {SKILL_LABEL[k]}</span>)}
        <span><i style={{ background: 'transparent', boxShadow: '0 0 0 2px var(--text)' }} />Punto</span>
        <span><i style={{ background: 'var(--text-faint)', opacity: 0.5 }} />Error</span>
        <span><i style={{ background: 'transparent', border: '1.5px dashed var(--text-faint)' }} />Rival (abajo)</span>
      </div>
    </div>
  );
}
const SKILL_LABEL: Record<string, string> = { serve: 'Saque', reception: 'Recepción', set: 'Colocación', attack: 'Ataque', block: 'Bloqueo', dig: 'Defensa', freeball: 'Free ball', fault: 'Error' };
