import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ServeMapPanel } from '../components/video/ServeMap';
import { Link, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { clipBounds, filterActions, type ActionFilters, type AnalysisAction } from '@volleyscope/domain';
import { useAuth } from '../lib/auth';
import { useSeason } from '../lib/season';
import { useAnalysis } from '../lib/video/useAnalysis';
import { fmtMs, type Clip, type PlaylistItem } from '../lib/video/api';
import { ErrorAlert, Segmented, Switch } from '../components/ui';
import { VideoPlayer, type PlayerHandle } from '../components/video/VideoPlayer';
import { Timeline } from '../components/video/Timeline';
import { Thumbnail } from '../components/video/Thumbnail';
import { CATEGORY_LABEL, COLLECTIONS, FilterPanel, filtersFromParams } from '../components/video/Filters';
import {
  ClipModal, ClipsPanel, ComparePanel, ExportButton, PlaylistsPanel, SavePlaylistModal, SyncPanel, TimingModal,
  resolveItems, useClipsAndPlaylists, type Segment,
} from '../components/video/panels';

type Tab = 'results' | 'serves' | 'clips' | 'playlists' | 'sync' | 'compare';
interface PlaySettings { gapMs: number; loop: boolean; speed: number; waitUser: boolean }

/** Staff workspace (all season matches). */
export function AnalysisPage() {
  const { season } = useSeason();
  const [params] = useSearchParams();
  const t = params.get('tab');
  return <AnalysisWorkspace seasonId={season?.id ?? null} initial={filtersFromParams(params)} initialVideo={params.get('video')} initialTab={t === 'serves' || t === 'compare' || t === 'clips' || t === 'playlists' || t === 'sync' ? t : 'results'} />;
}

/**
 * Video analysis workspace: search recorded actions with combinable filters, jump to the exact video
 * moment, play everything in sequence, sync, clip, build playlists, export and compare players.
 * With `device`, it runs on an iPad/phone joined by code: one match, read-only.
 */
export function AnalysisWorkspace({ seasonId, initial, initialVideo, initialTab = 'results', device }: {
  seasonId: string | null; initial: ActionFilters; initialVideo?: string | null; initialTab?: Tab; device?: { matchId: string; token: string };
}) {
  const { canEdit: staffEdit } = useAuth();
  const canEdit = !device && staffEdit;
  const qc = useQueryClient();
  const A = useAnalysis({ seasonId, matchIds: device ? [device.matchId] : undefined, token: device?.token ?? null });
  const lib = useClipsAndPlaylists(A.vapi, !device);
  const [filters, setFilters] = useState<ActionFilters>(initial);
  const [tab, setTab] = useState<Tab>(initialTab);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [focus, setFocus] = useState<string | null>(null);
  const [timelineAll, setTimelineAll] = useState(false);
  const [present, setPresent] = useState(false);
  const [modal, setModal] = useState<null | 'timing' | 'clip' | 'save-results' | 'save-selection'>(null);
  const [mark, setMark] = useState<{ in: number | null; out: number | null }>({ in: null, out: null });

  // ───────── Results ─────────
  const results = useMemo(() => filterActions(A.actions, filters), [A.actions, filters]);
  const byId = useMemo(() => new Map(A.actions.map((a) => [a.id, a])), [A.actions]);
  const clipById = useMemo(() => new Map(lib.clips.map((c) => [c.id, c])), [lib.clips]);
  const withVideo = results.filter((a) => a.media).length;
  const compareBase = useMemo(() => filterActions(A.actions, { ...filters, playerIds: [] }), [A.actions, filters]);

  // ───────── Player + playback engine ─────────
  const player = useRef<PlayerHandle>(null);
  const [active, setActive] = useState<string | null>(null);
  const activeRef = useRef<string | null>(null);
  activeRef.current = active;
  const loadedFor = useRef<string | null>(null);
  const pending = useRef<{ ms: number; play: boolean } | null>(null);
  const [curMs, setCurMs] = useState(0);
  const lastMs = useRef(0);
  const [durMs, setDurMs] = useState(0);
  const [queue, setQueue] = useState<Segment[]>([]);
  const [qi, setQi] = useState(-1);
  const [auto, setAuto] = useState(false);
  const [waiting, setWaiting] = useState<null | 'gap' | 'user'>(null);
  const [ps, setPs] = useState<PlaySettings>({ gapMs: 1000, loop: false, speed: 1, waitUser: false });
  const eng = useRef({ queue, qi, auto, ps });
  eng.current = { queue, qi, auto, ps };
  const timer = useRef<number | undefined>(undefined);
  const activeVideo = active ? A.videos.get(active) ?? null : null;

  // Default video: the requested one, else the first video of the first match that has one.
  useEffect(() => {
    if (active || !A.videos.size) return;
    const first = (initialVideo && A.videos.get(initialVideo)) || [...A.videos.values()].find((v) => !filters.matchIds?.length || filters.matchIds.includes(v.matchId)) || [...A.videos.values()][0];
    if (first) selectVideo(first.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [A.videos]);

  const selectVideo = useCallback((videoId: string) => {
    const v = A.videos.get(videoId);
    if (!v) return;
    loadedFor.current = null;
    setActive(videoId);
    // Resolve this match's actions against the chosen source (a match can have several cameras).
    A.setPreferred((p) => (p[v.matchId] === videoId ? p : { ...p, [v.matchId]: videoId }));
  }, [A]);

  const goTo = useCallback((videoId: string, ms: number, play: boolean) => {
    if (videoId === activeRef.current && loadedFor.current === videoId && player.current) {
      player.current.seek(ms);
      if (play) void player.current.play();
    } else {
      pending.current = { ms, play };
      if (videoId !== activeRef.current) selectVideo(videoId);
    }
  }, [selectVideo]);

  const onLoaded = (d: number) => {
    setDurMs(d);
    loadedFor.current = activeRef.current;
    player.current?.setRate(eng.current.ps.speed);
    const p = pending.current;
    pending.current = null;
    if (p) { player.current?.seek(p.ms); if (p.play) void player.current?.play(); }
  };

  const stopTimer = () => { if (timer.current) { clearTimeout(timer.current); timer.current = undefined; } };
  const playIndex = useCallback((i: number, q?: Segment[]) => {
    const list = q ?? eng.current.queue;
    const s = list[i];
    if (!s) return;
    stopTimer();
    setWaiting(null);
    setQi(i);
    if (s.actionId) { setFocus(s.actionId); document.getElementById(`act-${s.actionId}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
    lastMs.current = s.startMs;
    player.current?.setRate(eng.current.ps.speed);
    goTo(s.videoId, s.startMs, true);
  }, [goTo]);

  const advance = useCallback((dir: 1 | -1 = 1) => {
    const { queue: q, qi: i, ps: p } = eng.current;
    if (!q.length) return;
    let n = i + dir;
    if (n >= q.length) { if (!p.loop) { setAuto(false); setWaiting(null); return; } n = 0; }
    if (n < 0) n = p.loop ? q.length - 1 : 0;
    playIndex(n);
  }, [playIndex]);

  const startQueue = (segs: Segment[], from = 0, all = true) => {
    if (!segs.length) return;
    setQueue(segs);
    setAuto(all);
    eng.current = { ...eng.current, queue: segs, auto: all };
    playIndex(from, segs);
  };

  const onTime = (ms: number) => {
    const prev = lastMs.current;
    lastMs.current = ms;
    if (Math.abs(ms - curMsRef.current) > 120) { curMsRef.current = ms; setCurMs(ms); }
    const { queue: q, qi: i, auto: all, ps: p } = eng.current;
    const s = q[i];
    // Segment end = the playhead crosses endMs while playing (a manual seek past it does not count).
    if (!s || s.videoId !== activeRef.current || !(prev < s.endMs && ms >= s.endMs && ms - prev < 1500)) return;
    player.current?.pause();
    if (!all) return;
    if (p.waitUser) { setWaiting('user'); return; }
    setWaiting('gap');
    stopTimer();
    timer.current = window.setTimeout(() => advance(1), p.gapMs);
  };
  const curMsRef = useRef(0);
  useEffect(() => () => stopTimer(), []);

  const toSegment = useCallback((a: AnalysisAction): Segment | null => {
    if (!a.media) return null;
    const b = clipBounds(a, A.timing, A.videos.get(a.media.videoId)?.durationMs ?? null);
    if (!b) return null;
    return {
      key: a.id, actionId: a.id, videoId: a.media.videoId, matchId: a.matchId, ...b,
      title: `${a.teamShort} ${a.jerseyNumber != null ? `#${a.jerseyNumber} ` : ''}${a.playerName ?? ''} · ${a.skillLabel} ${a.evaluationLabel}`,
      sub: `Set ${a.setNumber} · R${a.rotation} · ${a.scoreBefore.H}-${a.scoreBefore.A}`,
    };
  }, [A.timing, A.videos]);
  const resultSegs = useMemo(() => results.map(toSegment).filter((s): s is Segment => !!s), [results, toSegment]);

  const playAction = (a: AnalysisAction) => {
    setFocus(a.id);
    if (!a.media) return;
    const i = resultSegs.findIndex((s) => s.actionId === a.id);
    if (i >= 0) startQueue(resultSegs, i, false);
  };
  const playClip = (c: Clip, list?: Clip[]) => {
    const segs = (list ?? [c]).map((x) => ({ key: x.id, clipId: x.id, videoId: x.videoId, matchId: x.matchId, startMs: x.startMs, endMs: x.endMs, title: x.title }));
    startQueue(segs, Math.max(0, segs.findIndex((s) => s.clipId === c.id)), !!list);
  };

  // Selecting on the timeline / list. Additive = Shift/Ctrl (multi-select).
  const select = (a: AnalysisAction, additive: boolean) => {
    setFocus(a.id);
    setSelected((s) => {
      if (!additive) return new Set([a.id]);
      const n = new Set(s);
      if (n.has(a.id)) n.delete(a.id); else n.add(a.id);
      return n;
    });
    if (!additive && a.media) {
      if (a.media.videoId !== active) goTo(a.media.videoId, clipBounds(a, A.timing)?.startMs ?? a.media.mediaMs, false);
      else player.current?.seek(clipBounds(a, A.timing)?.startMs ?? a.media.mediaMs);
    }
  };
  const focused = focus ? byId.get(focus) ?? null : null;
  const current = qi >= 0 ? queue[qi] : null;

  // Keyboard: I/O mark in/out, N/P next/previous clip (the player handles playback keys).
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
      const ms = player.current?.currentMs() ?? 0;
      if (e.key === 'i' || e.key === 'I') { if (!activeRef.current) return; setMark((m) => ({ in: ms, out: m.out != null && m.out > ms ? m.out : null })); }
      else if (e.key === 'o' || e.key === 'O') { if (!activeRef.current) return; setMark((m) => ({ in: m.in, out: ms })); }
      else if (e.key === 'n' || e.key === 'N') advance(1);
      else if (e.key === 'p' || e.key === 'P') advance(-1);
      else if (e.key === 'Escape' && present) setPresent(false);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [advance, present]);

  const refresh = () => { A.refetch(); lib.refetch(); void qc.invalidateQueries({ queryKey: ['playlists'] }); };
  const timelineActions = useMemo(() => (timelineAll ? A.actions : results).filter((a) => a.media?.videoId === active), [timelineAll, A.actions, results, active]);
  const nearEvent = focused?.media && focused.media.videoId === active && Math.abs(curMs - focused.media.mediaMs) < 700;
  const videosOfScope = [...A.videos.values()].filter((v) => !filters.matchIds?.length || filters.matchIds.includes(v.matchId));
  const selectionItems: PlaylistItem[] = [...selected].map((id) => byId.get(id)).filter((a): a is AnalysisAction => !!a).map((a) => ({ kind: 'action', matchId: a.matchId, opId: a.id }));
  const resultItems: PlaylistItem[] = results.filter((a) => a.media).map((a) => ({ kind: 'action', matchId: a.matchId, opId: a.id }));
  const describeFilters = () => {
    const parts: string[] = [];
    if (filters.team === 'own') parts.push('Propio'); if (filters.team === 'rival') parts.push('Rival');
    if (filters.skills?.length) parts.push(filters.skills.map((s) => results.find((a) => a.skill === s)?.skillLabel ?? s).join('/'));
    if (filters.categories?.length) parts.push(filters.categories.map((c) => CATEGORY_LABEL[c]).join('/'));
    if (filters.sets?.length) parts.push(`Set ${filters.sets.join(',')}`);
    if (filters.rotations?.length) parts.push(`R${filters.rotations.join(',')}`);
    if (filters.playerIds?.length) parts.push(filters.playerIds.map((id) => A.actions.find((a) => a.playerId === id)?.playerName ?? '').join(', '));
    return parts.join(' · ') || 'Búsqueda';
  };

  if (A.error) return <div className="page"><ErrorAlert error={A.error} /></div>;

  return (
    <div className={`analysis ${present ? 'is-present' : ''} ${device ? 'is-device' : ''}`}>
      {!present && (
        <aside className="analysis-filters panel">
          <div className="panel-head"><h2>Búsqueda</h2><button className="btn btn-sm btn-ghost" onClick={() => setFilters({})}>Limpiar</button></div>
          <div className="panel-body">
            <div className="fgroup">
              <legend className="flegend">Colecciones rápidas</legend>
              <div className="chips chips-sm">
                {COLLECTIONS.map((c) => <button key={c.label} className="chip" onClick={() => setFilters({ matchIds: filters.matchIds, withVideo: filters.withVideo, ...c.f })}>{c.label}</button>)}
              </div>
            </div>
            {A.isLoading ? <div className="skeleton" style={{ height: 300 }} /> : <FilterPanel actions={A.actions} matches={A.matches} filters={filters} onChange={setFilters} />}
          </div>
        </aside>
      )}

      <section className="analysis-main">
        <div className="analysis-videobar">
          <select className="input input-sm" value={active ?? ''} onChange={(e) => selectVideo(e.target.value)} aria-label="Video" disabled={!A.videos.size}>
            {!A.videos.size && <option value="">Sin videos</option>}
            {(videosOfScope.length ? videosOfScope : [...A.videos.values()]).map((v) => {
              const m = A.matches.find((d) => d.match.id === v.matchId)?.match;
              return <option key={v.id} value={v.id}>{m ? `${m.homeShort}–${m.awayShort} · ` : ''}{v.label}</option>;
            })}
          </select>
          {activeVideo && <span className="faint num" style={{ fontSize: 12 }}>{timelineActions.length} acciones en este video</span>}
          <span style={{ flex: 1 }} />
          {!device && <Link className="btn btn-sm btn-ghost" to="/videos">Videoteca</Link>}
          <button className="btn btn-sm" aria-pressed={present} onClick={() => setPresent((x) => !x)}>{present ? 'Salir de presentación' : 'Presentación'}</button>
        </div>

        <VideoPlayer
          ref={player}
          src={active ? A.vapi.streamUrl(active) : null}
          onTime={onTime}
          onLoaded={onLoaded}
          onEnded={() => { if (eng.current.auto) advance(1); }}
          className={present ? 'vplayer-big' : active ? '' : 'vplayer-compact'}
          badge={current ? <span><b>{qi + 1}/{queue.length}</b> · {current.title}</span> : null}
          overlay={
            <>
              {nearEvent && <div className="event-flash" aria-hidden />}
              {present && current && <div className="present-title"><b>{current.title}</b>{current.sub && <span>{current.sub}</span>}</div>}
              {waiting === 'user' && <button className="btn btn-primary next-cta" onClick={() => advance(1)}>Siguiente clip ›</button>}
            </>
          }
        />

        {A.videos.size > 0 && <div className="playbar">
          <button className="btn btn-sm" onClick={() => advance(-1)} disabled={!queue.length} aria-label="Clip anterior" title="Clip anterior (P)">‹ Anterior</button>
          <button className="btn btn-sm btn-primary" data-testid="play-all" disabled={!resultSegs.length} onClick={() => startQueue(resultSegs, 0, true)}>
            Reproducir todo ({resultSegs.length})
          </button>
          <button className="btn btn-sm" onClick={() => advance(1)} disabled={!queue.length} aria-label="Clip siguiente" title="Clip siguiente (N)">Siguiente ›</button>
          {auto && <button className="btn btn-sm btn-ghost" onClick={() => { setAuto(false); stopTimer(); setWaiting(null); player.current?.pause(); }}>Detener</button>}
          <span className="playbar-status num" data-testid="queue-status">{current ? `${auto ? 'Secuencia' : 'Clip'} ${qi + 1} de ${queue.length}${waiting === 'gap' ? ' · pausa' : ''}` : ''}</span>
          <span style={{ flex: 1 }} />
          <label className="inline-field">Pausa
            <select className="input input-sm" value={ps.waitUser ? 'user' : String(ps.gapMs)} onChange={(e) => setPs((p) => (e.target.value === 'user' ? { ...p, waitUser: true } : { ...p, waitUser: false, gapMs: Number(e.target.value) }))}>
              <option value="0">Sin pausa</option><option value="1000">1 s</option><option value="2000">2 s</option><option value="4000">4 s</option><option value="user">Esperar al usuario</option>
            </select>
          </label>
          <label className="inline-field">Velocidad
            <select className="input input-sm" value={ps.speed} onChange={(e) => { const sp = Number(e.target.value); setPs((p) => ({ ...p, speed: sp })); player.current?.setRate(sp); }}>
              {[0.5, 0.75, 1, 1.25, 1.5, 2].map((s) => <option key={s} value={s}>{s}×</option>)}
            </select>
          </label>
          <label className="inline-field">Repetir <Switch label="Repetir secuencia" checked={ps.loop} onChange={(v) => setPs((p) => ({ ...p, loop: v }))} /></label>
          <button className="btn btn-sm btn-ghost" onClick={() => setModal('timing')} disabled={!canEdit} title="Antes / después de cada acción">Márgenes…</button>
        </div>}

        {activeVideo && !present && (
          <div className="panel" style={{ padding: 12 }}>
            <Timeline
              actions={timelineActions} durationMs={durMs || activeVideo.durationMs || 1} currentMs={curMs} selected={selected}
              onSeek={(ms) => player.current?.seek(ms)} onSelect={select}
            />
            <div className="row-wrap" style={{ marginTop: 8 }}>
              <label className="inline-field"><Switch label="Mostrar todas las acciones" checked={timelineAll} onChange={setTimelineAll} /> Mostrar todas (no solo las filtradas)</label>
              <span style={{ flex: 1 }} />
              <span className="num faint" style={{ fontSize: 12 }}>Entrada {mark.in != null ? fmtMs(mark.in, true) : '—'} · Salida {mark.out != null ? fmtMs(mark.out, true) : '—'}</span>
              {canEdit && <>
                <button className="btn btn-sm" onClick={() => setMark((m) => ({ in: player.current?.currentMs() ?? 0, out: m.out }))} title="Marcar entrada (I)">Entrada (I)</button>
                <button className="btn btn-sm" onClick={() => setMark((m) => ({ in: m.in, out: player.current?.currentMs() ?? 0 }))} title="Marcar salida (O)">Salida (O)</button>
                <button className="btn btn-sm btn-tinted" data-testid="new-clip"
                  disabled={!((mark.in != null && mark.out != null && mark.out > mark.in) || focused?.media?.videoId === active)}
                  onClick={() => {
                    if (!(mark.in != null && mark.out != null && mark.out > mark.in) && focused) { const b = clipBounds(focused, A.timing, activeVideo.durationMs); if (b) setMark({ in: b.startMs, out: b.endMs }); }
                    setModal('clip');
                  }}>Crear clip</button>
              </>}
            </div>
          </div>
        )}

        {!present && (
          <div className="panel analysis-tabs">
            <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
              <div className="tabs" role="tablist">
                {([['results', `Resultados (${results.length})`], ['serves', 'Tendencias'], ['clips', `Clips (${lib.clips.filter((c) => A.videos.has(c.videoId)).length})`], ...(device ? [] : [['playlists', `Listas (${lib.playlists.length})`]]), ['sync', 'Sincronización'], ['compare', 'Comparar']] as [Tab, string][]).map(([k, l]) => (
                  <button key={k} role="tab" aria-selected={tab === k} className={`tab ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>{l}</button>
                ))}
              </div>
              {tab === 'results' && !device && <div className="analysis-actions">
                {selected.size > 0 && <span className="faint" style={{ fontSize: 13 }}>{selected.size} seleccionadas</span>}
                {selected.size > 0 && <button className="btn btn-sm" onClick={() => startQueue([...selected].map((id) => byId.get(id)).filter((a): a is AnalysisAction => !!a).map(toSegment).filter((s): s is Segment => !!s), 0, true)}>Reproducir selección</button>}
                {canEdit && selected.size > 0 && <button className="btn btn-sm" onClick={() => setModal('save-selection')}>Guardar selección</button>}
                {canEdit && <button className="btn btn-sm" disabled={!resultItems.length} onClick={() => setModal('save-results')}>Guardar como lista</button>}
                <ExportButton vapi={A.vapi} title={describeFilters()} segs={resultSegs} disabled={!lib.ffmpeg} />
              </div>}
            </div>
            <div className="panel-body">
              {tab === 'results' && (
                A.isLoading ? <div className="skeleton" style={{ height: 200 }} /> :
                !results.length ? <div className="empty"><b>Sin resultados</b>{A.actions.length ? 'Ninguna acción registrada cumple todos los filtros.' : 'Aún no hay partidos con acciones registradas en esta temporada.'}</div> : (
                  <>
                    <p className="faint" style={{ fontSize: 13, margin: '0 0 8px' }} data-testid="results-summary">{results.length} acciones · {withVideo} con video{results.length - withVideo ? ` · ${results.length - withVideo} fuera del video o sin sincronizar` : ''}</p>
                    <ResultsList results={results} focus={focus} selected={selected} playingId={current?.actionId ?? null} streamUrl={A.vapi.streamUrl}
                      onPlay={playAction} onToggle={(a) => select(a, true)} />
                  </>
                )
              )}
              {tab === 'serves' && <ServeMapPanel results={results} onPlay={playAction} />}
              {tab === 'clips' && <ClipsPanel vapi={A.vapi} clips={lib.clips} videos={A.videos} canEdit={canEdit} playing={current?.clipId ?? null} onPlay={(c) => playClip(c)} onPlayAll={(cs) => cs[0] && playClip(cs[0], cs)} onChanged={refresh} />}
              {tab === 'playlists' && <PlaylistsPanel vapi={A.vapi} playlists={lib.playlists} canEdit={canEdit} ffmpeg={lib.ffmpeg}
                resolve={(p) => resolveItems(p.items, byId, clipById, toSegment, A.videos)}
                onPlay={(p, segs) => { if (p.settings.speed) setPs((x) => ({ ...x, speed: p.settings.speed! })); startQueue(segs, 0, true); }} onChanged={refresh} />}
              {tab === 'sync' && <SyncPanel vapi={A.vapi} video={activeVideo} actions={A.actions} selected={focused} currentMs={curMs} canEdit={canEdit}
                onSeek={(ms) => player.current?.seek(ms)} onChanged={refresh} onTiming={() => setModal('timing')} />}
              {tab === 'compare' && <ComparePanel actions={compareBase} playerIds={filters.playerIds ?? []} onShowVideos={(id) => { setFilters({ ...filters, playerIds: [id] }); setTab('results'); }} />}
            </div>
          </div>
        )}
      </section>

      {modal === 'timing' && <TimingModal vapi={A.vapi} timing={A.timing} onClose={() => setModal(null)} />}
      {modal === 'clip' && activeVideo && mark.in != null && mark.out != null && (
        <ClipModal vapi={A.vapi} video={activeVideo} inMs={mark.in} outMs={mark.out}
          action={focused && focused.media?.videoId === active && focused.media.mediaMs >= mark.in - 1000 && focused.media.mediaMs <= mark.out + 1000 ? focused : null}
          onClose={() => setModal(null)} onSaved={() => { setModal(null); setMark({ in: null, out: null }); lib.refetch(); setTab('clips'); }} />
      )}
      {(modal === 'save-results' || modal === 'save-selection') && (
        <SavePlaylistModal vapi={A.vapi} playlists={lib.playlists} items={modal === 'save-results' ? resultItems : selectionItems}
          defaultName={modal === 'save-results' ? describeFilters() : `Selección ${new Date().toLocaleDateString('es-MX')}`}
          onClose={() => setModal(null)} onSaved={() => { setModal(null); void qc.invalidateQueries({ queryKey: ['playlists'] }); setTab('playlists'); }} />
      )}
    </div>
  );
}

const PAGE = 120;
function ResultsList({ results, focus, selected, playingId, streamUrl, onPlay, onToggle }: {
  results: AnalysisAction[]; focus: string | null; selected: Set<string>; playingId: string | null; streamUrl: (id: string) => string;
  onPlay: (a: AnalysisAction) => void; onToggle: (a: AnalysisAction) => void;
}) {
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => setLimit(PAGE), [results]);
  return (
    <div className="results" role="list" data-testid="results">
      {results.slice(0, limit).map((a) => (
        <div key={a.id} id={`act-${a.id}`} role="listitem"
          className={`result ${focus === a.id ? 'is-focus' : ''} ${playingId === a.id ? 'is-playing' : ''} ${a.media ? '' : 'no-video'} tone-${a.tone}`}>
          <input type="checkbox" checked={selected.has(a.id)} onChange={() => onToggle(a)} aria-label="Seleccionar acción" />
          <button className="result-main" onClick={() => onPlay(a)} disabled={!a.media} data-testid="result-play" data-media-ms={a.media ? Math.round(a.media.mediaMs) : ''}>
            {a.media ? <Thumbnail src={streamUrl(a.media.videoId)} videoId={a.media.videoId} ms={a.media.mediaMs} /> : <div className="thumb thumb-none">Sin video</div>}
            <span className={`pnum ${a.own ? '' : 'rival'}`}>{a.jerseyNumber ?? '–'}</span>
            <span className="result-who"><b>{a.playerName ?? 'Equipo'}</b><span className="faint">{a.teamShort} · vs {a.opponentName}</span></span>
            <span className="result-what"><b>{a.skillLabel}</b><span className="ev">{a.evaluationLabel}{a.outcome === 'point' ? ' · punto' : a.outcome === 'error' ? ' · error' : ''}</span></span>
            <span className="result-ctx num faint">Set {a.setNumber} · R{a.rotation}<br />{a.scoreBefore.H}–{a.scoreBefore.A}</span>
            <span className="result-time num">{a.media ? fmtMs(a.media.mediaMs) : '—'}<br /><span className="faint">{new Date(a.eventAt).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span></span>
          </button>
        </div>
      ))}
      {results.length > limit && <button className="btn btn-sm" onClick={() => setLimit((l) => l + PAGE)}>Mostrar más ({results.length - limit} restantes)</button>}
    </div>
  );
}
