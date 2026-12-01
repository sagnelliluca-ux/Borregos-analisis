import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { summarizeActions, type AnalysisAction, type VideoTiming } from '@volleyscope/domain';
import { errorText } from '../../lib/api';
import { fmtMs, type Clip, type ExportJob, type Playlist, type PlaylistItem, type VideoInfo, videoApi } from '../../lib/video/api';
import { ErrorAlert, Field, Modal } from '../ui';

type VApi = ReturnType<typeof videoApi>;
export interface Segment { key: string; videoId: string; matchId: string; startMs: number; endMs: number; title: string; sub?: string; actionId?: string; clipId?: string }

// ───────── Sync ─────────
export function SyncPanel({ vapi, video, actions, selected, currentMs, canEdit, onSeek, onChanged, onTiming }: {
  vapi: VApi; video: VideoInfo | null; actions: AnalysisAction[]; selected: AnalysisAction | null; currentMs: number; canEdit: boolean;
  onSeek: (ms: number) => void; onChanged: () => void; onTiming: () => void;
}) {
  const [err, setErr] = useState<unknown>(null);
  const run = async (f: () => Promise<unknown>) => { setErr(null); try { await f(); onChanged(); } catch (e) { setErr(e); } };
  if (!video) return <div className="empty"><b>Sin video activo</b>Elige un video del partido para sincronizarlo.</div>;
  const byId = new Map(actions.map((a) => [a.id, a]));
  const points = [...video.syncPoints].sort((a, b) => a.mediaMs - b.mediaMs);
  const synced = actions.filter((a) => a.matchId === video.matchId && a.media?.videoId === video.id).length;
  const total = actions.filter((a) => a.matchId === video.matchId).length;
  const canPin = selected && selected.matchId === video.matchId;
  return (
    <div className="stack">
      <ErrorAlert error={err} />
      <div className="sync-summary">
        <div><span className="stat-label">Acciones ubicadas en este video</span><b className="num" data-testid="synced-count">{synced} / {total}</b></div>
        <div><span className="stat-label">Origen</span><b>{video.originMs != null ? `Grabación (${new Date(video.originMs).toLocaleTimeString('es-MX')})` : points.length ? 'Puntos de sincronización' : 'Sin sincronizar'}</b></div>
        <div><span className="stat-label">Desfase</span><b className="num">{video.offsetMs >= 0 ? '+' : ''}{(video.offsetMs / 1000).toFixed(1)} s</b></div>
      </div>
      {canEdit && (
        <>
          <div className="alert alert-info" style={{ margin: 0 }}>
            Selecciona una acción (lista o línea de tiempo), lleva el video al instante exacto en que ocurre y pulsa <b>Anclar</b>.
            Con un ancla por set la precisión se mantiene aunque la cámara se haya pausado.
          </div>
          <div className="row-wrap">
            <button className="btn btn-primary" disabled={!canPin} data-testid="pin-sync"
              onClick={() => run(() => vapi.setSync(video.id, selected!.id, currentMs))}>
              Anclar {selected ? `${selected.skillLabel} ${selected.jerseyNumber != null ? `#${selected.jerseyNumber}` : ''} · S${selected.setNumber}` : 'acción'} a {fmtMs(currentMs, true)}
            </button>
            <button className="btn" onClick={onTiming}>Retrasos y márgenes…</button>
          </div>
          <div className="row-wrap">
            <span className="dim" style={{ fontSize: 13 }}>Ajuste fino de todo el video:</span>
            {[-1000, -200, 200, 1000].map((d) => (
              <button key={d} className="btn btn-sm" onClick={() => run(() => vapi.updateVideo(video.id, { offsetMs: video.offsetMs + d }))}>{d > 0 ? '+' : '−'}{Math.abs(d) / 1000} s</button>
            ))}
            {video.offsetMs !== 0 && <button className="btn btn-sm btn-ghost" onClick={() => run(() => vapi.updateVideo(video.id, { offsetMs: 0 }))}>Restablecer</button>}
          </div>
        </>
      )}
      <div>
        <h3 className="h3">Anclas ({points.length})</h3>
        {!points.length ? <p className="faint" style={{ fontSize: 13 }}>Todavía no hay anclas en este video.</p> : (
          <table className="table table-compact">
            <thead><tr><th>Video</th><th>Acción</th><th /></tr></thead>
            <tbody>
              {points.map((p) => {
                const a = byId.get(p.opId);
                return (
                  <tr key={p.opId}>
                    <td><button className="link num" onClick={() => onSeek(p.mediaMs)}>{fmtMs(p.mediaMs, true)}</button></td>
                    <td>{a ? `Set ${a.setNumber} · ${a.teamShort} ${a.jerseyNumber != null ? `#${a.jerseyNumber} ` : ''}${a.skillLabel} ${a.evaluationLabel}` : 'Evento del partido'}</td>
                    <td className="right">{canEdit && <button className="btn btn-sm btn-ghost" onClick={() => run(() => vapi.clearSync(video.id, p.opId))}>Quitar</button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

const SKILLS: [string, string][] = [['serve', 'Saque'], ['reception', 'Recepción'], ['set', 'Colocación'], ['attack', 'Ataque'], ['block', 'Bloqueo'], ['dig', 'Defensa'], ['freeball', 'Free ball'], ['fault', 'Error']];

export function TimingModal({ vapi, timing, onClose }: { vapi: VApi; timing: VideoTiming; onClose: () => void }) {
  const qc = useQueryClient();
  const [t, setT] = useState<VideoTiming>(timing);
  const save = useMutation({ mutationFn: () => vapi.saveSettings(t), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['analysis-settings'] }); onClose(); } });
  const sec = (ms: number | undefined) => ((ms ?? 0) / 1000).toString();
  const upd = (k: 'delayMs' | 'preRollMs' | 'postRollMs', skill: string, v: string) => setT({ ...t, [k]: { ...t[k], [skill]: Math.round(Math.max(0, Number(v) || 0) * 1000) } });
  return (
    <Modal title="Retrasos y márgenes de clip" onClose={onClose}>
      <p className="dim" style={{ fontSize: 13, marginTop: 0 }}>
        <b>Retraso</b>: tiempo típico entre la acción real y el momento en que el scout la registra. <b>Antes/Después</b>: video que se incluye alrededor de cada acción al reproducirla.
      </p>
      <table className="table table-compact">
        <thead><tr><th>Fundamento</th><th>Retraso (s)</th><th>Antes (s)</th><th>Después (s)</th></tr></thead>
        <tbody>
          {SKILLS.map(([k, label]) => (
            <tr key={k}>
              <td>{label}</td>
              {(['delayMs', 'preRollMs', 'postRollMs'] as const).map((f) => (
                <td key={f}><input className="input input-sm" type="number" step="0.5" min="0" max="60" aria-label={`${label} ${f}`}
                  value={sec(t[f][k] ?? (f === 'delayMs' ? t.defaultDelayMs : f === 'preRollMs' ? t.defaultPreRollMs : t.defaultPostRollMs))}
                  onChange={(e) => upd(f, k, e.target.value)} style={{ width: 76 }} /></td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <ErrorAlert error={save.error} />
      <div className="form-actions"><button className="btn" onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>Guardar</button></div>
    </Modal>
  );
}

// ───────── Clips ─────────
export function ClipModal({ vapi, video, inMs, outMs, action, onClose, onSaved }: {
  vapi: VApi; video: VideoInfo; inMs: number; outMs: number; action: AnalysisAction | null; onClose: () => void; onSaved: (c: Clip) => void;
}) {
  const suggested = action ? `${action.teamShort} ${action.jerseyNumber != null ? `#${action.jerseyNumber} ` : ''}${action.skillLabel} · ${action.evaluationLabel} · Set ${action.setNumber}` : `Clip ${fmtMs(inMs)}`;
  const [title, setTitle] = useState(suggested);
  const [tags, setTags] = useState('');
  const [notes, setNotes] = useState('');
  const [start, setStart] = useState(inMs);
  const [end, setEnd] = useState(outMs);
  const save = useMutation({
    mutationFn: () => vapi.createClip({
      videoId: video.id, startMs: Math.round(start), endMs: Math.round(end), title, tags: tags.split(',').map((x) => x.trim()).filter(Boolean),
      notes: notes || null, opId: action?.id ?? null, playerId: action?.playerId ?? null, skill: action?.skill ?? null,
    }),
    onSuccess: (r) => onSaved(r.clip),
  });
  return (
    <Modal title="Nuevo clip" onClose={onClose}>
      <p className="dim" style={{ fontSize: 13, marginTop: 0 }}>El clip es una referencia al video original: no se duplica ningún archivo.</p>
      <div className="form-grid">
        <Field label="Título"><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} autoFocus /></Field>
        <Field label="Inicio (s)"><input className="input" type="number" step="0.1" value={(start / 1000).toFixed(1)} onChange={(e) => setStart(Math.max(0, Number(e.target.value) * 1000))} /></Field>
        <Field label="Fin (s)"><input className="input" type="number" step="0.1" value={(end / 1000).toFixed(1)} onChange={(e) => setEnd(Math.min(video.durationMs ?? Infinity, Number(e.target.value) * 1000))} /></Field>
        <Field label="Etiquetas (separadas por coma)"><input className="input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="rotación 4, bloqueo doble" /></Field>
        <Field label="Notas"><textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      </div>
      {end <= start && <div className="alert alert-warning">El final debe ser posterior al inicio.</div>}
      <ErrorAlert error={save.error} />
      <div className="form-actions"><button className="btn" onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={save.isPending || !title.trim() || end <= start} onClick={() => save.mutate()}>Guardar clip</button></div>
    </Modal>
  );
}

export function ClipsPanel({ vapi, clips, videos, canEdit, playing, onPlay, onPlayAll, onChanged }: {
  vapi: VApi; clips: Clip[]; videos: Map<string, VideoInfo>; canEdit: boolean; playing: string | null;
  onPlay: (c: Clip) => void; onPlayAll: (cs: Clip[]) => void; onChanged: () => void;
}) {
  const [q, setQ] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const shown = clips.filter((c) => videos.has(c.videoId) && (!q || `${c.title} ${c.tags.join(' ')} ${c.notes ?? ''}`.toLowerCase().includes(q.toLowerCase())));
  return (
    <div className="stack">
      <div className="row-wrap">
        <input className="input input-sm" style={{ flex: 1, minWidth: 160 }} placeholder="Buscar por título o etiqueta" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar clips" />
        <button className="btn btn-sm btn-primary" disabled={!shown.length} onClick={() => onPlayAll(shown)}>Reproducir {shown.length}</button>
      </div>
      <ErrorAlert error={err} />
      {!shown.length ? <div className="empty"><b>Sin clips</b>Marca entrada (I) y salida (O) en el video, o crea un clip desde una acción.</div> : (
        <div className="rlist">
          {shown.map((c) => (
            <div key={c.id} className={`ritem ${playing === c.id ? 'is-playing' : ''}`}>
              <button className="ritem-main" onClick={() => onPlay(c)}>
                <b>{c.title}</b>
                <span className="faint num">{videos.get(c.videoId)?.label} · {fmtMs(c.startMs)}–{fmtMs(c.endMs)} ({((c.endMs - c.startMs) / 1000).toFixed(1)} s)</span>
                {c.tags.length > 0 && <span className="tags">{c.tags.map((t) => <span key={t} className="badge">{t}</span>)}</span>}
              </button>
              {canEdit && <button className="btn btn-sm btn-ghost" aria-label={`Eliminar clip ${c.title}`} onClick={async () => { if (!confirm(`¿Eliminar el clip “${c.title}”?`)) return; try { await vapi.deleteClip(c.id); onChanged(); } catch (e) { setErr(e); } }}>Eliminar</button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ───────── Playlists ─────────
export function resolveItems(items: PlaylistItem[], actionById: Map<string, AnalysisAction>, clipById: Map<string, Clip>, toSegment: (a: AnalysisAction) => Segment | null, videos: Map<string, VideoInfo>) {
  const segs: Segment[] = [];
  let missing = 0;
  items.forEach((it, i) => {
    if (it.kind === 'action') {
      const a = actionById.get(it.opId);
      const s = a ? toSegment(a) : null;
      if (s) segs.push({ ...s, key: `${i}:${s.key}` }); else missing++;
    } else {
      const c = clipById.get(it.clipId);
      if (c && videos.has(c.videoId)) segs.push({ key: `${i}:${c.id}`, videoId: c.videoId, matchId: c.matchId, startMs: c.startMs, endMs: c.endMs, title: c.title, clipId: c.id });
      else missing++;
    }
  });
  return { segs, missing };
}

export function PlaylistsPanel({ vapi, playlists, resolve, canEdit, ffmpeg, onPlay, onChanged }: {
  vapi: VApi; playlists: Playlist[]; resolve: (p: Playlist) => { segs: Segment[]; missing: number }; canEdit: boolean; ffmpeg: boolean;
  onPlay: (p: Playlist, segs: Segment[]) => void; onChanged: () => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const run = async (f: () => Promise<unknown>) => { setErr(null); try { await f(); onChanged(); } catch (e) { setErr(e); } };
  if (!playlists.length) return <div className="empty"><b>Sin listas</b>Guarda los resultados de una búsqueda o una selección como lista de reproducción.</div>;
  return (
    <div className="stack">
      <ErrorAlert error={err} />
      {playlists.map((p) => {
        const { segs, missing } = resolve(p);
        const isOpen = open === p.id;
        return (
          <div key={p.id} className="plist">
            <div className="plist-head">
              <button className="ritem-main" onClick={() => setOpen(isOpen ? null : p.id)} aria-expanded={isOpen}>
                <b>{p.name}</b>
                <span className="faint">{p.items.length} elementos{missing ? ` · ${missing} sin video en esta vista` : ''}{p.description ? ` · ${p.description}` : ''}</span>
              </button>
              <button className="btn btn-sm btn-primary" disabled={!segs.length} onClick={() => onPlay(p, segs)}>Reproducir</button>
              <ExportButton vapi={vapi} title={p.name} segs={segs} disabled={!ffmpeg} />
            </div>
            {isOpen && (
              <ol className="plist-items">
                {p.items.map((it, i) => {
                  const s = segs.find((x) => x.key.startsWith(`${i}:`));
                  return (
                    <li key={i}>
                      <span style={{ flex: 1 }}>{s ? s.title : <span className="faint">Elemento sin video disponible</span>}{s && <span className="faint num"> · {fmtMs(s.startMs)}</span>}</span>
                      {canEdit && <>
                        <button className="btn btn-sm btn-ghost" disabled={i === 0} aria-label="Subir" onClick={() => { const it2 = [...p.items]; [it2[i - 1], it2[i]] = [it2[i]!, it2[i - 1]!]; void run(() => vapi.updatePlaylist(p.id, { items: it2 })); }}>↑</button>
                        <button className="btn btn-sm btn-ghost" disabled={i === p.items.length - 1} aria-label="Bajar" onClick={() => { const it2 = [...p.items]; [it2[i + 1], it2[i]] = [it2[i]!, it2[i + 1]!]; void run(() => vapi.updatePlaylist(p.id, { items: it2 })); }}>↓</button>
                        <button className="btn btn-sm btn-ghost" aria-label="Quitar de la lista" onClick={() => run(() => vapi.updatePlaylist(p.id, { items: p.items.filter((_, j) => j !== i) }))}>Quitar</button>
                      </>}
                    </li>
                  );
                })}
              </ol>
            )}
            {isOpen && canEdit && <div className="row-wrap" style={{ padding: '0 12px 12px' }}>
              <button className="btn btn-sm btn-danger" onClick={() => { if (confirm(`¿Eliminar la lista “${p.name}”? Los videos y clips no se borran.`)) void run(() => vapi.deletePlaylist(p.id)); }}>Eliminar lista</button>
            </div>}
          </div>
        );
      })}
    </div>
  );
}

export function SavePlaylistModal({ vapi, items, defaultName, onClose, onSaved, playlists }: {
  vapi: VApi; items: PlaylistItem[]; defaultName: string; onClose: () => void; onSaved: () => void; playlists: Playlist[];
}) {
  const [name, setName] = useState(defaultName);
  const [target, setTarget] = useState<string>('new');
  const save = useMutation({
    mutationFn: async () => {
      if (target === 'new') return vapi.createPlaylist({ name, items });
      const p = playlists.find((x) => x.id === target)!;
      return vapi.updatePlaylist(p.id, { items: [...p.items, ...items] });
    },
    onSuccess: onSaved,
  });
  return (
    <Modal title="Guardar en lista de reproducción" onClose={onClose}>
      <p className="dim" style={{ marginTop: 0, fontSize: 13 }}>{items.length} acciones. La lista guarda referencias: si corriges la sincronización, la lista lo refleja.</p>
      <div className="form-grid">
        <Field label="Destino">
          <select className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="new">Nueva lista</option>
            {playlists.map((p) => <option key={p.id} value={p.id}>Añadir a “{p.name}”</option>)}
          </select>
        </Field>
        {target === 'new' && <Field label="Nombre"><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus /></Field>}
      </div>
      <ErrorAlert error={save.error} />
      <div className="form-actions"><button className="btn" onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={save.isPending || (target === 'new' && !name.trim())} onClick={() => save.mutate()}>Guardar</button></div>
    </Modal>
  );
}

// ───────── Export ─────────
export function ExportButton({ vapi, title, segs, disabled }: { vapi: VApi; title: string; segs: Segment[]; disabled?: boolean }) {
  const [job, setJob] = useState<ExportJob | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!job || job.status === 'done' || job.status === 'error') return;
    const t = setInterval(async () => { try { setJob((await vapi.exportJob(job.id)).export); } catch (e) { setErr(errorText(e)); } }, 1000);
    return () => clearInterval(t);
  }, [job, vapi]);
  const start = async () => {
    setErr(null);
    try { setJob((await vapi.createExport(title, segs.slice(0, 200).map((s) => ({ videoId: s.videoId, startMs: Math.round(s.startMs), endMs: Math.round(s.endMs), label: s.title })))).export); }
    catch (e) { setErr(errorText(e)); }
  };
  if (job?.status === 'done') return <a className="btn btn-sm btn-tinted" href={vapi.exportFileUrl(job.id)} download data-testid="export-download">Descargar MP4</a>;
  if (job && job.status !== 'error') return <span className="btn btn-sm" aria-live="polite" data-testid="export-progress">Exportando {Math.round(job.progress * 100)}%</span>;
  return (
    <>
      <button className="btn btn-sm" disabled={disabled || !segs.length} onClick={start} title={disabled ? 'La exportación necesita FFmpeg en el servidor' : 'Unir todos los clips en un MP4'}>Exportar</button>
      {(err || job?.error) && <span className="faint" role="alert" style={{ color: 'var(--danger)', fontSize: 12 }}>{err ?? job?.error}</span>}
    </>
  );
}

// ───────── Player comparison ─────────
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '—');
export function ComparePanel({ actions, playerIds, onShowVideos }: { actions: AnalysisAction[]; playerIds: string[]; onShowVideos: (playerId: string) => void }) {
  const players = useMemo(() => playerIds.map((id) => {
    const mine = actions.filter((a) => a.playerId === id);
    const first = mine[0];
    return { id, name: first?.playerName ?? '—', jersey: first?.jerseyNumber ?? null, team: first?.teamShort ?? '', n: mine.length, withVideo: mine.filter((a) => a.media).length, s: summarizeActions(mine) };
  }), [actions, playerIds]);
  if (players.length < 1) return <div className="empty"><b>Elige jugadores</b>Selecciona dos o más jugadores en el filtro “Jugadores” para compararlos con los demás filtros aplicados.</div>;
  const rows: [string, (s: (typeof players)[number]['s']) => string][] = [
    ['Saques', (s) => String(s.serve.att)], ['Aces', (s) => String(s.serve.ace)], ['Errores de saque', (s) => String(s.serve.err)],
    ['Recepciones', (s) => String(s.reception.att)], ['Recepción perfecta', (s) => pct(s.reception.perfect, s.reception.att)], ['Recepción positiva', (s) => pct(s.reception.positive, s.reception.att)], ['Errores de recepción', (s) => String(s.reception.err)],
    ['Ataques', (s) => String(s.attack.att)], ['Puntos de ataque', (s) => String(s.attack.kill)], ['Errores de ataque', (s) => String(s.attack.err)], ['Bloqueados', (s) => String(s.attack.blocked)],
    ['Eficacia de ataque', (s) => (s.attack.att ? `${Math.round(((s.attack.kill - s.attack.err - s.attack.blocked) / s.attack.att) * 100)}%` : '—')],
    ['Puntos de bloqueo', (s) => String(s.block.point)], ['Defensas', (s) => String(s.dig.att)], ['Defensa positiva', (s) => pct(s.dig.positive, s.dig.att)],
  ];
  return (
    <div className="table-wrap">
      <table className="table table-compact" data-testid="compare-table">
        <thead><tr><th>Indicador</th>{players.map((p) => <th key={p.id} className="right">{p.jersey != null ? `#${p.jersey} ` : ''}{p.name}<div className="faint" style={{ fontWeight: 400 }}>{p.team}</div></th>)}</tr></thead>
        <tbody>
          <tr><td>Acciones (con video)</td>{players.map((p) => <td key={p.id} className="right num">{p.n} ({p.withVideo})</td>)}</tr>
          {rows.map(([label, f]) => <tr key={label}><td>{label}</td>{players.map((p) => <td key={p.id} className="right num">{f(p.s)}</td>)}</tr>)}
          <tr><td /> {players.map((p) => <td key={p.id} className="right"><button className="btn btn-sm" onClick={() => onShowVideos(p.id)}>Ver videos</button></td>)}</tr>
        </tbody>
      </table>
    </div>
  );
}

/** Devices joined with a code can read clips; lists and exports are for staff accounts. */
export function useClipsAndPlaylists(vapi: VApi, staff = true) {
  const clips = useQuery({ queryKey: ['clips'], queryFn: () => vapi.clips() });
  const playlists = useQuery({ queryKey: ['playlists'], queryFn: () => vapi.playlists(), enabled: staff });
  const caps = useQuery({ queryKey: ['export-caps'], queryFn: () => vapi.capabilities(), enabled: staff });
  return { clips: clips.data?.clips ?? [], playlists: playlists.data?.playlists ?? [], ffmpeg: !!caps.data?.ffmpeg, refetch: () => { void clips.refetch(); void playlists.refetch(); } };
}
