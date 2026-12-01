import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { USER_ROLES, type UserRole } from '@volleyscope/domain';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useSeason } from '../lib/season';
import type { Season, User } from '../lib/types';
import { ROLE_ES } from '../lib/i18n';
import { BRAND } from '../lib/brand';
import { ErrorAlert, Field, Modal } from '../components/ui';

const ROLE_HELP: Record<UserRole, string> = {
  admin: 'Todo, incluida la gestión de miembros',
  analyst: 'Crea y edita equipos, jugadores, partidos y scouting',
  coach: 'Consulta todos los datos',
  viewer: 'Solo lectura',
};

export function SettingsPage() {
  const { user } = useAuth();
  return (
    <div className="page">
      <div className="page-head"><div><div className="eyebrow">{BRAND.product}</div><h1 className="large-title">Ajustes</h1><p className="subtitle">{user?.organizationName}</p></div></div>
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
        <h2>Temporadas</h2><div className="spacer" />
        {canEdit && <button className="btn btn-primary btn-sm" onClick={() => { save.reset(); setEdit({ name: `${y}/${String(y + 1).slice(2)}`, startsOn: `${y}-08-01`, endsOn: `${y + 1}-06-30` }); }}>Nueva temporada</button>}
      </div>
      <ErrorAlert error={del.error} />
      {seasons.length === 0 ? <div className="empty"><b>Sin temporadas</b>Plantillas y partidos se organizan por temporada: crea una para empezar.</div> : (
        <table className="table">
          <thead><tr><th>Nombre</th><th>Inicio</th><th>Fin</th>{canEdit && <th className="right"><span className="sr-only">Acciones</span></th>}</tr></thead>
          <tbody>
            {seasons.map((s) => (
              <tr key={s.id}>
                <td><strong>{s.name}</strong></td><td className="num">{s.startsOn}</td><td className="num">{s.endsOn}</td>
                {canEdit && <td className="right">
                  <button className="btn btn-sm btn-ghost" onClick={() => { save.reset(); setEdit(s); }}>Editar</button>
                  <button className="btn btn-sm btn-ghost" style={{ color: 'var(--danger)' }} onClick={() => confirm(`¿Eliminar la temporada ${s.name}?`) && del.mutate(s.id)}>Eliminar</button>
                </td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {edit && (
        <Modal title={edit.id ? 'Editar temporada' : 'Nueva temporada'} onClose={() => setEdit(null)}>
          <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(edit); }} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <ErrorAlert error={save.error} />
            <div className="form-grid">
              <Field label="Nombre"><input className="input" required maxLength={60} value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} autoFocus /></Field>
              <Field label="Inicio"><input className="input" type="date" required value={edit.startsOn ?? ''} onChange={(e) => setEdit({ ...edit, startsOn: e.target.value })} /></Field>
              <Field label="Fin"><input className="input" type="date" required value={edit.endsOn ?? ''} onChange={(e) => setEdit({ ...edit, endsOn: e.target.value })} /></Field>
            </div>
            <div className="form-actions">
              <button type="button" className="btn" onClick={() => setEdit(null)}>Cancelar</button>
              <button className="btn btn-primary" disabled={save.isPending}>Guardar</button>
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
        <h2>Miembros</h2><div className="spacer" />
        {isAdmin && <button className="btn btn-primary btn-sm" onClick={() => { create.reset(); setInviting(true); }}>Añadir miembro</button>}
      </div>
      <ErrorAlert error={q.error || patch.error || del.error} />
      <table className="table">
        <thead><tr><th>Nombre</th><th>Correo</th><th>Rol</th><th>Último acceso</th>{isAdmin && <th className="right"><span className="sr-only">Acciones</span></th>}</tr></thead>
        <tbody>
          {q.data?.users.map((u) => (
            <tr key={u.id}>
              <td><strong>{u.displayName}</strong>{u.id === me?.id && <span className="faint"> (tú)</span>}</td>
              <td className="dim">{u.email}</td>
              <td>
                {isAdmin && u.id !== me?.id ? (
                  <select className="input" style={{ height: 28, width: 120 }} value={u.role} onChange={(e) => patch.mutate({ id: u.id, role: e.target.value as UserRole })} aria-label={`Rol de ${u.displayName}`}>
                    {USER_ROLES.map((r) => <option key={r} value={r}>{ROLE_ES[r]}</option>)}
                  </select>
                ) : <span className="badge">{ROLE_ES[u.role]}</span>}
              </td>
              <td className="num dim">{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString('es-MX') : '—'}</td>
              {isAdmin && <td className="right">{u.id !== me?.id && <button className="btn btn-sm btn-ghost" style={{ color: 'var(--danger)' }} onClick={() => confirm(`¿Quitar a ${u.displayName}?`) && del.mutate(u.id)}>Quitar</button>}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="panel-body faint" style={{ fontSize: 12, borderTop: '1px solid var(--border)' }}>
        {USER_ROLES.map((r) => <div key={r}><strong className="dim">{ROLE_ES[r]}</strong> — {ROLE_HELP[r]}</div>)}
      </div>
      {inviting && (
        <Modal title="Añadir miembro" onClose={() => setInviting(false)}>
          <form onSubmit={(e) => { e.preventDefault(); create.mutate(); }} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <ErrorAlert error={create.error} />
            <div className="form-grid">
              <Field label="Nombre"><input className="input" required value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} autoFocus /></Field>
              <Field label="Correo electrónico"><input className="input" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
              <Field label="Rol">
                <select className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}>
                  {USER_ROLES.map((r) => <option key={r} value={r}>{ROLE_ES[r]}</option>)}
                </select>
              </Field>
              <Field label="Contraseña inicial"><input className="input" type="password" required minLength={10} autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
            </div>
            <p className="faint" style={{ margin: 0, fontSize: 12 }}>Comparte la contraseña inicial con el miembro por un canal seguro.</p>
            <div className="form-actions">
              <button type="button" className="btn" onClick={() => setInviting(false)}>Cancelar</button>
              <button className="btn btn-primary" disabled={create.isPending}>Añadir miembro</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
