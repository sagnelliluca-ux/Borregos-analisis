import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { confirmDecision, decodeChain, predictionOf, reviewQueue, VISION_SKILL_LABEL, type DecodedAction, type ReviewDecision } from '@volleyscope/domain';
import { Switch } from '../ui';
import { fmtMs } from '../../lib/video/api';
import { ACTION_KEYS, ACTION_LABEL, actionsApi, ENGINE_LABEL, isActive, type ActionEngine, type TrackWho } from '../../lib/vision';
import { Progress, VisionAlert } from './common';

export interface PickedPlayer { box: [number, number, number, number]; track: number | null; ms: number }
const SIDE = { near: 'Cerca', far: 'Lejos' } as const;
const STATUS: Record<DecodedAction['status'], [string, string]> = {
  auto: ['Automática', 'badge-success'], pendiente: ['Pendiente', 'badge-warning'], confirmada: ['Confirmada', 'badge-accent'], corregida: ['Corregida', 'badge-accent'],
};
type View = 'pendientes' | 'todas' | 'fuera' | 'descartadas';

/** What a run-level flag of the chain means, in words. */
function flagText(f: string): string {
  if (f === 'defensa sin cubrir') return 'El modelo no tiene clase de defensa («receive» es recepción): cada defensa va a pendientes para que la confirmes.';
  if (f === 'sin estado de juego') return 'Sin estado de juego: los rallies salen de los contactos con el balón. Descarga «Estado de juego» en Visión → Modelos y reanaliza el video.';
  if (f.includes('sin validar en tus videos')) return 'Sin validar en tus videos: sus puntuaciones cuentan ×0,8 (más pendientes) hasta que lo evalúes en Visión → Modelos → Validación.';
  return `Aviso: ${f}.`;
}

