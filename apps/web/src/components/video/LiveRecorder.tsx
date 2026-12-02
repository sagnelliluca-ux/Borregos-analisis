import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, errorText } from '../../lib/api';
import { serverNow, syncClock } from '../../lib/clock';
import { fmtMs, videoApi, type VideoInfo } from '../../lib/video/api';
import { VideoPlayer } from './VideoPlayer';
import { Icon } from '../ui';

const MIMES = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4;codecs=avc1,mp4a', 'video/mp4'];
const pickMime = () => (typeof MediaRecorder === 'undefined' ? null : MIMES.find((m) => MediaRecorder.isTypeSupported(m)) ?? '');
const MAX_PUT = 8 * 1024 * 1024;

/**
 * Streams recorded bytes to the server while recording (append-only, resumable). Bytes stay in memory
 * until the server confirms them, so a dropped connection only delays the upload.
 */
class Appender {
  private pending: Blob = new Blob([]);
  private base = 0;
  private busy = false;
  private retry = 0;
  constructor(private videoId: string, private mime: string, private onState: (sent: number, queued: number, err: string | null) => void) {}
  push(b: Blob) { this.pending = new Blob([this.pending, b], { type: this.mime }); this.report(null); void this.pump(); }
  get queued() { return this.pending.size; }
  private report(err: string | null) { this.onState(this.base, this.pending.size, err); }
  async pump(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.pending.size) {
        const chunk = this.pending.slice(0, MAX_PUT);
        try {
          const res = await fetch(`/api/videos/${this.videoId}/content?offset=${this.base}`, { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/octet-stream' }, body: chunk });
          const data = await res.json().catch(() => null);
          if (res.status === 409 && typeof data?.details?.sizeBytes === 'number') {
            const s = data.details.sizeBytes as number; // server already has part of it
            this.pending = this.pending.slice(Math.max(0, s - this.base)); this.base = s; continue;
          }
          if (!res.ok) throw new ApiError(res.status, data?.error ?? 'Error al subir');
          this.base = data.sizeBytes; this.pending = this.pending.slice(chunk.size); this.retry = 0;
          this.report(null);
        } catch (e) {
          if (e instanceof ApiError && e.status < 500) { this.report(errorText(e)); return; }
          this.retry = Math.min(this.retry + 1, 6);
          this.report(`Sin conexión: reintentando (${this.pending.size > 1e6 ? `${(this.pending.size / 1e6).toFixed(1)} MB` : 'datos'} en espera)`);
          await new Promise((r) => setTimeout(r, 1000 * this.retry));
        }
      }
    } finally { this.busy = false; }
  }
  async drain(): Promise<void> { while (this.pending.size) { await this.pump(); if (this.pending.size) await new Promise((r) => setTimeout(r, 500)); } }
}

type Phase = 'idle' | 'preview' | 'recording' | 'finishing' | 'done';

