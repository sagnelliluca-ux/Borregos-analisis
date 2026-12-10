import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fmtMs, videoApi } from '../../lib/video/api';
import { ACTION_KEYS, ACTION_LABEL, actionsApi, fmt3, visionApi, type ActionKey } from '../../lib/vision';
import { JobLine, useJobWatch, VisionAlert } from './common';

/**
 * Visión → Modelos → Validación: your hand labels on the videos you reserved, and the action model measured on them —
 * the number that counts (the author's numbers leak). Until it is measured, its scores count ×0.8 (more pending).
 */
export function ValidationPanel({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const st = useQuery({ queryKey: ['vision-actions-status'], queryFn: actionsApi.status, refetchInterval: (q) => (q.state.data?.jobs['actions-eval'] ? 2500 : 20000) });
  const vapi = useMemo(() => videoApi(), []);
  const vids = useQuery({ queryKey: ['videos'], queryFn: () => vapi.videos() });
  const ids = (vids.data?.videos ?? []).map((v) => v.id);
  const ex = useQuery({ queryKey: ['vision-examples', ids.join(',')], queryFn: () => actionsApi.examples(ids), enabled: ids.length > 0 });
  const [err, setErr] = useState<unknown>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJobWatch(jobId, [['vision-actions-status'], ['vision-stack']]);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['vision-actions-status'] }); void qc.invalidateQueries({ queryKey: ['vision-examples'] }); };
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); refresh(); } catch (e) { setErr(e); } };
  const s = st.data;
  if (st.isLoading) return <div className="skeleton" style={{ height: 240 }} />;
  if (!s) return <VisionAlert error={st.error} />;
  const label = (id: string) => vids.data?.videos.find((v) => v.id === id)?.label ?? id.slice(0, 8);
  const counts = ex.data?.counts ?? s.counts;
  const mine = s.model.evals?.['mis-videos'];
  const labels = (ex.data?.examples ?? []).filter((e) => e.validation);

  return (
    <div className="stack">
      <VisionAlert error={err} />
      <JobLine job={job} onCancel={() => jobId && visionApi.cancel(jobId)} />
      <section className="panel" data-testid="validation-panel">
        <div className="panel-head"><h2>Validación en tus videos</h2><div className="spacer" />
          {canEdit && <button className="btn btn-sm btn-primary" disabled={!s.available || !counts.validationFrames || !!s.jobs['actions-eval']}
            title={!s.available ? 'Descarga primero el modelo «Acciones»' : !counts.validationFrames ? 'Etiqueta primero un video de validación' : undefined}
            onClick={() => run(async () => setJobId((await actionsApi.evaluate()).job.id))} data-testid="evaluate-actions">Evaluar en mis videos</button>}
        </div>
        <div className="panel-body stack">
          <p className="faint">Abre un video analizado en la Videoteca → <b>Detecciones</b> → <b>Acciones</b>, activa «Reservado para validación» y, en cada fotograma
            que etiquetes, marca <b>todas</b> las acciones visibles (pausa en el toque y toca al jugador). Esa es la medida que cuenta: las cifras del autor
            vienen de fotogramas vecinos de sus mismos videos.</p>
          <div>{counts.validationVideos.length
            ? <>Reservados: {counts.validationVideos.map((v) => <Link key={v} className="link" to={`/videos/${v}/vision`}>{label(v)}</Link>).reduce<React.ReactNode[]>((a, b, i) => (i ? [...a, ', ', b] : [b]), [])}
                {' '}· <b className="num">{counts.validationFrames}</b> fotogramas etiquetados.</>
            : <span className="faint">Ningún video reservado todavía.</span>}</div>
          <table className="table table-compact examples-table">
            <thead><tr><th>Acción</th><th className="num">Etiquetas</th><th className="num">Precisión</th><th className="num">Recall</th><th className="num">F1</th></tr></thead>
            <tbody>{ACTION_KEYS.map((k) => {
              const c = mine?.perClass?.[k];
              return (
                <tr key={k} data-testid={`count-${k}`}>
                  <td>{ACTION_LABEL[k]}{s.model.partial?.[k] && <div className="faint">{s.model.partial[k]}</div>}</td>
                  <td className="num"><b>{counts.perAction[k]?.validation ?? 0}</b></td>
                  <td className="num">{c ? fmt3(c.precision) : '—'}</td><td className="num">{c ? fmt3(c.recall) : '—'}</td><td className="num">{c?.f1 != null ? fmt3(c.f1) : '—'}</td>
                </tr>
              );
            })}</tbody>
          </table>
          <div className={mine ? '' : 'faint'} data-testid="eval-summary">{mine
            ? <>Evaluado {new Date(mine.at).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })} en {mine.frames} fotogramas de {mine.videos} video(s):
                mAP50 <b className="num">{fmt3(mine.metrics?.map50)}</b>. Desde ahora sus puntuaciones se ajustan con estas cifras (F1 por acción).</>
            : <>Sin evaluar en tus videos: las puntuaciones del modelo cuentan ×{String(s.model.unvalidated ?? 1).replace('.', ',')}, así que más acciones van a pendientes.</>}</div>
          {labels.length > 0 && (
            <div className="example-grid" data-testid="example-grid">
              {labels.map((e) => (
                <figure key={e.id} className="example is-val">
                  <img src={actionsApi.exampleImageUrl(e.videoId, e.id)} alt={`${e.label} en ${label(e.videoId)}`} loading="lazy" />
                  <figcaption>
                    {canEdit ? (
                      <select className="input input-sm" value={e.action} aria-label="Acción etiquetada"
                        onChange={(x) => run(() => actionsApi.updateExample(e.videoId, e.id, x.target.value as ActionKey))}>
                        {ACTION_KEYS.map((k) => <option key={k} value={k}>{ACTION_LABEL[k]}</option>)}
                      </select>
                    ) : <b>{e.label}</b>}
                    <Link className="link faint" to={`/videos/${e.videoId}/vision?t=${e.ms}`}>{label(e.videoId)} · {fmtMs(e.ms)}</Link>
                    {canEdit && <button className="btn btn-ghost btn-sm" aria-label="Eliminar etiqueta" onClick={() => run(() => actionsApi.deleteExample(e.videoId, e.id))}>Eliminar</button>}
                  </figcaption>
                </figure>
              ))}
            </div>
          )}
        </div>
      </section>
      <CalibrationPanel />
    </div>
  );
}

