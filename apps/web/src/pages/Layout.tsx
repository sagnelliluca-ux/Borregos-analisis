import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { useSeason } from '../lib/season';
import { BallMark, Icon } from '../components/ui';

export function Layout() {
  const { user, logout } = useAuth();
  const { seasons, season, setSeasonId } = useSeason();
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand"><BallMark /> VolleyScope</div>
        <nav className="nav">
          <NavLink to="/" end><Icon name="dashboard" /> Dashboard</NavLink>
          <NavLink to="/teams"><Icon name="teams" /> Teams</NavLink>
          <NavLink to="/players"><Icon name="players" /> Players</NavLink>
          <NavLink to="/matches"><Icon name="matches" /> Matches</NavLink>
          <NavLink to="/settings"><Icon name="settings" /> Settings</NavLink>
        </nav>
        <div className="sidebar-foot">
          <div style={{ fontWeight: 600 }}>{user?.displayName}</div>
          <div className="faint">{user?.organizationName} · {user?.role}</div>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <label className="check" style={{ gap: 8 }}>
            <span className="dim" style={{ fontSize: 12 }}>Season</span>
            {seasons.length ? (
              <select className="input" style={{ width: 160, height: 30 }} value={season?.id ?? ''} onChange={(e) => setSeasonId(e.target.value)} aria-label="Working season">
                {seasons.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            ) : (
              <NavLink to="/settings" className="badge badge-accent">Create a season</NavLink>
            )}
          </label>
          <div className="spacer" />
          <button className="btn btn-ghost btn-sm" onClick={logout}><Icon name="logout" /> Sign out</button>
        </header>
        <Outlet />
      </div>
    </div>
  );
}
