import type { Position, UserRole } from '@volleyscope/domain';

export const POSITION_ES: Record<Position, string> = {
  setter: 'Colocador', outside_hitter: 'Punta', opposite: 'Opuesto', middle_blocker: 'Central', libero: 'Líbero',
};
export const POSITION_ABBR_ES: Record<Position, string> = {
  setter: 'COL', outside_hitter: 'PUN', opposite: 'OPU', middle_blocker: 'CEN', libero: 'LÍB',
};
export const ROLE_ES: Record<UserRole, string> = { admin: 'Administrador', analyst: 'Analista', coach: 'Entrenador', viewer: 'Lector' };

export const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });
export const fmtDateTime = (iso: string) => new Date(iso).toLocaleString('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function greeting(d = new Date()): string {
  const h = d.getHours();
  return h < 12 ? 'Buenos días' : h < 19 ? 'Buenas tardes' : 'Buenas noches';
}
