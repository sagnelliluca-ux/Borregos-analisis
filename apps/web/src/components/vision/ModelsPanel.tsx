import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RowMenu } from '../ui';
import { CLASS_KEYS, CLASS_LABEL, fmt3, visionApi, type Version } from '../../lib/vision';
import { JobLine, useJobWatch, VisionAlert } from './common';

/** Model versions: metrics, change against the previous one, activation (and rollback), fair comparison. */
export function ModelsPanel({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['vision-models'], queryFn: () => visionApi.versions() });
  const [err, setErr] = useState<unknown>(null);
  const [pick, setPick] = useState<string[]>([]);
  const [evalJob, setEvalJob] = useState<string | null>(null);
  const ev = useJobWatch(evalJob, [['vision-models']]);
  const versions = q.data?.versions ?? [];
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['vision-models'] }); void qc.invalidateQueries({ queryKey: ['vision-status'] }); };
  const act = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); refresh(); } catch (e) { setErr(e); } };
  const prevOf = (v: Version) => versions[versions.indexOf(v) + 1] ?? null;

  if (q.isLoading) return <div className="skeleton" style={{ height: 200 }} />;
  if (!versions.length) return <div className="panel"><div className="empty"><b>Aún no hay versiones</b>Cada entrenamiento terminado guarda una versión nueva con sus métricas. La primera se activa sola.</div></div>;
  const evalResults: Record<string, Version['metrics'] & { perClass?: any }> | null = ev?.status === 'done' ? Object.fromEntries(Object.entries(ev.result.results).map(([k, r]: [string, any]) => [k, { ...r.metrics, perClass: r.perClass }])) : null;

  return (
    <div className="stack">
      <VisionAlert error={err ?? q.error} />
      <section className="panel">
        <div className="panel-head"><h2>Versiones</h2><div className="spacer" />
          {canEdit && <button className="btn btn-sm btn-tinted" disabled={!pick.length || (!!ev && ev.status === 'running')} data-testid="compare"
            onClick={() => act(async () => setEvalJob((await visionApi.evaluate(pick)).job.id))}>
            Comparar {pick.length ? `${pick.length} ` : ''}en el mismo conjunto</button>}
        </div>
        <div className="table-wrap">
          <table className="table versions-table">
            <thead>
              <tr><th aria-label="Elegir para comparar" /><th>Versión</th><th>Modelo</th><th className="num">Imágenes</th><th className="num">mAP50</th><th className="num">mAP50-95</th>
                <th className="num">Balón P / R</th><th>Cambio vs. anterior</th><th>Nota</th><th /></tr>
            </thead>
            <tbody>
              {versions.map((v) => {
                const prev = prevOf(v);
                const d = prev ? v.metrics.map50 - prev.metrics.map50 : null;
                const ball = v.perClass.ball;
                return (
                  <tr key={v.id} data-testid="version-row" className={v.active ? 'row-selected' : ''}>
                    <td><input type="checkbox" aria-label={`Comparar ${v.id}`} checked={pick.includes(v.id)} onChange={(e) => setPick(e.target.checked ? [...pick, v.id] : pick.filter((x) => x !== v.id))} /></td>
                    <td><b>{v.id}</b> {v.active && <span className="badge badge-success">Activa</span>}
                      <div className="faint">{new Date(v.createdAt).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })}</div></td>
                    <td>YOLO11{v.params.size} · {v.params.imgsz} px<div className="faint">{v.epochs} épocas{v.bestEpoch ? ` (mejor: ${v.bestEpoch})` : ''} · desde {v.baseFrom === 'coco' ? 'COCO' : v.baseFrom === 'scratch' ? 'cero' : v.baseFrom === 'tobio-ball' ? 'Tobio' : v.baseFrom}</div></td>
                    <td className="num">{v.dataset.train} + {v.dataset.val}</td>
                    <td className="num"><b>{fmt3(v.metrics.map50)}</b></td>
                    <td className="num">{fmt3(v.metrics.map)}</td>
                    <td className="num">{ball ? `${fmt3(ball.precision)} / ${fmt3(ball.recall)}` : '—'}</td>
                    <td>{d == null ? <span className="faint">Primera versión</span> : <span className={`delta ${d > 0.005 ? 'up' : d < -0.005 ? 'down' : ''}`}>{d > 0.005 ? '▲' : d < -0.005 ? '▼' : '='} {d >= 0 ? '+' : ''}{d.toFixed(3)} mAP50</span>}</td>
                    <td className="faint">{v.note}</td>
                    <td className="row-actions">
                      {canEdit && !v.active && <button className="btn btn-sm" onClick={() => act(() => visionApi.activate(v.id))} data-testid="activate">Activar</button>}
                      {canEdit && <RowMenu label="Más acciones" items={[
                        { label: 'Editar nota', onClick: () => { const n = prompt('Nota de la versión', v.note); if (n != null) void act(() => visionApi.setNote(v.id, n)); } },
                        { label: 'Eliminar', danger: true, hidden: v.active, onClick: () => confirm(`¿Eliminar ${v.id}? No se puede deshacer.`) && act(() => visionApi.deleteVersion(v.id)) },
                      ]} />}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="panel-body faint">Cada versión se midió con su propio conjunto de validación. Para compararlas de forma justa, elígelas y usa
          «Comparar en el mismo conjunto». La versión activa es la que usa el análisis; activar una anterior regresa a ella.</div>
      </section>

      {(ev || evalResults) && (
        <section className="panel" data-testid="compare-result">
          <div className="panel-head"><h2>Comparación en el mismo conjunto</h2></div>
          <div className="panel-body stack">
            <JobLine job={ev} />
            {evalResults && (
              <div className="table-wrap">
                <table className="table table-compact">
                  <thead><tr><th>Métrica</th>{Object.keys(evalResults).map((k) => <th key={k} className="num">{k}</th>)}</tr></thead>
                  <tbody>
                    {([['mAP50', 'map50'], ['mAP50-95', 'map'], ['Precisión', 'precision'], ['Recall', 'recall']] as const).map(([label, k]) => (
                      <tr key={k}><td>{label}</td>{Object.entries(evalResults).map(([id, r]) => <td key={id} className="num">{fmt3(r[k])}</td>)}</tr>
                    ))}
                    {CLASS_KEYS.map((c) => (
                      <tr key={c}><td>{CLASS_LABEL[c]}: mAP50</td>{Object.entries(evalResults).map(([id, r]) => <td key={id} className="num">{fmt3(r.perClass?.[c]?.map50)}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
