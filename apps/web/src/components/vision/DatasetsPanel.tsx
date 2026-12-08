import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Field, RowMenu } from '../ui';
import { FAMILY_CLASSES, upload, visionApi, type Dataset, type Family, type Job, type ServiceStatus } from '../../lib/vision';
import { JobLine, Progress, useJobWatch, VisionAlert } from './common';

/** Roboflow key, dataset import (Roboflow Universe or a YOLO zip) and the class mapping of each dataset. */
export function DatasetsPanel({ canEdit, status }: { canEdit: boolean; status: ServiceStatus | null }) {
  const qc = useQueryClient();
  const ds = useQuery({ queryKey: ['vision-datasets'], queryFn: visionApi.datasets });
  const [key, setKey] = useState('');
  const [ref, setRef] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [up, setUp] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const job = useJobWatch(jobId, [['vision-datasets']]);
  const refValue = ref ?? ds.data?.defaultRef ?? '';
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['vision-status'] }); void qc.invalidateQueries({ queryKey: ['vision-datasets'] }); };
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); } catch (e) { setErr(e); } };

  return (
    <div className="stack">
      <VisionAlert error={err ?? ds.error} />
      <section className="panel">
        <div className="panel-head"><h2>Importar un dataset</h2></div>
        <div className="panel-body stack">
          <div className="form-grid">
            <Field label="Clave de API de Roboflow">
              <div className="inline-field">
                <input className="input" type="password" autoComplete="off" placeholder={status?.roboflowKey ? `Guardada (${status.roboflowKey})` : 'Pega tu clave aquí'} value={key} onChange={(e) => setKey(e.target.value)} disabled={!canEdit} data-testid="rf-key" />
                {canEdit && <button className="btn btn-sm" disabled={!key.trim()} onClick={() => run(async () => { await visionApi.setRoboflowKey(key.trim()); setKey(''); refresh(); })}>Guardar</button>}
                {canEdit && status?.roboflowKey && <button className="btn btn-sm btn-ghost" onClick={() => run(async () => { await visionApi.setRoboflowKey(''); refresh(); })}>Quitar</button>}
              </div>
            </Field>
          </div>
          <p className="faint">Se consigue gratis en roboflow.com → Settings → API Keys. Se guarda solo en esta computadora.</p>
          <div className="form-grid">
            <Field label="Dataset de Roboflow Universe (espacio/proyecto/versión o enlace)">
              <div className="inline-field">
                <input className="input" value={refValue} onChange={(e) => setRef(e.target.value)} disabled={!canEdit} data-testid="rf-ref" />
                {canEdit && <button className="btn btn-sm btn-primary" disabled={!status?.roboflowKey || !refValue || (!!job && job.status === 'running')}
                  onClick={() => run(async () => setJobId((await visionApi.importRoboflow(refValue)).job.id))} data-testid="rf-import">Importar</button>}
              </div>
            </Field>
          </div>
          {canEdit && <div className="row-wrap">
            <span className="faint">¿Ya lo descargaste? Sube el zip en formato YOLO (YOLOv11 o YOLOv8):</span>
            <button className="btn btn-sm" disabled={up != null} onClick={() => fileRef.current?.click()}>Subir zip</button>
            <input ref={fileRef} type="file" accept=".zip,application/zip" hidden data-testid="dataset-zip" onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              const fd = new FormData();
              fd.append('name', f.name.replace(/\.zip$/i, ''));
              fd.append('file', f);
              setErr(null); setUp(0);
              try { setJobId((await upload<{ job: Job }>('/datasets/upload', fd, setUp)).job.id); } catch (x) { setErr(x); } finally { setUp(null); e.target.value = ''; }
            }} />
          </div>}
          {up != null && <Progress value={up} label="Subiendo zip" />}
          <JobLine job={job} onCancel={() => jobId && visionApi.cancel(jobId)} />
          <p className="faint">El dataset propuesto, «volleyball-tracking» de RallyClips, tiene licencia CC BY 4.0: se puede usar citando la fuente.
            Para acciones: <code>shukur-sabzaliev-42xvj/volleyball-actions/3</code> (VolleyVision, 5 clases). La familia (detección o acciones) se reconoce por las clases y
            la licencia que trae la exportación queda anotada en la tarjeta del dataset.</p>
        </div>
      </section>

      {ds.isLoading ? <div className="skeleton" style={{ height: 120 }} /> : !ds.data?.datasets.length ? (
        <div className="panel"><div className="empty"><b>Ningún dataset importado</b>Los fotogramas propios bastan para empezar; un dataset público ayuda al principio, cuando hay pocos.</div></div>
      ) : ds.data.datasets.map((d) => <DatasetCard key={d.id} d={d} canEdit={canEdit} onChanged={refresh} onError={setErr} onJob={setJobId} />)}
    </div>
  );
}

