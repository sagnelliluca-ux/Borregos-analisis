import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useSeason } from '../lib/season';
import type { Team } from '../lib/types';
import { ErrorAlert, Field, Icon, Modal, PageHeader } from '../components/ui';
import { summarize, type PlayedRaw } from '../lib/dashboard';
import { fmtDateTime } from '../lib/i18n';

interface MatchRow {
  id: string; scheduledAt: string; competition: string | null; venue: string | null; status: string; opCount: number;
  homeName: string; awayName: string; homeColor: string; awayColor: string; bestOf: number; seasonId?: string | null;
}

const STATUS: Record<string, string> = { scheduled: 'Programado', live: 'En vivo', finished: 'Terminado', abandoned: 'Suspendido' };

export function MatchesPage() {
  const { canEdit } = useAuth();
  const [params, setParams] = useSearchParams();
  const [creating, setCreatingRaw] = useState(params.get('new') === '1');
  const setCreating = (v: boolean) => { setCreatingRaw(v); if (!v && params.has('new')) setParams({}, { replace: true }); };
  const q = useQuery({ queryKey: ['matches'], queryFn: () => api.get<{ matches: MatchRow[] }>('/matches') });
  // Results replayed from the event logs with the same reducer as every device (no server change needed).
  const played = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get<{ played: PlayedRaw[] }>('/dashboard') });
  const results = useMemo(() => new Map(summarize(played.data?.played ?? [], null).summaries.map((m) => [m.id, m])), [played.data]);
  // The working season (selected at the top); a match without season shows in every season.
  const { season } = useSeason();
  const [allSeasons, setAllSeasons] = useState(false);
  const all = q.data?.matches ?? [];
  const inSeason = (m: MatchRow) => !season || !m.seasonId || m.seasonId === season.id;
  const shown = allSeasons ? all : all.filter(inSeason);
  const hidden = all.length - all.filter(inSeason).length;
  return (
    <div className="page">
      <PageHeader eyebrow="Partidos" title="Partidos" subtitle="Crea un partido, abre su pantalla en vivo y conecta celulares o iPad para el scouting."
        actions={<>
          <Link className="btn" to="/join"><Icon name="qr" size={16} /> Unirse con código</Link>
          {canEdit && <button className="btn btn-primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} /> Nuevo partido</button>}
        </>} />
      <ErrorAlert error={q.error} />
      <div className="panel">
        {season && hidden > 0 && <div className="panel-body season-note" data-testid="matches-season-note">
          {allSeasons ? <>Todas las temporadas. </> : <>Partidos de la temporada {season.name}. {hidden === 1 ? 'Hay 1 partido' : `Hay ${hidden} partidos`} de otras temporadas. </>}
          <button type="button" className="link" onClick={() => setAllSeasons(!allSeasons)} data-testid="matches-all-seasons">{allSeasons ? `Ver solo ${season.name}` : 'Ver todas las temporadas'}</button></div>}
        {q.isLoading ? <div className="panel-body"><div className="skeleton" style={{ height: 160 }} /></div> : !all.length ? <div className="empty"><b>Aún no hay partidos</b>Crea el primero para empezar a registrar estadísticas.</div>
          : !shown.length ? <div className="empty"><b>No hay partidos en {season?.name}</b>Crea uno o cambia de temporada arriba.</div> : (
          <table className="table">
            <thead><tr><th>Fecha</th><th>Partido</th><th>Resultado</th><th>Estado</th><th className="right">Eventos</th><th /></tr></thead>
            <tbody>
              {shown.map((m) => {
                const r = results.get(m.id);
                const ended = m.status === 'live' && r?.phase === 'finished';
                return (
                <tr key={m.id}>
                  <td className="num dim">{fmtDateTime(m.scheduledAt)}</td>
                  <td className="match-cell"><div><span className="team-dot" style={{ background: m.homeColor }} /> {m.homeName} – {m.awayName} <span className="team-dot" style={{ background: m.awayColor }} /></div>
                    {(m.competition || m.venue) && <div className="faint">{[m.competition, m.venue].filter(Boolean).join(' · ')}</div>}</td>
                  <td data-testid="match-result">{r && r.sets.length ? (
                    <span className="match-result"><b className="num">{r.setsWon.H}–{r.setsWon.A}</b>
                      <span className="set-chips">{r.sets.map((x, i) => <span key={i}>{x.H}-{x.A}</span>)}</span></span>
                  ) : <span className="faint">—</span>}</td>
                  <td>{ended ? <span className="badge badge-warning" title="Llegó al final pero no se cerró">Sin cerrar</span>
                    : m.status === 'live' ? <span className="badge badge-live">En vivo</span> : <span className={`badge ${m.status === 'finished' ? 'badge-success' : ''}`}>{STATUS[m.status]}</span>}</td>
                  <td className="right num">{m.opCount}</td>
                  <td className="right"><span style={{ display: 'inline-flex', gap: 6 }}>
                    {m.status !== 'scheduled' && <Link className="btn btn-sm" to={`/matches/${m.id}/report`}>Reporte</Link>}
                    <Link className="btn btn-sm btn-primary" to={`/matches/${m.id}/live`}>Abrir</Link>
                  </span></td>
                </tr>
                );
              })}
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
    <Modal title="Nuevo partido" onClose={onClose}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); create.mutate(); }} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <ErrorAlert error={create.error} />
        {list.length < 2 && <div className="alert alert-warning">Necesitas al menos dos equipos (Borregos y el rival). <Link to="/teams" className="link">Crear equipos</Link></div>}
        <div className="form-grid">
          <Field label="Local">
            <select className="input" required value={f.homeTeamId} onChange={(e) => setF({ ...f, homeTeamId: e.target.value })}>
              <option value="">Elegir…</option>{list.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
          <Field label="Visitante">
            <select className="input" required value={f.awayTeamId} onChange={(e) => setF({ ...f, awayTeamId: e.target.value })}>
              <option value="">Elegir…</option>{list.filter((t) => t.id !== f.homeTeamId).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
          <Field label="Fecha y hora"><input className="input" type="datetime-local" required value={f.scheduledAt} onChange={(e) => setF({ ...f, scheduledAt: e.target.value })} /></Field>
          <Field label="Competición"><input className="input" value={f.competition} onChange={(e) => setF({ ...f, competition: e.target.value })} /></Field>
          <Field label="Sede"><input className="input" value={f.venue} onChange={(e) => setF({ ...f, venue: e.target.value })} /></Field>
          <Field label="Formato">
            <select className="input" value={f.bestOf} onChange={(e) => setF({ ...f, bestOf: Number(e.target.value) })}>
              <option value={5}>Al mejor de 5</option><option value={3}>Al mejor de 3</option><option value={1}>Set único</option>
            </select>
          </Field>
          <Field label="Puntos por set"><input className="input" type="number" min={5} max={50} value={f.setPoints} onChange={(e) => setF({ ...f, setPoints: Number(e.target.value) })} /></Field>
          <Field label="Puntos del set decisivo"><input className="input" type="number" min={5} max={50} value={f.tiebreakPoints} onChange={(e) => setF({ ...f, tiebreakPoints: Number(e.target.value) })} /></Field>
        </div>
        <p className="faint" style={{ margin: 0, fontSize: 12 }}>Plantillas y alineaciones se toman de la temporada seleccionada{season ? ` (${season.name})` : ''}.</p>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <button className="btn btn-primary" disabled={create.isPending}>Crear y abrir</button>
        </div>
      </form>
    </Modal>
  );
}
