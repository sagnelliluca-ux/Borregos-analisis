import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SLOTS, rotate, validateLineup, type Lineup, type Slot } from '@volleyscope/domain';
import { api, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import type { RosterEntry, Team, TeamLineup } from '../lib/types';
import { POSITION_ABBR_ES } from '../lib/i18n';
import { HalfCourt, SLOT_CENTER } from '../components/HalfCourt';
import { ErrorAlert, Jersey, PositionBadge } from '../components/ui';

type Draft = { slots: Record<Slot, string | null>; liberos: string[] };
const emptyDraft = (): Draft => ({ slots: { 1: null, 2: null, 3: null, 4: null, 5: null, 6: null }, liberos: [] });

export function LineupEditor({ team, seasonId, roster }: { team: Team; seasonId: string; roster: RosterEntry[] }) {
  const { canEdit } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['lineup', team.id, seasonId],
    queryFn: () => api.get<{ lineup: TeamLineup }>(`/teams/${team.id}/lineup${qs({ seasonId })}`),
  });
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [selected, setSelected] = useState<Slot | null>(1);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!q.data) return;
    const d = emptyDraft();
    for (const s of SLOTS) d.slots[s] = q.data.lineup.slots[s] ?? null;
    d.liberos = q.data.lineup.liberos;
    setDraft(d);
  }, [q.data]);

  const byId = useMemo(() => new Map(roster.map((r) => [r.playerId, r])), [roster]);
  const active = roster.filter((r) => r.isActive);
  const issues = useMemo(
    () => validateLineup(draft, roster.map((r) => ({ playerId: r.playerId, jersey: r.jerseyNumber, position: r.position, active: r.isActive }))),
    [draft, roster],
  );
  const errors = issues.filter((i) => i.level === 'error');
  const warnings = issues.filter((i) => i.level === 'warning');
  const dirty = q.data ? JSON.stringify(draft) !== JSON.stringify({ slots: Object.fromEntries(SLOTS.map((s) => [s, q.data.lineup.slots[s] ?? null])), liberos: q.data.lineup.liberos }) : false;

  const save = useMutation({
    mutationFn: () => api.put<{ lineup: TeamLineup }>(`/teams/${team.id}/lineup`, { seasonId, ...draft }),
    onSuccess: (r) => { qc.setQueryData(['lineup', team.id, seasonId], r); setSaved(true); setTimeout(() => setSaved(false), 2000); },
  });
  const clear = useMutation({
    mutationFn: () => api.del(`/teams/${team.id}/lineup${qs({ seasonId })}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['lineup', team.id, seasonId] }); },
  });

  function assign(playerId: string) {
    if (!selected) return;
    setDraft((d) => {
      const slots = { ...d.slots };
      // If the player already stands in another slot, swap them.
      const from = SLOTS.find((s) => slots[s] === playerId);
      if (from) slots[from] = slots[selected];
      slots[selected] = playerId;
      return { slots, liberos: d.liberos.filter((l) => l !== playerId) };
    });
    // Advance to the next empty slot for fast entry.
    const next = SLOTS.find((s) => s !== selected && !draft.slots[s] && draft.slots[s] !== playerId);
    setSelected(next ?? selected);
  }
  function toggleLibero(playerId: string) {
    setDraft((d) => d.liberos.includes(playerId)
      ? { ...d, liberos: d.liberos.filter((l) => l !== playerId) }
      : { ...d, liberos: [...d.liberos, playerId] });
  }
  const rotateDraft = () => {
    if (SLOTS.some((s) => !draft.slots[s])) return;
    setDraft((d) => ({ ...d, slots: rotate(d.slots as Lineup) }));
  };

  if (q.isLoading) return <div className="skeleton" style={{ height: 360 }} />;
  if (active.length === 0) return <div className="panel empty"><b>Sin jugadores activos</b>Añade jugadores a la plantilla antes de configurar la alineación.</div>;
  const inSix = new Set(Object.values(draft.slots).filter(Boolean));

  return (
    <div className="panel">
      <div className="panel-head">
        <div><h2>Alineación inicial</h2><div className="faint" style={{ fontSize: 13, marginTop: 2 }}>Se usa al iniciar cada set. La posición 1 saca primero.</div></div>
        <div className="spacer" />
        {canEdit && <>
          <button className="btn btn-sm" onClick={rotateDraft} disabled={SLOTS.some((s) => !draft.slots[s])} title="Rota a todos una posición en sentido horario">Rotar ↻</button>
          {q.data?.lineup.isSet && <button className="btn btn-sm btn-danger" disabled={clear.isPending} onClick={() => confirm('¿Borrar la alineación guardada?') && clear.mutate()}>Borrar</button>}
          <button className="btn btn-sm btn-primary" disabled={!dirty || errors.length > 0 || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Guardando…' : saved ? 'Guardada ✓' : 'Guardar alineación'}
          </button>
        </>}
      </div>
      <div className="panel-body court-wrap">
        <div className="court">
          <HalfCourt label={`${team.name} starting lineup`}>
            {SLOTS.map((s) => {
              const r = draft.slots[s] ? byId.get(draft.slots[s]!) : undefined;
              const { x, y } = SLOT_CENTER[s];
              return (
                <g key={s} className={`court-slot ${selected === s ? 'selected' : ''}`} onClick={() => canEdit && setSelected(s)}
                  role="button" aria-label={`Posición ${s}${r ? `: #${r.jerseyNumber} ${r.lastName}` : ': vacía'}`} tabIndex={canEdit ? 0 : -1}
                  onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && canEdit && setSelected(s)}>
                  <circle className="slot-ring" cx={x} cy={y} r={0.95} fill={r ? team.color : 'rgba(255,255,255,0.06)'} stroke="#fff" strokeWidth={0.05} strokeDasharray={r ? undefined : '0.15 0.12'} />
                  {/* Labels are laid out at 100× and scaled down: Chromium mis-renders fractional font sizes in scaled SVG. */}
                  <g transform={`translate(${x} ${y}) scale(0.01)`} style={{ pointerEvents: 'none' }}>
                    <text y={r ? 5 : 15} textAnchor="middle" fontSize={r ? 72 : 50} fontWeight={700} fill="#fff" style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.03em' }}>{r ? r.jerseyNumber : '+'}</text>
                    {r && <text y={52} textAnchor="middle" fontSize={24} fontWeight={700} fill="#fff" opacity={0.85} style={{ letterSpacing: '0.06em' }}>{POSITION_ABBR_ES[r.position]}</text>}
                    <text y={142} textAnchor="middle" fontSize={32} fontWeight={600} fill="#fff" opacity={0.92}>{r ? r.lastName.slice(0, 12) : `Posición ${s}`}</text>
                    <text x={-95} y={-70} fontSize={26} fontWeight={600} fill="#fff" opacity={0.55}>{s}</text>
                  </g>
                </g>
              );
            })}
          </HalfCourt>
          <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="dim" style={{ fontSize: 13 }}>Líberos:</span>
            {draft.liberos.length === 0 ? <span className="faint" style={{ fontSize: 13 }}>ninguno</span> : draft.liberos.map((id) => {
              const r = byId.get(id);
              return r ? <span key={id} style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><Jersey n={r.jerseyNumber} color="#ff8a65" /> {r.lastName}</span> : null;
            })}
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <ErrorAlert error={save.error || clear.error} />
          {errors.length > 0 && SLOTS.some((s) => draft.slots[s]) && (
            <div className="alert alert-error"><ul className="issue-list">{errors.map((i, k) => <li key={k}>{i.message}</li>)}</ul></div>
          )}
          {warnings.length > 0 && (
            <div className="alert alert-warning"><ul className="issue-list">{warnings.map((i, k) => <li key={k}>{i.message}</li>)}</ul></div>
          )}
          {canEdit ? (
            <>
              <div>
                <h3 style={{ marginBottom: 8 }}>{selected ? `Asignar posición ${selected}` : 'Elige una posición en la pista'}</h3>
                <div className="slot-pick">
                  {active.filter((r) => r.position !== 'libero').map((r) => (
                    <button key={r.id} className={`btn ${inSix.has(r.playerId) ? 'in-use' : ''}`} onClick={() => assign(r.playerId)} disabled={!selected}>
                      <Jersey n={r.jerseyNumber} color={team.color} /> <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.lastName}</span>
                      <span style={{ marginLeft: 'auto' }}><PositionBadge position={r.position} /></span>
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <h3 style={{ marginBottom: 8 }}>Líberos (máx. 2)</h3>
                <div className="slot-pick">
                  {active.filter((r) => !inSix.has(r.playerId)).map((r) => (
                    <label key={r.id} className="check btn" style={{ justifyContent: 'flex-start' }}>
                      <input type="checkbox" checked={draft.liberos.includes(r.playerId)} onChange={() => toggleLibero(r.playerId)} />
                      <span className="num">#{r.jerseyNumber}</span> {r.lastName} <span style={{ marginLeft: 'auto' }}><PositionBadge position={r.position} /></span>
                    </label>
                  ))}
                </div>
              </div>
            </>
          ) : !q.data?.lineup.isSet && <div className="faint">No hay alineación guardada.</div>}
        </div>
      </div>
    </div>
  );
}
