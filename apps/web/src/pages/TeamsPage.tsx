import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { api, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useSeason } from '../lib/season';
import type { Team } from '../lib/types';
import { ErrorAlert, Modal } from '../components/ui';
import { TeamForm, type TeamInput } from '../components/forms';

export function TeamsPage() {
  const { canEdit } = useAuth();
  const { season } = useSeason();
  const [showArchived, setShowArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const qc = useQueryClient();
  const nav = useNavigate();

  const { data, error, isLoading } = useQuery({
    queryKey: ['teams', { showArchived, season: season?.id }],
    queryFn: () => api.get<{ teams: Team[] }>(`/teams${qs({ includeArchived: showArchived && 'true', seasonId: season?.id })}`),
  });
  const create = useMutation({
    mutationFn: (v: TeamInput) => api.post<{ team: Team }>('/teams', v),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['teams'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); nav(`/teams/${r.team.id}`); },
  });

  const teams = data?.teams ?? [];
  const own = teams.filter((t) => t.isOwnTeam);
  const opp = teams.filter((t) => !t.isOwnTeam);

  return (
    <div className="page">
      <div className="page-head">
        <div><div className="eyebrow">Gestión</div><h1 className="large-title">Equipos</h1><p className="subtitle">Equipos de Borregos y rivales{season ? ` · plantillas de ${season.name}` : ''}</p></div>
        <div className="spacer" />
        <label className="check"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Mostrar archivados</label>
        {canEdit && <button className="btn btn-primary" onClick={() => { create.reset(); setCreating(true); }}>Nuevo equipo</button>}
      </div>
      <ErrorAlert error={error} />
      {isLoading && <div className="grid grid-cards">{[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 140 }} />)}</div>}
      {data && teams.length === 0 && <div className="panel empty"><b>Todavía no hay equipos</b>{canEdit && 'Crea primero el equipo de Borregos y después sus rivales.'}</div>}
      {[['Borregos', own], ['Rivales', opp]].map(([label, list]) => (list as Team[]).length > 0 && (
        <section key={label as string} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h3>{label as string}</h3>
          <div className="grid grid-cards">
            {(list as Team[]).map((t) => (
              <Link key={t.id} to={`/teams/${t.id}`} className="panel team-card" style={{ ['--team' as string]: t.color }}>
                <div className="team-card-head">
                  <div className="team-abbr" style={{ background: t.color }}>{t.shortName}</div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600 }}>{t.name}</div>
                    <div className="faint" style={{ fontSize: 12 }}>{[t.club, t.category].filter(Boolean).join(' · ') || '—'}</div>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span className="num" style={{ font: '700 24px var(--font-display)', letterSpacing: '-0.03em' }}>{t.rosterSize ?? 0}</span>
                  <span className="dim" style={{ fontSize: 13 }}>jugadores activos</span>
                  {t.archivedAt && <span className="badge" style={{ marginLeft: 'auto' }}>Archivado</span>}
                </div>
              </Link>
            ))}
          </div>
        </section>
      ))}
      {creating && (
        <Modal title="Nuevo equipo" onClose={() => setCreating(false)}>
          <TeamForm submitLabel="Crear equipo" pending={create.isPending} error={create.error}
            onSubmit={(v) => create.mutate(v)} onCancel={() => setCreating(false)} />
        </Modal>
      )}
    </div>
  );
}
