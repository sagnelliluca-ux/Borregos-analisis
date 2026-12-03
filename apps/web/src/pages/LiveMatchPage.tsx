import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { SLOTS, computeStats, formulas, rotationOf, type MatchMedia, type MatchState, type PlayerLine, type Side, type TeamLine } from '@volleyscope/domain';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/i18n';
import { useLiveMatch, type Bootstrap, type RosterPlayer } from '../lib/live/useLiveMatch';
import type { LiveSync, SyncSnapshot } from '../lib/live/sync';
import { CurrentServerCard, RotationPanel } from '../components/RotationPanel';
import { SetStartPanel, SyncBadge, describeAction, eff, ownSide, pct, playerIndex, teamColor, teamName, teamOf, teamShort } from '../components/live';
import { ComparisonMeters, LeadChart, type MeterMetric } from '../components/charts';
import { BrandLogo, ErrorAlert, Icon, Segmented } from '../components/ui';
import { StudioPanel } from '../components/video/StudioPanel';

/** Desktop match center: scoreboard, connected devices, live statistics and the rally feed. */
export function LiveMatchPage() {
  const { id } = useParams() as { id: string };
  const live = useLiveMatch(id, null, 'Ordenador', 'studio');
  const { boot, bootError, state, snap, sync } = live;
  if (bootError) return <div className="page"><ErrorAlert error={bootError} /></div>;
  if (!boot || !state || !snap || !sync) {
    return <div className="page"><div className="skeleton" style={{ height: 60, width: 420 }} /><div className="skeleton" style={{ height: 180 }} /><div className="skeleton" style={{ height: 420 }} /></div>;
  }
  return <Live boot={boot} state={state} snap={snap} sync={sync} />;
}

