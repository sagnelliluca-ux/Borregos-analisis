import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { PageHeader } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { visionApi } from '../../lib/vision';
import { ModulePanel } from '../../components/vision/ModulePanel';
import { StackPanel } from '../../components/vision/StackPanel';
import { ValidationPanel } from '../../components/vision/ValidationPanel';
import { BenchPanel } from '../../components/vision/BenchPanel';

type Tab = 'models' | 'validation' | 'bench' | 'module';
const TABS: [Tab, string][] = [['models', 'Modelos'], ['validation', 'Validación'], ['bench', 'Rendimiento'], ['module', 'Módulo']];

/** Visión → Modelos: the volleyball_analytics stack (download, licences, sources), your validation, speed, the module. */
export function ModelsPage() {
  const [params, setParams] = useSearchParams();
  const { canEdit } = useAuth();
  const mod = useQuery({ queryKey: ['vision-module'], queryFn: visionApi.module,
    refetchInterval: (q) => (['installing', 'starting'].includes(q.state.data?.state ?? '') ? 1500 : 15000) });
  // Usable whenever an environment exists: after a crash the service starts again on the next request.
  const ready = !!mod.data?.available;
  const st = useQuery({ queryKey: ['vision-status'], queryFn: visionApi.status, enabled: ready, retry: 1,
    refetchInterval: (q) => ((q.state.data?.queue.running.length ?? 0) + (q.state.data?.queue.queued.length ?? 0) ? 3000 : 20000) });
  const requested = params.get('tab') as Tab | null;
  const tab: Tab = !ready ? 'module' : requested && TABS.some(([k]) => k === requested) ? requested : 'models';
  const setTab = (t: Tab) => { const p = new URLSearchParams(params); p.set('tab', t); setParams(p, { replace: true }); };
  const gpu = st.data?.gpu;

  return (
    <div className="page vision">
      <PageHeader eyebrow="Visión" title="Modelos"
        subtitle="Los modelos de volleyball_analytics (balón, jugadores, cancha, estado de juego y acciones) y el lector de números de camiseta. Se descargan una vez y se comprueban."
        actions={<div className="vision-head-badges">
          {mod.data && !ready && <span className="badge badge-warning" data-testid="module-state">Módulo sin instalar</span>}
          {ready && st.data && (st.data.stack.ready
            ? <span className="badge badge-success" data-testid="stack-ready">Listo para analizar</span>
            : <span className="badge badge-warning" data-testid="stack-ready">Faltan modelos</span>)}
          {ready && gpu && (gpu.cuda
            ? <span className="badge badge-success" data-testid="gpu-badge">GPU · {gpu.device} · {Math.round((gpu.vramMb ?? 0) / 1024)} GB</span>
            : gpu.torch ? <span className="badge badge-warning" data-testid="gpu-badge">Sin GPU: el análisis irá en CPU (lento)</span> : null)}
        </div>} />
      <div className="tabs vision-tabs" role="tablist" aria-label="Secciones de modelos">
        {TABS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={`tab ${tab === k ? 'active' : ''}`} disabled={!ready && k !== 'module'} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      {tab === 'module' && <ModulePanel module={mod.data ?? null} status={st.data ?? null} canEdit={canEdit} onChanged={() => { void mod.refetch(); void st.refetch(); }} />}
      {tab === 'models' && <StackPanel canEdit={canEdit} />}
      {tab === 'validation' && <ValidationPanel canEdit={canEdit} />}
      {tab === 'bench' && <BenchPanel canEdit={canEdit} ready={!!st.data?.stack.present.includes('balon')} />}
    </div>
  );
}
