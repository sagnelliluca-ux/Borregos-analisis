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
    </div>
  );
}
