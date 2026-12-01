import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { POSITIONS, type Position } from '@volleyscope/domain';
import { POSITION_ES } from '../lib/i18n';
import { api, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useSeason } from '../lib/season';
import type { Player, RosterEntry, Team } from '../lib/types';
import { ErrorAlert, Field, Jersey, Modal, PositionBadge } from '../components/ui';
import { PlayerForm, TeamForm, type PlayerInput, type TeamInput } from '../components/forms';
import { LineupEditor } from './LineupEditor';

export function TeamDetailPage() {
  const { id } = useParams() as { id: string };
  const { canEdit } = useAuth();
  const { season } = useSeason();
  const qc = useQueryClient();
  const [tab, setTab] = useState<'roster' | 'lineup'>('roster');
  const [editing, setEditing] = useState(false);

  const teamQ = useQuery({ queryKey: ['team', id], queryFn: () => api.get<{ team: Team }>(`/teams/${id}`) });
  const rosterQ = useQuery({
    queryKey: ['roster', id, season?.id],
    enabled: !!season,
    queryFn: () => api.get<{ roster: RosterEntry[] }>(`/teams/${id}/roster${qs({ seasonId: season!.id })}`),
  });
  const update = useMutation({
    mutationFn: (v: TeamInput & { archived?: boolean }) => api.patch<{ team: Team }>(`/teams/${id}`, v),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['team', id] }); qc.invalidateQueries({ queryKey: ['teams'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); setEditing(false); },
  });

  const team = teamQ.data?.team;
  if (teamQ.error) return <div className="page"><ErrorAlert error={teamQ.error} /></div>;
  if (!team) return <div className="page"><div className="skeleton" style={{ height: 80 }} /><div className="skeleton" style={{ height: 320 }} /></div>;
  const roster = rosterQ.data?.roster ?? [];

  return (
    <div className="page">
      <div className="page-head">
        <div className="team-abbr" style={{ background: team.color, width: 64, height: 64, fontSize: 18, borderRadius: 18 }}>{team.shortName}</div>
        <div>
          <div className="crumbs"><Link to="/teams">Equipos</Link> › {team.isOwnTeam ? 'Borregos' : 'Rival'}</div>
          <h1 className="large-title">{team.name} {team.archivedAt && <span className="badge">Archivado</span>}</h1>
          {(team.club || team.category) && <p className="subtitle">{[team.club, team.category].filter(Boolean).join(' · ')}</p>}
        </div>
        <div className="spacer" />
        {canEdit && <>
          <button className="btn" onClick={() => { update.reset(); setEditing(true); }}>Editar equipo</button>
          <button className="btn" disabled={update.isPending} onClick={() => update.mutate({ ...team, archived: !team.archivedAt })}>
            {team.archivedAt ? 'Restaurar' : 'Archivar'}
          </button>
        </>}
      </div>
      {!editing && <ErrorAlert error={update.error} />}

      {!season ? (
        <div className="panel empty"><b>Las plantillas pertenecen a una temporada</b><Link to="/settings" className="link">Crea una temporada</Link> para empezar.</div>
      ) : (
        <>
          <div className="tabs" role="tablist">
            <button role="tab" className={`tab ${tab === 'roster' ? 'active' : ''}`} onClick={() => setTab('roster')}>Plantilla · {season.name}</button>
            <button role="tab" className={`tab ${tab === 'lineup' ? 'active' : ''}`} onClick={() => setTab('lineup')}>Alineación inicial</button>
          </div>
          <ErrorAlert error={rosterQ.error} />
          {tab === 'roster' && <RosterPanel team={team} seasonId={season.id} roster={roster} loading={rosterQ.isLoading} />}
          {tab === 'lineup' && <LineupEditor team={team} seasonId={season.id} roster={roster} />}
        </>
      )}

      {editing && (
        <Modal title="Editar equipo" onClose={() => setEditing(false)}>
          <TeamForm initial={team} submitLabel="Guardar" pending={update.isPending} error={update.error}
            onSubmit={(v) => update.mutate(v)} onCancel={() => setEditing(false)} />
        </Modal>
      )}
    </div>
  );
}

