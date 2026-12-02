import { useMemo } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ROLE_LABEL, SCORING_SKILLS, buildMatchReport, fmtDuration,
  type LineupCell, type LineupRole, type MatchReport, type ReportPlayer, type ScoringSkill, type Side, type TeamReport,
} from '@volleyscope/domain';
import { useLiveMatch, type Bootstrap } from '../lib/live/useLiveMatch';
import { POSITION_ABBR_ES } from '../lib/i18n';
import { ErrorAlert, Splash } from '../components/ui';

const SKILL_ES: Record<ScoringSkill, string> = { attack: 'Ataque', block: 'Bloqueo', serve: 'Saque' };
const ROLE_POS: Record<LineupRole, keyof typeof POSITION_ABBR_ES> = {
  S: 'setter', OPP: 'opposite', OH1: 'outside_hitter', OH2: 'outside_hitter', MB1: 'middle_blocker', MB2: 'middle_blocker',
};
const time = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false }) : '—');
const date = (iso: string) => new Date(iso).toLocaleDateString('es-MX', { day: '2-digit', month: '2-digit', year: 'numeric' });

/** Match report in the layout of the official result sheet (P-2), printable on one A4 page. */
export function MatchReportPage() {
  const { id } = useParams() as { id: string };
  const live = useLiveMatch(id, null, 'Reporte');
  const { boot, bootError, state } = live;
  const report = useMemo(() => {
    if (!boot || !state) return null;
    const ros = (s: Side): ReportPlayer[] => (s === 'H' ? boot.home : boot.away).roster.map((p) => ({ ...p, position: p.position }));
    return buildMatchReport(state, { H: ros('H'), A: ros('A') });
  }, [boot, state]);
  if (bootError) return <div className="page"><ErrorAlert error={bootError} /></div>;
  if (!boot || !report) return <Splash label="Preparando reporte" />;
  return <Report boot={boot} r={report} />;
}

function Report({ boot, r }: { boot: Bootstrap; r: MatchReport }) {
  const m = boot.match;
  const cols = Array.from({ length: Math.max(m.bestOf, r.sets.length) }, (_, i) => i);
  const short = (s: Side) => (s === 'H' ? m.homeShort : m.awayShort);
  const name = (s: Side) => (s === 'H' ? m.homeName : m.awayName);
  return (
    <div className="rp-wrap">
      <div className="rp-toolbar no-print">
        <Link className="btn btn-sm" to={`/matches/${m.id}/live`}>‹ Centro de partido</Link>
        <span className="spacer" />
        {!r.finished && <span className="badge badge-live">Partido en curso: reporte provisional</span>}
        <button className="btn btn-sm btn-primary" onClick={() => window.print()} data-testid="report-print">Imprimir / Guardar PDF</button>
      </div>

      <article className="rp-sheet" data-testid="match-report">
        <header className="rp-head rp-box">
          <img className="rp-logo" src="/report/conferencia-nacional.svg" alt="Conferencia Nacional" />
          <div className="rp-title">
            <h1>{m.competition || 'Conferencia Nacional de Voleibol'}</h1>
            <div className="rp-sub"><span className="rp-tag">P-2</span> Resultado del partido{!r.finished && ' (provisional)'}</div>
            {m.venue && <div className="rp-sub2">{m.venue}</div>}
          </div>
          <img className="rp-logo" src="/report/borregos-mty.svg" alt="Borregos MTY" />
        </header>

        <section className="rp-row">
          <div className="rp-box rp-info">
            <div><b>Partido:</b> {m.homeName} – {m.awayName}</div>
            <div><b>Fecha:</b> {date(m.scheduledAt)}</div>
            {m.venue && <div><b>Sede:</b> {m.venue}</div>}
            <div><b>Duración:</b> <b>Inicio:</b> {time(r.startedAt)} <b>Fin:</b> {time(r.endedAt)} <b>Total:</b> {fmtDuration(r.totalMs)}</div>
          </div>
          <table className="rp-box rp-sets">
            <thead><tr><th>Equipos</th><th>Sets</th>{cols.map((i) => <th key={i}>{i + 1}</th>)}<th>Total</th></tr></thead>
            <tbody>
              {(['H', 'A'] as const).map((s) => (
                <tr key={s} className="big">
                  <td><b>{short(s)}</b></td><td><b>{r.teams[s].setsWon}</b></td>
                  {cols.map((i) => <td key={i}>{r.sets[i]?.score[s] ?? ''}</td>)}
                  <td>{r.teams[s].totalPoints}</td>
                </tr>
              ))}
              <tr><td colSpan={2} className="rt"><b>Duración:</b></td>{cols.map((i) => <td key={i}>{r.sets[i] ? fmtDuration(r.sets[i]!.durationMs) : ''}</td>)}<td>{fmtDuration(r.playingMs)}</td></tr>
            </tbody>
          </table>
        </section>

        <section className="rp-row">
          {(['H', 'A'] as const).map((s) => <TeamSheet key={s} t={r.teams[s]} title={`${short(s)} - ${name(s)}`} cols={cols} />)}
        </section>

        <h2 className="rp-h2">Rendimiento de equipos y jugadores</h2>
        <Performances r={r} short={short} />

        <div className="rp-legend">
          <span><i className="rp-cell start">1</i> Titular con posición inicial</span>
          <span><i className="rp-cell sub">7</i> Sustituto con el número del jugador que reemplaza</span>
          <span>Int. = intentos · (C) = capitán · (L) / L = líbero</span>
          <span>COL = colocador · OPU = opuesto · PUN = receptor · CEN = central · LÍB = líbero</span>
        </div>

        <footer className="rp-foot">
          <img src="/report/conferencia-nacional.svg" alt="" />
          <span>Borregos Performance · generado {new Date().toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })}</span>
          <img src="/report/borregos-mty.svg" alt="" />
        </footer>
      </article>
    </div>
  );
}

