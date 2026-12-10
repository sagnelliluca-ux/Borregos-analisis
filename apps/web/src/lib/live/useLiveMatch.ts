import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { computeStats, replay, type CodingDictionary, type MatchRules, type MatchState, type MatchStats } from '@volleyscope/domain';
import type { LineupRole, LineupSystem, Position } from '@volleyscope/domain';
import { LiveSync, type DeviceRole, type SyncSnapshot } from './sync';
import { localStore } from './store';

export interface RosterPlayer { playerId: string; jerseyNumber: number; position: Position; firstName: string; lastName: string; isCaptain?: boolean }
export interface TeamBoot { roster: RosterPlayer[]; defaultLineup: { slots: Record<string, string>; liberos: string[]; roles?: Record<string, LineupRole> | null; system?: LineupSystem | null } | null }
export interface Bootstrap {
  match: {
    id: string; homeTeamId: string; awayTeamId: string; homeName: string; awayName: string; homeShort: string; awayShort: string;
    homeColor: string; awayColor: string; homeOwn: boolean; awayOwn: boolean; bestOf: 1 | 3 | 5; setPoints: number; tiebreakPoints: number; status: string;
    scheduledAt: string; competition: string | null; venue: string | null;
  };
  dictionary: CodingDictionary;
  home: TeamBoot;
  away: TeamBoot;
  you: { canWrite: boolean; deviceId: string | null };
}

export class BootError extends Error { constructor(public status: number, message: string) { super(message); } }

async function loadBootstrap(matchId: string, token: string | null): Promise<Bootstrap> {
  const key = `boot:${matchId}`;
  try {
    const res = await fetch(`/api/live/${matchId}/bootstrap`, {
      credentials: 'same-origin', headers: token ? { authorization: `Bearer ${token}` } : undefined,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new BootError(res.status, body.error ?? `HTTP ${res.status}`);
    await localStore.setMeta(key, body);
    return body;
  } catch (e) {
    if (e instanceof BootError) throw e;
    // Offline: fall back to the last copy of the match data on this device.
    const cached = await localStore.getMeta<Bootstrap>(key);
    if (cached) return cached;
    throw new BootError(0, 'Sin conexión y sin datos guardados de este partido');
  }
}

export interface LiveMatch {
  boot: Bootstrap | null;
  bootError: BootError | null;
  sync: LiveSync | null;
  snap: SyncSnapshot | null;
  state: MatchState | null;
  stats: MatchStats | null;
  rules: MatchRules | null;
}

const EMPTY: SyncSnapshot = { ops: [], status: 'connecting', pendingCount: 0, presence: [], lastError: null, loaded: false, stream: null, vision: null };

export function useLiveMatch(matchId: string, token: string | null, label?: string, role: DeviceRole = 'scout'): LiveMatch {
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [bootError, setBootError] = useState<BootError | null>(null);
  const [sync, setSync] = useState<LiveSync | null>(null);

  useEffect(() => {
    let alive = true;
    setBoot(null);
    setBootError(null);
    loadBootstrap(matchId, token).then((b) => alive && setBoot(b)).catch((e) => alive && setBootError(e));
    const s = new LiveSync(matchId, token, label, role);
    setSync(s);
    void s.start();
    return () => { alive = false; s.stop(); };
  }, [matchId, token, label, role]);

  const snap = useSyncExternalStore(
    (cb) => (sync ? sync.subscribe(cb) : () => {}),
    () => (sync ? sync.getSnapshot() : EMPTY),
  );

  const rules = useMemo<MatchRules | null>(
    () => (boot ? { bestOf: boot.match.bestOf, setPoints: boot.match.setPoints, tiebreakPoints: boot.match.tiebreakPoints } : null),
    [boot],
  );
  const state = useMemo(
    () => (boot && rules ? replay(snap.ops.filter((o) => o.status !== 'rejected'), boot.dictionary, rules) : null),
    [snap.ops, boot, rules],
  );
  const stats = useMemo(() => (state && boot ? computeStats(state, boot.dictionary) : null), [state, boot]);
  return { boot, bootError, sync, snap, state, stats, rules };
}
