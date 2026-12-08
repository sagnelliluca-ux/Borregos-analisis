import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RowMenu } from '../ui';
import { fmtMs, videoApi } from '../../lib/video/api';
import { ACTION_KEYS, ACTION_LABEL, actionsApi, fmt3, visionApi, type ActionEval, type ActionKey, type EngineCard } from '../../lib/vision';
import { JobLine, useJobWatch, VisionAlert } from './common';

/**
 * Visión → Entrenamiento → Acciones: the engines that name actions (with their licence), the examples you labelled
 * per action (pose prototypes and your validation set) and the evaluation on your own validation videos.
 */
export function ActionsPanel({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const st = useQuery({ queryKey: ['vision-actions-status'], queryFn: actionsApi.status, refetchInterval: (q) => (Object.values(q.state.data?.jobs ?? {}).some(Boolean) ? 2500 : 20000) });
  const vapi = useMemo(() => videoApi(), []);
  const vids = useQuery({ queryKey: ['videos'], queryFn: () => vapi.videos() });
  const ids = (vids.data?.videos ?? []).map((v) => v.id);
  const ex = useQuery({ queryKey: ['vision-examples', ids.join(',')], queryFn: () => actionsApi.examples(ids), enabled: ids.length > 0 });
  const [err, setErr] = useState<unknown>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJobWatch(jobId, [['vision-actions-status'], ['vision-examples']]);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['vision-actions-status'] }); void qc.invalidateQueries({ queryKey: ['vision-examples'] }); };
  const run = async (fn: () => Promise<{ job?: { id: string } } | unknown>) => {
    setErr(null);
    try { const r = await fn() as { job?: { id: string } }; if (r?.job) setJobId(r.job.id); refresh(); } catch (e) { setErr(e); }
  };
  const s = st.data;
  if (st.isLoading) return <div className="skeleton" style={{ height: 240 }} />;
  if (!s) return <VisionAlert error={st.error} />;
  const label = (id: string) => vids.data?.videos.find((v) => v.id === id)?.label ?? id.slice(0, 8);
  const counts = ex.data?.counts ?? s.counts;
  const vv = s.engines.find((e) => e.key === 'vv-original')!;
  const pose = s.engines.find((e) => e.key === 'pose')!;
  const missingPose = (ex.data?.examples ?? []).filter((e) => !e.hasPose).length;
  const evalCards = [...s.engines.filter((e) => e.present), ...s.own].filter((e) => e.evals?.['mis-videos']);

  return (
    <div className="stack">
      <VisionAlert error={err} />
      <JobLine job={job} onCancel={() => jobId && visionApi.cancel(jobId)} />

      <section className="panel" data-testid="engines">
        <div className="panel-head"><h2>Motores de acciones</h2></div>
        <div className="panel-body stack">
          <p className="faint">En el reproductor de la Videoteca eliges el motor: <b>Detector</b> (VolleyVision o tu versión), <b>Prototipos de pose</b> (compara la pose del jugador con tus ejemplos)
            o <b>Combinado</b> (los contactos con el balón disparan; detector y pose opinan; las reglas del rally deciden y lo dudoso va a pendientes).</p>
          <div className="engine-grid">
            <EngineCardView e={vv} canEdit={canEdit} onDownload={() => run(() => actionsApi.download('vv-original'))} busy={!!s.jobs['engine-download']} />
            <EngineCardView e={pose} canEdit={canEdit} onDownload={() => run(() => actionsApi.download('pose'))} busy={!!s.jobs['engine-download']} />
          </div>
        </div>
        {s.own.length > 0 && (
          <div className="table-wrap">
            <table className="table table-compact" data-testid="action-versions">
              <thead><tr><th>Tus versiones de Acciones</th><th>Modelo</th><th className="num">mAP50 (dataset)</th><th className="num">mAP50 en tus videos</th><th className="num">Defensa en tus videos (P / R)</th><th /></tr></thead>
              <tbody>{s.own.map((v) => {
                const mine = v.evals?.['mis-videos'];
                const d = mine?.perClass?.defense;
                return (
                  <tr key={v.key} className={v.active ? 'row-selected' : ''}>
                    <td><b>{v.label}</b> {v.active && <span className="badge badge-success">Activa</span>}<div className="faint">{v.createdAt ? new Date(v.createdAt).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' }) : ''}</div></td>
                    <td>{v.model} · {v.imgsz} px</td>
                    <td className="num">{fmt3(v.metrics?.map50)}</td>
                    <td className="num"><b>{mine ? fmt3(mine.metrics?.map50) : '—'}</b>{mine?.frames ? <span className="faint"> · {mine.frames} fot.</span> : null}</td>
                    <td className="num">{d ? `${fmt3(d.precision)} / ${fmt3(d.recall)}` : '—'}</td>
                    <td className="row-actions">
                      {canEdit && !v.active && <button className="btn btn-sm" onClick={() => run(() => visionApi.activate(v.key.split(':')[1]!, 'acciones'))}>Activar</button>}
                      {canEdit && <RowMenu label="Más acciones" items={[{ label: 'Eliminar', danger: true, hidden: v.active,
                        onClick: () => confirm(`¿Eliminar ${v.label}?`) && void run(() => visionApi.deleteVersion(v.key.split(':')[1]!, 'acciones')) }]} />}
                    </td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel" data-testid="examples-panel">
        <div className="panel-head"><h2>Ejemplos por acción</h2><div className="spacer" />
          {canEdit && pose.present && missingPose > 0 && <button className="btn btn-sm btn-tinted" disabled={!!s.jobs.poses} onClick={() => run(actionsApi.computePoses)} data-testid="compute-poses">Calcular la pose de {missingPose} ejemplos</button>}
        </div>
        <div className="panel-body stack">
          <p className="faint">Se etiquetan en la Videoteca: abre un video analizado → <b>Detecciones</b> → <b>Acciones</b> → «Añadir ejemplo», pausa en el momento del toque y toca al jugador.
            Mínimo <b>{counts.min}</b> por acción para el motor de pose; mejor <b>{counts.good}</b>. Los ejemplos de videos reservados para validación no se usan como prototipos:
            son tu conjunto de validación (en esos videos, marca <b>todas</b> las acciones visibles del fotograma).</p>
          <table className="table table-compact examples-table">
            <thead><tr><th>Acción</th><th className="num">Prototipos (con pose)</th><th>Hacia {counts.good}</th><th className="num">Validación</th></tr></thead>
            <tbody>{ACTION_KEYS.map((k) => {
              const c = counts.perAction[k];
              const n = c?.withPose ?? 0;
              return (
                <tr key={k} data-testid={`count-${k}`}>
                  <td>{ACTION_LABEL[k]}</td>
                  <td className="num"><b>{n}</b>{(c?.prototypes ?? 0) > n && <span className="faint"> de {c?.prototypes}</span>}</td>
                  <td><div className={`count-bar ${n >= counts.good ? 'good' : n >= counts.min ? 'ok' : ''}`} title={`${n} de ${counts.good}`}>
                    <div style={{ width: `${Math.min(100, (100 * n) / counts.good)}%` }} /><i style={{ left: `${(100 * counts.min) / counts.good}%` }} /></div></td>
                  <td className="num">{c?.validation ?? 0}</td>
                </tr>
              );
            })}</tbody>
          </table>
          <div className={counts.readyForPose ? 'text-success' : 'faint'} data-testid="pose-ready">
            {counts.readyForPose ? 'Listo: el motor de pose tiene al menos el mínimo de ejemplos en cada acción.'
              : !pose.present ? 'Descarga el modelo de pose para que los ejemplos cuenten como prototipos.'
              : `Faltan ejemplos con pose en: ${ACTION_KEYS.filter((k) => (counts.perAction[k]?.withPose ?? 0) < counts.min).map((k) => ACTION_LABEL[k].toLowerCase()).join(', ')}.`}
          </div>
          {(ex.data?.examples.length ?? 0) > 0 && (
            <div className="example-grid" data-testid="example-grid">
              {ex.data!.examples.map((e) => (
                <figure key={e.id} className={`example ${e.validation ? 'is-val' : ''}`}>
                  <img src={actionsApi.exampleImageUrl(e.videoId, e.id)} alt={`${e.label} en ${label(e.videoId)}`} loading="lazy" />
                  <figcaption>
                    {canEdit ? (
                      <select className="input input-sm" value={e.action} aria-label="Acción del ejemplo"
                        onChange={(x) => run(() => actionsApi.updateExample(e.videoId, e.id, x.target.value as ActionKey))}>
                        {ACTION_KEYS.map((k) => <option key={k} value={k}>{ACTION_LABEL[k]}</option>)}
                      </select>
                    ) : <b>{e.label}</b>}
                    <Link className="link faint" to={`/videos/${e.videoId}/vision?t=${e.ms}`}>{label(e.videoId)} · {fmtMs(e.ms)}</Link>
                    <span className="faint">{e.validation ? 'Validación' : e.hasPose ? 'Prototipo' : 'Sin pose'}</span>
                    {canEdit && <button className="btn btn-ghost btn-sm" aria-label="Eliminar ejemplo" onClick={() => run(() => actionsApi.deleteExample(e.videoId, e.id))}>Eliminar</button>}
                  </figcaption>
                </figure>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="panel" data-testid="validation-panel">
        <div className="panel-head"><h2>Validación en tus videos</h2><div className="spacer" />
          {canEdit && <button className="btn btn-sm btn-primary" disabled={!counts.validationFrames || !!s.jobs['actions-eval']} onClick={() => run(() => actionsApi.evaluate())} data-testid="evaluate-actions">Evaluar motores en mis videos</button>}
        </div>
        <div className="panel-body stack">
          <div>{counts.validationVideos.length
            ? <>Reservados: {counts.validationVideos.map((v) => <Link key={v} className="link" to={`/videos/${v}/vision`}>{label(v)}</Link>).reduce<React.ReactNode[]>((a, b, i) => (i ? [...a, ', ', b] : [b]), [])}
                {' '}· <b className="num">{counts.validationFrames}</b> fotogramas etiquetados.</>
            : <span className="faint">Ningún video reservado. En el reproductor, pestaña «Acciones», activa «Reservado para validación» en uno o dos videos tuyos y etiqueta sus acciones.</span>}</div>
          <p className="faint">Esta es la métrica que cuenta, no la del autor de cada dataset. Detectores: precisión, recall y mAP50 por acción (una caja cuenta si cubre al jugador y nombra la acción correcta).
            Pose: acierto por acción con la caja dada (los prototipos nunca salen de videos de validación).</p>
          {evalCards.length > 0 && <EvalTable cards={evalCards} />}
        </div>
      </section>
    </div>
  );
}

function EngineCardView({ e, canEdit, onDownload, busy }: { e: EngineCard; canEdit: boolean; onDownload: () => void; busy: boolean }) {
  const mine = e.evals?.['mis-videos'];
  return (
    <div className="engine-card" data-testid={`engine-${e.key}`}>
      <div className="engine-head"><b>{e.label}</b>{e.present ? <span className="badge badge-success">Descargado</span> : <span className="badge">Sin descargar</span>}</div>
      <div className="faint">{e.model}</div>
      {!e.present && canEdit && <button className="btn btn-sm btn-primary" disabled={busy} onClick={onDownload} data-testid={`download-${e.key}`}>Descargar ({e.mb} MB)</button>}
      <dl className="engine-facts">
        <div><dt>Licencia</dt><dd><b>{e.license.name}</b><div className="faint">{e.license.text}</div></dd></div>
        {e.source && <div><dt>Fuente</dt><dd><a className="link" href={e.source.repo} target="_blank" rel="noreferrer">{e.source.repo.replace('https://github.com/', '')}</a>
          {e.source.commit && <span className="faint"> · commit {e.source.commit.slice(0, 7)}</span>}{e.source.release && <span className="faint"> · {e.source.release} / {e.source.asset}</span>}
          <div className="faint">{e.source.author}</div></dd></div>}
        <div><dt>SHA-256</dt><dd className="mono-sm">{e.sha256 ? <>fijo {e.sha256.slice(0, 16)}…</> : 'sin SHA publicado'}{e.sha256Found && <div className="faint">en tu equipo: {e.sha256Found.slice(0, 16)}… {e.sha256 && e.sha256 === e.sha256Found ? '✓ coincide' : ''}</div>}</dd></div>
        {e.authorMetrics && <div><dt>Según el autor</dt><dd>mAP50 {fmt3(e.authorMetrics.map50)} · P {fmt3(e.authorMetrics.precision)} · R {fmt3(e.authorMetrics.recall)}<div className="faint">{e.authorMetrics.note}</div></dd></div>}
        <div><dt>En tus videos</dt><dd>{mine ? (mine.kind === 'pose' ? <>acierto <b>{fmt3(mine.accuracy)}</b> en {mine.examples} ejemplos</> : <>mAP50 <b>{fmt3(mine.metrics?.map50)}</b> · recall {fmt3(mine.metrics?.recall)} en {mine.frames} fotogramas</>) : <span className="faint">sin evaluar</span>}</dd></div>
      </dl>
      {e.limits?.length ? <details className="engine-limits"><summary>Límites conocidos</summary><ul>{e.limits.map((l) => <li key={l}>{l}</li>)}</ul></details> : null}
    </div>
  );
}

function EvalTable({ cards }: { cards: EngineCard[] }) {
  const cell = (ev: ActionEval, k: ActionKey) => {
    const c = ev.perClass?.[k];
    if (!c) return <span className="faint">—</span>;
    if (ev.kind === 'pose') return <>{fmt3(c.recall)}<span className="faint"> ({c.n})</span></>;
    return <>{fmt3(c.precision)} / {fmt3(c.recall)}</>;
  };
  return (
    <div className="table-wrap">
      <table className="table table-compact" data-testid="eval-table">
        <thead><tr><th>Motor</th><th>Global</th>{ACTION_KEYS.map((k) => <th key={k} className="num">{ACTION_LABEL[k]}</th>)}<th>Evaluado</th></tr></thead>
        <tbody>{cards.map((c) => {
          const ev = c.evals['mis-videos']!;
          return (
            <tr key={c.key}>
              <td><b>{c.label}</b><div className="faint">{ev.kind === 'pose' ? 'acierto por acción (ejemplos)' : 'precisión / recall'}</div></td>
              <td className="num">{ev.kind === 'pose' ? <>acierto {fmt3(ev.accuracy)}</> : <>mAP50 {fmt3(ev.metrics?.map50)}</>}</td>
              {ACTION_KEYS.map((k) => <td key={k} className="num">{cell(ev, k)}</td>)}
              <td className="faint">{new Date(ev.at).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })}</td>
            </tr>
          );
        })}</tbody>
      </table>
    </div>
  );
}
