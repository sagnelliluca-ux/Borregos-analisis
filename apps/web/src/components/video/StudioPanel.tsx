import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import type { MatchMedia, MatchState } from '@volleyscope/domain';
import { api, errorText } from '../../lib/api';
import type { Bootstrap } from '../../lib/live/useLiveMatch';
import type { LiveSync, StreamOverlayPrefs, StreamState, SyncSnapshot } from '../../lib/live/sync';
import { CameraPreview } from '../../lib/live/rtc';
import { drawScoreboard, overlayPng, scoreData, streamSize, type ScoreData } from '../../lib/overlay';
import { fmtMs } from '../../lib/video/api';
import { ErrorAlert, Icon, Switch } from '../ui';
import { LiveRecorder } from './LiveRecorder';

export const DEFAULT_PREFS: StreamOverlayPrefs = { show: true, position: 'tl', sets: true, serve: true, title: '' };

type Platform = 'youtube' | 'facebook' | 'instagram' | 'tiktok' | 'twitch' | 'custom';
interface Dest { id: string; enabled: boolean; platform: Platform; name: string; server: string; key: string }

/** Where to find the server URL and stream key on each platform (the key is private: it stays on this computer). */
export const PLATFORMS: Record<Platform, { label: string; server: string; help: string; vertical?: boolean }> = {
  youtube: { label: 'YouTube', server: 'rtmp://a.rtmp.youtube.com/live2', help: 'YouTube Studio → Crear → Emitir en directo → «Clave de transmisión». La primera vez YouTube tarda hasta 24 h en habilitar los directos.' },
  facebook: { label: 'Facebook', server: 'rtmps://live-api-s.facebook.com:443/rtmp', help: 'Facebook → Video en vivo (Live Producer) → «Software de transmisión» → copia la clave de transmisión.' },
  instagram: { label: 'Instagram', server: '', vertical: true, help: 'instagram.com en el computador → Crear → En vivo → copia «URL de transmisión» y «Clave de transmisión». Usa formato vertical.' },
  tiktok: { label: 'TikTok', server: '', vertical: true, help: 'TikTok LIVE Studio / Centro LIVE → «URL del servidor» y «Clave de transmisión» (solo cuentas habilitadas para LIVE con software). Usa formato vertical.' },
  twitch: { label: 'Twitch', server: 'rtmp://live.twitch.tv/app', help: 'Panel de creador → Configuración → Transmisión → «Clave de transmisión principal».' },
  custom: { label: 'Otro (RTMP)', server: '', help: 'Cualquier servicio que acepte RTMP/RTMPS (Kick, Restream, Vimeo, servidor propio…): pega la URL del servidor y la clave.' },
};
const STORE = 'vs.streamDestinations';
const loadDests = (): Dest[] => { try { return JSON.parse(localStorage.getItem(STORE) ?? '[]'); } catch { return []; } };
const saveDests = (d: Dest[]) => { try { localStorage.setItem(STORE, JSON.stringify(d)); } catch { /* storage unavailable */ } };
const fullUrl = (d: Dest) => (d.server.replace(/\/+$/, '') + (d.key.trim() ? `/${d.key.trim()}` : '')).trim();

interface CamStatus { camera: boolean; recording: boolean; streaming: boolean; startedAt: number | null; sent: number; queued: number; error: string | null; width: number | null; height: number | null; at: number }

const SOURCE_LABEL: Record<MatchMedia['source'], string> = { none: 'Sin video', phone: 'Celular', computer: 'Cámara del computador' };

export interface StudioMedia {
  /** Choice for the current set (or the one being prepared); null = not chosen (older matches). */
  media: MatchMedia | null;
  /** Changed on this computer during the set (e.g. a camera failed); cleared when the set's choice changes. */
  override: MatchMedia | null;
  setOverride: (m: MatchMedia | null) => void;
  /** What is in use now. */
  eff: MatchMedia;
  streamActive: boolean;
  /** No camera and no stream: the panel shrinks to one line. */
  off: boolean;
}

