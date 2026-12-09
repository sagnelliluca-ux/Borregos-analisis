import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { videoApi } from '../../lib/video/api';
import { libraryApi, type BenchResult } from '../../lib/vision';
import { JobLine, useJobWatch, VisionAlert } from './common';

/** «Medir rendimiento»: time of every stage of the stack on this computer; history kept. */
export function BenchPanel({ canEdit, ready }: { canEdit: boolean; ready: boolean }) {
  const vapi = useMemo(() => videoApi(), []);
  const lib = useQuery({ queryKey: ['videos'], queryFn: () => vapi.videos() });
  const hist = useQuery({ queryKey: ['vision-bench'], queryFn: libraryApi.benchHistory });
  const [videoId, setVideoId] = useState('');
  const [jobId, setJobId] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const job = useJobWatch(jobId, [['vision-bench']]);
  const last = hist.data?.history[0];
  const local = (lib.data?.videos ?? []).filter((v) => v.status === 'ready' && v.source !== 'url');

  return (
    <section className="panel" data-testid="bench-panel">
      <div className="panel-head"><h2>Rendimiento de esta computadora</h2></div>
      <div className="panel-body stack">
        <VisionAlert error={err} />
        <p className="faint">Mide cada etapa con los modelos descargados: decodificar, balón (FP32 y FP16, por lotes y en recorte), jugadores (yolo11l-pose),
          seguimiento, Kalman, homografía, vista previa, acciones y estado de juego (VideoMAE). Elige un video de la Videoteca para medir también la decodificación real.
          Las cifras que cuentan son las de tu GPU.</p>
        {canEdit && <div className="row-wrap">
          <select className="input input-sm" style={{ width: 'auto', maxWidth: 320 }} value={videoId} onChange={(e) => setVideoId(e.target.value)} aria-label="Video para medir">
            <option value="">Sin video (imagen 1080p generada)</option>
            {local.map((v) => <option key={v.id} value={v.id}>{v.label}{v.homeName ? ` · ${v.homeName} vs ${v.awayName}` : ''}</option>)}
          </select>
          <button className="btn btn-sm btn-primary" disabled={!ready || (!!job && (job.status === 'queued' || job.status === 'running'))} data-testid="bench-start"
            title={ready ? undefined : 'Descarga primero el modelo «Balón» en la pestaña Modelos'}
            onClick={async () => { setErr(null); try { setJobId((await libraryApi.bench(videoId || null)).job.id); } catch (e) { setErr(e); } }}>Medir rendimiento</button>
        </div>}
        <JobLine job={job} />
        {last && <BenchTable r={last} />}
        {(hist.data?.history.length ?? 0) > 1 && (
          <details className="vision-log"><summary>Mediciones anteriores</summary>
            <table className="table table-compact"><tbody>
              {hist.data!.history.slice(1).map((h) => (
                <tr key={h.at}><td className="num">{new Date(h.at).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })}</td>
                  <td>{h.gpu.device ?? 'CPU'}</td><td className="num">{h.estimates.liveFps} FPS en vivo (est.)</td><td className="num">{h.estimates.videoFps} FPS video</td></tr>
              ))}
            </tbody></table>
          </details>
        )}
        {hist.isFetched && !last && <div className="faint">Todavía no hay mediciones.</div>}
      </div>
    </section>
  );
}

function BenchTable({ r }: { r: BenchResult }) {
  const mem = r.memory;
  return (
    <div className="stack" data-testid="bench-result">
      <dl className="vision-facts">
        <div><dt>Medido</dt><dd>{new Date(r.at).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })} · balón a {r.model?.imgsz} px</dd></div>
        <div><dt>GPU</dt><dd>{r.gpu.cuda ? `${r.gpu.device} · ${Math.round((r.gpu.vramMb ?? 0) / 1024)} GB · CUDA ${r.gpu.cudaVersion ?? ''}` : 'Sin GPU (CPU)'}</dd></div>
        <div><dt>Memoria de GPU</dt><dd>{mem.totalMb ? `pico ${mem.peakAllocatedMb} MB · reservada ${mem.reservedMb} MB · libre ${mem.freeMb} de ${mem.totalMb} MB` : '—'}</dd></div>
      </dl>
      <div className="kpis">
        <div className="stat panel"><span className="stat-label">En vivo (estimado)</span><span className="stat-value">{r.estimates.liveFps}<span className="unit">FPS</span></span><span className="faint">retraso ≈ {r.estimates.liveLatencyMs} ms</span></div>
        <div className="stat panel"><span className="stat-label">Análisis de video</span><span className="stat-value">{r.estimates.videoFps}<span className="unit">FPS</span></span><span className="faint">por lotes de 8</span></div>
      </div>
      <div className="table-wrap">
        <table className="table table-compact" data-testid="bench-stages">
          <thead><tr><th>Etapa</th><th className="num">ms</th><th className="num">FPS</th><th className="num">Preparar / inferir / filtrar (ms)</th><th className="num">Memoria GPU (pesos · pico)</th></tr></thead>
          <tbody>{r.stages.map((s) => (
            <tr key={s.key} data-testid={`bench-${s.key}`}><td>{s.label}{s.note && <div className="faint">{s.note}</div>}</td>
              <td className="num">{s.ms < 0.1 ? s.ms.toFixed(3) : s.ms.toFixed(1)}</td><td className="num">{s.fps ?? '—'}</td>
              <td className="num">{s.inferenceMs != null ? `${s.preprocessMs} / ${s.inferenceMs} / ${s.postprocessMs}` : s.preprocessMs != null ? `${s.preprocessMs.toFixed(1)} / ${s.ms.toFixed(1)} / —` : ''}</td>
              <td className="num">{s.weightsMb != null ? <>{s.weightsMb} MB · {s.vramPeakMb != null ? `${s.vramPeakMb} MB` : <span className="faint">sin GPU</span>}</> : ''}</td></tr>
          ))}</tbody>
        </table>
      </div>
      {r.estimates.gameStateMsPerVideoSecond && <div className="faint" data-testid="bench-gamestate-load">Estado de juego: {r.estimates.gameStateMsPerVideoSecond['1']} ms de cómputo por segundo de video con una ventana por segundo; {r.estimates.gameStateMsPerVideoSecond['2']} ms con dos. {!r.gpu.cuda && 'Medido en CPU: no representa tu GPU.'}</div>}
      {r.notes.map((n) => <div key={n} className="faint">{n}</div>)}
      <div className="faint">En vivo las etapas corren en hilos paralelos: la más lenta fija los FPS y la suma da el retraso. Es una estimación; el panel En vivo medirá los valores reales.</div>
    </div>
  );
}
