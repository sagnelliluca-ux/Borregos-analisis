import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Bootstrap, RosterPlayer } from '../../lib/live/useLiveMatch';
import { fmtMs } from '../../lib/video/api';
import { isActive, loadMatchBoot, playersApi, type Identity, type PlayersState, type TrackNumbers } from '../../lib/vision';
import { Progress } from './common';

type Filter = 'todo' | 'sin' | 'con';

/**
 * «Jugadores»: who each tracked player is. The jersey number read on each track (EasyOCR, voted, never one reading)
 * and its shirt colour are proposals; you confirm, correct or pick from the roster. A confirmed track names its
 * actions, and the acceptance into the match writes that player. Nothing is assigned without you.
 */
export function PlayersPanel({ videoId, matchId, canEdit, seek, picking, onPick, focus, onError }: {
  videoId: string; matchId: string | null; canEdit: boolean; seek: (ms: number) => void;
  picking: boolean; onPick: (on: boolean) => void; focus: number | null; onError: (e: unknown) => void;
}) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['vision-players', videoId], queryFn: () => playersApi.get(videoId),
    refetchInterval: (s) => (s.state.data?.job && isActive(s.state.data.job) ? 2000 : false) });
  const boot = useQuery({ queryKey: ['live-boot', matchId], queryFn: () => loadMatchBoot(matchId!), enabled: !!matchId, staleTime: 60_000 });
  const [filter, setFilter] = useState<Filter>('sin');
  const [busy, setBusy] = useState(false);
  const [quick, setQuick] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const scrolledFor = useRef<number | null>(null);
  const st = q.data;
  const b = boot.data;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); onError(null);
    try { await fn(); await q.refetch(); void qc.invalidateQueries({ queryKey: ['vision-actions', videoId] }); } catch (e) { onError(e); } finally { setBusy(false); }
  };
  const teamName = (t: 'H' | 'A') => (b ? (t === 'H' ? b.match.homeName : b.match.awayName) : t === 'H' ? 'Local' : 'Visitante');
  const roster = (t: 'H' | 'A'): RosterPlayer[] => (b ? (t === 'H' ? b.home.roster : b.away.roster) : []);

  const rows = useMemo(() => {
    if (!st) return [];
    const ids = st.identities?.identities ?? {};
    const all = Object.entries(st.spans).filter(([, s]) => s.endMs - s.startMs >= 1000).map(([tid, s]) => ({ tid, span: s, nums: st.numbers?.tracks[tid] ?? null, id: ids[tid] ?? null }));
    // The player you tapped on the video is always listed, whatever the filter.
    const shown = all.filter((r) => r.tid === String(focus) || (filter === 'todo' ? true : filter === 'sin' ? !r.id : !!r.id));
    shown.sort((x, y) => (Number(y.tid === String(focus)) - Number(x.tid === String(focus))) || ((y.span.endMs - y.span.startMs) - (x.span.endMs - x.span.startMs)));
    return shown;
  }, [st, filter, focus]);
  // After tapping a player on the video, bring their card into view (once per tap).
  useEffect(() => {
    if (focus == null || scrolledFor.current === focus) return;
    const el = listRef.current?.querySelector('.player-row.focus');
    if (el) { el.scrollIntoView({ block: 'center' }); scrolledFor.current = focus; }
  });

  if (q.isLoading) return <section className="panel"><div className="panel-body"><div className="skeleton" style={{ height: 120 }} /></div></section>;
  if (!st || !st.analyzed) return null;
  const nIds = Object.keys(st.identities?.identities ?? {}).length;
  const nLong = Object.values(st.spans).filter((s) => s.endMs - s.startMs >= 1000).length;
  const job = st.job;
  const groups = st.numbers?.groups ?? [];
  const teamOfTrack = (tid: string, nums: TrackNumbers | null, id: Identity | null): 'H' | 'A' | null =>
    id?.team ?? (nums && !nums.odd && nums.group != null ? st.identities?.groupTeams[String(nums.group)] ?? null : null);

  // «Revisión rápida» of the proposals: same-player suggestions, then readings that match a roster player.
  const quickItems: QuickPlayer[] = [];
  for (const s of st.suggestions) {
    const p = s.playerId ? roster(s.team).find((x) => x.playerId === s.playerId) : undefined;
    quickItems.push({ key: `s${s.track}`, track: s.track, kind: 'misma', who: p ? `${p.jerseyNumber} ${p.firstName} ${p.lastName}` : `#${s.number ?? s.like}`,
      why: s.reason === 'continuación' ? `Empieza ${((s.gapMs ?? 0) / 1000).toFixed(1).replace('.', ',')} s después de que se perdió, en el mismo lugar.` : 'Lee el mismo número, mismo color.',
      yes: () => playersApi.setIdentity(videoId, s.track, { playerId: s.playerId, number: s.number, team: s.team, how: 'continuación' }),
      no: () => playersApi.clearIdentity(videoId, s.track, null, s.like), clear: false });
  }
  const ids0 = st.identities?.identities ?? {};
  for (const [tid, sp] of Object.entries(st.spans).sort((x, y) => (y[1].endMs - y[1].startMs) - (x[1].endMs - x[1].startMs))) {
    if (ids0[tid] || sp.endMs - sp.startMs < 1000 || quickItems.some((x) => x.track === tid)) continue;
    const nums = st.numbers?.tracks[tid] ?? null;
    const prop = nums?.proposal;
    const team = teamOfTrack(tid, nums, null);
    if (!prop || !team || (st.identities?.rejected[tid] ?? []).includes(prop.number)) continue;
    const p = roster(team).find((x) => String(x.jerseyNumber) === prop.number);
    if (!p) continue;
    quickItems.push({ key: `r${tid}`, track: tid, kind: 'lectura', who: `${p.jerseyNumber} ${p.firstName} ${p.lastName}`,
      why: `Leyó ${prop.number} en ${prop.reads} de ${prop.of} lecturas (${Math.round(prop.conf * 100)} %).`, conf: prop.conf, reads: prop.reads, nums,
      yes: () => playersApi.setIdentity(videoId, tid, { playerId: p.playerId, number: String(p.jerseyNumber), team, how: 'lectura' }),
      no: () => playersApi.clearIdentity(videoId, tid, prop.number), clear: (prop.conf >= 0.9 && prop.reads >= 3) });
  }

  return (
    <section className="panel" data-testid="vp-players">
      <div className="panel-head"><h2>Jugadores</h2><div className="spacer" />
        {canEdit && st.reader.model && st.reader.component && <button className="btn btn-sm btn-tinted" disabled={busy || (!!job && isActive(job))}
          onClick={() => run(() => playersApi.readNumbers(videoId))} data-testid="read-numbers">{st.numbers ? 'Volver a leer números' : 'Leer números y colores'}</button>}
      </div>
      <div className="panel-body stack">
        {canEdit && quickItems.length > 0 && !quick && <button className="btn btn-primary btn-block" onClick={() => setQuick(true)} data-testid="players-quick-open">
          Revisión rápida de jugadores · {quickItems.length}</button>}
        {quick && <PlayersQuick items={quickItems} videoId={videoId} spans={st.spans} busy={busy} seek={seek} run={run} onClose={() => setQuick(false)} />}
        {(!st.reader.model || !st.reader.component) && <div className="vision-hint" data-testid="no-reader">Para que la app proponga números, descarga «Números de camiseta» en
          {' '}<Link className="link" to="/vision/models">Visión → Modelos</Link> (EasyOCR, ~91 MB). Sin él puedes asignar a cada jugador desde la plantilla.</div>}
        {job && isActive(job) && <><Progress value={job.progress?.pct} label="Leyendo números" /><div className="faint">{job.progress?.message ?? 'En cola…'}</div></>}
        {st.lastError && <div className="alert alert-error"><b>{st.lastError.message}</b>{st.lastError.hint && <div className="vision-hint">{st.lastError.hint}</div>}</div>}
        {st.stale && <div className="vision-hint">El video se reanalizó después de leer los números: vuelve a leerlos (tus identificaciones se trasladaron a los seguimientos nuevos).</div>}
        {st.identities?.carried && st.identities.carried.lost > 0 && <div className="vision-hint">{st.identities.carried.lost} identificaciones no se encontraron en el análisis nuevo: revísalas.</div>}
        <div className="faint" data-testid="players-summary">{nLong} jugadores seguidos (1 s o más) · {st.numbers ? `${st.numbers.stats.withProposal} con número leído · ` : ''}{nIds} identificados.
          {' '}La lectura propone; tú confirmas. Cuando el seguimiento se corta, el mismo jugador aparece con otro número de seguimiento: la app sugiere unirlos.</div>

        {groups.length === 2 && <div className="players-colors" data-testid="players-colors">
          {groups.map((g) => (
            <div key={g.index} className="row-wrap">
              <i className="shirt" style={{ background: g.rgb }} aria-hidden /> <span>{g.tracks} seguimientos con este color son:</span>
              {(['H', 'A'] as const).map((t) => (
                <button key={t} type="button" className={`btn btn-sm ${st.identities?.groupTeams[String(g.index)] === t ? 'btn-tinted' : ''}`} disabled={!canEdit || busy}
                  aria-pressed={st.identities?.groupTeams[String(g.index)] === t} onClick={() => run(() => playersApi.setGroup(videoId, g.index, t))} data-testid={`group-${g.index}-${t}`}>{teamName(t)}</button>
              ))}
            </div>
          ))}
          <div className="faint">El color da el equipo a los seguimientos sin identificar. Líberos y árbitros quedan como «color distinto».</div>
        </div>}

        {st.suggestions.length > 0 && <div className="players-suggest stack" data-testid="players-suggestions">
          <b>¿Es el mismo jugador?</b>
          {st.suggestions.slice(0, 6).map((s) => {
            const p = s.playerId ? roster(s.team).find((x) => x.playerId === s.playerId) : undefined;
            const span = st.spans[s.track];
            return (
              <div key={s.track} className="row-wrap" data-testid="suggestion">
                <button className="link" onClick={() => span && seek(Math.max(0, span.startMs - 500))}>Seguimiento #{s.track} ({span ? `${fmtMs(span.startMs)}–${fmtMs(span.endMs)}` : ''})</button>
                <span>parece {p ? `${p.jerseyNumber} ${p.firstName} ${p.lastName}` : `#${s.number ?? s.like}`}: {s.reason === 'continuación' ? `empieza ${((s.gapMs ?? 0) / 1000).toFixed(1).replace('.', ',')} s después de que se perdió, en el mismo lugar` : 'lee el mismo número, mismo color'}.</span>
                {canEdit && <>
                  <button className="btn btn-sm btn-tinted" disabled={busy} onClick={() => run(() => playersApi.setIdentity(videoId, s.track, { playerId: s.playerId, number: s.number, team: s.team, how: 'continuación' }))} data-testid="suggestion-yes">Sí, es él</button>
                  <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => run(() => playersApi.clearIdentity(videoId, s.track, null, s.like))} data-testid="suggestion-no">No</button>
                </>}
              </div>
            );
          })}
        </div>}

        <div className="row-wrap">
          <div className="segmented" role="tablist" aria-label="Qué jugadores ver">
            {([['sin', `Sin identificar ${nLong - nIds}`], ['con', `Identificados ${nIds}`], ['todo', 'Todos']] as [Filter, string][]).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)} data-testid={`players-${k}`}>{l}</button>
            ))}
          </div>
          <div className="spacer" />
          {canEdit && <button className={`btn btn-sm ${picking ? 'btn-tinted' : 'btn-ghost'}`} onClick={() => { scrolledFor.current = null; onPick(!picking); }} data-testid="players-pick">{picking ? 'Toca a un jugador en el video…' : 'Elegir tocando en el video'}</button>}
        </div>
        <div className="players-list" data-testid="players-list" ref={listRef}>
          {!rows.length && <div className="faint">{filter === 'sin' ? 'Todos los jugadores seguidos están identificados.' : 'Nada que mostrar.'}</div>}
          {rows.slice(0, 60).map(({ tid, span, nums, id }) => (
            <PlayerRow key={tid} tid={tid} span={span} nums={nums} id={id} team={teamOfTrack(tid, nums, id)} focus={String(focus) === tid}
              videoId={videoId} b={b} st={st} canEdit={canEdit} busy={busy} seek={seek} run={run} teamName={teamName} roster={roster} />
          ))}
        </div>
      </div>
    </section>
  );
}

