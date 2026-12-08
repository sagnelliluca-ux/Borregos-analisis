import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { useSeason } from '../lib/season';
import { useTheme, type ThemePref } from '../lib/theme';
import { BRAND } from '../lib/brand';
import { ROLE_ES } from '../lib/i18n';
import { AppMark, Icon, type IconName } from '../components/ui';

type NavItem = { to: string; label: string; icon: IconName; end?: boolean };
/** Grouped by area: the match, the squad, video, computer vision, administration. */
const NAV: { label: string | null; items: NavItem[] }[] = [
  { label: null, items: [
    { to: '/', label: 'Inicio', icon: 'dashboard', end: true },
    { to: '/matches', label: 'Partidos', icon: 'matches' },
  ] },
  { label: 'Plantel', items: [
    { to: '/teams', label: 'Equipos', icon: 'teams' },
    { to: '/players', label: 'Jugadores', icon: 'players' },
  ] },
  { label: 'Video', items: [
    { to: '/analysis', label: 'Análisis de video', icon: 'video' },
    { to: '/videos', label: 'Videoteca', icon: 'library' },
  ] },
  { label: 'Visión', items: [
    { to: '/vision/training', label: 'Entrenamiento', icon: 'scan' },
  ] },
  { label: 'Administración', items: [
    { to: '/system', label: 'Centro de control', icon: 'pulse' },
    { to: '/settings', label: 'Ajustes', icon: 'settings' },
  ] },
];

const THEMES: { value: ThemePref; icon: IconName; label: string }[] = [
  { value: 'light', icon: 'sun', label: 'Claro' },
  { value: 'dark', icon: 'moon', label: 'Oscuro' },
  { value: 'system', icon: 'auto', label: 'Automático' },
];

export function Layout() {
  const { user, logout } = useAuth();
  const { seasons, season, setSeasonId } = useSeason();
  const { pref, setPref } = useTheme();
  const location = useLocation();
  const initials = (user?.displayName ?? '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <AppMark />
          <div className="brand-name"><b>{BRAND.product}</b><span>{BRAND.discipline}</span></div>
        </div>
        <nav className="nav" aria-label="Principal">
          {NAV.map((g) => (
            <div key={g.label ?? 'main'} className="nav-group">
              {g.label && <div className="nav-label">{g.label}</div>}
              {g.items.map((n) => <NavLink key={n.to} to={n.to} end={n.end}><Icon name={n.icon} /> {n.label}</NavLink>)}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="user-card">
            <span className="avatar" aria-hidden>{initials}</span>
            <div className="who"><b>{user?.displayName}</b><span>{user ? ROLE_ES[user.role] : ''} · {user?.organizationName}</span></div>
          </div>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <label style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="dim" style={{ fontSize: 13, fontWeight: 500 }}>Temporada</span>
            {seasons.length ? (
              <select className="input" style={{ width: 150, height: 34 }} value={season?.id ?? ''} onChange={(e) => setSeasonId(e.target.value)} aria-label="Temporada de trabajo">
                {seasons.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            ) : <NavLink to="/settings" className="badge badge-accent">Crear temporada</NavLink>}
          </label>
          <div className="spacer" />
          <div className="segmented" role="group" aria-label="Apariencia">
            {THEMES.map((t) => (
              <button key={t.value} aria-pressed={pref === t.value} onClick={() => setPref(t.value)} title={t.label} aria-label={t.label} style={{ padding: '0 10px' }}>
                <Icon name={t.icon} size={16} />
              </button>
            ))}
          </div>
          <button className="btn btn-ghost btn-sm" onClick={logout}><Icon name="logout" size={16} /> Salir</button>
        </header>
        {/* Keyed so each page plays its entrance transition. */}
        <div key={location.pathname} style={{ display: 'contents' }}><Outlet /></div>
      </div>
    </div>
  );
}
