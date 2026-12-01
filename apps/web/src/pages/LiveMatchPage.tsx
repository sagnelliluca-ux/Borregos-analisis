import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { SLOTS, computeStats, formulas, rotationOf, type MatchState, type PlayerLine, type Side, type TeamLine } from '@volleyscope/domain';
import { api } from '../lib/api';
import { useLiveMatch, type Bootstrap, type RosterPlayer } from '../lib/live/useLiveMatch';
import type { LiveSync, SyncSnapshot } from '../lib/live/sync';
import { SetStartPanel, SyncBadge, describeAction, eff, pct, playerIndex, teamColor, teamName, teamOf, teamShort } from '../components/live';
import { ErrorAlert } from '../components/ui';

/** Desktop live screen: scoreboard, connected devices, live statistics and the rally feed. */
export function LiveMatchPage() {
  const { id } = useParams() as { id: string };
  const live = useLiveMatch(id, null, 'Ordenador');
  const { boot, bootError, state, snap, sync } = live;
  if (bootError) return <div className="page"><ErrorAlert error={bootError} /></div>;
  if (!boot || !state || !snap || !sync) return <div className="page faint">Loading…</div>;
  return <Live boot={boot} state={state} snap={snap} sync={sync} />;
}

function Live({ boot, state, snap, sync }: { boot: Bootstrap; state: MatchState; snap: SyncSnapshot; sync: LiveSync }) {
  const set = state.sets[state.sets.length - 1];
  const canWrite = boot.you.canWrite;
  const qc = useQueryClient();
  const finish = useMutation({
    mutationFn: () => api.post(`/live/${boot.match.id}/status`, { status: 'finished' }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['matches'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); },
  });
  const [finished, setFinished] = useState(boot.match.status === 'finished');

  return (
    <div className="page" style={{ maxWidth: 1800 }}>
      <div className="page-head">
        <div>
          <div className="faint" style={{ fontSize: 12 }}><Link to="/matches">Partidos</Link> / En vivo</div>
          <h1>{boot.match.homeName} – {boot.match.awayName}</h1>
          <div className="dim">{[boot.match.competition, boot.match.venue, new Date(boot.match.scheduledAt).toLocaleString()].filter(Boolean).join(' · ')}</div>
        </div>
        <div className="spacer" />
        <SyncBadge status={snap.status} pending={snap.pendingCount} />
        {canWrite && <Link className="btn" to={`/scout/${boot.match.id}`} target="_blank">Abrir controlador aquí</Link>}
        {canWrite && state.phase === 'finished' && !finished && (
          <button className="btn btn-primary" disabled={finish.isPending} onClick={() => finish.mutate(undefined, { onSuccess: () => setFinished(true) })}>Cerrar partido</button>
        )}
      </div>

      <div className="panel live-score" data-testid="scoreboard">
        <ScoreSide boot={boot} side="H" state={state} />
        <div className="live-center">
          <div className="faint" style={{ fontSize: 12 }}>{state.phase === 'finished' ? 'FINAL' : set ? `SET ${set.number}` : 'SIN EMPEZAR'}</div>
          <div className="live-sets" data-testid="sets">{state.setsWon.H} – {state.setsWon.A}</div>
          <div className="num faint" style={{ fontSize: 12 }}>{state.sets.filter((s) => s.winner).map((s) => `${s.score.H}-${s.score.A}`).join('  ')}</div>
        </div>
        <ScoreSide boot={boot} side="A" state={state} />
      </div>

      <div className="live-grid">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {canWrite && <ConnectPanel matchId={boot.match.id} snap={snap} />}
          {canWrite && state.phase !== 'in_set' && state.phase !== 'finished' && (
            <div className="panel"><div className="panel-body"><SetStartPanel boot={boot} state={state} canWrite onStart={(p) => sync.record(p)} /></div></div>
          )}
          {canWrite && state.phase === 'in_set' && <SubstitutionPanel boot={boot} state={state} sync={sync} />}
          {(state.warnings.length > 0 || state.rejected.length > 0) && <IssuesPanel state={state} />}
        </div>
        <StatsPanel boot={boot} state={state} />
        <div className="feed-col"><FeedPanel boot={boot} state={state} sync={sync} canWrite={canWrite} /></div>
      </div>
    </div>
  );
}

