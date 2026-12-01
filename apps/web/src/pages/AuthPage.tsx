import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import type { User } from '../lib/types';
import { BallMark, ErrorAlert, Field } from '../components/ui';

export function AuthPage() {
  const { setUser } = useAuth();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [form, setForm] = useState({ email: '', password: '', displayName: '', organizationName: '' });
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      const r = mode === 'login'
        ? await api.post<{ user: User }>('/auth/login', { email: form.email, password: form.password })
        : await api.post<{ user: User }>('/auth/register', form);
      setUser(r.user);
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="auth-wrap">
      <form className="panel auth-card" onSubmit={submit}>
        <div className="brand" style={{ padding: 0 }}><BallMark /> VolleyScope</div>
        <div>
          <h1>{mode === 'login' ? 'Sign in' : 'Create your club workspace'}</h1>
          <p className="dim" style={{ margin: '4px 0 0' }}>
            {mode === 'login' ? 'Scouting & performance analysis.' : 'You will be the administrator of this workspace.'}
          </p>
        </div>
        <ErrorAlert error={error} />
        {mode === 'register' && (
          <>
            <Field label="Club / organization"><input className="input" required minLength={2} value={form.organizationName} onChange={set('organizationName')} /></Field>
            <Field label="Your name"><input className="input" required value={form.displayName} onChange={set('displayName')} /></Field>
          </>
        )}
        <Field label="Email"><input className="input" type="email" autoComplete="email" required value={form.email} onChange={set('email')} /></Field>
        <Field label="Password">
          <input className="input" type="password" required minLength={mode === 'register' ? 10 : 1}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={form.password} onChange={set('password')} />
        </Field>
        {mode === 'register' && <span className="faint" style={{ fontSize: 12, marginTop: -8 }}>At least 10 characters.</span>}
        <button className="btn btn-primary" style={{ height: 38 }} disabled={pending}>
          {pending ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create workspace'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(null); }}>
          {mode === 'login' ? 'New club? Create a workspace' : 'Already have an account? Sign in'}
        </button>
      </form>
    </div>
  );
}