function PlayerRow({ tid, span, nums, id, team, focus, videoId, b, st, canEdit, busy, seek, run, teamName, roster }: {
  tid: string; span: { startMs: number; endMs: number }; nums: TrackNumbers | null; id: Identity | null; team: 'H' | 'A' | null; focus: boolean;
  videoId: string; b: Bootstrap | undefined; st: PlayersState; canEdit: boolean; busy: boolean; seek: (ms: number) => void;
  run: (fn: () => Promise<unknown>) => Promise<void>; teamName: (t: 'H' | 'A') => string; roster: (t: 'H' | 'A') => RosterPlayer[];
}) {
  const prop = nums?.proposal ?? null;
  const rejected = st.identities?.rejected[tid] ?? [];
  const match = prop && team && !rejected.includes(prop.number) ? roster(team).find((p) => String(p.jerseyNumber) === prop.number) : undefined;
  const who = id?.playerId && id.team ? roster(id.team).find((p) => p.playerId === id.playerId) : undefined;
  const assign = (playerId: string, t: 'H' | 'A', how: Identity['how']) => {
    const p = roster(t).find((x) => x.playerId === playerId);
    return run(() => playersApi.setIdentity(videoId, tid, { playerId, number: p ? String(p.jerseyNumber) : null, team: t, how }));
  };
  return (
    <div className={`player-row ${focus ? 'focus' : ''} ${id ? 'done' : ''}`} data-testid="player-row" data-track={tid}>
      {nums?.thumb ? <img className="player-thumb" src={playersApi.cropUrl(videoId, nums.thumb)} alt={`Seguimiento ${tid}`} loading="lazy" /> : <div className="player-thumb" />}
      <div className="player-info">
        <div className="row-wrap">
          <button className="link" onClick={() => seek(Math.max(0, span.startMs - 300))}><b>#{tid}</b> · {fmtMs(span.startMs)}–{fmtMs(span.endMs)}</button>
          {nums && <i className="shirt" style={{ background: nums.rgb }} title={nums.odd ? 'Color distinto (líbero, árbitro…)' : 'Color de la camiseta'} aria-hidden />}
          {nums?.odd && <span className="faint">color distinto</span>}
          {team && !id && <span className="faint">{teamName(team)} (por color)</span>}
        </div>
        {id ? (
          <div className="row-wrap" data-testid="player-identity">
            <b>{who ? `${who.jerseyNumber} ${who.firstName} ${who.lastName}` : id.number ? `#${id.number}` : 'Identificado'}</b>
            <span className="faint">{teamName(id.team)} · {id.how === 'lectura' ? 'número leído, confirmado' : id.how === 'continuación' ? 'continuación confirmada' : 'asignado por ti'}</span>
            {canEdit && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => run(() => playersApi.clearIdentity(videoId, tid))}>Quitar</button>}
          </div>
        ) : <>
          {prop && <div className="row-wrap" data-testid="player-proposal">
            <span>Lectura: <b>{prop.number}</b> <span className="faint">({Math.round(prop.conf * 100)} %, {prop.reads} de {prop.of} lecturas{prop.others.length ? `; también leyó ${prop.others.map((o) => o.number).join(', ')}` : ''})</span></span>
            {rejected.includes(prop.number) && <span className="faint">(descartado por ti)</span>}
            {canEdit && match && team && <button className="btn btn-sm btn-tinted" disabled={busy} onClick={() => assign(match.playerId, team, 'lectura')} data-testid="player-confirm">
              Es {match.jerseyNumber} {match.lastName}</button>}
            {canEdit && team && !match && !rejected.includes(prop.number) && <span className="faint">El {prop.number} no está en la plantilla de {teamName(team)}.</span>}
            {canEdit && !team && <span className="faint">Di de qué color es cada equipo para proponer al jugador.</span>}
            {canEdit && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => run(() => playersApi.clearIdentity(videoId, tid, prop.number))}>No es el {prop.number}</button>}
          </div>}
          {nums && nums.readings.some((r) => r.crop) && <div className="player-crops">{nums.readings.filter((r) => r.crop).map((r) => (
            <figure key={r.crop!}><img src={playersApi.cropUrl(videoId, r.crop!)} alt={`Leyó ${r.number}`} loading="lazy" /><figcaption>{r.number} · {Math.round(r.conf * 100)} %</figcaption></figure>
          ))}</div>}
          {canEdit && b && <select className="input input-sm" value="" aria-label={`Jugador del seguimiento ${tid}`} disabled={busy} data-testid="player-pick-roster"
            onChange={(e) => { const [t, pid] = e.target.value.split(':'); if (t && pid) void assign(pid, t as 'H' | 'A', 'manual'); }}>
            <option value="">Es…</option>
            {(team ? [team] : (['H', 'A'] as const)).map((t) => (
              <optgroup key={t} label={teamName(t)}>{roster(t).map((p) => <option key={p.playerId} value={`${t}:${p.playerId}`}>{p.jerseyNumber} {p.firstName} {p.lastName}</option>)}</optgroup>
            ))}
            {team && <optgroup label={`De ${teamName(team === 'H' ? 'A' : 'H')}`}>{roster(team === 'H' ? 'A' : 'H').map((p) => <option key={p.playerId} value={`${team === 'H' ? 'A' : 'H'}:${p.playerId}`}>{p.jerseyNumber} {p.firstName} {p.lastName}</option>)}</optgroup>}
          </select>}
        </>}
      </div>
    </div>
  );
}

