import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { POSITIONS, POSITION_LABEL, type Position } from '@volleyscope/domain';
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
  if (!team) return <div className="page faint">Loading…</div>;
  const roster = rosterQ.data?.roster ?? [];

  return (
    <div className="page">
      <div className="page-head">
        <div className="team-abbr" style={{ background: team.color, width: 52, height: 52, fontSize: 15 }}>{team.shortName}</div>
        <div>
          <div className="faint" style={{ fontSize: 12 }}><Link to="/teams">Teams</Link> / {team.isOwnTeam ? 'Own team' : 'Opponent'}</div>
          <h1>{team.name} {team.archivedAt && <span className="badge">Archived</span>}</h1>
          <div className="dim">{[team.club, team.category].filter(Boolean).join(' · ') || '—'}</div>
        </div>
        <div className="spacer" />
        {canEdit && <>
          <button className="btn" onClick={() => { update.reset(); setEditing(true); }}>Edit team</button>
          <button className="btn" disabled={update.isPending} onClick={() => update.mutate({ ...team, archived: !team.archivedAt })}>
            {team.archivedAt ? 'Restore' : 'Archive'}
          </button>
        </>}
      </div>
      {!editing && <ErrorAlert error={update.error} />}

      {!season ? (
        <div className="panel empty">Rosters belong to a season. <Link to="/settings" style={{ color: 'var(--accent)' }}>Create a season</Link> first.</div>
      ) : (
        <>
          <div className="tabs" role="tablist">
            <button role="tab" className={`tab ${tab === 'roster' ? 'active' : ''}`} onClick={() => setTab('roster')}>Roster · {season.name}</button>
            <button role="tab" className={`tab ${tab === 'lineup' ? 'active' : ''}`} onClick={() => setTab('lineup')}>Starting lineup</button>
          </div>
          <ErrorAlert error={rosterQ.error} />
          {tab === 'roster' && <RosterPanel team={team} seasonId={season.id} roster={roster} loading={rosterQ.isLoading} />}
          {tab === 'lineup' && <LineupEditor team={team} seasonId={season.id} roster={roster} />}
        </>
      )}

      {editing && (
        <Modal title="Edit team" onClose={() => setEditing(false)}>
          <TeamForm initial={team} submitLabel="Save" pending={update.isPending} error={update.error}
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
        <h2>Roster</h2><span className="dim num">{active} active{roster.length > active ? ` · ${roster.length - active} inactive` : ''}</span>
        <div className="spacer" />
        {canEdit && <button className="btn btn-primary btn-sm" onClick={() => setAdding(true)}>Add player</button>}
      </div>
      <ErrorAlert error={patch.error || remove.error} />
      {loading ? <div className="empty">Loading…</div> : roster.length === 0 ? <div className="empty">No players on this roster for the selected season.</div> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th style={{ width: 56 }}>#</th><th>Player</th><th>Role</th><th className="right">Height</th><th>Hand</th><th>Status</th>{canEdit && <th className="right">Actions</th>}</tr></thead>
            <tbody>
              {roster.map((r) => (
                <tr key={r.id} className={r.isActive ? '' : 'inactive'}>
                  <td><Jersey n={r.jerseyNumber} color={r.isActive ? team.color : 'var(--border-strong)'} /></td>
                  <td><Link to={`/players/${r.playerId}`}><strong>{r.lastName}</strong> {r.firstName}</Link>{r.isCaptain && <span className="badge badge-accent" style={{ marginLeft: 8 }} title="Captain">C</span>}</td>
                  <td><PositionBadge position={r.position} /> <span className="dim">{POSITION_LABEL[r.position]}</span></td>
                  <td className="right num">{r.heightCm ?? '—'}</td>
                  <td>{r.dominantHand ?? '—'}</td>
                  <td>{r.isActive ? <span className="badge" style={{ color: 'var(--success)' }}>Active</span> : <span className="badge">Inactive</span>}</td>
                  {canEdit && (
                    <td className="right" style={{ whiteSpace: 'nowrap' }}>
                      <button className="btn btn-sm btn-ghost" onClick={() => { patch.reset(); setEditEntry(r); }}>Edit</button>
                      <button className="btn btn-sm btn-ghost" onClick={() => patch.mutate({ entryId: r.id, isActive: !r.isActive })}>{r.isActive ? 'Deactivate' : 'Activate'}</button>
                      <button className="btn btn-sm btn-ghost" style={{ color: 'var(--danger)' }}
                        onClick={() => confirm(`Remove #${r.jerseyNumber} ${r.lastName} from this roster? The player record is kept.`) && remove.mutate(r.id)}>Remove</button>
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
        <Modal title={`Edit #${editEntry.jerseyNumber} ${editEntry.lastName}`} onClose={() => setEditEntry(null)}>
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
        <Field label="Jersey number"><input className="input" type="number" min={0} max={99} required value={jersey} onChange={(e) => setJersey(e.target.value)} /></Field>
        <Field label="Role on this team">
          <select className="input" value={position} onChange={(e) => setPosition(e.target.value as Position)}>
            {POSITIONS.map((p) => <option key={p} value={p}>{POSITION_LABEL[p]}</option>)}
          </select>
        </Field>
      </div>
      <label className="check"><input type="checkbox" checked={captain} onChange={(e) => setCaptain(e.target.checked)} /> Team captain</label>
      <div className="form-actions">
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
        <button className="btn btn-primary" disabled={pending}>{pending ? 'Saving…' : 'Save'}</button>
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
    <Modal title={`Add player to ${team.name}`} onClose={onClose}>
      {!player ? (
        <>
          <div className="tabs" style={{ marginBottom: 12 }}>
            <button className={`tab ${mode === 'existing' ? 'active' : ''}`} onClick={() => setMode('existing')}>Existing player</button>
            <button className={`tab ${mode === 'new' ? 'active' : ''}`} onClick={() => setMode('new')}>New player</button>
          </div>
          {mode === 'existing' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <input className="input" placeholder="Search players…" value={search} onChange={(e) => setSearch(e.target.value)} autoFocus />
              <div style={{ maxHeight: 300, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                {candidates.length === 0 && <div className="faint" style={{ padding: 8 }}>No matching players. Use “New player”.</div>}
                {candidates.map((p) => (
                  <button key={p.id} className="btn" style={{ justifyContent: 'flex-start', height: 36 }} onClick={() => setPicked(p)}>
                    <PositionBadge position={p.primaryPosition} /> <strong>{p.lastName}</strong> {p.firstName}
                    {p.teams?.length ? <span className="faint" style={{ marginLeft: 'auto', fontSize: 12 }}>{p.teams.map((t) => t.teamShort).join(', ')}</span> : null}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <PlayerForm submitLabel="Continue" pending={createPlayer.isPending} error={createPlayer.error} onSubmit={(v) => createPlayer.mutate(v)} onCancel={onClose} />
          )}
        </>
      ) : (
        <>
          <p style={{ marginTop: 0 }}><PositionBadge position={player.primaryPosition} /> <strong>{player.lastName}</strong> {player.firstName}</p>
          {takenNumbers.length > 0 && <p className="faint" style={{ fontSize: 12 }}>Numbers in use: <span className="num">{takenNumbers.join(', ')}</span></p>}
          <EntryForm initial={{ position: player.primaryPosition }} pending={add.isPending} error={add.error}
            onCancel={onClose} onSubmit={(v) => add.mutate({ playerId: player.id, ...v })} />
        </>
      )}
    </Modal>
  );
}
