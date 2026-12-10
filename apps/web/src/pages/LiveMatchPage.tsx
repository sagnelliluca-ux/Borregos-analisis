import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { SLOTS, computeStats, formulas, unratedOf, type MatchState, type PlayerLine, type Side, type TeamLine } from '@volleyscope/domain';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/i18n';
import { useLiveMatch, type Bootstrap, type RosterPlayer } from '../lib/live/useLiveMatch';
import type { LiveSync, SyncSnapshot } from '../lib/live/sync';
import { CurrentServerCard, RotationPanel } from '../components/RotationPanel';
import {
  SetStartConfirm, SetStartFirstServe, SetStartLineups, SetStartMedia, SetStartTrack, SyncBadge, describeAction, eff, lineupStatus,
  ownSide, pct, playerIndex, teamColor, teamName, teamOf, teamShort, useSetStart, type SetStartModel,
} from '../components/live';
import { ComparisonMeters, LeadChart, type MeterMetric } from '../components/charts';
import { ErrorAlert, Icon, Segmented } from '../components/ui';
import { CameraQr, StudioPanel, useStudioMedia } from '../components/video/StudioPanel';
import { VisionLiveCard } from '../components/VisionLiveCard';

/**
 * Match centre (approved layout «Opción C», design-previews P03–P07):
 * desktop — work area (scoreboard with server and both rotations, camera) + a foldable side panel
 * (Rallies / Preparar set · Dispositivos · Cambio · Avisos), statistics across the full width below;
 * iPad — the side panel sits next to the camera; phone — one column with a sticky bar
 * (Rallies · Video · Estadísticas · Más). Sections are hidden with CSS, never unmounted, so cameras and
 * recordings keep running while switching.
 */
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

type SideTab = 'main' | 'devices' | 'subs' | 'issues';
type PhoneView = 'main' | 'video' | 'stats' | 'more';
type DevMode = 'controller' | 'camera';

const FOLD_KEY = 'vs.matchCentre.sideFolded';
const readFold = () => { try { return localStorage.getItem(FOLD_KEY) === '1'; } catch { return false; } };
const writeFold = (v: boolean) => { try { localStorage.setItem(FOLD_KEY, v ? '1' : '0'); } catch { /* storage unavailable */ } };

