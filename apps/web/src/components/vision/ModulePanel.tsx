import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { visionApi, type ModuleStatus, type ServiceStatus } from '../../lib/vision';
import { JobLine, Progress, useJobWatch, VisionAlert } from './common';
import { BenchPanel } from './BenchPanel';
import { ComponentsPanel } from './ComponentsPanel';

const STEP_ICON = { pending: '○', running: '◐', done: '✓', error: '✕' } as const;

/** Install, start and inspect the vision module; download Tobio's base weights. */
export function ModulePanel({ module: m, status, canEdit, onChanged }: { module: ModuleStatus | null; status: ServiceStatus | null; canEdit: boolean; onChanged: () => void }) {
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [dlJob, setDlJob] = useState<string | null>(null);
  const dl = useJobWatch(dlJob, [['vision-status']]);
  const installedOrRunning = !!m?.available;
  const gpu = useQuery({ queryKey: ['vision-gpu'], queryFn: visionApi.gpu, enabled: !!m && !installedOrRunning });
  const act = async (fn: () => Promise<unknown>) => {
    setErr(null); setBusy(true);
    try { await fn(); onChanged(); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  if (!m) return <div className="skeleton" style={{ height: 220 }} />;
  const doneSteps = m.steps.filter((s) => s.status === 'done').length;

  return (
    <div className="stack">
      <VisionAlert error={err} />
      <section className="panel" data-testid="module-panel">
        <div className="panel-head"><h2>Módulo de visión</h2><div className="spacer" />
          <span className={`badge ${m.state === 'running' ? 'badge-success' : m.state === 'error' ? 'badge-live' : m.state === 'not_installed' ? 'badge-warning' : ''}`}>
            {{ not_installed: 'Sin instalar', installing: 'Instalando…', stopped: 'Instalado', starting: 'Arrancando…', running: 'En marcha', error: 'Error' }[m.state]}
          </span>
        </div>
        <div className="panel-body stack">
          {!m.available && m.state !== 'installing' && (
            <>
              <p>El entrenamiento usa Python con PyTorch y Ultralytics YOLO11. La app los instala en su propia carpeta,
                sin tocar nada más del equipo. Son unos <b>3 GB</b> que se descargan una sola vez.</p>
              <div className="vision-gpu-probe" data-testid="gpu-probe">
                {gpu.isLoading ? 'Buscando la tarjeta gráfica…' : gpu.data?.gpu
                  ? <>Tarjeta detectada: <b>{gpu.data.gpu}</b> (controlador {gpu.data.driver}). Se instalará <b>{gpu.data.torch.label}</b>.</>
                  : <>No se detectó una GPU NVIDIA: se instalará PyTorch para CPU. Entrenar en CPU funciona, pero es muy lento. Si tienes una NVIDIA, actualiza su controlador y vuelve a abrir esta pestaña.</>}
              </div>
              {canEdit && <div className="row-wrap">
                <button className="btn btn-primary" disabled={busy} onClick={() => act(() => visionApi.install())} data-testid="install-module">Instalar módulo de visión</button>
                {gpu.data?.torch.variant === 'cuda' && <button className="btn btn-ghost" disabled={busy} onClick={() => act(() => visionApi.install('cpu'))}>Instalar solo para CPU</button>}
              </div>}
            </>
          )}
          {m.state === 'installing' && <Progress value={m.steps.length ? doneSteps / m.steps.length : 0} label="Instalación" />}
          {m.steps.length > 0 && m.state !== 'stopped' && m.state !== 'running' && (
            <ol className="vision-steps">
              {m.steps.map((s) => <li key={s.key} className={`vs-${s.status}`}><span aria-hidden>{STEP_ICON[s.status]}</span> {s.label}</li>)}
            </ol>
          )}
          {m.error && <div className="alert alert-error">{m.error}</div>}
          {installedOrRunning && (
            <dl className="vision-facts">
              <div><dt>Motor</dt><dd>{m.installed ? `PyTorch ${m.installed.torch} · Ultralytics ${m.installed.ultralytics}` : m.external ? 'Entorno de desarrollo' : '—'}</dd></div>
              <div><dt>GPU</dt><dd>{status?.gpu.cuda ? `${status.gpu.device} · ${Math.round((status.gpu.vramMb ?? 0) / 1024)} GB` : status ? 'No disponible (CPU)' : '—'}</dd></div>
              <div><dt>Datos</dt><dd className="mono">{m.dataDir}</dd></div>
            </dl>
          )}
          {canEdit && installedOrRunning && (
            <div className="row-wrap">
              <button className="btn btn-sm" disabled={busy} onClick={() => act(async () => { await visionApi.stop(); await visionApi.start(); })}>Reiniciar el módulo</button>
              {!m.external && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => confirm('¿Reinstalar el módulo? Tus fotogramas, datasets y modelos no se borran.') && act(() => visionApi.install())}>Reinstalar</button>}
            </div>
          )}
          {m.log && m.state !== 'running' && (
            <details className="vision-log"><summary>Registro de instalación</summary><pre>{m.log}</pre></details>
          )}
        </div>
      </section>

      {status && <ComponentsPanel canEdit={canEdit} />}

      {status && <BenchPanel canEdit={canEdit} hasModel={!!status.active} />}

      {status && (
        <section className="panel">
          <div className="panel-head"><h2>Modelos base (Tobio)</h2></div>
          <div className="panel-body stack">
            <p className="dim">Sirven para pre-etiquetar los primeros fotogramas antes de tener un modelo propio. Se descargan
              del repositorio de Tobio y se comprueba su huella SHA-256.</p>
            <table className="table table-compact">
              <tbody>
                {status.base.map((b) => (
                  <tr key={b.key}><td>{b.label}</td><td className="num">{b.mb} MB</td>
                    <td>{b.present ? <span className="badge badge-success">Descargado</span> : <span className="badge">No descargado</span>}</td></tr>
                ))}
              </tbody>
            </table>
            <JobLine job={dl} />
            {canEdit && (
              <div className="row-wrap">
                <button className="btn btn-sm btn-tinted" disabled={!!dl && dl.status === 'running'} data-testid="download-base"
                  onClick={() => act(async () => setDlJob((await visionApi.downloadBase(['ball', 'player'])).job.id))}>Descargar balón y jugadores (21 MB)</button>
                <button className="btn btn-sm btn-ghost" disabled={!!dl && dl.status === 'running'}
                  onClick={() => act(async () => setDlJob((await visionApi.downloadBase(status.base.map((b) => b.key))).job.id))}>Descargar todos (85 MB)</button>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
