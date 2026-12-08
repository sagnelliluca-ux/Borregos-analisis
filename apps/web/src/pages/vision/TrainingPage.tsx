import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { PageHeader } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { visionApi } from '../../lib/vision';
import { ModulePanel } from '../../components/vision/ModulePanel';
import { FramesPanel } from '../../components/vision/FramesPanel';
import { DatasetsPanel } from '../../components/vision/DatasetsPanel';
import { TrainPanel } from '../../components/vision/TrainPanel';
import { ModelsPanel } from '../../components/vision/ModelsPanel';
import { ActionsPanel } from '../../components/vision/ActionsPanel';

type Tab = 'module' | 'frames' | 'datasets' | 'train' | 'models' | 'actions';
const TABS: [Tab, string][] = [['frames', 'Fotogramas'], ['datasets', 'Datasets'], ['train', 'Entrenar'], ['models', 'Modelos'], ['actions', 'Acciones'], ['module', 'Módulo']];

/** Visión → Entrenamiento: everything needed to train the ball / player / net detector, without notebooks. */
export function TrainingPage() {
  const [params, setParams] = useSearchParams();
  const { canEdit } = useAuth();
  const mod = useQuery({ queryKey: ['vision-module'], queryFn: visionApi.module,
    refetchInterval: (q) => (['installing', 'starting'].includes(q.state.data?.state ?? '') ? 1500 : 15000) });
  // Usable whenever an environment exists: after a crash the service starts again on the next request.
  const ready = !!mod.data?.available;
  // The service starts on its first request; status keeps the header, the queue and the defaults fresh.
  const st = useQuery({ queryKey: ['vision-status'], queryFn: visionApi.status, enabled: ready, retry: 1,
    refetchInterval: (q) => ((q.state.data?.queue.running.length ?? 0) + (q.state.data?.queue.queued.length ?? 0) ? 3000 : 20000) });
  const requested = params.get('tab') as Tab | null;
  const tab: Tab = !ready ? 'module' : requested && TABS.some(([k]) => k === requested) ? requested : 'frames';
  const setTab = (t: Tab) => { const p = new URLSearchParams(params); p.set('tab', t); setParams(p, { replace: true }); };
  const gpu = st.data?.gpu;

  return (
    <div className="page vision">
      <PageHeader eyebrow="Visión" title="Entrenamiento"
        subtitle="Entrena el detector de balón, jugadores y red, y los motores de acciones, con tus propios videos."
        actions={<div className="vision-head-badges">
          {mod.data && !ready && <span className="badge badge-warning" data-testid="module-state">Módulo sin instalar</span>}
          {ready && gpu && (gpu.cuda
            ? <span className="badge badge-success" data-testid="gpu-badge">GPU · {gpu.device} · {Math.round((gpu.vramMb ?? 0) / 1024)} GB</span>
            : gpu.torch ? <span className="badge badge-warning" data-testid="gpu-badge">Sin GPU: entrenará en CPU (muy lento)</span> : null)}
          {st.data?.active && <span className="badge badge-accent">Activa: {st.data.active.id}</span>}
        </div>} />
      <div className="tabs vision-tabs" role="tablist" aria-label="Secciones de entrenamiento">
        {TABS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={`tab ${tab === k ? 'active' : ''}`} disabled={!ready && k !== 'module'} onClick={() => setTab(k)}>
            {l}{k === 'frames' && st.data ? <span className="pcount">{st.data.labels.total}</span> : null}
          </button>
        ))}
      </div>
      {tab === 'module' && <ModulePanel module={mod.data ?? null} status={st.data ?? null} canEdit={canEdit} onChanged={() => { void mod.refetch(); void st.refetch(); }} />}
      {tab === 'frames' && <FramesPanel canEdit={canEdit} />}
      {tab === 'datasets' && <DatasetsPanel canEdit={canEdit} status={st.data ?? null} />}
      {tab === 'train' && <TrainPanel canEdit={canEdit} status={st.data ?? null} />}
      {tab === 'models' && <ModelsPanel canEdit={canEdit} />}
      {tab === 'actions' && <ActionsPanel canEdit={canEdit} />}
    </div>
  );
}
