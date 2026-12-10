import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  calibrationFor, confirmDecision, decodeChain, predictionOf, reviewQueue, VISION_LABEL, VISION_SKILL_LABEL,
  type DecodedAction, type ReviewDecision, type VisionChain, type VisionClass,
} from '@volleyscope/domain';
import { fmtMs } from '../../lib/video/api';
import { ACTION_KEYS, ACTION_LABEL, actionsApi, type TrackWho } from '../../lib/vision';

const SIDE = { near: 'cerca', far: 'lejos' } as const;
/** The clip looped around each action: from a moment before the touch to just after it. */
export const LOOP_BEFORE_MS = 1500;
export const LOOP_AFTER_MS = 800;

/** One item of the queue as it was when the review started (what you are asked about does not move under you). */
interface Snap { id: string; control: boolean; action: DecodedAction }

/**
 * «Revisión rápida»: the actions to look at on this video, one at a time, with its clip looping on the video.
 * Enter: correct · 1–5: it is another action · X: not an action · ← back · → skip · Space: pause · Esc: close.
 * The queue is every pending action plus a few automatic ones as a control (`reviewQueue`): each review keeps what
 * the app had predicted, and from those the app measures from what confidence each action is right 9 of 10 times.
 */
export function QuickReview({ videoId, chain, who = {}, playLoop, togglePlay, onClose, onError }: {
  videoId: string; chain: VisionChain; who?: Record<number, TrackWho>;
  playLoop: (startMs: number, endMs: number) => void; togglePlay: () => void; onClose: () => void; onError: (e: unknown) => void;
}) {
  const qc = useQueryClient();
  // The queue is fixed when the review opens.
  const [items] = useState<Snap[]>(() => {
    const d = decodeChain(chain);
    const byId = new Map(d.actions.map((a) => [a.id, a]));
    return reviewQueue(d, chain.calibration).map((q) => ({ ...q, action: byId.get(q.id)! })).filter((q) => q.action);
  });
  const [i, setI] = useState(0);
  const [done, setDone] = useState<Record<string, ReviewDecision>>({});
  const [busy, setBusy] = useState(false);
  const it = items[i] ?? null;
  const finished = i >= items.length;

  useEffect(() => {
    if (it) playLoop(Math.max(0, it.action.ms - LOOP_BEFORE_MS), it.action.ms + LOOP_AFTER_MS);
  }, [it?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const decide = async (d: ReviewDecision | null) => {
    if (!it || busy) return;
    setBusy(true); onError(null);
    try {
      await actionsApi.review(videoId, it.id, d, d == null ? null : predictionOf(it.action));
      setDone((x) => { const y = { ...x }; if (d == null) delete y[it.id]; else y[it.id] = d; return y; });
      void qc.invalidateQueries({ queryKey: ['vision-actions', videoId] });
      void qc.invalidateQueries({ queryKey: ['vision-calibration'] });
      if (d != null) setI((k) => k + 1);
    } catch (e) { onError(e); } finally { setBusy(false); }
  };
  const correct = () => it && decide(confirmDecision(it.action));
  const asClass = (k: VisionClass) => it && decide(k === it.action.visionClass ? confirmDecision(it.action) : k);

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    let handled = true;
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowLeft') setI((k) => Math.max(0, k - 1));
    else if (finished) handled = false;
    else if (e.key === 'Enter') void correct();
    else if (e.key === 'x' || e.key === 'X') void decide('discard');
    else if (e.key === 'ArrowRight') setI((k) => k + 1);
    else if (e.key === ' ') togglePlay();
    else if (/^[1-5]$/.test(e.key)) void asClass(ACTION_KEYS[Number(e.key) - 1]!);
    else handled = false;
    if (handled) e.preventDefault();
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  const counts = useMemo(() => {
    const v = Object.values(done);
    return { reviewed: v.length, discarded: v.filter((d) => d === 'discard').length };
  }, [done]);

  if (!items.length) return (
    <section className="panel quick-review" data-testid="quick-review">
      <div className="panel-head"><h2>Revisión rápida</h2><div className="spacer" /><button className="btn btn-sm btn-ghost" onClick={onClose}>Cerrar</button></div>
      <div className="panel-body faint">Nada que revisar en este video.</div>
    </section>
  );

  const a = it?.action;
  const cal = a ? calibrationFor(chain.calibration, a.visionClass) : null;
  const prev = it ? done[it.id] : undefined;
  return (
    <section className="panel quick-review" data-testid="quick-review">
      <div className="panel-head"><h2>Revisión rápida</h2>
        <span className="faint num" data-testid="quick-progress">{Math.min(i + 1, items.length)} de {items.length}</span>
        <div className="spacer" /><button className="btn btn-sm btn-ghost" onClick={onClose} data-testid="quick-close">Cerrar (Esc)</button></div>
      <div className="quick-bar"><i style={{ width: `${(Math.min(i, items.length) / items.length) * 100}%` }} /></div>
      <div className="panel-body stack">
        {finished ? (
          <div className="stack" data-testid="quick-done">
            <b>Listo: {counts.reviewed} revisadas{counts.discarded ? `, ${counts.discarded} no eran acción` : ''}.</b>
            <div className="faint">Cada revisión guarda lo que la app había dicho. Con 10 revisiones de una acción la app calcula desde qué confianza acierta 9 de cada 10 veces:
              lo que pase ese umbral queda automático y no te lo vuelve a preguntar. Lo ves en Visión → Modelos → Validación.</div>
            <div className="row-wrap"><button className="btn btn-sm" onClick={() => setI(items.length - 1)}>← Volver a la última</button>
              <button className="btn btn-sm btn-primary" onClick={onClose}>Cerrar</button></div>
          </div>
        ) : a && it && cal && <>
          <div className="quick-card" data-testid="quick-card">
            <div className="quick-q">¿Es <b data-testid="quick-skill">{VISION_SKILL_LABEL[a.skill].toLowerCase()}</b>?</div>
            <div className="row-wrap faint">
              <span className="num">{fmtMs(a.ms)}</span>
              <span>{a.side ? SIDE[a.side] : 'lado sin saber'}</span>
              {a.track != null && who[a.track]?.confirmed && <span>{who[a.track]!.label}</span>}
              <span className={`lvl lvl-${a.level}`}>{Math.round(a.conf * 100)} %</span>
              {it.control ? <span className="badge" data-testid="quick-control" title="La app la dio por buena: revisarla mide cuánto acierta lo automático">Control</span>
                : <span className="badge badge-warning">Pendiente</span>}
              {prev && <span className="badge badge-accent">Ya revisada</span>}
            </div>
            {a.reasons.length > 0 && <ul className="reasons">{a.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
            {it.control && <div className="faint">{cal.state === 'medida'
              ? `${VISION_LABEL[a.visionClass]}: automática desde ${Math.round(cal.threshold! * 100)} %. De vez en cuando se revisa una para comprobar que sigue en 9 de 10.`
              : `${VISION_LABEL[a.visionClass]}: aún sin medir. Revisar algunas automáticas sirve para medirla antes.`}</div>}
          </div>
          <div className="quick-keys">
            <button className="btn btn-primary" disabled={busy} onClick={() => void correct()} data-testid="quick-correct">Correcto <kbd>Enter</kbd></button>
            {ACTION_KEYS.map((k, n) => k !== a.visionClass && (
              <button key={k} className="btn btn-sm" disabled={busy} onClick={() => void asClass(k)} data-testid={`quick-${k}`}>
                <kbd>{n + 1}</kbd> {ACTION_LABEL[k]}</button>
            ))}
            <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void decide('discard')} data-testid="quick-discard"><kbd>X</kbd> No es acción</button>
          </div>
          <div className="row-wrap">
            <button className="btn btn-sm btn-ghost" disabled={i === 0} onClick={() => setI((k) => Math.max(0, k - 1))}>← Anterior</button>
            {prev && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void decide(null)}>Deshacer esta</button>}
            <div className="spacer" />
            <button className="btn btn-sm btn-ghost" onClick={togglePlay}>Pausa <kbd>Espacio</kbd></button>
            <button className="btn btn-sm btn-ghost" onClick={() => setI((k) => k + 1)} data-testid="quick-skip">Saltar →</button>
          </div>
        </>}
      </div>
    </section>
  );
}
