import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { summarize, type PlayedRaw, type Summary } from '../lib/dashboard';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useSeason } from '../lib/season';
import { BRAND } from '../lib/brand';
import { fmtDate, fmtDateTime, greeting } from '../lib/i18n';
import { AnimatedNumber, BrandLogo, ErrorAlert, Icon, PageHeader } from '../components/ui';

interface DashboardRaw {
  counts: Dashboard['counts'];
  currentSeason: Dashboard['currentSeason'];
  teams: Dashboard['teams'];
  upcomingMatches: Dashboard['upcomingMatches'];
  played: PlayedRaw[];
}
interface Dashboard {
  counts: { teams: number; players: number; matches: number; analyzedMatches: number };
  currentSeason: { id: string; name: string } | null;
  teams: { id: string; name: string; shortName: string; color: string; isOwnTeam: boolean; rosterSize: number }[];
  upcomingMatches: { id: string; scheduledAt: string; competition: string | null; venue: string | null; homeName: string; awayName: string; homeColor: string; awayColor: string; seasonId?: string | null }[];
  liveMatches: Summary[];
  unclosedMatches: Summary[];
  recentMatches: Summary[];
  seasonRecord: { played: number; won: number; lost: number; setsWon: number; setsLost: number; pointsWon: number; pointsLost: number };
}