function Live({ boot, state, snap, sync }: { boot: Bootstrap; state: MatchState; snap: SyncSnapshot; sync: LiveSync }) {
  const set = state.sets[state.sets.length - 1];
  const canWrite = boot.you.canWrite;
  const qc = useQueryClient();
  const [finished, setFinished] = useState(boot.match.status === 'finished');
  const finish = useMutation({
    mutationFn: () => api.post(`/live/${boot.match.id}/status`, { status: 'finished' }),
    onSuccess: () => { setFinished(true); qc.invalidateQueries({ queryKey: ['matches'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); },
  });

  const preparing = canWrite && state.phase !== 'in_set' && state.phase !== 'finished';
  const prep = useSetStart(boot, state, (p) => void sync.record(p));
  // Video of the match: what the set in play chose; while preparing a set, what is being chosen now
  // (so the phone camera can be connected before confirming).
  const studio = useStudioMedia(preparing ? prep.media : (set?.media ?? null), snap);
  const camera = canWrite && !studio.off;

  const [tab, setTab] = useState<SideTab>('main');
  const [devMode, setDevMode] = useState<DevMode>('controller');
  const [folded, setFoldedRaw] = useState(readFold);
  const setFolded = (v: boolean) => { setFoldedRaw(v); writeFold(v); };
  const [view, setView] = useState<PhoneView>('main');
  const [period, setPeriod] = useState(0);

  const issues = groupIssues(state);
  const others = snap.presence.filter((p) => p.deviceId !== sync.deviceId).length;
  const subsOk = canWrite && state.phase === 'in_set' && !!set && (!!set.lineups.H || !!set.lineups.A);
  const tabs: { key: SideTab; label: string; count?: number; warn?: boolean }[] = [
    { key: 'main', label: preparing ? `Preparar set ${prep.n}` : 'Rallies' },
    ...(canWrite ? [{ key: 'devices' as const, label: 'Dispositivos', count: others }] : []),
    ...(subsOk ? [{ key: 'subs' as const, label: 'Cambio' }] : []),
    { key: 'issues', label: 'Avisos', count: issues.count, warn: true },
  ];
  const current = tabs.some((t) => t.key === tab) ? tab : 'main';
  const open = (t: SideTab) => { setTab(t); setFolded(false); };
  const connectCamera = () => {
    if (preparing) { open('main'); setView('main'); } else { setDevMode('camera'); open('devices'); setView('more'); }
  };
  const phone = (v: PhoneView) => {
    setView(v);
    if (v === 'main') setTab('main');
    if (v === 'more' && current === 'main') setTab(canWrite ? 'devices' : 'issues');
  };

  const summary = <StatsSummary boot={boot} state={state} period={period} setPeriod={setPeriod} title={camera || preparing ? 'Estadísticas' : 'Resumen del set'} />;

  return (
    <div className={`page mc ${folded ? 'folded' : ''} ${preparing ? 'preparing' : ''} ${camera ? 'with-camera' : 'no-camera'}`} data-view={view} data-testid="match-centre">
      <div className="mc-grid">
        <div className="mc-head">
          <div className="page-head">
            <div style={{ minWidth: 0 }}>
              <div className="crumbs"><Link to="/matches">Partidos</Link> › Centro de partido</div>
              <h1 className="large-title">
                <span className="mc-long">{boot.match.homeName} <span className="faint">–</span> {boot.match.awayName}</span>
                <span className="mc-short">{boot.match.homeShort} <span className="faint">–</span> {boot.match.awayShort}</span>
              </h1>
              <p className="subtitle">{[boot.match.competition, boot.match.venue, fmtDateTime(boot.match.scheduledAt)].filter(Boolean).join(' · ')}</p>
            </div>
          </div>
          <div className="mc-actions">
            <SyncBadge status={snap.status} pending={snap.pendingCount} />
            <Link className="btn btn-sm" to={`/analysis?match=${boot.match.id}`}><Icon name="video" size={15} /> Video</Link>
            {state.sets.length > 0 && <Link className={`btn btn-sm ${state.phase === 'finished' ? 'btn-primary' : ''}`} to={`/matches/${boot.match.id}/report`} data-testid="open-report">Reporte</Link>}
            {canWrite && <Link className="btn btn-sm btn-tinted" to={`/scout/${boot.match.id}`} target="_blank"><Icon name="tablet" size={15} /> <span className="mc-long">Abrir controlador</span><span className="mc-short">Controlador</span></Link>}
            {canWrite && state.phase === 'finished' && !finished && (
              <button className="btn btn-sm btn-primary" disabled={finish.isPending} onClick={() => finish.mutate()}>Cerrar partido</button>
            )}
          </div>
          {state.phase === 'finished' && (
            <div className="alert alert-info live-final" data-testid="report-ready">
              <b>Partido terminado.</b> El reporte oficial del partido (formato P-2) está listo.
              <Link className="btn btn-sm btn-primary" to={`/matches/${boot.match.id}/report`}>Ver e imprimir reporte</Link>
            </div>
          )}
        </div>

        <Scoreboard boot={boot} state={state} canWrite={canWrite} sync={sync} />

        <div className="mc-phonebar" role="tablist" aria-label="Secciones">
          {([
            ['main', preparing ? 'Preparar' : 'Rallies'],
            ...(canWrite ? [['video', 'Video']] : []),
            ['stats', 'Estadísticas'],
            ['more', 'Más'],
          ] as [PhoneView, string][]).map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => phone(k)}>{l}{k === 'more' && issues.count > 0 && <span className="pcount warn">{issues.count}</span>}</button>
          ))}
        </div>

        <div className="mc-media">
          {preparing && (
            <section className="panel mc-lineups" data-testid="set-lineups">
              <div className="panel-head"><h2>Alineación inicial · Set {prep.n}</h2></div>
              <div className="panel-body stack"><SetStartLineups boot={boot} m={prep} /></div>
            </section>
          )}
          {canWrite && (!preparing || camera) && (
            <div className="mc-camera"><StudioPanel boot={boot} state={state} snap={snap} sync={sync} studio={studio} onConnectCamera={connectCamera} />
              <VisionLiveCard matchId={boot.match.id} vision={snap.vision} hasCamera={!!camera} /></div>
          )}
          {!camera && !preparing && <div className="mc-summary">{summary}</div>}
        </div>

        <aside className={`panel mc-side ${folded ? 'folded' : ''}`} data-tab={current}>
          {folded ? (
            <div className="mc-side-rail">
              <button className="btn btn-sm btn-ghost" onClick={() => setFolded(false)} aria-label="Mostrar panel lateral" title="Mostrar panel">‹</button>
              {tabs.map((t) => (
                <button key={t.key} className="mc-rail-tab" onClick={() => open(t.key)}>{t.label}{!!t.count && <span className={`pcount ${t.warn ? 'warn' : ''}`}>{t.count}</span>}</button>
              ))}
            </div>
          ) : (
            <>
              <div className="mc-side-head">
                <div className="segmented mc-tabs" role="tablist" aria-label="Panel lateral">
                  {tabs.map((t) => (
                    <button key={t.key} type="button" role="tab" aria-selected={current === t.key} aria-pressed={current === t.key} className={`mc-tab-${t.key}`} onClick={() => setTab(t.key)}>
                      {t.label}{!!t.count && <span className={`pcount ${t.warn ? 'warn' : ''}`}>{t.count}</span>}
                    </button>
                  ))}
                </div>
                <button className="btn btn-sm btn-ghost mc-fold" onClick={() => setFolded(true)} aria-label="Plegar panel lateral" title="Plegar panel">›</button>
              </div>
              <div className="mc-side-body">
                {current === 'main' && (preparing
                  ? <PrepareSet boot={boot} m={prep} snap={snap} matchId={boot.match.id} />
                  : <FeedPanel boot={boot} state={state} sync={sync} canWrite={canWrite} />)}
                {current === 'devices' && <DevicesPane matchId={boot.match.id} snap={snap} mode={devMode} setMode={setDevMode} />}
                {current === 'subs' && <SubstitutionPanel boot={boot} state={state} sync={sync} />}
                {current === 'issues' && <IssuesPanel issues={issues} />}
              </div>
            </>
          )}
        </aside>
      </div>

      <div className="mc-stats">
        {(camera || preparing) && summary}
        <PlayerStats boot={boot} state={state} period={period} />
      </div>
    </div>
  );
}