/** Per action, from your reviews in the Videoteca: from what confidence the app is right 9 of 10 times. */
function CalibrationPanel() {
  const q = useQuery({ queryKey: ['vision-calibration'], queryFn: actionsApi.calibration, refetchInterval: 30_000 });
  const c = q.data?.calibration;
  if (!c) return q.error ? <VisionAlert error={q.error} /> : null;
  const pct = (x: number | null | undefined) => (x == null ? '—' : `${Math.round(x * 100)} %`);
  return (
    <section className="panel" data-testid="calibration-panel">
      <div className="panel-head"><h2>Umbral al {Math.round(c.target * 100)} % por acción</h2><div className="spacer" />
        <span className="faint">{c.reviews} revisiones guardadas</span></div>
      <div className="panel-body stack">
        <p className="faint">Sale de tus revisiones en la Videoteca (Revisión rápida o la lista de pendientes): cada una guarda lo que la app había dicho.
          Con {c.minSamples} revisiones de una acción se busca la confianza desde la que acierta {Math.round(c.target * 100)} de cada 100 veces: arriba queda automática,
          abajo va a revisión. Mientras no hay {c.minSamples}, rige la regla por defecto (50 %) y se marca «sin medir». Si con suficientes revisiones no llega
          a ese acierto con ninguna confianza, toda esa acción va a revisión hasta que el modelo mejore.</p>
        <table className="table table-compact">
          <thead><tr><th>Acción</th><th className="num">Revisadas</th><th className="num">Acierto</th><th className="num">Automática desde</th><th className="num">Acierto arriba</th><th>Estado</th></tr></thead>
          <tbody>{ACTION_KEYS.map((k) => {
            const r = c.perClass[k];
            const state = r?.threshold != null ? 'medida' : (r?.reviews ?? 0) >= c.minSamples ? 'bajo' : 'sin';
            return (
              <tr key={k} data-testid={`cal-${k}`}>
                <td>{ACTION_LABEL[k]}</td>
                <td className="num">{r?.reviews ?? 0}</td>
                <td className="num">{pct(r?.precision)}</td>
                <td className="num"><b>{pct(r?.threshold)}</b></td>
                <td className="num">{r?.threshold != null ? `${pct(r.precisionAbove)} (${r.above})` : '—'}</td>
                <td>{state === 'medida' ? <span className="badge badge-success">Medida</span>
                  : state === 'bajo' ? <span className="badge badge-warning" title="Ninguna confianza llega a ese acierto: todo va a revisión">No llega</span>
                  : <span className="badge">Sin medir · faltan {r?.missing ?? c.minSamples}</span>}</td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
    </section>
  );
}
