import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { POSITIONS, SLOTS, validateLineup, type LineupRole, type LineupSystem, type RosterEntryLite } from '@volleyscope/domain';
import { tx, type Queryable } from '../db.js';
import { requireEditor } from '../lib/auth.js';
import { HttpError, notFound } from '../lib/errors.js';
import { assertPlayer, assertSeason, assertTeam } from '../lib/scope.js';

const teamBody = z.object({
  name: z.string().trim().min(1).max(80),
  shortName: z.string().trim().min(1).max(4).transform((s) => s.toUpperCase()),
  club: z.string().trim().max(80).nullish(),
  category: z.string().trim().max(60).nullish(),
  isOwnTeam: z.boolean().default(false),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#3b82f6'),
});
const idParam = z.object({ id: z.string().uuid() });
const entryParam = z.object({ id: z.string().uuid(), entryId: z.string().uuid() });
const seasonQuery = z.object({ seasonId: z.string().uuid() });

const rosterBody = z.object({
  seasonId: z.string().uuid(),
  playerId: z.string().uuid(),
  jerseyNumber: z.number().int().min(0).max(99),
  position: z.enum(POSITIONS),
  isCaptain: z.boolean().default(false),
});
const rosterPatch = z.object({
  jerseyNumber: z.number().int().min(0).max(99).optional(),
  position: z.enum(POSITIONS).optional(),
  isCaptain: z.boolean().optional(),
  isActive: z.boolean().optional(),
});
const slotSchema = z.string().uuid().nullable();
const lineupBody = z.object({
  seasonId: z.string().uuid(),
  slots: z.object({ 1: slotSchema, 2: slotSchema, 3: slotSchema, 4: slotSchema, 5: slotSchema, 6: slotSchema }),
  liberos: z.array(z.string().uuid()).max(2),
  roles: z.record(z.string().uuid(), z.enum(['S', 'OPP', 'OH1', 'OH2', 'MB1', 'MB2'])).nullish(),
  system: z.enum(['5-1', 'custom']).nullish(),
});

const TEAM_COLS = `t.id, t.name, t.short_name AS "shortName", t.club, t.category, t.is_own_team AS "isOwnTeam",
  t.color, t.created_at AS "createdAt", t.archived_at AS "archivedAt"`;
const ROSTER_COLS = `r.id, r.season_id AS "seasonId", r.player_id AS "playerId", r.jersey_number AS "jerseyNumber",
  r.position, r.is_captain AS "isCaptain", r.is_active AS "isActive",
  p.first_name AS "firstName", p.last_name AS "lastName", p.height_cm AS "heightCm", p.dominant_hand AS "dominantHand"`;

async function loadRoster(db: Queryable, teamId: string, seasonId: string) {
  const { rows } = await db.query(
    `SELECT ${ROSTER_COLS} FROM team_roster r JOIN players p ON p.id = r.player_id
     WHERE r.team_id = $1 AND r.season_id = $2 ORDER BY r.is_active DESC, r.jersey_number`,
    [teamId, seasonId],
  );
  return rows;
}

async function loadLineup(db: Queryable, teamId: string, seasonId: string) {
  // Sequential on purpose: `db` may be a single transaction client, which must not run queries concurrently.
  const slots = await db.query('SELECT slot, player_id, role, system FROM team_default_lineups WHERE team_id=$1 AND season_id=$2', [teamId, seasonId]);
  const libs = await db.query('SELECT player_id FROM team_default_liberos WHERE team_id=$1 AND season_id=$2', [teamId, seasonId]);
  const roster = await loadRoster(db, teamId, seasonId);
  const lineup = {
    slots: Object.fromEntries(SLOTS.map((s) => [s, null])) as Record<number, string | null>, liberos: [] as string[],
    roles: null as Record<string, LineupRole> | null, system: null as LineupSystem | null,
  };
  for (const r of slots.rows) {
    lineup.slots[r.slot] = r.player_id;
    if (r.role) (lineup.roles ??= {})[r.player_id] = r.role;
    if (r.system) lineup.system = r.system;
  }
  lineup.liberos = libs.rows.map((r) => r.player_id);
  const isSet = slots.rowCount! > 0;
  // Re-validate on every read: roster edits (e.g. position changes) may have made a saved lineup invalid.
  const issues = isSet ? validateLineup(lineup, roster.map(toLite)) : [];
  return { ...lineup, isSet, issues };
}

const toLite = (r: any): RosterEntryLite => ({ playerId: r.playerId, jersey: r.jerseyNumber, position: r.position, active: r.isActive });

