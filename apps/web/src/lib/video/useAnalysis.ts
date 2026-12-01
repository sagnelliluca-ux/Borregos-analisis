import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { buildActionIndex, mergeTiming, type AnalysisAction, type MatchData, type VideoTiming } from '@volleyscope/domain';
import { videoApi, type VideoInfo } from './api';

/**
 * Loads recorded events + videos for the requested matches (or the whole season) and builds the
 * searchable action index in the browser. Everything shown in the analysis screens comes from here.
 */
export function useAnalysis(o: { seasonId?: string | null; matchIds?: string[]; token?: string | null; enabled?: boolean }) {
  const vapi = useMemo(() => videoApi(o.token ?? null), [o.token]);
  const key = o.matchIds?.length ? o.matchIds.join(',') : `season:${o.seasonId ?? ''}`;
  const data = useQuery({
    queryKey: ['analysis-data', key, o.token ?? null],
    queryFn: () => vapi.analysisData({ matchIds: o.matchIds, seasonId: o.matchIds?.length ? undefined : o.seasonId ?? undefined }),
    enabled: o.enabled !== false,
  });
  const settings = useQuery({ queryKey: ['analysis-settings', o.token ?? null], queryFn: () => vapi.settings() });
  const timing: VideoTiming = useMemo(() => mergeTiming(settings.data?.timing as Partial<VideoTiming> | undefined), [settings.data]);
  /** matchId → videoId: which source to resolve to when a match has several videos. */
  const [preferred, setPreferred] = useState<Record<string, string>>({});
  const matches = (data.data?.matches ?? []) as (MatchData & { videos: VideoInfo[] })[];
  const actions: AnalysisAction[] = useMemo(() => buildActionIndex(matches, timing, preferred), [matches, timing, preferred]);
  const videos = useMemo(() => {
    const m = new Map<string, VideoInfo>();
    for (const d of matches) for (const v of d.videos) m.set(v.id, v);
    return m;
  }, [matches]);
  return {
    vapi, matches, actions, videos, timing, preferred, setPreferred,
    isLoading: data.isLoading || settings.isLoading, error: data.error ?? settings.error,
    refetch: () => { void data.refetch(); },
  };
}
