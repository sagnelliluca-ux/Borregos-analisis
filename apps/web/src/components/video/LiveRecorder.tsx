import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { syncClock } from '../../lib/clock';
import { fmtMs, type VideoInfo } from '../../lib/video/api';
import { RecordingSession, pickMime, type RecState } from '../../lib/video/recorder';
import type { LiveSync, StreamState } from '../../lib/live/sync';
import { VideoPlayer } from './VideoPlayer';
import { Icon } from '../ui';

/**
 * Camera connected to this computer (webcam, USB camera, HDMI capture card): records for the analysis
 * (origin on the server clock, so every scouted action is placed automatically) and, when it is the camera
 * on air, also feeds the live stream (a new recording part that goes live, exactly like a phone camera).
 */
export function LiveRecorder({ matchId, sync, stream, onReady }: {
  matchId: string; sync?: LiveSync | null; stream?: StreamState | null;
  /** Reports whether the camera is open (so it can be chosen as the camera on air). */
  onReady?: (open: boolean) => void;
}) {
  const qc = useQueryClient();
  const [media, setMedia] = useState<MediaStream | null>(null);
  const mediaRef = useRef<MediaStream | null>(null);
  const [cams, setCams] = useState<MediaDeviceInfo[]>([]);
  const [cam, setCam] = useState('');
  const [quality, setQuality] = useState<'720p' | '1080p'>('720p');
  const [label, setLabel] = useState('Cámara del computador');
  const [err, setErr] = useState<string | null>(null);
  const [rec, setRec] = useState<RecState>({ recording: false, streaming: false, startedAt: null, sent: 0, queued: 0, error: null, videoId: null });
  const [finishing, setFinishing] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [done, setDone] = useState<VideoInfo | null>(null);
  const session = useRef<RecordingSession | null>(null);
  const busy = useRef(false);
  const supported = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && pickMime() !== null;

  useEffect(() => { session.current = new RecordingSession(matchId, null, setRec); }, [matchId]);
  useEffect(() => { if (!rec.recording) return; const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t); }, [rec.recording]);
  useEffect(() => () => { mediaRef.current?.getTracks().forEach((t) => t.stop()); }, []);
  useEffect(() => { onReady?.(!!media); }, [media]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!rec.recording && !finishing) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [rec.recording, finishing]);

  const open = async (deviceId?: string, q: '720p' | '1080p' = quality) => {
    setErr(null);
    try {
      const [w, h] = q === '1080p' ? [1920, 1080] : [1280, 720];
      const s = await navigator.mediaDevices.getUserMedia({
        video: { deviceId: deviceId ? { exact: deviceId } : undefined, width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: 30 } },
        audio: true,
      }).catch(() => navigator.mediaDevices.getUserMedia({ video: deviceId ? { deviceId: { exact: deviceId } } : true, audio: false }));
      if (!session.current?.active) mediaRef.current?.getTracks().forEach((t) => t.stop());
      mediaRef.current = s;
      setMedia(s);
      setCam(s.getVideoTracks()[0]?.getSettings().deviceId ?? '');
      setCams((await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput'));
      setDone(null);
      void syncClock();
    } catch (e) {
      setErr((e as Error).name === 'NotAllowedError' ? 'Permiso de cámara denegado. Actívalo en el navegador para grabar.' : `No se pudo abrir la cámara: ${(e as Error).message}`);
    }
  };

  async function start(withStream: boolean) {
    const s = session.current, m = mediaRef.current;
    if (!s || !m || busy.current) return;
    busy.current = true;
    setErr(null);
    try {
      if (s.active) await s.stop();
      await s.start(m, { label: withStream ? `${label} (transmisión)` : label, stream: withStream });
    } catch (e) { setErr((e as Error).message); } finally { busy.current = false; }
  }
  async function stop() {
    if (busy.current || !session.current?.active) return;
    busy.current = true;
    setFinishing(true);
    try {
      const v = await session.current.stop();
      if (v) setDone(v);
      void qc.invalidateQueries({ queryKey: ['videos'] });
      void qc.invalidateQueries({ queryKey: ['analysis-data'] });
    } finally { busy.current = false; setFinishing(false); }
  }

  // This computer's camera was chosen to go on air: start a new recording part that also goes live.
  const armed = !!sync && stream?.status === 'waiting' && stream.cameraId === sync.deviceId;
  const armKey = armed ? stream!.destinations.map((d) => d.name).join('|') : null;
  const lastArm = useRef<string | null>(null);
  useEffect(() => {
    if (!armed) { lastArm.current = null; return; }
    if (!media || lastArm.current === armKey) return;
    lastArm.current = armKey;
    void start(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [armed, armKey, media]);

  const close = () => { mediaRef.current?.getTracks().forEach((t) => t.stop()); mediaRef.current = null; setMedia(null); setDone(null); };
  const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
  const onAir = !!sync && !!stream && stream.cameraId === sync.deviceId && ['waiting', 'starting', 'live'].includes(stream.status);
  const statusChip = rec.recording
    ? <span className="badge badge-live" data-testid="rec-time">● REC {fmtMs(rec.startedAt ? now - rec.startedAt : 0)}</span>
    : finishing ? <span className="badge">Guardando…</span>
    : done ? <span className="badge badge-success">Guardado</span>
    : media ? <span className="badge">Vista previa</span> : null;

  return (
    <div className="panel rec-panel" data-testid="live-recorder">
      <div className="panel-head">
        <div>
          <h2>Cámara del computador</h2>
          <div className="faint" style={{ fontSize: 13, marginTop: 2 }}>Webcam, cámara USB o capturadora HDMI conectada a este computador.</div>
        </div>
        <div className="spacer" />
        {onAir && stream?.status === 'live' && <span className="badge badge-live">AL AIRE</span>}
        {statusChip}
      </div>
      <div className="panel-body stack">
        {!supported ? (
          <div className="rec-stage rec-empty"><span>Este navegador no permite grabar video. Usa Chrome, Edge o Safari actualizados.</span></div>
        ) : !media ? (
          <div className="rec-stage rec-empty">
            <span className="rec-empty-icon"><Icon name="video" size={34} /></span>
            <b>Conecta la cámara al computador y actívala</b>
            <span>Sirve cualquier webcam o cámara USB, y cámaras profesionales con una capturadora HDMI → USB. Cada acción registrada queda enlazada al video.</span>
            <button className="btn btn-primary" onClick={() => open()}>Activar cámara</button>
          </div>
        ) : (
          <>
            <VideoPlayer stream={media} className={`rec-stage ${onAir ? 'on-air' : ''}`}
              badge={rec.recording ? <span className="rec-dot">● REC {fmtMs(rec.startedAt ? now - rec.startedAt : 0)}</span> : label} />
            <div className="rec-toolbar">
              {!rec.recording && !finishing && (
                <>
                  <label className="rec-field">
                    <span>Cámara</span>
                    <select className="input" value={cam} onChange={(e) => void open(e.target.value)} aria-label="Cámara">
                      {cams.map((c, i) => <option key={c.deviceId} value={c.deviceId}>{c.label || `Cámara ${i + 1}`}</option>)}
                    </select>
                  </label>
                  <label className="rec-field" style={{ flex: '0 1 150px' }}>
                    <span>Calidad</span>
                    <select className="input" value={quality} onChange={(e) => { const q = e.target.value as '720p' | '1080p'; setQuality(q); void open(cam, q); }} aria-label="Calidad">
                      <option value="720p">720p</option><option value="1080p">1080p</option>
                    </select>
                  </label>
                  <label className="rec-field">
                    <span>Nombre</span>
                    <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Nombre de la grabación" maxLength={70} />
                  </label>
                  <div className="rec-actions">
                    <button className="btn btn-ghost" onClick={close}>Apagar cámara</button>
                    <button className="btn btn-danger rec-btn" onClick={() => void start(false)} data-testid="rec-start" disabled={!label.trim()}>● Grabar</button>
                  </div>
                </>
              )}
              {(rec.recording || finishing) && (
                <>
                  <span className="num faint rec-net" data-testid="rec-net">Subido {mb(rec.sent)}{rec.queued ? ` · en espera ${mb(rec.queued)}` : ''}{rec.streaming ? ' · en vivo' : ''}</span>
                  <div className="rec-actions">
                    <button className="btn btn-danger rec-btn" onClick={() => void stop()} disabled={finishing} data-testid="rec-stop">{finishing ? 'Guardando…' : '■ Detener y guardar'}</button>
                  </div>
                </>
              )}
            </div>
            {done && (
              <div className="alert alert-info row-wrap" style={{ margin: 0 }}>
                <span>Grabación guardada: {done.durationMs ? fmtMs(done.durationMs) : ''} · {mb(done.sizeBytes)}. Las acciones ya están sincronizadas.</span>
                <Link className="btn btn-sm btn-primary" to={`/analysis?match=${matchId}&video=${done.id}`} data-testid="rec-analyze">Analizar grabación</Link>
              </div>
            )}
            {rec.error && <div className="alert alert-warning" style={{ margin: 0 }}>{rec.error}</div>}
          </>
        )}
        {err && <div className="alert alert-error" style={{ margin: 0 }}>{err}</div>}
      </div>
    </div>
  );
}
