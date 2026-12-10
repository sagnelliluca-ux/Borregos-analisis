import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  DEFAULT_TRACKING, SLOTS, courtOf, currentServer, expectedNext, findEvaluation, findSkill, other, rotationOf, serveLanding, suggestionAuto,
  type ActionExtras, type LiveSuggestion, type DirectionTracking, type EvaluationDef, type ExtraKey, type OpPayload, type ServePath, type Side, type SkillDef,
} from '@volleyscope/domain';
import { CurrentServerCard, RotationPanel } from '../components/RotationPanel';
import { ServeDraw } from '../components/ServeCourt';
import { deviceToken, clearDeviceToken, defaultDeviceLabel } from '../lib/live/device';
import { useLiveMatch, type Bootstrap } from '../lib/live/useLiveMatch';
import { SetStartPanel, SyncBadge, describeAction, playerIndex, teamColor, teamOf, teamShort, useWide } from '../components/live';
import type { RosterPlayer } from '../lib/live/useLiveMatch';
import { POSITION_ABBR_ES } from '../lib/i18n';
import { BrandLogo, Icon, Splash, Switch } from '../components/ui';
import { VisionSuggestions } from '../components/VisionSuggestions';

/** player → skill → evaluation (saves). Serve/attack with direction on: evaluation → arrow, saved when the finger lifts. */
type Step = 'player' | 'skill' | 'result' | 'arrow';
interface Draft { playerId?: string | null; skill?: string; evaluation?: string; extras: ActionExtras }
interface Settings { auto: boolean; ask: Record<ExtraKey, boolean> }

const DEFAULT_SETTINGS: Settings = { auto: true, ask: { startZone: false, endZone: false, type: false, blockers: false } };
const EXTRA_LABEL: Record<ExtraKey, string> = { startZone: 'Zona de origen', endZone: 'Zona de destino', type: 'Tipo', blockers: 'Bloqueadores' };

function load<T>(key: string, fallback: T): T {
  try { const v = localStorage.getItem(key); return v ? { ...fallback, ...JSON.parse(v) } : fallback; } catch { return fallback; }
}
function save(key: string, v: unknown) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* storage unavailable */ } }

export function ScoutController() {
  const { matchId } = useParams() as { matchId: string };
  const token = useMemo(() => deviceToken(matchId), [matchId]);
  const live = useLiveMatch(matchId, token, defaultDeviceLabel());
  const { boot, bootError, snap, state, sync } = live;

  if (bootError) {
    const unauthorized = bootError.status === 401 || bootError.status === 403;
    return (
      <div className="scout"><div className="scout-center">
        <BrandLogo height={48} />
        <h1>{unauthorized ? 'Este dispositivo no está conectado al partido' : 'No se pudo cargar el partido'}</h1>
        <p className="dim">{bootError.message}</p>
        <Link className="register-btn" style={{ display: 'grid', placeItems: 'center' }} to="/join" onClick={() => clearDeviceToken(matchId)}>Unirse con código</Link>
      </div></div>
    );
  }
  if (!boot || !state || !sync || !snap) return <Splash label="Cargando partido" />;
  if (snap.status === 'revoked') {
    return (
      <div className="scout"><div className="scout-center">
        <BrandLogo height={48} />
        <SyncBadge status="revoked" pending={snap.pendingCount} />
        <h1>Acceso cerrado</h1>
        <p className="dim">{snap.lastError ?? 'El organizador cerró la sesión de este partido.'}</p>
        {snap.pendingCount > 0 && <p style={{ color: 'var(--warning)' }}>{snap.pendingCount} acciones de este dispositivo no llegaron a enviarse. Siguen guardadas aquí.</p>}
        <Link className="register-btn" style={{ display: 'grid', placeItems: 'center' }} to="/join" onClick={() => clearDeviceToken(matchId)}>Unirse de nuevo</Link>
      </div></div>
    );
  }
  return <Controller boot={boot} live={live} token={token} />;
}

