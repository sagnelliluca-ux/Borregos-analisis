import { useEffect, useMemo, useRef, useState } from 'react';
import { isScouted, liveSuggestions, VISION_SKILL_LABEL, type LiveSuggestion, type MatchState, type Side } from '@volleyscope/domain';
import type { Bootstrap } from '../lib/live/useLiveMatch';
import type { VisionLive } from '../lib/live/sync';

const GS_LABEL = { service: 'saque', play: 'juego', 'no-play': 'sin juego' } as const;
const MAX_SHOWN = 3;

/** The video origin (server clock) of the live recording: places a suggestion on the match clock to spot duplicates. */
function useOrigin(matchId: string, token: string | null, videoId: string | null): number | null {
  const [origin, setOrigin] = useState<{ id: string; ms: number | null } | null>(null);
  useEffect(() => {
    if (!videoId || origin?.id === videoId && origin.ms != null) return;
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch(`/api/videos?matchId=${matchId}`, { credentials: 'same-origin', headers: token ? { authorization: `Bearer ${token}` } : undefined });
        const v = ((await r.json()).videos ?? []).find((x: { id: string }) => x.id === videoId);
        if (alive) setOrigin({ id: videoId, ms: v?.originMs ?? null });
      } catch { /* offline: try again on the next suggestion */ }
    };
    void load();
    // The camera sets its start time a moment after the recording begins: ask again a little later.
    const t = window.setTimeout(load, 4000);
    return () => { alive = false; window.clearTimeout(t); };
  }, [matchId, token, videoId]); // eslint-disable-line react-hooks/exhaustive-deps
  return origin?.id === videoId ? origin.ms : null;
}

/**
 * «Visión en vivo» in the controller: what the camera saw in the rally being played, as suggestions. A tap fills the
 * controller (team, player, action) and the scouter only chooses the result — that tap saves it, marked as coming from
 * the video. What the scouter already entered is not suggested again. Nothing is saved without the scouter.
 */
export function VisionSuggestions({ boot, state, vision, token, onUse }: {
  boot: Bootstrap; state: MatchState; vision: VisionLive | null; token: string | null;
  onUse: (s: LiveSuggestion, videoId: string) => void;
}) {
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const near = useRef<{ set: number; team: Side | null }>({ set: 0, team: null });
  const set = state.sets.at(-1);
  const videoId = vision?.chain?.videoId ?? vision?.state.videoId ?? null;
  const origin = useOrigin(boot.match.id, token, videoId);
  const rosters = useMemo(() => ({
    H: boot.home.roster.map((p) => ({ playerId: p.playerId, jerseyNumber: p.jerseyNumber, lastName: p.lastName })),
    A: boot.away.roster.map((p) => ({ playerId: p.playerId, jerseyNumber: p.jerseyNumber, lastName: p.lastName })),
  }), [boot]);
  if (set && near.current.set !== set.number) near.current = { set: set.number, team: null };  // teams change sides every set
  const out = useMemo(() => (vision?.chain && set ? liveSuggestions(vision.chain, { servingTeam: set.servingSide, nearTeam: near.current.team, rosters }) : null),
    [vision?.chain, set?.servingSide, set?.number, rosters]); // eslint-disable-line react-hooks/exhaustive-deps
  if (out?.nearTeam) near.current.team = out.nearTeam;
  if (!vision || !vision.state.armed && !vision.chain) return null;

  const st = vision.state.status;
  const err = vision.state.error ?? st?.error?.message ?? null;
  const shown = (out?.suggestions ?? []).filter((s) => !dismissed.has(s.id) && !(videoId && isScouted(s, state, videoId, origin))).slice(-MAX_SHOWN);
  const team = (t: Side | null) => (t ? (t === 'H' ? boot.match.homeShort : boot.match.awayShort) : '¿equipo?');
  const running = st && (st.state === 'running' || st.state === 'loading' || st.state === 'starting');

  return (
    <div className="vision-live" data-testid="vision-live">
      <div className="vision-live-status" data-testid="vision-live-status">
        <span className={`dot ${running ? 'on' : ''}`} aria-hidden />
        <b>Cámara</b>
        {!st && <span className="dim">esperando que la cámara grabe</span>}
        {st?.state === 'loading' && <span className="dim">cargando modelos…</span>}
        {st && running && st.state !== 'loading' && <>
          {st.gameState && <span>{GS_LABEL[st.gameState]}</span>}
          {st.fps != null && <span className="dim">{st.fps.toLocaleString('es-MX', { maximumFractionDigits: 0 })} fps</span>}
          <span className="dim">{(st.lagMs / 1000).toLocaleString('es-MX', { maximumFractionDigits: 1 })} s de retraso</span>
        </>}
        {st && (st.state === 'ended' || st.state === 'ending') && <span className="dim">grabación terminada</span>}
      </div>
      {err && <div className="vision-live-error" role="alert">{err}</div>}
      {shown.length > 0 && <div className="vision-live-list" data-testid="vision-suggestions">
        {shown.map((s) => (
          <div key={s.id} className={`vision-sug ${s.status === 'pendiente' ? 'doubt' : ''}`} data-testid="vision-suggestion">
            <button type="button" className="vision-sug-use" onClick={() => videoId && onUse(s, videoId)} disabled={!videoId}
              title={s.reasons.join(' · ') || undefined} data-testid="vision-suggestion-use">
              <b>{VISION_SKILL_LABEL[s.skill]}</b>
              <span>{team(s.team)}</span>
              {s.playerLabel ? <span>{s.playerLabel}?</span> : s.number ? <span>#{s.number}?</span> : null}
              {s.status === 'pendiente' && <span className="dim">dudosa</span>}
            </button>
            <button type="button" className="vision-sug-x" aria-label="Descartar sugerencia" onClick={() => setDismissed((d) => new Set(d).add(s.id))}>×</button>
          </div>
        ))}
      </div>}
    </div>
  );
}