/** Which camera the match uses right now (lifted so the match centre can arrange the page around it). */
export function useStudioMedia(media: MatchMedia | null, snap: SyncSnapshot): StudioMedia {
  const [override, setOverride] = useState<MatchMedia | null>(null);
  const mediaKey = JSON.stringify(media);
  useEffect(() => setOverride(null), [mediaKey]);
  const stream = snap.stream;
  const streamActive = !!stream && ['waiting', 'starting', 'live'].includes(stream.status);
  const phoneCams = snap.presence.filter((p) => p.role === 'camera').length;
  const eff: MatchMedia = override ?? media ?? { source: phoneCams ? 'phone' : 'none', stream: streamActive };
  return { media, override, setOverride, eff, streamActive, off: eff.source === 'none' && !eff.stream && !streamActive };
}

/**
 * Video of the match, as chosen before the set (Preparar set → Video del partido): no video, phone
 * cameras over Wi-Fi or a camera connected to this computer, and optionally the live stream with the
 * scoreboard. The source can still be switched here during the set (this computer only, e.g. if a camera fails).
 * The phone-camera QR lives in «Dispositivos → Cámara» (one QR on screen at a time): `onConnectCamera` opens it.
 */
export function StudioPanel({ boot, state, snap, sync, studio, onConnectCamera }: {
  boot: Bootstrap; state: MatchState; snap: SyncSnapshot; sync: LiveSync; studio: StudioMedia; onConnectCamera: () => void;
}) {
  const matchId = boot.match.id;
  const phoneCams = snap.presence.filter((p) => p.role === 'camera');
  const [status, setStatus] = useState<Record<string, CamStatus>>({});
  useEffect(() => sync.onSignal((from, d: any) => {
    if (d?.kind === 'cam-status') setStatus((s) => ({ ...s, [from]: { ...d, at: Date.now() } }));
  }), [sync]);
  const stream = snap.stream;
  const sd = useMemo(() => scoreData(boot, state), [boot, state]);
  const { media, override, setOverride, eff, streamActive, off } = studio;
  const [computerOpen, setComputerOpen] = useState(false);

  // The studio also publishes the scoreboard overlay while streaming (whatever the camera on air).
  const ovKey = streamActive ? JSON.stringify([sd, stream!.overlay, stream!.format, stream!.quality]) : null;
  useEffect(() => {
    if (!ovKey || !stream) return;
    const send = () => { const [w, h] = streamSize(stream.format, stream.quality); void api.put(`/live/${matchId}/stream/overlay`, { png: overlayPng(w, h, sd, stream.overlay) }).catch(() => {}); };
    send();
    const t = setInterval(send, 15000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ovKey]);

  const onAirCams = [
    ...(eff.source === 'computer' && computerOpen ? [{ id: sync.deviceId, name: 'Cámara del computador' }] : []),
    ...phoneCams.map((c, i) => ({ id: c.deviceId, name: `Celular ${i + 1}` })),
  ];
  if (off) {
    return (
      <div className="panel studio studio-off" data-testid="studio" data-source="none">
        <span className="faint">Sin video en este set (solo scouting).</span>
        <span className="spacer" />
        <button className="btn btn-sm" onClick={() => { setOverride({ source: 'phone', stream: false }); onConnectCamera(); }} data-testid="add-camera">+ Agregar cámara</button>
      </div>
    );
  }

  return (
    <div className="panel studio" data-testid="studio" data-source={eff.source}>
      <div className="panel-head">
        <div style={{ minWidth: 0 }}>
          <h2>Cámara</h2>
          <div className="faint" style={{ fontSize: 13, marginTop: 2 }} data-testid="studio-summary">
            {media ? <>Este set: <b>{SOURCE_LABEL[media.source]}</b>{media.stream ? ' · con transmisión' : ''}</> : 'Elige la cámara para este partido.'}
            {override && <> · cambiado aquí: <b>{SOURCE_LABEL[override.source]}</b></>}
          </div>
        </div>
        <div className="spacer" />
        {stream?.status === 'live' && <span className="badge badge-live" data-testid="studio-live">EN VIVO {fmtMs(stream.stats.seconds * 1000)}</span>}
        <div className="segmented" role="group" aria-label="Cámara (solo este computador)">
          {([['phone', 'Celular'], ['computer', 'Computador'], ['none', 'Sin video']] as const).map(([k, l]) => (
            <button key={k} type="button" aria-pressed={eff.source === k} onClick={() => setOverride({ source: k, stream: k !== 'none' && eff.stream })} data-testid={`studio-source-${k}`}>{l}</button>
          ))}
        </div>
      </div>
      <div className="panel-body stack">
        {eff.source === 'none' && <p className="faint" style={{ margin: 0 }}>Sin cámara en este set.</p>}
        {eff.source === 'phone' && (
          <>
            {phoneCams.length === 0 && (
              <div className="studio-empty">
                <Icon name="video" size={30} />
                <b>Sin celulares conectados</b>
                <span>Escanea el QR de cámara con el celular que va a grabar (en un tripié, en horizontal).</span>
                <button className="btn btn-sm btn-primary" onClick={onConnectCamera} data-testid="add-camera"><Icon name="qr" size={15} /> Mostrar QR de cámara</button>
              </div>
            )}
            {phoneCams.length > 0 && (
              <div className={`studio-cams n${Math.min(phoneCams.length, 3)}`}>
                {phoneCams.map((c, i) => (
                  <CameraTile key={c.deviceId} sync={sync} id={c.deviceId} name={`Celular ${i + 1}`} st={status[c.deviceId]} sd={sd} stream={stream}
                    onAir={streamActive && (!stream!.cameraId || stream!.cameraId === c.deviceId)} />
                ))}
              </div>
            )}
          </>
        )}
        {eff.source === 'computer' && <LiveRecorder matchId={matchId} sync={sync} stream={stream} onReady={setComputerOpen} />}
        {(eff.stream || streamActive) && <StreamControls matchId={matchId} stream={stream} cams={onAirCams} sd={sd} />}
        {!eff.stream && !streamActive && eff.source !== 'none' && (
          <div className="studio-foot">
            <button className="btn btn-sm" onClick={() => setOverride({ ...eff, stream: true })} data-testid="enable-stream">Transmitir…</button>
            <span className="faint" style={{ fontSize: 13 }}>Sin transmisión en este set: el video se graba solo para el análisis.</span>
          </div>
        )}
      </div>
    </div>
  );
}

/** QR (and https link) a phone scans to become a camera of this match; opens the shared session if needed. */
export function CameraQr({ matchId, compact }: { matchId: string; compact?: boolean }) {
  const qc = useQueryClient();
  const key = ['live-session', matchId];
  const info = useQuery({ queryKey: key, queryFn: () => api.get<{ session: { code: string; secret: string } | null }>(`/live/${matchId}/session`) });
  const net = useQuery({ queryKey: ['live-network'], queryFn: () => api.get<{ addresses: string[]; publicUrl: string | null; httpsPort: number | null }>('/live/network'), staleTime: Infinity });
  const open = useMutation({ mutationFn: () => api.post(`/live/${matchId}/session`), onSuccess: () => qc.invalidateQueries({ queryKey: key }) });
  const s = info.data?.session;
  useEffect(() => { if (info.data && !s && !open.isPending && !open.isError) open.mutate(); }, [info.data, s]); // eslint-disable-line react-hooks/exhaustive-deps
  const local = ['localhost', '127.0.0.1', '::1'].includes(location.hostname);
  const host = local ? net.data?.addresses[0] : location.hostname;
  const httpsPort = net.data?.httpsPort;
  const url = s && host && httpsPort ? `https://${host}:${httpsPort}/camera?code=${s.code}&k=${encodeURIComponent(s.secret)}` : '';
  const [svg, setSvg] = useState('');
  useEffect(() => {
    if (!url) { setSvg(''); return; }
    QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0b0d12', light: '#ffffff' } }).then(setSvg).catch(() => setSvg(''));
  }, [url]);
  return (
    <div className={`studio-add ${compact ? 'compact' : ''}`} data-testid="camera-qr">
      <ErrorAlert error={info.error || open.error} />
      {!httpsPort && net.data ? <div className="alert alert-warning">Este servidor no tiene HTTPS activo: los celulares no permiten usar la cámara sin él. Reinicia la aplicación.</div> : null}
      {url ? (
        <>
          <div className="qr-box" aria-label="Código QR de cámara" dangerouslySetInnerHTML={{ __html: svg }} />
          <ol className="studio-steps">
            <li>Conecta el celular a la <b>misma red Wi-Fi</b> que este computador.</li>
            <li>Escanea el QR con la cámara del celular.</li>
            <li>Verás «La conexión no es privada»: es el certificado propio de este computador. En iPhone toca <b>Mostrar detalles → visitar este sitio web</b>; en Android, <b>Configuración avanzada → Continuar</b>. Solo la primera vez.</li>
            <li>Toca <b>Activar cámara</b> y permite el acceso. La vista previa aparece aquí en menos de un segundo.</li>
          </ol>
          <div className="faint num" style={{ fontSize: 12, wordBreak: 'break-all' }} data-testid="camera-url">{url}</div>
        </>
      ) : <div className="skeleton" style={{ height: 120 }} />}
    </div>
  );
}

function CameraTile({ sync, id, name, st, sd, stream, onAir }: { sync: LiveSync; id: string; name: string; st?: CamStatus; sd: ScoreData; stream: StreamState | null; onAir: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [conn, setConn] = useState('connecting');
  const [now, setNow] = useState(Date.now());
  const [lat, setLat] = useState<{ fps: number | null; jitterMs: number | null; height: number | null } | null>(null);
  const preview = useRef<CameraPreview | null>(null);
  useEffect(() => {
    const p = new CameraPreview(sync, id, (s, state) => {
      setConn(state);
      if (s && video.current) { video.current.srcObject = s; void video.current.play().catch(() => {}); }
    });
    preview.current = p;
    // Ask once the camera has its video open (it reports it in its status).
    return () => { p.dispose(); preview.current = null; };
  }, [sync, id]);
  const camOpen = !!st?.camera;
  useEffect(() => { if (camOpen) preview.current?.start(); }, [camOpen]);
  useEffect(() => {
    const t = setInterval(async () => { setNow(Date.now()); if (preview.current) setLat(await preview.current.stats()); }, 1000);
    return () => clearInterval(t);
  }, []);
  const stale = !st || now - st.at > 4000;
  const prefs = stream?.overlay ?? DEFAULT_PREFS;
  return (
    <div className={`cam-tile ${onAir ? 'on-air' : ''}`} data-testid="camera-tile" data-conn={conn}>
      <div className="cam-tile-video">
        <video ref={video} muted playsInline autoPlay data-testid="camera-preview" />
        {onAir && prefs.show && <OverlayPreview sd={sd} prefs={prefs} format={stream?.format ?? 'landscape'} />}
        {!camOpen && <div className="cam-tile-wait">{stale ? 'Conectando…' : 'La cámara aún no está activada en el celular'}</div>}
        <div className="cam-tile-badges">
          {onAir && stream?.status === 'live' && <span className="badge badge-live">AL AIRE</span>}
          {st?.recording && <span className="badge badge-live">● REC {fmtMs(st.startedAt ? now - st.startedAt : 0)}</span>}
        </div>
      </div>
      <div className="cam-tile-foot">
        <b>{name}</b>
        <span className="faint num">
          {conn === 'connected' ? `${lat?.height ? `${lat.height}p · ` : ''}${lat?.fps ? `${Math.round(lat.fps)} fps · ` : ''}retraso ~${Math.max(80, (lat?.jitterMs ?? 0) + 60)} ms` : conn === 'failed' ? 'sin vista previa (¿misma Wi-Fi?)' : '…'}
          {st?.recording ? ` · subido ${(st.sent / 1e6).toFixed(1)} MB` : ''}{st && st.queued > 1e6 ? ` · en espera ${(st.queued / 1e6).toFixed(1)} MB` : ''}
        </span>
        <span className="spacer" />
        {st?.recording
          ? <button className="btn btn-sm btn-danger" onClick={() => sync.signal(id, { kind: 'cmd', cmd: 'stop' })} data-testid="remote-stop">■ Detener</button>
          : <button className="btn btn-sm" disabled={!camOpen} onClick={() => sync.signal(id, { kind: 'cmd', cmd: 'record' })} data-testid="remote-record">● Grabar</button>}
      </div>
      {st?.error && <div className="alert alert-warning" style={{ margin: 0, fontSize: 13 }}>{st.error}</div>}
    </div>
  );
}

/** The scoreboard drawn over the preview exactly as it will look on the stream. */
function OverlayPreview({ sd, prefs, format }: { sd: ScoreData; prefs: StreamOverlayPrefs; format: 'landscape' | 'portrait' }) {
  const c = useRef<HTMLCanvasElement>(null);
  const [w, h] = streamSize(format, '720p');
  useEffect(() => { const ctx = c.current?.getContext('2d'); if (ctx) drawScoreboard(ctx, w, h, sd, prefs); });
  return <canvas ref={c} width={w} height={h} className="cam-tile-overlay" data-testid="overlay-preview" />;
}

function StreamControls({ matchId, stream, cams, sd }: { matchId: string; stream: StreamState | null; cams: { id: string; name: string }[]; sd: ScoreData }) {
  const [dests, setDestsRaw] = useState<Dest[]>(loadDests);
  const setDests = (d: Dest[]) => { setDestsRaw(d); saveDests(d); };
  const [format, setFormat] = useState<'landscape' | 'portrait'>(stream?.format ?? 'landscape');
  const [quality, setQuality] = useState<'720p' | '1080p'>(stream?.quality ?? '720p');
  const [prefs, setPrefsRaw] = useState<StreamOverlayPrefs>(stream?.overlay ?? DEFAULT_PREFS);
  const [camera, setCamera] = useState<string>('');
  const [err, setErr] = useState<string | null>(null);
  const active = !!stream && ['waiting', 'starting', 'live'].includes(stream.status);
  const camId = camera && cams.some((c) => c.id === camera) ? camera : cams[0]?.id ?? '';

  const setPrefs = async (p: StreamOverlayPrefs) => {
    setPrefsRaw(p);
    if (active) { try { await api.put(`/live/${matchId}/stream/overlay-settings`, p); } catch (e) { setErr(errorText(e)); } }
  };
  const start = useMutation({
    mutationFn: () => api.post<{ stream: StreamState }>(`/live/${matchId}/stream/start`, {
      destinations: dests.filter((d) => d.enabled).map((d) => ({ name: d.name || PLATFORMS[d.platform].label, platform: d.platform, url: fullUrl(d) })),
      format, quality, overlay: prefs, cameraId: camId || null,
    }),
    onMutate: () => setErr(null),
    onError: (e) => setErr(errorText(e)),
  });
  const stop = useMutation({ mutationFn: () => api.post(`/live/${matchId}/stream/stop`), onError: (e) => setErr(errorText(e)) });
  const enabled = dests.filter((d) => d.enabled);
  const invalid = enabled.find((d) => !/^rtmps?:\/\/\S+/.test(fullUrl(d)) || !d.key.trim());
  const add = (platform: Platform) => setDests([...dests, { id: crypto.getRandomValues(new Uint32Array(1))[0]!.toString(36), enabled: true, platform, name: PLATFORMS[platform].label, server: PLATFORMS[platform].server, key: '' }]);

  return (
    <section className="studio-stream" data-testid="stream-controls">
      <div className="studio-stream-head">
        <h3 style={{ margin: 0 }}>Transmitir en vivo</h3>
        <span className="spacer" />
        <StreamStatus stream={stream} />
      </div>
      <div className="studio-cols">
        <div className="stack">
          <div className="lb-q-title">Destinos</div>
          {dests.length === 0 && <p className="faint" style={{ margin: 0, fontSize: 14 }}>Agrega a dónde transmitir. Puedes transmitir a varios a la vez (cada uno usa ~4 Mb/s de subida a 720p).</p>}
          {dests.map((d, i) => (
            <div key={d.id} className="dest" data-testid="destination">
              <div className="dest-row">
                <Switch label={`Usar ${d.name}`} checked={d.enabled} onChange={(v) => setDests(dests.map((x, j) => (j === i ? { ...x, enabled: v } : x)))} />
                <select className="input input-sm" value={d.platform} aria-label="Plataforma" disabled={active}
                  onChange={(e) => { const p = e.target.value as Platform; setDests(dests.map((x, j) => (j === i ? { ...x, platform: p, name: PLATFORMS[p].label, server: PLATFORMS[p].server || x.server } : x))); }}>
                  {(Object.keys(PLATFORMS) as Platform[]).map((p) => <option key={p} value={p}>{PLATFORMS[p].label}</option>)}
                </select>
                <input className="input input-sm" value={d.name} maxLength={40} aria-label="Nombre" disabled={active} onChange={(e) => setDests(dests.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                <button className="btn btn-sm btn-ghost" disabled={active} onClick={() => setDests(dests.filter((_, j) => j !== i))} aria-label="Quitar destino">✕</button>
              </div>
              <div className="dest-row">
                <input className="input input-sm" placeholder="URL del servidor (rtmp:// o rtmps://)" value={d.server} aria-label="URL del servidor" disabled={active}
                  onChange={(e) => setDests(dests.map((x, j) => (j === i ? { ...x, server: e.target.value.trim() } : x)))} />
                <input className="input input-sm" type="password" placeholder="Clave de transmisión" value={d.key} aria-label="Clave de transmisión" disabled={active} autoComplete="off"
                  onChange={(e) => setDests(dests.map((x, j) => (j === i ? { ...x, key: e.target.value.trim() } : x)))} />
              </div>
              <div className="faint" style={{ fontSize: 12 }}>{PLATFORMS[d.platform].help}</div>
            </div>
          ))}
          <div className="chips chips-sm">
            {(Object.keys(PLATFORMS) as Platform[]).map((p) => <button key={p} className="chip" onClick={() => add(p)} disabled={active || dests.length >= 4} data-testid={`add-dest-${p}`}>+ {PLATFORMS[p].label}</button>)}
          </div>
          <p className="faint" style={{ margin: 0, fontSize: 12 }}>Las claves se guardan solo en este computador y se usan únicamente para enviar el video.</p>
        </div>
        <div className="stack">
          <div className="lb-q-title">Video</div>
          <div className="dest-row">
            <label className="field" style={{ flex: 1 }}><span>Formato</span>
              <select className="input input-sm" value={format} onChange={(e) => setFormat(e.target.value as 'landscape' | 'portrait')} disabled={active}>
                <option value="landscape">Horizontal 16:9 (YouTube, Facebook, Twitch)</option>
                <option value="portrait">Vertical 9:16 (Instagram, TikTok)</option>
              </select></label>
            <label className="field" style={{ flex: 1 }}><span>Calidad</span>
              <select className="input input-sm" value={quality} onChange={(e) => setQuality(e.target.value as '720p' | '1080p')} disabled={active}>
                <option value="720p">720p · 3.5 Mb/s (recomendado)</option>
                <option value="1080p">1080p · 6 Mb/s</option>
              </select></label>
          </div>
          {cams.length > 1 && (
            <label className="field"><span>Cámara al aire</span>
              <select className="input input-sm" value={camId} onChange={(e) => setCamera(e.target.value)} disabled={active}>
                {cams.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select></label>
          )}
          <div className="lb-q-title" style={{ marginTop: 6 }}>Marcador en la transmisión</div>
          <div className="toggle-row"><span>Mostrar marcador</span><Switch label="Mostrar marcador" checked={prefs.show} onChange={(v) => void setPrefs({ ...prefs, show: v })} /></div>
          {prefs.show && (
            <>
              <div className="chips chips-sm" role="group" aria-label="Posición del marcador">
                {([['tl', 'Arriba izq.'], ['tr', 'Arriba der.'], ['bl', 'Abajo izq.'], ['br', 'Abajo der.']] as const).map(([k, l]) => (
                  <button key={k} className={`chip ${prefs.position === k ? 'on' : ''}`} aria-pressed={prefs.position === k} onClick={() => void setPrefs({ ...prefs, position: k })}>{l}</button>
                ))}
              </div>
              <div className="toggle-row"><span>Sets ganados</span><Switch label="Mostrar sets" checked={prefs.sets} onChange={(v) => void setPrefs({ ...prefs, sets: v })} /></div>
              <div className="toggle-row"><span>Quién saca</span><Switch label="Mostrar saque" checked={prefs.serve} onChange={(v) => void setPrefs({ ...prefs, serve: v })} /></div>
              <input className="input input-sm" placeholder="Título (opcional): Conferencia Nacional · Jornada 4" value={prefs.title} maxLength={60}
                onChange={(e) => setPrefsRaw({ ...prefs, title: e.target.value })} onBlur={() => void setPrefs(prefs)} aria-label="Título del marcador" />
              <ScorePreview sd={sd} prefs={prefs} format={format} />
            </>
          )}
        </div>
      </div>
      {err && <div className="alert alert-error" style={{ margin: 0 }}>{err}</div>}
      {stream?.status === 'error' && stream.error && <div className="alert alert-error" style={{ margin: 0 }} data-testid="stream-error">{stream.error}</div>}
      <div className="studio-actions">
        {active ? (
          <button className="btn btn-danger rec-btn" onClick={() => stop.mutate()} disabled={stop.isPending} data-testid="stream-stop">■ Terminar transmisión</button>
        ) : (
          <button className="btn btn-primary rec-btn" disabled={!enabled.length || !!invalid || !cams.length || start.isPending} onClick={() => start.mutate()} data-testid="stream-start">
            ● Iniciar transmisión{enabled.length > 1 ? ` (${enabled.length} destinos)` : ''}
          </button>
        )}
        <span className="faint" style={{ fontSize: 13 }}>
          {!cams.length ? 'Activa primero la cámara (celular o computador).' : !enabled.length ? 'Agrega y activa al menos un destino.' : invalid ? `Revisa la URL y la clave de «${invalid.name}».` : active ? 'La grabación de la cámara sigue guardándose para el análisis.' : 'La cámara empieza una parte nueva de grabación que también sale en vivo.'}
        </span>
      </div>
      <ObsLink matchId={matchId} />
    </section>
  );
}

function StreamStatus({ stream }: { stream: StreamState | null }) {
  if (!stream || stream.status === 'idle') return <span className="badge">Sin transmisión</span>;
  const kbps = stream.stats.kbps ? ` · ${(stream.stats.kbps / 1000).toFixed(1)} Mb/s` : stream.stats.fps ? ` · ${Math.round(stream.stats.fps)} fps` : '';
  const slow = stream.stats.speed != null && stream.stats.speed < 0.95;
  return (
    <span className="stream-status" data-testid="stream-status" data-status={stream.status}>
      {stream.status === 'waiting' && <span className="badge">Esperando a la cámara…</span>}
      {stream.status === 'starting' && <span className="badge">Conectando con los destinos…</span>}
      {stream.status === 'live' && <span className="badge badge-live">EN VIVO {fmtMs(stream.stats.seconds * 1000)}{kbps}</span>}
      {stream.status === 'ended' && <span className="badge">Transmisión terminada</span>}
      {stream.status === 'error' && <span className="badge" style={{ color: 'var(--danger)' }}>Error</span>}
      {slow && stream.status === 'live' && <span className="badge" style={{ color: 'var(--warning)' }} title="El computador o la red no dan abasto: baja a 720p o quita un destino">Conexión lenta</span>}
      {stream.destinations.filter((d) => d.failed).map((d) => <span key={d.name} className="badge" style={{ color: 'var(--danger)' }}>{d.name}: falló</span>)}
    </span>
  );
}

function ScorePreview({ sd, prefs, format }: { sd: ScoreData; prefs: StreamOverlayPrefs; format: 'landscape' | 'portrait' }) {
  const c = useRef<HTMLCanvasElement>(null);
  const [w, h] = streamSize(format, '720p');
  useEffect(() => { const ctx = c.current?.getContext('2d'); if (ctx) drawScoreboard(ctx, w, h, sd, prefs); });
  return (
    <div className={`score-preview ${format}`}>
      <canvas ref={c} width={w} height={h} data-testid="score-preview" />
    </div>
  );
}

function ObsLink({ matchId }: { matchId: string }) {
  const info = useQuery({ queryKey: ['live-session', matchId], queryFn: () => api.get<{ session: { code: string; secret: string } | null }>(`/live/${matchId}/session`) });
  const [copied, setCopied] = useState(false);
  const s = info.data?.session;
  if (!s) return null;
  const url = `${location.origin}/overlay?code=${s.code}&k=${encodeURIComponent(s.secret)}`;
  return (
    <details className="studio-more">
      <summary>¿Prefieres OBS Studio? Marcador como «Fuente de navegador»</summary>
      <p className="faint" style={{ fontSize: 13, margin: '6px 0' }}>En OBS: Fuentes → + → Navegador → pega este enlace, ancho 1920 y alto 1080. El fondo es transparente y el marcador se actualiza al instante. Las opciones de arriba (posición, sets, saque, título) también se aplican.</p>
      <div className="dest-row">
        <input className="input input-sm num" readOnly value={url} aria-label="Enlace del marcador para OBS" data-testid="obs-url" />
        <button className="btn btn-sm" onClick={async () => { try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* manual copy */ } }}>{copied ? 'Copiado ✓' : 'Copiar'}</button>
      </div>
    </details>
  );
}
