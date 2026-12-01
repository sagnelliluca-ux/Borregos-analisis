import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import type { Season } from './types';

const KEY = 'vs.seasonId';
const read = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
const write = (v: string) => { try { localStorage.setItem(KEY, v); } catch { /* storage unavailable: selection lasts for this tab only */ } };

interface SeasonState { seasons: Season[]; season: Season | null; setSeasonId: (id: string) => void; loading: boolean }
const Ctx = createContext<SeasonState | null>(null);

/** The working season: rosters and lineups are always edited in the context of one season. */
export function SeasonProvider({ children }: { children: ReactNode }) {
  const { data, isLoading } = useQuery({ queryKey: ['seasons'], queryFn: () => api.get<{ seasons: Season[] }>('/seasons') });
  const seasons = data?.seasons ?? [];
  const [selected, setSelected] = useState<string | null>(read);

  const today = new Date().toISOString().slice(0, 10);
  const season =
    seasons.find((s) => s.id === selected) ??
    seasons.find((s) => s.startsOn <= today && today <= s.endsOn) ??
    seasons[0] ??
    null;

  useEffect(() => { if (season && season.id !== selected) setSelected(season.id); }, [season, selected]);

  const setSeasonId = (id: string) => { setSelected(id); write(id); };
  return <Ctx.Provider value={{ seasons, season, setSeasonId, loading: isLoading }}>{children}</Ctx.Provider>;
}

export function useSeason(): SeasonState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSeason outside SeasonProvider');
  return v;
}