function RosterPanel({ team, seasonId, roster, loading }: { team: Team; seasonId: string; roster: RosterEntry[]; loading: boolean }) {
  const { canEdit } = useAuth();
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [editEntry, setEditEntry] = useState<RosterEntry | null>(null);
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['roster', team.id] });
    qc.invalidateQueries({ queryKey: ['lineup', team.id] });
    qc.invalidateQueries({ queryKey: ['teams'] });
    qc.invalidateQueries({ queryKey: ['players'] });
    qc.invalidateQueries({ queryKey: ['dashboard'] });
  };
  const patch = useMutation({
    mutationFn: ({ entryId, ...b }: { entryId: string } & Partial<RosterEntry>) => api.patch(`/teams/${team.id}/roster/${entryId}`, b),
    onSuccess: () => { invalidate(); setEditEntry(null); },
  });
  const remove = useMutation({
    mutationFn: (entryId: string) => api.del(`/teams/${team.id}/roster/${entryId}`),
    onSuccess: invalidate,
  });

  const active = roster.filter((r) => r.isActive).length;
  return (
    <div className="panel">
      <div className="panel-head">
        <h2>Plantilla</h2><span className="faint num" style={{ fontSize: 13 }}>{active} activos{roster.length > active ? ` · ${roster.length - active} inactivos` : ''}</span>
        <div className="spacer" />
        {canEdit && <button className="btn btn-primary btn-sm" onClick={() => setAdding(true)}>Añadir jugador</button>}
      </div>
      <ErrorAlert error={patch.error || remove.error} />
      {loading ? <div className="panel-body"><div className="skeleton" style={{ height: 160 }} /></div> : roster.length === 0 ? <div className="empty"><b>Plantilla vacía</b>Añade jugadores para esta temporada.</div> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th style={{ width: 56 }}>#</th><th>Jugador</th><th>Posición</th><th className="right">Estatura</th><th>Mano</th><th>Estado</th>{canEdit && <th className="right"><span className="sr-only">Acciones</span></th>}</tr></thead>
            <tbody>
              {roster.map((r) => (
                <tr key={r.id} className={r.isActive ? '' : 'inactive'}>
                  <td><Jersey n={r.jerseyNumber} color={r.isActive ? team.color : 'var(--border-strong)'} /></td>
                  <td><Link to={`/players/${r.playerId}`}><strong>{r.lastName}</strong> {r.firstName}</Link>{r.isCaptain && <span className="badge badge-accent" style={{ marginLeft: 8 }} title="Capitán">C</span>}</td>
                  <td><PositionBadge position={r.position} /> <span className="dim">{POSITION_ES[r.position]}</span></td>
                  <td className="right num">{r.heightCm ?? '—'}</td>
                  <td>{r.dominantHand ?? '—'}</td>
                  <td>{r.isActive ? <span className="badge badge-success">Activo</span> : <span className="badge">Inactivo</span>}</td>
                  {canEdit && (
                    <td className="right" style={{ whiteSpace: 'nowrap' }}>
                      <button className="btn btn-sm btn-ghost" onClick={() => { patch.reset(); setEditEntry(r); }}>Editar</button>
                      <button className="btn btn-sm btn-ghost" onClick={() => patch.mutate({ entryId: r.id, isActive: !r.isActive })}>{r.isActive ? 'Desactivar' : 'Activar'}</button>
                      <button className="btn btn-sm btn-ghost" style={{ color: 'var(--danger)' }}
                        onClick={() => confirm(`¿Quitar a #${r.jerseyNumber} ${r.lastName} de esta plantilla? La ficha del jugador se conserva.`) && remove.mutate(r.id)}>Quitar</button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && <AddToRosterModal team={team} seasonId={seasonId} roster={roster} onClose={() => setAdding(false)} onDone={() => { invalidate(); setAdding(false); }} />}
      {editEntry && (
        <Modal title={`Editar #${editEntry.jerseyNumber} ${editEntry.lastName}`} onClose={() => setEditEntry(null)}>
          <EntryForm initial={editEntry} pending={patch.isPending} error={patch.error} onCancel={() => setEditEntry(null)}
            onSubmit={(v) => patch.mutate({ entryId: editEntry.id, ...v })} />
        </Modal>
      )}
    </div>
  );
}

function EntryForm({ initial, onSubmit, onCancel, pending, error }: {
  initial: { jerseyNumber?: number; position: Position; isCaptain?: boolean };
  onSubmit: (v: { jerseyNumber: number; position: Position; isCaptain: boolean }) => void; onCancel: () => void; pending: boolean; error: unknown;
}) {
  const [jersey, setJersey] = useState(initial.jerseyNumber?.toString() ?? '');
  const [position, setPosition] = useState<Position>(initial.position);
  const [captain, setCaptain] = useState(initial.isCaptain ?? false);
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSubmit({ jerseyNumber: Number(jersey), position, isCaptain: captain }); }} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <ErrorAlert error={error} />
      <div className="form-grid">
        <Field label="Número de camiseta"><input className="input" type="number" min={0} max={99} required value={jersey} onChange={(e) => setJersey(e.target.value)} /></Field>
        <Field label="Posición en este equipo">
          <select className="input" value={position} onChange={(e) => setPosition(e.target.value as Position)}>
            {POSITIONS.map((p) => <option key={p} value={p}>{POSITION_ES[p]}</option>)}
          </select>
        </Field>
      </div>
      <label className="check"><input type="checkbox" checked={captain} onChange={(e) => setCaptain(e.target.checked)} /> Capitán del equipo</label>
      <div className="form-actions">
        <button type="button" className="btn" onClick={onCancel}>Cancelar</button>
        <button className="btn btn-primary" disabled={pending}>{pending ? 'Guardando…' : 'Guardar'}</button>
      </div>
    </form>
  );
}

function AddToRosterModal({ team, seasonId, roster, onClose, onDone }: { team: Team; seasonId: string; roster: RosterEntry[]; onClose: () => void; onDone: () => void }) {
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<Player | null>(null);
  const [newPlayer, setNewPlayer] = useState<Player | null>(null);
  const playersQ = useQuery({ queryKey: ['players', 'all'], queryFn: () => api.get<{ players: Player[] }>('/players') });
  const onRoster = new Set(roster.map((r) => r.playerId));
  const candidates = (playersQ.data?.players ?? [])
    .filter((p) => !onRoster.has(p.id))
    .filter((p) => `${p.firstName} ${p.lastName}`.toLowerCase().includes(search.toLowerCase()));

  const createPlayer = useMutation({
    mutationFn: (v: PlayerInput) => api.post<{ player: Player }>('/players', v),
    onSuccess: (r) => setNewPlayer(r.player),
  });
  const add = useMutation({
    mutationFn: (v: { playerId: string; jerseyNumber: number; position: Position; isCaptain: boolean }) => api.post(`/teams/${team.id}/roster`, { seasonId, ...v }),
    onSuccess: onDone,
  });
  const player = mode === 'new' ? newPlayer : picked;
  const takenNumbers = roster.filter((r) => r.isActive).map((r) => r.jerseyNumber).sort((a, b) => a - b);

  return (
    <Modal title={`Añadir jugador a ${team.name}`} onClose={onClose}>
      {!player ? (
        <>
          <div className="tabs" style={{ marginBottom: 16 }}>
            <button className={`tab ${mode === 'existing' ? 'active' : ''}`} onClick={() => setMode('existing')}>Jugador existente</button>
            <button className={`tab ${mode === 'new' ? 'active' : ''}`} onClick={() => setMode('new')}>Nuevo jugador</button>
          </div>
          {mode === 'existing' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <input className="input" placeholder="Buscar jugadores…" value={search} onChange={(e) => setSearch(e.target.value)} autoFocus />
              <div style={{ maxHeight: 300, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                {candidates.length === 0 && <div className="faint" style={{ padding: 8 }}>Ningún jugador coincide. Usa «Nuevo jugador».</div>}
                {candidates.map((p) => (
                  <button key={p.id} className="btn" style={{ justifyContent: 'flex-start', height: 36 }} onClick={() => setPicked(p)}>
                    <PositionBadge position={p.primaryPosition} /> <strong>{p.lastName}</strong> {p.firstName}
                    {p.teams?.length ? <span className="faint" style={{ marginLeft: 'auto', fontSize: 12 }}>{p.teams.map((t) => t.teamShort).join(', ')}</span> : null}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <PlayerForm submitLabel="Continuar" pending={createPlayer.isPending} error={createPlayer.error} onSubmit={(v) => createPlayer.mutate(v)} onCancel={onClose} />
          )}
        </>
      ) : (
        <>
          <p style={{ marginTop: 0 }}><PositionBadge position={player.primaryPosition} /> <strong>{player.lastName}</strong> {player.firstName}</p>
          {takenNumbers.length > 0 && <p className="faint" style={{ fontSize: 12 }}>Números en uso: <span className="num">{takenNumbers.join(', ')}</span></p>}
          <EntryForm initial={{ position: player.primaryPosition }} pending={add.isPending} error={add.error}
            onCancel={onClose} onSubmit={(v) => add.mutate({ playerId: player.id, ...v })} />
        </>
      )}
    </Modal>
  );
}
