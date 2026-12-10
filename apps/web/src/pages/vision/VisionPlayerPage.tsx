import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { decodeChain, VISION_SKILL_LABEL } from '@volleyscope/domain';
import { PageHeader } from '../../components/ui';
import { VideoPlayer, type PlayerHandle } from '../../components/video/VideoPlayer';
import { VisionAlert } from '../../components/vision/common';
import { ActionsSide, type PickedPlayer } from '../../components/vision/ActionsSide';
import { GameStateBar } from '../../components/vision/GameStateBar';
import { ProvisionalStatsPanel, type SeqClip } from '../../components/vision/ProvisionalStatsPanel';
import { AcceptPanel } from '../../components/vision/AcceptPanel';
import { QuickReview } from '../../components/vision/QuickReview';
import { PlayersPanel } from '../../components/vision/PlayersPanel';
import { AnalysisError } from '../../components/vision/LibraryVision';
import { useAuth } from '../../lib/auth';
import { fmtMs, videoApi } from '../../lib/video/api';
import { actionsApi, applyH, COURT_CORNERS, homography, libraryApi, loadMatchBoot, playersApi, trackWho, type AnalysisOptions, type Calibration, type DetFrame, type GameState, type TrackWho } from '../../lib/vision';

/** A decoded action drawn on the video around its moment. */
interface Mark { ms: number; box: [number, number, number, number] | null; ball: [number, number] | null; label: string; status: string }
const MARK_MS = 600;
const MARK_COLOR: Record<string, string> = { auto: '#1fa971', pendiente: '#f2b000', confirmada: '#2f80ff', corregida: '#2f80ff' };

const WINDOW = 20_000;
const TRAIL_MS = 1500;
const DEFAULT_CAL: Calibration = { corners: [[0.3, 0.45], [0.7, 0.45], [0.9, 0.9], [0.1, 0.9]], net: [[0.26, 0.41], [0.74, 0.41]] };
const HANDLE_LABEL = ['1 · fondo izq.', '2 · fondo der.', '3 · cerca der.', '4 · cerca izq.', 'Red izq.', 'Red der.'];
type Layers = { players: boolean; ids: boolean; ball: boolean; trail: boolean; court: boolean };

