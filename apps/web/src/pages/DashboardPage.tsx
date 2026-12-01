import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ErrorAlert, StatTile } from '../components/ui';

interface Dashboard {
  counts: { teams: number; players: number; matches: number; analyzedMatches: number };
  currentSeason: { id: string; name: string; startsOn: string; endsOn: string } | null;
  teams: { id: string; name: string; shortName: string; color: string; isOwnTeam: boolean; rosterSize: number }[];
  upcomingMatches: { id: string; scheduledAt: string; competition: string | null; homeName: string; awayName: string }[];
  recentMatches: { id: string; scheduledAt: string; homeName: string; awayName: string; homeSets: number; awaySets: number }[];
}

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });

export function DashboardPage() {
  const { user, canEdit } = useAuth();
  const { data, error, isLoading } = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get<Dashboard>('/dashboard') });

  const onboarding = data && [
    { done: !!data.currentSeason, text: 'Create a season', to: '/settings' },
    { done: data.teams.some((t) => t.isOwnTeam), text: 'Create your own team', to: '/teams' },
    { done: data.counts.players > 0, text: 'Register players', to: '/players' },
    { done: data.teams.some((t) => t.rosterSize >= 6), text: 'Build a roster of at least six players', to: '/teams' },
  ];
  const pending = onboarding?.filter((s) => !s.done) ?? [];

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Dashboard</h1>
          <div className="dim">{user?.organizationName}{data?.currentSeason ? ` · Season ${data.currentSeason.name}` : ''}</div>
        </div>
      </div>
      <ErrorAlert error={error} />
      {isLoading && <div className="faint">Loading…</div>}
      {data && (
        <>
          <div className="grid grid-4">
            <StatTile label="Teams" value={data.counts.teams} />
            <StatTile label="Players" value={data.counts.players} />
            <StatTile label="Matches" value={data.counts.matches} />
            <StatTile label="Analyzed matches" value={data.counts.analyzedMatches} />
          </div>

          {canEdit && pending.length > 0 && (
            <div className="panel">
              <div className="panel-head"><h2>Getting started</h2></div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {onboarding!.map((s) => (
                  <div key={s.text} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ color: s.done ? 'var(--success)' : 'var(--text-faint)', width: 16 }}>{s.done ? '✓' : '○'}</span>
                    {s.done ? <span className="dim" style={{ textDecoration: 'line-through' }}>{s.text}</span> : <Link to={s.to} style={{ color: 'var(--accent)' }}>{s.text}</Link>}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-2">
            <div className="panel">
              <div className="panel-head"><h2>Teams</h2><div className="spacer" /><Link className="btn btn-sm" to="/teams">All teams</Link></div>
              {data.teams.length === 0 ? <div className="empty">No teams yet.</div> : (
                <table className="table">
                  <thead><tr><th>Team</th><th>Type</th><th className="right">Active roster</th></tr></thead>
                  <tbody>
                    {data.teams.map((t) => (
                      <tr key={t.id}>
                        <td><Link to={`/teams/${t.id}`} style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span className="team-dot" style={{ background: t.color }} />{t.name}</Link></td>
                        <td>{t.isOwnTeam ? <span className="badge badge-accent">Own</span> : <span className="badge">Opponent</span>}</td>
                        <td className="right num">{t.rosterSize}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <div className="panel">
              <div className="panel-head"><h2>Matches</h2></div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <section>
                  <h3 style={{ marginBottom: 8 }}>Upcoming</h3>
                  {data.upcomingMatches.length === 0 ? <div className="faint">No scheduled matches.</div> : data.upcomingMatches.map((m) => (
                    <div key={m.id} style={{ display: 'flex', gap: 12 }}><span className="num dim">{fmtDate(m.scheduledAt)}</span>{m.homeName} – {m.awayName}</div>
                  ))}
                </section>
                <section>
                  <h3 style={{ marginBottom: 8 }}>Recently analyzed</h3>
                  {data.recentMatches.length === 0 ? <div className="faint">No analyzed matches yet.</div> : data.recentMatches.map((m) => (
                    <div key={m.id} style={{ display: 'flex', gap: 12 }}>
                      <span className="num dim">{fmtDate(m.scheduledAt)}</span>{m.homeName} <span className="num">{m.homeSets}–{m.awaySets}</span> {m.awayName}
                    </div>
                  ))}
                </section>
                <p className="faint" style={{ margin: 0, fontSize: 12 }}>
                  Match creation and live scouting arrive in Phase 2. Season statistics, trends and rankings are computed from scouted events (Phase 3), so they appear once matches are recorded.
                </p>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