function ScoreSide({ boot, side, state }: { boot: Bootstrap; side: Side; state: MatchState }) {
  const set = state.sets[state.sets.length - 1];
  const serving = set && set.winner == null && set.servingSide === side;
  return (
    <div className={`live-team ${side === 'A' ? 'away' : ''}`}>
      <div className="team-abbr" style={{ background: teamColor(boot, side) }}>{teamShort(boot, side)}</div>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div className="live-team-name">{teamName(boot, side)}</div>
        <div className="dim" style={{ fontSize: 12 }}>{set ? `Rotación P${rotationOf(set, side)}` : '—'}</div>
      </div>
      <span className={`serve-dot ${serving ? '' : 'off'}`} title={serving ? 'Saca' : undefined} />
      <div className="live-points" data-testid={`points-${side}`}>{set?.score[side] ?? 0}</div>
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

  // Refresh the device list whenever presence changes (someone joined or left).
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
    QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }).then(setSvg).catch(() => setSvg(''));
  }, [url]);
  const online = new Set(snap.presence.map((p) => p.deviceId));
  const devices = (info.data?.devices ?? []).filter((d) => d.kind !== 'desktop');

  return (
    <div className="panel">
      <div className="panel-head"><h2>Dispositivos</h2><div className="spacer" /><span className="dim num" data-testid="online-count">{snap.presence.length} en línea</span></div>
      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <ErrorAlert error={info.error || open.error || close.error || revoke.error} />
        {!s ? (
          <>
            <p className="dim" style={{ margin: 0 }}>Conecta un móvil o una iPad para registrar acciones. Verán este partido en tiempo real.</p>
            <button className="btn btn-primary" onClick={() => open.mutate()} disabled={open.isPending}>Conectar dispositivos</button>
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
                  <span>{d.label}</span><span className="badge">{d.kind === 'tablet' ? 'tablet' : 'móvil'}</span>
                  <span className="faint" style={{ fontSize: 12 }}>{online.has(d.deviceId) ? 'en línea' : 'desconectado'}</span>
                  <button className="btn btn-sm btn-ghost" style={{ marginLeft: 'auto', color: 'var(--danger)' }} onClick={() => confirm(`¿Quitar el acceso de «${d.label}»?`) && revoke.mutate(d.deviceId)}>Quitar</button>
                </div>
              ))}
            </div>
            <div className="faint" style={{ fontSize: 12 }}>Caduca: {new Date(s.expiresAt).toLocaleString()}</div>
            <button className="btn btn-danger btn-sm" onClick={() => confirm('Cerrar la sesión desconecta todos los móviles y tablets. ¿Continuar?') && close.mutate()}>Cerrar sesión compartida</button>
          </>
        )}
      </div>
    </div>
  );
}

