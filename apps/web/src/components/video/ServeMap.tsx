import { useState } from 'react';
import { serveLanding, type AnalysisAction } from '@volleyscope/domain';
import { TendencyCourt, TONE_COLOR } from '../ServeCourt';

/**
 * Serve / attack tendency of the current search (match, player, rotation, evaluation… filters apply):
 * where each team serves or attacks, as the arrows the scout drew and the share per landing zone.
 * Tap an arrow to play that action.
 */
export function ServeMapPanel({ results, onPlay }: { results: AnalysisAction[]; onPlay: (a: AnalysisAction) => void }) {
  const [skill, setSkill] = useState<'serve' | 'attack'>('serve');
  const all = results.filter((a) => a.skill === skill && !a.mirror);
  const teams = [...new Map(all.map((a) => [a.teamId, { id: a.teamId, short: a.teamShort, name: a.teamName }])).values()];
  const [teamSel, setTeam] = useState<string | null>(null);
  const team = teams.find((t) => t.id === teamSel) ?? teams[0] ?? null;
  const acts = team ? all.filter((a) => a.teamId === team.id) : [];
  const pathOf = (a: AnalysisAction) => (skill === 'serve' ? a.servePath : a.attackPath);
  const drawn = acts.filter((a) => pathOf(a));
  const zones: Record<string, number> = {};
  for (const a of drawn) {
    const l = serveLanding(pathOf(a)!);
    const k = l.kind === 'in' ? String(l.zone) : l.kind;
    zones[k] = (zones[k] ?? 0) + 1;
  }
  const byId = new Map(acts.map((a) => [a.id, a]));
  const tones = [...new Map(drawn.map((a) => [a.tone, a.evaluationLabel])).entries()];
  const label = skill === 'serve' ? 'saques' : 'remates';
  const opp = acts[0]?.opponentName;

  return (
    <div className="serve-map" data-testid="serve-map">
      <div className="stack" style={{ minWidth: 0, flex: '1 1 260px' }}>
        <div className="chips chips-sm" role="group" aria-label="Fundamento">
          {(['serve', 'attack'] as const).map((k) => (
            <button key={k} className={`chip ${skill === k ? 'on' : ''}`} aria-pressed={skill === k} onClick={() => setSkill(k)}>{k === 'serve' ? 'Saque' : 'Remate'}</button>
          ))}
        </div>
        {teams.length > 0 && (
          <div className="chips chips-sm" role="group" aria-label="Equipo">
            {teams.map((t) => (
              <button key={t.id} className={`chip ${team?.id === t.id ? 'on' : ''}`} aria-pressed={team?.id === t.id} onClick={() => setTeam(t.id)}>{t.short}</button>
            ))}
          </div>
        )}
        {!acts.length ? (
          <div className="empty"><b>Sin {label}</b>Ningún {skill === 'serve' ? 'saque' : 'remate'} cumple los filtros actuales.</div>
        ) : (
          <>
            <p style={{ margin: 0 }}><b>{team!.name}</b>{opp && skill === 'serve' ? <> · saca hacia {opp}</> : null}</p>
            <p className="faint" style={{ margin: 0, fontSize: 13 }} data-testid="serve-map-summary">{drawn.length} de {acts.length} {label} con dirección dibujada</p>
            <table className="table" style={{ maxWidth: 300 }}>
              <thead><tr><th>Caída</th><th className="num">{label[0]!.toUpperCase() + label.slice(1)}</th><th className="num">%</th></tr></thead>
              <tbody>
                {Object.entries(zones).sort((a, b) => b[1] - a[1]).map(([k, n]) => (
                  <tr key={k}><td>{/^\d$/.test(k) ? `Zona ${k}` : k === 'out' ? 'Fuera' : 'Red'}</td><td className="num">{n}</td><td className="num">{Math.round((n / drawn.length) * 100)}%</td></tr>
                ))}
              </tbody>
            </table>
            <div className="chips chips-sm">
              {tones.map(([t, l]) => <span key={t} className="chip" style={{ cursor: 'default' }}><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 5, background: TONE_COLOR[t] ?? '#fff' }} />{l}</span>)}
            </div>
            <p className="faint" style={{ margin: 0, fontSize: 12 }}>Zonas vistas desde el equipo que recibe (1 = zaguero derecho). Toca una flecha para ver la jugada.</p>
          </>
        )}
      </div>
      {acts.length > 0 && (
        <div style={{ maxWidth: 360, width: '100%' }}>
          <TendencyCourt label={`Tendencia de ${label} de ${team!.short}`} zones={zones} top={opp ?? 'Rival'} bottom={team!.short}
            paths={drawn.map((a) => ({
              path: pathOf(a)!, tone: a.tone, id: a.id,
              title: `${a.jerseyNumber ? `#${a.jerseyNumber} ` : ''}${a.playerName ?? a.teamShort} · ${a.evaluationLabel} · Set ${a.setNumber} · Rot ${a.rotation}`,
            }))}
            onPick={(id) => { const a = byId.get(id); if (a) onPlay(a); }} testId="tendency-analysis" />
        </div>
      )}
    </div>
  );
}
