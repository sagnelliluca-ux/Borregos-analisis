import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { decodeChain } from '@volleyscope/domain';
import type { VisionLive } from '../lib/live/sync';
import { libraryApi } from '../lib/vision';
import { Switch } from './ui';

const GS = { service: 'Saque', play: 'Juego', 'no-play': 'Sin juego' } as const;

/**
 * «Visión en vivo» in the match centre (organiser): on / off for the match and the saved camera it uses (the
 * calibration: which side each team is on, court filter). It follows the camera that records — phone or this
 * computer's — and the controllers get its suggestions. Its status: game state now, frames per second, delay.
 */
export function VisionLiveCard({ matchId, vision, hasCamera }: { matchId: string; vision: VisionLive | null; hasCamera: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const st = vision?.state ?? null;
  const armed = !!st?.armed;
  const cams = useQuery({ queryKey: ['vision-cameras'], queryFn: libraryApi.cameras, enabled: armed, retry: 0, staleTime: 60_000 });
  const [camera, setCamera] = useState<string>('');
  const cameraId = st?.cameraProfileId ?? camera;
  const arm = async (on: boolean, cam: string | null) => {
    setBusy(true); setErr(null);
    try {
      const r = await fetch(`/api/live/${matchId}/vision`, { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ on, cameraProfileId: cam || null }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${r.status}`);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const s = st?.status ?? null;
  const decoded = vision?.chain ? decodeChain(vision.chain) : null;
  const error = err ?? st?.error ?? s?.error?.message ?? null;

  return (
    <section className="panel vision-live-card" data-testid="vision-live-card">
      <div className="panel-head"><h2>Visión en vivo</h2><div className="spacer" />
        <Switch label="Visión en vivo" checked={armed} disabled={busy} onChange={(v) => void arm(v, cameraId)} />
      </div>
      <div className="panel-body stack">
        <div className="faint">Sugiere al scouter, mientras se juega, las acciones que ve la cámara que graba (celular o la de este computador): un toque las
          llena en el controlador y el scouter elige el resultado. Nada se guarda sin él. Una cámara a la vez.</div>
        {armed && !hasCamera && <div className="vision-hint">Elige una cámara en «Video del partido» y empieza a grabar: la visión sigue esa grabación.</div>}
        {armed && <label className="field">
          <span>Cámara guardada (calibración)</span>
          <select className="input" value={cameraId ?? ''} disabled={busy} data-testid="vision-live-camera"
            onChange={(e) => { setCamera(e.target.value); void arm(true, e.target.value); }}>
            <option value="">Sin calibrar: sin equipo en las sugerencias</option>
            {(cams.data?.cameras ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <span className="faint">Las cámaras se guardan al calibrar un video en la Videoteca («Guardar como cámara»). La misma posición del trípode, la misma cámara.</span>
        </label>}
        {error && <div className="alert alert-error" role="alert">{error}{/instalad/.test(error) && <> · <Link className="link" to="/vision/models?tab=module">Visión → Modelos → Módulo</Link></>}</div>}
        {armed && s && <dl className="vision-live-facts" data-testid="vision-live-facts">
          <div><dt>Estado</dt><dd>{s.state === 'loading' ? 'Cargando modelos…' : s.state === 'running' ? 'Siguiendo la grabación' : s.state === 'ended' ? 'Grabación terminada' : s.state === 'error' ? 'Error' : s.state}</dd></div>
          <div><dt>Ahora</dt><dd>{s.gameState ? GS[s.gameState] : '—'}</dd></div>
          <div><dt>Velocidad</dt><dd>{s.fps != null ? `${s.fps.toLocaleString('es-MX', { maximumFractionDigits: 1 })} fps` : '—'}</dd></div>
          <div><dt>Retraso</dt><dd>{(s.lagMs / 1000).toLocaleString('es-MX', { maximumFractionDigits: 1 })} s</dd></div>
          <div><dt>Segundos</dt><dd>{s.windowsPlayed} en juego · {s.windowsGated} sin juego{s.windowsDropped ? ` · ${s.windowsDropped} saltados por retraso` : ''}</dd></div>
          <div><dt>Acciones vistas</dt><dd>{decoded ? `${decoded.summary.actions} (${decoded.summary.pending} dudosas)` : s.candidates}</dd></div>
        </dl>}
        {armed && s?.notes?.length ? <ul className="faint vision-live-notes">{s.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
        {armed && s?.windowsDropped ? <div className="vision-hint">Esta computadora no alcanza el ritmo del video: se saltaron {s.windowsDropped} s para no dar sugerencias tarde.
          Al terminar puedes analizar el video completo en la Videoteca.</div> : null}
      </div>
    </section>
  );
}
