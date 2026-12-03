import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { clearDeviceToken, deviceId, deviceToken, saveDeviceToken } from '../lib/live/device';
import { useLiveMatch } from '../lib/live/useLiveMatch';
import { CameraPeers } from '../lib/live/rtc';
import { RecordingSession, pickMime, type RecState } from '../lib/video/recorder';
import { overlayPng, scoreData, streamSize } from '../lib/overlay';
import { fmtMs } from '../lib/video/api';
import { BrandLogo, Splash } from '../components/ui';
import { SyncBadge } from '../components/live';

/** Phone camera: joins a match from the QR (https), films, records for analysis and feeds the live stream. */
export function CameraPage() {
  const { matchId } = useParams() as { matchId?: string };
  const [params] = useSearchParams();
  const nav = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const code = params.get('code');
  const secret = params.get('k');

  useEffect(() => {
    if (matchId || !code) return;
    if (!window.isSecureContext) { setError('La cámara necesita una conexión segura: abre el enlace https del QR de cámara.'); return; }
    (async () => {
      try {
        const res = await fetch('/api/live/join', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code, ...(secret ? { secret } : {}), deviceId: deviceId(), label: 'Cámara', kind: 'phone' }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(res.status === 404 ? 'Código no válido o caducado: genera un QR nuevo en el computador.' : body.error ?? 'No se pudo conectar');
        saveDeviceToken(body.matchId, body.token);
        nav(`/camera/${body.matchId}`, { replace: true });
      } catch (e) {
        setError(e instanceof TypeError ? 'Sin conexión con el computador. Comprueba que el celular está en la misma red Wi-Fi.' : (e as Error).message);
      }
    })();
  }, [matchId, code, secret, nav]);

  if (!matchId) {
    return (
      <div className="scout"><div className="scout-center">
        <BrandLogo height={44} />
        <h1>Cámara del partido</h1>
        {error ? <div className="alert alert-error">{error}</div> : code ? <p className="dim">Conectando…</p> : <p className="dim">Escanea con este celular el «QR de cámara» que aparece en el computador (Centro de partido → Cámaras y transmisión).</p>}
      </div></div>
    );
  }
  const token = deviceToken(matchId);
  if (!token) {
    return <div className="scout"><div className="scout-center"><BrandLogo height={44} /><h1>Cámara del partido</h1><p className="dim">Este celular no está conectado al partido. Escanea el «QR de cámara» del computador.</p></div></div>;
  }
  return <Camera matchId={matchId} token={token} />;
}

type Facing = 'environment' | 'user';

