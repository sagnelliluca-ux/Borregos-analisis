import { useEffect, useState } from 'react';
import { Switch } from './ui';
import { findEvaluation, findSkill, type OpPayload, type Side, type SideLineup, type MatchState } from '@volleyscope/domain';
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

/** Lineup for a new set from the team's saved default (setter detected from roster roles). */
function lineupFromDefault(team: TeamBoot): SideLineup | null {
  if (!team.defaultLineup) return null;
  const slots = team.defaultLineup.slots as SideLineup['slots'];
  const roles = new Map(team.roster.map((r) => [r.playerId, r.position]));
  const setterId = Object.values(slots).find((id) => id && roles.get(id) === 'setter') ?? null;
  return { slots, liberos: team.defaultLineup.liberos, setterId };
}

export function setStartPayload(boot: Bootstrap, firstServe: Side, useLineups: boolean): OpPayload {
  return {
    type: 'set.start', firstServe,
    lineups: { H: useLineups ? lineupFromDefault(boot.home) : null, A: useLineups ? lineupFromDefault(boot.away) : null },
  };
}

/** "Who serves first" panel shown before every set; works on touch and desktop. */
export function SetStartPanel({ boot, state, onStart, canWrite, big }: {
  boot: Bootstrap; state: MatchState; onStart: (p: OpPayload) => void; canWrite: boolean; big?: boolean;
}) {
  const [useLineups, setUseLineups] = useState(true);
  const n = state.sets.length + 1;
  const hasDefaults = !!(boot.home.defaultLineup || boot.away.defaultLineup);
  if (!canWrite) return <div className="faint">Esperando a que se inicie el set {n}…</div>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div><div className="eyebrow">Set {n}</div><h2 style={{ fontSize: big ? 26 : 18 }}>¿Quién saca primero?</h2></div>
      <div className="big-grid two">
        {(['H', 'A'] as const).map((s) => (
          <button key={s} className="big-btn" style={{ minHeight: 110 }} onClick={() => onStart(setStartPayload(boot, s, useLineups))}>
            <span className="team-abbr" style={{ background: teamColor(boot, s), width: 40, height: 40, fontSize: 12, marginBottom: 6 }}>{teamShort(boot, s)}</span>
            <span className="sub" style={{ color: 'var(--text)', fontWeight: 600 }}>{teamName(boot, s)} saca</span>
          </button>
        ))}
      </div>
      {hasDefaults && (
        <div className="toggle-row" style={{ textAlign: 'left' }}>
          <span>Usar alineaciones iniciales guardadas<br /><span className="faint" style={{ fontSize: 13 }}>
            {(['H', 'A'] as const).map((s) => `${teamShort(boot, s)}: ${teamOf(boot, s).defaultLineup ? 'sí' : 'no definida'}`).join(' · ')}
          </span></span>
          <Switch label="Usar alineaciones guardadas" checked={useLineups} onChange={setUseLineups} />
        </div>
      )}
      {!hasDefaults && <p className="faint" style={{ margin: 0, fontSize: 13 }}>Sin alineaciones guardadas: el marcador y el saque funcionan igual; la rotación se cuenta por número de rotaciones.</p>}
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
