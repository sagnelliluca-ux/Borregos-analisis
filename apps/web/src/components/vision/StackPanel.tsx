import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fmt3, isActive, stackApi, type ComponentInfo, type StackModel, type StackStatus } from '../../lib/vision';
import { JobLine, Progress, useJobWatch, VisionAlert } from './common';

const MB = (mb: number) => `${mb.toLocaleString('es-MX', { maximumFractionDigits: 1 })} MB`;
const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' }) : '');

/**
 * Visión → Modelos → Modelos: the five models of the volleyball_analytics stack. Each card says what it does, where it
 * comes from (repository, commit, data), its licence, the author's numbers (which never count: they leak) and its
 * limits. Download checks size, CRC-32 and the pinned SHA-256; when Google Drive refuses, the ZIP downloaded in the
 * browser goes through the same checks.
 */
export function StackPanel({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['vision-stack'], queryFn: stackApi.get, refetchInterval: (s) => (s.state.data?.job && isActive(s.state.data.job) ? 1500 : 15000) });
  const [err, setErr] = useState<unknown>(null);
  const [jobs, setJobs] = useState<Record<string, string>>({});
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['vision-stack'] }); void qc.invalidateQueries({ queryKey: ['vision-status'] }); };
  const download = async (keys: StackModel['key'][]) => {
    setErr(null);
    try {
      for (const k of keys) { const r = await stackApi.download(k); setJobs((j) => ({ ...j, [k]: r.job.id })); }
      refresh();
    } catch (e) { setErr(e); }
  };
  if (q.isLoading) return <div className="skeleton" style={{ height: 260 }} />;
  const s = q.data;
  if (!s) return <VisionAlert error={q.error} />;
  const missing = s.models.filter((m) => !m.present);
  const missingRequired = missing.filter((m) => m.required);
  const busy = !!s.job && isActive(s.job);

  return (
    <div className="stack">
      <VisionAlert error={err} />
      <section className="panel" data-testid="stack-panel">
        <div className="panel-head"><h2>Modelos</h2><div className="spacer" />
          {canEdit && missing.length > 0 && <button className="btn btn-sm btn-primary" disabled={busy} data-testid="stack-download-all"
            onClick={() => download(missing.map((m) => m.key))}>Descargar lo que falta ({MB(missing.reduce((a, m) => a + m.transferMb, 0))})</button>}
        </div>
        <div className="panel-body stack">
          <p className="faint">La app analiza con los modelos del proyecto <b>volleyball_analytics</b> y el modelo de personas de Ultralytics que ese proyecto usa;
            aparte, opcional, el lector de números de camiseta (EasyOCR), que solo propone quién es cada jugador.
            Cada archivo se descarga una vez y se comprueba (tamaño, CRC-32 y huella SHA-256 fijada) antes de usarse; uno distinto se rechaza.
            De los ZIP solo viaja el archivo útil. Uso personal, no comercial.</p>
          <div className={s.ready ? 'text-success' : 'vision-hint'} data-testid="stack-summary">
            {s.ready ? 'Listo para analizar: balón y jugadores descargados.' : `Para analizar videos faltan: ${missingRequired.map((m) => m.label).join(' y ')}.`}
            {s.ready && missing.length > 0 && <span className="faint"> Sin {missing.map((m) => m.label.toLowerCase()).join(', ')}, el análisis sale sin esa parte (y lo dice).</span>}
          </div>
          <div className="engine-grid">
            {s.models.map((m) => <StackCard key={m.key} m={m} comp={s.components.find((c) => c.key === m.component) ?? null} canEdit={canEdit}
              jobId={jobs[m.key] ?? (s.job?.params?.key === m.key ? s.job.id : null)} busy={busy}
              onDownload={() => download([m.key])} onImported={refresh} onError={setErr} />)}
          </div>
        </div>
      </section>
      <BackupsPanel s={s} canEdit={canEdit} onChanged={refresh} onError={setErr} />
    </div>
  );
}