function Camera({ matchId, token }: { matchId: string; token: string }) {
  const live = useLiveMatch(matchId, token, 'Cámara', 'camera');
  const { boot, snap, state, sync, bootError } = live;
  const video = useRef<HTMLVideoElement>(null);
  const [media, setMedia] = useState<MediaStream | null>(null);
  const mediaRef = useRef<MediaStream | null>(null);
  const [facing, setFacing] = useState<Facing>('environment');
  const [quality, setQuality] = useState<'720p' | '1080p'>('720p');
  const [mic, setMic] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [rec, setRec] = useState<RecState>({ recording: false, streaming: false, startedAt: null, sent: 0, queued: 0, error: null, videoId: null });
  const [now, setNow] = useState(Date.now());
  const session = useRef<RecordingSession | null>(null);
  const peers = useRef<CameraPeers | null>(null);
  const busy = useRef(false);
  const supported = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && pickMime() !== null;

  // ───── Camera ─────
  async function open(f: Facing = facing, q: '720p' | '1080p' = quality, withMic = mic) {
    setErr(null);
    try {
      const [w, h] = q === '1080p' ? [1920, 1080] : [1280, 720];
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: f }, width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: 30 } },
        audio: withMic ? { echoCancellation: false, noiseSuppression: false } : false,
      }).catch(() => navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: f } }, audio: false }));
      const old = mediaRef.current;
      mediaRef.current = s;
      setMedia(s);
      const vt = s.getVideoTracks()[0];
      if (vt) peers.current?.replaceVideo(vt);
      // Changing lens mid-recording: the running part keeps its tracks until it is restarted.
      if (old && !session.current?.active) old.getTracks().forEach((t) => t.stop());
    } catch (e) {
      setErr((e as Error).name === 'NotAllowedError' ? 'Permiso de cámara denegado. Actívalo en los ajustes del navegador para esta página.' : `No se pudo abrir la cámara: ${(e as Error).message}`);
    }
  }
  useEffect(() => { if (video.current) video.current.srcObject = media; }, [media]);
  useEffect(() => () => { mediaRef.current?.getTracks().forEach((t) => t.stop()); }, []);

  // Keep the screen on while the camera is open.
  useEffect(() => {
    if (!media) return;
    let lock: { release: () => Promise<void> } | null = null;
    const get = async () => { try { lock = await (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request('screen') ?? null; } catch { /* optional */ } };
    void get();
    const vis = () => { if (document.visibilityState === 'visible') void get(); };
    document.addEventListener('visibilitychange', vis);
    return () => { document.removeEventListener('visibilitychange', vis); void lock?.release().catch(() => {}); };
  }, [media]);

  // ───── Low-latency preview for the studio screen (WebRTC) ─────
  useEffect(() => {
    if (!sync) return;
    const p = new CameraPeers(sync, () => mediaRef.current);
    peers.current = p;
    return () => { p.dispose(); peers.current = null; };
  }, [sync]);

  // ───── Recording / streaming ─────
  useEffect(() => { session.current = new RecordingSession(matchId, token, setRec); }, [matchId, token]);
  useEffect(() => { if (!rec.recording) return; const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t); }, [rec.recording]);

  const stream = snap?.stream ?? null;
  // Armed for THIS camera (several phones may be filming).
  const armed = stream?.status === 'waiting' && (!stream.cameraId || stream.cameraId === sync?.deviceId);
  const streamOn = !!stream && ['waiting', 'starting', 'live'].includes(stream.status);

  async function startRec(withStream: boolean) {
    const s = session.current, m = mediaRef.current;
    if (!s || !m || busy.current) return;
    busy.current = true;
    try {
      if (s.active) await s.stop();
      await s.start(m, { label: withStream ? 'Cámara (transmisión)' : 'Cámara', stream: withStream });
    } catch (e) { setErr((e as Error).message); } finally { busy.current = false; }
  }
  async function stopRec() {
    if (busy.current) return;
    busy.current = true;
    try { await session.current?.stop(); } finally { busy.current = false; }
  }

  // A stream was armed on the computer: start a new recording part that also goes live.
  const armKey = armed ? `${stream!.destinations.map((d) => d.name).join('|')}` : null;
  const lastArm = useRef<string | null>(null);
  useEffect(() => {
    if (!armed) { lastArm.current = null; return; }
    if (!media || lastArm.current === armKey) return;
    lastArm.current = armKey;
    void startRec(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [armed, armKey, media]);

  // Remote control from the studio screen + status reports to it.
  const recRef = useRef(rec); recRef.current = rec;
  useEffect(() => {
    if (!sync) return;
    return sync.onSignal((_from, d: any) => {
      if (d?.kind !== 'cmd') return;
      if (d.cmd === 'record' && !session.current?.active) void startRec(false);
      if (d.cmd === 'stop' && session.current?.active) void stopRec();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sync]);
  useEffect(() => {
    if (!sync || !snap) return;
    const studios = snap.presence.filter((p) => p.role === 'studio').map((p) => p.deviceId);
    const t = setInterval(() => {
      const r = recRef.current;
      const vt = mediaRef.current?.getVideoTracks()[0]?.getSettings();
      for (const id of studios) sync.signal(id, { kind: 'cam-status', camera: !!mediaRef.current, recording: r.recording, streaming: r.streaming,
        startedAt: r.startedAt, sent: r.sent, queued: r.queued, error: r.error, width: vt?.width ?? null, height: vt?.height ?? null, viewers: peers.current?.viewers ?? 0 });
    }, 1000);
    return () => clearInterval(t);
  }, [sync, snap?.presence]);

  // Scoreboard overlay for the live stream: redrawn on every score change (and refreshed every 15 s).
  const sd = useMemo(() => (boot && state ? scoreData(boot, state) : null), [boot, state]);
  const ovKey = streamOn && sd ? JSON.stringify([sd, stream!.overlay, stream!.format, stream!.quality]) : null;
  useEffect(() => {
    if (!ovKey || !sd || !stream) return;
    const send = () => {
      const [w, h] = streamSize(stream.format, stream.quality);
      void fetch(`/api/live/${matchId}/stream/overlay`, {
        method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ png: overlayPng(w, h, sd, stream.overlay) }),
      }).catch(() => {});
    };
    send();
    const t = setInterval(send, 15000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ovKey]);

  if (bootError) {
    return (
      <div className="scout"><div className="scout-center"><BrandLogo height={44} /><h1>Cámara desconectada</h1><p className="dim">{bootError.message}</p>
        <button className="register-btn" onClick={() => { clearDeviceToken(matchId); location.href = '/camera'; }}>Volver a escanear</button></div></div>
    );
  }
  if (!boot || !snap) return <Splash label="Conectando la cámara" />;
  const set = state?.sets[state.sets.length - 1];
  const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
  const portrait = typeof window !== 'undefined' && window.innerHeight > window.innerWidth;

  return (
    <div className="cam" data-testid="camera-page">
      <video ref={video} className="cam-video" muted playsInline autoPlay />
      <div className="cam-top">
        <SyncBadge status={snap.status} pending={0} />
        <span className="cam-score">{boot.match.homeShort} {set?.score.H ?? 0}–{set?.score.A ?? 0} {boot.match.awayShort}</span>
        <span style={{ flex: 1 }} />
        {stream?.status === 'live' && <span className="badge badge-live" data-testid="cam-live">EN VIVO</span>}
        {armed && <span className="badge">Preparando transmisión…</span>}
        {rec.recording && <span className="badge badge-live" data-testid="cam-rec">● REC {fmtMs(rec.startedAt ? now - rec.startedAt : 0)}</span>}
      </div>
      {!media ? (
        <div className="cam-center">
          <BrandLogo height={40} onDark />
          <h2>Cámara del partido</h2>
          {!supported ? <p>Este navegador no permite grabar video. Usa Safari (iPhone) o Chrome (Android) actualizados.</p> : (
            <>
              <p>Coloca el celular en un tripié, en horizontal, con toda la cancha a la vista.</p>
              <div className="cam-opts">
                <label><input type="checkbox" checked={mic} onChange={(e) => setMic(e.target.checked)} /> Micrófono</label>
                <select className="input input-sm" value={quality} onChange={(e) => setQuality(e.target.value as '720p' | '1080p')} aria-label="Calidad">
                  <option value="720p">720p (recomendado)</option><option value="1080p">1080p</option>
                </select>
              </div>
              <button className="register-btn" onClick={() => open()} data-testid="cam-open">Activar cámara</button>
            </>
          )}
          {err && <div className="alert alert-error">{err}</div>}
        </div>
      ) : (
        <>
          {portrait && <div className="cam-hint">Gira el celular a horizontal para grabar la cancha completa</div>}
          <div className="cam-bottom">
            <button className="cam-small" onClick={() => { const f: Facing = facing === 'environment' ? 'user' : 'environment'; setFacing(f); void open(f); }} disabled={rec.recording} title="Cambiar cámara">⟲ Lente</button>
            {rec.recording
              ? <button className="cam-rec on" onClick={() => void stopRec()} data-testid="cam-stop" aria-label="Detener grabación"><span /></button>
              : <button className="cam-rec" onClick={() => void startRec(false)} data-testid="cam-record" aria-label="Grabar"><span /></button>}
            <div className="cam-stat num">
              {rec.recording ? <>Subido {mb(rec.sent)}{rec.queued > 500_000 ? ` · en espera ${mb(rec.queued)}` : ''}</> : 'Listo'}
              {(peers.current?.viewers ?? 0) > 0 && <div>Vista previa en el computador</div>}
            </div>
          </div>
          {(err || rec.error) && <div className="cam-err">{err ?? rec.error}</div>}
        </>
      )}
    </div>
  );
}
