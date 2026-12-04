import { useEffect, useState, type ReactNode } from 'react';
import { Switch } from './ui';
import { LineupBuilder, draftFromLineup, draftIssues, draftToLineup, type LineupDraft } from './LineupBuilder';
import { DEFAULT_MEDIA, DEFAULT_TRACKING, findEvaluation, findSkill, type DirectionTracking, type MatchMedia, type OpPayload, type Side, type SideLineup, type MatchState } from '@volleyscope/domain';
import type { SyncStatus } from '../lib/live/sync';
import type { Bootstrap, RosterPlayer, TeamBoot } from '../lib/live/useLiveMatch';

const STATUS_TEXT: Record<SyncStatus, string> = {
  connecting: 'Conectando…',
  connected: 'Conectado',
  syncing: 'Sincronizando',
  pending: 'Pendiente',
  offline: 'Sin conexión',
  revoked: 'Acceso cerrado',
};

export function SyncBadge({ status, pending }: { status: SyncStatus; pending: number }) {
  const extra = pending > 0 && status !== 'syncing' ? ` · ${pending}` : '';
  const label = status === 'offline' && pending > 0 ? `Sin conexión · ${pending} pendiente${pending > 1 ? 's' : ''}` : STATUS_TEXT[status] + (status === 'offline' ? '' : extra);
  return <span className={`sync-badge sync-${status}`} role="status" aria-live="polite" data-status={status}>{label}</span>;
}

/** True on screens wide enough to show players, skills and results side by side (iPad landscape, desktop). */
export function useWide(min = 900): boolean {
  const q = `(min-width: ${min}px)`;
  const [wide, setWide] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [q]);
  return wide;
}

export const teamOf = (boot: Bootstrap, side: Side): TeamBoot => (side === 'H' ? boot.home : boot.away);
export const teamName = (boot: Bootstrap, side: Side) => (side === 'H' ? boot.match.homeName : boot.match.awayName);
export const teamShort = (boot: Bootstrap, side: Side) => (side === 'H' ? boot.match.homeShort : boot.match.awayShort);
export const teamColor = (boot: Bootstrap, side: Side) => (side === 'H' ? boot.match.homeColor : boot.match.awayColor);

export function playerIndex(boot: Bootstrap): Map<string, RosterPlayer> {
  return new Map([...boot.home.roster, ...boot.away.roster].map((p) => [p.playerId, p]));
}

export function describeAction(boot: Bootstrap, players: Map<string, RosterPlayer>, a: { playerId: string | null; skill: string; evaluation: string }) {
  const p = a.playerId ? players.get(a.playerId) : null;
  return {
    who: p ? `#${p.jerseyNumber} ${p.lastName}` : 'Equipo',
    skill: findSkill(boot.dictionary, a.skill)?.label ?? a.skill,
    result: findEvaluation(boot.dictionary, a.skill, a.evaluation)?.label ?? a.evaluation,
    tone: findEvaluation(boot.dictionary, a.skill, a.evaluation)?.tone ?? 'neutral',
  };
}

/** Lineup for a new set from the team's saved default (roles saved, or inferred by the rules engine). */
function lineupFromDefault(team: TeamBoot): SideLineup | null {
  return team.defaultLineup ? draftToLineup(draftFromLineup(team.defaultLineup, team.roster)) : null;
}

export function setStartPayload(boot: Bootstrap, firstServe: Side, useLineups: boolean): OpPayload {
  return {
    type: 'set.start', firstServe,
    lineups: { H: useLineups ? lineupFromDefault(boot.home) : null, A: useLineups ? lineupFromDefault(boot.away) : null },
  };
}

/** Everything chosen before a set; shared by the controller (one column) and the match centre (split). */
export interface SetStartModel {
  n: number;
  drafts: Record<Side, LineupDraft>;
  setDraft: (s: Side, d: LineupDraft) => void;
  tab: Side; setTab: (s: Side) => void;
  first: Side | null; setFirst: (s: Side) => void;
  track: DirectionTracking; setTrack: (t: DirectionTracking) => void;
  media: MatchMedia; setMedia: (m: MatchMedia) => void;
  issues: Record<Side, string[]>;
  ready: boolean;
  /** What is still missing, in words (empty when ready). */
  missing: string;
  confirm: () => void;
}

/**
 * Before every set: starting lineup of each team (setter → setter's start → opposite on the diagonal →
 * outsides → middles → liberos), video, directions and who serves first. Nothing is recorded until "Confirmar".
 */