/** A Videoteca video with the detections of its analysis drawn on top, plus its court calibration. */
export function VisionPlayerPage() {
  const { id = '' } = useParams();
  const [search] = useSearchParams();
  const { canEdit } = useAuth();
  const qc = useQueryClient();
  const vapi = useMemo(() => videoApi(), []);
  const videos = useQuery({ queryKey: ['videos'], queryFn: () => vapi.videos() });
  const video = videos.data?.videos.find((v) => v.id === id);
  const an = useQuery({ queryKey: ['vision-analysis', id], queryFn: () => libraryApi.analysis(id),
    refetchInterval: (q) => (['queued', 'running'].includes(q.state.data?.status.state ?? '') ? 2000 : false) });
  const cams = useQuery({ queryKey: ['vision-cameras'], queryFn: libraryApi.cameras });
  const player = useRef<PlayerHandle>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [layers, setLayers] = useState<Layers>({ players: true, ids: true, ball: true, trail: true, court: true });
  const [calEdit, setCalEdit] = useState<Calibration | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  // Tapping a player on the video: for a validation label, or to find that player in «Jugadores».
  const [pickFor, setPickFor] = useState<'example' | 'player' | null>(null);
  const picking = pickFor !== null;
  const [focusTrack, setFocusTrack] = useState<number | null>(null);
  const [picked, setPicked] = useState<PickedPlayer | null>(null);
  const actQ = useQuery({ queryKey: ['vision-actions', id], queryFn: () => actionsApi.actions(id), enabled: !!an.data?.analysis });
  const marks = useMemo<Mark[]>(() => {
    const ch = actQ.data?.chain;
    if (!ch) return [];
    return decodeChain(ch).actions.map((x) => ({ ms: x.ms, box: x.candidate.box ?? null, ball: x.candidate.ball ?? null, label: VISION_SKILL_LABEL[x.skill], status: x.status }));
  }, [actQ.data?.chain]);
  const a = an.data?.analysis ?? null;
  // Who each track is (confirmed in «Jugadores»), or its team by shirt colour.
  const playersQ = useQuery({ queryKey: ['vision-players', id], queryFn: () => playersApi.get(id), enabled: !!a });
  const bootQ = useQuery({ queryKey: ['live-boot', video?.matchId], queryFn: () => loadMatchBoot(video!.matchId), enabled: !!video?.matchId, staleTime: 60_000 });
  const who = useMemo(() => trackWho(playersQ.data, bootQ.data), [playersQ.data, bootQ.data]);
  // ?t=12345 (e.g. from a validation label in Visión → Modelos → Validación): open at that moment.
  const startAt = Number(search.get('t') ?? '');
  useEffect(() => {
    if (!Number.isFinite(startAt) || startAt <= 0) return;
    const v = player.current?.el;
    const go = () => player.current?.seek(startAt);
    if (v && v.readyState >= 1) go(); else v?.addEventListener('loadedmetadata', go, { once: true });
  }, [startAt, video?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const st = an.data?.status;
  const cal = calEdit ?? an.data?.calibration ?? null;
  // A finished re-analysis invalidates the cached detection windows.
  const dataKey = `${a?.model.version ?? ''}:${a?.finishedAt ?? ''}`;

  const act = async (fn: () => Promise<unknown>) => {
    setErr(null); setBusy(true);
    try { await fn(); await an.refetch(); void qc.invalidateQueries({ queryKey: ['vision-analyses'] }); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const seek = (ms: number) => { setSeq(null); loopRef.current = null; player.current?.pause(); player.current?.seek(ms); };
  // «Revisión rápida»: one action at a time, its clip looping.
  const [quick, setQuick] = useState(false);
  const loopRef = useRef<{ startMs: number; endMs: number } | null>(null);
  const playLoop = useCallback((startMs: number, endMs: number) => {
    setSeq(null); seqRef.current = null;
    loopRef.current = { startMs, endMs };
    player.current?.seek(startMs);
    void player.current?.play();
  }, []);
  const togglePlay = useCallback(() => { const v = player.current?.el; if (!v) return; if (v.paused) void player.current?.play(); else player.current?.pause(); }, []);
  const openQuick = () => { setQuick(true); stage.current?.scrollIntoView({ block: 'start' }); };
  const closeQuick = () => { setQuick(false); loopRef.current = null; player.current?.pause(); };
  // Clips played one after the other (a number of the provisional statistics): each from its start to its end.
  const [seq, setSeq] = useState<{ clips: SeqClip[]; i: number } | null>(null);
  const seqRef = useRef(seq);
  seqRef.current = seq;
  const playClips = (clips: SeqClip[]) => {
    if (!clips.length) return;
    loopRef.current = null;
    setSeq({ clips, i: 0 });
    player.current?.seek(clips[0]!.startMs);
    void player.current?.play();
  };
  const onTime = (ms: number) => {
    const lp = loopRef.current;
    if (lp && (ms >= lp.endMs || ms < lp.startMs - 500)) { player.current?.seek(lp.startMs); return; }
    const q = seqRef.current;
    if (!q) return;
    const c = q.clips[q.i]!;
    if (ms < c.endMs) return;
    const next = q.clips[q.i + 1];
    if (next) { seqRef.current = { ...q, i: q.i + 1 }; setSeq(seqRef.current); player.current?.seek(next.startMs); }
    else { seqRef.current = null; setSeq(null); player.current?.pause(); }
  };

  return (
    <div className="page vision-player">
      <PageHeader crumbs={<><Link to="/videos">Videoteca</Link> › {video?.label ?? 'Video'}</>} title="Detecciones"
        subtitle={video ? `${video.homeName ?? ''}${video.awayName ? ` vs ${video.awayName}` : ''}` : undefined}
        actions={canEdit && st && (st.state === 'stale' || st.state === 'none' || st.state === 'error') ? (
          <button className="btn btn-primary" disabled={busy} onClick={() => act(() => libraryApi.analyze(id, video?.label ?? 'video'))} data-testid="reanalyze-page">
            {st.state === 'stale' ? 'Reanalizar' : 'Analizar'}
          </button>
        ) : undefined} />
      <VisionAlert error={err ?? an.error} />
      <div className="vp-grid">
        <div className="vp-main">
          <div className="vp-stage" ref={stage}>
            <VideoPlayer ref={player} src={video ? vapi.streamUrl(id) : null} onTime={onTime} />
            {a && video && <DetectionOverlay key={dataKey} videoId={id} player={player} layers={layers} cal={cal} editing={calEdit} onEdit={setCalEdit}
              marks={marks} pick={picking} names={who} onPick={(pp) => { if (pickFor === 'player') setFocusTrack(pp.track); else setPicked(pp); setPickFor(null); }} />}
          </div>
          {quick && actQ.data?.chain && <QuickReview key={actQ.data.chain.createdAt} videoId={id} chain={actQ.data.chain} who={who}
            playLoop={playLoop} togglePlay={togglePlay} onClose={closeQuick} onError={setErr} />}
          {seq && <div className="alert alert-info row-wrap" data-testid="vp-seq">Clip {seq.i + 1} de {seq.clips.length} · {seq.clips[seq.i]!.label}<div className="spacer" />
            <button className="btn btn-sm btn-ghost" onClick={() => { setSeq(null); player.current?.pause(); }}>Detener</button></div>}
          {a && <GameStateBar videoId={id} gs={an.data?.gameState ?? null} durationMs={a.video.durationMs ?? 0} canEdit={canEdit}
            currentMs={() => player.current?.currentMs() ?? 0} seek={seek} onError={setErr}
            onChanged={(gs: GameState) => qc.setQueryData(['vision-analysis', id], (d: typeof an.data) => (d ? { ...d, gameState: gs } : d))}
            missingHint={st?.gameState === false ? 'Sin estado de juego (saque / juego / sin juego): descarga «Estado de juego» en Visión → Modelos y reanaliza el video.' : null} />}
          {a && actQ.data?.chain && <ProvisionalStatsPanel chain={actQ.data.chain} videoId={id} videoLabel={video?.label ?? 'video'} matchId={video?.matchId ?? null}
            canEdit={canEdit} seek={seek} playClips={playClips} onError={setErr} who={who} />}
          {a && <PlayersPanel videoId={id} matchId={video?.matchId ?? null} canEdit={canEdit} seek={seek} focus={focusTrack} onError={setErr}
            picking={pickFor === 'player'} onPick={(on) => {
              setPickFor(on ? 'player' : null);
              // The panel is below the video: bring the video into view to tap the player (the panel scrolls back to them).
              if (on) { player.current?.pause(); stage.current?.scrollIntoView({ block: 'center' }); }
            }} />}
          {a && actQ.data?.chain && canEdit && video?.matchId && <AcceptPanel chain={actQ.data.chain} videoId={id} matchId={video.matchId} originMs={video.originMs ?? null}
            seek={seek} onError={setErr} who={who} />}
          {st && (st.state === 'running' || st.state === 'queued') && (
            <div className="alert alert-info" data-testid="vp-running">{st.state === 'queued' ? 'En cola para analizar…' : `Analizando… ${Math.round((st.progress?.pct ?? 0) * 100)} % · ${st.progress?.message ?? ''}`}</div>
          )}
        </div>
        <aside className="vp-side">
          <section className="panel">
            <div className="panel-head"><h2>Análisis</h2><div className="spacer" />
              {st && <span className={`badge ${st.state === 'done' ? 'badge-success' : st.state === 'stale' ? 'badge-warning' : ''}`} data-testid="vp-state">
                {st.state === 'done' ? 'Al día' : st.state === 'stale' ? 'Desactualizado' : st.state === 'none' ? 'Sin analizar' : st.state === 'error' ? 'Error' : 'En curso'}</span>}
            </div>
            <div className="panel-body vp-facts">
              {canEdit && st && <AnalysisOptionsForm used={a?.params} busy={busy || st.state === 'queued' || st.state === 'running'}
                onRun={(o) => act(() => libraryApi.analyze(id, video?.label ?? 'video', o))} />}
              {!a ? (st?.state === 'error' && st.error ? <AnalysisError error={st.error} jobId={st.jobId ?? null} /> : <div className="faint">Este video todavía no tiene detecciones.</div>) : (
                <dl>
                  <div><dt>Modelos</dt><dd data-testid="vp-version">{a.stack ? 'volleyball_analytics' : `${a.model.version} (anterior al cambio)`}{st?.state === 'stale' && <span className="faint"> (los modelos cambiaron: reanaliza)</span>} · balón {a.model.imgsz} px · {a.model.half ? 'FP16' : 'FP32'} · {a.model.device === 'cpu' ? 'CPU' : 'GPU'}</dd></div>
                  <div><dt>Analizado</dt><dd>{new Date(a.finishedAt).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })} · {a.video.frames} fotogramas · {a.timing.fps} fps</dd></div>
                </dl>
              )}
            </div>
          </section>
          {st && <ActionsSide who={who} videoId={id} label={video?.label ?? 'video'} canEdit={canEdit} analyzed={!!a}
            seekAndPlay={(ms) => { loopRef.current = null; player.current?.seek(ms); void player.current?.play(); }}
            picking={pickFor === 'example'} onPicking={(on) => { setPickFor(on ? 'example' : null); setPicked(null); if (on) { player.current?.pause(); stage.current?.scrollIntoView({ block: 'center' }); } }} picked={picked} onPickedDone={() => setPicked(null)}
            onQuickReview={canEdit ? openQuick : undefined} />}
          {a && <>
            <section className="panel">
              <div className="panel-head"><h2>Capas</h2></div>
              <div className="panel-body vp-layers">
                {([['players', 'Jugadores'], ['ids', 'Número de seguimiento'], ['ball', 'Balón'], ['trail', 'Trayectoria (1,5 s)'], ['court', 'Cancha calibrada']] as [keyof Layers, string][]).map(([k, l]) => (
                  <label key={k} className="check"><input type="checkbox" checked={layers[k]} disabled={k === 'court' && !cal} onChange={(e) => setLayers({ ...layers, [k]: e.target.checked })} /> {l}</label>
                ))}
                <div className="vp-legend faint">
                  <span><i className="lg-ball" /> detectado</span><span><i className="lg-roi" /> recuperado en recorte</span>
                  <span><i className="lg-interp" /> interpolado</span><span><i className="lg-pred" /> solo predicho</span>
                </div>
              </div>
            </section>
            <section className="panel" data-testid="vp-ball">
              <div className="panel-head"><h2>Balón</h2></div>
              <div className="panel-body vp-facts">
                <dl>
                  <div><dt>Detectado</dt><dd><b className="num">{a.stats.ballDetectedPct} %</b> de los fotogramas</dd></div>
                  <div><dt>Fotograma completo</dt><dd className="num">{a.stats.ballFullFramePct} %</dd></div>
                  <div><dt>Recuperado con recorte (ROI)</dt><dd className="num">{a.stats.ballRoiPct} % · {a.timing.roiHits} de {a.timing.roiCalls} búsquedas</dd></div>
                  <div><dt>Con interpolación</dt><dd className="num">{a.stats.ballWithInterpolationPct} %</dd></div>
                </dl>
                <div className="faint vp-note">«Detectado» no es precisión: un falso positivo también cuenta. Revisa «Dónde falla» y la trayectoria sobre el video.</div>
              </div>
            </section>
            <section className="panel">
              <div className="panel-head"><h2>Jugadores</h2></div>
              <div className="panel-body vp-facts"><dl>
                <div><dt>Por fotograma</dt><dd className="num">{a.stats.avgPlayers} en promedio</dd></div>
                <div><dt>Seguimientos distintos</dt><dd className="num">{a.stats.tracks}</dd></div>
                {a.stats.offCourtDropped != null && a.calibration.present && <div><dt>Fuera de la cancha</dt><dd className="num" data-testid="vp-offcourt">{a.stats.offCourtDropped} detecciones descartadas</dd></div>}
              </dl>
              <div className="faint vp-note">{a.calibration.present
                ? 'Solo se siguen las personas con los pies sobre la cancha (más 1,5 m a los lados y 3 m detrás de las líneas): árbitros, banca y público quedan fuera.'
                : 'Sin calibración se siguen todas las personas, también árbitros, banca y público. Calibra la cancha y reanaliza.'}</div></div>
            </section>
            <section className="panel" data-testid="vp-gaps">
              <div className="panel-head"><h2>Dónde falla</h2></div>
              <div className="panel-body">
                {!a.stats.gaps.length && !a.stats.jumps.length ? <div className="faint">Sin huecos de más de medio segundo ni saltos imposibles.</div> : <>
                  {a.stats.gaps.length > 0 && <div className="vp-list-title">Sin balón ({a.stats.gapCount} {a.stats.gapCount === 1 ? 'tramo' : 'tramos'} de ≥ 0,5 s)</div>}
                  <div className="vp-list">{a.stats.gaps.map((g) => (
                    <button key={g.fromMs} className="vp-item" onClick={() => seek(g.fromMs)}><span className="num">{fmtMs(g.fromMs)}–{fmtMs(g.toMs)}</span><span className="faint">{g.frames} fotogramas</span></button>
                  ))}</div>
                  {a.stats.jumps.length > 0 && <div className="vp-list-title">Saltos imposibles del balón ({a.stats.jumpCount})</div>}
                  <div className="vp-list">{a.stats.jumps.map((j) => (
                    <button key={j.ms} className="vp-item" onClick={() => seek(j.ms)}><span className="num">{fmtMs(j.ms)}</span><span className="faint">probable falso positivo</span></button>
                  ))}</div>
                </>}
              </div>
            </section>
          </>}
          <CalibrationPanel videoId={id} cal={an.data?.calibration ?? null} editing={calEdit} onEditing={setCalEdit} cams={cams.data?.cameras ?? []} canEdit={canEdit}
            currentMs={() => player.current?.currentMs() ?? 0} onSaved={() => { setCalEdit(null); void an.refetch(); void cams.refetch(); }} onError={setErr} />
        </aside>
      </div>
    </div>
  );
}

function AnalysisOptionsForm({ used, busy, onRun }: { used?: Record<string, unknown>; busy: boolean; onRun: (o: AnalysisOptions) => void }) {
  const num = (k: string, d: number) => (typeof used?.[k] === 'number' ? (used[k] as number) : d);
  const [o, setO] = useState<AnalysisOptions>({ conf: num('conf', 0.1), ballStartConf: num('ballStartConf', 0.35), playerConf: num('playerConf', 0.25), roi: used?.roi !== false, roiSize: num('roiSize', 384), imgsz: (used?.imgsz as number | null) ?? null, gameState: used?.gameState !== false });
  const f = (k: keyof AnalysisOptions, v: string) => setO({ ...o, [k]: v === '' ? null : Number(v) });
  return (
    <details className="vp-options" data-testid="vp-options">
      <summary>Opciones de análisis</summary>
      <div className="form-grid">
        <label className="field"><span>Umbral mínimo de candidatos</span><input className="input input-sm" type="number" step={0.01} min={0.01} max={0.9} value={o.conf ?? ''} onChange={(e) => f('conf', e.target.value)} /></label>
        <label className="field"><span>Umbral para empezar a seguir el balón</span><input className="input input-sm" type="number" step={0.01} min={0.01} max={0.95} value={o.ballStartConf ?? ''} onChange={(e) => f('ballStartConf', e.target.value)} data-testid="opt-ball-start" /></label>
        <label className="field"><span>Umbral de jugadores</span><input className="input input-sm" type="number" step={0.01} min={0.01} max={0.95} value={o.playerConf ?? ''} onChange={(e) => f('playerConf', e.target.value)} /></label>
        <label className="field"><span>Tamaño de imagen (vacío = el del modelo)</span><input className="input input-sm" type="number" step={32} min={320} max={1920} value={o.imgsz ?? ''} onChange={(e) => f('imgsz', e.target.value)} /></label>
        <label className="field"><span>Recorte del balón (px)</span><input className="input input-sm" type="number" step={32} min={160} max={1024} value={o.roiSize ?? ''} onChange={(e) => f('roiSize', e.target.value)} /></label>
      </div>
      <label className="check"><input type="checkbox" checked={o.roi !== false} onChange={(e) => setO({ ...o, roi: e.target.checked })} /> Buscar el balón en un recorte cuando se pierde</label>
      <label className="check"><input type="checkbox" checked={o.gameState !== false} onChange={(e) => setO({ ...o, gameState: e.target.checked })} /> Estado de juego (si el modelo está descargado)</label>
      <div className="faint vp-note">Umbrales más bajos encuentran más, pero traen más falsos positivos.</div>
      <button className="btn btn-sm btn-tinted" disabled={busy} onClick={() => onRun(o)} data-testid="opt-run">Analizar con estas opciones</button>
    </details>
  );
}

function CalibrationPanel({ videoId, cal, editing, onEditing, cams, canEdit, currentMs, onSaved, onError }: {
  videoId: string; cal: Calibration | null; editing: Calibration | null; onEditing: (c: Calibration | null) => void; cams: { id: string; name: string }[];
  canEdit: boolean; currentMs: () => number; onSaved: () => void; onError: (e: unknown) => void;
}) {
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => { setBusy(true); onError(null); try { await fn(); } catch (e) { onError(e); } finally { setBusy(false); } };
  return (
    <section className="panel" data-testid="vp-calibration">
      <div className="panel-head"><h2>Calibración de cancha</h2></div>
      <div className="panel-body stack">
        {!editing ? <>
          <div className="faint">{cal ? <>Calibrada{cal.profileName ? <> con la cámara <b>{cal.profileName}</b></> : cal.source === 'auto' ? ' (propuesta automática revisada)' : ' a mano'}. Los jugadores tienen posición en metros.</> : 'Sin calibrar: las detecciones funcionan, pero sin posiciones en la cancha.'}</div>
          {canEdit && <div className="row-wrap">
            <button className="btn btn-sm btn-tinted" onClick={() => { (document.querySelector('[data-testid="video"]') as HTMLVideoElement | null)?.pause(); onEditing(cal ?? DEFAULT_CAL); }} data-testid="calibrate">{cal ? 'Ajustar' : 'Calibrar'}</button>
            {cams.length > 0 && (
              <select className="input input-sm" style={{ width: 'auto' }} value="" aria-label="Usar una cámara guardada" disabled={busy}
                onChange={(e) => e.target.value && run(async () => { await libraryApi.applyCamera(videoId, e.target.value); onSaved(); })}>
                <option value="">Usar una cámara guardada…</option>
                {cams.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
          </div>}
          {cal && <div className="faint vp-note">Si la cámara no se movió, guarda esta calibración como cámara y úsala en los demás videos.</div>}
          {canEdit && cal && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => { const n = prompt('Nombre de la cámara (por ejemplo «Gimnasio, detrás del fondo»)'); if (n) void run(async () => { await libraryApi.saveCamera(n, videoId); onSaved(); }); }}>Guardar como cámara</button>}
        </> : <>
          <div className="faint">Arrastra los puntos sobre el video pausado: las <b>4 esquinas</b> de la cancha en orden (1 fondo izquierda, 2 fondo derecha, 3 cerca derecha, 4 cerca izquierda) y los <b>2 extremos de la red</b> (borde superior).</div>
          <div className="row-wrap">
            <button className="btn btn-sm" disabled={busy} onClick={() => run(async () => { const r = await libraryApi.autoCalibration(videoId, currentMs()); onEditing({ ...editing, corners: r.proposal.corners, source: 'auto' }); })} data-testid="cal-auto">Proponer automáticamente</button>
            <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => run(async () => { await libraryApi.saveCalibration(videoId, editing); onSaved(); })} data-testid="cal-save">Guardar</button>
            <button className="btn btn-sm btn-ghost" onClick={() => onEditing(null)}>Cancelar</button>
          </div>
          <div className="faint vp-note">La propuesta automática usa el modelo de cancha de volleyball_analytics (descárgalo en Visión → Modelos); pone las 4 esquinas, no la red. Revísala siempre: la calibración se aplica al próximo análisis.</div>
        </>}
      </div>
    </section>
  );
}

/** Canvas over the video: boxes, ball, trajectory and court, synchronised with the frame on screen. */
function DetectionOverlay({ videoId, player, layers, cal, editing, onEdit, marks, pick, onPick, names }: {
  videoId: string; player: React.RefObject<PlayerHandle | null>; layers: Layers; cal: Calibration | null;
  editing: Calibration | null; onEdit: (c: Calibration) => void;
  marks: Mark[]; pick: boolean; onPick: (p: PickedPlayer) => void; names: Record<number, TrackWho>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const cache = useRef(new Map<number, DetFrame[] | 'loading'>());
  const [rect, setRect] = useState({ dx: 0, dy: 0, w: 1, h: 1, W: 1, H: 1 });
  const drag = useRef<number | null>(null);
  const state = useRef({ layers, cal, marks, pick, names });
  state.current = { layers, cal, marks, pick, names };

  const geometry = useCallback(() => {
    const v = player.current?.el;
    const c = canvas.current;
    if (!v || !c) return null;
    const W = c.clientWidth, H = c.clientHeight;
    const vw = v.videoWidth || 16, vh = v.videoHeight || 9;
    const s = Math.min(W / vw, H / vh);
    return { dx: (W - vw * s) / 2, dy: (H - vh * s) / 2, w: vw * s, h: vh * s, W, H };
  }, [player]);

  const ensure = useCallback((ms: number) => {
    for (const k of [Math.floor(ms / WINDOW), Math.floor(ms / WINDOW) + 1]) {
      if (k < 0 || cache.current.has(k)) continue;
      cache.current.set(k, 'loading');
      libraryApi.frames(videoId, k * WINDOW, (k + 1) * WINDOW - 1).then((r) => { cache.current.set(k, r.frames); draw(player.current?.currentMs() ?? 0); }, () => cache.current.delete(k));
    }
  }, [videoId]); // eslint-disable-line react-hooks/exhaustive-deps

  const frameAt = (ms: number): DetFrame | null => {
    const arr = cache.current.get(Math.floor(ms / WINDOW));
    if (!Array.isArray(arr) || !arr.length) return null;
    let lo = 0, hi = arr.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (arr[mid]!.ms <= ms + 1) lo = mid; else hi = mid - 1; }
    const f = arr[lo]!;
    return Math.abs(f.ms - ms) <= 60 ? f : null;
  };
  const trail = (ms: number): [number, number][] => {
    const out: [number, number][] = [];
    for (const k of [Math.floor((ms - TRAIL_MS) / WINDOW), Math.floor(ms / WINDOW)]) {
      const arr = cache.current.get(k);
      if (Array.isArray(arr)) for (const f of arr) if (f.ms > ms - TRAIL_MS && f.ms <= ms + 1 && f.b && f.b[5] !== 'pred') out.push([f.b[0], f.b[1]]);
    }
    return out;
  };

  const draw = useCallback((ms: number) => {
    const c = canvas.current;
    const g = geometry();
    if (!c || !g) return;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(g.W * dpr) || c.height !== Math.round(g.H * dpr)) { c.width = Math.round(g.W * dpr); c.height = Math.round(g.H * dpr); }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, g.W, g.H);
    const X = (x: number) => g.dx + x * g.w, Y = (y: number) => g.dy + y * g.h;
    const { layers: L, cal: C, marks: M, pick: P } = state.current;
    ensure(ms);
    if (L.court && C) {
      const h = homography(COURT_CORNERS, C.corners);
      ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = 1.5;
      const line = (a: [number, number], b: [number, number]) => { const p = applyH(h, ...a), q = applyH(h, ...b); ctx.beginPath(); ctx.moveTo(X(p[0]), Y(p[1])); ctx.lineTo(X(q[0]), Y(q[1])); ctx.stroke(); };
      line([0, 0], [9, 0]); line([9, 0], [9, 18]); line([9, 18], [0, 18]); line([0, 18], [0, 0]);
      ctx.setLineDash([6, 5]); line([0, 9], [9, 9]); line([0, 6], [9, 6]); line([0, 12], [9, 12]); ctx.setLineDash([]);
      if (C.net?.length === 2) { ctx.strokeStyle = '#e2408a'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(X(C.net[0]![0]), Y(C.net[0]![1])); ctx.lineTo(X(C.net[1]![0]), Y(C.net[1]![1])); ctx.stroke(); }
    }
    const f = frameAt(ms);
    if (P && f) {  // choosing a player for an example: every detected player is clickable
      ctx.setLineDash([5, 3]); ctx.lineWidth = 2; ctx.strokeStyle = '#f2b000';
      for (const [, x1, y1, x2, y2] of f.p) ctx.strokeRect(X(x1), Y(y1), (x2 - x1) * g.w, (y2 - y1) * g.h);
      ctx.setLineDash([]);
    }
    if (L.players && f) {
      ctx.lineWidth = 2; ctx.font = '600 11px system-ui, sans-serif';
      for (const [tid, x1, y1, x2, y2] of f.p) {
        ctx.strokeStyle = '#2f80ff'; ctx.strokeRect(X(x1), Y(y1), (x2 - x1) * g.w, (y2 - y1) * g.h);
        if (L.ids) {
          const w = state.current.names[tid];
          const t = w?.confirmed ? w.label : `#${tid}`;
          const tw = ctx.measureText(t).width + 8;
          ctx.fillStyle = w?.confirmed ? '#1fa971' : '#2f80ff'; ctx.fillRect(X(x1), Y(y1) - 15, tw, 15); ctx.fillStyle = '#fff'; ctx.fillText(t, X(x1) + 4, Y(y1) - 4);
        }
      }
    }
    if (L.trail) {
      const pts = trail(ms);
      for (let i = 1; i < pts.length; i++) {
        // Never join two points the ball cannot travel between in that time (one of them is a false positive).
        if (Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]) > 0.15) continue;
        ctx.strokeStyle = `rgba(242,176,0,${0.15 + 0.75 * (i / pts.length)})`; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(X(pts[i - 1]![0]), Y(pts[i - 1]![1])); ctx.lineTo(X(pts[i]![0]), Y(pts[i]![1])); ctx.stroke();
      }
    }
    if (L.ball && f?.b) {
      const [cx, cy, bw, bh, , src] = f.b;
      const r = Math.max(7, (Math.max(bw * g.w, bh * g.h)) / 2 + 4);
      ctx.lineWidth = 2.5; ctx.strokeStyle = '#f2b000';
      ctx.setLineDash(src === 'interp' ? [4, 3] : src === 'pred' ? [2, 4] : []);
      ctx.globalAlpha = src === 'pred' ? 0.55 : 1;
      ctx.beginPath(); ctx.arc(X(cx), Y(cy), r, 0, Math.PI * 2); ctx.stroke();
      if (src === 'roi') { ctx.beginPath(); ctx.arc(X(cx), Y(cy), r + 4, 0, Math.PI * 2); ctx.stroke(); }
      ctx.setLineDash([]); ctx.globalAlpha = 1;
    }
    for (const m of M) {  // decoded actions around their moment, drawn last (on top)
      if (Math.abs(m.ms - ms) > MARK_MS) continue;
      const col = MARK_COLOR[m.status] ?? '#fff';
      ctx.lineWidth = 3; ctx.strokeStyle = col; ctx.font = '700 13px system-ui, sans-serif';
      let lx = 0, ly = 0;
      if (m.box) { const [x1, y1, x2, y2] = m.box; ctx.strokeRect(X(x1), Y(y1), (x2 - x1) * g.w, (y2 - y1) * g.h); lx = X(x1); ly = Y(y1) - 18; }
      else if (m.ball) { ctx.beginPath(); ctx.arc(X(m.ball[0]), Y(m.ball[1]), 16, 0, Math.PI * 2); ctx.stroke(); lx = X(m.ball[0]) + 18; ly = Y(m.ball[1]) - 9; }
      else continue;
      const t = m.status === 'pendiente' ? `${m.label} ?` : m.label;
      const tw = ctx.measureText(t).width + 10;
      ctx.fillStyle = col; ctx.fillRect(lx, Math.max(0, ly), tw, 18); ctx.fillStyle = '#111'; ctx.fillText(t, lx + 5, Math.max(0, ly) + 13);
    }
  }, [geometry, ensure]); // eslint-disable-line react-hooks/exhaustive-deps

  // Follow the frame actually presented (requestVideoFrameCallback), not the animation clock.
  useEffect(() => {
    const v = player.current?.el as (HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, m: { mediaTime: number }) => void) => number; cancelVideoFrameCallback?: (h: number) => void }) | null | undefined;
    if (!v) return;
    let handle = 0, raf = 0, alive = true;
    const onFrame = (_: number, m: { mediaTime: number }) => { if (!alive) return; draw(m.mediaTime * 1000); handle = v.requestVideoFrameCallback!(onFrame); };
    if (v.requestVideoFrameCallback) handle = v.requestVideoFrameCallback(onFrame);
    else { const loop = () => { if (!alive) return; draw(v.currentTime * 1000); raf = requestAnimationFrame(loop); }; raf = requestAnimationFrame(loop); }
    const redraw = () => { draw(v.currentTime * 1000); setRect(geometry() ?? rect); };
    v.addEventListener('seeked', redraw); v.addEventListener('loadedmetadata', redraw);
    const ro = new ResizeObserver(redraw); ro.observe(v);
    redraw();
    return () => { alive = false; if (handle && v.cancelVideoFrameCallback) v.cancelVideoFrameCallback(handle); cancelAnimationFrame(raf); v.removeEventListener('seeked', redraw); v.removeEventListener('loadedmetadata', redraw); ro.disconnect(); };
  }, [player, draw, geometry]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { draw(player.current?.currentMs() ?? 0); }, [layers, cal, marks, pick, draw, player]);
  // A pointer position in the canvas's own CSS pixels. The app is zoomed (larger type): the bounding box is in screen
  // pixels and clientWidth in CSS pixels, so the two must not be mixed.
  const local = (e: { clientX: number; clientY: number }): [number, number] => {
    const c = canvas.current!;
    const r = c.getBoundingClientRect();
    return [(e.clientX - r.left) * (c.clientWidth / (r.width || 1)), (e.clientY - r.top) * (c.clientHeight / (r.height || 1))];
  };
  const pickAt = (e: React.MouseEvent) => {
    if (!pick) return;
    const [px, py] = local(e);
    const gm = geometry() ?? rect;
    const x = (px - gm.dx) / gm.w, y = (py - gm.dy) / gm.h;
    const ms = player.current?.currentMs() ?? 0;
    const f = frameAt(ms);
    // The smallest detected box under the click (players overlap at the net).
    const hit = (f?.p ?? []).filter(([, x1, y1, x2, y2]) => x >= x1 && x <= x2 && y >= y1 && y <= y2)
      .sort((p, q) => (p[3] - p[1]) * (p[4] - p[2]) - (q[3] - q[1]) * (q[4] - q[2]))[0];
    if (hit) onPick({ box: [hit[1], hit[2], hit[3], hit[4]], track: hit[0], ms: f!.ms });
  };

  const pts: [number, number][] = editing ? [...editing.corners, ...(editing.net ?? [])] : [];
  const move = (e: React.PointerEvent) => {
    if (drag.current == null || !editing) return;
    const [px, py] = local(e);
    const gm = geometry() ?? rect;
    const x = Math.min(1.1, Math.max(-0.1, (px - gm.dx) / gm.w)), y = Math.min(1.1, Math.max(-0.1, (py - gm.dy) / gm.h));
    const i = drag.current;
    const corners = editing.corners.map((p, k) => (k === i ? [x, y] : p)) as [number, number][];
    const net = (editing.net?.length === 2 ? editing.net : DEFAULT_CAL.net).map((p, k) => (k === i - 4 ? [x, y] : p)) as [number, number][];
    onEdit({ ...editing, corners, net });
  };
  return (
    <>
      <canvas ref={canvas} className={`vp-canvas ${pick ? 'picking' : ''}`} data-testid="vp-canvas" onClick={pickAt} />
      {editing && (
        <svg className="vp-cal" width="100%" height="100%" onPointerMove={move} onPointerUp={() => { drag.current = null; }} data-testid="vp-cal">
          <polygon points={editing.corners.map(([x, y]) => `${rect.dx + x * rect.w},${rect.dy + y * rect.h}`).join(' ')} className="vp-cal-poly" />
          {editing.net?.length === 2 && <line x1={rect.dx + editing.net[0]![0] * rect.w} y1={rect.dy + editing.net[0]![1] * rect.h} x2={rect.dx + editing.net[1]![0] * rect.w} y2={rect.dy + editing.net[1]![1] * rect.h} className="vp-cal-net" />}
          {pts.map(([x, y], i) => (
            <g key={i} className={`vp-handle ${i >= 4 ? 'net' : ''}`} transform={`translate(${rect.dx + x * rect.w},${rect.dy + y * rect.h})`}
              onPointerDown={(e) => { drag.current = i; (e.currentTarget as Element).setPointerCapture?.(e.pointerId); e.preventDefault(); }} data-testid={`vp-handle-${i}`}>
              <circle r={9} /><text x={12} y={4}>{HANDLE_LABEL[i]}</text>
            </g>
          ))}
        </svg>
      )}
    </>
  );
}
