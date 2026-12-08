import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Field, Segmented, StatTile } from '../ui';
import { ACTION_KEYS, ACTION_LABEL, fmt3, fmtEta, isActive, visionApi, type EpochPoint, type Family, type GpuNow, type Job, type ServiceStatus, type TrainParams } from '../../lib/vision';
import { EpochChart } from './EpochChart';
import { JobBadge, Progress, useJobs, VisionAlert } from './common';

const SIZE_HINT = { n: 'Rápido, menos preciso', s: 'Recomendado para 8 GB', m: 'Más preciso y más lento' } as const;
const ACTION_SIZE_HINT = { n: 'Más rápido; probablemente menos preciso en defensa', s: 'El elegido para Acciones: cabe en 8 GB y sirve para el vivo',
  m: 'Solo si YOLO11s falla en defensa o en vista lateral (más lento)' } as const;

/** New training (basic + advanced), the live view of the current one, and the training history. */
export function TrainPanel({ canEdit, status }: { canEdit: boolean; status: ServiceStatus | null }) {
  const qc = useQueryClient();
  const jobs = useJobs();
  const trainJobs = (jobs.data?.jobs ?? []).filter((j) => j.kind === 'train' || j.kind === 'evaluate');
  const [selected, setSelected] = useState<string | null>(null);
  const current = trainJobs.find((j) => j.id === selected) ?? trainJobs.find((j) => j.kind === 'train' && isActive(j)) ?? trainJobs.find((j) => j.kind === 'train') ?? null;
  const [err, setErr] = useState<unknown>(null);
  const start = async (fn: () => Promise<{ job: Job }>) => {
    setErr(null);
    try { const r = await fn(); setSelected(r.job.id); void qc.invalidateQueries({ queryKey: ['vision-jobs'] }); void qc.invalidateQueries({ queryKey: ['vision-status'] }); }
    catch (e) { setErr(e); }
  };

  return (
    <div className="stack">
      <VisionAlert error={err} />
      {current && <JobView key={current.id} jobId={current.id} canEdit={canEdit} onError={setErr} />}
      {status?.active && canEdit && <RetrainCard status={status} disabled={trainJobs.some(isActive)} onStart={() => start(visionApi.retrain)} />}
      {status && canEdit && <TrainForm status={status} busy={trainJobs.some((j) => j.kind === 'train' && isActive(j))} onStart={(p) => start(() => visionApi.train(p))} />}
      {trainJobs.length > 0 && (
        <section className="panel">
          <div className="panel-head"><h2>Historial</h2></div>
          <div className="table-wrap">
            <table className="table table-compact">
              <thead><tr><th>Trabajo</th><th>Estado</th><th>Inicio</th><th>Resultado</th><th /></tr></thead>
              <tbody>
                {trainJobs.map((j) => (
                  <tr key={j.id} className={current?.id === j.id ? 'row-selected' : ''}>
                    <td>{j.title}</td>
                    <td><JobBadge status={j.status} /></td>
                    <td className="num">{j.startedAt ? new Date(j.startedAt).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' }) : '—'}</td>
                    <td>{j.result?.versionId ? <b>{j.result.versionId}</b> : j.error ? <span className="faint">{j.error.message}</span> : '—'}</td>
                    <td className="row-actions">
                      {j.kind === 'train' && <button className="btn btn-sm btn-ghost" onClick={() => setSelected(j.id)}>Ver</button>}
                      {canEdit && !isActive(j) && <button className="btn btn-sm btn-ghost" onClick={async () => { try { await visionApi.deleteJob(j.id); void jobs.refetch(); } catch (e) { setErr(e); } }}>Quitar</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

function RetrainCard({ status, disabled, onStart }: { status: ServiceStatus; disabled: boolean; onStart: () => void }) {
  const frames = useQuery({ queryKey: ['vision-frames'], queryFn: () => visionApi.frames() });
  const since = status.active!.createdAt;
  const changed = (frames.data?.frames ?? []).filter((f) => f.status === 'reviewed' && Date.parse(f.updatedAt) > Date.parse(since)).length;
  return (
    <section className="panel retrain">
      <div className="panel-body row-wrap">
        <div style={{ flex: 1, minWidth: 220 }}>
          <b>Reentrenar con mis correcciones</b>
          <div className="faint">Parte de {status.active!.id} con sus mismos ajustes (máx. 50 épocas) y usa todo lo revisado hasta ahora:
            {' '}<b className="num">{changed}</b> fotogramas nuevos o corregidos desde que se creó.</div>
        </div>
        <button className="btn btn-tinted" disabled={disabled || changed === 0} onClick={onStart} data-testid="retrain">Reentrenar</button>
      </div>
    </section>
  );
}

function TrainForm({ status, busy, onStart }: { status: ServiceStatus; busy: boolean; onStart: (p: Partial<TrainParams>) => void }) {
  const ds = useQuery({ queryKey: ['vision-datasets'], queryFn: visionApi.datasets });
  const fam = (k: Family) => status.families?.find((f) => f.key === k);
  const initial = (k: Family): TrainParams => ({ ...(fam(k)?.defaults ?? status.defaults), family: k, base: fam(k)?.active ?? (k === 'deteccion' && status.active) ? 'active' : 'coco' });
  const [p, setP] = useState<TrainParams>(() => initial('deteccion'));
  const [autoBatch, setAutoBatch] = useState(true);
  const [picked, setPicked] = useState<string[] | null>(null);
  const actions = p.family === 'acciones';
  const datasets = (ds.data?.datasets ?? []).filter((d) => (d.family ?? 'deteccion') === p.family);
  const chosen = (picked ?? datasets.map((d) => d.id)).filter((id) => datasets.some((d) => d.id === id));
  const activeOfFamily = fam(p.family)?.active ?? (actions ? null : status.active?.id ?? null);
  useEffect(() => { if (p.base === 'tobio-ball' && p.size !== 'n') setP((x) => ({ ...x, size: 'n' })); }, [p.base, p.size]);
  const set = <K extends keyof TrainParams>(k: K, v: TrainParams[K]) => setP((x) => ({ ...x, [k]: v }));
  const num = (k: keyof TrainParams, v: string) => set(k, Number(v) as never);
  const own = status.labels.reviewed + (p.includeUnreviewed ? status.labels.prelabeled : 0);
  const imported = datasets.filter((d) => chosen.includes(d.id)).reduce((s, d) => s + (d.counts ? d.counts.train + d.counts.val : 0), 0);
  const total = (p.includeOwn && !actions ? own : 0) + imported;
  const ready = total >= 2 && !status.live;

  return (
    <section className="panel" data-testid="train-form">
      <div className="panel-head"><h2>Nuevo entrenamiento</h2><div className="spacer" />
        <Segmented label="Qué entrenar" value={p.family} onChange={(v) => { setP(initial(v)); setPicked(null); }} testId="train-family"
          options={[{ value: 'deteccion', label: 'Detección (balón, jugador, red)' }, { value: 'acciones', label: 'Acciones' }]} />
      </div>
      <div className="panel-body stack">
        {status.live && <div className="alert alert-warning" data-testid="train-live">«En vivo» está activo: los entrenamientos no se inician mientras dure.</div>}
        {actions && <div className="alert alert-info" data-testid="train-actions-note">
          Antes de empezar, la app comprueba con <b>nvidia-smi</b> que la GPU está disponible y que PyTorch la usa (sin GPU no se entrena Acciones).
          Al terminar la primera época verás su tiempo real y el total estimado. La versión que salga se evalúa sola en tus videos de validación: <b>esa es la métrica que cuenta</b>.
        </div>}
        <div className="train-grid">
          <fieldset className="train-block">
            <legend>Datos</legend>
            {!actions && <>
              <label className="check"><input type="checkbox" checked={p.includeOwn} onChange={(e) => set('includeOwn', e.target.checked)} /> Mis fotogramas revisados <b className="num">{status.labels.reviewed}</b></label>
              <label className="check"><input type="checkbox" checked={p.includeUnreviewed} disabled={!p.includeOwn} onChange={(e) => set('includeUnreviewed', e.target.checked)} /> Incluir pre-etiquetados sin revisar <span className="num faint">{status.labels.prelabeled}</span></label>
              {p.includeUnreviewed && <div className="vision-hint">Los pre-etiquetados pueden tener errores: el modelo aprendería esos errores.</div>}
            </>}
            {actions && !datasets.length && <div className="faint">Importa primero un dataset de acciones en «Datasets».</div>}
            {datasets.map((d) => (
              <label key={d.id} className="check"><input type="checkbox" checked={chosen.includes(d.id)} onChange={(e) => setPicked(e.target.checked ? [...chosen, d.id] : chosen.filter((x) => x !== d.id))} />
                {d.name} <span className="num faint">{d.counts ? d.counts.train + d.counts.val : 0}</span></label>
            ))}
            <div className="faint">Total: <b className="num">{total}</b> imágenes{actions ? ' · validación: la división agrupada de cada dataset' : ` · ${Math.round(p.valRatio * 100)} % para validación`}.</div>
          </fieldset>
          <fieldset className="train-block">
            <legend>Modelo</legend>
            <Segmented label="Tamaño" value={p.size} onChange={(v) => set('size', v)} options={(['n', 's', 'm'] as const).map((s) => ({ value: s, label: `YOLO11${s}` }))} />
            <div className="faint">{(actions ? ACTION_SIZE_HINT : SIZE_HINT)[p.size]}</div>
            <Field label="Punto de partida">
              <select className="input" value={p.base} onChange={(e) => set('base', e.target.value as TrainParams['base'])} data-testid="train-base">
                <option value="coco">Preentrenado en COCO (recomendado la primera vez)</option>
                {activeOfFamily && <option value="active">Versión activa ({activeOfFamily})</option>}
                {!actions && <option value="tobio-ball" disabled={!status.base.find((b) => b.key === 'ball')?.present}>Balón de Tobio (solo n)</option>}
                <option value="scratch">Desde cero (no recomendado)</option>
              </select>
            </Field>
          </fieldset>
          <fieldset className="train-block">
            <legend>Entrenamiento</legend>
            <div className="form-grid">
              <Field label="Épocas"><input className="input" type="number" min={1} max={1000} value={p.epochs} onChange={(e) => num('epochs', e.target.value)} data-testid="train-epochs" /></Field>
              <Field label="Tamaño de imagen">
                <select className="input" value={p.imgsz} onChange={(e) => num('imgsz', e.target.value)} data-testid="train-imgsz">
                  {[320, 480, 640, 960, 1280].map((v) => <option key={v} value={v}>{v} px{!actions && v === 960 ? ' (recomendado: balón pequeño)' : actions && v === 640 ? ' (el del dataset)' : ''}</option>)}
                </select>
              </Field>
              <Field label="Lote (batch)">
                <div className="inline-field">
                  <label className="check"><input type="checkbox" checked={autoBatch} onChange={(e) => { setAutoBatch(e.target.checked); set('batch', e.target.checked ? -1 : 8); }} /> Automático</label>
                  {!autoBatch && <input className="input input-sm" type="number" min={1} max={256} value={p.batch} onChange={(e) => num('batch', e.target.value)} style={{ width: 80 }} data-testid="train-batch" />}
                </div>
              </Field>
              <Field label="Paciencia (épocas sin mejorar)"><input className="input" type="number" min={0} value={p.patience} onChange={(e) => num('patience', e.target.value)} /></Field>
            </div>
          </fieldset>
        </div>
        <details className="train-advanced">
          <summary>Modo avanzado</summary>
          <div className="form-grid">
            <Field label="Validación (%)"><input className="input" type="number" min={5} max={50} value={Math.round(p.valRatio * 100)} onChange={(e) => set('valRatio', Number(e.target.value) / 100)} /></Field>
            <Field label="Tasa de aprendizaje inicial"><input className="input" type="number" step={0.001} min={0.00001} value={p.lr0} onChange={(e) => num('lr0', e.target.value)} /></Field>
            <Field label="Optimizador"><select className="input" value={p.optimizer} onChange={(e) => set('optimizer', e.target.value as TrainParams['optimizer'])}>{['auto', 'SGD', 'Adam', 'AdamW'].map((o) => <option key={o}>{o}</option>)}</select></Field>
            <Field label="Capas congeladas"><input className="input" type="number" min={0} max={30} value={p.freeze} onChange={(e) => num('freeze', e.target.value)} /></Field>
            <Field label="Cerrar mosaico (últimas épocas)"><input className="input" type="number" min={0} value={p.closeMosaic} onChange={(e) => num('closeMosaic', e.target.value)} /></Field>
            <Field label="Procesos de carga"><input className="input" type="number" min={0} max={32} value={p.workers} onChange={(e) => num('workers', e.target.value)} /></Field>
            <Field label="Caché de imágenes"><select className="input" value={String(p.cache)} onChange={(e) => set('cache', e.target.value === 'false' ? false : (e.target.value as 'ram' | 'disk'))}><option value="false">No</option><option value="ram">RAM</option><option value="disk">Disco</option></select></Field>
            <Field label="Volteo horizontal"><input className="input" type="number" min={0} max={1} step={0.1} value={p.fliplr} onChange={(e) => num('fliplr', e.target.value)} /></Field>
            <Field label="Escala"><input className="input" type="number" min={0} max={1} step={0.1} value={p.scale} onChange={(e) => num('scale', e.target.value)} /></Field>
            <Field label="Mosaico"><input className="input" type="number" min={0} max={1} step={0.1} value={p.mosaic} onChange={(e) => num('mosaic', e.target.value)} /></Field>
            <Field label="Mixup"><input className="input" type="number" min={0} max={1} step={0.05} value={p.mixup} onChange={(e) => num('mixup', e.target.value)} /></Field>
            <Field label="Copiar y pegar"><input className="input" type="number" min={0} max={1} step={0.05} value={p.copyPaste} onChange={(e) => num('copyPaste', e.target.value)} /></Field>
            <Field label="Semilla"><input className="input" type="number" min={0} value={p.seed} onChange={(e) => num('seed', e.target.value)} /></Field>
          </div>
          <div className="row-wrap">
            <label className="check"><input type="checkbox" checked={p.cosLr} onChange={(e) => set('cosLr', e.target.checked)} /> Tasa de aprendizaje coseno</label>
            <label className="check"><input type="checkbox" checked={p.amp} onChange={(e) => set('amp', e.target.checked)} /> Precisión mixta (AMP)</label>
          </div>
        </details>
        <div className="train-submit">
          <span className="faint">{ready
            ? <>Se entrenará <b>YOLO11{p.size}</b>{actions ? ' de acciones' : ''} durante hasta <b>{p.epochs}</b> épocas a {p.imgsz} px con {total} imágenes, en {status.gpu.cuda ? status.gpu.device : 'la CPU'}. Puedes cancelarlo y reanudarlo.</>
            : status.live ? '«En vivo» está activo.' : actions ? 'Hace falta un dataset de acciones importado.' : 'Hacen falta al menos 2 imágenes etiquetadas (fotogramas revisados o un dataset importado).'}</span>
          <button className="btn btn-primary" disabled={!ready || busy} onClick={() => onStart({ ...p, batch: autoBatch ? -1 : p.batch, datasets: chosen, includeOwn: actions ? false : p.includeOwn })} data-testid="train-start">
            {busy ? 'Ya hay un entrenamiento en curso' : 'Entrenar'}
          </button>
        </div>
      </div>
    </section>
  );
}

function JobView({ jobId, canEdit, onError }: { jobId: string; canEdit: boolean; onError: (e: unknown) => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['vision-job', jobId], queryFn: () => visionApi.job(jobId),
    refetchInterval: (s) => (s.state.data && !isActive(s.state.data.job) ? false : 1500) });
  const [logOpen, setLogOpen] = useState(false);
  const log = useQuery({ queryKey: ['vision-job-log', jobId], queryFn: () => visionApi.jobLog(jobId), enabled: logOpen,
    refetchInterval: q.data && isActive(q.data.job) ? 3000 : false });
  const job = q.data?.job;
  const series = q.data?.series ?? [];
  const ended = job && !isActive(job);
  useEffect(() => {
    if (ended) { void qc.invalidateQueries({ queryKey: ['vision-models'] }); void qc.invalidateQueries({ queryKey: ['vision-status'] }); }
  }, [ended]); // eslint-disable-line react-hooks/exhaustive-deps
  const charts = useMemo(() => chartData(series), [series]);
  if (!job) return <div className="skeleton" style={{ height: 200 }} />;
  const last = series[series.length - 1];
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); void q.refetch(); void qc.invalidateQueries({ queryKey: ['vision-jobs'] }); } catch (e) { onError(e); } };
  const resumable = job.kind === 'train' && ['canceled', 'interrupted', 'error'].includes(job.status) && series.length > 0;
  const actions = job.params?.family === 'acciones';
  const weak = last?.perClass?.defense;

  return (
    <section className="panel" data-testid="train-job">
      <div className="panel-head">
        <h2>{job.title}</h2><JobBadge status={job.status} /><div className="spacer" />
        {canEdit && isActive(job) && <button className="btn btn-sm btn-danger" onClick={() => confirm('¿Cancelar el entrenamiento? Podrás reanudarlo desde la última época guardada.') && act(() => visionApi.cancel(job.id))} data-testid="train-cancel">Cancelar</button>}
        {canEdit && resumable && <button className="btn btn-sm btn-tinted" onClick={() => act(() => visionApi.resume(job.id))} data-testid="train-resume">Reanudar</button>}
      </div>
      <div className="panel-body stack">
        {job.status === 'error' && job.error && <div className="alert alert-error"><b>{job.error.message}</b>{job.error.hint && <div className="vision-hint">{job.error.hint}</div>}</div>}
        {job.status === 'done' && job.result?.versionId && <div className="alert alert-success">Listo: se guardó la versión <b>{actions ? `Acciones ${job.result.versionId}` : job.result.versionId}</b>.
          {actions ? <> {job.result.misVideos?.frames ? <>En tus videos de validación ({job.result.misVideos.frames} fotogramas): mAP50 <b>{fmt3(job.result.misVideos.metrics?.map50)}</b>, recall <b>{fmt3(job.result.misVideos.metrics?.recall)}</b>. Detalle por acción en «Acciones».</>
            : <>Sin evaluación propia: {job.result.misVideos?.skipped ?? 'reserva un video para validación y etiqueta sus acciones'}.</>}</> : ' Revísala y actívala en «Modelos».'}</div>}
        <GpuLine job={job} />
        <div className="kpis train-kpis">
          <StatTile label="Época" value={last ? `${last.epoch} / ${last.epochs}` : job.progress?.epoch ? `${job.progress.epoch}` : '—'} />
          <StatTile label="mAP50" value={fmt3(last?.map50)} hint="Calidad global de detección (0–1)" />
          {actions
            ? <StatTile label="Defensa: precisión / recall" value={weak ? `${fmt3(weak.precision)} / ${fmt3(weak.recall)}` : '—'} hint="La clase más débil (validación del dataset)" />
            : <StatTile label="Balón: precisión / recall" value={last?.ball ? `${fmt3(last.ball.precision)} / ${fmt3(last.ball.recall)}` : '—'} hint="Recall = balones encontrados de los que hay" />}
          <StatTile label="Tiempo restante" value={isActive(job) ? fmtEta(job.progress?.eta) : '—'} hint={last?.gpuMemGb ? `GPU: ${last.gpuMemGb} GB en uso` : undefined} />
        </div>
        {isActive(job) && <><Progress value={job.progress?.pct} label="Progreso del entrenamiento" /><div className="faint" data-testid="train-message">{job.progress?.message}</div></>}
        {job.dataset && <div className="faint">Datos: {job.dataset.train} imágenes de entrenamiento · {job.dataset.val} de validación · cajas: {actions
          ? ACTION_KEYS.map((k) => `${job.dataset!.boxes[k] ?? 0} ${ACTION_LABEL[k].toLowerCase()}`).join(', ')
          : `${job.dataset.boxes.ball} balón, ${job.dataset.boxes.player} jugador, ${job.dataset.boxes.net} red`}.</div>}
        <div className="vcharts">
          <EpochChart title="Pérdida" testId="chart-loss" epochs={charts.epochs} format={(v) => v.toFixed(2)}
            series={[{ label: 'Entrenamiento', color: 'var(--series-1)', values: charts.trainLoss }, { label: 'Validación', color: 'var(--series-2)', values: charts.valLoss }]} />
          <EpochChart title="mAP" testId="chart-map" epochs={charts.epochs} yMax={1} format={(v) => v.toFixed(2)}
            series={[{ label: 'mAP50', color: 'var(--series-1)', values: charts.map50 }, { label: 'mAP50-95', color: 'var(--series-2)', values: charts.map }]} />
          {actions
            ? <EpochChart title="Defensa (la clase débil)" testId="chart-defense" epochs={charts.epochs} yMax={1} format={(v) => v.toFixed(2)}
                series={[{ label: 'Precisión', color: 'var(--series-1)', values: series.map((x) => x.perClass?.defense?.precision ?? null) }, { label: 'Recall', color: 'var(--series-2)', values: series.map((x) => x.perClass?.defense?.recall ?? null) }]} />
            : <EpochChart title="Balón" testId="chart-ball" epochs={charts.epochs} yMax={1} format={(v) => v.toFixed(2)}
                series={[{ label: 'Precisión', color: 'var(--series-1)', values: charts.ballP }, { label: 'Recall', color: 'var(--series-2)', values: charts.ballR }]} />}
        </div>
        {series.length > 0 && (
          <details className="train-table">
            <summary>Ver tabla por época</summary>
            <div className="table-wrap">
              <table className="table table-compact">
                <thead><tr><th>Época</th><th>Pérdida ent.</th><th>Pérdida val.</th><th>Precisión</th><th>Recall</th><th>mAP50</th><th>mAP50-95</th><th>Balón P</th><th>Balón R</th><th>Tiempo</th></tr></thead>
                <tbody>{series.map((s, i) => (
                  <tr key={s.epoch}><td className="num">{s.epoch}</td><td className="num">{fmtN(charts.trainLoss[i])}</td><td className="num">{fmtN(charts.valLoss[i])}</td>
                    <td className="num">{fmt3(s.precision)}</td><td className="num">{fmt3(s.recall)}</td><td className="num">{fmt3(s.map50)}</td><td className="num">{fmt3(s.map)}</td>
                    <td className="num">{fmt3(s.ball?.precision)}</td><td className="num">{fmt3(s.ball?.recall)}</td><td className="num">{Math.round(s.epochTime)} s</td></tr>
                ))}</tbody>
              </table>
            </div>
          </details>
        )}
        <details className="vision-log" onToggle={(e) => setLogOpen((e.target as HTMLDetailsElement).open)}>
          <summary>Registro</summary>
          <pre>{log.data ?? 'Cargando…'}</pre>
        </details>
      </div>
    </section>
  );
}

const gb = (mb: number | null | undefined) => (mb == null ? '—' : `${(mb / 1024).toFixed(1)} GB`);

/** What nvidia-smi saw before starting and while training, and the real time of the first epoch. */
function GpuLine({ job }: { job: Job }) {
  const pr = job.progress ?? {};
  const chk = pr.gpuCheck;
  const now: GpuNow | undefined = pr.gpu;
  if (!chk && !now && !pr.firstEpochS) return null;
  return (
    <div className="gpu-line" data-testid="train-gpu">
      {chk?.nvidiaSmi && <span>nvidia-smi: <b>{chk.nvidiaSmi.name}</b> · controlador {chk.nvidiaSmi.driver} · {gb(chk.nvidiaSmi.memTotalMb)} · PyTorch {chk.torchCuda ? 'usa la GPU' : 'NO usa la GPU'}</span>}
      {now && isActive(job) && <span>Ahora: GPU al <b className="num">{now.utilPct ?? '—'} %</b> · {gb(now.memUsedMb)} de {gb(now.memTotalMb)}</span>}
      {pr.firstEpochS != null && <span data-testid="train-first-epoch">Primera época: <b className="num">{fmtEta(pr.firstEpochS)}</b> · total estimado: <b className="num">{fmtEta(pr.estimatedTotalS)}</b></span>}
    </div>
  );
}

const sum = (o: Record<string, number> | undefined) => (o && Object.keys(o).length ? Object.values(o).reduce((a, b) => a + b, 0) : null);
const fmtN = (v: number | null | undefined) => (v == null ? '—' : v.toFixed(3));

function chartData(series: EpochPoint[]) {
  return {
    epochs: series.map((s) => s.epoch),
    trainLoss: series.map((s) => sum(s.loss)),
    valLoss: series.map((s) => sum(s.valLoss)),
    map50: series.map((s) => s.map50),
    map: series.map((s) => s.map),
    ballP: series.map((s) => s.ball?.precision ?? null),
    ballR: series.map((s) => s.ball?.recall ?? null),
  };
}
