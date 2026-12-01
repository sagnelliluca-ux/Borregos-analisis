import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { POSITION_LABEL } from '@volleyscope/domain';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import type { Membership, Player } from '../lib/types';
import { ErrorAlert, Jersey, Modal, PositionBadge, StatTile } from '../components/ui';
import { PlayerForm, type PlayerInput } from '../components/forms';

function age(birth: string | null): number | null {
  if (!birth) return null;
  const b = new Date(birth), n = new Date();
  return n.getFullYear() - b.getFullYear() - (n < new Date(n.getFullYear(), b.getMonth(), b.getDate()) ? 1 : 0);
}

export function PlayerDetailPage() {
  const { id } = useParams() as { id: string };
  const { canEdit } = useAuth();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const q = useQuery({ queryKey: ['player', id], queryFn: () => api.get<{ player: Player; memberships: Membership[]; scoutedMatches: number }>(`/players/${id}`) });
  const update = useMutation({
    mutationFn: (v: PlayerInput & { archived?: boolean }) => api.patch(`/players/${id}`, v),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['player', id] }); qc.invalidateQueries({ queryKey: ['players'] }); qc.invalidateQueries({ queryKey: ['roster'] }); setEditing(false); },
  });
  if (q.error) return <div className="page"><ErrorAlert error={q.error} /></div>;
  if (!q.data) return <div className="page faint">Loading…</div>;
  const { player: p, memberships, scoutedMatches } = q.data;
  const current = memberships.find((m) => m.isActive);

  return (
    <div className="page">
      <div className="page-head">
        {current && <Jersey n={current.jerseyNumber} color={current.teamColor} />}
        <div>
          <div className="faint" style={{ fontSize: 12 }}><Link to="/players">Players</Link></div>
          <h1>{p.firstName} {p.lastName} {p.archivedAt && <span className="badge">Archived</span>}</h1>
          <div className="dim"><PositionBadge position={p.primaryPosition} /> {POSITION_LABEL[p.primaryPosition]}{current ? ` · ${current.teamName}` : ''}</div>
        </div>
        <div className="spacer" />
        {canEdit && <>
          <button className="btn" onClick={() => { update.reset(); setEditing(true); }}>Edit</button>
          <button className="btn" disabled={update.isPending} onClick={() => update.mutate({ ...p, archived: !p.archivedAt })}>{p.archivedAt ? 'Restore' : 'Archive'}</button>
        </>}
      </div>
      {!editing && <ErrorAlert error={update.error} />}
      <div className="grid grid-4">
        <StatTile label="Height" value={p.heightCm ? <>{p.heightCm}<span className="dim" style={{ fontSize: 14 }}> cm</span></> : '—'} />
        <StatTile label="Age" value={age(p.birthDate) ?? '—'} />
        <StatTile label="Dominant hand" value={p.dominantHand === 'L' ? 'Left' : p.dominantHand === 'R' ? 'Right' : '—'} />
        <StatTile label="Scouted matches" value={scoutedMatches} hint="Performance statistics are computed from scouted events" />
      </div>
      <div className="panel">
        <div className="panel-head"><h2>Team history</h2></div>
        {memberships.length === 0 ? <div className="empty">Not on any roster yet. Add the player from a team’s roster page.</div> : (
          <table className="table">
            <thead><tr><th>Season</th><th>Team</th><th>#</th><th>Role</th><th>Status</th></tr></thead>
            <tbody>
              {memberships.map((m) => (
                <tr key={m.id} className={m.isActive ? '' : 'inactive'}>
                  <td>{m.seasonName}</td>
                  <td><Link to={`/teams/${m.teamId}`} style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><span className="team-dot" style={{ background: m.teamColor }} />{m.teamName}</Link></td>
                  <td className="num">{m.jerseyNumber}</td>
                  <td><PositionBadge position={m.position} /> {m.isCaptain && <span className="badge badge-accent">C</span>}</td>
                  <td>{m.isActive ? 'Active' : 'Inactive'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {p.notes && <div className="panel"><div className="panel-head"><h2>Notes</h2></div><div className="panel-body" style={{ whiteSpace: 'pre-wrap' }}>{p.notes}</div></div>}
      {editing && (
        <Modal title="Edit player" onClose={() => setEditing(false)}>
          <PlayerForm initial={p} submitLabel="Save" pending={update.isPending} error={update.error} onSubmit={(v) => update.mutate(v)} onCancel={() => setEditing(false)} />
        </Modal>
      )}
    </div>
  );
}
