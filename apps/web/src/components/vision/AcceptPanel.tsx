import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  courtOfTeam, decodeChain, deduceWinner, findSkill, firstServeOf, foreignActions, lotPlan, nextRallyIndex, other, planRally, playersFor, rallyOps, replay,
  setStartOp, simulate, teamOf, UNRATED, UNRATED_DEF, VISION_SKILL_LABEL,
  type AcceptContext, type AcceptSetup, type CourtSide, type MatchOp, type MatchRules, type MatchState, type PlannedOp, type RallyChoice, type Side,
  type TrackIdentity, type VisionChain,
} from '@volleyscope/domain';
import type { Bootstrap } from '../../lib/live/useLiveMatch';
import { fmtMs } from '../../lib/video/api';
import { acceptanceApi, type AcceptBatch, type AcceptanceRecord, type TrackWho } from '../../lib/vision';

const ENGINE = 'volleyball_analytics';
const STATUS: Record<string, [string, string]> = {
  auto: ['Automática', 'badge-success'], pendiente: ['Pendiente', 'badge-warning'], confirmada: ['Confirmada', 'badge-accent'], corregida: ['Corregida', 'badge-accent'],
};

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { credentials: 'same-origin' });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${r.status}`);
  return body as T;
}

/** Writes operations to the match log (the same endpoint the live controllers use). */
async function writeOps(matchId: string, planned: { id: string; createdAt: string; payload: PlannedOp['payload'] }[]) {
  const deviceId = crypto.randomUUID();
  const ops = planned.map((p, i) => ({ id: p.id, deviceId, deviceSeq: i, createdAt: p.createdAt, payload: p.payload }));
  const acked: string[] = [];
  for (let i = 0; i < ops.length; i += 400) {
    const r = await fetch(`/api/live/${matchId}/ops`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ops: ops.slice(i, i + 400) }) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) return { acked, error: typeof body.error === 'string' ? body.error : `El servidor respondió ${r.status}` };
    acked.push(...(body.acks ?? []).map((a: { id: string }) => a.id));
    if (body.rejected?.length) return { acked, error: `El servidor rechazó ${body.rejected.length} operaciones: ${body.rejected[0].reason}` };
  }
  return { acked, error: null as string | null };
}

const summaryOf = (st: MatchState) => {
  const set = st.sets.at(-1);
  return { phase: st.phase, sets: st.sets.length, setsWon: st.setsWon, score: set ? set.score : null, actions: st.actions.length, rallies: st.rallies.length };
};

/**
 * Phase C, «Aceptar en el partido»: the actions of this video go into its match rally by rally, in the order of the
 * video, only when you accept them. Batches («lote») are off until you turn them on, use your confidence threshold,
 * and can be undone (the latest first). Before every batch the whole match log is backed up.
 */
export function AcceptPanel({ chain, videoId, matchId, originMs, seek, onError, who = {} }: {
  chain: VisionChain; videoId: string; matchId: string; originMs: number | null; seek: (ms: number) => void; onError: (e: unknown) => void;
  /** Who each track is («Jugadores»): confirmed identities give the action its player; a team (also from the shirt colour) proposes the side. */
  who?: Record<number, TrackWho>;
}) {
  const qc = useQueryClient();
  const boot = useQuery({ queryKey: ['live-boot', matchId], queryFn: () => getJson<Bootstrap>(`/api/live/${matchId}/bootstrap`), staleTime: 60_000 });
  const opsQ = useQuery({ queryKey: ['live-ops', matchId], queryFn: async () => (await getJson<{ ops: MatchOp[] }>(`/api/live/${matchId}/ops?after=0`)).ops });
  const recQ = useQuery({ queryKey: ['vision-acceptance', videoId], queryFn: () => acceptanceApi.get(videoId) });
  const decoded = useMemo(() => decodeChain(chain), [chain]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmForeign, setConfirmForeign] = useState(false);
  const [choice, setChoice] = useState<RallyChoice | null>(null);
  const [firstServe, setFirstServe] = useState<CourtSide | null>(null);
  // Batch settings change on screen at once and are saved behind (reverted if saving fails).
  const [lotEdit, setLotEdit] = useState<{ enabled?: boolean; threshold?: number }>({});

  const b = boot.data;
  const rules: MatchRules | null = b ? { bestOf: b.match.bestOf, setPoints: b.match.setPoints, tiebreakPoints: b.match.tiebreakPoints } : null;
  const ops = opsQ.data ?? [];
  const state = useMemo(() => (b && rules ? replay(ops, b.dictionary, rules) : null), [ops, b]); // eslint-disable-line react-hooks/exhaustive-deps
  const rec: AcceptanceRecord | null = recQ.data?.acceptance ?? null;
  const nearTeam: Side | null = rec?.nearTeam ?? null;
  const lotCfg = { enabled: false, threshold: 0.8, ...(rec?.lot ?? {}), ...lotEdit };
  const setup: AcceptSetup | null = nearTeam ? { nearTeam } : null;
  const live = (rec?.batches ?? []).filter((x) => x.state !== 'deshecho');
  const processed = [...live.flatMap((x) => x.rallies), ...(rec?.skipped ?? [])];
  const cursor = nextRallyIndex(decoded, processed);
  const rally = cursor >= 0 ? decoded.rallies[cursor] : null;
  const team = (s: Side) => (b ? (s === 'H' ? b.match.homeName : b.match.awayName) : s);
  const foreign = state ? foreignActions(state) : 0;
  const needsSet = !!state && (state.phase === 'not_started' || state.phase === 'between_sets');
  const deduced = cursor >= 0 ? deduceWinner(decoded, cursor) : null;
  // Only identities you confirmed name a player; a team alone (from the shirt colour) never does.
  const ids = useMemo(() => {
    const out: Record<number, TrackIdentity> = {};
    for (const [k, w] of Object.entries(who)) if (w.confirmed && w.team) out[Number(k)] = { playerId: w.playerId, team: w.team };
    return out;
  }, [who]);
  const whoSig = Object.entries(who).map(([k, w]) => `${k}:${w.playerId ?? ''}:${w.team ?? ''}:${w.confirmed ? 1 : 0}`).join(',');

  // A fresh choice for every new rally: what counts is in, pending out; the winner as deduced. An action without a side
  // takes it from its track's team when known — included only when you confirmed who it is (a shirt colour just proposes it).
  useEffect(() => {
    if (!rally) { setChoice(null); return; }
    const sides: Record<string, CourtSide> = {};
    const include = planRally(rally).filter((p) => p.writable).map((p) => p.action.id);
    for (const a of rally.actions) {
      const w = a.track != null ? who[a.track] : undefined;
      if (a.side || a.status === 'pendiente' || !w?.team || !setup) continue;
      sides[a.id] = courtOfTeam(w.team, setup);
      if (w.confirmed) include.push(a.id);
    }
    setChoice({ include, winner: deduceWinner(decoded, cursor).court, evaluations: {}, sides });
    setFirstServe(firstServeOf(rally));
  }, [cursor, chain, whoSig, setup?.nearTeam]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The choice as written: the players come from the identities and the sides as they are now. */
  const full = (c: RallyChoice, r: NonNullable<typeof rally>, s: AcceptSetup): RallyChoice => ({ ...c, players: playersFor(r, c.sides, s, ids) });

  const refresh = async () => {
    await Promise.all([opsQ.refetch(), recQ.refetch()]);
    void qc.invalidateQueries({ queryKey: ['analysis-data'] });
  };
  const run = async (fn: () => Promise<void>) => { setBusy(true); setMsg(null); onError(null); try { await fn(); } catch (e) { onError(e); } finally { setBusy(false); await refresh(); } };

  if (boot.isLoading || opsQ.isLoading || recQ.isLoading) return <section className="panel"><div className="panel-body"><div className="skeleton" style={{ height: 120 }} /></div></section>;
  if (!b || !state || !rules) return <section className="panel" data-testid="vp-accept"><div className="panel-body"><div className="alert alert-error">No se pudo cargar el partido: {String(boot.error ?? opsQ.error ?? '')}</div></div></section>;

  const ctxOf = (batchId: string): AcceptContext => ({ videoId, engine: ENGINE, batchId, baseMs: originMs ?? Date.parse(b.match.scheduledAt) });
  const prefixFor = (r: typeof rally, ctx: AcceptContext): PlannedOp[] => {
    if (!needsSet || !r || !setup) return [];
    const court = firstServe ?? firstServeOf(r);
    return court ? [setStartOp(teamOf(court, setup), new Date(ctx.baseMs + Math.max(0, r.startMs - 1)).toISOString())] : [];
  };

  /** Backup → record → write → finish (or record the partial write so it can be undone). */
  const commit = async (kind: 'rally' | 'lote', planned: PlannedOp[], rallies: { startMs: number; endMs: number }[], threshold: number | null, batchId: string, label: string) => {
    const sim = simulate(ops, planned, b.dictionary, rules);
    const bad = sim.rejected.find((x) => x.opId.startsWith('sim-'));
    if (bad) throw new Error(`El partido no lo admite: ${bad.message}`);
    const withIds = planned.map((p) => ({ ...p, id: crypto.randomUUID() }));
    await acceptanceApi.startBatch(videoId, {
      id: batchId, kind, threshold, matchId, rallies, before: summaryOf(state), backup: { ops }, opIds: withIds.map((o) => o.id),
      summary: { actions: planned.filter((p) => p.payload.type === 'action').length, points: planned.filter((p) => p.payload.type === 'point').length,
        setStart: planned.some((p) => p.payload.type === 'set.start'), label },
    });
    const w = await writeOps(matchId, withIds);
    await acceptanceApi.finishBatch(videoId, batchId, { state: 'hecho', opIds: w.acked, after: summaryOf(sim) });
    if (w.error) throw new Error(`${w.error}. Se escribieron ${w.acked.length} de ${withIds.length}: deshaz el lote.`);
    setMsg(`${label}: aceptado en el partido.`);
  };

  const acceptRally = () => run(async () => {
    if (!rally || !choice || !setup) return;
    if (foreign && !confirmForeign) throw new Error('Confirma primero que quieres añadir acciones a un partido que ya tiene acciones registradas.');
    const batchId = crypto.randomUUID();
    const ctx = ctxOf(batchId);
    const planned = rallyOps(rally, full(choice, rally, setup), setup, b.dictionary, ctx);
    if (planned.problems.length) throw new Error(planned.problems.join(' · '));
    const prefix = prefixFor(rally, ctx);
    if (needsSet && !prefix.length) throw new Error('Indica qué equipo saca primero en el set.');
    await commit('rally', [...prefix, ...planned.ops], [{ startMs: rally.startMs, endMs: rally.endMs }], null, batchId, `Rally ${cursor + 1}`);
  });

  const lot = lotPreview();
  function lotPreview() {
    if (!lotCfg.enabled || !rally || !setup || state!.phase === 'finished') return null;
    const ctx = ctxOf('preview');
    return lotPlan(decoded, cursor, lotCfg.threshold, setup, b!.dictionary, rules!, ops, ctx, prefixFor(rally, ctx), ids);
  }
  const acceptLot = () => run(async () => {
    if (!rally || !setup || !lotCfg.enabled) return;
    if (foreign && !confirmForeign) throw new Error('Confirma primero que quieres añadir acciones a un partido que ya tiene acciones registradas.');
    const batchId = crypto.randomUUID();
    const ctx = ctxOf(batchId);
    const plan = lotPlan(decoded, cursor, lotCfg.threshold, setup, b.dictionary, rules, ops, ctx, prefixFor(rally, ctx), ids);
    if (!plan.rallies.length) throw new Error(plan.stop ?? 'Nada que aceptar');
    const rs = plan.rallies.map((x) => decoded.rallies[x.index]!).map((r) => ({ startMs: r.startMs, endMs: r.endMs }));
    await commit('lote', plan.ops, rs, lotCfg.threshold, batchId, `Lote de ${plan.rallies.length} rallies (${cursor + 1}–${cursor + plan.rallies.length})`);
  });

  const undo = (bt: AcceptBatch) => run(async () => {
    if (!confirm(`¿Deshacer «${bt.summary.label ?? 'el lote'}»? Se anulan sus ${bt.opIds.length} operaciones en el partido.`)) return;
    const present = new Set(ops.map((o) => o.id));
    const targets = [...bt.opIds].reverse().filter((id) => present.has(id) && !state.voided.includes(id));
    const voids = targets.map((targetId) => ({ id: crypto.randomUUID(), createdAt: new Date().toISOString(), payload: { type: 'void' as const, targetId } }));
    const w = voids.length ? await writeOps(matchId, voids) : { acked: [], error: null };
    if (w.error) throw new Error(`${w.error}. Se anularon ${w.acked.length} de ${voids.length}.`);
    await acceptanceApi.finishBatch(videoId, bt.id, { state: 'deshecho', undoOpIds: w.acked });
    setMsg(`«${bt.summary.label ?? 'Lote'}» deshecho: el partido volvió a como estaba antes.`);
  });

  const skip = () => run(async () => { if (rally) await acceptanceApi.skip(videoId, { startMs: rally.startMs, endMs: rally.endMs }, true); });
  // Only the most recent decision can be taken back while it is a skip (rallies go in in order).
  const lastProcessed = [...processed].sort((x, y) => y.endMs - x.endMs)[0];
  const lastSkip = lastProcessed && (rec?.skipped ?? []).find((x) => x.startMs === lastProcessed.startMs) ? lastProcessed : null;
  const unskip = () => run(async () => { if (lastSkip) await acceptanceApi.skip(videoId, { startMs: lastSkip.startMs, endMs: lastSkip.endMs }, false); });
  const setNear = (t: Side) => run(async () => { await acceptanceApi.setup(videoId, { matchId, nearTeam: t }); });
  const setLot = (l: { enabled?: boolean; threshold?: number }) => {
    setLotEdit((x) => ({ ...x, ...l }));
    return run(async () => {
      try { await acceptanceApi.setup(videoId, { matchId, lot: l }); } catch (e) { setLotEdit({}); throw e; }
    });
  };

  const set = state.sets.at(-1);
  const lastLive = [...(rec?.batches ?? [])].reverse().find((x) => x.state !== 'deshecho');
  const accepted = live.flatMap((x) => x.rallies).length;
  const inc = choice?.include ?? [];
  const chosenActs = rally ? rally.actions.filter((a) => inc.includes(a.id)).sort((x, y) => x.ms - y.ms) : [];
  const lastId = chosenActs.at(-1)?.id;
  const lastEval = lastId ? choice?.evaluations?.[lastId] : undefined;
  const lastSkill = chosenActs.at(-1)?.skill;
  const terminal = lastId && lastEval && lastSkill ? findSkill(b.dictionary, lastSkill)?.evaluations.find((e) => e.code === lastEval)?.outcome !== 'continue' : false;
  const preview = rally && choice && setup ? rallyOps(rally, full(choice, rally, setup), setup, b.dictionary, ctxOf('preview')) : null;
  const patch = (p: Partial<RallyChoice>) => setChoice((c) => (c ? { ...c, ...p } : c));

  return (
    <section className="panel" data-testid="vp-accept">
      <div className="panel-head"><h2>Aceptar en el partido</h2><div className="spacer" />
        <span className="badge" data-testid="accept-score">{set ? `Set ${set.number} · ${b.match.homeShort} ${set.score.H} – ${set.score.A} ${b.match.awayShort}` : 'Sin sets'}{state.phase === 'finished' ? ' · terminado' : ''}</span>
      </div>
      <div className="panel-body stack">
        <div className="faint">Nada entra al partido sin que lo aceptes. Va rally por rally, en el orden del video: el equipo sale del lado de la cancha, el jugador sale de los
          seguimientos que identificaste en «Jugadores» (si no, queda «sin identificar») y la calificación «sin calificar» salvo que la elijas (las acciones sin calificar cuentan aparte, fuera de intentos y porcentajes).</div>
        {msg && <div className="text-success" data-testid="accept-msg">{msg}</div>}
        {foreign > 0 && <label className="alert alert-warning check" data-testid="accept-foreign">
          <input type="checkbox" checked={confirmForeign} onChange={(e) => setConfirmForeign(e.target.checked)} />
          Este partido ya tiene {foreign} acciones registradas a mano. Lo que aceptes se añade al final del registro, después de ellas.</label>}

        <div className="row-wrap" data-testid="accept-near">
          <span>En este set, el <b>lado cercano</b> de la cámara es:</span>
          {(['H', 'A'] as Side[]).map((t) => (
            <button key={t} type="button" className={`btn btn-sm ${nearTeam === t ? 'btn-tinted' : ''}`} aria-pressed={nearTeam === t} disabled={busy} onClick={() => setNear(t)} data-testid={`near-${t}`}>{team(t)}</button>
          ))}
        </div>
        {!setup && <div className="vision-hint">Elige qué equipo está en el lado cercano de la cámara: de ahí sale el equipo de cada acción.</div>}

        {setup && state.phase === 'finished' && <div className="alert alert-info">El partido terminó ({state.setsWon.H}-{state.setsWon.A} en sets): no admite más rallies.</div>}
        {setup && state.phase === 'between_sets' && set && <div className="vision-hint" data-testid="accept-between">
          Set {set.number} terminado ({set.score.H}-{set.score.A}). El siguiente rally aceptado empieza el set {set.number + 1}; los equipos cambian de lado:
          {' '}<button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => setNear(other(setup.nearTeam))} data-testid="accept-swap">El lado cercano ahora es {team(other(setup.nearTeam))}</button></div>}

        {setup && state.phase !== 'finished' && (rally && choice ? (
          <div className="accept-rally stack" data-testid="accept-rally">
            <div className="row-wrap"><b>Rally {cursor + 1} de {decoded.rallies.length}</b>
              <span className="faint">{fmtMs(rally.startMs)}–{fmtMs(rally.endMs)}{rally.flags.length ? ` · ${rally.flags.join(', ')}` : ''}</span><div className="spacer" />
              <button className="btn btn-sm btn-ghost" onClick={() => seek(Math.max(0, rally.startMs - 500))}>Ver el rally</button>
            </div>
            {needsSet && <div className="row-wrap" data-testid="accept-first-serve"><span>Empieza el set {(set?.number ?? 0) + (state.phase === 'between_sets' || !set ? 1 : 0)}. Saca primero:</span>
              {(['near', 'far'] as CourtSide[]).map((c) => (
                <label key={c} className="check"><input type="radio" name="fs" checked={firstServe === c} onChange={() => setFirstServe(c)} /> {team(teamOf(c, setup))}</label>
              ))}
              {firstServeOf(rally) && <span className="faint">(deducido del saque del rally)</span>}</div>}
            <div className="table-wrap">
              <table className="table table-compact accept-table">
                <thead><tr><th aria-label="Aceptar" /><th>Momento</th><th>Acción</th><th>Equipo</th><th>Jugador</th><th className="num">Conf.</th><th>Estado</th><th>Calificación</th></tr></thead>
                <tbody>{planRally(rally).map(({ action: a, writable, why }) => {
                  const on = inc.includes(a.id);
                  const court = a.side ?? choice.sides?.[a.id] ?? null;
                  const w = a.track != null ? who[a.track] : undefined;
                  const clash = !!w?.team && !!court && teamOf(court, setup) !== w.team;
                  const evals = findSkill(b.dictionary, a.skill)?.evaluations ?? [];
                  const isLast = a.id === lastId;
                  return (
                    <tr key={a.id} className={on ? '' : 'faint'} data-testid="accept-action" data-track={a.track ?? ''} data-ms={a.ms}>
                      <td><input type="checkbox" checked={on} disabled={a.status === 'pendiente'} title={why ?? undefined} aria-label={`Aceptar ${VISION_SKILL_LABEL[a.skill]} en ${fmtMs(a.ms)}`}
                        onChange={(e) => patch({ include: e.target.checked ? [...inc, a.id] : inc.filter((x) => x !== a.id) })} /></td>
                      <td><button className="link" onClick={() => seek(Math.max(0, a.ms - 1500))}>{fmtMs(a.ms)}</button></td>
                      <td><b>{VISION_SKILL_LABEL[a.skill]}</b>{!writable && <div className="faint">{why}</div>}</td>
                      <td>{a.side ? team(teamOf(a.side, setup)) : (
                        <select className="input input-sm" value={court ?? ''} aria-label="Lado de la acción" onChange={(e) => patch({ sides: { ...choice.sides, [a.id]: e.target.value as CourtSide } })}>
                          <option value="">¿Lado?</option><option value="near">{team(teamOf('near', setup))} (cerca)</option><option value="far">{team(teamOf('far', setup))} (lejos)</option>
                        </select>)}{!a.side && court && w?.team && !clash && <div className="faint">{w.confirmed ? 'por el jugador' : 'por el color, revísalo'}</div>}</td>
                      <td data-testid="accept-player">{!w ? <span className="faint">sin identificar</span> : clash
                        ? <span className="text-warning" title="El seguimiento está identificado en el otro equipo: la acción queda sin jugador">{w.confirmed ? w.label : 'color'} es de {team(w.team!)} ≠ lado</span>
                        : w.confirmed && w.playerId ? <b>{w.label}</b> : <span className="faint">{w.confirmed ? w.label : 'sin identificar'}</span>}</td>
                      <td className="num">{Math.round(a.conf * 100)} %</td>
                      <td><span className={`badge ${STATUS[a.status]![1]}`}>{STATUS[a.status]![0]}</span></td>
                      <td><select className="input input-sm" value={choice.evaluations?.[a.id] ?? UNRATED} disabled={!on} aria-label="Calificación"
                        onChange={(e) => patch({ evaluations: { ...choice.evaluations, [a.id]: e.target.value } })}>
                        <option value={UNRATED}>{UNRATED_DEF.label}</option>
                        {evals.map((ev) => <option key={ev.code} value={ev.code} disabled={ev.outcome !== 'continue' && !isLast}>{ev.label}{ev.outcome === 'point' ? ' (punto)' : ev.outcome === 'error' ? ' (error)' : ''}</option>)}
                      </select></td>
                    </tr>
                  );
                })}</tbody>
              </table>
            </div>
            <div className="row-wrap" data-testid="accept-winner"><span>Ganó el punto:</span>
              {terminal ? <b>{preview?.winner ? team(preview.winner) : '—'} <span className="faint">(lo dice la calificación de la última acción)</span></b>
                : (['near', 'far'] as CourtSide[]).map((c) => (
                  <label key={c} className="check"><input type="radio" name="winner" checked={choice.winner === c} onChange={() => patch({ winner: c })} data-testid={`winner-${c}`} /> {team(teamOf(c, setup))}</label>
                ))}
              {!terminal && deduced && <span className="faint">{deduced.reason}</span>}
            </div>
            {preview && preview.problems.length > 0 && <ul className="reasons">{preview.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
            <div className="row-wrap">
              <button className="btn btn-sm btn-primary" disabled={busy || !preview || preview.problems.length > 0 || (needsSet && !firstServe)} onClick={acceptRally} data-testid="accept-rally-btn">
                Aceptar el rally ({chosenActs.length} {chosenActs.length === 1 ? 'acción' : 'acciones'}{terminal ? '' : ' + el punto'})</button>
              <button className="btn btn-sm btn-ghost" disabled={busy} onClick={skip} data-testid="accept-skip">Saltar este rally</button>
            </div>
          </div>
        ) : <div className="faint" data-testid="accept-done">No quedan rallies de este video por aceptar.</div>)}

        {setup && <details className="accept-lot" open={lotCfg.enabled || undefined} data-testid="accept-lot">
          <summary>Aceptar en lote {lotCfg.enabled ? `(umbral ${Math.round(lotCfg.threshold * 100)} %)` : '(apagado)'}</summary>
          <div className="stack">
            <label className="check"><input type="checkbox" checked={lotCfg.enabled} disabled={busy} onChange={(e) => setLot({ enabled: e.target.checked })} data-testid="lot-enabled" />
              Permitir aceptar varios rallies seguidos de una vez</label>
            {lotCfg.enabled && <>
              <label className="row-wrap">Umbral de confianza: <input type="range" min={0.5} max={0.95} step={0.05} defaultValue={lotCfg.threshold}
                onMouseUp={(e) => setLot({ threshold: Number((e.target as HTMLInputElement).value) })} onKeyUp={(e) => setLot({ threshold: Number((e.target as HTMLInputElement).value) })} aria-label="Umbral" />
                <b className="num">{Math.round(lotCfg.threshold * 100)} %</b></label>
              <div className="faint">Entra un rally solo si todas sus acciones cuentan (automáticas o revisadas), tienen lado y llegan al umbral, y se sabe quién ganó el punto. Para en el primero que no, y al terminar un set.</div>
              {lot && <div data-testid="lot-plan">{lot.rallies.length ? <>Ahora entrarían <b>{lot.rallies.length}</b> rallies ({lot.ops.filter((o) => o.payload.type === 'action').length} acciones).</> : 'Ahora no entraría ningún rally.'}
                {lot.stop && <span className="faint"> Para en: {lot.stop}.</span>}</div>}
              <button className="btn btn-sm btn-tinted" disabled={busy || !lot?.rallies.length || (needsSet && !firstServe)} onClick={acceptLot} data-testid="lot-accept">Aceptar {lot?.rallies.length ?? 0} rallies en lote</button>
            </>}
          </div>
        </details>}

        <div className="faint row-wrap" data-testid="accept-progress">{accepted} de {decoded.rallies.length} rallies aceptados{rec?.skipped.length ? `, ${rec.skipped.length} saltados` : ''}.
          {lastSkip && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={unskip} data-testid="accept-unskip">Recuperar el rally saltado ({fmtMs(lastSkip.startMs)})</button>}</div>
        {(rec?.batches.length ?? 0) > 0 && <div className="vp-list" data-testid="accept-history">
          {[...rec!.batches].reverse().map((bt) => (
            <div key={bt.id} className={`accept-batch ${bt.state === 'deshecho' ? 'undone' : ''}`} data-testid="accept-batch">
              <span><b>{bt.summary.label ?? (bt.kind === 'lote' ? 'Lote' : 'Rally')}</b> · {bt.summary.actions ?? 0} acciones{bt.summary.points ? ` + ${bt.summary.points} ${bt.summary.points === 1 ? 'punto' : 'puntos'}` : ''}{bt.summary.setStart ? ' + inicio de set' : ''}
                {' · '}{new Date(bt.at).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}</span>
              <span className={`badge ${bt.state === 'hecho' ? 'badge-success' : bt.state === 'deshecho' ? '' : 'badge-warning'}`}>{bt.state === 'hecho' ? 'En el partido' : bt.state === 'deshecho' ? 'Deshecho' : 'A medio escribir'}</span>
              <a className="link faint" href={acceptanceApi.backupUrl(videoId, bt.id)} download>Respaldo previo ({bt.backupOps} operaciones)</a>
              {bt.id === lastLive?.id && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => undo(bt)} data-testid="accept-undo">{bt.kind === 'lote' ? 'Deshacer lote' : 'Deshacer'}</button>}
            </div>
          ))}
        </div>}
      </div>
    </section>
  );
}