// ───────────── Statistics ─────────────
function StatsPanel({ boot, state }: { boot: Bootstrap; state: MatchState }) {
  const [setFilter, setSetFilter] = useState<number | null>(null);
  const stats = useMemo(() => computeStats(state, boot.dictionary, setFilter ? { setNumber: setFilter } : {}), [state, boot, setFilter]);
  const players = useMemo(() => playerIndex(boot), [boot]);
  return (
    <div className="panel" style={{ minWidth: 0 }}>
      <div className="panel-head">
        <h2>Estadísticas</h2>
        <div className="spacer" />
        <div className="tabs" style={{ border: 0 }}>
          <button className={`tab ${setFilter == null ? 'active' : ''}`} onClick={() => setSetFilter(null)}>Partido</button>
          {state.sets.map((s) => <button key={s.number} className={`tab ${setFilter === s.number ? 'active' : ''}`} onClick={() => setSetFilter(s.number)}>Set {s.number}</button>)}
        </div>
      </div>
      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
        {(['H', 'A'] as const).map((side) => (
          <TeamStats key={side} boot={boot} side={side} team={stats.teams[side]} lines={stats.players.filter((p) => p.side === side)} players={players} />
        ))}
        <details className="faint" style={{ fontSize: 12 }}>
          <summary>Fórmulas</summary>
          <p>Eficacia de ataque = (Puntos − Errores − Bloqueados) / Intentos (de −1 a +1). Puntos % = Puntos / Intentos.
            Recepción positiva % = (Perfectas + Positivas) / Recepciones. Side-out % = rallies ganados recibiendo / rallies recibiendo.
            Break-point % = rallies ganados sacando / rallies sacando. Puntos = ataques punto + aces + bloqueos punto.
            Qué resultado cuenta en cada categoría lo define el diccionario de codificación del partido.</p>
        </details>
      </div>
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
      <td className="num">{l.points}</td>
      <td>{l.serve.att}</td><td>{l.serve.ace}</td><td>{l.serve.err}</td>
      <td>{l.reception.att}</td><td>{pct(formulas.receptionPositivePct(l.reception))}</td><td>{pct(formulas.receptionPerfectPct(l.reception))}</td><td>{l.reception.err}</td>
      <td>{l.attack.att}</td><td>{l.attack.kill}</td><td>{l.attack.err}</td><td>{l.attack.blocked}</td><td>{pct(formulas.killPct(l.attack))}</td><td>{eff(formulas.attackEfficiency(l.attack))}</td>
      <td>{l.block.point}</td><td>{l.dig.att}</td><td>{l.errorsGiven}</td>
    </tr>
  );
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }} data-testid={`stats-${side}`}>
      <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span className="team-dot" style={{ background: teamColor(boot, side) }} />{teamName(boot, side)}</h3>
      <div className="kpis">
        <Kpi label="Side-out" value={pct(formulas.ratio(team.sideOut))} hint={`${team.sideOut.won}/${team.sideOut.opportunities}`} />
        <Kpi label="Break-point" value={pct(formulas.ratio(team.breakPoint))} hint={`${team.breakPoint.won}/${team.breakPoint.opportunities}`} />
        <Kpi label="Eficacia ataque" value={eff(formulas.attackEfficiency(team.attack))} hint={`${team.attack.att} ataques`} />
        <Kpi label="Recepción +" value={pct(formulas.receptionPositivePct(team.reception))} hint={`${team.reception.att} recepciones`} />
        <Kpi label="Pts por errores rival" value={String(team.pointsFromOpponentErrors)} hint={`de ${team.pointsWon} puntos`} />
      </div>
      <div className="table-wrap">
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

function Kpi({ label, value, hint }: { label: string; value: string; hint: string }) {
  return <div className="panel stat" style={{ padding: 12 }}><span className="stat-label">{label}</span><span className="stat-value" style={{ fontSize: 22 }}>{value}</span><span className="faint" style={{ fontSize: 12 }}>{hint}</span></div>;
}

