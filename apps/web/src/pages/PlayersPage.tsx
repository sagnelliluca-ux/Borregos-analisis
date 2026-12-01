import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { POSITIONS } from '@volleyscope/domain';
import { POSITION_ES } from '../lib/i18n';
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
        <div><div className="eyebrow">Gestión</div><h1 className="large-title">Jugadores</h1><p className="subtitle">Jugadores de Borregos y de los rivales.</p></div>
        <div className="spacer" />
        {canEdit && <button className="btn btn-primary" onClick={() => { create.reset(); setCreating(true); }}>Nuevo jugador</button>}
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <input className="input" style={{ maxWidth: 260 }} placeholder="Buscar por nombre…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar jugadores" />
        <select className="input" style={{ maxWidth: 200 }} value={position} onChange={(e) => setPosition(e.target.value)} aria-label="Filtrar por posición">
          <option value="">Todas las posiciones</option>
          {POSITIONS.map((p) => <option key={p} value={p}>{POSITION_ES[p]}</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Incluir archivados</label>
      </div>
      <ErrorAlert error={error} />
      <div className="panel">
        {isLoading ? <div className="panel-body"><div className="skeleton" style={{ height: 200 }} /></div> : !data?.players.length ? <div className="empty"><b>Sin resultados</b>Prueba con otro nombre o posición.</div> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Nombre</th><th>Posición</th><th className="right">Estatura</th><th>Mano</th><th>Equipos{season ? ` (${season.name})` : ''}</th></tr></thead>
              <tbody>
                {data.players.map((p) => (
                  <tr key={p.id} className={p.archivedAt ? 'inactive' : ''}>
                    <td><Link to={`/players/${p.id}`}><strong>{p.lastName}</strong> {p.firstName}</Link>{p.archivedAt && <span className="badge" style={{ marginLeft: 8 }}>Archivado</span>}</td>
                    <td><PositionBadge position={p.primaryPosition} /> <span className="dim">{POSITION_ES[p.primaryPosition]}</span></td>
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
        <Modal title="Nuevo jugador" onClose={() => setCreating(false)}>
          <PlayerForm submitLabel="Crear jugador" pending={create.isPending} error={create.error} onSubmit={(v) => create.mutate(v)} onCancel={() => setCreating(false)} />
        </Modal>
      )}
    </div>
  );
}
