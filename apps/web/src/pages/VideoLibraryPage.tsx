import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useSeason } from '../lib/season';
import { fmtMs, readDuration, uploadChunks, videoApi, type VideoInfo } from '../lib/video/api';
import { ErrorAlert, Field, Modal, PageHeader, RowMenu, Segmented } from '../components/ui';
import { AnalysisCell, analyzeMany, useLibraryAnalyses, useVisionReady } from '../components/vision/LibraryVision';
import { VisionAlert } from '../components/vision/common';

interface MatchRow { id: string; scheduledAt: string; competition: string | null; status: string; homeName: string; awayName: string }
const SOURCE: Record<VideoInfo['source'], string> = { upload: 'Archivo', recording: 'Grabación en vivo', url: 'Enlace' };
const STATUS: Record<VideoInfo['status'], string> = { uploading: 'Subiendo', processing: 'Procesando', ready: 'Listo', error: 'Error' };
const fmtBytes = (n: number) => (n > 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${Math.max(0.1, n / 1e6).toFixed(1)} MB`);

/** Match video library: every source of every match, organised by season, with uploads and exports. */
export function VideoLibraryPage() {
  const vapi = useMemo(() => videoApi(), []);
  const { canEdit } = useAuth();
  const { seasons, season: working } = useSeason();
  const qc = useQueryClient();
  const videos = useQuery({ queryKey: ['videos'], queryFn: () => vapi.videos(), refetchInterval: (q) => (q.state.data?.videos.some((v) => v.status === 'processing') ? 2000 : false) });
  const exportsQ = useQuery({ queryKey: ['exports'], queryFn: () => vapi.exports(), refetchInterval: (q) => (q.state.data?.exports.some((e) => e.status === 'queued' || e.status === 'running') ? 1500 : false) });
  const clips = useQuery({ queryKey: ['clips'], queryFn: () => vapi.clips() });
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  // Starts on the working season selected at the top, and follows it when it changes («Todas» stays available).
  const [season, setSeason] = useState(working?.id ?? 'all');
  useEffect(() => { if (working) setSeason(working.id); }, [working?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [source, setSource] = useState<'all' | VideoInfo['source']>('all');
  const [err, setErr] = useState<unknown>(null);

  const list = (videos.data?.videos ?? []).filter((v) =>
    (season === 'all' || v.seasonId === season) && (source === 'all' || v.source === source)
    && (!q || `${v.homeName} ${v.awayName} ${v.competition ?? ''} ${v.label} ${v.fileName}`.toLowerCase().includes(q.toLowerCase())));
  const groups = useMemo(() => {
    const bySeason = new Map<string, Map<string, VideoInfo[]>>();
    for (const v of list) {
      const s = v.seasonId ?? 'none';
      if (!bySeason.has(s)) bySeason.set(s, new Map());
      const m = bySeason.get(s)!;
      if (!m.has(v.matchId)) m.set(v.matchId, []);
      m.get(v.matchId)!.push(v);
    }
    return [...bySeason.entries()];
  }, [list]);
  const clipCount = (videoId: string) => clips.data?.clips.filter((c) => c.videoId === videoId).length ?? 0;
  // Detection with the volleyball_analytics stack (Visión → Modelos): status per video, batch analysis.
  const visionReady = useVisionReady();
  const analyzable = (v: VideoInfo) => v.status === 'ready' && v.source !== 'url';
  const analyses = useLibraryAnalyses(list.filter(analyzable).map((v) => v.id), visionReady);
  const [picked, setPicked] = useState<string[]>([]);
  const [visionErr, setVisionErr] = useState<unknown>(null);
  const pickedVideos = list.filter((v) => picked.includes(v.id) && analyzable(v));
  const blocked = analyses.data && !analyses.data.stackReady ? `Falta descargar ${analyses.data.missing.join(' y ')} en Visión → Modelos` : null;
  const del = async (v: VideoInfo) => {
    if (!confirm(`¿Eliminar el video “${v.label}”? Las acciones registradas no se borran; sus clips sí.`)) return;
    setErr(null);
    try { await vapi.deleteVideo(v.id); void qc.invalidateQueries({ queryKey: ['videos'] }); void qc.invalidateQueries({ queryKey: ['clips'] }); void qc.invalidateQueries({ queryKey: ['analysis-data'] }); }
    catch (e) { setErr(e); }
  };
  const rename = async (v: VideoInfo) => {
    const label = prompt('Nombre del video', v.label)?.trim();
    if (!label || label === v.label) return;
    try { await vapi.updateVideo(v.id, { label }); void qc.invalidateQueries({ queryKey: ['videos'] }); } catch (e) { setErr(e); }
  };

  return (
    <div className="page">
      <PageHeader eyebrow="Video" title="Videoteca" subtitle="Videos de partidos por temporada. Cada partido admite varias fuentes (cámaras, grabaciones, enlaces)."
        actions={<>
          <Link className="btn" to="/analysis">Análisis de video</Link>
          {canEdit && <button className="btn btn-primary" onClick={() => setAdding(true)}>Añadir video</button>}
        </>} />
      <ErrorAlert error={err ?? videos.error} />
      <VisionAlert error={visionErr} />
      {visionReady && blocked && (
        <div className="alert alert-info" data-testid="stack-missing">Para analizar videos: {blocked.charAt(0).toLowerCase() + blocked.slice(1)}. <Link className="link" to="/vision/models">Ir a Modelos</Link></div>
      )}
      {visionReady && canEdit && pickedVideos.length > 0 && (
        <div className="panel batch-bar" data-testid="batch-bar">
          <span><b>{pickedVideos.length}</b> {pickedVideos.length === 1 ? 'video seleccionado' : 'videos seleccionados'}</span>
          <div className="spacer" />
          <button className="btn btn-sm btn-ghost" onClick={() => setPicked([])}>Quitar selección</button>
          <button className="btn btn-sm btn-primary" data-testid="analyze-selected" disabled={!!blocked} title={blocked ?? undefined} onClick={async () => {
            setVisionErr(null);
            try { await analyzeMany(pickedVideos.map((v) => ({ id: v.id, label: v.label }))); setPicked([]); void analyses.refetch(); } catch (e) { setVisionErr(e); }
          }}>Analizar seleccionados</button>
        </div>
      )}
      <div className="row-wrap" style={{ marginBottom: 16 }}>
        <input className="input" style={{ maxWidth: 280 }} placeholder="Buscar equipo, rival, competición…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar videos" />
        <select className="input" style={{ maxWidth: 200 }} value={season} onChange={(e) => setSeason(e.target.value)} aria-label="Temporada">
          <option value="all">Todas las temporadas</option>
          {seasons.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <Segmented label="Fuente" value={source} onChange={setSource} options={[{ value: 'all', label: 'Todas' }, { value: 'upload', label: 'Archivos' }, { value: 'recording', label: 'Grabaciones' }, { value: 'url', label: 'Enlaces' }]} />
      </div>

      {videos.isLoading ? <div className="skeleton" style={{ height: 200 }} /> : !groups.length ? (
        <div className="panel"><div className="empty"><b>{videos.data?.videos.length ? 'Ningún video coincide' : 'Aún no hay videos'}</b>{canEdit ? 'Sube la grabación de un partido o graba en vivo desde la pantalla del partido.' : 'El cuerpo técnico puede añadirlos.'}</div></div>
      ) : groups.map(([sid, matches]) => (
        <section key={sid} style={{ marginBottom: 24 }}>
          <h2 className="h2">{seasons.find((s) => s.id === sid)?.name ?? 'Sin temporada'}</h2>
          <div className="stack">
            {[...matches.values()].map((vs) => {
              const m = vs[0]!;
              return (
                <div key={m.matchId} className="panel">
                  <div className="panel-head">
                    <div>
                      <h3 style={{ margin: 0 }}>{m.homeName} vs {m.awayName}</h3>
                      <span className="faint" style={{ fontSize: 13 }}>{m.matchDate ? new Date(m.matchDate).toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' }) : ''}{m.competition ? ` · ${m.competition}` : ''}</span>
                    </div>
                    <span style={{ flex: 1 }} />
                    <Link className="btn btn-sm btn-primary" to={`/analysis?match=${m.matchId}`}>Analizar</Link>
                  </div>
                  <div className="table-wrap"><table className="table">
                    <thead><tr>{visionReady && canEdit && <th aria-label="Seleccionar" />}<th>Video</th><th>Fuente</th><th>Duración</th><th>Tamaño</th><th>Sincronía</th><th>Clips</th><th>Estado</th>{visionReady && <th>Detección</th>}<th /></tr></thead>
                    <tbody>
                      {vs.map((v) => (
                        <tr key={v.id} data-testid="video-row">
                          {visionReady && canEdit && <td>{analyzable(v) && <input type="checkbox" aria-label={`Seleccionar ${v.label}`} checked={picked.includes(v.id)}
                            onChange={(e) => setPicked(e.target.checked ? [...picked, v.id] : picked.filter((x) => x !== v.id))} />}</td>}
                          <td><b>{v.label}</b><div className="faint" style={{ fontSize: 12 }}>{v.fileName}</div></td>
                          <td>{SOURCE[v.source]}</td>
                          <td className="num">{v.durationMs ? fmtMs(v.durationMs) : '—'}</td>
                          <td className="num">{v.source === 'url' ? '—' : fmtBytes(v.sizeBytes)}</td>
                          <td>{v.originMs != null ? 'Automática' : v.syncPoints.length ? `${v.syncPoints.length} anclas` : <span className="badge badge-warning">Pendiente</span>}</td>
                          <td className="num">{clipCount(v.id)}</td>
                          <td><span className={`badge ${v.status === 'ready' ? 'badge-success' : v.status === 'error' ? '' : 'badge-warning'}`}>{STATUS[v.status]}</span></td>
                          {visionReady && <td><AnalysisCell videoId={v.id} label={v.label} status={analyses.data?.analyses[v.id]} analyzable={analyzable(v)} canEdit={canEdit} onError={setVisionErr} blocked={blocked} /></td>}
                          <td className="right" style={{ whiteSpace: 'nowrap' }}>
                            {v.status === 'ready' && <Link className="btn btn-sm" to={`/analysis?match=${v.matchId}&video=${v.id}`}>Ver</Link>}
                            {canEdit && <RowMenu label="Más acciones" items={[
                              { label: 'Renombrar', onClick: () => rename(v) },
                              { label: 'Eliminar', onClick: () => del(v), danger: true },
                            ]} />}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table></div>
                </div>
              );
            })}
          </div>
        </section>
      ))}

      <div className="panel">
        <div className="panel-head"><h2>Exportaciones</h2></div>
        {!exportsQ.data?.exports.length ? <div className="empty"><b>Sin exportaciones</b>Exporta una búsqueda o una lista desde Análisis de video para obtener un MP4.</div> : (
          <table className="table">
            <thead><tr><th>Título</th><th>Fecha</th><th>Tamaño</th><th>Estado</th><th /></tr></thead>
            <tbody>
              {exportsQ.data.exports.map((e) => (
                <tr key={e.id}>
                  <td>{e.title}</td>
                  <td className="num">{new Date(e.createdAt).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })}</td>
                  <td className="num">{e.sizeBytes ? fmtBytes(e.sizeBytes) : '—'}</td>
                  <td>{e.status === 'done' ? <span className="badge badge-success">Listo</span> : e.status === 'error' ? <span className="badge" title={e.error ?? ''}>Error</span> : <span className="badge badge-warning">{Math.round(e.progress * 100)}%</span>}</td>
                  <td className="right">
                    {e.status === 'done' && <a className="btn btn-sm" href={vapi.exportFileUrl(e.id)} download>Descargar</a>}
                    {canEdit && <button className="btn btn-sm btn-ghost" onClick={async () => { try { await vapi.deleteExport(e.id); void exportsQ.refetch(); } catch (x) { setErr(x); } }}>Eliminar</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {adding && <AddVideoModal onClose={() => setAdding(false)} onDone={() => { setAdding(false); void qc.invalidateQueries({ queryKey: ['videos'] }); void qc.invalidateQueries({ queryKey: ['analysis-data'] }); }} />}
    </div>
  );
}

export function AddVideoModal({ matchId, onClose, onDone }: { matchId?: string; onClose: () => void; onDone: () => void }) {
  const vapi = useMemo(() => videoApi(), []);
  const matches = useQuery({ queryKey: ['matches'], queryFn: () => api.get<{ matches: MatchRow[] }>('/matches'), enabled: !matchId });
  const [mode, setMode] = useState<'upload' | 'url'>('upload');
  const [mid, setMid] = useState(matchId ?? '');
  const [label, setLabel] = useState('Cámara principal');
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  const run = useMutation({
    mutationFn: async () => {
      if (mode === 'url') { await vapi.createVideo({ matchId: mid, label, source: 'url', url }); return; }
      if (!file) throw new Error('Elige un archivo');
      const duration = await readDuration(file);
      const { video } = await vapi.createVideo({ matchId: mid, label, source: 'upload', fileName: file.name, mime: file.type || undefined });
      abort.current = new AbortController();
      setProgress(0);
      await uploadChunks(video.id, file, (s, t) => setProgress(s / t), abort.current.signal);
      await vapi.finalize(video.id, duration);
    },
    onSuccess: onDone,
    onSettled: () => setProgress(null),
  });
  useEffect(() => { const first = matches.data?.matches[0]?.id; if (!mid && first) setMid(first); }, [matches.data, mid]);
  return (
    <Modal title="Añadir video" onClose={() => { abort.current?.abort(); onClose(); }}>
      <Segmented label="Tipo de fuente" value={mode} onChange={setMode} options={[{ value: 'upload', label: 'Subir archivo' }, { value: 'url', label: 'Enlace directo' }]} />
      <div className="form-grid" style={{ marginTop: 16 }}>
        {!matchId && (
          <Field label="Partido">
            <select className="input" value={mid} onChange={(e) => setMid(e.target.value)}>
              {matches.data?.matches.map((m) => <option key={m.id} value={m.id}>{new Date(m.scheduledAt).toLocaleDateString('es-MX')} · {m.homeName} vs {m.awayName}</option>)}
            </select>
          </Field>
        )}
        <Field label="Nombre de la fuente"><input className="input" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} /></Field>
        {mode === 'upload' ? (
          <Field label="Archivo de video (MP4, MOV, WebM)">
            <input className="input" type="file" accept="video/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} data-testid="video-file" />
          </Field>
        ) : (
          <Field label="Dirección del video (MP4/WebM accesible por el navegador)">
            <input className="input" type="url" placeholder="https://…/partido.mp4" value={url} onChange={(e) => setUrl(e.target.value)} />
          </Field>
        )}
      </div>
      {mode === 'upload' && <p className="faint" style={{ fontSize: 13 }}>La subida se hace por partes y se reanuda sola si la conexión se corta. Después podrás sincronizarlo con las acciones registradas.</p>}
      {progress != null && (
        <div style={{ margin: '12px 0' }} aria-live="polite">
          <div className="meter-track"><div className="meter-fill" style={{ width: `${progress * 100}%` }} /></div>
          <span className="num faint" style={{ fontSize: 13 }} data-testid="upload-progress">{Math.round(progress * 100)}%{file ? ` de ${fmtBytes(file.size)}` : ''}</span>
        </div>
      )}
      {run.error && <div className="alert alert-error">{errorText(run.error)}</div>}
      <div className="form-actions">
        <button className="btn" onClick={() => { abort.current?.abort(); onClose(); }}>{run.isPending ? 'Cancelar subida' : 'Cancelar'}</button>
        <button className="btn btn-primary" disabled={run.isPending || !mid || !label.trim() || (mode === 'upload' ? !file : !url)} onClick={() => run.mutate()}>
          {run.isPending ? 'Subiendo…' : mode === 'upload' ? 'Subir' : 'Añadir'}
        </button>
      </div>
    </Modal>
  );
}
