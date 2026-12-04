import { useMemo, useState } from 'react';
import type { ActionFilters, AnalysisAction, CategoryFilter, MatchData } from '@volleyscope/domain';
import { Segmented, Switch } from '../ui';

export const CATEGORY_LABEL: Record<CategoryFilter, string> = {
  excellent: 'Excelente', positive: 'Positiva', neutral: 'Neutra', negative: 'Negativa', error: 'Error', point: 'Punto',
};
const CATS: CategoryFilter[] = ['excellent', 'positive', 'neutral', 'negative', 'error', 'point'];

function toggle<T>(list: T[] | undefined, v: T): T[] {
  const l = list ?? [];
  return l.includes(v) ? l.filter((x) => x !== v) : [...l, v];
}

function Chips<T extends string | number>({ label, values, options, onChange }: {
  label: string; values: T[] | undefined; options: { value: T; label: string; count?: number }[]; onChange: (v: T[]) => void;
}) {
  return (
    <fieldset className="fgroup">
      <legend>{label}{values?.length ? <button type="button" className="link fclear" onClick={() => onChange([])}>Quitar</button> : null}</legend>
      <div className="chips chips-sm">
        {options.map((o) => (
          <button key={String(o.value)} type="button" className={`chip ${values?.includes(o.value) ? 'on' : ''}`} aria-pressed={!!values?.includes(o.value)}
            onClick={() => onChange(toggle(values, o.value))}>
            {o.label}{o.count != null && <span className="chip-count">{o.count}</span>}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/** Every option comes from the recorded events; counts show how many actions each value has. */
export function FilterPanel({ actions, matches, filters, onChange }: {
  actions: AnalysisAction[]; matches: MatchData[]; filters: ActionFilters; onChange: (f: ActionFilters) => void;
}) {
  const set = <K extends keyof ActionFilters>(k: K, v: ActionFilters[K]) => onChange({ ...filters, [k]: v });
  const [playerQ, setPlayerQ] = useState('');
  // Less used filters live under «Más filtros» (the column stays short); open when one of them is in use.
  const advanced = [filters.startZones?.length, filters.endZones?.length, filters.phase && filters.phase !== 'all', filters.attackPhase && filters.attackPhase !== 'all',
    filters.rallyResult && filters.rallyResult !== 'all', filters.opponentIds?.length, filters.dateFrom, filters.dateTo].filter(Boolean).length;
  const [more, setMore] = useState(advanced > 0);
  const dict = matches[0]?.match.dictionary;

  const count = <K,>(key: (a: AnalysisAction) => K) => {
    const m = new Map<K, number>();
    for (const a of actions) m.set(key(a), (m.get(key(a)) ?? 0) + 1);
    return m;
  };
  const players = useMemo(() => {
    const m = new Map<string, { id: string; name: string; jersey: number | null; team: string; own: boolean; n: number }>();
    for (const a of actions) {
      if (!a.playerId) continue;
      const p = m.get(a.playerId) ?? { id: a.playerId, name: a.playerName ?? '—', jersey: a.jerseyNumber, team: a.teamShort, own: a.own, n: 0 };
      p.n++; m.set(a.playerId, p);
    }
    return [...m.values()].sort((x, y) => Number(y.own) - Number(x.own) || x.team.localeCompare(y.team) || (x.jersey ?? 99) - (y.jersey ?? 99));
  }, [actions]);
  const opponents = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of actions) if (a.own) m.set(a.opponentId, a.opponentName);
    return [...m.entries()];
  }, [actions]);
  const skills = count((a) => a.skill);
  const cats = count((a) => a.category);
  const points = actions.filter((a) => a.outcome === 'point').length;
  const sets = count((a) => a.setNumber);
  const rots = count((a) => a.rotation);
  const sz = count((a) => a.startZone);
  const ez = count((a) => a.endZone);
  const selSkills = filters.skills ?? [];
  const evalOptions = dict ? dict.skills.filter((s) => selSkills.includes(s.key)).flatMap((s) => s.evaluations.map((e) => ({ value: `${s.key}.${e.code}`, label: selSkills.length > 1 ? `${s.short} ${e.label}` : e.label }))) : [];
  const typeOptions = dict ? dict.skills.filter((s) => selSkills.includes(s.key)).flatMap((s) => (s.types ?? []).map((t) => ({ value: t.code, label: t.label }))) : [];
  const shownPlayers = players.filter((p) => !playerQ || `${p.jersey ?? ''} ${p.name} ${p.team}`.toLowerCase().includes(playerQ.toLowerCase()));

  return (
    <div className="filters" aria-label="Filtros de búsqueda">
      <fieldset className="fgroup">
        <legend>Partidos{filters.matchIds?.length ? <button type="button" className="link fclear" onClick={() => set('matchIds', [])}>Todos</button> : null}</legend>
        <div className="flist">
          {matches.map((d) => {
            const m = d.match;
            const on = !!filters.matchIds?.includes(m.id);
            return (
              <label key={m.id} className={`frow ${on ? 'on' : ''}`}>
                <input type="checkbox" checked={on} onChange={() => set('matchIds', toggle(filters.matchIds, m.id))} />
                <span><b>{m.homeShort} – {m.awayShort}</b><span className="faint"> · {new Date(m.scheduledAt).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' })}{d.videos.length ? ` · ${d.videos.length} video${d.videos.length > 1 ? 's' : ''}` : ' · sin video'}</span></span>
              </label>
            );
          })}
        </div>
      </fieldset>
      <fieldset className="fgroup">
        <legend>Equipo</legend>
        <Segmented label="Equipo" value={filters.team ?? 'all'} onChange={(v) => set('team', v)} options={[{ value: 'all', label: 'Ambos' }, { value: 'own', label: 'Propio' }, { value: 'rival', label: 'Rival' }]} />
      </fieldset>
      <fieldset className="fgroup">
        <legend>Jugadores{filters.playerIds?.length ? <button type="button" className="link fclear" onClick={() => set('playerIds', [])}>Quitar ({filters.playerIds.length})</button> : null}</legend>
        <input className="input input-sm" placeholder="Buscar jugador o número" value={playerQ} onChange={(e) => setPlayerQ(e.target.value)} aria-label="Buscar jugador" />
        <div className="flist flist-players">
          {shownPlayers.map((p) => {
            const on = !!filters.playerIds?.includes(p.id);
            return (
              <label key={p.id} className={`frow ${on ? 'on' : ''}`}>
                <input type="checkbox" checked={on} onChange={() => set('playerIds', toggle(filters.playerIds, p.id))} />
                <span className={`pnum ${p.own ? '' : 'rival'}`}>{p.jersey ?? '–'}</span>
                <span style={{ flex: 1 }}>{p.name} <span className="faint">{p.team}</span></span>
                <span className="faint num">{p.n}</span>
              </label>
            );
          })}
          {!shownPlayers.length && <span className="faint" style={{ fontSize: 13 }}>Sin jugadores con acciones registradas.</span>}
        </div>
      </fieldset>
      <Chips label="Fundamento" values={filters.skills} onChange={(v) => onChange({ ...filters, skills: v, evaluations: [], types: [] })}
        options={(dict?.skills ?? []).filter((s) => skills.has(s.key)).map((s) => ({ value: s.key, label: s.label, count: skills.get(s.key) }))} />
      <Chips label="Evaluación" values={filters.categories} onChange={(v) => set('categories', v)}
        options={CATS.map((c) => ({ value: c, label: CATEGORY_LABEL[c], count: c === 'point' ? points : cats.get(c) ?? 0 }))} />
      {evalOptions.length > 0 && <Chips label="Resultado exacto" values={filters.evaluations} onChange={(v) => set('evaluations', v)} options={evalOptions} />}
      {typeOptions.length > 0 && <Chips label="Tipo" values={filters.types} onChange={(v) => set('types', v)} options={typeOptions} />}
      <Chips label="Set" values={filters.sets} onChange={(v) => set('sets', v)} options={[...sets.keys()].sort().map((n) => ({ value: n, label: `Set ${n}`, count: sets.get(n) }))} />
      <Chips label="Rotación" values={filters.rotations} onChange={(v) => set('rotations', v)} options={[1, 2, 3, 4, 5, 6].map((n) => ({ value: n, label: `R${n}`, count: rots.get(n) ?? 0 }))} />
      <details className="fmore" open={more || advanced > 0} onToggle={(e) => setMore((e.target as HTMLDetailsElement).open)}>
      <summary>Más filtros{advanced > 0 && <span className="pcount">{advanced}</span>}<span className="faint">zonas, situación táctica, rally, rival, fechas</span></summary>
      <Chips label="Zona de inicio" values={filters.startZones} onChange={(v) => set('startZones', v)} options={[1, 2, 3, 4, 5, 6, 7, 8, 9].filter((z) => sz.has(z)).map((z) => ({ value: z, label: `Z${z}`, count: sz.get(z) }))} />
      <Chips label="Zona de destino (dirección)" values={filters.endZones} onChange={(v) => set('endZones', v)} options={[1, 2, 3, 4, 5, 6, 7, 8, 9].filter((z) => ez.has(z)).map((z) => ({ value: z, label: `Z${z}`, count: ez.get(z) }))} />
      <fieldset className="fgroup">
        <legend>Situación táctica</legend>
        <Segmented label="Fase" value={filters.phase ?? 'all'} onChange={(v) => set('phase', v)} options={[{ value: 'all', label: 'Todas' }, { value: 'sideout', label: 'Side-out' }, { value: 'breakpoint', label: 'Break point' }]} />
        <div style={{ height: 8 }} />
        <Segmented label="Ataque" value={filters.attackPhase ?? 'all'} onChange={(v) => set('attackPhase', v)} options={[{ value: 'all', label: 'Todo ataque' }, { value: 'K1', label: 'K1' }, { value: 'transition', label: 'Transición' }]} />
      </fieldset>
      <fieldset className="fgroup">
        <legend>Resultado del rally</legend>
        <Segmented label="Rally" value={filters.rallyResult ?? 'all'} onChange={(v) => set('rallyResult', v)} options={[{ value: 'all', label: 'Todos' }, { value: 'won', label: 'Ganado' }, { value: 'lost', label: 'Perdido' }]} />
      </fieldset>
      {opponents.length > 1 && <Chips label="Rival" values={filters.opponentIds} onChange={(v) => set('opponentIds', v)} options={opponents.map(([id, name]) => ({ value: id, label: name }))} />}
      <fieldset className="fgroup">
        <legend>Fechas</legend>
        <div style={{ display: 'flex', gap: 8 }}>
          <input className="input input-sm" type="date" aria-label="Desde" value={filters.dateFrom ?? ''} onChange={(e) => set('dateFrom', e.target.value || undefined)} />
          <input className="input input-sm" type="date" aria-label="Hasta" value={filters.dateTo ?? ''} onChange={(e) => set('dateTo', e.target.value || undefined)} />
        </div>
      </fieldset>
      </details>
      <label className="toggle-row" style={{ padding: '8px 0' }}>
        <span>Solo acciones con video</span>
        <Switch label="Solo acciones con video" checked={!!filters.withVideo} onChange={(v) => set('withVideo', v)} />
      </label>
    </div>
  );
}

/** Ready-made team scouting collections; they combine with any other filter (set, rotation…). */
export const COLLECTIONS: { label: string; f: ActionFilters }[] = [
  { label: 'Saques rivales', f: { team: 'rival', skills: ['serve'] } },
  { label: 'Recepción propia', f: { team: 'own', skills: ['reception'] } },
  { label: 'Ataque K1 propio', f: { team: 'own', skills: ['attack'], attackPhase: 'K1' } },
  { label: 'Ataque rival en transición', f: { team: 'rival', skills: ['attack'], attackPhase: 'transition' } },
  { label: 'Puntos propios', f: { team: 'own', categories: ['point'] } },
  { label: 'Errores propios', f: { team: 'own', categories: ['error'] } },
  { label: 'Bloqueos', f: { skills: ['block'] } },
];

export function filtersFromParams(p: URLSearchParams): ActionFilters {
  const list = (k: string) => p.get(k)?.split(',').filter(Boolean);
  const nums = (k: string) => list(k)?.map(Number).filter(Number.isFinite);
  const f: ActionFilters = {};
  if (list('match')) f.matchIds = list('match');
  if (list('player')) f.playerIds = list('player');
  if (list('skill')) f.skills = list('skill');
  if (list('cat')) f.categories = list('cat') as CategoryFilter[];
  if (nums('set')) f.sets = nums('set');
  if (nums('rotation')) f.rotations = nums('rotation');
  const team = p.get('team');
  if (team === 'own' || team === 'rival') f.team = team;
  return f;
}
