import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Field, RowMenu } from '../ui';
import { CLASS_KEYS, CLASS_LABEL, upload, visionApi, type ClassKey, type Dataset, type Job, type ServiceStatus } from '../../lib/vision';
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
          <p className="faint">El dataset propuesto, «volleyball-tracking» de RallyClips, tiene licencia CC BY 4.0: se puede usar citando la fuente.</p>
        </div>
      </section>

      {ds.isLoading ? <div className="skeleton" style={{ height: 120 }} /> : !ds.data?.datasets.length ? (
        <div className="panel"><div className="empty"><b>Ningún dataset importado</b>Los fotogramas propios bastan para empezar; un dataset público ayuda al principio, cuando hay pocos.</div></div>
      ) : ds.data.datasets.map((d) => <DatasetCard key={d.id} d={d} canEdit={canEdit} onChanged={refresh} onError={setErr} />)}
    </div>
  );
}

function DatasetCard({ d, canEdit, onChanged, onError }: { d: Dataset; canEdit: boolean; onChanged: () => void; onError: (e: unknown) => void }) {
  const [map, setMap] = useState(d.mapping);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(map) !== JSON.stringify(d.mapping);
  const c = d.counts;
  return (
    <section className="panel" data-testid="dataset-card">
      <div className="panel-head">
        <h2>{d.name}</h2>
        <span className="badge">{d.source.kind === 'roboflow' ? 'Roboflow' : 'Zip'}</span>
        <div className="spacer" />
        {d.source.url && <a className="link" href={d.source.url} target="_blank" rel="noreferrer">Ver origen</a>}
        {canEdit && <RowMenu label="Más acciones" items={[{ label: 'Eliminar', danger: true, onClick: async () => {
          if (!confirm(`¿Eliminar el dataset «${d.name}»? Los modelos ya entrenados no cambian.`)) return;
          try { await visionApi.deleteDataset(d.id); onChanged(); } catch (e) { onError(e); }
        } }]} />}
      </div>
      <div className="panel-body stack">
        {c && <div className="dataset-counts">
          <span><b className="num">{c.train}</b> imágenes de entrenamiento</span>
          <span><b className="num">{c.val}</b> de validación</span>
          {CLASS_KEYS.map((k) => <span key={k}><b className="num">{c.boxes[k]}</b> {CLASS_LABEL[k].toLowerCase()}</span>)}
          {c.dropped > 0 && <span className="faint">{c.dropped} cajas ignoradas</span>}
        </div>}
        <table className="table table-compact">
          <thead><tr><th>Clase en el dataset</th><th>Se usa como</th></tr></thead>
          <tbody>
            {d.names.map((n, i) => (
              <tr key={i}>
                <td>{n}</td>
                <td>
                  <select className="input input-sm" value={map[String(i)] ?? ''} disabled={!canEdit} aria-label={`Clase para ${n}`}
                    onChange={(e) => setMap({ ...map, [String(i)]: (e.target.value || null) as ClassKey | null })}>
                    <option value="">Ignorar</option>
                    {CLASS_KEYS.map((k) => <option key={k} value={k}>{CLASS_LABEL[k]}</option>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {canEdit && dirty && <div className="row-wrap">
          <button className="btn btn-sm btn-primary" disabled={saving} onClick={async () => { setSaving(true); try { await visionApi.setMapping(d.id, map); onChanged(); } catch (e) { onError(e); } finally { setSaving(false); } }}>Guardar clases</button>
          <button className="btn btn-sm btn-ghost" onClick={() => setMap(d.mapping)}>Deshacer</button>
        </div>}
      </div>
    </section>
  );
}
