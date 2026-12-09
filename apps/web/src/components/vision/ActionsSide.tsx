import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { decodeChain, VISION_SKILL_LABEL, type DecodedAction, type ReviewDecision } from '@volleyscope/domain';
import { Switch } from '../ui';
import { fmtMs } from '../../lib/video/api';
import { ACTION_KEYS, ACTION_LABEL, actionsApi, ENGINE_LABEL, isActive, type ActionEngine, type ActionKey } from '../../lib/vision';
import { Progress, VisionAlert } from './common';

export interface PickedPlayer { box: [number, number, number, number]; track: number | null; ms: number }
const SIDE = { near: 'Cerca', far: 'Lejos' } as const;
const STATUS: Record<DecodedAction['status'], [string, string]> = {
  auto: ['Automática', 'badge-success'], pendiente: ['Pendiente', 'badge-warning'], confirmada: ['Confirmada', 'badge-accent'], corregida: ['Corregida', 'badge-accent'],
};

/** «Acciones» in the Videoteca player: engine, detected actions decoded with the rally rules, pending queue, examples. */
export function ActionsSide({ videoId, label, canEdit, analyzed, seekAndPlay, picking, onPicking, picked, onPickedDone }: {
  videoId: string; label: string; canEdit: boolean; analyzed: boolean; seekAndPlay: (ms: number) => void;
  picking: boolean; onPicking: (on: boolean) => void; picked: PickedPlayer | null; onPickedDone: () => void;
}) {
  const qc = useQueryClient();
  const st = useQuery({ queryKey: ['vision-actions-status'], queryFn: actionsApi.status });
  const q = useQuery({ queryKey: ['vision-actions', videoId], queryFn: () => actionsApi.actions(videoId),
    refetchInterval: (s) => (s.state.data?.job && isActive(s.state.data.job) ? 2000 : false) });
  const [engine, setEngine] = useState<ActionEngine | null>(null);
  const [detector, setDetector] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [view, setView] = useState<'pendientes' | 'todas' | 'descartadas'>('pendientes');
  const [open, setOpen] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [note, setNote] = useState<string | null>(null);
  const chain = q.data?.chain ?? null;
  const decoded = useMemo(() => (chain ? decodeChain(chain) : null), [chain]);
  const detectors = st.data?.detectors ?? [];
  const posesReady = !!st.data?.counts.readyForPose && !!st.data?.engines.find((e) => e.key === 'pose')?.present;
  const eng: ActionEngine = engine ?? chain?.engine.mode ?? (detectors.length ? 'combined' : posesReady ? 'pose' : 'detector');
  const det = detector ?? st.data?.defaultDetector ?? detectors[0] ?? null;
  const cards = [...(st.data?.engines ?? []), ...(st.data?.own ?? [])];
  const card = (k: string) => cards.find((c) => c.key === k);
  const engineName = (k: string) => card(k)?.label ?? k;
  // Combined: one or several detectors (default: the one of the last run, else the default detector).
  const lastDets = chain?.engine.detectors?.map((d) => d.key).filter((k) => detectors.includes(k));
  const multi = (chosen ?? (lastDets?.length ? lastDets : det ? [det] : [])).filter((k) => detectors.includes(k));
  const toggle = (k: string) => setChosen(multi.includes(k) ? multi.filter((x) => x !== k) : [...multi, k]);
  const used = eng === 'combined' ? multi : det ? [det] : [];
  const noDig = eng !== 'pose' && used.length > 0 && used.every((k) => card(k)?.partial?.defense) && !(eng === 'combined' && posesReady);
  const job = q.data?.job ?? null;
  const running = !!job && isActive(job);
  const refresh = () => { void q.refetch(); void qc.invalidateQueries({ queryKey: ['vision-actions-status'] }); void qc.invalidateQueries({ queryKey: ['vision-examples'] }); };
  const act = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); refresh(); } catch (e) { setErr(e); } };
  const review = (id: string, d: ReviewDecision | null) => act(() => actionsApi.review(videoId, id, d));
  const canRun = analyzed && !running && ((eng === 'detector' && !!det) || (eng === 'combined' && multi.length > 0) || (eng === 'pose' && posesReady));

  const list = !decoded ? [] : view === 'pendientes' ? decoded.pending : view === 'todas' ? decoded.actions : [];
  return (
    <section className="panel" data-testid="vp-actions">
      <div className="panel-head"><h2>Acciones</h2><div className="spacer" />
        {decoded && <span className={`badge ${decoded.summary.pending ? 'badge-warning' : 'badge-success'}`} data-testid="vp-pending-count">{decoded.summary.pending} pendientes</span>}
      </div>
      <div className="panel-body stack">
        <VisionAlert error={err ?? q.error} />
        {!analyzed && <div className="faint">Analiza primero el video: las acciones se buscan sobre el balón y los jugadores detectados.</div>}
        {canEdit && analyzed && <>
          <div className="engine-pick" role="radiogroup" aria-label="Motor de acciones" data-testid="engine-pick">
            {(['combined', 'detector', 'pose'] as ActionEngine[]).map((k) => (
              <label key={k} className="check"><input type="radio" name={`eng-${videoId}`} checked={eng === k} onChange={() => setEngine(k)} /> {ENGINE_LABEL[k]}</label>
            ))}
          </div>
          {eng !== 'pose' && !detectors.length && <div className="vision-hint">No hay detector de acciones: descarga «VolleyVision original» o «VolleyballAnalytics», o entrena una versión en Entrenamiento → Acciones.</div>}
          {eng === 'detector' && detectors.length > 0 && <select className="input input-sm" value={det ?? ''} onChange={(e) => setDetector(e.target.value)} aria-label="Detector de acciones" data-testid="detector-pick">
            {detectors.map((d) => <option key={d} value={d}>{engineName(d)}</option>)}
          </select>}
          {eng === 'combined' && detectors.length > 0 && <div className="detector-checks" role="group" aria-label="Detectores que opinan" data-testid="detector-checks">
            <span className="faint">Opinan en cada contacto:</span>
            {detectors.map((d) => (
              <label key={d} className="check"><input type="checkbox" checked={multi.includes(d)} onChange={() => toggle(d)} data-testid={`det-${d}`} /> {engineName(d)}
                {card(d)?.partial?.defense && <span className="faint">(sin defensa)</span>}</label>
            ))}
            <span className="faint">Las acciones fuertes sin contacto con el balón se listan como pendientes («posible acción sin contacto»); nunca cuentan solas.</span>
          </div>}
          {noDig && <div className="vision-hint" data-testid="no-dig">Defensa sin cubrir: {used.map(engineName).join(' y ')} no detecta defensas. Añade VolleyVision o la pose; si no, cada defensa irá a pendientes.</div>}
          {eng !== 'detector' && !posesReady && <div className="faint">{eng === 'pose' ? 'El motor de pose necesita el modelo de pose y' : 'Sin pose: el combinado usará solo los detectores hasta que haya'} al menos {st.data?.counts.min ?? 5} ejemplos con pose por acción.</div>}
          <button className="btn btn-sm btn-primary" disabled={!canRun} onClick={() => act(() => actionsApi.detect(videoId, {
            engine: eng, detector: eng === 'detector' ? det : eng === 'combined' ? multi[0] ?? null : null, detectors: eng === 'combined' ? multi : null, label }))} data-testid="detect-actions">
            {chain ? 'Volver a detectar' : 'Detectar acciones'}</button>
        </>}
        {job && running && <><Progress value={job.progress?.pct} label="Detectando acciones" /><div className="faint">{job.progress?.message ?? 'En cola…'}</div></>}
        {q.data?.lastError && !running && <div className="alert alert-error"><b>{q.data.lastError.message}</b>{q.data.lastError.hint && <div className="vision-hint">{q.data.lastError.hint}</div>}</div>}

        {chain && decoded && <>
          <div className="faint" data-testid="chain-engine">{ENGINE_LABEL[chain.engine.mode]}{(chain.engine.detectors?.length ? chain.engine.detectors : chain.engine.detector ? [chain.engine.detector] : []).map((d) => ` · ${d.label}`).join('')}{chain.engine.pose ? ' · pose' : ''}
            {' · '}{new Date(chain.createdAt).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })}</div>
          <div className="chain-summary">
            <span><b className="num">{decoded.summary.actions}</b> acciones</span>
            <span><b className="num">{decoded.summary.auto}</b> automáticas</span>
            <span><b className="num">{decoded.summary.pending}</b> pendientes</span>
            <span><b className="num">{decoded.summary.confirmed + decoded.summary.corrected}</b> revisadas</span>
            <span className="faint">{decoded.summary.discarded} descartadas</span>
          </div>
          <div className="chain-levels faint">Confianza: <span className="lvl lvl-alta">alta {decoded.summary.levels.alta}</span> <span className="lvl lvl-media">media {decoded.summary.levels.media}</span> <span className="lvl lvl-baja">baja {decoded.summary.levels.baja}</span></div>
          {(chain.view === 'lateral' || chain.flags.length > 0 || chain.reliability.source !== 'mis-videos') && <div className="vision-hint" data-testid="chain-notes">
            {chain.view === 'lateral' && <div>Cámara lateral: todas las confianzas bajan (×{chain.reliability.view}).</div>}
            {chain.flags.map((f) => <div key={f}>{f === 'sin pose' ? 'Sin pose: solo opinaron los detectores.' : f === 'defensa sin cubrir' ? 'Defensa sin cubrir: ningún motor elegido detecta defensas; van a pendientes.' : `Aviso: ${f}.`}</div>)}
            {chain.reliability.source !== 'mis-videos' && <div>Confianza ajustada con los puntos débiles conocidos (defensa ×{chain.reliability.perClass.defense}); evalúa el motor en tus videos para ajustarla con datos tuyos.</div>}
          </div>}
          <div className="segmented action-tabs" role="tablist" aria-label="Qué acciones ver">
            {([['pendientes', `Pendientes ${decoded.summary.pending}`], ['todas', `Todas ${decoded.summary.actions}`], ['descartadas', `Descartadas ${decoded.summary.discarded}`]] as const).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k)}>{l}</button>
            ))}
          </div>
          <div className="vp-list action-list" data-testid="action-list">
            {view !== 'descartadas' && !list.length && <div className="faint">{view === 'pendientes' ? 'Nada pendiente.' : 'Sin acciones.'}</div>}
            {list.map((a) => (
              <div key={a.id} className={`action-item st-${a.status}`} data-testid="action-item">
                <button className="vp-item" onClick={() => { seekAndPlay(Math.max(0, a.ms - 1500)); setOpen(open === a.id ? null : a.id); }}>
                  <span className="num">{fmtMs(a.ms)}</span>
                  <b>{VISION_SKILL_LABEL[a.skill]}</b>
                  <span className="faint">{a.side ? SIDE[a.side] : '¿lado?'}</span>
                  <span className={`lvl lvl-${a.level}`}>{Math.round(a.conf * 100)} %</span>
                  <span className={`badge ${STATUS[a.status][1]}`}>{STATUS[a.status][0]}</span>
                  {a.candidate.kind === 'sin-contacto' && <span className="badge" title="Ningún contacto con el balón la explica">Sin contacto</span>}
                </button>
                {(open === a.id || a.status === 'pendiente') && <div className="action-detail">
                  {a.reasons.length > 0 && <ul className="reasons">{a.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
                  {a.notes.length > 0 && <div className="faint">{a.notes.join(' · ')}</div>}
                  {(a.candidate.opinions?.length ?? 0) > 1 && <div className="opinions faint" data-testid="opinions">{a.candidate.opinions!.map((o) => (
                    <span key={o.engine}>{o.label}: <b>{ACTION_LABEL[o.class].replace(/ \/.*$/, '').toLowerCase()}</b> {Math.round(o.score * 100)} %</span>))}</div>}
                  {(() => { const fl = a.flags.filter((f) => !a.reasons.some((r) => r.toLowerCase().includes(f))); return fl.length > 0 && <div className="faint">{fl.join(' · ')}</div>; })()}
                  {canEdit && <div className="review-buttons">
                    {a.status !== 'confirmada' && <button className="btn btn-sm btn-tinted" onClick={() => review(a.id, 'confirm')} data-testid="review-confirm">Correcto</button>}
                    {ACTION_KEYS.filter((k) => k !== a.visionClass).map((k) => (
                      <button key={k} className="btn btn-sm" onClick={() => review(a.id, k)} title={`Es ${ACTION_LABEL[k].toLowerCase()}`}>{ACTION_LABEL[k]}</button>
                    ))}
                    <button className="btn btn-sm btn-ghost" onClick={() => review(a.id, 'discard')} data-testid="review-discard">No es acción</button>
                    {(a.status === 'confirmada' || a.status === 'corregida') && <button className="btn btn-sm btn-ghost" onClick={() => review(a.id, null)}>Deshacer</button>}
                  </div>}
                </div>}
              </div>
            ))}
            {view === 'descartadas' && decoded.discarded.map((d) => (
              <div key={d.candidate.id} className="action-item st-descartada">
                <button className="vp-item" onClick={() => seekAndPlay(Math.max(0, d.candidate.ms - 1500))}>
                  <span className="num">{fmtMs(d.candidate.ms)}</span><span className="faint">{d.reasons.join(' · ')}</span>
                </button>
                {canEdit && d.byYou && <div className="review-buttons"><button className="btn btn-sm btn-ghost" onClick={() => review(d.candidate.id, null)}>Recuperar</button></div>}
              </div>
            ))}
          </div>
          <div className="faint vp-note">Nada de esto se escribe al partido: es la cadena propuesta. Aceptarla en el partido llegará con equipos, jugadores y resultados (fases 2 y 3).</div>
        </>}

        <div className="examples-box" data-testid="examples-box">
          <div className="row-wrap"><b>Ejemplos de este video</b><span className="faint">{q.data?.examples.length ?? 0}</span><div className="spacer" />
            <label className="row-wrap" style={{ gap: 6 }}><span className="faint">Reservado para validación</span>
              <Switch checked={!!q.data?.reserved} disabled={!canEdit} label="Reservado para validación" onChange={(v) => act(() => actionsApi.setValidation(videoId, v))} /></label>
          </div>
          {canEdit && analyzed && !picking && !picked && <button className="btn btn-sm btn-tinted" onClick={() => { setNote(null); onPicking(true); }} data-testid="add-example">Añadir ejemplo</button>}
          {picking && <div className="vision-hint">Pausa en el momento del toque y toca al jugador en el video. <button className="btn btn-sm btn-ghost" onClick={() => onPicking(false)}>Cancelar</button></div>}
          {picked && <div className="stack" data-testid="example-choose">
            <span>Jugador {picked.track != null ? `#${picked.track}` : ''} en {fmtMs(picked.ms)}: ¿qué acción hace?</span>
            <div className="review-buttons">{ACTION_KEYS.map((k) => (
              <button key={k} className="btn btn-sm" data-testid={`example-${k}`} onClick={() => act(async () => {
                const r = await actionsApi.addExample(videoId, { ms: picked.ms, box: picked.box, action: k, track: picked.track });
                const c = r.counts.perAction[k];
                setNote(`Guardado: ${ACTION_LABEL[k].toLowerCase()} — ${q.data?.reserved ? `${c.validation} de validación` : `${c.prototypes} ejemplos de esta acción`}.`);
                onPickedDone();
              })}>{ACTION_LABEL[k as ActionKey]}</button>
            ))}<button className="btn btn-sm btn-ghost" onClick={onPickedDone}>Cancelar</button></div>
          </div>}
          {note && <div className="text-success" data-testid="example-saved">{note}</div>}
          {q.data?.reserved && <div className="faint vp-note">Video de validación: marca <b>todas</b> las acciones visibles en cada fotograma que etiquetes; no se usan como prototipos.</div>}
        </div>
      </div>
    </section>
  );
}