/** Live camera for the match: recording starts on the server clock, so every scouted action is placed automatically. */
export function LiveRecorder({ matchId }: { matchId: string }) {
  const vapi = useMemo(() => videoApi(), []);
  const qc = useQueryClient();
  const [phase, setPhase] = useState<Phase>('idle');
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [cams, setCams] = useState<MediaDeviceInfo[]>([]);
  const [cam, setCam] = useState('');
  const [label, setLabel] = useState('Cámara en vivo');
  const [err, setErr] = useState<string | null>(null);
  const [net, setNet] = useState<{ sent: number; queued: number; err: string | null }>({ sent: 0, queued: 0, err: null });
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [done, setDone] = useState<VideoInfo | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const app = useRef<Appender | null>(null);
  const video = useRef<VideoInfo | null>(null);
  const wake = useRef<{ release: () => Promise<void> } | null>(null);
  const supported = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && pickMime() !== null;

  useEffect(() => { if (phase !== 'recording') return; const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t); }, [phase]);
  useEffect(() => () => { stream?.getTracks().forEach((t) => t.stop()); }, [stream]);
  useEffect(() => {
    if (phase !== 'recording' && phase !== 'finishing') return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [phase]);

  const open = async (deviceId?: string) => {
    setErr(null);
    try {
      stream?.getTracks().forEach((t) => t.stop());
      const s = await navigator.mediaDevices.getUserMedia({
        video: { deviceId: deviceId ? { exact: deviceId } : undefined, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, facingMode: deviceId ? undefined : 'environment' },
        audio: true,
      }).catch(() => navigator.mediaDevices.getUserMedia({ video: deviceId ? { deviceId: { exact: deviceId } } : true, audio: false }));
      setStream(s);
      setCam(s.getVideoTracks()[0]?.getSettings().deviceId ?? '');
      setCams((await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput'));
      setPhase('preview');
      void syncClock();
    } catch (e) {
      setErr((e as Error).name === 'NotAllowedError' ? 'Permiso de cámara denegado. Actívalo en el navegador para grabar.' : `No se pudo abrir la cámara: ${(e as Error).message}`);
    }
  };

  const start = async () => {
    if (!stream) return;
    setErr(null);
    const mime = pickMime() ?? '';
    try {
      await syncClock();
      const r = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 2_500_000 } : undefined);
      const type = r.mimeType || mime || 'video/webm';
      const ext = type.includes('mp4') ? 'mp4' : 'webm';
      // Created first without origin; the exact origin is set when the recorder reports it has started.
      const { video: v } = await vapi.createVideo({ matchId, label, source: 'recording', fileName: `${label}.${ext}`, mime: type });
      video.current = v;
      app.current = new Appender(v.id, type, (sent, queued, e) => setNet({ sent, queued, err: e }));
      r.ondataavailable = (e) => { if (e.data.size) app.current?.push(e.data); };
      r.onstart = () => {
        const origin = Math.round(serverNow());
        setStartedAt(Date.now());
        void vapi.updateVideo(v.id, { originMs: origin }).catch((x) => setErr(errorText(x)));
      };
      r.onerror = () => setErr('La grabación se detuvo por un error del navegador.');
      rec.current = r;
      r.start(2000);
      setPhase('recording');
      try { wake.current = await (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request('screen') ?? null; } catch { /* optional */ }
    } catch (e) { setErr(errorText(e)); }
  };

  const stop = async () => {
    const r = rec.current;
    if (!r || !video.current) return;
    setPhase('finishing');
    await new Promise<void>((res) => { r.addEventListener('stop', () => res(), { once: true }); r.stop(); });
    await wake.current?.release().catch(() => {});
    try {
      await app.current!.drain();
      const elapsed = startedAt ? Date.now() - startedAt : undefined;
      const { video: v } = await vapi.finalize(video.current.id, elapsed);
      setDone(v);
      setPhase('done');
      void qc.invalidateQueries({ queryKey: ['videos'] });
      void qc.invalidateQueries({ queryKey: ['analysis-data'] });
    } catch (e) { setErr(errorText(e)); setPhase('recording'); }
  };

  const close = () => { stream?.getTracks().forEach((t) => t.stop()); setStream(null); setPhase('idle'); setDone(null); setNet({ sent: 0, queued: 0, err: null }); };
  const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;

  const recording = phase === 'recording' || phase === 'finishing';
  const statusChip = phase === 'recording'
    ? <span className="badge badge-live" data-testid="rec-time">● REC {fmtMs(startedAt ? now - startedAt : 0)}</span>
    : phase === 'finishing' ? <span className="badge">Guardando…</span>
    : phase === 'preview' ? <span className="badge">Vista previa</span>
    : phase === 'done' ? <span className="badge badge-success">Guardado</span> : null;

  return (
    <div className="panel rec-panel" data-testid="live-recorder">
      <div className="panel-head">
        <div>
          <h2>Video en vivo</h2>
          <div className="faint" style={{ fontSize: 13, marginTop: 2 }}>Cada acción registrada queda enlazada al video automáticamente.</div>
        </div>
        <div className="spacer" />
        {statusChip}
      </div>
      <div className="panel-body stack">
        {!supported ? (
          <div className="rec-stage rec-empty"><span>Este navegador no permite grabar video. Usa Chrome, Edge o Safari actualizados.</span></div>
        ) : phase === 'idle' ? (
          <div className="rec-stage rec-empty">
            <span className="rec-empty-icon"><Icon name="video" size={34} /></span>
            <b>Graba el partido desde esta computadora, una tablet o un teléfono</b>
            <span>La grabación se sube mientras grabas; si se corta la conexión, continúa al volver.</span>
            <button className="btn btn-primary" onClick={() => open()}>Activar cámara</button>
          </div>
        ) : phase === 'done' && done ? (
          <>
            <div className="rec-stage rec-empty">
              <span className="rec-empty-icon ok">✓</span>
              <b>Grabación guardada · {done.durationMs ? fmtMs(done.durationMs) : ''} · {mb(done.sizeBytes)}</b>
              <span>Las acciones ya están sincronizadas con el video.</span>
              <div className="row-wrap" style={{ justifyContent: 'center' }}>
                <Link className="btn btn-primary" to={`/analysis?match=${matchId}&video=${done.id}`} data-testid="rec-analyze">Analizar grabación</Link>
                <button className="btn" onClick={close}>Cerrar cámara</button>
              </div>
            </div>
          </>
        ) : (
          <>
            <VideoPlayer stream={stream} className="rec-stage"
              badge={phase === 'recording' ? <span className="rec-dot">● REC {fmtMs(startedAt ? now - startedAt : 0)}</span> : label} />
            <div className="rec-toolbar">
              {phase === 'preview' && (
                <>
                  {cams.length > 1 && (
                    <label className="rec-field">
                      <span>Cámara</span>
                      <select className="input" value={cam} onChange={(e) => void open(e.target.value)} aria-label="Cámara">
                        {cams.map((c, i) => <option key={c.deviceId} value={c.deviceId}>{c.label || `Cámara ${i + 1}`}</option>)}
                      </select>
                    </label>
                  )}
                  <label className="rec-field">
                    <span>Nombre</span>
                    <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Nombre de la grabación" maxLength={80} />
                  </label>
                  <div className="rec-actions">
                    <button className="btn btn-ghost" onClick={close}>Cancelar</button>
                    <button className="btn btn-danger rec-btn" onClick={start} data-testid="rec-start" disabled={!label.trim()}>● Grabar</button>
                  </div>
                </>
              )}
              {recording && (
                <>
                  <span className="num faint rec-net" data-testid="rec-net">Subido {mb(net.sent)}{net.queued ? ` · en espera ${mb(net.queued)}` : ''}</span>
                  <div className="rec-actions">
                    <button className="btn btn-danger rec-btn" onClick={stop} disabled={phase === 'finishing'} data-testid="rec-stop">{phase === 'finishing' ? 'Guardando…' : '■ Detener y guardar'}</button>
                  </div>
                </>
              )}
            </div>
            {net.err && <div className="alert alert-warning" style={{ margin: 0 }}>{net.err}</div>}
          </>
        )}
        {err && <div className="alert alert-error" style={{ margin: 0 }}>{err}</div>}
      </div>
    </div>
  );
}
