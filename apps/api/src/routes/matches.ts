import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DEFAULT_DICTIONARY } from '@volleyscope/domain';
import type { Queryable } from '../db.js';
import { requireEditor } from '../lib/auth.js';
import { HttpError, notFound } from '../lib/errors.js';
import { assertSeason, assertTeam } from '../lib/scope.js';

const createBody = z.object({
  homeTeamId: z.string().uuid(),
  awayTeamId: z.string().uuid(),
  seasonId: z.string().uuid().nullish(),
  scheduledAt: z.string().datetime({ offset: true }),
  venue: z.string().trim().max(120).nullish(),
  competition: z.string().trim().max(120).nullish(),
  bestOf: z.union([z.literal(1), z.literal(3), z.literal(5)]).default(5),
  setPoints: z.number().int().min(5).max(50).default(25),
  tiebreakPoints: z.number().int().min(5).max(50).default(15),
}).refine((b) => b.homeTeamId !== b.awayTeamId, { message: 'Local y visitante deben ser equipos distintos', path: ['awayTeamId'] });
const idParam = z.object({ id: z.string().uuid() });

export const MATCH_COLS = `m.id, m.season_id AS "seasonId", m.home_team_id AS "homeTeamId", m.away_team_id AS "awayTeamId",
  m.scheduled_at AS "scheduledAt", m.venue, m.competition, m.best_of AS "bestOf", m.set_points AS "setPoints",
  m.tiebreak_points AS "tiebreakPoints", m.status, m.dictionary_id AS "dictionaryId",
  h.name AS "homeName", h.short_name AS "homeShort", h.color AS "homeColor",
  a.name AS "awayName", a.short_name AS "awayShort", a.color AS "awayColor",
  h.is_own_team AS "homeOwn", a.is_own_team AS "awayOwn"`;
export const MATCH_FROM = `matches m JOIN teams h ON h.id = m.home_team_id JOIN teams a ON a.id = m.away_team_id`;

/** The org's default dictionary row, created from the built-in definition the first time it is needed. */
export async function ensureDefaultDictionary(db: Queryable, orgId: string): Promise<string> {
  const found = await db.query('SELECT id FROM coding_dictionaries WHERE org_id=$1 AND is_default', [orgId]);
  if (found.rows[0]) return found.rows[0].id;
  const { rows } = await db.query(
    `INSERT INTO coding_dictionaries(org_id, name, version, definition, is_default) VALUES ($1,$2,$3,$4,true)
     ON CONFLICT (org_id, name, version) DO UPDATE SET is_default = true RETURNING id`,
    [orgId, DEFAULT_DICTIONARY.name, DEFAULT_DICTIONARY.version, JSON.stringify(DEFAULT_DICTIONARY)],
  );
  return rows[0].id;
}

export default async function matchRoutes(app: FastifyInstance) {
  app.get('/', async (req) => {
    const { rows } = await app.db.query(
      `SELECT ${MATCH_COLS}, (SELECT count(*) FROM match_ops o WHERE o.match_id = m.id) AS "opCount"
       FROM ${MATCH_FROM} WHERE m.org_id = $1 ORDER BY m.scheduled_at DESC LIMIT 200`,
      [req.user_.orgId],
    );
    return { matches: rows };
  });

  app.post('/', async (req, reply) => {
    requireEditor(req);
    const b = createBody.parse(req.body);
    const org = req.user_.orgId;
    await assertTeam(app.db, b.homeTeamId, org);
    await assertTeam(app.db, b.awayTeamId, org);
    if (b.seasonId) await assertSeason(app.db, b.seasonId, org);
    if (b.tiebreakPoints > b.setPoints) throw new HttpError(400, 'Los puntos del set decisivo no pueden superar a los de un set normal');
    const dictionaryId = await ensureDefaultDictionary(app.db, org);
    const { rows } = await app.db.query(
      `INSERT INTO matches(org_id, season_id, home_team_id, away_team_id, scheduled_at, venue, competition,
         best_of, set_points, tiebreak_points, dictionary_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [org, b.seasonId ?? null, b.homeTeamId, b.awayTeamId, b.scheduledAt, b.venue ?? null, b.competition ?? null,
       b.bestOf, b.setPoints, b.tiebreakPoints, dictionaryId, req.user_.id],
    );
    const m = await app.db.query(`SELECT ${MATCH_COLS} FROM ${MATCH_FROM} WHERE m.id=$1`, [rows[0].id]);
    return reply.status(201).send({ match: m.rows[0] });
  });

  app.get('/:id', async (req) => {
    const { id } = idParam.parse(req.params);
    const { rows } = await app.db.query(`SELECT ${MATCH_COLS} FROM ${MATCH_FROM} WHERE m.id=$1 AND m.org_id=$2`, [id, req.user_.orgId]);
    if (!rows[0]) throw notFound('Partido');
    return { match: rows[0] };
  });

  /** Only matches that have no recorded events can be deleted. */
  app.delete('/:id', async (req) => {
    requireEditor(req);
    const { id } = idParam.parse(req.params);
    const used = await app.db.query('SELECT 1 FROM match_ops WHERE match_id=$1 LIMIT 1', [id]);
    if (used.rowCount) throw new HttpError(409, 'El partido tiene eventos registrados y no se puede eliminar');
    const r = await app.db.query('DELETE FROM matches WHERE id=$1 AND org_id=$2', [id, req.user_.orgId]);
    if (!r.rowCount) throw notFound('Partido');
    return { ok: true };
  });
}
