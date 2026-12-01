import type { FastifyInstance } from 'fastify';

/** Dashboard aggregates. Every number is a direct query over stored records — nothing is estimated. */
export default async function dashboardRoutes(app: FastifyInstance) {
  app.get('/', async (req) => {
    const org = req.user_.orgId;
    const [counts, season, teams, upcoming, recent] = await Promise.all([
      app.db.query(
        `SELECT (SELECT count(*) FROM teams WHERE org_id=$1 AND archived_at IS NULL) AS teams,
                (SELECT count(*) FROM players WHERE org_id=$1 AND archived_at IS NULL) AS players,
                (SELECT count(*) FROM matches WHERE org_id=$1) AS matches,
                (SELECT count(*) FROM matches WHERE org_id=$1 AND status='finished') AS "analyzedMatches"`,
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
        `SELECT m.id, m.scheduled_at AS "scheduledAt", m.competition, m.venue,
                h.name AS "homeName", a.name AS "awayName"
         FROM matches m JOIN teams h ON h.id=m.home_team_id JOIN teams a ON a.id=m.away_team_id
         WHERE m.org_id=$1 AND m.status='scheduled' AND m.scheduled_at >= now() ORDER BY m.scheduled_at LIMIT 5`,
        [org],
      ),
      app.db.query(
        `SELECT m.id, m.scheduled_at AS "scheduledAt", m.competition, h.name AS "homeName", a.name AS "awayName",
                (SELECT count(*) FILTER (WHERE s.winner_team_id = m.home_team_id) FROM match_sets s WHERE s.match_id=m.id) AS "homeSets",
                (SELECT count(*) FILTER (WHERE s.winner_team_id = m.away_team_id) FROM match_sets s WHERE s.match_id=m.id) AS "awaySets"
         FROM matches m JOIN teams h ON h.id=m.home_team_id JOIN teams a ON a.id=m.away_team_id
         WHERE m.org_id=$1 AND m.status='finished' ORDER BY m.scheduled_at DESC LIMIT 5`,
        [org],
      ),
    ]);
    return {
      counts: counts.rows[0],
      currentSeason: season.rows[0] ?? null,
      teams: teams.rows,
      upcomingMatches: upcoming.rows,
      recentMatches: recent.rows,
    };
  });
}