function Controller({ boot, live, token }: { boot: Bootstrap; live: ReturnType<typeof useLiveMatch>; token: string | null }) {
  const state = live.state!;
  const snap = live.snap!;
  const sync = live.sync!;
  const wide = useWide();
  const matchId = boot.match.id;
  const players = useMemo(() => playerIndex(boot), [boot]);

  const [side, setSideRaw] = useState<Side>(() => load(`vs.side.${matchId}`, { v: 'H' as Side }).v);
  const setSide = (s: Side) => { setSideRaw(s); save(`vs.side.${matchId}`, { v: s }); reset(); };
  const [settings, setSettingsRaw] = useState<Settings>(() => load('vs.scoutSettings', DEFAULT_SETTINGS));
  const setSettings = (s: Settings) => { setSettingsRaw(s); save('vs.scoutSettings', s); };
  const [draftState, setDraft] = useState<Draft>({ extras: {} });
  const [stepState, setStep] = useState<Step>('player');
  const [menu, setMenu] = useState(false);
  const [toast, setToast] = useState<{ text: string; opId: string; warn?: boolean } | null>(null);
  const toastTimer = useRef<number | null>(null);

  const set = state.sets[state.sets.length - 1];
  const canWrite = boot.you.canWrite;

  // ───── Automatic flow: the next expected team/action comes from the recorded events ─────
  const [skipped, setSkipped] = useState<string | null>(null);
  const [override, setOverride] = useState<string | null>(null);
  const rawExp = settings.auto ? expectedNext(state, boot.dictionary) : null;
  const lastRallyId = state.rallies[state.rallies.length - 1]?.id ?? '';
  const exp = rawExp?.mirror && skipped === lastRallyId && set
    ? { side: set.servingSide, skills: ['serve'], mirror: false, reason: 'Saque' } as typeof rawExp
    : rawExp;
  const expKey = exp ? `${exp.side}|${exp.skills.join(',')}|${state.actions.length}|${state.rallies.length}|${exp.mirror}` : '';
  const restricted = !!exp && exp.side === side;
  const allowedSkill = (k: string) => !restricted || exp!.skills.includes(k);
  const allowedEval = (k: string, e: string) => !restricted || !exp!.evaluations?.[k] || exp!.evaluations[k]!.includes(e);
  const idle = stepState === 'player' && draftState.playerId === undefined;
  useEffect(() => {
    if (!exp || !idle || override === expKey || exp.side === side) return;
    setSideRaw(exp.side);
    save(`vs.side.${matchId}`, { v: exp.side });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expKey, idle]);
  const manualSide = (s: Side) => { setOverride(expKey); setSide(s); };
  const askExtras = (s?: SkillDef) => (s?.extras ?? []).filter((k) => settings.ask[k] && (k !== 'type' || s?.types?.length));

  // ───── Server: always the player in P1 of the serving team (rules engine). Not selectable by hand. ─────
  // Which directions this set asks for (chosen before the set, the same on every device).
  const track = set?.track ?? DEFAULT_TRACKING;
  const wantsArrow = (k?: string) => (k === 'serve' && track.serve) || (k === 'attack' && track.attack);
  const cs = currentServer(state);
  const serverOfSide = (s: Side) => (cs && cs.side === s && set?.lineups[s] ? cs.playerId : null);
  const serverId = serverOfSide(side);
  const serveExpected = restricted && exp!.skills.length === 1 && exp!.skills[0] === 'serve';
  // Serve expected and the server known: the screen IS "server + serve" (derived, so it never races a save).
  // A camera suggestion whose team is not known waits for the scouter to choose team and player.
  const [pendingSug, setPendingSug] = useState<{ s: LiveSuggestion; videoId: string } | null>(null);
  const autoServe = idle && !pendingSug && serveExpected && !!serverId;
  const draft: Draft = autoServe ? { ...draftState, playerId: serverId, skill: 'serve' } : draftState;
  const step: Step = autoServe ? 'result' : stepState;
  const skill = draft.skill ? findSkill(boot.dictionary, draft.skill) : undefined;
  const skillBlocked = (k: string) => k === 'serve' && !!serverOfSide(side) && draft.playerId !== serverOfSide(side);

  function reset() { setDraft({ extras: {} }); setStep('player'); }

  function showToast(text: string, opId: string, warn = false) {
    setToast({ text, opId, warn });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }

  async function record(payload: OpPayload, text: string) {
    const id = await sync.record(payload);
    navigator.vibrate?.(15);
    showToast(text, id);
    return id;
  }

  async function register(d: Draft = draft) {
    if (d.playerId === undefined || !d.skill || !d.evaluation) return;
    const extras = Object.fromEntries(Object.entries(d.extras).filter(([, v]) => v != null && v !== '')) as ActionExtras;
    const desc = describeAction(boot, players, { playerId: d.playerId, skill: d.skill, evaluation: d.evaluation });
    reset(); // ready for the next action at once; the op is already queued locally
    await record({ type: 'action', side, playerId: d.playerId, skill: d.skill, evaluation: d.evaluation, ...(Object.keys(extras).length ? { extras } : {}) },
      `${desc.who} · ${desc.skill} · ${desc.result}`);
  }

  function pickPlayer(id: string | null) {
    if (pendingSug) {
      setDraft({ playerId: id, skill: pendingSug.s.skill, extras: { auto: suggestionAuto(pendingSug.s, pendingSug.videoId) } });
      setStep('result');
      setPendingSug(null);
      return;
    }
    // Only one possible action (e.g. the reception after a serve): skip straight to its result.
    if (restricted && exp!.skills.length === 1 && !(exp!.skills[0] === 'serve' && serverId && id !== serverId)) {
      const s = findSkill(boot.dictionary, exp!.skills[0]!);
      if (s) {
        const evals = s.evaluations.filter((e) => allowedEval(s.key, e.code));
        if (evals.length === 1) { choose({ playerId: id, skill: s.key, extras: {} }, s, evals[0]!); return; }
        setDraft({ playerId: id, skill: s.key, extras: {} }); setStep('result'); return;
      }
    }
    setDraft({ playerId: id, extras: {} }); setStep('skill');
  }
  /** Tapping the evaluation saves the action at once (no extra confirmation step). */
  function choose(base: Draft, _s: SkillDef | undefined, e: EvaluationDef, arrowDone = false) {
    // Serve / attack with direction tracking on for this set: after the evaluation the court takes the
    // whole column; lifting the finger saves.
    if (wantsArrow(base.skill) && !arrowDone && base.playerId !== undefined) {
      setDraft({ ...base, evaluation: e.code });
      setStep('arrow');
      return;
    }
    const extras = { ...base.extras };
    // The drawn serve gives the landing zone unless the scout set one explicitly.
    const drawn = base.skill === 'serve' ? extras.serve : base.skill === 'attack' ? extras.attack : null;
    if (drawn && extras.endZone == null) {
      const l = serveLanding(drawn);
      if (l.kind === 'in') extras.endZone = l.zone;
    }
    void register({ ...base, extras, evaluation: e.code });
  }
  /** A suggestion from the camera: team, player and action filled in; the scouter chooses the result (that saves it). */
  function applySuggestion(s: LiveSuggestion, videoId: string) {
    // Team unknown (no camera calibration, or no serve seen yet in the set): never guessed — the scouter chooses it.
    if (!s.team) { reset(); setPendingSug({ s, videoId }); return; }
    setPendingSug(null);
    if (s.team !== side) { setSideRaw(s.team); save(`vs.side.${matchId}`, { v: s.team }); setOverride(expKey); }
    setDraft({ playerId: s.playerId ?? null, skill: s.skill, extras: { auto: suggestionAuto(s, videoId) } });
    setStep('result');
  }
  function pickSkill(s: SkillDef) {
    // Changing the action of a camera suggestion keeps where it came from, as corrected by the scouter.
    setDraft((d) => ({ ...d, skill: s.key, evaluation: undefined, extras: d.extras.auto ? { auto: { ...d.extras.auto, review: d.extras.auto.review === 'confirmada' && s.key !== d.skill ? 'corregida' : d.extras.auto.review } } : {} }));
    setStep('result');
  }
  function pickResult(e: EvaluationDef) { choose(draft, skill, e); }
  function savePath(path: ServePath | null) {
    const e = skill?.evaluations.find((x) => x.code === draft.evaluation);
    const key = draft.skill === 'attack' ? 'attack' : 'serve';
    if (e) choose({ ...draft, extras: { ...draft.extras, [key]: path } }, skill, e, true);
  }
  function back() {
    if (step === 'arrow') setStep('result');
    else if (step === 'result') setStep(draft.skill === 'serve' && serveExpected && serverId ? 'result' : 'skill');
    else if (step === 'skill') setStep('player');
  }

  /** Undo the most recent op from THIS device that is still in effect. */
  async function undoLast() {
    const voided = new Set(state.voided);
    const mine = snap.ops
      .filter((o) => o.deviceId === sync.deviceId && o.status !== 'rejected' && o.payload.type !== 'void' && o.payload.type !== 'amend' && !voided.has(o.id))
      .sort((a, b) => b.deviceSeq - a.deviceSeq)[0];
    if (!mine) { showToast('Nada que deshacer en este dispositivo', '', true); return; }
    await sync.record({ type: 'void', targetId: mine.id });
    setToast({ text: '↶ Última acción anulada', opId: '' });
  }

  // Feedback when one of this device's ops is rejected by the match rules (e.g. set already over).
  const lastRejected = state.rejected.find((r) => r.opId === toast?.opId);
  useEffect(() => {
    if (lastRejected) setToast({ text: `No aplicado: ${lastRejected.message}`, opId: '', warn: true });
  }, [lastRejected]);

  // ───── Header ─────
  const header = (
    <div className="scout-top">
      <SyncBadge status={snap.status} pending={snap.pendingCount} />
      <div className="scout-score" aria-label="Marcador">
        <span className="tm">{boot.match.homeShort}</span>
        {set?.servingSide === 'H' && set.winner == null && <span className="serve-dot" title="Saca" />}
        <span data-testid="score-home">{set?.score.H ?? 0}</span>–<span data-testid="score-away">{set?.score.A ?? 0}</span>
        {set?.servingSide === 'A' && set.winner == null && <span className="serve-dot" title="Saca" />}
        <span className="tm">{boot.match.awayShort}</span>
        <span className="sets">S{set?.number ?? 1} · {state.setsWon.H}-{state.setsWon.A}</span>
      </div>
      <div className="side-toggle" role="group" aria-label="Equipo que registras">
        {(['H', 'A'] as const).map((s) => (
          <button key={s} className={side === s ? 'on' : ''} style={{ ['--team' as string]: teamColor(boot, s) }} onClick={() => manualSide(s)} aria-pressed={side === s}>
            {teamShort(boot, s)}
          </button>
        ))}
      </div>
      <div className="scout-tools">
        <Link className="gear" to={`/scout/${matchId}/video`} aria-label="Video del partido" title="Video del partido"><Icon name="video" size={18} /></Link>
        <button className="gear" onClick={() => setMenu(true)} aria-label="Ajustes"><Icon name="sliders" size={18} /></button>
      </div>
    </div>
  );

  const bottom = canWrite && state.phase === 'in_set' && (
    <div className="scout-bottom">
      <button onClick={undoLast}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Icon name="undo" size={16} /> Deshacer</span></button>
      {(['H', 'A'] as const).map((s) => (
        <button key={s} className="pt" onClick={() => record({ type: 'point', side: s }, `+1 punto ${teamShort(boot, s)}`)}>
          + Punto {teamShort(boot, s)}
        </button>
      ))}
    </div>
  );

  let body: React.ReactNode;
  if (!canWrite) {
    body = <div className="scout-center"><h2>Solo lectura</h2><p className="dim">Tu rol permite ver el partido, no registrar acciones.</p></div>;
  } else if (state.phase === 'finished') {
    body = <div className="scout-center"><h1>Partido terminado</h1><p className="live-sets">{boot.match.homeShort} {state.setsWon.H} – {state.setsWon.A} {boot.match.awayShort}</p></div>;
  } else if (state.phase !== 'in_set') {
    body = <div className="scout-setup"><SetStartPanel boot={boot} state={state} canWrite big onStart={(p) => record(p, `Set ${state.sets.length + 1} iniciado`)} /></div>;
  } else {
    body = (
      <>
        {exp && (
          <div className={`flow-banner ${restricted ? '' : 'off'}`} data-testid="flow-banner" style={{ ['--team' as string]: teamColor(boot, exp.side) }}>
            {restricted ? (
              <span>Ahora: <b>{exp.skills.map((k) => findSkill(boot.dictionary, k)?.label ?? k).join(' / ')}</b> de <b>{teamShort(boot, exp.side)}</b>
                {exp.evaluations && Object.values(exp.evaluations)[0]?.length === 1 && <> · <b>{findEvaluation(boot.dictionary, exp.skills[0]!, Object.values(exp.evaluations)[0]![0]!)?.label}</b> (elige solo el jugador)</>}
              </span>
            ) : (
              <span>Fuera de la secuencia: le toca a <b>{teamShort(boot, exp.side)}</b> ({exp.reason.toLowerCase()}). Todas las acciones disponibles.</span>
            )}
            <span style={{ flex: 1 }} />
            {exp.mirror && <button className="chip" onClick={() => setSkipped(lastRallyId)}>Omitir</button>}
            {!restricted && <button className="chip" onClick={() => { setOverride(null); setSide(exp.side); }}>Volver a {teamShort(boot, exp.side)}</button>}
          </div>
        )}
        <VisionSuggestions boot={boot} state={state} vision={snap.vision} token={token} onUse={applySuggestion} />
        {pendingSug && (
          <div className="flow-banner vision-pending" data-testid="vision-pending">
            <span>Sugerencia de la cámara: <b>{findSkill(boot.dictionary, pendingSug.s.skill)?.label ?? pendingSug.s.skill}</b>. No se sabe de qué equipo:
              elige el equipo arriba y el jugador (o «Equipo»).</span>
            <span style={{ flex: 1 }} />
            <button className="chip" onClick={() => setPendingSug(null)}>Cancelar</button>
          </div>
        )}
        <div className="scout-status">
          <CurrentServerCard boot={boot} state={state} compact={!wide} />
          <RotationPanel boot={boot} state={state} side={side} canWrite={canWrite} compact={!wide} onRecord={(p, t) => void record(p, t)} />
        </div>
        {!wide && (
          <div className="scout-crumbs">
            {step !== 'player' && !(step === 'result' && serveExpected && serverId) && <button className="back" onClick={back}>‹ Atrás</button>}
            <Crumbs boot={boot} draft={draft} players={players} side={side} />
          </div>
        )}
        <div className={`scout-body ${wide ? 'wide' : ''}`}>
          {(wide || step === 'player') && (
            <section aria-label="Jugador">
              <div className="scout-col-title">1 · Jugador · {teamShort(boot, side)}{set ? ` · Rot P${rotationOf(set, side)}` : ''}</div>
              <PlayerGrid boot={boot} side={side} state={state} selected={draft.playerId} serverId={serveExpected ? serverId : null} onPick={pickPlayer} />
            </section>
          )}
          {(wide || step === 'skill') && (
            <section aria-label="Acción">
              <div className="scout-col-title">2 · Acción</div>
              <div className={`big-grid ${wide ? '' : 'two'}`} style={wide ? { gridTemplateColumns: '1fr 1fr' } : undefined}>
                {boot.dictionary.skills.map((s) => (
                  <button key={s.key} className={`big-btn skill-btn ${draft.skill === s.key ? 'selected' : ''} ${restricted && allowedSkill(s.key) ? 'expected' : ''}`} disabled={draft.playerId === undefined || !allowedSkill(s.key) || skillBlocked(s.key)} onClick={() => pickSkill(s)}>
                    {s.label.toUpperCase()}
                  </button>
                ))}
              </div>
            </section>
          )}
          {(wide || step === 'result' || step === 'arrow') && step === 'arrow' && skill && (
            <section aria-label={skill.key === 'attack' ? 'Dirección del remate' : 'Dirección del saque'} className="arrow-step">
              <div className="scout-col-title">4 · {skill.key === 'attack' ? 'Dirección del remate' : 'Dirección del saque'} <span style={{ textTransform: 'none', letterSpacing: 0 }}>— se guarda al soltar</span></div>
              <div className="arrow-head">
                <span className={`arrow-eval tone-${findEvaluation(boot.dictionary, skill.key, draft.evaluation ?? '')?.tone ?? 'neutral'}`}>{findEvaluation(boot.dictionary, skill.key, draft.evaluation ?? '')?.label}</span>
                <button className="chip" onClick={() => setStep('result')}>Cambiar</button>
                <span style={{ flex: 1 }} />
                <button className="chip" onClick={() => savePath(null)} data-testid="serve-skip">Guardar sin dirección</button>
              </div>
              <ServeDraw fill value={null} onChange={(p) => { if (p) savePath(p); }} color={teamColor(boot, side)} mode={skill.key === 'attack' ? 'attack' : 'serve'}
                receiver={teamShort(boot, other(side))} server={(() => { const p = draft.playerId ? players.get(draft.playerId) : null; return p ? `#${p.jerseyNumber} ${p.lastName}` : teamShort(boot, side); })()} />
            </section>
          )}
          {(wide || step === 'result') && step !== 'arrow' && (
            <section aria-label="Resultado">
              {(wide || step === 'result') && (
                <>
                  <div className="scout-col-title">3 · Resultado{skill ? ` · ${skill.label}` : ''} <span style={{ textTransform: 'none', letterSpacing: 0 }}>— {wantsArrow(skill?.key) ? 'después dibuja la flecha' : 'se guarda al tocar'}</span></div>
                  {skill && askExtras(skill).length > 0 && draft.playerId !== undefined && (
                    <div style={{ marginBottom: 12 }}><Extras skill={skill} keys={askExtras(skill)} value={draft.extras} onChange={(extras) => setDraft((d) => ({ ...d, extras }))} /></div>
                  )}
                  {!skill ? <div className="faint" style={{ padding: 8 }}>Elige jugador y acción.</div> : (
                    <div className="big-grid" style={{ gridTemplateColumns: '1fr' }}>
                      {skill.evaluations.map((e) => (
                        <button key={e.code} className={`big-btn result-btn tone-${e.tone} ${draft.evaluation === e.code ? 'selected' : ''}`} disabled={!allowedEval(skill.key, e.code)} onClick={() => pickResult(e)}>
                          <span className="label">{e.label}</span>
                          <span className="sub">{e.outcome === 'point' ? `+1 ${teamShort(boot, side)}` : e.outcome === 'error' ? `+1 ${teamShort(boot, other(side))}` : 'sigue el rally'}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </section>
          )}
        </div>
      </>
    );
  }

  return (
    <div className="scout" data-wide={wide}>
      {header}
      {body}
      {bottom}
      {toast && (
        <div className={`scout-toast ${toast.warn ? 'warn' : ''}`} role="status">
          <span>{toast.text}</span>
          {toast.opId && <button onClick={async () => { await sync.record({ type: 'void', targetId: toast.opId }); setToast({ text: '↶ Anulada', opId: '' }); }}>Deshacer</button>}
        </div>
      )}
      {menu && <SettingsSheet settings={settings} onChange={setSettings} onClose={() => setMenu(false)} boot={boot} presence={snap.presence.length} track={track} />}
    </div>
  );
}

function Crumbs({ boot, draft, players, side }: { boot: Bootstrap; draft: Draft; players: Map<string, RosterPlayer>; side: Side }) {
  if (draft.playerId === undefined) return <span>Elige jugador de <strong>{teamShort(boot, side)}</strong></span>;
  const p = draft.playerId ? players.get(draft.playerId) : null;
  const parts = [p ? `#${p.jerseyNumber} ${p.lastName}` : 'Equipo'];
  if (draft.skill) parts.push(findSkill(boot.dictionary, draft.skill)?.label ?? draft.skill);
  if (draft.skill && draft.evaluation) parts.push(findEvaluation(boot.dictionary, draft.skill, draft.evaluation)?.label ?? draft.evaluation);
  return <span>{parts.map((x, i) => <span key={i}>{i > 0 && ' › '}<strong>{x}</strong></span>)}</span>;
}

function PlayerGrid({ boot, side, state, selected, serverId, onPick }: {
  boot: Bootstrap; side: Side; state: NonNullable<ReturnType<typeof useLiveMatch>['state']>; selected?: string | null; serverId?: string | null; onPick: (id: string | null) => void;
}) {
  const [showBench, setShowBench] = useState(false);
  const team = teamOf(boot, side);
  const color = teamColor(boot, side);
  const lineup = state.sets[state.sets.length - 1]?.lineups[side];
  // Players physically on court, by rotational position (the libero stands in for the player it replaced).
  const court = lineup ? courtOf(lineup.slots, lineup.libero) : {};
  const courtIds = lineup ? SLOTS.map((s) => court[s]).filter((x): x is string => !!x) : [];
  const liberoIds = (lineup?.liberos ?? []).filter((id) => !courtIds.includes(id));
  const byId = new Map(team.roster.map((p) => [p.playerId, p]));
  const primary = lineup
    ? [...courtIds, ...liberoIds].map((id) => byId.get(id)).filter((p): p is RosterPlayer => !!p)
    : team.roster;
  const bench = lineup ? team.roster.filter((p) => !courtIds.includes(p.playerId) && !liberoIds.includes(p.playerId)) : [];

  const btn = (p: RosterPlayer, isBench = false) => (
    <button key={p.playerId} className={`big-btn player-btn ${isBench ? 'bench' : ''} ${selected === p.playerId ? 'selected' : ''} ${serverId === p.playerId ? 'expected' : ''}`}
      style={{ ['--team' as string]: color }} onClick={() => onPick(p.playerId)} aria-label={`${p.jerseyNumber} ${p.firstName} ${p.lastName}`}>
      <span className="num">{p.jerseyNumber}</span>
      <span className="who"><b>{p.lastName}</b><span className="sub">{p.firstName} · {POSITION_ABBR_ES[p.position]}{serverId === p.playerId ? ' · SACA' : ''}</span></span>
    </button>
  );
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {team.roster.length === 0 && <div className="faint" style={{ fontSize: 14 }}>Este equipo no tiene plantilla: registra sus acciones como «Equipo».</div>}
      <div className="big-grid">
        {primary.map((p) => btn(p))}
        <button className={`big-btn team-btn ${selected === null ? 'selected' : ''}`} onClick={() => onPick(null)}>
          EQUIPO<span className="sub">sin jugador</span>
        </button>
      </div>
      {bench.length > 0 && (
        <>
          <button className="chip" style={{ alignSelf: 'flex-start' }} onClick={() => setShowBench((x) => !x)}>{showBench ? 'Ocultar banco' : `Banco (${bench.length})`}</button>
          {showBench && <div className="big-grid">{bench.map((p) => btn(p, true))}</div>}
        </>
      )}
    </div>
  );
}

function ZonePicker({ value, onChange }: { value?: number | null; onChange: (z: number | null) => void }) {
  // Seen from behind the attacking team's baseline: front row 4-3-2 (net on top), back row 5-6-1.
  return (
    <div className="zone-pick">
      <div className="net" />
      {[4, 3, 2, 5, 6, 1].map((z) => (
        <button key={z} className={value === z ? 'on' : ''} onClick={() => onChange(value === z ? null : z)} aria-pressed={value === z}>{z}</button>
      ))}
    </div>
  );
}

function Extras({ skill, keys, value, onChange }: { skill: SkillDef; keys: ExtraKey[]; value: ActionExtras; onChange: (v: ActionExtras) => void }) {
  const set = (k: keyof ActionExtras, v: unknown) => onChange({ ...value, [k]: v });
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="scout-col-title">4 · Detalles (opcional)</div>
      {keys.includes('type') && skill.types && (
        <div><div className="dim" style={{ marginBottom: 6 }}>{EXTRA_LABEL.type}</div>
          <div className="chips">{skill.types.map((t) => <button key={t.code} className={`chip ${value.type === t.code ? 'on' : ''}`} onClick={() => set('type', value.type === t.code ? null : t.code)}>{t.label}</button>)}</div>
        </div>
      )}
      {(keys.includes('startZone') || keys.includes('endZone')) && (
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          {keys.includes('startZone') && <div><div className="dim" style={{ marginBottom: 6 }}>{EXTRA_LABEL.startZone}</div><ZonePicker value={value.startZone} onChange={(z) => set('startZone', z)} /></div>}
          {keys.includes('endZone') && <div><div className="dim" style={{ marginBottom: 6 }}>{EXTRA_LABEL.endZone}</div><ZonePicker value={value.endZone} onChange={(z) => set('endZone', z)} /></div>}
        </div>
      )}
      {value.startZone && value.endZone && <div className="dim">Dirección: zona {value.startZone} → zona {value.endZone}</div>}
      {keys.includes('blockers') && (
        <div><div className="dim" style={{ marginBottom: 6 }}>{EXTRA_LABEL.blockers}</div>
          <div className="chips">{[0, 1, 2, 3].map((n) => <button key={n} className={`chip ${value.blockers === n ? 'on' : ''}`} onClick={() => set('blockers', value.blockers === n ? null : n)}>{n}</button>)}</div>
        </div>
      )}
    </div>
  );
}

function SettingsSheet({ settings, onChange, onClose, boot, presence, track }: { settings: Settings; onChange: (s: Settings) => void; onClose: () => void; boot: Bootstrap; presence: number; track: DirectionTracking }) {
  return (
    <div className="sheet" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-label="Ajustes del controlador">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}><h2 style={{ fontSize: 22 }}>Ajustes de registro</h2><div style={{ flex: 1 }} /><BrandLogo height={28} /></div>
        <p className="faint" style={{ margin: 0, fontSize: 13 }}>{boot.match.homeName} – {boot.match.awayName} · {presence} dispositivo{presence === 1 ? '' : 's'} conectado{presence === 1 ? '' : 's'}</p>
        <div className="toggle-row" data-testid="track-info"><span>Direcciones en este set<br /><span className="faint" style={{ fontSize: 13 }}>Se eligen antes de cada set, en la pantalla de alineación.</span></span>
          <span className="dim">Saque: <b>{track.serve ? 'sí' : 'no'}</b> · Remate: <b>{track.attack ? 'sí' : 'no'}</b></span></div>
        <p className="faint" style={{ margin: 0, fontSize: 13 }}>Cada acción se guarda al tocar su valoración. «Deshacer» la anula en todos los dispositivos.</p>
        <div className="toggle-row"><span>Cambio automático de equipo (saque → recepción del rival…)</span>
          <Switch label="Cambio automático de equipo" checked={settings.auto} onChange={(v) => onChange({ ...settings, auto: v })} /></div>
        <h3 style={{ marginTop: 8 }}>Detalles opcionales a pedir</h3>
        {(Object.keys(EXTRA_LABEL) as ExtraKey[]).map((k) => (
          <div key={k} className="toggle-row"><span>{EXTRA_LABEL[k]}</span>
            <Switch label={EXTRA_LABEL[k]} checked={settings.ask[k]} onChange={(v) => onChange({ ...settings, ask: { ...settings.ask, [k]: v } })} /></div>
        ))}
        <p className="faint" style={{ margin: 0, fontSize: 13 }}>La rotación se calcula automáticamente a partir de la alineación y del marcador.</p>
        <button className="register-btn" style={{ minHeight: 56, fontSize: 17, marginTop: 10 }} onClick={onClose}>Listo</button>
      </div>
    </div>
  );
}
