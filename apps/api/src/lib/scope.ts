import type { Queryable } from '../db.js';
import { notFound } from './errors.js';

/** Guards that a referenced row exists AND belongs to the caller's organization. */
async function assertOwned(db: Queryable, table: 'teams' | 'seasons' | 'players', id: string, orgId: string, label: string) {
  const { rowCount } = await db.query(`SELECT 1 FROM ${table} WHERE id = $1 AND org_id = $2`, [id, orgId]);
  if (!rowCount) throw notFound(label);
}
export const assertTeam = (db: Queryable, id: string, orgId: string) => assertOwned(db, 'teams', id, orgId, 'Equipo');
export const assertSeason = (db: Queryable, id: string, orgId: string) => assertOwned(db, 'seasons', id, orgId, 'Temporada');
export const assertPlayer = (db: Queryable, id: string, orgId: string) => assertOwned(db, 'players', id, orgId, 'Jugador');
