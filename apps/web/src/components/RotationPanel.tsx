import { useState } from 'react';
import {
  COURT_GRID, ROLE_LABEL, ROLE_SHORT, courtOf, currentServer, isBackRow, rotationOf, slotOf,
  type MatchState, type OpPayload, type Side,
} from '@volleyscope/domain';
import type { Bootstrap, RosterPlayer } from '../lib/live/useLiveMatch';
import { POSITION_ABBR_ES } from '../lib/i18n';
import { teamColor, teamOf, teamShort } from './live';

const who = (p: RosterPlayer | undefined) => (p ? `#${p.jerseyNumber} ${p.lastName}` : '—');

/** Current server of the serving team: always the player in rotational position P1 (from the rules engine). */
export function CurrentServerCard({ boot, state, compact }: { boot: Bootstrap; state: MatchState; compact?: boolean }) {
  const cs = currentServer(state);
  if (!cs) return null;
  const set = state.sets[state.sets.length - 1]!;
  const lineup = set.lineups[cs.side];
  const p = cs.playerId ? teamOf(boot, cs.side).roster.find((r) => r.playerId === cs.playerId) : undefined;
  const role = cs.playerId && lineup?.roles?.[cs.playerId];
  return (
    <div className={`server-card ${compact ? 'compact' : ''}`} style={{ ['--team' as string]: teamColor(boot, cs.side) }} data-testid="current-server" data-player={cs.playerId ?? ''}>
      <span className="server-ball" aria-hidden>●</span>
      <div className="server-main">
        <span className="server-k">Saca {teamShort(boot, cs.side)}</span>
        {p ? <b><span className="num">{p.jerseyNumber}</span> {p.firstName} {p.lastName}</b> : <b>{cs.playerId ? 'Jugador' : 'Sin alineación'}</b>}
      </div>
      {p && <span className="server-meta">{role ? ROLE_LABEL[role] : POSITION_ABBR_ES[p.position]} · P1 · Rot {cs.rotation}</span>}
    </div>
  );
}

/**
 * Rotation indicator of one team (net on top: P4 P3 P2 / P5 P6 P1) with the libero standing in for its
 * player, plus the libero replacement controls. Everything comes from the replayed match state.
 */
export function RotationPanel({ boot, state, side, canWrite, onRecord, compact }: {
  boot: Bootstrap; state: MatchState; side: Side; canWrite: boolean; onRecord?: (p: OpPayload, text: string) => void; compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const set = state.sets[state.sets.length - 1];
  const l = set?.lineups[side];
  if (!set || !l) return <div className="rot-panel empty faint" data-testid={`rotation-${side}`}>{teamShort(boot, side)}: sin alineación · rotación {set ? rotationOf(set, side) : '—'}</div>;
  const roster = new Map(teamOf(boot, side).roster.map((r) => [r.playerId, r]));
  const court = courtOf(l.slots, l.libero);
  const serving = set.servingSide === side;
  const color = teamColor(boot, side);
  const liberoName = l.libero ? who(roster.get(l.libero.liberoId)) : null;
  const candidates = ([5, 6, 1] as const).filter((s) => !(s === 1 && serving)).map((s) => l.slots[s]).filter((x): x is string => !!x);
  const benchLibero = l.liberos.find((x) => x !== l.libero?.liberoId);

  return (
    <div className={`rot-panel ${compact ? 'compact' : ''}`} style={{ ['--team' as string]: color }} data-testid={`rotation-${side}`}>
      <div className="rot-head">
        <span className="team-abbr" style={{ background: color, width: 26, height: 26, fontSize: 9 }}>{teamShort(boot, side)}</span>
        <b data-testid={`rotation-indicator-${side}`}>Rotación {rotationOf(set, side)}</b>
        {serving && <span className="badge badge-live">Saca</span>}
        <span style={{ flex: 1 }} />
        {canWrite && onRecord && l.liberos.length > 0 && <button type="button" className="chip" onClick={() => setOpen((x) => !x)} data-testid={`libero-toggle-${side}`}>Líbero{l.libero ? ' ✓' : ''}</button>}
      </div>
      <div className="rot-grid" role="img" aria-label={`Posiciones rotacionales de ${teamShort(boot, side)}`}>
        <div className="rot-net" />
        {COURT_GRID.flat().map((s) => {
          const id = court[s];
          const p = id ? roster.get(id) : undefined;
          const isLib = !!l.libero && id === l.libero.liberoId;
          const role = l.slots[s] ? l.roles?.[l.slots[s]!] : undefined;
          return (
            <div key={s} className={`rot-cell ${s === 1 && serving ? 'server' : ''} ${isLib ? 'libero' : ''}`} data-testid={`rot-${side}-P${s}`} data-player={id ?? ''}>
              <span className="rot-p">P{s}</span>
              <span className="rot-n">{p?.jerseyNumber ?? '?'}</span>
              <span className="rot-r">{isLib ? 'L' : role ? ROLE_SHORT[role] : p ? POSITION_ABBR_ES[p.position] : ''}</span>
            </div>
          );
        })}
      </div>
      {l.libero && <div className="faint rot-note">Líbero {liberoName} en lugar de {who(roster.get(l.libero.replacedId))} (P{slotOf(l.slots, l.libero.replacedId)})</div>}
      {open && canWrite && onRecord && (
        <div className="rot-libero" data-testid={`libero-panel-${side}`}>
          {l.libero ? (
            <>
              <button type="button" className="btn" onClick={() => { onRecord({ type: 'libero', side, direction: 'out', liberoId: l.libero!.liberoId, playerId: l.libero!.replacedId }, `Vuelve ${who(roster.get(l.libero!.replacedId))}`); setOpen(false); }}>
                Sale {liberoName} · vuelve {who(roster.get(l.libero.replacedId))}
              </button>
              {benchLibero && (
                <button type="button" className="btn" onClick={() => { onRecord({ type: 'libero', side, direction: 'in', liberoId: benchLibero, playerId: l.libero!.liberoId }, `Cambio de líbero`); setOpen(false); }}>
                  Cambiar líbero: entra {who(roster.get(benchLibero))}
                </button>
              )}
            </>
          ) : l.liberos.flatMap((lib) => candidates.map((pid) => {
            const s = slotOf(l.slots, pid)!;
            return isBackRow(s) && (
              <button key={lib + pid} type="button" className="btn" data-testid={`libero-in-${roster.get(pid)?.jerseyNumber}`}
                onClick={() => { onRecord({ type: 'libero', side, direction: 'in', liberoId: lib, playerId: pid }, `Entra líbero ${who(roster.get(lib))}`); setOpen(false); }}>
                Líbero {who(roster.get(lib))} por {who(roster.get(pid))} (P{s})
              </button>
            );
          }))}
          <div className="faint" style={{ fontSize: 12 }}>Con el balón fuera de juego. El líbero no saca ni bloquea; sale solo cuando su jugador pasa a la red.</div>
        </div>
      )}
    </div>
  );
}