export function useSetStart(boot: Bootstrap, state: MatchState, onStart: (p: OpPayload) => void,
  /** The match centre shows the camera QR / streaming setup as soon as a source is chosen (before confirming). */
  onMediaChange?: (m: MatchMedia) => void): SetStartModel {
  const n = state.sets.length + 1;
  const fresh = (): Choices => {
    const last = state.sets[state.sets.length - 1];
    return {
      n,
      drafts: { H: draftFromLineup(boot.home.defaultLineup, boot.home.roster), A: draftFromLineup(boot.away.defaultLineup, boot.away.roster) },
      // The loser of the previous set serves first is not a rule; the coin toss decides set 1 and 5. Ask every time.
      first: null,
      // Directions to record in this set: chosen here, before the set, for every device.
      track: last?.track ?? DEFAULT_TRACKING,
      // Video of the match (optional): camera source and live stream, kept from the previous set.
      media: last?.media ?? DEFAULT_MEDIA,
    };
  };
  const [stored, setStored] = useState<Choices>(fresh);
  // The match centre keeps this mounted across sets: start from scratch for every new set.
  let c = stored;
  if (stored.n !== n) { c = fresh(); setStored(c); }
  const patch = (p: Partial<Choices>) => setStored((x) => ({ ...(x.n === n ? x : c), ...p }));
  const [tab, setTab] = useState<Side>(ownSide(boot));
  const { drafts, first, track, media } = c;
  const setMedia = (m: MatchMedia) => { const v = { source: m.source, stream: m.source !== 'none' && m.stream }; patch({ media: v }); onMediaChange?.(v); };
  useEffect(() => { onMediaChange?.(media); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const issues = { H: draftIssues(drafts.H), A: draftIssues(drafts.A) };
  const ready = !issues.H.length && !issues.A.length && !!first;
  const missing = [...(['H', 'A'] as const).filter((s) => issues[s].length).map((s) => `${teamShort(boot, s)}: ${issues[s][0]}`), ...(first ? [] : ['Elige qué equipo saca primero'])].join(' · ');
  const confirm = () => {
    if (!ready) return;
    onStart({ type: 'set.start', firstServe: first!, lineups: { H: draftToLineup(drafts.H), A: draftToLineup(drafts.A) }, track, media });
  };
  return {
    n, drafts, setDraft: (s, d) => setStored((x) => { const b = x.n === n ? x : c; return { ...b, drafts: { ...b.drafts, [s]: d } }; }),
    tab, setTab, first, setFirst: (s) => patch({ first: s }), track, setTrack: (t) => patch({ track: t }), media, setMedia,
    issues, ready, missing, confirm,
  };
}

interface Choices { n: number; drafts: Record<Side, LineupDraft>; first: Side | null; track: DirectionTracking; media: MatchMedia }

export const lineupStatus = (m: SetStartModel, s: Side) => (m.drafts[s].mode === 'none' ? 'Sin alineación' : m.issues[s].length ? 'Incompleta' : 'Lista ✓');

/** Team tabs + the 5-1 lineup builder of the selected team. */
export function SetStartLineups({ boot, m }: { boot: Bootstrap; m: SetStartModel }) {
  return (
    <>
      <div className="lb-team-tabs" role="tablist" aria-label="Equipo">
        {(['H', 'A'] as const).map((s) => (
          <button key={s} type="button" role="tab" aria-selected={m.tab === s} className={`lb-team-tab ${m.tab === s ? 'on' : ''}`} onClick={() => m.setTab(s)} data-testid={`lineup-tab-${s}`}>
            <span className="team-abbr" style={{ background: teamColor(boot, s), width: 30, height: 30, fontSize: 10 }}>{teamShort(boot, s)}</span>
            <span className="lb-team-name">{teamName(boot, s)}</span>
            <span className={`st ${m.issues[s].length ? 'bad' : 'ok'}`}>{lineupStatus(m, s)}</span>
          </button>
        ))}
      </div>
      <LineupBuilder key={m.tab} roster={teamOf(boot, m.tab).roster} color={teamColor(boot, m.tab)} label={teamShort(boot, m.tab)}
        value={m.drafts[m.tab]} onChange={(d) => m.setDraft(m.tab, d)} testId={`lineup-builder-${m.tab}`} />
    </>
  );
}

/** Video of the match (optional): no video, phone over Wi-Fi or a camera on this computer; live stream switch. */
export function SetStartMedia({ m, stacked, step, children }: { m: SetStartModel; stacked?: boolean; step?: number; children?: ReactNode }) {
  const { media, setMedia } = m;
  return (
    <div className="lb-q set-start-media" data-testid="media-options">
      <div className="lb-q-title">{step ? `${step} · ` : ''}Video del partido (opcional)</div>
      <div className={`media-choices ${stacked ? 'stacked' : ''}`} role="radiogroup" aria-label="Cámara del partido">
        {([
          ['none', 'Sin video', 'Solo scouting'],
          ['phone', 'Celular', 'Cámara inalámbrica por Wi-Fi (QR)'],
          ['computer', 'Cámara del computador', 'Webcam USB o capturadora HDMI'],
        ] as const).map(([k, t, sub]) => (
          <button key={k} type="button" role="radio" aria-checked={media.source === k} className={`media-choice ${media.source === k ? 'on' : ''}`}
            onClick={() => setMedia({ ...media, source: k })} data-testid={`media-${k}`}>
            <b>{t}</b><span>{sub}</span>
          </button>
        ))}
      </div>
      {children}
      <div className="toggle-row"><span>Transmitir en vivo<br /><span className="faint" style={{ fontSize: 13 }}>
        {media.source === 'none' ? 'Elige primero una cámara.' : 'YouTube, Facebook, Instagram, TikTok… con el marcador. La grabación para el análisis sigue igual.'}</span></span>
        <Switch label="Transmitir en vivo" checked={media.stream} onChange={(v) => setMedia({ ...media, stream: v })} disabled={media.source === 'none'} /></div>
    </div>
  );
}

/** Serve / attack directions recorded on the controllers during this set. */
export function SetStartTrack({ m, short, step }: { m: SetStartModel; short?: boolean; step?: number }) {
  const { track, setTrack } = m;
  return (
    <div className="lb-q set-start-track" data-testid="track-options">
      <div className="lb-q-title">{step ? `${step} · ` : ''}{short ? 'Direcciones en el controlador' : 'Direcciones a registrar en el controlador'}</div>
      <div className="toggle-row"><span>Dirección del saque<br /><span className="faint" style={{ fontSize: 13 }}>Tras valorar el saque se dibuja la flecha.</span></span>
        <Switch label="Registrar dirección del saque" checked={track.serve} onChange={(v) => setTrack({ ...track, serve: v })} /></div>
      <div className="toggle-row"><span>Dirección del remate<br /><span className="faint" style={{ fontSize: 13 }}>Tras valorar el ataque se dibuja la flecha.</span></span>
        <Switch label="Registrar dirección del remate" checked={track.attack} onChange={(v) => setTrack({ ...track, attack: v })} /></div>
    </div>
  );
}

export function SetStartFirstServe({ boot, m, short, step }: { boot: Bootstrap; m: SetStartModel; short?: boolean; step?: number }) {
  return (
    <div className="lb-q">
      <div className="lb-q-title">{step ? `${step} · ` : ''}¿Quién saca primero?</div>
      <div className="big-grid two">
        {(['H', 'A'] as const).map((s) => (
          <button key={s} type="button" className={`big-btn ${m.first === s ? 'selected' : ''}`} style={{ minHeight: short ? 52 : 72 }} aria-pressed={m.first === s} onClick={() => m.setFirst(s)} data-testid={`first-serve-${s}`}>
            <span className="sub" style={{ color: 'var(--text)', fontWeight: 600 }}>{short ? teamShort(boot, s) : teamName(boot, s)} saca</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function SetStartConfirm({ m }: { m: SetStartModel }) {
  return (
    <div className="set-start-confirm">
      <button type="button" className="register-btn" disabled={!m.ready} onClick={m.confirm} data-testid="set-confirm" style={{ opacity: m.ready ? 1 : 0.45 }}>
        Confirmar e iniciar set {m.n}
      </button>
      {!m.ready && <div className="faint" style={{ fontSize: 13, textAlign: 'center' }}>{m.missing}</div>}
    </div>
  );
}

/** One-column set preparation (controller): lineups, video, directions, first serve, confirm. */
export function SetStartPanel({ boot, state, onStart, canWrite, big, onMediaChange }: {
  boot: Bootstrap; state: MatchState; onStart: (p: OpPayload) => void; canWrite: boolean; big?: boolean;
  onMediaChange?: (m: MatchMedia) => void;
}) {
  const m = useSetStart(boot, state, onStart, onMediaChange);
  if (!canWrite) return <div className="faint">Esperando a que se inicie el set {m.n}…</div>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }} data-testid="set-start">
      <div className="set-start-head">
        <div><div className="eyebrow">Set {m.n}</div><h2 style={{ fontSize: big ? 26 : 22 }}>Alineación inicial</h2></div>
        <ol className="set-start-steps faint">
          <li className={m.issues.H.length ? '' : 'done'}>{teamShort(boot, 'H')}</li>
          <li className={m.issues.A.length ? '' : 'done'}>{teamShort(boot, 'A')}</li>
          <li className={m.first ? 'done' : ''}>Saque</li>
          <li>Confirmar</li>
        </ol>
      </div>
      <SetStartLineups boot={boot} m={m} />
      <SetStartMedia m={m} />
      <SetStartTrack m={m} />
      <div className="set-start-foot">
        <SetStartFirstServe boot={boot} m={m} />
        <SetStartConfirm m={m} />
      </div>
    </div>
  );
}

export function pct(x: number | null, digits = 0): string {
  return x == null ? '—' : `${(x * 100).toFixed(digits)}%`;
}
/** Efficiency is shown as a signed decimal, never as a percentage, to keep it distinct. */
export function eff(x: number | null): string {
  return x == null ? '—' : (x >= 0 ? '+' : '') + x.toFixed(2);
}

/** Which side is Borregos: drives the own/rival colour pair. Falls back to home when both or neither are own teams. */
export function ownSide(boot: Bootstrap): Side {
  if (boot.match.awayOwn && !boot.match.homeOwn) return 'A';
  return 'H';
}
