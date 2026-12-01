import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { USER_ROLES, type UserRole } from '@volleyscope/domain';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useSeason } from '../lib/season';
import type { Season, User } from '../lib/types';
import { ErrorAlert, Field, Modal } from '../components/ui';

const ROLE_HELP: Record<UserRole, string> = {
  admin: 'Everything, including user management',
  analyst: 'Create and edit teams, players, matches and scouting',
  coach: 'Read access to all data',
  viewer: 'Read-only access',
};

export function SettingsPage() {
  const { user } = useAuth();
  return (
    <div className="page">
      <div className="page-head"><div><h1>Settings</h1><div className="dim">{user?.organizationName}</div></div></div>
      <SeasonsPanel />
      <UsersPanel />
    </div>
  );
}

function SeasonsPanel() {
  const { canEdit } = useAuth();
  const { seasons } = useSeason();
  const qc = useQueryClient();
  const [edit, setEdit] = useState<Partial<Season> | null>(null);
  const save = useMutation({
    mutationFn: (s: Partial<Season>) => s.id ? api.patch(`/seasons/${s.id}`, s) : api.post('/seasons', s),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['seasons'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); setEdit(null); },
  });
  const del = useMutation({
    mutationFn: (id: string) => api.del(`/seasons/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['seasons'] }),
  });
  const y = new Date().getFullYear();
  return (
    <div className="panel">
      <div className="panel-head">
        <h2>Seasons</h2><div className="spacer" />
        {canEdit && <button className="btn btn-primary btn-sm" onClick={() => { save.reset(); setEdit({ name: `${y}/${String(y + 1).slice(2)}`, startsOn: `${y}-08-01`, endsOn: `${y + 1}-06-30` }); }}>New season</button>}
      </div>
      <ErrorAlert error={del.error} />
      {seasons.length === 0 ? <div className="empty">No seasons. Rosters and matches are organised by season — create one to begin.</div> : (
        <table className="table">
          <thead><tr><th>Name</th><th>Starts</th><th>Ends</th>{canEdit && <th className="right">Actions</th>}</tr></thead>
          <tbody>
            {seasons.map((s) => (
              <tr key={s.id}>
                <td><strong>{s.name}</strong></td><td className="num">{s.startsOn}</td><td className="num">{s.endsOn}</td>
                {canEdit && <td className="right">
                  <button className="btn btn-sm btn-ghost" onClick={() => { save.reset(); setEdit(s); }}>Edit</button>
                  <button className="btn btn-sm btn-ghost" style={{ color: 'var(--danger)' }} onClick={() => confirm(`Delete season ${s.name}?`) && del.mutate(s.id)}>Delete</button>
                </td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {edit && (
        <Modal title={edit.id ? 'Edit season' : 'New season'} onClose={() => setEdit(null)}>
          <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(edit); }} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <ErrorAlert error={save.error} />
            <div className="form-grid">
              <Field label="Name"><input className="input" required maxLength={60} value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} autoFocus /></Field>
              <Field label="Starts"><input className="input" type="date" required value={edit.startsOn ?? ''} onChange={(e) => setEdit({ ...edit, startsOn: e.target.value })} /></Field>
              <Field label="Ends"><input className="input" type="date" required value={edit.endsOn ?? ''} onChange={(e) => setEdit({ ...edit, endsOn: e.target.value })} /></Field>
            </div>
            <div className="form-actions">
              <button type="button" className="btn" onClick={() => setEdit(null)}>Cancel</button>
              <button className="btn btn-primary" disabled={save.isPending}>Save</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

function UsersPanel() {
  const { user: me } = useAuth();
  const isAdmin = me?.role === 'admin';
  const qc = useQueryClient();
  const [inviting, setInviting] = useState(false);
  const [form, setForm] = useState({ email: '', displayName: '', role: 'analyst' as UserRole, password: '' });
  const q = useQuery({ queryKey: ['users'], queryFn: () => api.get<{ users: User[] }>('/users') });
  const create = useMutation({
    mutationFn: () => api.post('/users', form),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['users'] }); setInviting(false); setForm({ email: '', displayName: '', role: 'analyst', password: '' }); },
  });
  const patch = useMutation({ mutationFn: ({ id, role }: { id: string; role: UserRole }) => api.patch(`/users/${id}`, { role }), onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }) });
  const del = useMutation({ mutationFn: (id: string) => api.del(`/users/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }) });

  return (
    <div className="panel">
      <div className="panel-head">
        <h2>Members</h2><div className="spacer" />
        {isAdmin && <button className="btn btn-primary btn-sm" onClick={() => { create.reset(); setInviting(true); }}>Add member</button>}
      </div>
      <ErrorAlert error={q.error || patch.error || del.error} />
      <table className="table">
        <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Last sign-in</th>{isAdmin && <th className="right">Actions</th>}</tr></thead>
        <tbody>
          {q.data?.users.map((u) => (
            <tr key={u.id}>
              <td><strong>{u.displayName}</strong>{u.id === me?.id && <span className="faint"> (you)</span>}</td>
              <td className="dim">{u.email}</td>
              <td>
                {isAdmin && u.id !== me?.id ? (
                  <select className="input" style={{ height: 28, width: 120 }} value={u.role} onChange={(e) => patch.mutate({ id: u.id, role: e.target.value as UserRole })} aria-label={`Role for ${u.displayName}`}>
                    {USER_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                ) : <span className="badge">{u.role}</span>}
              </td>
              <td className="num dim">{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : '—'}</td>
              {isAdmin && <td className="right">{u.id !== me?.id && <button className="btn btn-sm btn-ghost" style={{ color: 'var(--danger)' }} onClick={() => confirm(`Remove ${u.displayName}?`) && del.mutate(u.id)}>Remove</button>}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="panel-body faint" style={{ fontSize: 12, borderTop: '1px solid var(--border)' }}>
        {USER_ROLES.map((r) => <div key={r}><strong className="dim">{r}</strong> — {ROLE_HELP[r]}</div>)}
      </div>
      {inviting && (
        <Modal title="Add member" onClose={() => setInviting(false)}>
          <form onSubmit={(e) => { e.preventDefault(); create.mutate(); }} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <ErrorAlert error={create.error} />
            <div className="form-grid">
              <Field label="Name"><input className="input" required value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} autoFocus /></Field>
              <Field label="Email"><input className="input" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
              <Field label="Role">
                <select className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}>
                  {USER_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </Field>
              <Field label="Initial password"><input className="input" type="password" required minLength={10} autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
            </div>
            <p className="faint" style={{ margin: 0, fontSize: 12 }}>Share the initial password with the member through a secure channel.</p>
            <div className="form-actions">
              <button type="button" className="btn" onClick={() => setInviting(false)}>Cancel</button>
              <button className="btn btn-primary" disabled={create.isPending}>Add member</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
