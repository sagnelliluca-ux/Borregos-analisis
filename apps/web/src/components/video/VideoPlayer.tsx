import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import { fmtMs } from '../../lib/video/api';
import { Icon } from '../ui';

export interface PlayerHandle {
  el: HTMLVideoElement | null;
  seek: (ms: number) => void;
  play: () => Promise<void>;
  pause: () => void;
  currentMs: () => number;
  setRate: (r: number) => void;
}

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
const FRAME_MS = 1000 / 30;

/**
 * HTML5 player with professional controls. The file is streamed with HTTP Range requests (the browser
 * fetches only what it plays), so a full match never loads into memory. A live camera can be shown
 * through `stream`. `onTime` fires every animation frame while playing, so clips end precisely.
 */
export const VideoPlayer = forwardRef<PlayerHandle, {
  src?: string | null;
  stream?: MediaStream | null;
  onTime?: (ms: number) => void;
  onLoaded?: (durationMs: number) => void;
  onEnded?: () => void;
  overlay?: ReactNode;
  badge?: ReactNode;
  className?: string;
}>(function VideoPlayer({ src, stream, onTime, onLoaded, onEnded, overlay, badge, className }, ref) {
  const video = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [ms, setMs] = useState(0);
  const [dur, setDur] = useState(0);
  const [rate, setRateState] = useState(1);
  const [muted, setMuted] = useState(false);
  const [speedMenu, setSpeedMenu] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onTimeRef = useRef(onTime);
  onTimeRef.current = onTime;

  const seek = useCallback((t: number) => {
    const v = video.current;
    if (!v || stream) return;
    v.currentTime = Math.max(0, t / 1000);
    setMs(Math.max(0, t));
  }, [stream]);

  useImperativeHandle(ref, () => ({
    el: video.current,
    seek,
    play: async () => { try { await video.current?.play(); } catch { /* autoplay blocked: user presses play */ } },
    pause: () => video.current?.pause(),
    currentMs: () => (video.current ? video.current.currentTime * 1000 : 0),
    setRate: (r) => { if (video.current) video.current.playbackRate = r; setRateState(r); },
  }), [seek]);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (stream) { v.srcObject = stream; void v.play().catch(() => {}); }
    else v.srcObject = null;
    setError(null);
  }, [stream, src]);

  // Frame-accurate time while playing (timeupdate alone fires only ~4 times per second).
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const v = video.current;
      if (v) { const t = v.currentTime * 1000; setMs(t); onTimeRef.current?.(t); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const toggle = () => { const v = video.current; if (!v) return; if (v.paused) void v.play().catch(() => {}); else v.pause(); };
  const step = (frames: number) => { const v = video.current; if (!v) return; v.pause(); seek(v.currentTime * 1000 + frames * FRAME_MS); };
  const jump = (deltaMs: number) => { const v = video.current; if (v) seek(v.currentTime * 1000 + deltaMs); };
  const setRate = (r: number) => { if (video.current) video.current.playbackRate = r; setRateState(r); setSpeedMenu(false); };
  const fullscreen = () => {
    const el = box.current as (HTMLDivElement & { webkitRequestFullscreen?: () => void }) | null;
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (el?.requestFullscreen) void el.requestFullscreen();
    else (video.current as HTMLVideoElement & { webkitEnterFullscreen?: () => void })?.webkitEnterFullscreen?.();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    const k = e.key;
    const handled = true;
    if (k === ' ' || k === 'k' || k === 'K') toggle();
    else if (k === 'j' || k === 'J' || k === 'ArrowLeft') jump(e.shiftKey ? -1000 : -5000);
    else if (k === 'l' || k === 'L' || k === 'ArrowRight') jump(e.shiftKey ? 1000 : 5000);
    else if (k === ',') step(-1);
    else if (k === '.') step(1);
    else if (k === 'f' || k === 'F') fullscreen();
    else if (k === 'm' || k === 'M') { if (video.current) { video.current.muted = !video.current.muted; setMuted(video.current.muted); } }
    else if (k === '[') setRate(SPEEDS[Math.max(0, SPEEDS.indexOf(rate) - 1)] ?? 1);
    else if (k === ']') setRate(SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(rate) + 1)] ?? 1);
    else return;
    if (handled) e.preventDefault();
  };

  const live = !!stream;
  return (
    <div ref={box} className={`vplayer ${className ?? ''}`} tabIndex={0} onKeyDown={onKey} aria-label="Reproductor de video">
      <video
        ref={video} src={stream ? undefined : src ?? undefined} playsInline preload="metadata" muted={live || muted}
        onClick={live ? undefined : toggle}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
        onLoadedMetadata={(e) => { const d = e.currentTarget.duration; if (Number.isFinite(d)) { setDur(d * 1000); onLoaded?.(d * 1000); } }}
        onDurationChange={(e) => { const d = e.currentTarget.duration; if (Number.isFinite(d)) setDur(d * 1000); }}
        onTimeUpdate={(e) => { const t = e.currentTarget.currentTime * 1000; setMs(t); if (!playing) onTimeRef.current?.(t); }}
        onSeeked={(e) => { const t = e.currentTarget.currentTime * 1000; setMs(t); onTimeRef.current?.(t); }}
        onEnded={() => { setPlaying(false); onEnded?.(); }}
        onError={() => setError('No se puede reproducir este video en este equipo (formato o códec no compatible).')}
        data-testid="video"
      />
      {!src && !stream && <div className="vplayer-empty"><Icon name="matches" size={28} /><span>Sin video seleccionado</span></div>}
      {error && <div className="vplayer-empty" role="alert">{error}</div>}
      {overlay && <div className="vplayer-overlay">{overlay}</div>}
      {badge && <div className="vplayer-badge">{badge}</div>}
      {!live && (src || null) && (
        <div className="vplayer-bar">
          <input
            className="vplayer-scrub" type="range" min={0} max={Math.max(1, dur)} step={1} value={Math.min(ms, dur || ms)}
            onChange={(e) => seek(Number(e.target.value))} aria-label="Posición" style={{ ['--p' as string]: `${dur ? (ms / dur) * 100 : 0}%` }}
          />
          <div className="vplayer-controls">
            <button onClick={() => jump(-5000)} aria-label="Retroceder 5 segundos" title="−5 s (J)">−5</button>
            <button onClick={() => step(-1)} aria-label="Fotograma anterior" title="Fotograma anterior (,)">‹</button>
            <button className="vplayer-play" onClick={toggle} aria-label={playing ? 'Pausa' : 'Reproducir'} title="Reproducir / pausa (espacio)">
              {playing ? <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden><rect x="3" y="2" width="3.5" height="12" rx="1" fill="currentColor" /><rect x="9.5" y="2" width="3.5" height="12" rx="1" fill="currentColor" /></svg>
                : <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden><path d="M4 2.5v11a.5.5 0 0 0 .76.43l9-5.5a.5.5 0 0 0 0-.86l-9-5.5A.5.5 0 0 0 4 2.5z" fill="currentColor" /></svg>}
            </button>
            <button onClick={() => step(1)} aria-label="Fotograma siguiente" title="Fotograma siguiente (.)">›</button>
            <button onClick={() => jump(5000)} aria-label="Avanzar 5 segundos" title="+5 s (L)">+5</button>
            <span className="vplayer-time num" data-testid="video-time">{fmtMs(ms, true)} <span className="faint">/ {fmtMs(dur)}</span></span>
            <span style={{ flex: 1 }} />
            <div style={{ position: 'relative' }}>
              <button onClick={() => setSpeedMenu((x) => !x)} aria-label="Velocidad" aria-expanded={speedMenu}>{rate}×</button>
              {speedMenu && (
                <div className="vplayer-menu" role="menu">
                  {SPEEDS.map((sp) => <button key={sp} role="menuitemradio" aria-checked={sp === rate} onClick={() => setRate(sp)}>{sp}×</button>)}
                </div>
              )}
            </div>
            <button onClick={() => { if (video.current) { video.current.muted = !video.current.muted; setMuted(video.current.muted); } }} aria-label={muted ? 'Activar sonido' : 'Silenciar'}>{muted ? 'Sin sonido' : 'Sonido'}</button>
            <button onClick={fullscreen} aria-label="Pantalla completa" title="Pantalla completa (F)">⤢</button>
          </div>
        </div>
      )}
    </div>
  );
});