// ───────────── Scoreboard + server + both rotations ─────────────
function Scoreboard({ boot, state, canWrite, sync }: { boot: Bootstrap; state: MatchState; canWrite: boolean; sync: LiveSync }) {
  const set = state.sets[state.sets.length - 1];
  return (
    <section className="panel mc-score" data-testid="scoreboard">
      <div className="mc-scoreline">
        <ScoreSide boot={boot} side="H" state={state} />
        <div className="mc-center">
          <div className="mc-set">{state.phase === 'finished' ? 'FINAL' : set && set.winner == null ? `SET ${set.number}` : `SET ${(set?.number ?? 0) + 1}`}</div>
          {state.phase !== 'finished' && !(set && set.winner == null) && <div className="mc-set-sub">por empezar</div>}
          <div className="live-sets" data-testid="sets">{state.setsWon.H} – {state.setsWon.A}</div>
          <div className="set-chips">{state.sets.filter((s) => s.winner).map((s) => <span key={s.number}>{s.score.H}-{s.score.A}</span>)}</div>
        </div>
        <ScoreSide boot={boot} side="A" state={state} />
      </div>
      {state.phase === 'in_set' && (
        <div className="mc-rotation" data-testid="rotation-panel">
          <CurrentServerCard boot={boot} state={state} />
          <div className="mc-rots">
            {(['H', 'A'] as const).map((s) => <RotationPanel key={s} boot={boot} state={state} side={s} canWrite={canWrite} onRecord={(p) => void sync.record(p)} />)}
          </div>
        </div>
      )}
    </section>
  );
}

