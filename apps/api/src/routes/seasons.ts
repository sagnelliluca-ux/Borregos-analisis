import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireEditor } from '../lib/auth.js';
import { HttpError, notFound } from '../lib/errors.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato AAAA-MM-DD');
const body = z
  .object({ name: z.string().trim().min(1).max(60), startsOn: date, endsOn: date })
  .refine((b) => b.endsOn >= b.startsOn, { message: 'La temporada debe terminar después de empezar', path: ['endsOn'] });
const idParam = z.object({ id: z.string().uuid() });

const COLS = `id, name, starts_on AS "startsOn", ends_on AS "endsOn"`;

export default async function seasonRoutes(app: FastifyInstance) {
  app.get('/', async (req) => {
    const { rows } = await app.db.query(`SELECT ${COLS} FROM seasons WHERE org_id = $1 ORDER BY starts_on DESC`, [req.user_.orgId]);
    return { seasons: rows };
  });

  app.post('/', async (req, reply) => {
    requireEditor(req);
    const b = body.parse(req.body);
    const { rows } = await app.db.query(
      `INSERT INTO seasons(org_id, name, starts_on, ends_on) VALUES ($1,$2,$3,$4) RETURNING ${COLS}`,
      [req.user_.orgId, b.name, b.startsOn, b.endsOn],
    );
    return reply.status(201).send({ season: rows[0] });
  });

  app.patch('/:id', async (req) => {
    requireEditor(req);
    const { id } = idParam.parse(req.params);
    const b = body.parse(req.body);
    const { rows } = await app.db.query(
      `UPDATE seasons SET name=$3, starts_on=$4, ends_on=$5 WHERE id=$1 AND org_id=$2 RETURNING ${COLS}`,
      [id, req.user_.orgId, b.name, b.startsOn, b.endsOn],
    );
    if (!rows[0]) throw notFound('Temporada');
    return { season: rows[0] };
  });

  /** Seasons with rosters or matches cannot be deleted: that would silently destroy history. */
  app.delete('/:id', async (req) => {
    requireEditor(req);
    const { id } = idParam.parse(req.params);
    const used = await app.db.query(
      `SELECT (SELECT count(*) FROM team_roster WHERE season_id=$1) + (SELECT count(*) FROM matches WHERE season_id=$1) AS n`,
      [id],
    );
    if (used.rows[0].n > 0) throw new HttpError(409, 'La temporada tiene plantillas o partidos y no se puede eliminar');
    const r = await app.db.query('DELETE FROM seasons WHERE id=$1 AND org_id=$2', [id, req.user_.orgId]);
    if (!r.rowCount) throw notFound('Temporada');
    return { ok: true };
  });
}
