import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Field, Modal, RowMenu, Segmented } from '../ui';
import { videoApi } from '../../lib/video/api';
import { fmtClock, STATUS_LABEL, upload, visionApi, type FrameStatus, type TrainVideo } from '../../lib/vision';
import { JobLine, Progress, useJobWatch, VisionAlert } from './common';

type StatusFilter = 'all' | FrameStatus;
const PAGE = 240;

/** Training videos, frame extraction and the frame grid (entry point of the label editor). */
export function FramesPanel({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const videos = useQuery({ queryKey: ['vision-videos'], queryFn: visionApi.videos });
  const [video, setVideo] = useState<string>('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const frames = useQuery({ queryKey: ['vision-frames'], queryFn: () => visionApi.frames() });
  const st = useQuery({ queryKey: ['vision-status'], queryFn: visionApi.status });
  const tobio = !!st.data?.base.find((b) => b.key === 'ball')?.present;
  const [preSource, setPreSource] = useState<'auto' | 'tobio'>('auto');
  const [err, setErr] = useState<unknown>(null);
  const [extractFor, setExtractFor] = useState<TrainVideo | null>(null);
  const [fromLib, setFromLib] = useState(false);
  const [uploading, setUploading] = useState<number | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [preJob, setPreJob] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const fileRef = useRef<HTMLInputElement>(null);
  const job = useJobWatch(jobId, [['vision-frames'], ['vision-videos']]);
  const pre = useJobWatch(preJob, [['vision-frames']]);

  const all = frames.data?.frames ?? [];
  const inVideo = video ? all.filter((f) => f.videoId === video) : all;
  const list = status === 'all' ? inVideo : inVideo.filter((f) => f.status === status);
  const count = (s: FrameStatus) => inVideo.filter((f) => f.status === s).length;
  const vById = useMemo(() => new Map((videos.data?.videos ?? []).map((v) => [v.id, v])), [videos.data]);
  const editorUrl = (id: string) => `/vision/label/${id}?${new URLSearchParams({ ...(video ? { video } : {}), ...(status !== 'all' ? { status } : {}) })}`;
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['vision-videos'] }); void qc.invalidateQueries({ queryKey: ['vision-frames'] }); void qc.invalidateQueries({ queryKey: ['vision-status'] }); };

  const onUpload = async (file: File) => {
    setErr(null); setUploading(0);
    const fd = new FormData();
    fd.append('label', file.name.replace(/\.[^.]+$/, ''));
    fd.append('file', file);
    try { const r = await upload<{ video: TrainVideo }>('/videos', fd, setUploading); setVideo(r.video.id); refresh(); setExtractFor(r.video); }
    catch (e) { setErr(e); } finally { setUploading(null); if (fileRef.current) fileRef.current.value = ''; }
  };
  const del = async (v: TrainVideo) => {
    if (!confirm(`¿Quitar «${v.label}» y sus ${v.frames} fotogramas con sus etiquetas?${v.linked ? '\nEl video de la Videoteca no se borra.' : ''}`)) return;
    try { await visionApi.deleteVideo(v.id, true); if (video === v.id) setVideo(''); refresh(); } catch (e) { setErr(e); }
  };
  const openNext = () => {
    const first = list.find((f) => f.status !== 'reviewed') ?? list[0];
    if (first) navigate(editorUrl(first.id));
  };
  const deleteShown = async () => {
    if (!confirm(`¿Borrar los ${list.length} fotogramas mostrados y sus etiquetas?`)) return;
    try { await visionApi.deleteFrames(list.map((f) => f.id)); refresh(); } catch (e) { setErr(e); }
  };

  return (
    <div className="stack">
      <VisionAlert error={err ?? videos.error ?? frames.error} />
      <section className="panel">
        <div className="panel-head"><h2>Videos de entrenamiento</h2><div className="spacer" />
          {canEdit && <>
            <button className="btn btn-sm" onClick={() => setFromLib(true)}>Desde la Videoteca</button>
            <button className="btn btn-sm btn-primary" disabled={uploading != null} onClick={() => fileRef.current?.click()} data-testid="upload-train-video">Subir video</button>
            <input ref={fileRef} type="file" accept="video/*" hidden onChange={(e) => e.target.files?.[0] && onUpload(e.target.files[0])} data-testid="train-video-file" />
          </>}
        </div>
        {uploading != null && <div className="panel-body"><Progress value={uploading} label="Subiendo video" /><div className="faint">Subiendo… {Math.round(uploading * 100)} %</div></div>}
        <JobLine job={job} onCancel={() => jobId && visionApi.cancel(jobId)} />
        {videos.isLoading ? <div className="skeleton" style={{ height: 80, margin: 16 }} /> : !videos.data?.videos.length ? (
          <div className="empty"><b>Aún no hay videos</b>Sube una grabación de cámara fija o elige un video de la Videoteca.</div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Video</th><th>Duración</th><th>Resolución</th><th className="num">Fotogramas</th><th /></tr></thead>
              <tbody>
                {videos.data.videos.map((v) => (
                  <tr key={v.id} data-testid="train-video-row">
                    <td><b>{v.label}</b> {v.linked ? <span className="badge">Videoteca</span> : null} {!v.available && <span className="badge badge-live">Archivo no encontrado</span>}</td>
                    <td className="num">{v.durationMs ? fmtClock(v.durationMs) : '—'}</td>
                    <td className="num">{v.width}×{v.height}{v.fps ? ` · ${Math.round(v.fps)} fps` : ''}</td>
                    <td className="num">{v.frames}</td>
                    <td className="row-actions">
                      {canEdit && <button className="btn btn-sm btn-tinted" disabled={!v.available} onClick={() => setExtractFor(v)} data-testid="extract-open">Extraer fotogramas</button>}
                      {canEdit && <RowMenu label="Más acciones" items={[{ label: 'Quitar', danger: true, onClick: () => del(v) }]} />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-head frames-head">
          <h2>Fotogramas</h2>
          <select className="input input-sm" style={{ maxWidth: 220 }} value={video} onChange={(e) => { setVideo(e.target.value); setShown(PAGE); }} aria-label="Video">
            <option value="">Todos los videos</option>
            {(videos.data?.videos ?? []).map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
          </select>
          <Segmented label="Estado" value={status} onChange={(s) => { setStatus(s); setShown(PAGE); }} options={[
            { value: 'all', label: `Todos ${inVideo.length}` }, { value: 'new', label: `Sin etiquetar ${count('new')}` },
            { value: 'prelabeled', label: `Pre-etiquetados ${count('prelabeled')}` }, { value: 'reviewed', label: `Revisados ${count('reviewed')}` }]} />
          <div className="spacer" />
          {canEdit && st.data?.active && tobio && (
            <select className="input input-sm" style={{ width: 'auto' }} value={preSource} onChange={(e) => setPreSource(e.target.value as 'auto' | 'tobio')} aria-label="Modelo para pre-etiquetar">
              <option value="auto">con {st.data.active.id}</option>
              <option value="tobio">con Tobio</option>
            </select>
          )}
          {canEdit && <button className="btn btn-sm" disabled={!inVideo.some((f) => f.status === 'new') || (!!pre && pre.status === 'running')} data-testid="prelabel"
            title={!st.data?.active && !tobio ? 'Descarga los modelos base de Tobio en «Módulo» o entrena una versión' : undefined}
            onClick={async () => { setErr(null); try { setPreJob((await visionApi.prelabel({ ids: inVideo.filter((f) => f.status === 'new').map((f) => f.id), source: preSource })).job.id); } catch (e) { setErr(e); } }}>
            Pre-etiquetar sin etiquetar</button>}
          {canEdit && <button className="btn btn-sm btn-primary" disabled={!list.length} onClick={openNext} data-testid="open-editor">Etiquetar</button>}
          {canEdit && list.length > 0 && <RowMenu label="Más acciones" items={[
            { label: 'Rehacer las propuestas (pre-etiquetados sin revisar)', hidden: !inVideo.some((f) => f.status === 'prelabeled'), onClick: async () => {
              if (!confirm('Se reemplazan las cajas de los fotogramas pre-etiquetados que nadie ha revisado (también los cambios que no se guardaron como revisados). ¿Seguir?')) return;
              setErr(null);
              try { setPreJob((await visionApi.prelabel({ ids: inVideo.filter((f) => f.status !== 'reviewed').map((f) => f.id), overwrite: true, source: preSource })).job.id); } catch (e) { setErr(e); }
            } },
            { label: `Borrar los ${list.length} mostrados`, danger: true, onClick: deleteShown },
          ]} />}
        </div>
        <JobLine job={pre} onCancel={() => preJob && visionApi.cancel(preJob)} />
        {frames.isLoading ? <div className="skeleton" style={{ height: 160, margin: 16 }} /> : !list.length ? (
          <div className="empty"><b>{all.length ? 'Ningún fotograma con ese filtro' : 'Sin fotogramas'}</b>{all.length ? 'Cambia el video o el estado.' : 'Extrae fotogramas de un video para empezar a etiquetar.'}</div>
        ) : (
          <>
            <div className="frame-grid" data-testid="frame-grid">
              {list.slice(0, shown).map((f) => (
                <Link key={f.id} to={editorUrl(f.id)} className={`frame-card fs-${f.status}`} data-testid="frame-card">
                  <img src={visionApi.thumbUrl(f.id)} alt={`Fotograma en ${fmtClock(f.ms)}`} loading="lazy" />
                  <span className="frame-meta">
                    <span className="num">{fmtClock(f.ms)}</span>
                    <span className={`badge ${f.status === 'reviewed' ? 'badge-success' : f.status === 'prelabeled' ? 'badge-accent' : ''}`}>{STATUS_LABEL[f.status]}</span>
                    {f.status !== 'new' && <span className="faint">{f.boxes} {f.boxes === 1 ? 'caja' : 'cajas'}</span>}
                  </span>
                  {!video && <span className="frame-video faint">{vById.get(f.videoId)?.label}</span>}
                </Link>
              ))}
            </div>
            {list.length > shown && <div className="panel-body"><button className="btn btn-sm" onClick={() => setShown(shown + PAGE)}>Mostrar {Math.min(PAGE, list.length - shown)} más ({list.length - shown} restantes)</button></div>}
          </>
        )}
      </section>

      {extractFor && <ExtractModal video={extractFor} onClose={() => setExtractFor(null)} onStarted={(id) => { setJobId(id); setExtractFor(null); setVideo(extractFor.id); }} />}
      {fromLib && <LibraryModal onClose={() => setFromLib(false)} onAdded={(v) => { setFromLib(false); refresh(); setVideo(v.id); setExtractFor(v); }} />}
    </div>
  );
}

function ExtractModal({ video, onClose, onStarted }: { video: TrainVideo; onClose: () => void; onStarted: (jobId: string) => void }) {
  const [mode, setMode] = useState<'every' | 'scene'>('every');
  const fps = video.fps ?? 30;
  const [every, setEvery] = useState(Math.max(1, Math.round(fps)));
  const [sens, setSens] = useState(12);
  const [gap, setGap] = useState(1);
  const [max, setMax] = useState(300);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const parse = (s: string) => { const m = s.trim().match(/^(\d+)(?::(\d{1,2}))?$/); return m ? (m[2] != null ? Number(m[1]) * 60 + Number(m[2]) : Number(m[1])) * 1000 : null; };
  const startMs = parse(from) ?? 0;
  const endMs = parse(to);
  const span = Math.max(0, (endMs ?? video.durationMs ?? 0) - startMs);
  const estimate = mode === 'every' && video.durationMs ? Math.min(max, Math.floor((span / 1000) * fps / every)) : null;
  const submit = async () => {
    setErr(null);
    try { onStarted((await visionApi.extract(video.id, { mode, every, threshold: sens, minGapMs: Math.round(gap * 1000), maxFrames: max, startMs, endMs })).job.id); } catch (e) { setErr(e); }
  };
  return (
    <Modal title={`Extraer fotogramas · ${video.label}`} onClose={onClose}>
      <div className="stack">
        <VisionAlert error={err} />
        <Segmented label="Modo" value={mode} onChange={setMode} options={[{ value: 'every', label: 'Cada N fotogramas' }, { value: 'scene', label: 'Por cambio de escena' }]} />
        {mode === 'every' ? (
          <Field label={`Uno cada (a ${Math.round(fps)} fps, ${every} ≈ ${(every / fps).toFixed(1)} s)`}>
            <input className="input" type="number" min={1} value={every} onChange={(e) => setEvery(Math.max(1, Number(e.target.value) || 1))} data-testid="extract-every" />
          </Field>
        ) : (
          <div className="form-grid">
            <Field label={`Sensibilidad (${sens}: menos = más fotogramas)`}><input type="range" min={3} max={40} value={sens} onChange={(e) => setSens(Number(e.target.value))} /></Field>
            <Field label="Separación mínima (s)"><input className="input" type="number" min={0} step={0.5} value={gap} onChange={(e) => setGap(Math.max(0, Number(e.target.value) || 0))} /></Field>
          </div>
        )}
        <div className="form-grid">
          <Field label="Desde (m:ss, opcional)"><input className="input" placeholder="0:00" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Hasta (m:ss, opcional)"><input className="input" placeholder={video.durationMs ? fmtClock(video.durationMs) : ''} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label="Máximo de fotogramas"><input className="input" type="number" min={1} max={5000} value={max} onChange={(e) => setMax(Math.max(1, Math.min(5000, Number(e.target.value) || 1)))} /></Field>
        </div>
        <p className="faint">{estimate != null ? `Saldrán unos ${estimate} fotogramas.` : 'Con cámara fija, el cambio de escena guarda un fotograma cuando la jugada cambia de verdad.'} Los que ya existan en la misma posición no se repiten.</p>
        <div className="form-actions"><button className="btn" onClick={onClose}>Cancelar</button><button className="btn btn-primary" onClick={submit} data-testid="extract-start">Extraer</button></div>
      </div>
    </Modal>
  );
}

function LibraryModal({ onClose, onAdded }: { onClose: () => void; onAdded: (v: TrainVideo) => void }) {
  const vapi = useMemo(() => videoApi(), []);
  const lib = useQuery({ queryKey: ['videos'], queryFn: () => vapi.videos() });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const ready = (lib.data?.videos ?? []).filter((v) => v.status === 'ready' && v.source !== 'url');
  return (
    <Modal title="Elegir de la Videoteca" onClose={onClose}>
      <div className="stack">
        <p className="faint">El video no se copia: se usa el mismo archivo de la Videoteca.</p>
        <VisionAlert error={err ?? lib.error} />
        {lib.isLoading ? <div className="skeleton" style={{ height: 120 }} /> : !ready.length ? <div className="empty"><b>No hay videos listos</b>Sube o graba videos en la Videoteca.</div> : (
          <div className="rlist">
            {ready.map((v) => (
              <button key={v.id} className="ritem" disabled={!!busy} onClick={async () => { setBusy(v.id); setErr(null); try { onAdded((await visionApi.fromLibrary(v.id)).video); } catch (e) { setErr(e); } finally { setBusy(null); } }}>
                <span className="ritem-main"><b>{v.label}</b><span className="faint">{v.homeName ? `${v.homeName} – ${v.awayName}` : v.fileName}{v.durationMs ? ` · ${fmtClock(v.durationMs)}` : ''}</span></span>
                {busy === v.id && <span className="faint">Añadiendo…</span>}
              </button>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
