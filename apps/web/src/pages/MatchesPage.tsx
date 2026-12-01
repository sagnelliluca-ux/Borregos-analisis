import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useSeason } from '../lib/season';
import type { Team } from '../lib/types';
import { ErrorAlert, Field, Modal } from '../components/ui';

interface MatchRow {
  id: string; scheduledAt: string; competition: string | null; venue: string | null; status: string; opCount: number;
  homeName: string; awayName: string; homeColor: string; awayColor: string; bestOf: number;
}

const STATUS: Record<string, string> = { scheduled: 'Scheduled', live: 'Live', finished: 'Finished', abandoned: 'Abandoned' };

export function MatchesPage() {
  const { canEdit } = useAuth();
  const [creating, setCreating] = useState(false);
  const q = useQuery({ queryKey: ['matches'], queryFn: () => api.get<{ matches: MatchRow[] }>('/matches') });
  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Matches</h1><div className="dim">Create a match, open its live screen and connect phones or tablets to scout it.</div></div>
        <div className="spacer" />
        <Link className="btn" to="/join">Join with a code</Link>
        {canEdit && <button className="btn btn-primary" onClick={() => setCreating(true)}>New match</button>}
      </div>
      <ErrorAlert error={q.error} />
      <div className="panel">
        {q.isLoading ? <div className="empty">Loading…</div> : !q.data?.matches.length ? <div className="empty">No matches yet.</div> : (
          <table className="table">
            <thead><tr><th>Date</th><th>Match</th><th>Competition</th><th>Status</th><th className="right">Events</th><th /></tr></thead>
            <tbody>
              {q.data.matches.map((m) => (
                <tr key={m.id}>
                  <td className="num dim">{new Date(m.scheduledAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</td>
                  <td><span className="team-dot" style={{ background: m.homeColor }} /> {m.homeName} – {m.awayName} <span className="team-dot" style={{ background: m.awayColor }} /></td>
                  <td className="dim">{m.competition ?? '—'}</td>
                  <td>{m.status === 'live' ? <span className="badge" style={{ color: 'var(--danger)' }}>● Live</span> : <span className="badge">{STATUS[m.status]}</span>}</td>
                  <td className="right num">{m.opCount}</td>
                  <td className="right"><Link className="btn btn-sm btn-primary" to={`/matches/${m.id}/live`}>Open live</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {creating && <NewMatchModal onClose={() => setCreating(false)} />}
    </div>
  );
}

function NewMatchModal({ onClose }: { onClose: () => void }) {
  const { season } = useSeason();
  const qc = useQueryClient();
  const nav = useNavigate();
  const teams = useQuery({ queryKey: ['teams', 'for-match'], queryFn: () => api.get<{ teams: Team[] }>('/teams') });
  const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const [f, setF] = useState({ homeTeamId: '', awayTeamId: '', scheduledAt: now, competition: '', venue: '', bestOf: 5, setPoints: 25, tiebreakPoints: 15 });
  const create = useMutation({
    mutationFn: () => api.post<{ match: { id: string } }>('/matches', {
      ...f, seasonId: season?.id ?? null, scheduledAt: new Date(f.scheduledAt).toISOString(),
      competition: f.competition || null, venue: f.venue || null,
    }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['matches'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); nav(`/matches/${r.match.id}/live`); },
  });
  const list = teams.data?.teams ?? [];
  return (
    <Modal title="New match" onClose={onClose}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); create.mutate(); }} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <ErrorAlert error={create.error} />
        {list.length < 2 && <div className="alert alert-warning">You need at least two teams (yours and the opponent). <Link to="/teams" style={{ color: 'var(--accent)' }}>Create teams</Link></div>}
        <div className="form-grid">
          <Field label="Home team">
            <select className="input" required value={f.homeTeamId} onChange={(e) => setF({ ...f, homeTeamId: e.target.value })}>
              <option value="">Select…</option>{list.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
          <Field label="Away team">
            <select className="input" required value={f.awayTeamId} onChange={(e) => setF({ ...f, awayTeamId: e.target.value })}>
              <option value="">Select…</option>{list.filter((t) => t.id !== f.homeTeamId).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
          <Field label="Date & time"><input className="input" type="datetime-local" required value={f.scheduledAt} onChange={(e) => setF({ ...f, scheduledAt: e.target.value })} /></Field>
          <Field label="Competition"><input className="input" value={f.competition} onChange={(e) => setF({ ...f, competition: e.target.value })} /></Field>
          <Field label="Venue"><input className="input" value={f.venue} onChange={(e) => setF({ ...f, venue: e.target.value })} /></Field>
          <Field label="Format">
            <select className="input" value={f.bestOf} onChange={(e) => setF({ ...f, bestOf: Number(e.target.value) })}>
              <option value={5}>Best of 5</option><option value={3}>Best of 3</option><option value={1}>Single set</option>
            </select>
          </Field>
          <Field label="Set points"><input className="input" type="number" min={5} max={50} value={f.setPoints} onChange={(e) => setF({ ...f, setPoints: Number(e.target.value) })} /></Field>
          <Field label="Deciding-set points"><input className="input" type="number" min={5} max={50} value={f.tiebreakPoints} onChange={(e) => setF({ ...f, tiebreakPoints: Number(e.target.value) })} /></Field>
        </div>
        <p className="faint" style={{ margin: 0, fontSize: 12 }}>Rosters and default lineups come from the selected season{season ? ` (${season.name})` : ''}.</p>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={create.isPending}>Create & open live</button>
        </div>
      </form>
    </Modal>
  );
}
