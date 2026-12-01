import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { POSITIONS } from '@volleyscope/domain';
import { requireEditor } from '../lib/auth.js';
import { notFound } from '../lib/errors.js';

const playerBody = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  heightCm: z.number().int().min(120).max(250).nullish(),
  dominantHand: z.enum(['R', 'L']).nullish(),
  primaryPosition: z.enum(POSITIONS),
  notes: z.string().max(2000).nullish(),
});
const idParam = z.object({ id: z.string().uuid() });
const listQuery = z.object({
  q: z.string().trim().max(60).optional(),
  position: z.enum(POSITIONS).optional(),
  includeArchived: z.enum(['true', 'false']).optional(),
  seasonId: z.string().uuid().optional(),
});

const COLS = `p.id, p.first_name AS "firstName", p.last_name AS "lastName", p.birth_date AS "birthDate",
  p.height_cm AS "heightCm", p.dominant_hand AS "dominantHand", p.primary_position AS "primaryPosition",
  p.notes, p.created_at AS "createdAt", p.archived_at AS "archivedAt"`;

export default async function playerRoutes(app: FastifyInstance) {
  /** List players with their active team memberships (optionally restricted to one season). */
  app.get('/', async (req) => {
    const q = listQuery.parse(req.query);
    const { rows } = await app.db.query(
      `SELECT ${COLS},
         COALESCE((SELECT json_agg(json_build_object('teamId', t.id, 'teamShort', t.short_name, 'teamColor', t.color,
                     'jerseyNumber', r.jersey_number, 'seasonId', r.season_id) ORDER BY t.name)
                   FROM team_roster r JOIN teams t ON t.id = r.team_id
                   WHERE r.player_id = p.id AND r.is_active AND ($5::uuid IS NULL OR r.season_id = $5)), '[]') AS teams
       FROM players p
       WHERE p.org_id = $1 AND ($2 OR p.archived_at IS NULL)
         AND ($3::text IS NULL OR (p.first_name || ' ' || p.last_name) ILIKE '%' || $3 || '%')
         AND ($4::player_position IS NULL OR p.primary_position = $4)
       ORDER BY lower(p.last_name), lower(p.first_name)`,
      [req.user_.orgId, q.includeArchived === 'true', q.q || null, q.position ?? null, q.seasonId ?? null],
    );
    return { players: rows };
  });

  app.post('/', async (req, reply) => {
    requireEditor(req);
    const b = playerBody.parse(req.body);
    const { rows } = await app.db.query(
      `INSERT INTO players AS p (org_id, first_name, last_name, birth_date, height_cm, dominant_hand, primary_position, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${COLS}`,
      [req.user_.orgId, b.firstName, b.lastName, b.birthDate ?? null, b.heightCm ?? null, b.dominantHand ?? null, b.primaryPosition, b.notes ?? null],
    );
    return reply.status(201).send({ player: rows[0] });
  });

  /** Player profile: personal data, every roster membership across teams and seasons, and scouted-match count. */
  app.get('/:id', async (req) => {
    const { id } = idParam.parse(req.params);
    const { rows } = await app.db.query(`SELECT ${COLS} FROM players p WHERE p.id=$1 AND p.org_id=$2`, [id, req.user_.orgId]);
    if (!rows[0]) throw notFound('Jugador');
    const [memberships, scouted] = await Promise.all([
      app.db.query(
        `SELECT r.id, r.team_id AS "teamId", t.name AS "teamName", t.short_name AS "teamShort", t.color AS "teamColor",
                r.season_id AS "seasonId", s.name AS "seasonName", r.jersey_number AS "jerseyNumber", r.position,
                r.is_captain AS "isCaptain", r.is_active AS "isActive"
         FROM team_roster r JOIN teams t ON t.id=r.team_id JOIN seasons s ON s.id=r.season_id
         WHERE r.player_id=$1 ORDER BY s.starts_on DESC, t.name`,
        [id],
      ),
      app.db.query('SELECT count(DISTINCT match_id) AS n FROM actions WHERE player_id=$1', [id]),
    ]);
    return { player: rows[0], memberships: memberships.rows, scoutedMatches: scouted.rows[0].n };
  });

  app.patch('/:id', async (req) => {
    requireEditor(req);
    const { id } = idParam.parse(req.params);
    const b = playerBody.extend({ archived: z.boolean().optional() }).parse(req.body);
    const { rows } = await app.db.query(
      `UPDATE players AS p SET first_name=$3, last_name=$4, birth_date=$5, height_cm=$6, dominant_hand=$7, primary_position=$8, notes=$9,
         archived_at = CASE WHEN $10::boolean IS NULL THEN archived_at WHEN $10 THEN COALESCE(archived_at, now()) ELSE NULL END
       WHERE id=$1 AND org_id=$2 RETURNING ${COLS}`,
      [id, req.user_.orgId, b.firstName, b.lastName, b.birthDate ?? null, b.heightCm ?? null, b.dominantHand ?? null,
       b.primaryPosition, b.notes ?? null, b.archived ?? null],
    );
    if (!rows[0]) throw notFound('Jugador');
    return { player: rows[0] };
  });
}