/** Remove a player from a team-season's default lineup/libero list. */
async function dropFromLineup(db: Queryable, teamId: string, seasonId: string, playerId: string) {
  await db.query('DELETE FROM team_default_lineups WHERE team_id=$1 AND season_id=$2 AND player_id=$3', [teamId, seasonId, playerId]);
  await db.query('DELETE FROM team_default_liberos WHERE team_id=$1 AND season_id=$2 AND player_id=$3', [teamId, seasonId, playerId]);
}

export default async function teamRoutes(app: FastifyInstance) {
  app.get('/', async (req) => {
    const q = z.object({ includeArchived: z.enum(['true', 'false']).optional(), seasonId: z.string().uuid().optional() }).parse(req.query);
    const { rows } = await app.db.query(
      `SELECT ${TEAM_COLS},
         (SELECT count(*) FROM team_roster r WHERE r.team_id = t.id AND r.is_active
            AND ($3::uuid IS NULL OR r.season_id = $3)) AS "rosterSize"
       FROM teams t WHERE t.org_id = $1 AND ($2 OR t.archived_at IS NULL)
       ORDER BY t.is_own_team DESC, t.name`,
      [req.user_.orgId, q.includeArchived === 'true', q.seasonId ?? null],
    );
    return { teams: rows };
  });

  app.post('/', async (req, reply) => {
    requireEditor(req);
    const b = teamBody.parse(req.body);
    const { rows } = await app.db.query(
      `INSERT INTO teams AS t (org_id, name, short_name, club, category, is_own_team, color)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${TEAM_COLS}`,
      [req.user_.orgId, b.name, b.shortName, b.club ?? null, b.category ?? null, b.isOwnTeam, b.color],
    );
    return reply.status(201).send({ team: rows[0] });
  });

  app.get('/:id', async (req) => {
    const { id } = idParam.parse(req.params);
    const { rows } = await app.db.query(`SELECT ${TEAM_COLS} FROM teams t WHERE t.id=$1 AND t.org_id=$2`, [id, req.user_.orgId]);
    if (!rows[0]) throw notFound('Equipo');
    return { team: rows[0] };
  });

  app.patch('/:id', async (req) => {
    requireEditor(req);
    const { id } = idParam.parse(req.params);
    const b = teamBody.extend({ archived: z.boolean().optional() }).parse(req.body);
    const { rows } = await app.db.query(
      `UPDATE teams AS t SET name=$3, short_name=$4, club=$5, category=$6, is_own_team=$7, color=$8,
         archived_at = CASE WHEN $9::boolean IS NULL THEN archived_at WHEN $9 THEN COALESCE(archived_at, now()) ELSE NULL END
       WHERE id=$1 AND org_id=$2 RETURNING ${TEAM_COLS}`,
      [id, req.user_.orgId, b.name, b.shortName, b.club ?? null, b.category ?? null, b.isOwnTeam, b.color, b.archived ?? null],
    );
    if (!rows[0]) throw notFound('Equipo');
    return { team: rows[0] };
  });

  // ───── Roster ─────
  app.get('/:id/roster', async (req) => {
    const { id } = idParam.parse(req.params);
    const { seasonId } = seasonQuery.parse(req.query);
    await assertTeam(app.db, id, req.user_.orgId);
    await assertSeason(app.db, seasonId, req.user_.orgId);
    return { roster: await loadRoster(app.db, id, seasonId) };
  });

  app.post('/:id/roster', async (req, reply) => {
    requireEditor(req);
    const { id } = idParam.parse(req.params);
    const b = rosterBody.parse(req.body);
    const org = req.user_.orgId;
    const entry = await tx(app.db, async (c) => {
      await assertTeam(c, id, org);
      await assertSeason(c, b.seasonId, org);
      await assertPlayer(c, b.playerId, org);
      if (b.isCaptain) await c.query('UPDATE team_roster SET is_captain=false WHERE team_id=$1 AND season_id=$2', [id, b.seasonId]);
      const { rows } = await c.query(
        `INSERT INTO team_roster(team_id, season_id, player_id, jersey_number, position, is_captain)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [id, b.seasonId, b.playerId, b.jerseyNumber, b.position, b.isCaptain],
      );
      return (await c.query(`SELECT ${ROSTER_COLS} FROM team_roster r JOIN players p ON p.id=r.player_id WHERE r.id=$1`, [rows[0].id])).rows[0];
    });
    return reply.status(201).send({ entry });
  });

  app.patch('/:id/roster/:entryId', async (req) => {
    requireEditor(req);
    const { id, entryId } = entryParam.parse(req.params);
    const b = rosterPatch.parse(req.body);
    const entry = await tx(app.db, async (c) => {
      await assertTeam(c, id, req.user_.orgId);
      const cur = await c.query('SELECT season_id, player_id FROM team_roster WHERE id=$1 AND team_id=$2 FOR UPDATE', [entryId, id]);
      if (!cur.rows[0]) throw notFound('Registro de plantilla');
      const { season_id, player_id } = cur.rows[0];
      if (b.isCaptain) await c.query('UPDATE team_roster SET is_captain=false WHERE team_id=$1 AND season_id=$2 AND id<>$3', [id, season_id, entryId]);
      await c.query(
        `UPDATE team_roster SET jersey_number=COALESCE($2,jersey_number), position=COALESCE($3,position),
           is_captain=COALESCE($4,is_captain), is_active=COALESCE($5,is_active) WHERE id=$1`,
        [entryId, b.jerseyNumber ?? null, b.position ?? null, b.isCaptain ?? null, b.isActive ?? null],
      );
      if (b.isActive === false) {
        await c.query('UPDATE team_roster SET is_captain=false WHERE id=$1', [entryId]);
        await dropFromLineup(c, id, season_id, player_id);
      }
      return (await c.query(`SELECT ${ROSTER_COLS} FROM team_roster r JOIN players p ON p.id=r.player_id WHERE r.id=$1`, [entryId])).rows[0];
    });
    return { entry };
  });

  app.delete('/:id/roster/:entryId', async (req) => {
    requireEditor(req);
    const { id, entryId } = entryParam.parse(req.params);
    await tx(app.db, async (c) => {
      await assertTeam(c, id, req.user_.orgId);
      const { rows } = await c.query('DELETE FROM team_roster WHERE id=$1 AND team_id=$2 RETURNING season_id, player_id', [entryId, id]);
      if (!rows[0]) throw notFound('Registro de plantilla');
      await dropFromLineup(c, id, rows[0].season_id, rows[0].player_id);
    });
    return { ok: true };
  });

  // ───── Default starting lineup ─────
  app.get('/:id/lineup', async (req) => {
    const { id } = idParam.parse(req.params);
    const { seasonId } = seasonQuery.parse(req.query);
    await assertTeam(app.db, id, req.user_.orgId);
    await assertSeason(app.db, seasonId, req.user_.orgId);
    return { lineup: await loadLineup(app.db, id, seasonId) };
  });

  app.put('/:id/lineup', async (req) => {
    requireEditor(req);
    const { id } = idParam.parse(req.params);
    const b = lineupBody.parse(req.body);
    const lineup = await tx(app.db, async (c) => {
      await assertTeam(c, id, req.user_.orgId);
      await assertSeason(c, b.seasonId, req.user_.orgId);
      const roster = await loadRoster(c, id, b.seasonId);
      const roles = b.roles && Object.keys(b.roles).length ? b.roles : null;
      if (roles && Object.keys(roles).some((p) => !SLOTS.some((s) => b.slots[s] === p))) throw new HttpError(422, 'Los roles solo se asignan a titulares');
      const issues = validateLineup({ slots: b.slots, liberos: b.liberos, roles: roles ?? undefined, system: b.system ?? undefined }, roster.map(toLite));
      const errors = issues.filter((i) => i.level === 'error');
      if (errors.length) throw new HttpError(422, 'La alineación no es válida', errors);
      await c.query('DELETE FROM team_default_lineups WHERE team_id=$1 AND season_id=$2', [id, b.seasonId]);
      await c.query('DELETE FROM team_default_liberos WHERE team_id=$1 AND season_id=$2', [id, b.seasonId]);
      for (const s of SLOTS) {
        await c.query('INSERT INTO team_default_lineups(team_id, season_id, slot, player_id, role, system) VALUES ($1,$2,$3,$4,$5,$6)',
          [id, b.seasonId, s, b.slots[s], roles?.[b.slots[s]!] ?? null, roles ? (b.system ?? '5-1') : null]);
      }
      for (const pid of b.liberos) {
        await c.query('INSERT INTO team_default_liberos(team_id, season_id, player_id) VALUES ($1,$2,$3)', [id, b.seasonId, pid]);
      }
      return loadLineup(c, id, b.seasonId);
    });
    return { lineup };
  });

  app.delete('/:id/lineup', async (req) => {
    requireEditor(req);
    const { id } = idParam.parse(req.params);
    const { seasonId } = seasonQuery.parse(req.query);
    await assertTeam(app.db, id, req.user_.orgId);
    await app.db.query('DELETE FROM team_default_lineups WHERE team_id=$1 AND season_id=$2', [id, seasonId]);
    await app.db.query('DELETE FROM team_default_liberos WHERE team_id=$1 AND season_id=$2', [id, seasonId]);
    return { ok: true };
  });
}
