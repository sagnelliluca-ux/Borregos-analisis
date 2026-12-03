import { useEffect, useState } from 'react';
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

/**
 * Before every set: starting lineup of each team (setter → setter's start → opposite on the diagonal →
 * outsides → middles → liberos) and who serves first. Nothing is recorded until "Confirmar".
 */
export function SetStartPanel({ boot, state, onStart, canWrite, big, onMediaChange }: {
  boot: Bootstrap; state: MatchState; onStart: (p: OpPayload) => void; canWrite: boolean; big?: boolean;
  /** The match centre shows the camera QR / streaming setup as soon as a source is chosen (before confirming). */
  onMediaChange?: (m: MatchMedia) => void;
}) {
  const n = state.sets.length + 1;
  const [drafts, setDrafts] = useState<Record<Side, LineupDraft>>(() => ({
    H: draftFromLineup(boot.home.defaultLineup, boot.home.roster), A: draftFromLineup(boot.away.defaultLineup, boot.away.roster),
  }));
  const [tab, setTab] = useState<Side>(ownSide(boot));
  // The loser of the previous set serves first is not a rule; the coin toss decides set 1 and 5. Ask every time.
  const [first, setFirst] = useState<Side | null>(null);
  // Directions to record in this set: chosen here, before the set, for every device.
  const [track, setTrack] = useState<DirectionTracking>(() => state.sets[state.sets.length - 1]?.track ?? DEFAULT_TRACKING);
  // Video of the match (optional): camera source and live stream, kept from the previous set.
  const [media, setMediaRaw] = useState<MatchMedia>(() => state.sets[state.sets.length - 1]?.media ?? DEFAULT_MEDIA);
  const setMedia = (m: MatchMedia) => { const v = { source: m.source, stream: m.source !== 'none' && m.stream }; setMediaRaw(v); onMediaChange?.(v); };
  useEffect(() => { onMediaChange?.(media); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!canWrite) return <div className="faint">Esperando a que se inicie el set {n}…</div>;
  const issues = { H: draftIssues(drafts.H), A: draftIssues(drafts.A) };
  const ready = !issues.H.length && !issues.A.length && !!first;
  const confirm = () => {
    if (!ready) return;
    onStart({ type: 'set.start', firstServe: first!, lineups: { H: draftToLineup(drafts.H), A: draftToLineup(drafts.A) }, track, media });
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }} data-testid="set-start">
      <div className="set-start-head">
        <div><div className="eyebrow">Set {n}</div><h2 style={{ fontSize: big ? 26 : 22 }}>Alineación inicial</h2></div>
        <ol className="set-start-steps faint">
          <li className={issues.H.length ? '' : 'done'}>{teamShort(boot, 'H')}</li>
          <li className={issues.A.length ? '' : 'done'}>{teamShort(boot, 'A')}</li>
          <li className={first ? 'done' : ''}>Saque</li>
          <li>Confirmar</li>
        </ol>
      </div>
      <div className="lb-team-tabs" role="tablist" aria-label="Equipo">
        {(['H', 'A'] as const).map((s) => (
          <button key={s} type="button" role="tab" aria-selected={tab === s} className={`lb-team-tab ${tab === s ? 'on' : ''}`} onClick={() => setTab(s)} data-testid={`lineup-tab-${s}`}>
            <span className="team-abbr" style={{ background: teamColor(boot, s), width: 30, height: 30, fontSize: 10 }}>{teamShort(boot, s)}</span>
            {teamName(boot, s)}
            <span className={`st ${issues[s].length ? 'bad' : 'ok'}`}>{drafts[s].mode === 'none' ? 'Sin alineación' : issues[s].length ? 'Incompleta' : 'Lista ✓'}</span>
          </button>
        ))}
      </div>
      <LineupBuilder key={tab} roster={teamOf(boot, tab).roster} color={teamColor(boot, tab)} label={teamShort(boot, tab)}
        value={drafts[tab]} onChange={(d) => setDrafts((x) => ({ ...x, [tab]: d }))} testId={`lineup-builder-${tab}`} />
      <div className="lb-q set-start-media" data-testid="media-options">
        <div className="lb-q-title">Video del partido (opcional)</div>
        <div className="media-choices" role="radiogroup" aria-label="Cámara del partido">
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
        <div className="toggle-row"><span>Transmitir en vivo<br /><span className="faint" style={{ fontSize: 13 }}>
          {media.source === 'none' ? 'Elige primero una cámara.' : 'YouTube, Facebook, Instagram, TikTok… con el marcador. La grabación para el análisis sigue igual.'}</span></span>
          <Switch label="Transmitir en vivo" checked={media.stream} onChange={(v) => setMedia({ ...media, stream: v })} disabled={media.source === 'none'} /></div>
      </div>
      <div className="lb-q set-start-track" data-testid="track-options">
        <div className="lb-q-title">Direcciones a registrar en el controlador</div>
        <div className="toggle-row"><span>Dirección del saque<br /><span className="faint" style={{ fontSize: 13 }}>Tras valorar el saque se dibuja la flecha.</span></span>
          <Switch label="Registrar dirección del saque" checked={track.serve} onChange={(v) => setTrack((t) => ({ ...t, serve: v }))} /></div>
        <div className="toggle-row"><span>Dirección del remate<br /><span className="faint" style={{ fontSize: 13 }}>Tras valorar el ataque se dibuja la flecha.</span></span>
          <Switch label="Registrar dirección del remate" checked={track.attack} onChange={(v) => setTrack((t) => ({ ...t, attack: v }))} /></div>
      </div>
      <div className="set-start-foot">
      <div className="lb-q">
        <div className="lb-q-title">¿Quién saca primero?</div>
        <div className="big-grid two">
          {(['H', 'A'] as const).map((s) => (
            <button key={s} type="button" className={`big-btn ${first === s ? 'selected' : ''}`} style={{ minHeight: 72 }} aria-pressed={first === s} onClick={() => setFirst(s)} data-testid={`first-serve-${s}`}>
              <span className="sub" style={{ color: 'var(--text)', fontWeight: 600 }}>{teamName(boot, s)} saca</span>
            </button>
          ))}
        </div>
      </div>
      <div className="set-start-confirm">
        <button type="button" className="register-btn" disabled={!ready} onClick={confirm} data-testid="set-confirm" style={{ opacity: ready ? 1 : 0.45 }}>
          Confirmar e iniciar set {n}
        </button>
        {!ready && <div className="faint" style={{ fontSize: 13, textAlign: 'center' }}>
          {[...(['H', 'A'] as const).filter((s) => issues[s].length).map((s) => `${teamShort(boot, s)}: ${issues[s][0]}`), ...(first ? [] : ['Elige qué equipo saca primero'])].join(' · ')}
        </div>}
      </div>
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