function DatasetCard({ d, canEdit, onChanged, onError, onJob }: { d: Dataset; canEdit: boolean; onChanged: () => void; onError: (e: unknown) => void; onJob: (id: string) => void }) {
  const [map, setMap] = useState(d.mapping);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(map) !== JSON.stringify(d.mapping);
  const c = d.counts;
  const classes = FAMILY_CLASSES[d.family ?? 'deteccion'];
  const sp = d.split;
  const save = async (o: { family?: Family; splitMode?: Dataset['splitMode'] } = {}) => {
    setSaving(true);
    try {
      const r = await visionApi.setMapping(d.id, o.family ? {} : map, o);
      if (r.job) onJob(r.job.id);
      onChanged();
    } catch (e) { onError(e); } finally { setSaving(false); }
  };
  return (
    <section className="panel" data-testid="dataset-card">
      <div className="panel-head">
        <h2>{d.name}</h2>
        <span className="badge">{d.source.kind === 'roboflow' ? 'Roboflow' : 'Zip'}</span>
        <span className={`badge ${d.family === 'acciones' ? 'badge-accent' : ''}`} data-testid="dataset-family">{d.family === 'acciones' ? 'Acciones' : 'Detección'}</span>
        <div className="spacer" />
        {d.source.url && <a className="link" href={d.source.url} target="_blank" rel="noreferrer">Ver origen</a>}
        {canEdit && <RowMenu label="Más acciones" items={[
          { label: d.family === 'acciones' ? 'Usar como dataset de detección' : 'Usar como dataset de acciones',
            onClick: () => confirm('Cambiar la familia vuelve a proponer las clases desde cero. ¿Continuar?') && void save({ family: d.family === 'acciones' ? 'deteccion' : 'acciones' }) },
          { label: d.splitMode === 'agrupada' ? 'Usar la división del autor' : 'Dividir por origen y similitud',
            onClick: () => void save({ splitMode: d.splitMode === 'agrupada' ? 'autor' : 'agrupada' }) },
          { label: 'Eliminar', danger: true, onClick: async () => {
            if (!confirm(`¿Eliminar el dataset «${d.name}»? Los modelos ya entrenados no cambian.`)) return;
            try { await visionApi.deleteDataset(d.id); onChanged(); } catch (e) { onError(e); }
          } }]} />}
      </div>
      <div className="panel-body stack">
        {c && <div className="dataset-counts">
          <span><b className="num">{c.train}</b> imágenes de entrenamiento</span>
          <span><b className="num">{c.val}</b> de validación</span>
          {classes.map((k) => <span key={k.key}><b className="num">{c.boxes[k.key] ?? 0}</b> {k.label.toLowerCase()}</span>)}
          {c.dropped > 0 && <span className="faint">{c.dropped} cajas ignoradas</span>}
        </div>}
        <div className="dataset-meta" data-testid="dataset-split">
          <span><b>División:</b> {d.splitMode === 'agrupada'
            ? <>agrupada por {sp?.by ?? 'origen y similitud'}{sp ? <> · <span className="num">{sp.groups}</span> grupos (el mayor, <span className="num">{sp.largestPct}</span> %)</> : null}
                {sp?.leakage != null && <> · <span className={sp.leakage ? 'text-warning' : ''}>{sp.leakage === 0 ? 'sin imágenes casi iguales a ambos lados' : `${sp.leakage} imágenes de validación casi iguales a otra de entrenamiento`}</span></>}</>
            : <>la del autor <span className="faint">(Roboflow la hace al azar: fotogramas casi iguales pueden caer a ambos lados y las métricas salen optimistas)</span></>}</span>
          {sp?.singleGroup && <span className="text-warning">Todas las imágenes parecen de una sola fuente: la validación de este dataset no es fiable.</span>}
          <span><b>Licencia:</b> {d.license ?? <span className="faint">no viene en la exportación: revísala en la página del dataset</span>}</span>
        </div>
        <table className="table table-compact">
          <thead><tr><th>Clase en el dataset</th><th>Se usa como</th></tr></thead>
          <tbody>
            {d.names.map((n, i) => (
              <tr key={i}>
                <td>{n}</td>
                <td>
                  <select className="input input-sm" value={map[String(i)] ?? ''} disabled={!canEdit} aria-label={`Clase para ${n}`}
                    onChange={(e) => setMap({ ...map, [String(i)]: e.target.value || null })}>
                    <option value="">Ignorar</option>
                    {classes.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {canEdit && dirty && <div className="row-wrap">
          <button className="btn btn-sm btn-primary" disabled={saving} onClick={() => void save()}>Guardar clases</button>
          <button className="btn btn-sm btn-ghost" onClick={() => setMap(d.mapping)}>Deshacer</button>
        </div>}
      </div>
    </section>
  );
}
