import { DEFAULT_DICTIONARY, replay, type CodingDictionary, type MatchOp } from '@volleyscope/domain';

export interface PlayedRaw {
  id: string; scheduledAt: string; competition: string | null; status: string; seasonId: string | null;
  bestOf: 1 | 3 | 5; setPoints: number; tiebreakPoints: number;
  homeName: string; awayName: string; homeShort: string; awayShort: string; homeColor: string; awayColor: string;
  homeOwn: boolean; awayOwn: boolean; dictionary: CodingDictionary | null; ops: MatchOp[];
}
export interface Summary extends Omit<PlayedRaw, 'ops' | 'dictionary' | 'bestOf' | 'setPoints' | 'tiebreakPoints'> {
  setsWon: { H: number; A: number }; sets: { H: number; A: number }[]; phase: string;
}
export interface SeasonRecord { played: number; won: number; lost: number; setsWon: number; setsLost: number; pointsWon: number; pointsLost: number }

/**
 * Results of played matches are replayed on the client from their event logs with the same
 * reducer every device uses, so the dashboard can never disagree with the match center.
 */
export function summarize(played: PlayedRaw[], seasonId: string | null) {
  const all: Summary[] = played.map(({ ops, dictionary, bestOf, setPoints, tiebreakPoints, ...m }) => {
    const s = replay(ops, dictionary ?? DEFAULT_DICTIONARY, { bestOf, setPoints, tiebreakPoints });
    return { ...m, setsWon: s.setsWon, sets: s.sets.map((x) => x.score), phase: s.phase };
  });
  const record: SeasonRecord = { played: 0, won: 0, lost: 0, setsWon: 0, setsLost: 0, pointsWon: 0, pointsLost: 0 };
  for (const m of all) {
    if (m.status !== 'finished' || m.homeOwn === m.awayOwn) continue;
    if (seasonId && m.seasonId && m.seasonId !== seasonId) continue;
    const us = m.homeOwn ? 'H' : 'A';
    const them = us === 'H' ? 'A' : 'H';
    record.played++;
    if (m.setsWon[us] > m.setsWon[them]) record.won++; else if (m.setsWon[them] > m.setsWon[us]) record.lost++;
    record.setsWon += m.setsWon[us];
    record.setsLost += m.setsWon[them];
    for (const set of m.sets) { record.pointsWon += set[us]; record.pointsLost += set[them]; }
  }
  return {
    // «En vivo» only while it is really being played; a match that reached its end but was never closed
    // is listed apart so it can be closed (it still counts once its status is «finished»).
    liveMatches: all.filter((m) => m.status === 'live' && m.phase !== 'finished').slice(0, 3),
    unclosedMatches: all.filter((m) => m.status === 'live' && m.phase === 'finished').slice(0, 5),
    summaries: all,
    // The working season only (a match without season is shown in every season).
    recentMatches: all.filter((m) => m.status === 'finished' && (!seasonId || !m.seasonId || m.seasonId === seasonId)).slice(0, 6),
    seasonRecord: record,
  };
}
