import { serveLanding, type AnalysisAction } from '@volleyscope/domain';
import { ServeArrow, ServeCourtSvg } from '../ServeCourt';

const TONE_COLOR: Record<string, string> = {
  great: '#30d158', good: '#64d2ff', neutral: '#ffffff', poor: '#ff9f0a', bad: '#ff453a',
};

/**
 * Post-match serve map: every serve in the current search (player, rotation, evaluation, zone, match…
 * filters apply) drawn as the arrow the scout recorded. Tap an arrow to play that serve.
 */
export function ServeMapPanel({ results, onPlay }: { results: AnalysisAction[]; onPlay: (a: AnalysisAction) => void }) {
  const serves = results.filter((a) => a.skill === 'serve');
  const drawn = serves.filter((a) => a.servePath);
  const zones = new Map<string, number>();
  for (const a of drawn) {
    const l = serveLanding(a.servePath!);
    const k = l.kind === 'in' ? `Zona ${l.zone}` : l.kind === 'net' ? 'Red' : 'Fuera';
    zones.set(k, (zones.get(k) ?? 0) + 1);
  }
  const tones = [...new Set(drawn.map((a) => a.tone))];
  if (!serves.length) return <div className="empty"><b>Sin saques</b>Ningún saque cumple los filtros actuales. Usa «Acción: Saque», jugador, rotación o valoración para acotar.</div>;
  return (
    <div className="serve-map" data-testid="serve-map">
      <div style={{ maxWidth: 360, width: '100%' }}>
        <ServeCourtSvg label={`Mapa de ${drawn.length} saques`} top="Recepción" bottom="Saque">
          {drawn.map((a) => (
            <g key={a.id} onClick={() => onPlay(a)} style={{ cursor: 'pointer' }} data-testid="serve-arrow" data-action={a.id}>
              <ServeArrow p={a.servePath!} color={TONE_COLOR[a.tone] ?? '#fff'} width={0.14} opacity={0.9}
                title={`${a.jerseyNumber ? `#${a.jerseyNumber} ` : ''}${a.playerName ?? a.teamShort} · ${a.evaluationLabel} · Set ${a.setNumber} · Rot ${a.rotation}`} />
            </g>
          ))}
        </ServeCourtSvg>
      </div>
      <div className="stack" style={{ minWidth: 0, flex: 1 }}>
        <p className="faint" style={{ margin: 0, fontSize: 13 }} data-testid="serve-map-summary">{drawn.length} de {serves.length} saques con dirección dibujada</p>
        <div className="chips chips-sm">
          {tones.map((t) => <span key={t} className="chip" style={{ cursor: 'default' }}><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 5, background: TONE_COLOR[t] ?? '#fff' }} />{drawn.find((a) => a.tone === t)!.evaluationLabel}</span>)}
        </div>
        <table className="table" style={{ maxWidth: 280 }}>
          <thead><tr><th>Caída</th><th className="num">Saques</th></tr></thead>
          <tbody>{[...zones.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => <tr key={k}><td>{k}</td><td className="num">{n}</td></tr>)}</tbody>
        </table>
        <p className="faint" style={{ margin: 0, fontSize: 12 }}>Zonas vistas desde el equipo receptor (1 = zaguero derecho). Toca una flecha para ver el saque.</p>
      </div>
    </div>
  );
}