function Cell({ c }: { c: LineupCell }) {
  if (!c) return null;
  if (c.kind === 'start') return <span className="rp-cell start">{c.slot}</span>;
  if (c.kind === 'sub') return <span className="rp-cell sub">{c.replacedJersey ?? '·'}</span>;
  return <span className="rp-l">L</span>;
}

function TeamSheet({ t, title, cols }: { t: TeamReport; title: string; cols: number[] }) {
  return (
    <table className="rp-box rp-team" data-testid={`report-team-${t.side}`}>
      <thead>
        <tr><th colSpan={3 + cols.length * 2 + 1} className="rp-team-title">{title}</th></tr>
        <tr className="grp"><th /><th /><th /><th colSpan={cols.length}>Alineación</th><th colSpan={cols.length}>Puntos por set</th><th /></tr>
        <tr><th className="no">No</th><th className="lt">Nombre</th><th>Pos.</th>{cols.map((i) => <th key={`l${i}`}>{i + 1}</th>)}{cols.map((i) => <th key={`p${i}`}>{i + 1}</th>)}<th>T.</th></tr>
      </thead>
      <tbody>
        {t.rows.map((p) => (
          <tr key={p.playerId}>
            <td className="no">{p.jerseyNumber}</td>
            <td className="lt">{p.name}{p.isCaptain ? ' (C)' : ''}{p.isLibero ? ' (L)' : ''}</td>
            <td title={p.role ? ROLE_LABEL[p.role as LineupRole] : undefined}>{p.isLibero ? 'LÍB' : POSITION_ABBR_ES[p.role ? ROLE_POS[p.role as LineupRole] : (p.position as keyof typeof POSITION_ABBR_ES)] ?? ''}</td>
            {cols.map((i) => <td key={`l${i}`} className="c"><Cell c={p.lineup[i] ?? null} /></td>)}
            {cols.map((i) => <td key={`p${i}`} className="c">{p.pointsBySet[i] ?? ''}</td>)}
            <td className="c"><b>{p.total || ''}</b></td>
          </tr>
        ))}
        {t.rows.length === 0 && <tr><td colSpan={3 + cols.length * 2 + 1} className="faint">Sin plantilla registrada</td></tr>}
      </tbody>
    </table>
  );
}

function Performances({ r, short }: { r: MatchReport; short: (s: Side) => string }) {
  const H = r.teams.H, A = r.teams.A;
  const block = (t: TeamReport, k: ScoringSkill) => [
    { b: true, won: t.skills[k].won, atts: t.skills[k].atts, who: 'Total equipo' },
    ...t.skills[k].top.map((p) => ({ b: false, won: p.won, atts: p.atts, who: `${p.jerseyNumber} ${p.name}` })),
  ];
  const showOther = H.otherPoints > 0 || A.otherPoints > 0;
  const Group = ({ label, left, right }: { label: string; left: { b: boolean; won: number | string; atts: number | string; who: string }[]; right: typeof left }) => {
    const n = Math.max(left.length, right.length, 1);
    return (
      <tbody className="rp-grp">
        {Array.from({ length: n }, (_, i) => {
          const a = left[i], b = right[i];
          return (
            <tr key={i} className={i === 0 ? 'first' : ''}>
              <td className={a?.b ? 'b' : ''}>{a?.won ?? ''}</td><td className={a?.b ? 'b' : ''}>{a?.atts ?? ''}</td><td className={`lt ${a?.b ? 'b' : ''}`}>{a?.who ?? ''}</td>
              {i === 0 && <td rowSpan={n} className="skill">{label}</td>}
              <td className={b?.b ? 'b' : ''}>{b?.won ?? ''}</td><td className={b?.b ? 'b' : ''}>{b?.atts ?? ''}</td><td className={`lt ${b?.b ? 'b' : ''}`}>{b?.who ?? ''}</td>
            </tr>
          );
        })}
      </tbody>
    );
  };
  const row = (won: number, atts: number | '', who: string) => [{ b: true, won, atts, who }];
  const best = (t: TeamReport) => t.bestScorers.map((p) => ({ b: false, won: p.won, atts: p.atts, who: `${p.jerseyNumber} ${p.name}` }));
  return (
    <table className="rp-perf" data-testid="report-performance">
      <thead>
        <tr><th>Puntos ganados</th><th>Int. totales</th><th className="lt">No Nombre · {short('H')}</th><th>Fundamento</th><th>Puntos ganados</th><th>Int. totales</th><th className="lt">No Nombre · {short('A')}</th></tr>
      </thead>
      {SCORING_SKILLS.map((k) => <Group key={k} label={SKILL_ES[k]} left={block(H, k)} right={block(A, k)} />)}
      <Group label="Error rival" left={row(H.oppErrors, '', 'Total equipo')} right={row(A.oppErrors, '', 'Total equipo')} />
      {showOther && <Group label="Punto sin acción" left={row(H.otherPoints, '', 'Total equipo')} right={row(A.otherPoints, '', 'Total equipo')} />}
      <Group label="Total" left={row(H.totalPoints, H.totalAtts, 'Total equipo')} right={row(A.totalPoints, A.totalAtts, 'Total equipo')} />
      <tbody className="rp-gap"><tr><td colSpan={7} /></tr></tbody>
      <Group label="Mejores anotadores" left={best(H)} right={best(A)} />
    </table>
  );
}
