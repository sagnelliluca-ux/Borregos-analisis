import { useMemo, useState } from 'react';
import {
  COURT_GRID, DIAGONAL_PAIRS, ROLES, ROLE_LABEL, ROLE_SHORT, SLOTS, diagonalOf, infer51, remainingPairs, rolesFromSlots,
  slotRoles51, validateRotational, type LineupRole, type LineupSystem, type Position, type SideLineup, type Slot,
} from '@volleyscope/domain';
import { HalfCourt, SLOT_CENTER } from './HalfCourt';
import { POSITION_ABBR_ES } from '../lib/i18n';

/** Minimal roster entry the builder needs (team page and live bootstrap both provide it). */
export interface BuilderPlayer { playerId: string; jerseyNumber: number; firstName: string; lastName: string; position: Position }

/**
 * Editable state of one team's starting lineup.
 *  - '5-1': players are kept per ROLE; their rotational positions are derived by the rules engine from
 *    the setter's start and the outside hitters' diagonal (the opposite is always the setter's diagonal).
 *  - 'custom': advanced mode, free position → player (other systems); only structural checks.
 *  - 'none': no lineup for this team (score and serve still work; rotation counted by side-outs).
 */
export interface LineupDraft {
  mode: '5-1' | 'custom' | 'none';
  setterSlot: Slot | null;
  outsidePair: readonly [Slot, Slot] | null;
  byRole: Partial<Record<LineupRole, string>>;
  slots: Partial<Record<Slot, string>>;
  customSetter: string | null;
  liberos: string[];
}

export const emptyDraft = (mode: LineupDraft['mode'] = '5-1'): LineupDraft =>
  ({ mode, setterSlot: null, outsidePair: null, byRole: {}, slots: {}, customSetter: null, liberos: [] });

/** Positions held by each player in the draft (derived; never edited directly in 5-1). */
export function draftSlots(d: LineupDraft): Partial<Record<Slot, string>> {
  if (d.mode === 'custom') return d.slots;
  if (d.mode !== '5-1' || !d.setterSlot || !d.outsidePair) return d.setterSlot && d.byRole.S ? { [d.setterSlot]: d.byRole.S } : {};
  const sr = slotRoles51(d.setterSlot, d.outsidePair);
  const out: Partial<Record<Slot, string>> = {};
  for (const s of SLOTS) { const id = d.byRole[sr[s]]; if (id) out[s] = id; }
  return out;
}

/** Everything that blocks confirming the draft (empty = valid). */
export function draftIssues(d: LineupDraft): string[] {
  if (d.mode === 'none') return [];
  const out: string[] = [];
  if (d.mode === '5-1') {
    if (!d.byRole.S) out.push('Elige al colocador');
    else if (!d.setterSlot) out.push('Elige la posición inicial del colocador');
    else if (!d.outsidePair) out.push('Elige la diagonal de los receptores');
  }
  const slots = draftSlots(d);
  const l = { slots, system: (d.mode === '5-1' ? '5-1' : 'custom') as LineupSystem, roles: d.mode === '5-1' && d.setterSlot && d.outsidePair ? rolesFromSlots(slots, slotRoles51(d.setterSlot, d.outsidePair)) : undefined };
  if (!out.length) out.push(...validateRotational(l).map((i) => i.message));
  const six = new Set(Object.values(slots));
  if (d.liberos.some((id) => six.has(id))) out.push('Un líbero no puede estar entre los seis titulares');
  if (d.liberos.length > 2) out.push('Máximo dos líberos');
  return [...new Set(out)];
}

/** The draft as the lineup recorded in the set.start op / saved as the team default. */
export function draftToLineup(d: LineupDraft): SideLineup | null {
  if (d.mode === 'none' || draftIssues(d).length) return null;
  const slots = draftSlots(d);
  if (d.mode === 'custom') return { slots, liberos: d.liberos, setterId: d.customSetter, roles: null, system: 'custom' };
  const roles = rolesFromSlots(slots, slotRoles51(d.setterSlot!, d.outsidePair!));
  return { slots, liberos: d.liberos, setterId: d.byRole.S ?? null, roles, system: '5-1' };
}