function StackCard({ m, comp, canEdit, jobId, busy, onDownload, onImported, onError }: {
  m: StackModel; comp: ComponentInfo | null; canEdit: boolean; jobId: string | null; busy: boolean;
  onDownload: () => void; onImported: () => void; onError: (e: unknown) => void;
}) {
  const job = useJobWatch(jobId, [['vision-stack'], ['vision-components'], ['vision-actions-status']]);
  const file = useRef<HTMLInputElement>(null);
  const [up, setUp] = useState<number | null>(null);
  const blocked = job?.status === 'error' && job.error?.code === 'drive_blocked';
  const mine = m.evals?.['mis-videos'];
  const am = m.authorMetrics;
  const importZip = async (f: File) => {
    onError(null); setUp(0);
    try { await stackApi.importZip(m.key, f, setUp); onImported(); } catch (e) { onError(e); } finally { setUp(null); }
  };
  const src = m.source;
  return (
    <div className="engine-card" data-testid={`stack-${m.key}`}>
      <div className="engine-head"><b>{m.label}</b>
        {m.present ? <span className="badge badge-success">Descargado</span>
          : <span className={`badge ${m.required ? 'badge-warning' : ''}`}>{m.required ? 'Necesario para analizar' : 'Sin descargar'}</span>}
      </div>
      <div className="faint">{m.role}</div>
      <dl className="engine-facts">
        <div><dt>Modelo</dt><dd>{m.model}</dd></div>
        <div><dt>Tamaño</dt><dd>{MB(m.mb)}{m.zip ? <span className="faint"> · se transfieren {MB(m.transferMb)} de un ZIP de {MB(m.zip.zipBytes / 1e6)} ({m.zip.name})</span> : null}</dd></div>
        <div><dt>Origen</dt><dd>{src.commit
          ? <><a className="link" href={src.repo} target="_blank" rel="noreferrer">volleyball_analytics</a> · commit <span className="mono-sm">{src.commit.slice(0, 7)}</span> · {src.author}{src.trainedAt ? ` · entrenado ${src.trainedAt}` : ''}</>
          : <><a className="link" href={src.repo} target="_blank" rel="noreferrer">{src.author}</a> · {src.release} · {src.asset}</>}
          {src.data && <div className="faint">Datos: {src.data}</div>}{src.note && <div className="faint">{src.note}</div>}</dd></div>
        <div><dt>Licencia</dt><dd><b>{m.license.name}</b><div className="faint">{m.license.text}</div></dd></div>
        {am && <div><dt>Del autor</dt><dd className="faint">{[am.map50 != null && `mAP50 ${fmt3(am.map50)}`, am.precision != null && `precisión ${fmt3(am.precision)}`, am.recall != null && `recall ${fmt3(am.recall)}`,
          am.accuracy != null && `exactitud ${fmt3(am.accuracy)}`].filter(Boolean).join(' · ')} — <b>no cuenta</b>. {am.note}</dd></div>}
        {m.key === 'acciones' && <div><dt>En tus videos</dt><dd>{mine
          ? <>mAP50 <b>{fmt3(mine.metrics?.map50)}</b> · {mine.frames} fotogramas · {when(mine.at)}</>
          : <span className="faint">sin evaluar: sus puntuaciones cuentan ×{String(m.unvalidated ?? 1).replace('.', ',')} (Validación)</span>}</dd></div>}
        {m.component && <div><dt>Necesita</dt><dd>{comp ? <>componente «{comp.label}» · {comp.installed ? <span className="text-success">instalado</span> : <span>se instala al descargar (antes se verifica que no cambie ningún paquete tuyo)</span>}</> : m.component}</dd></div>}
        {m.present && <div><dt>Archivo</dt><dd><span className="mono-sm">{(m.sha256Found ?? '').slice(0, 16)}…</span> · {m.how}{m.downloadedAt || m.importedAt ? ` · ${when(m.downloadedAt ?? m.importedAt)}` : ''}</dd></div>}
      </dl>
      {m.limits?.length ? <details className="engine-limits"><summary>Límites conocidos</summary><ul>{m.limits.map((l) => <li key={l}>{l}</li>)}</ul></details> : null}
      <JobLine job={job} />
      {up != null && <Progress value={up} label="Subiendo el ZIP" />}
      {canEdit && !m.present && <div className="row-wrap">
        <button className="btn btn-sm btn-tinted" disabled={busy || up != null} onClick={onDownload} data-testid={`stack-download-${m.key}`}>Descargar ({MB(m.transferMb)})</button>
        {m.zip && <>
          <button className={`btn btn-sm ${blocked ? 'btn-primary' : 'btn-ghost'}`} disabled={up != null} onClick={() => file.current?.click()} data-testid={`stack-import-${m.key}`}>Importar ZIP descargado</button>
          <input ref={file} type="file" accept=".zip,.pt,.safetensors" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importZip(f); }} />
        </>}
      </div>}
      {m.zip && !m.present && <div className="faint">Si {m.zip.host ?? 'Google Drive'} no deja descargarlo: abre <a className="link" href={m.zip.page} target="_blank" rel="noreferrer">{m.zip.name} en {m.zip.host ?? 'Google Drive'}</a>,
        descárgalo en el navegador e impórtalo aquí{m.zip.files && m.zip.files.length > 1 ? ' (uno por uno)' : ''}. Se hacen las mismas comprobaciones.</div>}
    </div>
  );
}

function BackupsPanel({ s, canEdit, onChanged, onError }: { s: StackStatus; canEdit: boolean; onChanged: () => void; onError: (e: unknown) => void }) {
  if (!s.backups.length) return null;
  return (
    <section className="panel" data-testid="stack-backups">
      <div className="panel-head"><h2>Respaldo de los modelos anteriores</h2></div>
      <div className="panel-body stack">
        <p className="faint">Tus modelos y datos de antes del cambio (Tobio, la familia Detección y sus versiones, VolleyVision, la pose, los datasets y
          fotogramas de entrenamiento) se movieron sin tocar a este respaldo. La app ya no los usa. Tus etiquetas de validación de acciones se conservaron.</p>
        <table className="table table-compact"><tbody>
          {s.backups.map((b) => (
            <tr key={b.name}><td><span className="mono-sm">models/respaldos/{b.name}</span>{b.readme && <div className="faint">{b.readme.moved.join(', ')}</div>}</td>
              <td className="num">{b.mb.toLocaleString('es-MX')} MB</td>
              <td className="row-actions">{canEdit && <button className="btn btn-sm btn-ghost" data-testid="delete-backup"
                onClick={async () => {
                  if (!confirm(`¿Borrar para siempre el respaldo ${b.name} (${b.mb} MB)? No se puede deshacer.`)) return;
                  try { await stackApi.deleteBackup(b.name); onChanged(); } catch (e) { onError(e); }
                }}>Borrar respaldo</button>}</td></tr>
          ))}
        </tbody></table>
        {s.backups[0]?.readme?.restore && <div className="faint">Para volver atrás: {s.backups[0].readme.restore}</div>}
      </div>
    </section>
  );
}