/** «Acciones» in the Videoteca player: the action model on this video, decoded with the rally rules; pending queue; validation labels. */
export function ActionsSide({ videoId, label, canEdit, analyzed, seekAndPlay, picking, onPicking, picked, onPickedDone, who = {}, onQuickReview }: {
  videoId: string; label: string; canEdit: boolean; analyzed: boolean; seekAndPlay: (ms: number) => void;
  /** Opens «Revisión rápida» under the video. */
  onQuickReview?: () => void;
  picking: boolean; onPicking: (on: boolean) => void; picked: PickedPlayer | null; onPickedDone: () => void;
  /** Who each track is, from «Jugadores». */
  who?: Record<number, TrackWho>;
}) {
  const qc = useQueryClient();
  const st = useQuery({ queryKey: ['vision-actions-status'], queryFn: actionsApi.status });
  const q = useQuery({ queryKey: ['vision-actions', videoId], queryFn: () => actionsApi.actions(videoId),
    refetchInterval: (s) => (s.state.data?.job && isActive(s.state.data.job) ? 2000 : false) });
  const [engine, setEngine] = useState<ActionEngine | null>(null);
  const [view, setView] = useState<View>('pendientes');
  const [open, setOpen] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [note, setNote] = useState<string | null>(null);
  const chain = q.data?.chain ?? null;
  const decoded = useMemo(() => (chain ? decodeChain(chain) : null), [chain]);
  const available = !!st.data?.available;
  const eng: ActionEngine = engine ?? (chain?.engine.mode === 'detector' ? 'detector' : 'combined');
  const job = q.data?.job ?? null;
  const running = !!job && isActive(job);
  const refresh = () => { void q.refetch(); void qc.invalidateQueries({ queryKey: ['vision-actions-status'] }); void qc.invalidateQueries({ queryKey: ['vision-examples'] }); };
  const act = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); refresh(); } catch (e) { setErr(e); } };
  const review = (a: DecodedAction | string, d: ReviewDecision | null) => typeof a === 'string'
    ? act(() => actionsApi.review(videoId, a, d))
    : act(() => actionsApi.review(videoId, a.id, d, predictionOf(a)));
  const toReview = decoded ? reviewQueue(decoded, chain?.calibration).length : 0;
  const reserved = !!q.data?.reserved;

  const list = !decoded ? [] : view === 'pendientes' ? decoded.pending : view === 'todas' ? decoded.actions : [];
  return (
    <section className="panel" data-testid="vp-actions">
      <div className="panel-head"><h2>Acciones</h2><div className="spacer" />
        {decoded && <span className={`badge ${decoded.summary.pending ? 'badge-warning' : 'badge-success'}`} data-testid="vp-pending-count">{decoded.summary.pending} pendientes</span>}
      </div>
      {canEdit && decoded && onQuickReview && toReview > 0 && <div className="panel-body quick-cta">
        <button className="btn btn-primary btn-block" onClick={onQuickReview} data-testid="quick-review-open">Revisión rápida · {toReview}</button>
        <div className="faint">Una acción a la vez con su clip en bucle: Enter si está bien, 1–5 para corregir, X si no es acción.</div>
      </div>}
      <div className="panel-body stack">
        <VisionAlert error={err ?? q.error} />
        {!analyzed && <div className="faint">Analiza primero el video: las acciones se buscan sobre el balón y los jugadores detectados.</div>}
        {canEdit && analyzed && <>
          <div className="engine-pick" role="radiogroup" aria-label="Cómo buscar acciones" data-testid="engine-pick">
            {(['combined', 'detector'] as ActionEngine[]).map((k) => (
              <label key={k} className="check"><input type="radio" name={`eng-${videoId}`} checked={eng === k} onChange={() => setEngine(k)} /> {ENGINE_LABEL[k]}</label>
            ))}
          </div>
          <div className="faint">{eng === 'combined'
            ? 'Cada contacto con el balón dispara y el modelo de acciones dice cuál fue; las reglas del rally ordenan la secuencia. Una acción fuerte sin contacto solo aparece como pendiente.'
            : 'El modelo de acciones recorre todo el video y vota por jugador, sin mirar el balón.'}</div>
          {!available && st.data && <div className="vision-hint" data-testid="no-action-model">Falta el modelo «Acciones»: <Link className="link" to="/vision/models">descárgalo en Visión → Modelos</Link>.</div>}
          <button className="btn btn-sm btn-primary" disabled={!available || running} onClick={() => act(() => actionsApi.detect(videoId, { engine: eng, label }))} data-testid="detect-actions">
            {chain ? 'Volver a detectar' : 'Detectar acciones'}</button>
        </>}
        {job && running && <><Progress value={job.progress?.pct} label="Detectando acciones" /><div className="faint">{job.progress?.message ?? 'En cola…'}</div></>}
        {q.data?.lastError && !running && <div className="alert alert-error"><b>{q.data.lastError.message}</b>{q.data.lastError.hint && <div className="vision-hint">{q.data.lastError.hint}</div>}</div>}

        {chain && decoded && <>
          <div className="faint" data-testid="chain-engine">{ENGINE_LABEL[chain.engine.mode]}{chain.engine.detector ? ` · ${chain.engine.detector.label}` : ''}
            {chain.engine.gameState ? ` · rallies del estado de juego (${chain.engine.gameState.rallies})` : ''}
            {' · '}{new Date(chain.createdAt).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })}</div>
          <div className="chain-summary">
            <span><b className="num">{decoded.summary.actions}</b> acciones</span>
            <span><b className="num">{decoded.summary.auto}</b> automáticas</span>
            <span><b className="num">{decoded.summary.pending}</b> pendientes</span>
            <span><b className="num">{decoded.summary.confirmed + decoded.summary.corrected}</b> revisadas</span>
            {decoded.summary.outOfPlay > 0 && <span className="faint">{decoded.summary.outOfPlay} fuera de juego</span>}
            <span className="faint">{decoded.summary.discarded} descartadas</span>
          </div>
          <div className="chain-levels faint">Confianza: <span className="lvl lvl-alta">alta {decoded.summary.levels.alta}</span> <span className="lvl lvl-media">media {decoded.summary.levels.media}</span> <span className="lvl lvl-baja">baja {decoded.summary.levels.baja}</span></div>
          {(chain.view === 'lateral' || chain.flags.length > 0) && <div className="vision-hint" data-testid="chain-notes">
            {chain.view === 'lateral' && <div>Cámara lateral: todas las confianzas bajan (×{chain.reliability.view}).</div>}
            {chain.flags.map((f) => <div key={f}>{flagText(f)}</div>)}
          </div>}
          <div className="segmented action-tabs" role="tablist" aria-label="Qué acciones ver">
            {([['pendientes', `Pendientes ${decoded.summary.pending}`], ['todas', `Todas ${decoded.summary.actions}`],
              ...(decoded.summary.outOfPlay ? [['fuera', `Fuera de juego ${decoded.summary.outOfPlay}`]] : []),
              ['descartadas', `Descartadas ${decoded.summary.discarded}`]] as [View, string][]).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k)} data-testid={`view-${k}`}>{l}</button>
            ))}
          </div>
          <div className="vp-list action-list" data-testid="action-list">
            {(view === 'pendientes' || view === 'todas') && !list.length && <div className="faint">{view === 'pendientes' ? 'Nada pendiente.' : 'Sin acciones.'}</div>}
            {list.map((a) => (
              <div key={a.id} className={`action-item st-${a.status}`} data-testid="action-item">
                <button className="vp-item" onClick={() => { seekAndPlay(Math.max(0, a.ms - 1500)); setOpen(open === a.id ? null : a.id); }}>
                  <span className="num">{fmtMs(a.ms)}</span>
                  <b>{VISION_SKILL_LABEL[a.skill]}</b>
                  <span className="faint">{a.side ? SIDE[a.side] : '¿lado?'}</span>
                  {a.track != null && who[a.track]?.confirmed && <span data-testid="action-player">{who[a.track]!.label}</span>}
                  <span className={`lvl lvl-${a.level}`}>{Math.round(a.conf * 100)} %</span>
                  <span className={`badge ${STATUS[a.status][1]}`}>{STATUS[a.status][0]}</span>
                  {a.candidate.kind === 'sin-contacto' && <span className="badge" title="Ningún contacto con el balón la explica">Sin contacto</span>}
                </button>
                {(open === a.id || a.status === 'pendiente') && <div className="action-detail">
                  {a.reasons.length > 0 && <ul className="reasons">{a.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
                  {a.notes.length > 0 && <div className="faint">{a.notes.join(' · ')}</div>}
                  {(() => { const fl = a.flags.filter((f) => !a.reasons.some((r) => r.toLowerCase().includes(f))); return fl.length > 0 && <div className="faint">{fl.join(' · ')}</div>; })()}
                  {canEdit && <div className="review-buttons">
                    {a.status !== 'confirmada' && <button className="btn btn-sm btn-tinted" onClick={() => review(a, confirmDecision(a))} data-testid="review-confirm">Correcto</button>}
                    {ACTION_KEYS.filter((k) => k !== a.visionClass).map((k) => (
                      <button key={k} className="btn btn-sm" onClick={() => review(a, k)} title={`Es ${ACTION_LABEL[k].toLowerCase()}`}>{ACTION_LABEL[k]}</button>
                    ))}
                    <button className="btn btn-sm btn-ghost" onClick={() => review(a, 'discard')} data-testid="review-discard">No es acción</button>
                    {(a.status === 'confirmada' || a.status === 'corregida') && <button className="btn btn-sm btn-ghost" onClick={() => review(a.id, null)}>Deshacer</button>}
                  </div>}
                </div>}
              </div>
            ))}
            {view === 'fuera' && <>
              <div className="faint">Contactos mientras el estado de juego dice «sin juego» (calentamiento, el balón después del punto). No son acciones;
                si alguno sí lo es, corrige el estado de juego de ese tramo bajo el video y vuelve a detectar.</div>
              {decoded.outOfPlay.map((c) => (
                <div key={c.id} className="action-item st-descartada" data-testid="out-of-play-item">
                  <button className="vp-item" onClick={() => seekAndPlay(Math.max(0, c.ms - 1500))}>
                    <span className="num">{fmtMs(c.ms)}</span><span className="faint">{c.track == null ? 'sin jugador' : who[c.track]?.confirmed ? who[c.track]!.label : `jugador #${c.track}`}</span>
                  </button>
                </div>
              ))}
            </>}
            {view === 'descartadas' && decoded.discarded.map((d) => (
              <div key={d.candidate.id} className="action-item st-descartada">
                <button className="vp-item" onClick={() => seekAndPlay(Math.max(0, d.candidate.ms - 1500))}>
                  <span className="num">{fmtMs(d.candidate.ms)}</span><span className="faint">{d.reasons.join(' · ')}</span>
                </button>
                {canEdit && d.byYou && <div className="review-buttons"><button className="btn btn-sm btn-ghost" onClick={() => review(d.candidate.id, null)}>Recuperar</button></div>}
              </div>
            ))}
          </div>
          <div className="faint vp-note">Nada de esto se escribe al partido: es la cadena propuesta. Primero llegará la estadística provisional por video; después, aceptarla en el partido con revisión.</div>
        </>}

        <div className="examples-box" data-testid="examples-box">
          <div className="row-wrap"><b>Validación</b><span className="faint">{q.data?.examples.length ?? 0} etiquetas</span><div className="spacer" />
            <label className="row-wrap" style={{ gap: 6 }}><span className="faint">Reservado para validación</span>
              <Switch checked={reserved} disabled={!canEdit} label="Reservado para validación" onChange={(v) => act(() => actionsApi.setValidation(videoId, v))} /></label>
          </div>
          {!reserved && <div className="faint">Reserva uno o dos videos tuyos para validación y etiqueta sus acciones a mano: así se mide el modelo en tus videos (Visión → Modelos → Validación).</div>}
          {reserved && canEdit && analyzed && !picking && !picked && <button className="btn btn-sm btn-tinted" onClick={() => { setNote(null); onPicking(true); }} data-testid="add-example">Etiquetar una acción</button>}
          {picking && <div className="vision-hint">Pausa en el momento del toque y toca al jugador en el video. <button className="btn btn-sm btn-ghost" onClick={() => onPicking(false)}>Cancelar</button></div>}
          {picked && <div className="stack" data-testid="example-choose">
            <span>Jugador {picked.track != null ? `#${picked.track}` : ''} en {fmtMs(picked.ms)}: ¿qué acción hace?</span>
            <div className="review-buttons">{ACTION_KEYS.map((k) => (
              <button key={k} className="btn btn-sm" data-testid={`example-${k}`} onClick={() => act(async () => {
                const r = await actionsApi.addExample(videoId, { ms: picked.ms, box: picked.box, action: k, track: picked.track });
                setNote(`Guardado: ${ACTION_LABEL[k].toLowerCase()} — ${r.counts.perAction[k].validation} de validación.`);
                onPickedDone();
              })}>{ACTION_LABEL[k]}</button>
            ))}<button className="btn btn-sm btn-ghost" onClick={onPickedDone}>Cancelar</button></div>
          </div>}
          {note && <div className="text-success" data-testid="example-saved">{note}</div>}
          {reserved && <div className="faint vp-note">En cada fotograma que etiquetes, marca <b>todas</b> las acciones visibles.</div>}
        </div>
      </div>
    </section>
  );
}
