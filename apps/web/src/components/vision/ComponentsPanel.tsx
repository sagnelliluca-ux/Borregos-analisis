import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { componentsApi, isActive, type ComponentInfo } from '../../lib/vision';
import { JobLine, useJobWatch, VisionAlert } from './common';

/**
 * Optional components of the vision module (Visión → Modelos → Módulo): packages installed only when a model that
 * needs them is downloaded (transformers for «Estado de juego», dill for «Cancha»). Installing never changes a package you already have (the service checks it before and
 * after, keeps a copy of the package list and the command that undoes it).
 */
export function ComponentsPanel({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['vision-components'], queryFn: componentsApi.list, refetchInterval: (s) => (s.state.data?.job && isActive(s.state.data.job) ? 2000 : false) });
  const [err, setErr] = useState<unknown>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJobWatch(jobId, [['vision-components'], ['vision-bench']]);
  const run = async (fn: () => Promise<{ job: { id: string } }>) => {
    setErr(null);
    try { setJobId((await fn()).job.id); void qc.invalidateQueries({ queryKey: ['vision-components'] }); } catch (e) { setErr(e); }
  };
  const busy = !!q.data?.job && isActive(q.data.job);
  return (
    <section className="panel" data-testid="components-panel">
      <div className="panel-head"><h2>Componentes opcionales</h2></div>
      <div className="panel-body stack">
        <VisionAlert error={err ?? q.error} />
        <JobLine job={job} />
        <p className="faint">Se instalan solo cuando activas la función que los usa. Antes se guarda la lista de paquetes que ya tienes y uv simula la instalación:
          si fuera a cambiar una sola versión tuya, no se instala nada. Después se vuelve a comparar y se guarda el comando para deshacerlo.</p>
        {(q.data?.components ?? []).map((c) => <ComponentCard key={c.key} c={c} canEdit={canEdit} busy={busy}
          onInstall={() => run(() => componentsApi.install(c.key))}
          onRemove={() => confirm(`¿Quitar «${c.label}»? Se desinstalan solo los paquetes que agregó.`) && void run(() => componentsApi.remove(c.key))} />)}
      </div>
    </section>
  );
}

function ComponentCard({ c, canEdit, busy, onInstall, onRemove }: { c: ComponentInfo; canEdit: boolean; busy: boolean; onInstall: () => void; onRemove: () => void }) {
  const r = c.record;
  const byApp = !!r?.installedAt && !r?.removedAt;
  return (
    <div className="engine-card" data-testid={`component-${c.key}`}>
      <div className="engine-head"><b>{c.label}</b>{c.installed ? <span className="badge badge-success">Instalado · {c.installed}</span> : <span className="badge">Sin instalar</span>}</div>
      <div className="faint">{c.why}</div>
      <dl className="engine-facts">
        <div><dt>Paquetes</dt><dd><span className="mono-sm">{c.packages.join(' ')}</span><div className="faint">más sus dependencias: unos {c.expected.count} paquetes nuevos, ~{c.expected.mb} MB (Windows)</div></dd></div>
        <div><dt>Licencia</dt><dd>{c.license}</dd></div>
        {byApp && <div><dt>Instalado</dt><dd>{new Date(r!.installedAt!).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })} · <b>{r!.count}</b> paquetes nuevos, {r!.sizeMb} MB ·
          {' '}<span className="text-success">ninguna de tus {r!.unchanged} versiones cambió</span></dd></div>}
        {byApp && r!.backup && <div><dt>Copia previa</dt><dd className="mono-sm">{r!.backup}</dd></div>}
        {byApp && r!.revertCommand && <div><dt>Para deshacerlo</dt><dd><code className="mono-sm" data-testid="component-revert">{r!.revertCommand}</code>
          <div className="faint">Es lo que hace el botón «Quitar». Si fallara porque el módulo tiene archivos abiertos, reinicia el módulo y vuelve a intentarlo.</div></dd></div>}
        {r?.removedAt && <div><dt>Quitado</dt><dd>{new Date(r.removedAt).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })}{r.sameAsBackup ? ' · la lista de paquetes volvió a ser idéntica a la copia previa' : ''}</dd></div>}
      </dl>
      {canEdit && <div className="row-wrap">
        {!c.installed && <button className="btn btn-sm btn-primary" disabled={busy} onClick={onInstall} data-testid={`install-${c.key}`}>Activar {c.label.split(' (')[0]}</button>}
        {byApp && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={onRemove} data-testid={`remove-${c.key}`}>Quitar</button>}
      </div>}
    </div>
  );
}
