import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { BRAND } from '../lib/brand';
import type { User } from '../lib/types';
import { BrandLogo, ErrorAlert, Field } from '../components/ui';

export function AuthPage() {
  const { setUser } = useAuth();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [form, setForm] = useState({ email: '', password: '', displayName: '', organizationName: BRAND.institution });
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
      <section className="auth-brand" aria-label={BRAND.institution}>
        <div className="logo-plate"><BrandLogo height={56} onDark withName /></div>
        <div className="claim">Cada punto,<br /><em>medido.</em></div>
        <div className="foot">{BRAND.product} · Plataforma interna de análisis y scouting de {BRAND.institution}</div>
      </section>
      <section className="auth-side">
        <form className="auth-card" onSubmit={submit}>
          <div>
            <div className="eyebrow">{BRAND.product}</div>
            <h1 className="large-title">{mode === 'login' ? 'Inicia sesión' : 'Crea el espacio del programa'}</h1>
            <p className="subtitle">{mode === 'login' ? 'Accede con tu cuenta del cuerpo técnico.' : 'Serás el administrador de este espacio.'}</p>
          </div>
          <ErrorAlert error={error} />
          {mode === 'register' && (
            <>
              <Field label="Programa / organización"><input className="input" required minLength={2} value={form.organizationName} onChange={set('organizationName')} /></Field>
              <Field label="Tu nombre"><input className="input" required autoComplete="name" value={form.displayName} onChange={set('displayName')} /></Field>
            </>
          )}
          <Field label="Correo electrónico"><input className="input" type="email" autoComplete="email" required value={form.email} onChange={set('email')} /></Field>
          <Field label="Contraseña">
            <input className="input" type="password" required minLength={mode === 'register' ? 10 : 1}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={form.password} onChange={set('password')} />
          </Field>
          {mode === 'register' && <span className="faint" style={{ fontSize: 12, marginTop: -8 }}>Mínimo 10 caracteres.</span>}
          <button className="btn btn-primary" disabled={pending}>
            {pending ? 'Un momento…' : mode === 'login' ? 'Entrar' : 'Crear espacio'}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(null); }}>
            {mode === 'login' ? 'Configurar un nuevo espacio' : 'Ya tengo cuenta'}
          </button>
        </form>
      </section>
    </div>
  );
}