// ───────────── Rally feed with corrections ─────────────
function FeedPanel({ boot, state, sync, canWrite }: { boot: Bootstrap; state: MatchState; sync: LiveSync; canWrite: boolean }) {
  const players = useMemo(() => playerIndex(boot), [boot]);
  const actions = useMemo(() => new Map(state.actions.map((a) => [a.id, a])), [state.actions]);
  const [editing, setEditing] = useState<string | null>(null);
  const seen = useRef(new Set<string>());
  const rallies = [...state.rallies].reverse().slice(0, 60);
  const fresh = (id: string) => { const isNew = seen.current.size > 0 && !seen.current.has(id); return isNew; };
  useEffect(() => { for (const a of state.actions) seen.current.add(a.id); });

  return (
    <div className="panel">
      <div className="panel-head"><h2>Rallies</h2><div className="spacer" /><span className="dim num">{state.actions.length} acciones</span></div>
      <div className="feed" data-testid="feed">
        {rallies.length === 0 && <div className="empty">Las acciones aparecerán aquí en cuanto se registren.</div>}
        {rallies.map((r) => (
          <div key={r.id} className="feed-rally">
            <div className="feed-rally-head">
              <span className="num">S{r.setNumber} · R{r.number}</span>
              <span className="num">{r.scoreBefore.H}-{r.scoreBefore.A}</span>
              <span>saca {teamShort(boot, r.servingSide)}</span>
              {r.winner && <span style={{ marginLeft: 'auto', color: teamColor(boot, r.winner), fontWeight: 700 }}>Punto {teamShort(boot, r.winner)}</span>}
            </div>
            {r.actionIds.length === 0 && <div className="feed-action faint">Punto asignado manualmente</div>}
            {r.actionIds.map((id) => {
              const a = actions.get(id)!;
              const d = describeAction(boot, players, a);
              const skillDef = boot.dictionary.skills.find((s) => s.key === a.skill);
              return (
                <div key={id} className={`feed-action ${a.pending ? 'pending' : ''} ${fresh(id) ? 'new-flash' : ''}`}>
                  <span className="team-dot" style={{ background: teamColor(boot, a.side) }} />
                  <span>{d.who}</span>
                  <span className="dim">{d.skill}</span>
                  {editing === id && skillDef ? (
                    <select className="input" style={{ height: 26, width: 'auto' }} autoFocus value={a.evaluation}
                      onChange={async (e) => { await sync.record({ type: 'amend', targetId: id, changes: { evaluation: e.target.value } }); setEditing(null); }}
                      onBlur={() => setEditing(null)} aria-label="Corregir resultado">
                      {skillDef.evaluations.map((ev) => <option key={ev.code} value={ev.code}>{ev.label}</option>)}
                    </select>
                  ) : <span className={`ev tone-${d.tone}`}>{d.result}</span>}
                  {a.mirror && <span className="badge" title="Misma jugada registrada desde el otro lado">espejo</span>}
                  {a.amended && <span className="badge">corregida</span>}
                  {a.pending && <span className="badge" style={{ color: 'var(--warning)' }}>pendiente</span>}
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
      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
        {state.warnings.slice(-8).map((w) => <div key={w.opId} className="alert alert-warning">{w.message === 'Possible duplicate: the same action was recorded on another device' ? 'Posible duplicado: la misma acción se registró desde otro dispositivo. Revisa el feed y anula una si sobra.' : w.message}</div>)}
        {state.rejected.slice(-5).map((r) => <div key={r.opId} className="faint">Evento no aplicado: {r.message}</div>)}
      </div>
    </div>
  );
}

function SubstitutionPanel({ boot, state, sync }: { boot: Bootstrap; state: MatchState; sync: LiveSync }) {
  const [side, setSide] = useState<Side>('H');
  const [out, setOut] = useState('');
  const [inn, setIn] = useState('');
  const set = state.sets[state.sets.length - 1]!;
  const lineup = set.lineups[side];
  const roster = teamOf(boot, side).roster;
  if (!boot.home.defaultLineup && !boot.away.defaultLineup) return null;
  const onCourt = lineup ? SLOTS.map((s) => lineup.slots[s]).filter((x): x is string => !!x) : [];
  const name = (id: string) => { const p = roster.find((r) => r.playerId === id); return p ? `#${p.jerseyNumber} ${p.lastName}` : id; };
  return (
    <div className="panel">
      <div className="panel-head"><h2>Cambio</h2></div>
      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <select className="input" value={side} onChange={(e) => { setSide(e.target.value as Side); setOut(''); setIn(''); }} aria-label="Equipo">
          <option value="H">{teamName(boot, 'H')}</option><option value="A">{teamName(boot, 'A')}</option>
        </select>
        {!lineup ? <div className="faint" style={{ fontSize: 13 }}>Sin alineación registrada para este equipo en este set.</div> : (
          <>
            <select className="input" value={out} onChange={(e) => setOut(e.target.value)} aria-label="Sale">
              <option value="">Sale…</option>{onCourt.map((id) => <option key={id} value={id}>{name(id)}</option>)}
            </select>
            <select className="input" value={inn} onChange={(e) => setIn(e.target.value)} aria-label="Entra">
              <option value="">Entra…</option>{roster.filter((r) => !onCourt.includes(r.playerId)).map((r) => <option key={r.playerId} value={r.playerId}>{name(r.playerId)}</option>)}
            </select>
            <button className="btn" disabled={!out || !inn} onClick={async () => { await sync.record({ type: 'substitution', side, outId: out, inId: inn }); setOut(''); setIn(''); }}>Registrar cambio</button>
          </>
        )}
      </div>
    </div>
  );
}
