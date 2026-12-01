import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { POSITIONS, POSITION_LABEL } from '@volleyscope/domain';
import { api, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useSeason } from '../lib/season';
import type { Player } from '../lib/types';
import { ErrorAlert, Jersey, Modal, PositionBadge } from '../components/ui';
import { PlayerForm, type PlayerInput } from '../components/forms';

export function PlayersPage() {
  const { canEdit } = useAuth();
  const { season } = useSeason();
  const [q, setQ] = useState('');
  const [position, setPosition] = useState('');
  const [archived, setArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const qc = useQueryClient();
  const nav = useNavigate();

  const { data, error, isLoading } = useQuery({
    queryKey: ['players', { q, position, archived, season: season?.id }],
    queryFn: () => api.get<{ players: Player[] }>(`/players${qs({ q, position, includeArchived: archived && 'true', seasonId: season?.id })}`),
    placeholderData: (prev) => prev,
  });
  const create = useMutation({
    mutationFn: (v: PlayerInput) => api.post<{ player: Player }>('/players', v),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['players'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); nav(`/players/${r.player.id}`); },
  });

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Players</h1><div className="dim">All players in your organization, own and opponents</div></div>
        <div className="spacer" />
        {canEdit && <button className="btn btn-primary" onClick={() => { create.reset(); setCreating(true); }}>New player</button>}
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <input className="input" style={{ maxWidth: 260 }} placeholder="Search by name…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search players" />
        <select className="input" style={{ maxWidth: 200 }} value={position} onChange={(e) => setPosition(e.target.value)} aria-label="Filter by position">
          <option value="">All positions</option>
          {POSITIONS.map((p) => <option key={p} value={p}>{POSITION_LABEL[p]}</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Include archived</label>
      </div>
      <ErrorAlert error={error} />
      <div className="panel">
        {isLoading ? <div className="empty">Loading…</div> : !data?.players.length ? <div className="empty">No players found.</div> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Name</th><th>Position</th><th className="right">Height</th><th>Hand</th><th>Teams{season ? ` (${season.name})` : ''}</th></tr></thead>
              <tbody>
                {data.players.map((p) => (
                  <tr key={p.id} className={p.archivedAt ? 'inactive' : ''}>
                    <td><Link to={`/players/${p.id}`}><strong>{p.lastName}</strong> {p.firstName}</Link>{p.archivedAt && <span className="badge" style={{ marginLeft: 8 }}>Archived</span>}</td>
                    <td><PositionBadge position={p.primaryPosition} /> <span className="dim">{POSITION_LABEL[p.primaryPosition]}</span></td>
                    <td className="right num">{p.heightCm ?? '—'}</td>
                    <td>{p.dominantHand ?? '—'}</td>
                    <td style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {p.teams?.length ? p.teams.map((t) => (
                        <Link key={t.teamId + t.seasonId} to={`/teams/${t.teamId}`} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                          <Jersey n={t.jerseyNumber} color={t.teamColor} /><span className="dim" style={{ fontSize: 12 }}>{t.teamShort}</span>
                        </Link>
                      )) : <span className="faint">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {creating && (
        <Modal title="New player" onClose={() => setCreating(false)}>
          <PlayerForm submitLabel="Create player" pending={create.isPending} error={create.error} onSubmit={(v) => create.mutate(v)} onCancel={() => setCreating(false)} />
        </Modal>
      )}
    </div>
  );
}