function Live({ boot, state, snap, sync }: { boot: Bootstrap; state: MatchState; snap: SyncSnapshot; sync: LiveSync }) {
  const set = state.sets[state.sets.length - 1];
  const canWrite = boot.you.canWrite;
  const qc = useQueryClient();
  const [finished, setFinished] = useState(boot.match.status === 'finished');
  const finish = useMutation({
    mutationFn: () => api.post(`/live/${boot.match.id}/status`, { status: 'finished' }),
    onSuccess: () => { setFinished(true); qc.invalidateQueries({ queryKey: ['matches'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); },
  });

  // Video of the match: what the set in play chose; while preparing a set, what is being chosen now
  // (so the phone camera can be connected before confirming).
  const [mediaDraft, setMediaDraft] = useState<MatchMedia | null>(null);
  const preparing = canWrite && state.phase !== 'in_set' && state.phase !== 'finished';
  const media: MatchMedia | null = preparing ? mediaDraft : (set?.media ?? null);

  return (
    <div className="page" style={{ maxWidth: 1760 }}>
      <div className="page-head">
        <div>
          <div className="crumbs"><Link to="/matches">Partidos</Link> › Centro de partido</div>
          <h1 className="large-title">{boot.match.homeName} <span className="faint">–</span> {boot.match.awayName}</h1>
          <p className="subtitle">{[boot.match.competition, boot.match.venue, fmtDateTime(boot.match.scheduledAt)].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="spacer" />
        <SyncBadge status={snap.status} pending={snap.pendingCount} />
        <Link className="btn" to={`/analysis?match=${boot.match.id}`}><Icon name="video" size={16} /> Video</Link>
        {state.sets.length > 0 && <Link className={`btn ${state.phase === 'finished' ? 'btn-primary' : ''}`} to={`/matches/${boot.match.id}/report`} data-testid="open-report">Reporte del partido</Link>}
        {canWrite && <Link className="btn btn-tinted" to={`/scout/${boot.match.id}`} target="_blank"><Icon name="tablet" size={16} /> Abrir controlador</Link>}
        {canWrite && state.phase === 'finished' && !finished && (
          <button className="btn btn-primary" disabled={finish.isPending} onClick={() => finish.mutate()}>Cerrar partido</button>
        )}
      </div>
      {state.phase === 'finished' && (
        <div className="alert alert-info live-final" data-testid="report-ready">
          <b>Partido terminado.</b> El reporte oficial del partido (formato P-2) está listo.
          <Link className="btn btn-sm btn-primary" to={`/matches/${boot.match.id}/report`}>Ver e imprimir reporte</Link>
        </div>
      )}

      <div className="panel hero live-score" data-testid="scoreboard">
        <ScoreSide boot={boot} side="H" state={state} />
        <div className="live-center">
          <BrandLogo height={28} officialOnly />
          <div className="faint" style={{ fontSize: 12, fontWeight: 600, letterSpacing: '0.08em' }}>{state.phase === 'finished' ? 'FINAL' : set ? `SET ${set.number}` : 'SIN EMPEZAR'}</div>
          <div className="live-sets" data-testid="sets">{state.setsWon.H} – {state.setsWon.A}</div>
          <div className="set-chips">{state.sets.filter((s) => s.winner).map((s) => <span key={s.number}>{s.score.H}-{s.score.A}</span>)}</div>
        </div>
        <ScoreSide boot={boot} side="A" state={state} />
      </div>

      {/* Before each set: the starting lineups get the full width (never squeezed into a side column). */}
      {canWrite && state.phase !== 'in_set' && state.phase !== 'finished' && (
        <div className="panel live-setup" data-testid="live-setup">
          <div className="panel-body"><SetStartPanel boot={boot} state={state} canWrite onStart={(p) => sync.record(p)} onMediaChange={setMediaDraft} /></div>
        </div>
      )}

      {/* Live video: its own row, centred and large. */}
      {canWrite && <div className="live-video-row"><StudioPanel boot={boot} state={state} snap={snap} sync={sync} media={media} /></div>}

      <div className="live-grid">
        <div className="live-col">
          {canWrite && <ConnectPanel matchId={boot.match.id} snap={snap} />}
          {state.phase === 'in_set' && (
            <div className="panel" data-testid="rotation-panel">
              <div className="panel-head"><h2>Rotación y saque</h2></div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <CurrentServerCard boot={boot} state={state} />
                {(['H', 'A'] as const).map((s) => <RotationPanel key={s} boot={boot} state={state} side={s} canWrite={canWrite} onRecord={(p) => void sync.record(p)} />)}
              </div>
            </div>
          )}
          {canWrite && state.phase === 'in_set' && <SubstitutionPanel boot={boot} state={state} sync={sync} />}
          {(state.warnings.length > 0 || state.rejected.length > 0) && <IssuesPanel state={state} />}
        </div>
        <div className="live-col live-main">
          <StatsPanel boot={boot} state={state} />
        </div>
        <div className="feed-col"><FeedPanel boot={boot} state={state} sync={sync} canWrite={canWrite} /></div>
      </div>
    </div>
  );
}

function ScoreSide({ boot, side, state }: { boot: Bootstrap; side: Side; state: MatchState }) {
  const set = state.sets[state.sets.length - 1];
  const serving = !!set && set.winner == null && set.servingSide === side;
  const points = set?.score[side] ?? 0;
  return (
    <div className={`live-team ${side === 'A' ? 'away' : ''}`}>
      <div className="team-abbr" style={{ background: teamColor(boot, side), width: 52, height: 52, borderRadius: 15 }}>{teamShort(boot, side)}</div>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div className="live-team-name">{teamName(boot, side)}</div>
        <div className="faint" style={{ fontSize: 13 }}>{set ? `Rotación P${rotationOf(set, side)}` : '—'}{serving ? ' · al saque' : ''}</div>
      </div>
      <span className={`serve-dot ${serving ? '' : 'off'}`} aria-hidden />
      {/* Re-keyed on change so the number plays its update animation. */}
      <span key={points} className={`live-points ${points ? 'bump' : ''}`} data-testid={`points-${side}`}>{points}</span>
    </div>
  );
}

// ───────────── Device connection ─────────────
interface SessionInfo {
  session: { code: string; secret: string; expiresAt: string } | null;
  devices: { deviceId: string; label: string; kind: string; online: boolean }[];
}

function ConnectPanel({ matchId, snap }: { matchId: string; snap: SyncSnapshot }) {
  const qc = useQueryClient();
  const key = ['live-session', matchId];
  const info = useQuery({ queryKey: key, queryFn: () => api.get<SessionInfo>(`/live/${matchId}/session`) });
  const net = useQuery({ queryKey: ['live-network'], queryFn: () => api.get<{ addresses: string[]; publicUrl: string | null }>('/live/network'), staleTime: Infinity });
  const open = useMutation({ mutationFn: () => api.post(`/live/${matchId}/session`), onSuccess: () => qc.invalidateQueries({ queryKey: key }) });
  const close = useMutation({ mutationFn: () => api.del(`/live/${matchId}/session`), onSuccess: () => qc.invalidateQueries({ queryKey: key }) });
  const revoke = useMutation({ mutationFn: (d: string) => api.del(`/live/${matchId}/devices/${d}`), onSuccess: () => qc.invalidateQueries({ queryKey: key }) });

  const presenceKey = snap.presence.map((p) => p.deviceId).sort().join(',');
  useEffect(() => { void qc.invalidateQueries({ queryKey: key }); }, [presenceKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const s = info.data?.session;
  const local = ['localhost', '127.0.0.1', '::1'].includes(location.hostname);
  const lan = net.data?.addresses[0];
  const base = net.data?.publicUrl ?? (local && lan ? `${location.protocol}//${lan}${location.port ? `:${location.port}` : ''}` : location.origin);
  const url = s ? `${base}/join?code=${s.code}&k=${encodeURIComponent(s.secret)}` : '';
  const [svg, setSvg] = useState('');
  useEffect(() => {
    if (!url) { setSvg(''); return; }
    QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0b0d12', light: '#ffffff' } }).then(setSvg).catch(() => setSvg(''));
  }, [url]);
  const online = new Set(snap.presence.map((p) => p.deviceId));
  const devices = (info.data?.devices ?? []).filter((d) => d.kind !== 'desktop');

  return (
    <div className="panel">
      <div className="panel-head"><h2>Dispositivos</h2><div className="spacer" /><span className="badge num" data-testid="online-count">{snap.presence.length} en línea</span></div>
      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <ErrorAlert error={info.error || open.error || close.error || revoke.error} />
        {!s ? (
          <>
            <p className="dim" style={{ margin: 0, fontSize: 14 }}>Conecta un móvil o una iPad para registrar acciones. Todo se sincroniza al instante.</p>
            <button className="btn btn-primary" onClick={() => open.mutate()} disabled={open.isPending}><Icon name="qr" size={16} /> Conectar dispositivos</button>
          </>
        ) : (
          <>
            <div className="qr-box" aria-label="Código QR para unirse" dangerouslySetInnerHTML={{ __html: svg }} />
            <div style={{ textAlign: 'center' }}>
              <div className="faint" style={{ fontSize: 12 }}>o introduce el código en <span className="num">{base.replace(/^https?:\/\//, '')}/join</span></div>
              <div className="join-code" data-testid="join-code">{s.code}</div>
            </div>
            {local && !lan && !net.data?.publicUrl && <div className="alert alert-warning">Esta pantalla usa «localhost»: los móviles no podrán abrir el QR. Abre la app con la IP de este ordenador en la red Wi-Fi.</div>}
            <div>
              {devices.length === 0 && <div className="faint" style={{ fontSize: 13 }}>Ningún móvil o tablet conectado todavía.</div>}
              {devices.map((d) => (
                <div key={d.deviceId} className="device-row" data-testid="device-row">
                  <span className={`dot ${online.has(d.deviceId) ? 'on' : ''}`} />
                  <Icon name={d.kind === 'tablet' ? 'tablet' : 'phone'} size={16} />
                  <span style={{ fontWeight: 500 }}>{d.label}</span>
                  <span className="faint" style={{ fontSize: 12 }}>{online.has(d.deviceId) ? 'en línea' : 'desconectado'}</span>
                  <button className="btn btn-sm btn-ghost" style={{ marginLeft: 'auto', color: 'var(--danger)' }} onClick={() => confirm(`¿Quitar el acceso de «${d.label}»?`) && revoke.mutate(d.deviceId)}>Quitar</button>
                </div>
              ))}
            </div>
            <div className="faint" style={{ fontSize: 12 }}>Caduca: {fmtDateTime(s.expiresAt)}</div>
            <button className="btn btn-danger btn-sm" onClick={() => confirm('Cerrar la sesión desconecta todos los móviles y tablets. ¿Continuar?') && close.mutate()}>Cerrar sesión compartida</button>
          </>
        )}
      </div>
    </div>
  );
}

// ───────────── Statistics ─────────────
function StatsPanel({ boot, state }: { boot: Bootstrap; state: MatchState }) {
  const [setFilter, setSetFilter] = useState<number>(0);
  const stats = useMemo(() => computeStats(state, boot.dictionary, setFilter ? { setNumber: setFilter } : {}), [state, boot, setFilter]);
  const players = useMemo(() => playerIndex(boot), [boot]);
  const us = ownSide(boot);
  const them: Side = us === 'H' ? 'A' : 'H';
  const o = stats.teams[us], r = stats.teams[them];
  const metrics: MeterMetric[] = [
    { name: 'Side-out', hint: 'rallies ganados recibiendo', kind: 'ratio', own: formulas.ratio(o.sideOut), rival: formulas.ratio(r.sideOut), ownDetail: `${o.sideOut.won}/${o.sideOut.opportunities}`, rivalDetail: `${r.sideOut.won}/${r.sideOut.opportunities}` },
    { name: 'Break-point', hint: 'rallies ganados sacando', kind: 'ratio', own: formulas.ratio(o.breakPoint), rival: formulas.ratio(r.breakPoint), ownDetail: `${o.breakPoint.won}/${o.breakPoint.opportunities}`, rivalDetail: `${r.breakPoint.won}/${r.breakPoint.opportunities}` },
    { name: 'Recepción positiva', hint: '(perfectas + positivas) / recepciones', kind: 'ratio', own: formulas.receptionPositivePct(o.reception), rival: formulas.receptionPositivePct(r.reception) },
    { name: 'Eficacia de ataque', hint: '(puntos − errores − bloqueados) / ataques', kind: 'efficiency', own: formulas.attackEfficiency(o.attack), rival: formulas.attackEfficiency(r.attack) },
    { name: 'Puntos directos', hint: 'ataque + ace + bloqueo', kind: 'count', own: o.points, rival: r.points },
    { name: 'Errores', hint: 'puntos regalados al rival', kind: 'count', own: o.errorsGiven, rival: r.errorsGiven },
  ];
  const options = [{ value: 0, label: 'Partido' }, ...state.sets.map((s) => ({ value: s.number, label: `Set ${s.number}` }))];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <h2>Estadísticas</h2>
        <div style={{ flex: 1 }} />
        <Segmented label="Periodo" value={setFilter} options={options} onChange={setSetFilter} />
      </div>
      <div className="panel">
        <div className="panel-head"><h2>Evolución del marcador</h2></div>
        <div className="panel-body"><LeadChart state={state} refSide={us} refName={teamShort(boot, us)} otherName={teamShort(boot, them)} setNumber={setFilter || null} /></div>
      </div>
      <div className="panel">
        <div className="panel-head"><h2>Comparativa</h2></div>
        <div className="panel-body"><ComparisonMeters metrics={metrics} ownLabel={teamShort(boot, us)} rivalLabel={teamShort(boot, them)} /></div>
      </div>
      {([us, them] as const).map((side) => (
        <TeamStats key={side} boot={boot} side={side} team={stats.teams[side]} lines={stats.players.filter((p) => p.side === side)} players={players} />
      ))}
      <details className="faint" style={{ fontSize: 12 }}>
        <summary style={{ cursor: 'pointer' }}>Fórmulas</summary>
        <p>Eficacia de ataque = (Puntos − Errores − Bloqueados) / Intentos, de −1 a +1 (no es un porcentaje). Puntos % = Puntos / Intentos.
          Recepción positiva % = (Perfectas + Positivas) / Recepciones. Side-out % = rallies ganados recibiendo / rallies recibiendo.
          Break-point % = rallies ganados sacando / rallies sacando. Puntos directos = ataques punto + aces + bloqueos punto.
          Qué resultado cuenta en cada categoría lo define el diccionario de codificación del partido.</p>
      </details>
    </div>
  );
}

function TeamStats({ boot, side, team, lines, players }: { boot: Bootstrap; side: Side; team: TeamLine; lines: PlayerLine[]; players: Map<string, RosterPlayer> }) {
  const name = (l: PlayerLine) => {
    if (!l.playerId) return 'Equipo (sin jugador)';
    const p = players.get(l.playerId);
    return p ? `${p.jerseyNumber} ${p.lastName}` : 'Jugador';
  };
  const row = (label: string, l: PlayerLine | TeamLine, total = false) => (
    <tr key={label} className={total ? 'total' : ''}>
      <td>{label}</td>
      <td style={{ fontWeight: 700 }}>{l.points}</td>
      <td>{l.serve.att}</td><td>{l.serve.ace}</td><td>{l.serve.err}</td>
      <td>{l.reception.att}</td><td>{pct(formulas.receptionPositivePct(l.reception))}</td><td>{pct(formulas.receptionPerfectPct(l.reception))}</td><td>{l.reception.err}</td>
      <td>{l.attack.att}</td><td>{l.attack.kill}</td><td>{l.attack.err}</td><td>{l.attack.blocked}</td><td>{pct(formulas.killPct(l.attack))}</td><td>{eff(formulas.attackEfficiency(l.attack))}</td>
      <td>{l.block.point}</td><td>{l.dig.att}</td><td>{l.errorsGiven}</td>
    </tr>
  );
  return (
    <section className="panel" data-testid={`stats-${side}`}>
      <div className="panel-head">
        <span className="team-abbr" style={{ background: teamColor(boot, side), width: 30, height: 30, fontSize: 10, borderRadius: 9 }}>{teamShort(boot, side)}</span>
        <h2>{teamName(boot, side)}</h2>
        <div className="spacer" />
        <span className="faint num" style={{ fontSize: 13 }}>{team.pointsWon} puntos · {team.pointsFromOpponentErrors} por errores rivales</span>
      </div>
      <div className="panel-body table-wrap">
        <table className="table stats-table">
          <thead>
            <tr><th /><th /><th className="group" colSpan={3}>Saque</th><th className="group" colSpan={4}>Recepción</th><th className="group" colSpan={6}>Ataque</th><th className="group">Bloq</th><th className="group">Def</th><th /></tr>
            <tr><th>Jugador</th><th>Pts</th><th>Tot</th><th>Ace</th><th>Err</th><th>Tot</th><th>Pos%</th><th>Perf%</th><th>Err</th><th>Tot</th><th>Pto</th><th>Err</th><th>Blq</th><th>Pto%</th><th>Efic</th><th>Pto</th><th>Tot</th><th title="Puntos regalados al rival">Err</th></tr>
          </thead>
          <tbody>
            {lines.length === 0 && <tr><td colSpan={18} className="faint">Sin acciones registradas.</td></tr>}
            {lines.map((l) => row(name(l), l))}
            {lines.length > 0 && row('Total', team, true)}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ───────────── Rally feed with corrections ─────────────
function FeedPanel({ boot, state, sync, canWrite }: { boot: Bootstrap; state: MatchState; sync: LiveSync; canWrite: boolean }) {
  const players = useMemo(() => playerIndex(boot), [boot]);
  const actions = useMemo(() => new Map(state.actions.map((a) => [a.id, a])), [state.actions]);
  const [editing, setEditing] = useState<string | null>(null);
  const seen = useRef(new Set<string>());
  const rallies = [...state.rallies].reverse().slice(0, 60);
  const fresh = (id: string) => seen.current.size > 0 && !seen.current.has(id);
  useEffect(() => { for (const a of state.actions) seen.current.add(a.id); });

  return (
    <div className="panel">
      <div className="panel-head"><h2>Rallies</h2><div className="spacer" /><span className="faint num" style={{ fontSize: 13 }}>{state.actions.length} acciones</span></div>
      <div className="feed" data-testid="feed">
        {rallies.length === 0 && <div className="empty"><b>Sin rallies todavía</b>Las acciones aparecerán aquí en cuanto se registren.</div>}
        {rallies.map((r) => (
          <div key={r.id} className="feed-rally">
            <div className="feed-rally-head">
              <span className="num" style={{ fontWeight: 600 }}>S{r.setNumber} · R{r.number}</span>
              <span className="num">{r.scoreBefore.H}-{r.scoreBefore.A}</span>
              <span>saca {teamShort(boot, r.servingSide)}</span>
              {r.winner && <span className="badge" style={{ marginLeft: 'auto' }}><span className="team-dot" style={{ background: teamColor(boot, r.winner), width: 8, height: 8 }} />Punto {teamShort(boot, r.winner)}</span>}
            </div>
            {r.actionIds.length === 0 && <div className="feed-action faint">Punto asignado manualmente</div>}
            {r.actionIds.map((id) => {
              const a = actions.get(id)!;
              const d = describeAction(boot, players, a);
              const skillDef = boot.dictionary.skills.find((s) => s.key === a.skill);
              return (
                <div key={id} className={`feed-action ${a.pending ? 'pending' : ''} ${fresh(id) ? 'new-flash' : ''}`}>
                  <span className="team-dot" style={{ background: teamColor(boot, a.side), width: 8, height: 8 }} />
                  <span style={{ fontWeight: 500 }}>{d.who}</span>
                  <span className="dim">{d.skill}</span>
                  {editing === id && skillDef ? (
                    <select className="input" style={{ height: 30, width: 'auto' }} autoFocus value={a.evaluation}
                      onChange={async (e) => { await sync.record({ type: 'amend', targetId: id, changes: { evaluation: e.target.value } }); setEditing(null); }}
                      onBlur={() => setEditing(null)} aria-label="Corregir resultado">
                      {skillDef.evaluations.map((ev) => <option key={ev.code} value={ev.code}>{ev.label}</option>)}
                    </select>
                  ) : <span className={`ev tone-${d.tone}`}>{d.result}</span>}
                  {a.mirror && <span className="badge" title="Misma jugada registrada desde el otro lado">espejo</span>}
                  {a.amended && <span className="badge">corregida</span>}
                  {a.pending && <span className="badge badge-warning">pendiente</span>}
                  {canWrite && (
                    <span className="tools">
                      <button className="btn btn-sm btn-ghost" onClick={() => setEditing(id)}>Corregir</button>
                      <button className="btn btn-sm btn-ghost" style={{ color: 'var(--danger)' }} onClick={() => sync.record({ type: 'void', targetId: id })}>Anular</button>
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

function IssuesPanel({ state }: { state: MatchState }) {
  return (
    <div className="panel">
      <div className="panel-head"><h2>Avisos</h2></div>
      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
        {state.warnings.slice(-8).map((w) => <div key={w.opId} className="alert alert-warning">{w.message.startsWith('Posible duplicado') ? `${w.message}. Revisa el feed y anula una si sobra.` : w.message}</div>)}
        {state.rejected.slice(-5).map((r) => <div key={r.opId} className="faint">Evento no aplicado: {r.message}</div>)}
      </div>
    </div>
  );
}

function SubstitutionPanel({ boot, state, sync }: { boot: Bootstrap; state: MatchState; sync: LiveSync }) {
  const [side, setSide] = useState<Side>(ownSide(boot));
  const [out, setOut] = useState('');
  const [inn, setIn] = useState('');
  const set = state.sets[state.sets.length - 1]!;
  const lineup = set.lineups[side];
  const roster = teamOf(boot, side).roster;
  if (!set.lineups.H && !set.lineups.A) return null;
  // Official substitutions only: the libero is replaced with the libero control, never substituted.
  const onCourt = lineup ? SLOTS.map((s) => lineup.slots[s]).filter((x): x is string => !!x && x !== lineup.libero?.replacedId) : [];
  const liberos = new Set(lineup?.liberos ?? []);
  const name = (id: string) => { const p = roster.find((r) => r.playerId === id); return p ? `#${p.jerseyNumber} ${p.lastName}` : id; };
  return (
    <div className="panel">
      <div className="panel-head"><h2>Cambio</h2></div>
      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <Segmented label="Equipo" value={side} options={[{ value: 'H' as Side, label: teamShort(boot, 'H') }, { value: 'A' as Side, label: teamShort(boot, 'A') }]} onChange={(v) => { setSide(v); setOut(''); setIn(''); }} />
        {!lineup ? <div className="faint" style={{ fontSize: 13 }}>Sin alineación registrada para este equipo en este set.</div> : (
          <>
            <select className="input" value={out} onChange={(e) => setOut(e.target.value)} aria-label="Sale">
              <option value="">Sale…</option>{onCourt.map((id) => <option key={id} value={id}>{name(id)}</option>)}
            </select>
            <select className="input" value={inn} onChange={(e) => setIn(e.target.value)} aria-label="Entra">
              <option value="">Entra…</option>{roster.filter((r) => !onCourt.includes(r.playerId) && !liberos.has(r.playerId) && r.playerId !== lineup.libero?.replacedId).map((r) => <option key={r.playerId} value={r.playerId}>{name(r.playerId)}</option>)}
            </select>
            <button className="btn btn-tinted" disabled={!out || !inn} onClick={async () => { await sync.record({ type: 'substitution', side, outId: out, inId: inn }); setOut(''); setIn(''); }}>Registrar cambio</button>
          </>
        )}
      </div>
    </div>
  );
}
