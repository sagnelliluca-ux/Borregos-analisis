import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import type { RosterEntry, Team, TeamLineup } from '../lib/types';
import { ErrorAlert } from '../components/ui';
import { LineupBuilder, draftFromLineup, draftIssues, draftToLineup, emptyDraft, type LineupDraft } from '../components/LineupBuilder';

/** Team default starting lineup (5-1 roles + diagonals). Offered as the starting point of every set. */
export function LineupEditor({ team, seasonId, roster }: { team: Team; seasonId: string; roster: RosterEntry[] }) {
  const { canEdit } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['lineup', team.id, seasonId],
    queryFn: () => api.get<{ lineup: TeamLineup }>(`/teams/${team.id}/lineup${qs({ seasonId })}`),
  });
  const active = useMemo(() => roster.filter((r) => r.isActive), [roster]);
  const players = useMemo(() => active.map((r) => ({ playerId: r.playerId, jerseyNumber: r.jerseyNumber, firstName: r.firstName, lastName: r.lastName, position: r.position })), [active]);
  const [draft, setDraft] = useState<LineupDraft>(() => emptyDraft());
  const [base, setBase] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!q.data) return;
    const d = q.data.lineup.isSet ? draftFromLineup(q.data.lineup, players) : emptyDraft();
    setDraft(d);
    setBase(JSON.stringify(d));
  }, [q.data, players]);

  const issues = draftIssues(draft);
  const lineup = draftToLineup(draft);
  const dirty = JSON.stringify(draft) !== base;

  const save = useMutation({
    mutationFn: () => api.put<{ lineup: TeamLineup }>(`/teams/${team.id}/lineup`, {
      seasonId, slots: Object.fromEntries([1, 2, 3, 4, 5, 6].map((s) => [s, lineup!.slots[s as 1] ?? null])), liberos: lineup!.liberos,
      roles: lineup!.roles ?? null, system: lineup!.system ?? null,
    }),
    onSuccess: (r) => { qc.setQueryData(['lineup', team.id, seasonId], r); setSaved(true); setTimeout(() => setSaved(false), 2000); },
  });
  const clear = useMutation({
    mutationFn: () => api.del(`/teams/${team.id}/lineup${qs({ seasonId })}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['lineup', team.id, seasonId] }); },
  });

  if (q.isLoading) return <div className="skeleton" style={{ height: 360 }} />;
  if (active.length === 0) return <div className="panel empty"><b>Sin jugadores activos</b>Añade jugadores a la plantilla antes de configurar la alineación.</div>;
  const serverIssues = (q.data?.lineup.issues ?? []).filter((i) => !dirty);

  return (
    <div className="panel">
      <div className="panel-head">
        <div><h2>Alineación inicial</h2><div className="faint" style={{ fontSize: 13, marginTop: 2 }}>Propuesta para cada set; antes de cada set se confirma o cambia. P1 saca primero.</div></div>
        <div className="spacer" />
        {canEdit && <>
          {q.data?.lineup.isSet && <button className="btn btn-sm btn-danger" disabled={clear.isPending} onClick={() => confirm('¿Borrar la alineación guardada?') && clear.mutate()}>Borrar</button>}
          <button className="btn btn-sm btn-primary" disabled={!dirty || !lineup || issues.length > 0 || save.isPending} onClick={() => save.mutate()} data-testid="lineup-save">
            {save.isPending ? 'Guardando…' : saved ? 'Guardada ✓' : 'Guardar alineación'}
          </button>
        </>}
      </div>
      <div className="panel-body stack">
        <ErrorAlert error={save.error || clear.error} />
        {serverIssues.length > 0 && <div className="alert alert-warning"><ul className="issue-list">{serverIssues.map((i, k) => <li key={k}>{i.message}</li>)}</ul></div>}
        {canEdit
          ? <LineupBuilder roster={players} color={team.color} label={team.shortName} value={draft} onChange={setDraft} testId="team-lineup" />
          : !q.data?.lineup.isSet && <div className="faint">No hay alineación guardada.</div>}
      </div>
    </div>
  );
}