/** Build a draft from a saved lineup; without roles, a 5-1 is inferred from the roster positions. */
export function draftFromLineup(l: { slots: Partial<Record<Slot | string, string | null>>; liberos: string[]; roles?: Record<string, LineupRole> | null; system?: LineupSystem | null; setterId?: string | null } | null,
  roster: BuilderPlayer[]): LineupDraft {
  if (!l) return emptyDraft(roster.filter((r) => r.position !== 'libero').length >= 6 ? '5-1' : 'none');
  const slots: Partial<Record<Slot, string>> = {};
  for (const s of SLOTS) { const id = l.slots[s] ?? l.slots[String(s)]; if (id) slots[s] = id; }
  const pos = new Map(roster.map((r) => [r.playerId, r.position]));
  if (l.system !== 'custom') {
    const inf = infer51(slots, l.roles ?? null, (id) => pos.get(id));
    if (inf) {
      const d: LineupDraft = { ...emptyDraft('5-1'), setterSlot: inf.setterSlot, outsidePair: inf.outsidePair, liberos: [...l.liberos] };
      const sr = slotRoles51(inf.setterSlot, inf.outsidePair);
      for (const s of SLOTS) if (slots[s]) d.byRole[sr[s]] = slots[s];
      if (!draftIssues(d).length || !l.roles) return d;
    }
  }
  return { ...emptyDraft('custom'), slots, customSetter: l.setterId ?? Object.entries(l.roles ?? {}).find(([, r]) => r === 'S')?.[0] ?? null, liberos: [...l.liberos] };
}

const ROLE_POSITION: Record<LineupRole, Position> = { S: 'setter', OPP: 'opposite', OH1: 'outside_hitter', OH2: 'outside_hitter', MB1: 'middle_blocker', MB2: 'middle_blocker' };
const GROUP_COLOR = { S: '#ffd60a', OH: '#30d158', MB: '#ff9f0a' } as const;
const roleGroup = (r: LineupRole) => (r === 'S' || r === 'OPP' ? 'S' : r.startsWith('OH') ? 'OH' : 'MB');

type Field = { kind: 'role'; role: LineupRole } | { kind: 'slot'; slot: Slot } | { kind: 'libero' } | { kind: 'setter' };

