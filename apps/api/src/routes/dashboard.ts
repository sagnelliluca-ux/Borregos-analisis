import type { FastifyInstance } from 'fastify';
import { DEFAULT_DICTIONARY, replay, type CodingDictionary, type MatchOp } from '@volleyscope/domain';

interface MatchSummary {
  id: string; scheduledAt: string; competition: string | null; status: string;
  homeName: string; awayName: string; homeShort: string; awayShort: string; homeColor: string; awayColor: string;
  homeOwn: boolean; awayOwn: boolean;
  setsWon: { H: number; A: number }; sets: { H: number; A: number }[]; phase: string;
}

/**
 * Dashboard aggregates. Every number is a direct query over stored records or a replay
 * of the match event log with the shared reducer — nothing is estimated or cached.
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
        `SELECT m.id, m.scheduled_at AS "scheduledAt", m.competition, m.venue,
                h.name AS "homeName", a.name AS "awayName", h.color AS "homeColor", a.color AS "awayColor"
         FROM matches m JOIN teams h ON h.id=m.home_team_id JOIN teams a ON a.id=m.away_team_id
         WHERE m.org_id=$1 AND m.status='scheduled' AND m.scheduled_at >= now() - interval '6 hours' ORDER BY m.scheduled_at LIMIT 5`,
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

    const summaries: (MatchSummary & { seasonId: string | null })[] = played.rows.map((m) => {
      const s = replay(byMatch.get(m.id) ?? [], (m.dictionary as CodingDictionary) ?? DEFAULT_DICTIONARY,
        { bestOf: m.best_of, setPoints: m.set_points, tiebreakPoints: m.tiebreak_points });
      return {
        id: m.id, scheduledAt: m.scheduledAt, competition: m.competition, status: m.status, seasonId: m.seasonId,
        homeName: m.homeName, awayName: m.awayName, homeShort: m.homeShort, awayShort: m.awayShort,
        homeColor: m.homeColor, awayColor: m.awayColor, homeOwn: m.homeOwn, awayOwn: m.awayOwn,
        setsWon: s.setsWon, sets: s.sets.map((x) => x.score), phase: s.phase,
      };
    });

    // Season record of own teams: only finished matches between an own team and an opponent.
    const cur = season.rows[0];
    const record = { played: 0, won: 0, lost: 0, setsWon: 0, setsLost: 0, pointsWon: 0, pointsLost: 0 };
    for (const m of summaries) {
      if (m.status !== 'finished' || m.homeOwn === m.awayOwn) continue;
      if (cur && m.seasonId && m.seasonId !== cur.id) continue;
      const us = m.homeOwn ? 'H' : 'A';
      const them = us === 'H' ? 'A' : 'H';
      record.played++;
      if (m.setsWon[us] > m.setsWon[them]) record.won++; else if (m.setsWon[them] > m.setsWon[us]) record.lost++;
      record.setsWon += m.setsWon[us];
      record.setsLost += m.setsWon[them];
      for (const set of m.sets) { record.pointsWon += set[us]; record.pointsLost += set[them]; }
    }

    const strip = ({ seasonId: _s, ...rest }: MatchSummary & { seasonId: string | null }) => rest;
    return {
      counts: counts.rows[0],
      currentSeason: cur ?? null,
      teams: teams.rows,
      upcomingMatches: upcoming.rows,
      liveMatches: summaries.filter((m) => m.status === 'live').slice(0, 3).map(strip),
      recentMatches: summaries.filter((m) => m.status === 'finished').slice(0, 6).map(strip),
      seasonRecord: record,
    };
  });
}
