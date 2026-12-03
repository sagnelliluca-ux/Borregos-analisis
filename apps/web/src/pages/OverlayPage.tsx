import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { deviceId, deviceToken, saveDeviceToken } from '../lib/live/device';
import { useLiveMatch } from '../lib/live/useLiveMatch';
import { drawScoreboard, scoreData } from '../lib/overlay';
import { DEFAULT_PREFS } from '../components/video/StudioPanel';

/**
 * Live scoreboard on a transparent page, for OBS Studio / vMix / Streamlabs ("Browser source"):
 * paste the link, set the source to the stream size (e.g. 1920×1080). Same design and options as the
 * built-in stream overlay; updates the instant a point is scored.
 */
export function OverlayPage() {
  const { matchId } = useParams() as { matchId?: string };
  const [params] = useSearchParams();
  const nav = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const code = params.get('code');
  const secret = params.get('k');

  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
  }, []);

  useEffect(() => {
    if (matchId || !code) return;
    (async () => {
      const res = await fetch('/api/live/join', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, ...(secret ? { secret } : {}), deviceId: deviceId(), label: 'Marcador OBS', kind: 'desktop' }),
      }).catch(() => null);
      const body = await res?.json().catch(() => ({}));
      if (!res?.ok) { setError(body?.error ?? 'Código no válido o caducado'); return; }
      saveDeviceToken(body.matchId, body.token);
      nav(`/overlay/${body.matchId}${location.search}`, { replace: true });
    })();
  }, [matchId, code, secret, nav]);

  if (!matchId) return <div style={{ color: '#fff', font: '600 20px system-ui', padding: 20, textShadow: '0 1px 3px #000' }}>{error ?? 'Conectando marcador…'}</div>;
  return <Overlay matchId={matchId} token={deviceToken(matchId)} />;
}

function Overlay({ matchId, token }: { matchId: string; token: string | null }) {
  const { boot, state, snap } = useLiveMatch(matchId, token, 'Marcador OBS', 'overlay');
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const on = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  const sd = useMemo(() => (boot && state ? scoreData(boot, state) : null), [boot, state]);
  const prefs = { ...(snap?.stream?.overlay ?? DEFAULT_PREFS), show: true };
  useEffect(() => {
    const c = canvas.current;
    if (!c || !sd) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = size.w * dpr; c.height = size.h * dpr;
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawScoreboard(ctx, size.w, size.h, sd, prefs);
  });
  return <canvas ref={canvas} data-testid="obs-overlay" style={{ position: 'fixed', inset: 0, width: '100vw', height: '100vh', background: 'transparent' }} />;
}