/** Guided starting-lineup screen: setter → setter's start position → opposite (auto diagonal) → outsides → middles → liberos. */
export function LineupBuilder({ roster, color, value, onChange, label, testId }: {
  roster: BuilderPlayer[]; color: string; value: LineupDraft; onChange: (d: LineupDraft) => void; label: string; testId?: string;
}) {
  const d = value;
  const byId = useMemo(() => new Map(roster.map((r) => [r.playerId, r])), [roster]);
  const slots = draftSlots(d);
  const sr = d.mode === '5-1' && d.setterSlot && d.outsidePair ? slotRoles51(d.setterSlot, d.outsidePair) : null;
  const issues = draftIssues(d);
  const [field, setField] = useState<Field>(d.mode === 'custom' ? { kind: 'slot', slot: 1 } : { kind: 'role', role: 'S' });

  const fields: Field[] = d.mode === 'custom'
    ? [...SLOTS.map((s) => ({ kind: 'slot', slot: s }) as Field), { kind: 'setter' }, { kind: 'libero' }]
    : [...ROLES.map((r) => ({ kind: 'role', role: r }) as Field), { kind: 'libero' }];
  const same = (a: Field, b: Field) => a.kind === b.kind && (a.kind !== 'role' || a.role === (b as { role: LineupRole }).role) && (a.kind !== 'slot' || a.slot === (b as { slot: Slot }).slot);
  const fieldValue = (f: Field): string | null =>
    f.kind === 'role' ? d.byRole[f.role] ?? null : f.kind === 'slot' ? d.slots[f.slot] ?? null : f.kind === 'setter' ? d.customSetter : null;
  const nextEmpty = (after: Field, nd: LineupDraft) => {
    const i = fields.findIndex((f) => same(f, after));
    const v = (f: Field) => (f.kind === 'role' ? nd.byRole[f.role] : f.kind === 'slot' ? nd.slots[f.slot] : f.kind === 'setter' ? nd.customSetter : 'x');
    return [...fields.slice(i + 1), ...fields.slice(0, i)].find((f) => f.kind !== 'libero' && !v(f)) ?? after;
  };

  function pick(id: string) {
    let nd: LineupDraft;
    if (field.kind === 'libero') {
      const on = d.liberos.includes(id);
      if (!on && d.liberos.length >= 2) return;
      nd = { ...d, liberos: on ? d.liberos.filter((x) => x !== id) : [...d.liberos, id] };
      // A libero cannot also be a starter.
      if (!on) {
        nd.byRole = Object.fromEntries(Object.entries(nd.byRole).filter(([, p]) => p !== id));
        nd.slots = Object.fromEntries(Object.entries(nd.slots).filter(([, p]) => p !== id)) as LineupDraft['slots'];
      }
      onChange(nd);
      return;
    }
    if (field.kind === 'role') {
      const byRole = { ...d.byRole };
      const prev = (Object.keys(byRole) as LineupRole[]).find((r) => byRole[r] === id);
      if (prev) byRole[prev] = byRole[field.role]; // swap roles
      byRole[field.role] = id;
      for (const r of ROLES) if (!byRole[r]) delete byRole[r];
      nd = { ...d, byRole, liberos: d.liberos.filter((x) => x !== id) };
    } else if (field.kind === 'slot') {
      const s = { ...d.slots };
      const prev = SLOTS.find((x) => s[x] === id);
      if (prev) { if (s[field.slot]) s[prev] = s[field.slot]; else delete s[prev]; }
      s[field.slot] = id;
      nd = { ...d, slots: s, liberos: d.liberos.filter((x) => x !== id) };
    } else {
      nd = { ...d, customSetter: id };
    }
    onChange(nd);
    // In 5-1 the next question after the setter is the setter's starting position.
    if (!(field.kind === 'role' && field.role === 'S' && !d.setterSlot)) setField(nextEmpty(field, nd));
  }

  const setSetterSlot = (s: Slot) => {
    const pairs = remainingPairs(s);
    const keep = d.outsidePair && pairs.some((p) => p.includes(d.outsidePair![0]) && p.includes(d.outsidePair![1]));
    onChange({ ...d, setterSlot: s, outsidePair: keep ? d.outsidePair : null });
  };
  const setMode = (mode: LineupDraft['mode']) => {
    if (mode === d.mode) return;
    if (mode === 'custom') { onChange({ ...d, mode, slots: draftSlots(d), customSetter: d.byRole.S ?? d.customSetter }); setField({ kind: 'slot', slot: 1 }); }
    else if (mode === '5-1') { onChange({ ...draftFromLineup({ slots: d.slots, liberos: d.liberos, setterId: d.customSetter }, roster), mode: '5-1' }); setField({ kind: 'role', role: 'S' }); }
    else onChange({ ...d, mode });
  };

  const fieldLabel = (f: Field) => {
    if (f.kind === 'libero') return 'Líberos (opcional, máx. 2)';
    if (f.kind === 'setter') return 'Colocador (para numerar rotaciones)';
    if (f.kind === 'slot') return `Posición P${f.slot}`;
    const s = sr ? (SLOTS.find((x) => sr[x] === f.role) ?? null) : f.role === 'S' ? d.setterSlot : null;
    return `${ROLE_LABEL[f.role]}${s ? ` · P${s}` : ''}`;
  };
  const used = new Set(Object.values(slots));
  const sortedRoster = [...roster].sort((a, b) => {
    const want = field.kind === 'role' ? ROLE_POSITION[field.role] : field.kind === 'libero' ? 'libero' : null;
    const score = (r: BuilderPlayer) => (want && r.position === want ? 0 : r.position === 'libero' && field.kind !== 'libero' ? 2 : 1);
    return score(a) - score(b) || a.jerseyNumber - b.jerseyNumber;
  });
  const fieldTestId = (f: Field) => (f.kind === 'role' ? `field-${f.role}` : f.kind === 'slot' ? `field-P${f.slot}` : `field-${f.kind}`);
  const player = (id: string | null | undefined) => (id ? byId.get(id) : undefined);
  const needsStart = d.mode === '5-1' && !!d.byRole.S && !d.setterSlot;
  const needsPair = d.mode === '5-1' && !!d.setterSlot && !d.outsidePair;

  return (
    <div className="lb" data-testid={testId}>
      <div className="lb-modes chips chips-sm" role="group" aria-label={`Sistema de ${label}`}>
        {([['5-1', 'Sistema 5-1'], ['custom', 'Avanzado (libre)'], ['none', 'Sin alineación']] as const).map(([m, t]) => (
          <button key={m} type="button" className={`chip ${d.mode === m ? 'on' : ''}`} aria-pressed={d.mode === m} onClick={() => setMode(m)}>{t}</button>
        ))}
      </div>
      {d.mode === 'none' ? (
        <p className="faint" style={{ margin: 0, fontSize: 14 }}>Sin alineación para {label}: el marcador y el saque funcionan; sin sacador ni posiciones rotacionales.</p>
      ) : (
        <div className="lb-grid">
          <div className="court lb-court">
            <HalfCourt label={`Alineación de ${label}`}>
              {/* Diagonals: P1–P4, P2–P5, P3–P6. In 5-1 they connect setter–opposite, outsides and middles. */}
              {DIAGONAL_PAIRS.map(([a, b]) => {
                const g = sr ? roleGroup(sr[a]) : null;
                const A = SLOT_CENTER[a], B = SLOT_CENTER[b];
                return <line key={a} x1={A.x} y1={A.y} x2={B.x} y2={B.y} stroke={g ? GROUP_COLOR[g] : '#fff'} strokeOpacity={g ? 0.85 : 0.18} strokeWidth={g ? 0.1 : 0.05} strokeDasharray={g ? undefined : '0.2 0.15'} data-testid={`diag-${a}-${b}`} />;
              })}
              {SLOTS.map((s) => {
                const r = player(slots[s]);
                const role = sr?.[s] ?? (d.mode === 'custom' && slots[s] && slots[s] === d.customSetter ? 'S' : d.setterSlot === s && d.mode === '5-1' ? 'S' : null);
                const { x, y } = SLOT_CENTER[s];
                const pickable = needsStart || d.mode === 'custom';
                const onTap = () => { if (needsStart) setSetterSlot(s); else if (d.mode === 'custom') setField({ kind: 'slot', slot: s }); };
                return (
                  <g key={s} className={`court-slot ${field.kind === 'slot' && field.slot === s ? 'selected' : ''}`} onClick={onTap} style={{ cursor: pickable ? 'pointer' : 'default' }}
                    data-testid={`lb-slot-${s}`} data-player={slots[s] ?? ''} data-role={role ?? ''}>
                    <circle className="slot-ring" cx={x} cy={y} r={0.95} fill={r ? color : 'rgba(255,255,255,0.06)'} stroke={role ? GROUP_COLOR[roleGroup(role)] : '#fff'} strokeWidth={role ? 0.1 : 0.05} strokeDasharray={r ? undefined : '0.15 0.12'} />
                    <g transform={`translate(${x} ${y}) scale(0.01)`} style={{ pointerEvents: 'none' }}>
                      <text y={r ? 5 : 15} textAnchor="middle" fontSize={r ? 72 : 46} fontWeight={700} fill="#fff" style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.03em' }}>{r ? r.jerseyNumber : `P${s}`}</text>
                      {role && <text y={52} textAnchor="middle" fontSize={26} fontWeight={800} fill={GROUP_COLOR[roleGroup(role)]} style={{ letterSpacing: '0.06em' }}>{ROLE_SHORT[role]}</text>}
                      <text y={142} textAnchor="middle" fontSize={30} fontWeight={600} fill="#fff" opacity={0.92}>{r ? r.lastName.slice(0, 12) : role ? ROLE_LABEL[role] : ''}</text>
                      <text x={-95} y={-70} fontSize={26} fontWeight={700} fill="#fff" opacity={0.6}>P{s}</text>
                    </g>
                  </g>
                );
              })}
            </HalfCourt>
            <div className="lb-legend faint">
              <span><i style={{ background: GROUP_COLOR.S }} />Colocador–Opuesto</span>
              <span><i style={{ background: GROUP_COLOR.OH }} />Receptores</span>
              <span><i style={{ background: GROUP_COLOR.MB }} />Centrales</span>
            </div>
          </div>

          <div className="lb-side">
            {d.mode === '5-1' && (
              <>
                <div className={`lb-q ${field.kind === 'role' && field.role === 'S' ? 'on' : ''}`}>
                  <div className="lb-q-title">1 · ¿Quién es el colocador?</div>
                  <button type="button" className={`lb-field ${field.kind === 'role' && field.role === 'S' ? 'on' : ''}`} data-testid="field-S" onClick={() => setField({ kind: 'role', role: 'S' })}>
                    {player(d.byRole.S) ? `#${player(d.byRole.S)!.jerseyNumber} ${player(d.byRole.S)!.lastName}` : 'Elegir jugador'}
                  </button>
                </div>
                {d.byRole.S && (
                  <div className={`lb-q ${needsStart ? 'on' : ''}`}>
                    <div className="lb-q-title">2 · ¿En qué posición rotacional empieza el colocador?</div>
                    <div className="lb-slots" role="group" aria-label="Posición inicial del colocador">
                      {COURT_GRID.flat().map((s) => (
                        <button key={s} type="button" className={`lb-slot-btn ${d.setterSlot === s ? 'on' : ''}`} aria-pressed={d.setterSlot === s} data-testid={`setter-slot-${s}`} onClick={() => setSetterSlot(s)}>P{s}</button>
                      ))}
                    </div>
                    {d.setterSlot && <div className="faint" style={{ fontSize: 13, marginTop: 6 }}>Opuesto automático en P{diagonalOf(d.setterSlot)} (diagonal del colocador).</div>}
                  </div>
                )}
                {d.setterSlot && (
                  <div className={`lb-q ${needsPair ? 'on' : ''}`}>
                    <div className="lb-q-title">3 · ¿En qué diagonal van los receptores?</div>
                    <div className="lb-pairs">
                      {remainingPairs(d.setterSlot).map((p) => {
                        const mb = remainingPairs(d.setterSlot!).find((x) => x !== p)!;
                        const on = !!d.outsidePair && p.includes(d.outsidePair[0]) && p.includes(d.outsidePair[1]);
                        return (
                          <button key={p.join()} type="button" className={`lb-pair ${on ? 'on' : ''}`} aria-pressed={on} data-testid={`oh-pair-${p[0]}-${p[1]}`} onClick={() => { const nd = { ...d, outsidePair: p }; onChange(nd); if (field.kind === 'role' && field.role === 'S') setField(nextEmpty(field, nd)); }}>
                            <b>Receptores P{p[0]}·P{p[1]}</b><span>Centrales P{mb[0]}·P{mb[1]}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            )}

            {(d.mode === 'custom' || (d.setterSlot && d.outsidePair)) && (
              <div className="lb-q">
                <div className="lb-q-title">{d.mode === 'custom' ? 'Toca una posición y elige al jugador' : '4 · Asigna opuesto, receptores, centrales y líberos'}</div>
                <div className="lb-fields">
                  {fields.filter((f) => !(f.kind === 'role' && f.role === 'S')).map((f) => {
                    const v = fieldValue(f);
                    const on = same(f, field);
                    return (
                      <button key={fieldTestId(f)} type="button" className={`lb-field ${on ? 'on' : ''}`} data-testid={fieldTestId(f)} onClick={() => setField(f)}>
                        <span className="lb-field-k">{fieldLabel(f)}</span>
                        <span className="lb-field-v">{f.kind === 'libero'
                          ? (d.liberos.map((id) => `#${player(id)?.jerseyNumber ?? '?'}`).join(' · ') || 'Ninguno')
                          : v ? `#${player(v)?.jerseyNumber ?? '?'} ${player(v)?.lastName ?? ''}` : '—'}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {!needsStart && !needsPair && (
              <div className="lb-q">
                <div className="lb-q-title">{fieldLabel(field)}</div>
                <div className="lb-picks" role="group" aria-label={`Jugadores para ${fieldLabel(field)}`}>
                  {sortedRoster.map((r) => {
                    const on = field.kind === 'libero' ? d.liberos.includes(r.playerId) : fieldValue(field) === r.playerId;
                    return (
                      <button key={r.playerId} type="button" className={`lb-pick ${on ? 'on' : ''} ${!on && (used.has(r.playerId) || d.liberos.includes(r.playerId)) ? 'in-use' : ''}`}
                        aria-pressed={on} data-testid={`pick-${r.jerseyNumber}`} onClick={() => pick(r.playerId)}>
                        <span className="num">{r.jerseyNumber}</span>
                        <span className="who">{r.firstName.slice(0, 1)}. {r.lastName}</span>
                        <span className="pos-abbr">{POSITION_ABBR_ES[r.position]}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {issues.length > 0
              ? <div className="alert alert-warning" style={{ margin: 0 }} data-testid="lb-issues"><ul className="issue-list">{issues.map((i) => <li key={i}>{i}</li>)}</ul></div>
              : <div className="alert alert-success" style={{ margin: 0 }} data-testid="lb-ok">Alineación válida: 6 titulares, diagonales correctas.</div>}
          </div>
        </div>
      )}
    </div>
  );
}
