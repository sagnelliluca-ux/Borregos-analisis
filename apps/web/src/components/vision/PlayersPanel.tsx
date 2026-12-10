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

  return (
    <section className="panel" data-testid="vp-players">
      <div className="panel-head"><h2>Jugadores</h2><div className="spacer" />
        {canEdit && st.reader.model && st.reader.component && <button className="btn btn-sm btn-tinted" disabled={busy || (!!job && isActive(job))}
          onClick={() => run(() => playersApi.readNumbers(videoId))} data-testid="read-numbers">{st.numbers ? 'Volver a leer números' : 'Leer números y colores'}</button>}
      </div>
      <div className="panel-body stack">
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
