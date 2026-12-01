/**
 * Product identity. The official Borregos Monterrey logo is NOT drawn in code:
 * it is loaded from /brand/ (see public/brand/README.md) exactly as supplied.
 */
export const BRAND = {
  institution: 'Borregos Monterrey',
  product: 'Borregos Performance',
  discipline: 'Voleibol',
  tagline: 'Inteligencia de alto rendimiento para el voleibol de Borregos.',
};

export interface LogoSet { main: string | null; onDark: string | null }

let probe: Promise<LogoSet> | null = null;

/** Resolved once per page load from the server's list of brand files (no 404 probing). */
export function resolveLogos(): Promise<LogoSet> {
  probe ??= fetch('/api/brand')
    .then((r) => (r.ok ? (r.json() as Promise<LogoSet>) : { main: null, onDark: null }))
    .catch(() => ({ main: null, onDark: null }));
  return probe;
}
