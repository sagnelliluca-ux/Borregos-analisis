import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { summarizeActions } from '@volleyscope/domain';
import { useSeason } from '../../lib/season';
import { useAnalysis } from '../../lib/video/useAnalysis';
import { fmtMs } from '../../lib/video/api';
import { StatTile } from '../ui';

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '—');

/** Player video page block: counters from recorded actions, video collections and comparison. */
export function PlayerVideoSection({ playerId }: { playerId: string }) {
  const { season } = useSeason();
  const nav = useNavigate();
  const A = useAnalysis({ seasonId: season?.id ?? null });
  const mine = useMemo(() => A.actions.filter((a) => a.playerId === playerId), [A.actions, playerId]);
  const s = summarizeActions(mine);
  const [other, setOther] = useState('');
  const teammates = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of A.actions) if (a.playerId && a.playerId !== playerId) m.set(a.playerId, `${a.jerseyNumber != null ? `#${a.jerseyNumber} ` : ''}${a.playerName} (${a.teamShort})`);
    return [...m.entries()].sort((x, y) => x[1].localeCompare(y[1]));
  }, [A.actions, playerId]);
  const skillsWithVideo = useMemo(() => {
    const m = new Map<string, { label: string; n: number; v: number }>();
    for (const a of mine) { const e = m.get(a.skill) ?? { label: a.skillLabel, n: 0, v: 0 }; e.n++; if (a.media) e.v++; m.set(a.skill, e); }
    return [...m.entries()];
  }, [mine]);
  const base = `/analysis?player=${playerId}`;
  const recent = mine.filter((a) => a.media).slice(-6).reverse();

  return (
    <div className="panel" data-testid="player-video">
      <div className="panel-head">
        <h2>Video y estadísticas</h2>
        <span style={{ flex: 1 }} />
        <Link className="btn btn-sm btn-primary" to={base}>Ver todas sus acciones</Link>
      </div>
      <div className="panel-body stack">
        {A.isLoading ? <div className="skeleton" style={{ height: 120 }} /> : !mine.length ? (
          <div className="empty"><b>Sin acciones registradas esta temporada</b>Cuando se haga scouting de sus partidos, aquí aparecerán sus estadísticas y videos.</div>
        ) : (
          <>
            <div className="grid grid-4">
              <StatTile label="Acciones" value={mine.length} hint={`${mine.filter((a) => a.media).length} con video`} />
              <StatTile label="Ataque: puntos / intentos" value={`${s.attack.kill}/${s.attack.att}`} hint={`Eficacia ${s.attack.att ? Math.round(((s.attack.kill - s.attack.err - s.attack.blocked) / s.attack.att) * 100) : 0}%`} />
              <StatTile label="Saque: aces / errores" value={`${s.serve.ace}/${s.serve.err}`} hint={`${s.serve.att} saques`} />
              <StatTile label="Recepción positiva" value={pct(s.reception.positive, s.reception.att)} hint={`${s.reception.att} recepciones · ${s.reception.err} errores`} />
            </div>
            <div>
              <h3 className="h3">Colecciones de video</h3>
              <div className="chips chips-sm">
                {skillsWithVideo.map(([k, e]) => <Link key={k} className="chip" to={`${base}&skill=${k}`}>{e.label}<span className="chip-count">{e.v}/{e.n}</span></Link>)}
                <Link className="chip" to={`${base}&cat=point`}>Puntos</Link>
                <Link className="chip" to={`${base}&cat=error`}>Errores</Link>
              </div>
            </div>
            {recent.length > 0 && (
              <div>
                <h3 className="h3">Últimas acciones con video</h3>
                <div className="rlist">
                  {recent.map((a) => (
                    <Link key={a.id} className="ritem ritem-main" to={`${base}&match=${a.matchId}&video=${a.media!.videoId}`}>
                      <b>{a.skillLabel} · {a.evaluationLabel}</b>
                      <span className="faint num">vs {a.opponentName} · Set {a.setNumber} · {a.scoreBefore.H}–{a.scoreBefore.A} · {fmtMs(a.media!.mediaMs)}</span>
                    </Link>
                  ))}
                </div>
              </div>
            )}
            <div className="row-wrap">
              <span className="dim" style={{ fontSize: 13 }}>Comparar con</span>
              <select className="input input-sm" style={{ maxWidth: 280 }} value={other} onChange={(e) => setOther(e.target.value)} aria-label="Jugador para comparar">
                <option value="">Elige un jugador…</option>
                {teammates.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
              </select>
              <button className="btn btn-sm" disabled={!other} onClick={() => nav(`/analysis?player=${playerId},${other}&tab=compare`)}>Comparar</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