function ScoreSide({ boot, side, state }: { boot: Bootstrap; side: Side; state: MatchState }) {
  const set = state.sets[state.sets.length - 1];
  const serving = !!set && set.winner == null && set.servingSide === side;
  // Between sets the next one starts at 0–0; at the end the last set's score stays.
  const points = !set ? 0 : set.winner == null || state.phase === 'finished' ? set.score[side] : 0;
  return (
    <div className={`mc-team ${side === 'A' ? 'away' : ''}`}>
      <div className="team-abbr" style={{ background: teamColor(boot, side), width: 40, height: 40, borderRadius: 12 }}>{teamShort(boot, side)}</div>
      <div className="mc-team-name">{teamName(boot, side)}</div>
      <span className={`serve-dot ${serving ? '' : 'off'}`} aria-hidden title={serving ? 'Al saque' : undefined} />
      {/* Re-keyed on change so the number plays its update animation. */}
      <span key={points} className={`live-points ${points ? 'bump' : ''}`} data-testid={`points-${side}`}>{points}</span>
    </div>
  );
}

// ───────────── Side panel: set preparation (between sets) ─────────────
function PrepareSet({ boot, m, snap, matchId }: { boot: Bootstrap; m: SetStartModel; snap: SyncSnapshot; matchId: string }) {
  const phoneCams = snap.presence.filter((p) => p.role === 'camera').length;
  return (
    <div className="mc-prep stack" data-testid="set-start">
      <div className="lb-q">
        <div className="lb-q-title">1 · Alineaciones</div>
        {(['H', 'A'] as const).map((s) => (
          <button key={s} type="button" className={`mc-team-row ${m.tab === s ? 'on' : ''}`} onClick={() => m.setTab(s)} aria-pressed={m.tab === s}>
            <span className="team-abbr" style={{ background: teamColor(boot, s), width: 26, height: 26, fontSize: 9 }}>{teamShort(boot, s)}</span>
            <b>{teamName(boot, s)}</b>
            <span className={`st ${m.issues[s].length ? 'bad' : 'ok'}`}>{lineupStatus(m, s)}</span>
          </button>
        ))}
      </div>
      <SetStartMedia m={m} stacked step={2}>
        {m.media.source === 'phone' && (phoneCams === 0
          ? <CameraQr matchId={matchId} compact />
          : <div className="alert alert-success" style={{ margin: 0 }}>{phoneCams === 1 ? 'Celular conectado' : `${phoneCams} celulares conectados`} ✓ · vista previa en «Cámara».</div>)}
      </SetStartMedia>
      <SetStartTrack m={m} short step={3} />
      <SetStartFirstServe boot={boot} m={m} short step={4} />
      <SetStartConfirm m={m} />
    </div>
  );
}

// ───────────── Side panel: devices (one QR: controller or camera) ─────────────
interface SessionInfo {
  session: { code: string; secret: string; expiresAt: string } | null;
  devices: { deviceId: string; label: string; kind: string; online: boolean }[];
}

