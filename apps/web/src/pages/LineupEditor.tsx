import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { POSITION_ABBR, SLOTS, rotate, validateLineup, type Lineup, type Slot } from '@volleyscope/domain';
import { api, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import type { RosterEntry, Team, TeamLineup } from '../lib/types';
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

  if (q.isLoading) return <div className="faint">Loading…</div>;
  if (active.length === 0) return <div className="panel empty">Add players to the roster before configuring a lineup.</div>;
  const inSix = new Set(Object.values(draft.slots).filter(Boolean));

  return (
    <div className="panel">
      <div className="panel-head">
        <h2>Default starting lineup</h2>
        <span className="dim" style={{ fontSize: 12 }}>Prefilled when a match is created. Slot 1 serves first.</span>
        <div className="spacer" />
        {canEdit && <>
          <button className="btn btn-sm" onClick={rotateDraft} disabled={SLOTS.some((s) => !draft.slots[s])} title="Rotate every player one position clockwise">Rotate ↻</button>
          {q.data?.lineup.isSet && <button className="btn btn-sm btn-danger" disabled={clear.isPending} onClick={() => confirm('Clear the saved lineup?') && clear.mutate()}>Clear</button>}
          <button className="btn btn-sm btn-primary" disabled={!dirty || errors.length > 0 || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Saving…' : saved ? 'Saved ✓' : 'Save lineup'}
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
                  role="button" aria-label={`Slot ${s}${r ? `: #${r.jerseyNumber} ${r.lastName}` : ': empty'}`} tabIndex={canEdit ? 0 : -1}
                  onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && canEdit && setSelected(s)}>
                  <circle className="slot-ring" cx={x} cy={y} r={0.95} fill={r ? team.color : 'rgba(0,0,0,0.25)'} stroke="#fff" strokeWidth={0.05} strokeDasharray={r ? undefined : '0.15 0.12'} />
                  <text x={x} y={y + (r ? 0.05 : 0.15)} textAnchor="middle" fontSize={r ? 0.75 : 0.5} fontWeight={700} fill="#fff" fontFamily="var(--mono)">{r ? r.jerseyNumber : '+'}</text>
                  {r && <text x={x} y={y + 0.55} textAnchor="middle" fontSize={0.3} fill="#fff" opacity={0.9}>{POSITION_ABBR[r.position]}</text>}
                  <text x={x} y={y + 1.45} textAnchor="middle" fontSize={0.34} fill="#fff" opacity={0.85}>{r ? r.lastName.slice(0, 12) : `Slot ${s}`}</text>
                  <text x={x - 0.95} y={y - 0.7} fontSize={0.3} fill="#fff" opacity={0.6} fontFamily="var(--mono)">{s}</text>
                </g>
              );
            })}
          </HalfCourt>
          <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="dim" style={{ fontSize: 12 }}>Liberos:</span>
            {draft.liberos.length === 0 ? <span className="faint" style={{ fontSize: 12 }}>none</span> : draft.liberos.map((id) => {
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
                <h3 style={{ marginBottom: 8 }}>{selected ? `Assign slot ${selected}` : 'Select a slot on the court'}</h3>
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
                <h3 style={{ marginBottom: 8 }}>Liberos (max 2)</h3>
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
          ) : !q.data?.lineup.isSet && <div className="faint">No default lineup saved.</div>}
        </div>
      </div>
    </div>
  );
}