export function DashboardPage() {
  const { user, canEdit } = useAuth();
  const { season } = useSeason();
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get<DashboardRaw>('/dashboard'), refetchInterval: 30_000 });
  const { error, isLoading } = q;
  // Everything on this page is of the working season selected at the top (the server only knows today's season).
  const data = useMemo<Dashboard | undefined>(() => {
    if (!q.data) return undefined;
    const { played, ...rest } = q.data;
    const current = season ? { id: season.id, name: season.name } : rest.currentSeason;
    const upcomingMatches = rest.upcomingMatches.filter((m) => !current || !m.seasonId || m.seasonId === current.id).slice(0, 5);
    return { ...rest, currentSeason: current as typeof rest.currentSeason, upcomingMatches, ...summarize(played, current?.id ?? null) };
  }, [q.data, season]);
  const first = user?.displayName.split(' ')[0] ?? '';

  const steps = data && [
    { done: !!data.currentSeason, text: 'Crear la temporada', to: '/settings' },
    { done: data.teams.some((t) => t.isOwnTeam), text: 'Crear el equipo propio', to: '/teams' },
    { done: data.counts.players > 0, text: 'Registrar jugadores', to: '/players' },
    { done: data.teams.some((t) => t.rosterSize >= 6), text: 'Completar una plantilla de al menos seis jugadores', to: '/teams' },
    { done: data.counts.matches > 0, text: 'Crear el primer partido', to: '/matches' },
  ];
  const pending = steps?.filter((s) => !s.done) ?? [];

  return (
    <div className="page">
      <PageHeader eyebrow={`${BRAND.institution}${data?.currentSeason ? ` · Temporada ${data.currentSeason.name}` : ''}`}
        title={`${greeting()}, ${first}`} subtitle="Resumen del programa de voleibol."
        actions={canEdit && <Link className="btn btn-primary" to="/matches?new=1"><Icon name="plus" size={16} /> Nuevo partido</Link>} />
      <ErrorAlert error={error} />
      {isLoading && <div className="grid grid-4">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: 112 }} />)}</div>}

      {data && (
        <>
          {data.liveMatches.map((m) => <LiveCard key={m.id} m={m} />)}
          {data.unclosedMatches.length > 0 && (
            <div className="panel" data-testid="unclosed">
              <div className="panel-head"><h2>Terminados sin cerrar</h2><div className="spacer" /><span className="faint" style={{ fontSize: 13 }}>Ciérralos para que cuenten en el balance</span></div>
              <div>{data.unclosedMatches.map((m) => <ResultRow key={m.id} m={m} unclosed />)}</div>
            </div>
          )}

          {data.seasonRecord.played > 0 ? (
            <div className="grid grid-3">
              <SeasonRecord rec={data.seasonRecord} season={data.currentSeason?.name} />
              <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                <Kpi label="Equipos" value={data.counts.teams} />
                <Kpi label="Jugadores" value={data.counts.players} />
                <Kpi label="Partidos" value={data.counts.matches} />
                <Kpi label="Analizados" value={data.counts.analyzedMatches} />
              </div>
            </div>
          ) : (
            /* No finished match yet: the four figures in one row, no empty balance card. */
            <div className="grid grid-4">
              <Kpi label="Equipos" value={data.counts.teams} />
              <Kpi label="Jugadores" value={data.counts.players} />
              <Kpi label="Partidos" value={data.counts.matches} />
              <Kpi label="Analizados" value={data.counts.analyzedMatches} />
            </div>
          )}

          {canEdit && pending.length > 0 && (
            <div className="panel">
              <div className="panel-head"><h2>Primeros pasos</h2><div className="spacer" /><span className="faint num" style={{ fontSize: 13 }}>{steps!.length - pending.length} de {steps!.length}</span></div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {steps!.map((s) => (
                  <div key={s.text} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <span aria-hidden style={{ width: 22, height: 22, borderRadius: '50%', display: 'grid', placeItems: 'center', fontSize: 12, fontWeight: 700,
                      background: s.done ? 'var(--accent)' : 'var(--bg-elev-2)', color: s.done ? '#fff' : 'var(--text-faint)' }}>{s.done ? '✓' : ''}</span>
                    {s.done ? <span className="faint">{s.text}</span> : <Link to={s.to} className="link">{s.text}</Link>}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-3">
            <div className="panel span-2">
              <div className="panel-head"><h2>Resultados recientes</h2><div className="spacer" /><Link className="btn btn-sm btn-ghost" to="/matches">Ver todos</Link></div>
              {data.recentMatches.length === 0
                ? <div className="empty"><b>Aún no hay partidos terminados</b>Los resultados aparecerán aquí al cerrar cada partido.</div>
                : <div>{data.recentMatches.map((m) => <ResultRow key={m.id} m={m} />)}</div>}
            </div>
            <div className="panel">
              <div className="panel-head"><h2>Próximos partidos</h2></div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {data.upcomingMatches.length === 0 ? <div className="faint" style={{ fontSize: 14 }}>No hay partidos programados.</div> : data.upcomingMatches.map((m) => (
                  <Link key={m.id} to={`/matches/${m.id}/live`} style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                    <div style={{ width: 44, textAlign: 'center', flex: 'none' }}>
                      <div style={{ font: '700 20px var(--font-display)', letterSpacing: '-0.03em' }}>{new Date(m.scheduledAt).getDate()}</div>
                      <div className="faint" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{new Date(m.scheduledAt).toLocaleDateString('es-MX', { month: 'short' })}</div>
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: 14 }}>{m.homeName} – {m.awayName}</div>
                      <div className="faint" style={{ fontSize: 12 }}>{[m.competition, new Date(m.scheduledAt).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })].filter(Boolean).join(' · ')}</div>
                    </div>
                  </Link>
                ))}
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head"><h2>Equipos</h2><div className="spacer" /><Link className="btn btn-sm btn-ghost" to="/teams">Gestionar</Link></div>
            {data.teams.length === 0 ? <div className="empty"><b>Sin equipos</b>Crea el equipo de Borregos y después sus rivales.</div> : (
              <div className="panel-body grid grid-cards" style={{ gap: 12 }}>
                {data.teams.map((t) => (
                  <Link key={t.id} to={`/teams/${t.id}`} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 12, borderRadius: 14, background: 'var(--bg-elev-2)' }}>
                    <span className="team-abbr" style={{ background: t.color, width: 38, height: 38, fontSize: 12 }}>{t.shortName}</span>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 600, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.name}</div>
                      <div className="faint" style={{ fontSize: 12 }}>{t.isOwnTeam ? 'Borregos' : 'Rival'} · <span className="num">{t.rosterSize}</span> activos</div>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Kpi({ label, value }: { label: string; value: number }) {
  return <div className="panel stat"><span className="stat-label">{label}</span><span className="stat-value"><AnimatedNumber value={value} /></span></div>;
}

function SeasonRecord({ rec, season }: { rec: Dashboard['seasonRecord']; season?: string }) {
  const winPct = rec.played ? rec.won / rec.played : null;
  return (
    <div className="panel hero span-2" style={{ padding: 28, display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div>
          <h3>Balance de temporada{season ? ` · ${season}` : ''}</h3>
          <div className="faint" style={{ fontSize: 12, marginTop: 4 }}>Partidos terminados de los equipos propios</div>
        </div>
        <div style={{ flex: 1 }} />
        <BrandLogo height={36} officialOnly />
      </div>
      {rec.played === 0 ? <div className="dim">Sin partidos terminados todavía. El balance se calcula automáticamente con cada partido cerrado.</div> : (
        <>
          <div style={{ display: 'flex', gap: 40, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div>
              <div style={{ font: '700 64px/0.95 var(--font-display)', letterSpacing: '-0.045em' }} className="num">
                <AnimatedNumber value={rec.won} /><span className="faint">–</span><AnimatedNumber value={rec.lost} />
              </div>
              <div className="stat-label" style={{ marginTop: 8 }}>Victorias – derrotas</div>
            </div>
            <Mini label="Sets" a={rec.setsWon} b={rec.setsLost} />
            <Mini label="Puntos" a={rec.pointsWon} b={rec.pointsLost} />
          </div>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
              <span className="dim">Porcentaje de victorias</span>
              <b className="num">{winPct == null ? '—' : `${Math.round(winPct * 100)}%`}</b>
            </div>
            <div className="meter-track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={winPct == null ? 0 : Math.round(winPct * 100)} aria-label="Porcentaje de victorias">
              <div className="meter-fill own" style={{ width: `${(winPct ?? 0) * 100}%` }} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Mini({ label, a, b }: { label: string; a: number; b: number }) {
  return (
    <div>
      <div style={{ font: '700 28px var(--font-display)', letterSpacing: '-0.03em' }} className="num"><AnimatedNumber value={a} /><span className="faint"> – </span><AnimatedNumber value={b} /></div>
      <div className="stat-label">{label}</div>
    </div>
  );
}

function ResultRow({ m, unclosed }: { m: Summary; unclosed?: boolean }) {
  const us = m.homeOwn && !m.awayOwn ? 'H' : m.awayOwn && !m.homeOwn ? 'A' : null;
  const won = us && m.setsWon[us] > m.setsWon[us === 'H' ? 'A' : 'H'];
  return (
    <Link to={`/matches/${m.id}/live`} className="result-row">
      <span className="faint num result-row-date">{fmtDate(m.scheduledAt)}</span>
      <div style={{ minWidth: 0 }}>
        <div className="result-row-teams">
          <span className="team-dot" style={{ background: m.homeColor }} />{m.homeName}
          <span className="num" style={{ fontSize: 17, fontWeight: 700, padding: '0 4px' }}>{m.setsWon.H}–{m.setsWon.A}</span>
          {m.awayName}<span className="team-dot" style={{ background: m.awayColor }} />
        </div>
        <div className="set-chips" style={{ justifyContent: 'flex-start', marginTop: 6 }}>{m.sets.map((s, i) => <span key={i}>{s.H}-{s.A}</span>)}</div>
      </div>
      {unclosed ? <span className="btn btn-sm btn-tinted">Cerrar partido <Icon name="chevron" size={14} /></span>
        : us ? <span className={`badge ${won ? 'badge-success' : ''}`}>{won ? 'Victoria' : 'Derrota'}</span> : <span className="badge">Final</span>}
    </Link>
  );
}

function LiveCard({ m }: { m: Summary }) {
  const cur = m.sets[m.sets.length - 1] ?? { H: 0, A: 0 };
  return (
    <Link to={`/matches/${m.id}/live`} className="panel hero" style={{ display: 'flex', alignItems: 'center', gap: 24, padding: '20px 28px', flexWrap: 'wrap' }}>
      <span className="badge badge-live">En vivo</span>
      <div style={{ fontWeight: 600 }}>{m.homeName} <span className="faint">vs</span> {m.awayName}</div>
      <div className="num" style={{ font: '700 32px var(--font-display)', letterSpacing: '-0.03em' }}>{cur.H}–{cur.A}</div>
      <span className="dim" style={{ fontSize: 13 }}>Set {Math.max(1, m.sets.length)} · sets {m.setsWon.H}–{m.setsWon.A}{m.competition ? ` · ${m.competition}` : ''}</span>
      <div style={{ flex: 1 }} />
      <span className="btn btn-primary btn-sm">Abrir centro de partido <Icon name="chevron" size={14} /></span>
      <span className="sr-only">{fmtDateTime(m.scheduledAt)}</span>
    </Link>
  );
}
