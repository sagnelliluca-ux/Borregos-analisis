import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  clipOf, decodeChain, provisionalCsv, provisionalStats, STAT_SIDE_LABEL, STAT_SIDES, STAT_SKILLS, VISION_SKILL_LABEL,
  type DecodedAction, type StatSide, type VisionChain, type VisionSkill,
} from '@volleyscope/domain';
import { fmtMs, videoApi } from '../../lib/video/api';
import type { TrackWho } from '../../lib/vision';

export interface SeqClip { startMs: number; endMs: number; label: string }
type StatPick = { skill: VisionSkill; side: StatSide | 'all' };
const STATUS: Record<DecodedAction['status'], [string, string]> = {
  auto: ['Automática', 'badge-success'], pendiente: ['Pendiente', 'badge-warning'], confirmada: ['Confirmada', 'badge-accent'], corregida: ['Corregida', 'badge-accent'],
};

/**
 * Phase B: the provisional statistics of this video, from its action chain. Nothing is written to the match.
 * Each number opens the actions it is made of: go to one, play their clips one after the other, or save them as a
 * playlist (clips of this video, tagged «visión» and «provisional») to use in Análisis de video.
 */
export function ProvisionalStatsPanel({ chain, videoId, videoLabel, matchId, canEdit, seek, playClips, onError, who = {} }: {
  chain: VisionChain; videoId: string; videoLabel: string; matchId: string | null; canEdit: boolean;
  seek: (ms: number) => void; playClips: (clips: SeqClip[]) => void; onError: (e: unknown) => void; who?: Record<number, TrackWho>;
}) {
  const decoded = useMemo(() => decodeChain(chain), [chain]);
  const st = useMemo(() => provisionalStats(chain, decoded), [chain, decoded]);
  const [pick, setPick] = useState<StatPick | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<Record<string, string>>({});
  const vapi = useMemo(() => videoApi(), []);

  const cellOf = (p: StatPick) => (p.side === 'all' ? st.bySkill[p.skill] : st.cells[p.skill][p.side]);
  const keyOf = (p: StatPick) => `${p.skill}:${p.side}`;
  const titleOf = (p: StatPick) => `${VISION_SKILL_LABEL[p.skill]}${p.side === 'all' ? '' : ` · ${STAT_SIDE_LABEL[p.side].toLowerCase()}`}`;
  const listed = pick ? [...cellOf(pick).counted, ...cellOf(pick).pending].sort((a, b) => a.ms - b.ms) : [];
  const clipsOf = (acts: DecodedAction[]): SeqClip[] => acts.map((a) => ({ ...clipOf(a), label: `${VISION_SKILL_LABEL[a.skill]} · ${fmtMs(a.ms)}` }));

  const save = async () => {
    if (!pick || !listed.length) return;
    setSaving(true); onError(null);
    try {
      const ids: string[] = [];
      for (const a of listed) {
        const c = clipOf(a);
        const status = STATUS[a.status][0].toLowerCase();
        const { clip } = await vapi.createClip({
          videoId, startMs: c.startMs, endMs: c.endMs, skill: a.skill, tags: ['visión', 'provisional', status],
          title: `${VISION_SKILL_LABEL[a.skill]} · ${a.side ? STAT_SIDE_LABEL[a.side].toLowerCase() : 'sin lado'} · ${fmtMs(a.ms)}`.slice(0, 120),
          notes: `Detectado por volleyball_analytics · ${status} · confianza ${Math.round(a.conf * 100)} %${a.reasons.length ? ` · ${a.reasons.join(' · ')}` : ''}`.slice(0, 2000),
        });
        ids.push(clip.id);
      }
      const name = `Visión · ${titleOf(pick)} · ${videoLabel}`.slice(0, 120);
      await vapi.createPlaylist({ name, description: 'Estadística provisional de visión: no está en el partido.', items: ids.map((clipId) => ({ kind: 'clip', clipId })) });
      setSaved((s) => ({ ...s, [keyOf(pick)]: name }));
    } catch (e) { onError(e); } finally { setSaving(false); }
  };
  const download = () => {
    const blob = new Blob(['﻿' + provisionalCsv(decoded)], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `vision-provisional-${videoLabel.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'video'}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const Cell = ({ p }: { p: StatPick }) => {
    const c = cellOf(p);
    const on = pick && keyOf(pick) === keyOf(p);
    if (!c.counted.length && !c.pending.length) return <span className="faint">—</span>;
    return (
      <button type="button" className={`stat-cell ${on ? 'on' : ''}`} onClick={() => setPick(on ? null : p)} aria-pressed={!!on}
        data-testid={`stat-${p.skill}-${p.side}`} title={`${c.counted.length} cuentan · ${c.pending.length} pendientes`}>
        <b className="num">{c.counted.length}</b>{c.pending.length > 0 && <span className="stat-pend">+{c.pending.length}</span>}
      </button>
    );
  };

  return (
    <section className="panel" data-testid="vp-stats">
      <div className="panel-head"><h2>Estadística provisional</h2><span className="badge badge-warning">No está en el partido</span><div className="spacer" />
        <button className="btn btn-sm btn-ghost" onClick={download} disabled={!decoded.actions.length} data-testid="stats-csv">Descargar CSV</button>
      </div>
      <div className="panel-body stack">
        <div className="chain-summary" data-testid="stats-summary">
          <span><b className="num">{st.totals.counted}</b> cuentan</span>
          <span className="faint">{st.totals.auto} automáticas · {st.totals.reviewed} revisadas</span>
          <span><b className="num">{st.totals.pending}</b> pendientes</span>
          {st.totals.outOfPlay > 0 && <span className="faint">{st.totals.outOfPlay} toques fuera de juego (no cuentan)</span>}
        </div>
        <div className="table-wrap">
          <table className="table table-compact stats-table" data-testid="stats-table">
            <thead><tr><th>Acción</th>{STAT_SIDES.map((s) => <th key={s} className="num">{STAT_SIDE_LABEL[s]}</th>)}<th className="num">Total</th></tr></thead>
            <tbody>{STAT_SKILLS.map((k) => (
              <tr key={k}><td>{VISION_SKILL_LABEL[k]}</td>
                {STAT_SIDES.map((s) => <td key={s} className="num"><Cell p={{ skill: k, side: s }} /></td>)}
                <td className="num"><Cell p={{ skill: k, side: 'all' }} /></td></tr>
            ))}</tbody>
          </table>
        </div>
        <div className="faint">Cada cifra: las acciones que <b>cuentan</b> (automáticas y revisadas por ti); en gris, <b>+pendientes</b> que aún no cuentan. Toca una cifra para ver sus momentos y clips.</div>
        <div data-testid="stats-rallies">{st.rallies.count
          ? <><b className="num">{st.rallies.count}</b> rallies {st.rallies.fromGameState ? 'del estado de juego' : 'por los contactos'}
              {st.rallies.meanS != null && <> · duración media <b className="num">{String(st.rallies.meanS).replace('.', ',')} s</b>, el más largo {String(st.rallies.longestS).replace('.', ',')} s</>}
              {' '}· sacó el lado cercano en {st.rallies.serveSide.near}, el lejano en {st.rallies.serveSide.far}{st.rallies.serveSide.unknown ? `, sin saber en ${st.rallies.serveSide.unknown}` : ''}</>
          : <span className="faint">Sin rallies: falta el estado de juego.</span>}</div>

        {pick && <div className="stats-detail stack" data-testid="stats-detail">
          <div className="row-wrap"><b>{titleOf(pick)}</b><span className="faint">{cellOf(pick).counted.length} cuentan · {cellOf(pick).pending.length} pendientes</span><div className="spacer" />
            <button className="btn btn-sm btn-tinted" onClick={() => playClips(clipsOf(listed))} data-testid="stats-play">Reproducir {listed.length === 1 ? 'el clip' : `los ${listed.length} clips`}</button>
            {canEdit && matchId && (saved[keyOf(pick)]
              ? <Link className="btn btn-sm btn-ghost" to={`/analysis?match=${matchId}&video=${videoId}&tab=playlists`} data-testid="stats-saved">Ver la lista en Análisis de video</Link>
              : <button className="btn btn-sm btn-ghost" disabled={saving} onClick={save} data-testid="stats-save">{saving ? 'Guardando…' : 'Guardar como lista de reproducción'}</button>)}
          </div>
          {saved[keyOf(pick)] && <div className="text-success">Guardada: «{saved[keyOf(pick)]}» con {listed.length} clips de este video (etiquetados «visión» y «provisional»).</div>}
          <div className="vp-list">{listed.map((a) => (
            <button key={a.id} className="vp-item" onClick={() => seek(clipOf(a).startMs)} data-testid="stats-item">
              <span className="num">{fmtMs(a.ms)}</span><b>{VISION_SKILL_LABEL[a.skill]}</b>
              <span className="faint">rally {a.rally + 1}{a.track != null ? (who[a.track]?.confirmed ? ` · ${who[a.track]!.label}` : ` · seguimiento #${a.track}`) : ''}</span>
              <span className={`lvl lvl-${a.level}`}>{Math.round(a.conf * 100)} %</span>
              <span className={`badge ${STATUS[a.status][1]}`}>{STATUS[a.status][0]}</span>
            </button>
          ))}</div>
        </div>}
        <ul className="stats-caveats faint" data-testid="stats-caveats">{st.caveats.map((c) => <li key={c}>{c}</li>)}</ul>
      </div>
    </section>
  );
}