interface QuickPlayer {
  key: string; track: string; kind: 'misma' | 'lectura'; who: string; why: string; conf?: number; reads?: number; nums?: TrackNumbers | null;
  yes: () => Promise<unknown>; no: () => Promise<unknown>;
  /** A clear reading: 90 % or more of the votes and 3 or more readings (accepted together only when you press the button). */
  clear: boolean;
}

/** One proposal at a time: Enter = yes · N = no · → skip · Esc close. Confirming a player also proposes their other
 * tracks (same number and colour, or a continuation), so the list usually shrinks faster than one by one. */
function PlayersQuick({ items, videoId, spans, busy, seek, run, onClose }: {
  items: QuickPlayer[]; videoId: string; spans: PlayersState['spans']; busy: boolean; seek: (ms: number) => void;
  run: (fn: () => Promise<unknown>) => Promise<void>; onClose: () => void;
}) {
  const [skipped, setSkipped] = useState<string[]>([]);
  const left = items.filter((x) => !skipped.includes(x.key));
  const it = left[0] ?? null;
  const clear = items.filter((x) => x.clear);
  const span = it ? spans[it.track] : undefined;
  useEffect(() => { if (span) seek(Math.max(0, span.startMs - 300)); }, [it?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // The actions' quick review (under the video) has the keys while it is open.
    if (document.querySelector('[data-testid="quick-review"]')) return;
    let handled = true;
    if (e.key === 'Escape') onClose();
    else if (!it || busy) handled = false;
    else if (e.key === 'Enter') void run(it.yes);
    else if (e.key === 'n' || e.key === 'N') void run(it.no);
    else if (e.key === 'ArrowRight') setSkipped((s) => [...s, it.key]);
    else handled = false;
    if (handled) e.preventDefault();
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  return (
    <div className="quick-review quick-players stack" data-testid="players-quick">
      <div className="row-wrap"><b>Revisión rápida de jugadores</b><span className="faint">quedan {left.length}</span><div className="spacer" />
        <button className="btn btn-sm btn-ghost" onClick={onClose}>Cerrar (Esc)</button></div>
      {clear.length > 1 && <div className="row-wrap vision-hint">
        <span>{clear.length} lecturas claras (90 % o más de los votos y 3 o más lecturas, número en la plantilla del color).</span>
        <button className="btn btn-sm btn-tinted" disabled={busy} data-testid="players-accept-clear"
          onClick={() => run(async () => { for (const x of clear) await x.yes(); })}>Aceptarlas todas</button>
      </div>}
      {!it ? <div className="faint" data-testid="players-quick-done">{skipped.length ? `Saltaste ${skipped.length}. ` : ''}No quedan propuestas.
        {skipped.length > 0 && <> <button className="btn btn-sm btn-ghost" onClick={() => setSkipped([])}>Volver a las saltadas</button></>}</div> : <>
        <div className="quick-card" data-testid="players-quick-card">
          <div className="row-wrap">
            {it.nums?.thumb && <img className="player-thumb" src={playersApi.cropUrl(videoId, it.nums.thumb)} alt={`Seguimiento ${it.track}`} />}
            <div className="stack" style={{ gap: 4 }}>
              <div className="quick-q">¿Es <b>{it.who}</b>?</div>
              <div className="faint">Seguimiento #{it.track}{span ? ` · ${fmtMs(span.startMs)}–${fmtMs(span.endMs)}` : ''} · {it.why}</div>
            </div>
          </div>
          {it.nums && it.nums.readings.some((r) => r.crop) && <div className="player-crops">{it.nums.readings.filter((r) => r.crop).slice(0, 8).map((r) => (
            <figure key={r.crop!}><img src={playersApi.cropUrl(videoId, r.crop!)} alt={`Leyó ${r.number}`} loading="lazy" /><figcaption>{r.number} · {Math.round(r.conf * 100)} %</figcaption></figure>
          ))}</div>}
        </div>
        <div className="quick-keys">
          <button className="btn btn-primary" disabled={busy} onClick={() => void run(it.yes)} data-testid="players-quick-yes">Sí <kbd>Enter</kbd></button>
          <button className="btn btn-sm" disabled={busy} onClick={() => void run(it.no)} data-testid="players-quick-no">No <kbd>N</kbd></button>
          <div className="spacer" />
          <button className="btn btn-sm btn-ghost" onClick={() => setSkipped((s) => [...s, it.key])}>Saltar →</button>
        </div>
      </>}
    </div>
  );
}