function DevicesPane({ matchId, snap, mode, setMode }: { matchId: string; snap: SyncSnapshot; mode: DevMode; setMode: (m: DevMode) => void }) {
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
  const roles = new Map(snap.presence.map((p) => [p.deviceId, p.role]));
  const devices = (info.data?.devices ?? []).filter((d) => d.kind !== 'desktop');

  return (
    <div className="mc-devices stack">
      <ErrorAlert error={info.error || open.error || close.error || revoke.error} />
      <div className="mc-devices-top">
        <span className="faint" style={{ fontSize: 13, fontWeight: 600 }}>¿Qué vas a conectar?</span>
        <span className="badge num" data-testid="online-count">{snap.presence.length} en línea</span>
      </div>
      <Segmented label="Qué vas a conectar" value={mode} onChange={setMode}
        options={[{ value: 'controller' as DevMode, label: 'Controlador (scouting)' }, { value: 'camera' as DevMode, label: 'Cámara (video)' }]} />
      {mode === 'camera' ? <CameraQr matchId={matchId} compact /> : !s ? (
        <>
          <p className="dim" style={{ margin: 0, fontSize: 14 }}>Conecta un celular o un iPad para registrar acciones. Todo se sincroniza al instante.</p>
          <button className="btn btn-primary" onClick={() => open.mutate()} disabled={open.isPending}><Icon name="qr" size={16} /> Conectar dispositivos</button>
        </>
      ) : (
        <>
          <div className="qr-box" aria-label="Código QR para unirse" dangerouslySetInnerHTML={{ __html: svg }} />
          <div style={{ textAlign: 'center' }}>
            <div className="faint" style={{ fontSize: 12 }}>o entra a <span className="num">{base.replace(/^https?:\/\//, '')}/join</span> con el código</div>
            <div className="join-code" data-testid="join-code">{s.code}</div>
          </div>
          {local && !lan && !net.data?.publicUrl && <div className="alert alert-warning">Esta pantalla usa «localhost»: los celulares no podrán abrir el QR. Abre la app con la IP de este computador en la red Wi-Fi.</div>}
        </>
      )}
      {s && (
        <>
          <div>
            <div className="lb-q-title" style={{ marginBottom: 2 }}>Conectados</div>
            {devices.length === 0 && <div className="faint" style={{ fontSize: 13 }}>Ningún celular o tablet conectado todavía.</div>}
            {devices.map((d) => (
              <div key={d.deviceId} className="device-row" data-testid="device-row">
                <span className={`dot ${online.has(d.deviceId) ? 'on' : ''}`} />
                <Icon name={roles.get(d.deviceId) === 'camera' ? 'video' : d.kind === 'tablet' ? 'tablet' : 'phone'} size={16} />
                <span style={{ fontWeight: 500, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{d.label}</span>
                <span className="faint" style={{ fontSize: 12 }}>{online.has(d.deviceId) ? (roles.get(d.deviceId) === 'camera' ? 'cámara · en línea' : 'en línea') : 'desconectado'}</span>
                <button className="btn btn-sm btn-ghost" style={{ marginLeft: 'auto', color: 'var(--danger)' }} onClick={() => confirm(`¿Quitar el acceso de «${d.label}»?`) && revoke.mutate(d.deviceId)}>Quitar</button>
              </div>
            ))}
          </div>
          <div className="faint" style={{ fontSize: 12 }}>Caduca: {fmtDateTime(s.expiresAt)}</div>
          <button className="btn btn-ghost btn-sm" style={{ color: 'var(--danger)', alignSelf: 'center' }} onClick={() => confirm('Cerrar la sesión desconecta todos los celulares y tablets. ¿Continuar?') && close.mutate()}>Cerrar sesión compartida</button>
        </>
      )}
    </div>
  );
}

// ───────────── Statistics ─────────────
function StatsSummary({ boot, state, period, setPeriod, title }: { boot: Bootstrap; state: MatchState; period: number; setPeriod: (n: number) => void; title: string }) {
  const stats = useMemo(() => computeStats(state, boot.dictionary, period ? { setNumber: period } : {}), [state, boot, period]);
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
    <section className="panel mc-summary-panel">
      <div className="panel-head"><h2>{title}</h2><div className="spacer" /><Segmented label="Periodo" value={period} options={options} onChange={setPeriod} /></div>
      <div className="panel-body mc-summary-body">
        <div>
          <div className="mc-sub"><span>Comparativa</span><span className="legend"><span><i style={{ background: 'var(--series-own)' }} />{teamShort(boot, us)}</span><span><i style={{ background: 'var(--series-rival)' }} />{teamShort(boot, them)}</span></span></div>
          <ComparisonMeters compact metrics={metrics} ownLabel={teamShort(boot, us)} rivalLabel={teamShort(boot, them)} />
        </div>
        <div>
          <div className="mc-sub"><span>Evolución del marcador</span></div>
          <LeadChart state={state} refSide={us} refName={teamShort(boot, us)} otherName={teamShort(boot, them)} setNumber={period || null} />
        </div>
      </div>
    </section>
  );
}

function PlayerStats({ boot, state, period }: { boot: Bootstrap; state: MatchState; period: number }) {
  const [side, setSide] = useState<Side>(ownSide(boot));
  const stats = useMemo(() => computeStats(state, boot.dictionary, period ? { setNumber: period } : {}), [state, boot, period]);
  const players = useMemo(() => playerIndex(boot), [boot]);
  return (
    <section className="panel mc-players">
      <div className="panel-head">
        <h2>Estadísticas por jugador</h2>
        <div className="spacer" />
        <span className="faint num" style={{ fontSize: 13 }}>{stats.teams[side].pointsWon} puntos · {stats.teams[side].pointsFromOpponentErrors} por errores rivales{period ? ` · set ${period}` : ''}</span>
        <Segmented label="Equipo" value={side} options={(['H', 'A'] as const).map((s) => ({ value: s, label: teamShort(boot, s) }))} onChange={setSide} />
      </div>
      <TeamStats key={side} side={side} team={stats.teams[side]} lines={stats.players.filter((p) => p.side === side)} players={players} short={teamShort(boot, side)} />
      {unratedOf(stats.teams[side]) > 0 && <p className="faint mc-unrated" data-testid="mc-unrated">
        {unratedOf(stats.teams[side])} acciones aceptadas desde el video están sin calificar: no entran en intentos ni porcentajes.</p>}
      <details className="faint mc-formulas">
        <summary style={{ cursor: 'pointer' }}>Fórmulas</summary>
        <p>Eficacia de ataque = (Puntos − Errores − Bloqueados) / Intentos, de −1 a +1 (no es un porcentaje). Puntos % = Puntos / Intentos.
          Recepción positiva % = (Perfectas + Positivas) / Recepciones. Side-out % = rallies ganados recibiendo / rallies recibiendo.
          Break-point % = rallies ganados sacando / rallies sacando. Puntos directos = ataques punto + aces + bloqueos punto.
          Qué resultado cuenta en cada categoría lo define el diccionario de codificación del partido.</p>
      </details>
    </section>
  );
}

function TeamStats({ side, team, lines, players, short }: { side: Side; team: TeamLine; lines: PlayerLine[]; players: Map<string, RosterPlayer>; short: string }) {
  const name = (l: PlayerLine) => {
    if (!l.playerId) return 'Equipo (sin jugador)';
    const p = players.get(l.playerId);
    return p ? `${p.jerseyNumber} ${p.lastName}` : 'Jugador';
  };
  const row = (label: string, l: PlayerLine | TeamLine, total = false) => (
    <tr key={label} className={total ? 'total' : ''}>
      <td>{label}</td>
      <td style={{ fontWeight: 700 }}>{l.points}</td>
      <td className="gs">{l.serve.att}</td><td>{l.serve.ace}</td><td>{l.serve.err}</td>
      <td className="gs">{l.reception.att}</td><td>{pct(formulas.receptionPositivePct(l.reception))}</td><td>{pct(formulas.receptionPerfectPct(l.reception))}</td><td>{l.reception.err}</td>
      <td className="gs">{l.attack.att}</td><td>{l.attack.kill}</td><td>{l.attack.err}</td><td>{l.attack.blocked}</td><td>{pct(formulas.killPct(l.attack))}</td><td>{eff(formulas.attackEfficiency(l.attack))}</td>
      <td className="gs">{l.block.point}</td><td>{l.dig.att}</td><td>{l.errorsGiven}</td>
    </tr>
  );
  return (
    <div className="panel-body table-wrap" data-testid={`stats-${side}`}>
      <table className="table stats-table mc-table">
        <thead>
          <tr><th /><th /><th className="group gs" colSpan={3}>Saque</th><th className="group gs" colSpan={4}>Recepción</th><th className="group gs" colSpan={6}>Ataque</th><th className="group gs">Bloq</th><th className="group">Def</th><th /></tr>
          <tr><th>Jugador</th><th>Pts</th><th className="gs">Tot</th><th>Ace</th><th>Err</th><th className="gs">Tot</th><th>Pos%</th><th>Perf%</th><th>Err</th><th className="gs">Tot</th><th>Pto</th><th>Err</th><th>Blq</th><th>Pto%</th><th>Efic</th><th className="gs">Pto</th><th>Tot</th><th title="Puntos regalados al rival">Err</th></tr>
        </thead>
        <tbody>
          {lines.length === 0 && <tr><td colSpan={18} className="faint">Sin acciones registradas.</td></tr>}
          {lines.map((l) => row(name(l), l))}
          {lines.length > 0 && row(`Total ${short}`, team, true)}
        </tbody>
      </table>
    </div>
  );
}

// ───────────── Side panel: rally feed with corrections ─────────────
function FeedPanel({ boot, state, sync, canWrite }: { boot: Bootstrap; state: MatchState; sync: LiveSync; canWrite: boolean }) {
  const players = useMemo(() => playerIndex(boot), [boot]);
  const actions = useMemo(() => new Map(state.actions.map((a) => [a.id, a])), [state.actions]);
  const [editing, setEditing] = useState<string | null>(null);
  const seen = useRef(new Set<string>());
  const rallies = [...state.rallies].reverse().slice(0, 60);
  const fresh = (id: string) => seen.current.size > 0 && !seen.current.has(id);
  useEffect(() => { for (const a of state.actions) seen.current.add(a.id); });

  return (
    <div className="mc-feed">
      <div className="mc-feed-head faint num">{state.actions.length} acciones</div>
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
                  <span style={{ fontWeight: 600 }}>{d.who}</span>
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

// ───────────── Side panel: warnings (identical ones grouped) ─────────────
interface IssueGroups { count: number; warnings: { key: string; text: string; times: number }[]; rejected: { key: string; text: string }[] }

function groupIssues(state: MatchState): IssueGroups {
  const byText = new Map<string, { key: string; text: string; times: number }>();
  for (const w of state.warnings.slice(-40)) {
    const text = w.message.startsWith('Posible duplicado') ? `${w.message}. Revisa el feed y anula una si sobra.` : w.message;
    const g = byText.get(text);
    if (g) g.times++; else byText.set(text, { key: w.opId, text, times: 1 });
  }
  const warnings = [...byText.values()].slice(-8);
  const rejected = state.rejected.slice(-5).map((r) => ({ key: r.opId, text: r.message }));
  return { count: state.warnings.length + state.rejected.length, warnings, rejected };
}

function IssuesPanel({ issues }: { issues: IssueGroups }) {
  return (
    <div className="mc-issues stack" data-testid="issues">
      {issues.count === 0 && <div className="faint" style={{ fontSize: 14 }}>Sin avisos. Aquí aparecen las jugadas dudosas (posibles duplicados, saque fuera de rotación…).</div>}
      {issues.warnings.map((w) => <div key={w.key} className="alert alert-warning">{w.text}{w.times > 1 && <b className="num"> ×{w.times}</b>}</div>)}
      {issues.rejected.map((r) => <div key={r.key} className="faint">Evento no aplicado: {r.text}</div>)}
    </div>
  );
}

// ───────────── Side panel: official substitution ─────────────
function SubstitutionPanel({ boot, state, sync }: { boot: Bootstrap; state: MatchState; sync: LiveSync }) {
  const [side, setSide] = useState<Side>(ownSide(boot));
  const [out, setOut] = useState('');
  const [inn, setIn] = useState('');
  const set = state.sets[state.sets.length - 1]!;
  const lineup = set.lineups[side];
  const roster = teamOf(boot, side).roster;
  // Official substitutions only: the libero is replaced with the libero control, never substituted.
  const onCourt = lineup ? SLOTS.map((s) => lineup.slots[s]).filter((x): x is string => !!x && x !== lineup.libero?.replacedId) : [];
  const liberos = new Set(lineup?.liberos ?? []);
  const name = (id: string) => { const p = roster.find((r) => r.playerId === id); return p ? `#${p.jerseyNumber} ${p.lastName}` : id; };
  return (
    <div className="mc-subs stack">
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
          <div className="faint" style={{ fontSize: 12 }}>El líbero no se cambia aquí: usa «Líbero» en la rotación.</div>
        </>
      )}
    </div>
  );
}
