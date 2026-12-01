import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { POSITION_ES } from '../lib/i18n';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import type { Membership, Player } from '../lib/types';
import { ErrorAlert, Jersey, Modal, PositionBadge, StatTile } from '../components/ui';
import { PlayerForm, type PlayerInput } from '../components/forms';
import { PlayerVideoSection } from '../components/video/PlayerVideo';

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
  if (!q.data) return <div className="page"><div className="skeleton" style={{ height: 90 }} /><div className="skeleton" style={{ height: 120 }} /></div>;
  const { player: p, memberships, scoutedMatches } = q.data;
  const current = memberships.find((m) => m.isActive);

  return (
    <div className="page">
      <div className="page-head">
        {current && <span className="jersey" style={{ background: current.teamColor, minWidth: 64, height: 64, borderRadius: 18, fontSize: 28 }}>{current.jerseyNumber}</span>}
        <div>
          <div className="crumbs"><Link to="/players">Jugadores</Link></div>
          <h1 className="large-title">{p.firstName} {p.lastName} {p.archivedAt && <span className="badge">Archivado</span>}</h1>
          <p className="subtitle"><PositionBadge position={p.primaryPosition} /> {POSITION_ES[p.primaryPosition]}{current ? ` · ${current.teamName}` : ''}</p>
        </div>
        <div className="spacer" />
        {canEdit && <>
          <button className="btn" onClick={() => { update.reset(); setEditing(true); }}>Editar</button>
          <button className="btn" disabled={update.isPending} onClick={() => update.mutate({ ...p, archived: !p.archivedAt })}>{p.archivedAt ? 'Restaurar' : 'Archivar'}</button>
        </>}
      </div>
      {!editing && <ErrorAlert error={update.error} />}
      <div className="grid grid-4">
        <StatTile label="Estatura" value={p.heightCm ? <>{p.heightCm}<span className="dim" style={{ fontSize: 14 }}> cm</span></> : '—'} />
        <StatTile label="Edad" value={age(p.birthDate) ?? '—'} />
        <StatTile label="Mano dominante" value={p.dominantHand === 'L' ? 'Izquierda' : p.dominantHand === 'R' ? 'Derecha' : '—'} />
        <StatTile label="Partidos con scouting" value={scoutedMatches} hint="Las estadísticas se calculan a partir de los eventos registrados" />
      </div>
      <div className="panel">
        <div className="panel-head"><h2>Trayectoria</h2></div>
        {memberships.length === 0 ? <div className="empty"><b>Sin equipo</b>Añádelo desde la plantilla de un equipo.</div> : (
          <table className="table">
            <thead><tr><th>Temporada</th><th>Equipo</th><th>#</th><th>Posición</th><th>Estado</th></tr></thead>
            <tbody>
              {memberships.map((m) => (
                <tr key={m.id} className={m.isActive ? '' : 'inactive'}>
                  <td>{m.seasonName}</td>
                  <td><Link to={`/teams/${m.teamId}`} style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><span className="team-dot" style={{ background: m.teamColor }} />{m.teamName}</Link></td>
                  <td className="num">{m.jerseyNumber}</td>
                  <td><PositionBadge position={m.position} /> {m.isCaptain && <span className="badge badge-accent">C</span>}</td>
                  <td>{m.isActive ? 'Activo' : 'Inactivo'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <PlayerVideoSection playerId={p.id} />
      {p.notes && <div className="panel"><div className="panel-head"><h2>Notas</h2></div><div className="panel-body" style={{ whiteSpace: 'pre-wrap' }}>{p.notes}</div></div>}
      {editing && (
        <Modal title="Editar jugador" onClose={() => setEditing(false)}>
          <PlayerForm initial={p} submitLabel="Guardar" pending={update.isPending} error={update.error} onSubmit={(v) => update.mutate(v)} onCancel={() => setEditing(false)} />
        </Modal>
      )}
    </div>
  );
}
