import { useEffect, useRef, useState } from 'react';
import { fmtMs } from '../../lib/video/api';
import { GAME_STATE_LABEL, libraryApi, type GameState, type GameStateKey, type GameStateSegment } from '../../lib/vision';

const STATES: GameStateKey[] = ['service', 'play', 'no-play'];

/**
 * The game state under the video: each second classified as saque / juego / sin juego (VideoMAE, whole frame), as
 * segments; rallies are saque → next «sin juego». Click a stretch to go there and correct it — your corrections are
 * kept (to retrain later), win over the model, and move the rallies and the actions gate at once.
 */
export function GameStateBar({ videoId, gs, durationMs, canEdit, currentMs, seek, onChanged, onError, missingHint }: {
  videoId: string; gs: GameState | null; durationMs: number; canEdit: boolean; currentMs: () => number; seek: (ms: number) => void;
  onChanged: (gs: GameState) => void; onError: (e: unknown) => void; missingHint: string | null;
}) {
  const [sel, setSel] = useState<GameStateSegment | null>(null);
  const [now, setNow] = useState(0);
  const [busy, setBusy] = useState(false);
  const clock = useRef(currentMs);
  clock.current = currentMs;
  useEffect(() => { const t = setInterval(() => setNow(clock.current()), 250); return () => clearInterval(t); }, []);
  if (!gs) return <div className="gsbar-empty faint" data-testid="gs-missing">{missingHint ?? 'Este análisis no tiene estado de juego.'}</div>;
  const total = Math.max(durationMs, gs.windows.at(-1)?.endMs ?? 0, 1);
  const pct = (ms: number) => `${(100 * ms) / total}%`;
  const winMs = Math.round(gs.windowS * 1000);
  const correct = async (startMs: number, endMs: number, state: GameStateKey | null) => {
    setBusy(true); onError(null);
    try { const r = await libraryApi.correctGameState(videoId, startMs, endMs, state); onChanged(r.gameState); setSel(null); } catch (e) { onError(e); } finally { setBusy(false); }
  };
  const second = Math.floor(now / winMs) * winMs;
  const nowState = gs.segments.find((s) => s.startMs <= now && now < s.endMs)?.state ?? null;
  return (
    <div className="gsbar" data-testid="gs-bar">
      <div className="gsbar-track" role="group" aria-label="Estado de juego">
        {gs.segments.map((s) => (
          <button key={s.startMs} type="button" className={`gsbar-seg gsbar-${s.state} ${s.byYou ? 'by-you' : ''} ${sel?.startMs === s.startMs ? 'sel' : ''}`}
            style={{ left: pct(s.startMs), width: pct(s.endMs - s.startMs) }} data-testid="gs-seg" data-state={s.state}
            title={`${GAME_STATE_LABEL[s.state]} · ${fmtMs(s.startMs)}–${fmtMs(s.endMs)} · ${Math.round(s.conf * 100)} %${s.byYou ? ' · corregido por ti' : ''}`}
            onClick={() => { setSel(s); seek(s.startMs); }} />
        ))}
        <i className="gsbar-now" style={{ left: pct(now) }} aria-hidden />
      </div>
      <div className="gsbar-legend faint">
        {STATES.map((k) => <span key={k}><i className={`gsbar-dot gsbar-${k}`} /> {GAME_STATE_LABEL[k]} {gs.share[k]} %</span>)}
        <span>· {gs.rallies.length} rallies</span>
        {gs.corrected > 0 && <span>· {gs.corrected} s corregidos por ti</span>}
        {nowState && <span className="gsbar-current">Ahora: <b>{GAME_STATE_LABEL[nowState]}</b></span>}
      </div>
      {canEdit && <div className="gsbar-fix row-wrap" data-testid="gs-fix">
        {sel ? <>
          <span><b>{GAME_STATE_LABEL[sel.state]}</b> {fmtMs(sel.startMs)}–{fmtMs(sel.endMs)}{sel.byYou ? ' (tu corrección)' : ` · ${Math.round(sel.conf * 100)} %`}. Es en realidad:</span>
          {STATES.filter((k) => k !== sel.state).map((k) => (
            <button key={k} className="btn btn-sm" disabled={busy} onClick={() => correct(sel.startMs, sel.endMs, k)} data-testid={`gs-set-${k}`}>{GAME_STATE_LABEL[k]}</button>
          ))}
          {sel.byYou && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => correct(sel.startMs, sel.endMs, null)} data-testid="gs-undo">Quitar mi corrección</button>}
          <button className="btn btn-sm btn-ghost" onClick={() => setSel(null)}>Cerrar</button>
        </> : <>
          <span className="faint">Este segundo ({fmtMs(second)}) es:</span>
          {STATES.map((k) => (
            <button key={k} className={`btn btn-sm ${nowState === k ? 'btn-tinted' : ''}`} disabled={busy} onClick={() => correct(second, second + winMs, k)} data-testid={`gs-now-${k}`}>{GAME_STATE_LABEL[k]}</button>
          ))}
          <span className="faint">o toca un tramo de la barra para corregirlo entero.</span>
        </>}
      </div>}
    </div>
  );
}
