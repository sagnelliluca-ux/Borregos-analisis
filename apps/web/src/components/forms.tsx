import { useState, type FormEvent } from 'react';
import { POSITIONS, type Position } from '@volleyscope/domain';
import { POSITION_ES } from '../lib/i18n';
import type { Player, Team } from '../lib/types';
import { ErrorAlert, Field } from './ui';

export type TeamInput = Pick<Team, 'name' | 'shortName' | 'club' | 'category' | 'isOwnTeam' | 'color'>;

export function TeamForm({ initial, onSubmit, onCancel, submitLabel, pending, error }: {
  initial?: Partial<TeamInput>; onSubmit: (v: TeamInput) => void; onCancel: () => void;
  submitLabel: string; pending: boolean; error: unknown;
}) {
  const [v, setV] = useState<TeamInput>({
    name: initial?.name ?? '', shortName: initial?.shortName ?? '', club: initial?.club ?? '',
    category: initial?.category ?? '', isOwnTeam: initial?.isOwnTeam ?? false, color: initial?.color ?? '#3b82f6',
  });
  const set = <K extends keyof TeamInput>(k: K, val: TeamInput[K]) => setV((p) => ({ ...p, [k]: val }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit({ ...v, club: v.club || null, category: v.category || null });
  };
  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <ErrorAlert error={error} />
      <div className="form-grid">
        <Field label="Nombre del equipo"><input className="input" required maxLength={80} value={v.name} onChange={(e) => set('name', e.target.value)} autoFocus /></Field>
        <Field label="Abreviatura (máx. 4)"><input className="input" required maxLength={4} value={v.shortName} onChange={(e) => set('shortName', e.target.value.toUpperCase())} /></Field>
        <Field label="Club / institución"><input className="input" maxLength={80} value={v.club ?? ''} onChange={(e) => set('club', e.target.value)} /></Field>
        <Field label="Categoría"><input className="input" maxLength={60} placeholder="p. ej. Varonil Liga Mayor" value={v.category ?? ''} onChange={(e) => set('category', e.target.value)} /></Field>
        <Field label="Color"><input className="input" type="color" value={v.color} onChange={(e) => set('color', e.target.value)} /></Field>
      </div>
      <label className="check"><input type="checkbox" checked={v.isOwnTeam} onChange={(e) => set('isOwnTeam', e.target.checked)} /> Es un equipo de Borregos (no un rival)</label>
      <div className="form-actions">
        <button type="button" className="btn" onClick={onCancel}>Cancelar</button>
        <button type="submit" className="btn btn-primary" disabled={pending}>{pending ? 'Guardando…' : submitLabel}</button>
      </div>
    </form>
  );
}

export type PlayerInput = Pick<Player, 'firstName' | 'lastName' | 'birthDate' | 'heightCm' | 'dominantHand' | 'primaryPosition' | 'notes'>;

export function PlayerForm({ initial, onSubmit, onCancel, submitLabel, pending, error }: {
  initial?: Partial<PlayerInput>; onSubmit: (v: PlayerInput) => void; onCancel: () => void;
  submitLabel: string; pending: boolean; error: unknown;
}) {
  const [v, setV] = useState({
    firstName: initial?.firstName ?? '', lastName: initial?.lastName ?? '', birthDate: initial?.birthDate ?? '',
    heightCm: initial?.heightCm?.toString() ?? '', dominantHand: initial?.dominantHand ?? '',
    primaryPosition: initial?.primaryPosition ?? ('outside_hitter' as Position), notes: initial?.notes ?? '',
  });
  const set = (k: keyof typeof v, val: string) => setV((p) => ({ ...p, [k]: val }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit({
      firstName: v.firstName, lastName: v.lastName, birthDate: v.birthDate || null,
      heightCm: v.heightCm ? Number(v.heightCm) : null, dominantHand: (v.dominantHand || null) as PlayerInput['dominantHand'],
      primaryPosition: v.primaryPosition as Position, notes: v.notes || null,
    });
  };
  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <ErrorAlert error={error} />
      <div className="form-grid">
        <Field label="Nombre"><input className="input" required maxLength={60} value={v.firstName} onChange={(e) => set('firstName', e.target.value)} autoFocus /></Field>
        <Field label="Apellidos"><input className="input" required maxLength={60} value={v.lastName} onChange={(e) => set('lastName', e.target.value)} /></Field>
        <Field label="Posición principal">
          <select className="input" value={v.primaryPosition} onChange={(e) => set('primaryPosition', e.target.value)}>
            {POSITIONS.map((p) => <option key={p} value={p}>{POSITION_ES[p]}</option>)}
          </select>
        </Field>
        <Field label="Estatura (cm)"><input className="input" type="number" min={120} max={250} value={v.heightCm} onChange={(e) => set('heightCm', e.target.value)} /></Field>
        <Field label="Mano dominante">
          <select className="input" value={v.dominantHand} onChange={(e) => set('dominantHand', e.target.value)}>
            <option value="">—</option><option value="R">Derecha</option><option value="L">Izquierda</option>
          </select>
        </Field>
        <Field label="Fecha de nacimiento"><input className="input" type="date" value={v.birthDate} onChange={(e) => set('birthDate', e.target.value)} /></Field>
      </div>
      <Field label="Notas"><textarea className="input" maxLength={2000} value={v.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
      <div className="form-actions">
        <button type="button" className="btn" onClick={onCancel}>Cancelar</button>
        <button type="submit" className="btn btn-primary" disabled={pending}>{pending ? 'Guardando…' : submitLabel}</button>
      </div>
    </form>
  );
}
