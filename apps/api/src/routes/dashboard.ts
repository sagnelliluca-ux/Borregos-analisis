import type { FastifyInstance } from 'fastify';
import type { MatchOp } from '@volleyscope/domain';

/**
 * Dashboard aggregates. Every number is a direct query over stored records; match results are
 * replayed from the event logs by the client with the shared reducer — nothing is estimated or cached.
 */
export default async function dashboardRoutes(app: FastifyInstance) {
  app.get('/', async (req) => {
    const org = req.user_.orgId;
    const [counts, season, teams, upcoming, played] = await Promise.all([
      app.db.query(
        `SELECT (SELECT count(*) FROM teams WHERE org_id=$1 AND archived_at IS NULL) AS teams,
                (SELECT count(*) FROM players WHERE org_id=$1 AND archived_at IS NULL) AS players,
                (SELECT count(*) FROM matches WHERE org_id=$1) AS matches,
                (SELECT count(*) FROM matches WHERE org_id=$1 AND status IN ('live','finished')) AS "analyzedMatches"`,
        [org],
      ),
      app.db.query(
        `SELECT id, name, starts_on AS "startsOn", ends_on AS "endsOn" FROM seasons
         WHERE org_id=$1 ORDER BY (current_date BETWEEN starts_on AND ends_on) DESC, starts_on DESC LIMIT 1`,
        [org],
      ),
      app.db.query(
        `SELECT t.id, t.name, t.short_name AS "shortName", t.color, t.is_own_team AS "isOwnTeam",
                (SELECT count(*) FROM team_roster r WHERE r.team_id=t.id AND r.is_active) AS "rosterSize"
         FROM teams t WHERE t.org_id=$1 AND t.archived_at IS NULL ORDER BY t.is_own_team DESC, t.name LIMIT 8`,
        [org],
      ),
      app.db.query(
        // Up to 30: the app shows the first 5 of the working season (any season can be the selected one).
        `SELECT m.id, m.scheduled_at AS "scheduledAt", m.competition, m.venue,
                h.name AS "homeName", a.name AS "awayName", h.color AS "homeColor", a.color AS "awayColor", m.season_id AS "seasonId"
         FROM matches m JOIN teams h ON h.id=m.home_team_id JOIN teams a ON a.id=m.away_team_id
         WHERE m.org_id=$1 AND m.status='scheduled' AND m.scheduled_at >= now() - interval '6 hours' ORDER BY m.scheduled_at LIMIT 30`,
        [org],
      ),
      app.db.query(
        `SELECT m.id, m.scheduled_at AS "scheduledAt", m.competition, m.status, m.best_of, m.set_points, m.tiebreak_points,
                h.name AS "homeName", a.name AS "awayName", h.short_name AS "homeShort", a.short_name AS "awayShort",
                h.color AS "homeColor", a.color AS "awayColor", h.is_own_team AS "homeOwn", a.is_own_team AS "awayOwn",
                d.definition AS dictionary, m.season_id AS "seasonId"
         FROM matches m JOIN teams h ON h.id=m.home_team_id JOIN teams a ON a.id=m.away_team_id
         LEFT JOIN coding_dictionaries d ON d.id = m.dictionary_id
         WHERE m.org_id=$1 AND m.status IN ('live','finished') ORDER BY m.scheduled_at DESC LIMIT 100`,
        [org],
      ),
    ]);

    // Results are replayed on the client from the event logs (same reducer as every device).
    const ids = played.rows.map((r) => r.id);
    const ops = ids.length
      ? (await app.db.query(
          `SELECT match_id, id, device_id AS "deviceId", device_seq AS "deviceSeq", payload, server_seq AS "serverSeq",
                  client_created_at AS "createdAt" FROM match_ops WHERE match_id = ANY($1::uuid[]) ORDER BY server_seq`,
          [ids],
        )).rows
      : [];
    const byMatch = new Map<string, MatchOp[]>();
    for (const o of ops) {
      const list = byMatch.get(o.match_id) ?? [];
      list.push({ id: o.id, deviceId: o.deviceId, deviceSeq: o.deviceSeq, payload: o.payload, serverSeq: o.serverSeq, createdAt: new Date(o.createdAt).toISOString() });
      byMatch.set(o.match_id, list);
    }
    return {
      counts: counts.rows[0],
      currentSeason: season.rows[0] ?? null,
      teams: teams.rows,
      upcomingMatches: upcoming.rows,
      played: played.rows.map(({ best_of, set_points, tiebreak_points, ...m }) => ({
        ...m, bestOf: best_of, setPoints: set_points, tiebreakPoints: tiebreak_points, ops: byMatch.get(m.id) ?? [],
      })),
    };
  });
}
