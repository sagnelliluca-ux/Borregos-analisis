/** In-memory activity log for the System Control Center (bounded; nothing is persisted). */
export interface Entry { at: string; level: 'info' | 'warn' | 'error'; source: string; message: string }
const RING = 600;
const entries: Entry[] = [];
export function log(level: Entry['level'], source: string, message: string) {
  entries.push({ at: new Date().toISOString(), level, source, message });
  if (entries.length > RING) entries.shift();
}
export function recent(level?: string, limit = 200): Entry[] {
  return entries.filter((e) => !level || e.level === level).slice(-limit).reverse();
}
export const startedAt = new Date().toISOString();
