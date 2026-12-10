import type { VisionManager } from './vision.js';

/**
 * «Visión en vivo» on the server: which matches have it on (organiser's choice, in memory like the live stream), the
 * vision session of the recording that camera is making, and the relay of its events to every device of the match
 * over the match's WebSocket ({ type: 'vision', ... }).
 *
 * - A camera starts recording a match with live vision on → the vision service starts a session on that recording
 *   (one camera at a time: the first recording; the others record as always).
 * - The recording ends (finalize) → the session takes the rest of the file *before* the server remuxes it.
 * - While a session runs, its events are polled from the service (it listens on 127.0.0.1 only) and broadcast.
 */
export interface LiveVisionState {
  armed: boolean;
  cameraProfileId: string | null;
  videoId: string | null;
  /** The session's status as the service reports it (state, fps, lag, game state…), or null. */
  status: Record<string, unknown> | null;
  error: string | null;
}

interface Running { videoId: string; seq: number; timer: NodeJS.Timeout | null; status: Record<string, unknown> | null; done: boolean }

const POLL_MS = 400;

export class LiveVision {
  private armed = new Map<string, { cameraProfileId: string | null }>();
  private sessions = new Map<string, Running>();     // matchId → its session (the current or the last one)
  private byVideo = new Map<string, string>();       // videoId → matchId
  private errors = new Map<string, string>();

  constructor(private vision: VisionManager, private send: (matchId: string, msg: unknown) => void, private log: { warn: (...a: any[]) => void }) {}

  state(matchId: string): LiveVisionState {
    const a = this.armed.get(matchId);
    const s = this.sessions.get(matchId);
    return { armed: !!a, cameraProfileId: a?.cameraProfileId ?? null, videoId: s?.videoId ?? null, status: s?.status ?? null, error: this.errors.get(matchId) ?? null };
  }

  private announce(matchId: string, extra: Record<string, unknown> = {}) {
    this.send(matchId, { type: 'vision', state: this.state(matchId), ...extra });
  }

  /** On / off for a match. On starts the vision module now, so the models load before the first recording. */
  async arm(matchId: string, on: boolean, cameraProfileId: string | null): Promise<LiveVisionState> {
    this.errors.delete(matchId);
    if (on) {
      this.armed.set(matchId, { cameraProfileId });
      // The models load now (in the background), not when the camera starts recording.
      try { await this.vision.ensure(); await this.call('POST', '/live/warm'); } catch (e) { this.errors.set(matchId, (e as Error).message); }
    } else {
      this.armed.delete(matchId);
      const s = this.sessions.get(matchId);
      if (s && !s.done) await this.endVideo(s.videoId);
    }
    this.announce(matchId);
    return this.state(matchId);
  }

  private async call(method: string, p: string, body?: unknown): Promise<any> {
    if (this.vision.state !== 'running' || !this.vision.port) throw new Error('El módulo de visión no está en marcha');
    const r = await fetch(this.vision.url(p), {
      method, headers: { 'x-vision-token': this.vision.token, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10_000),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j?.error?.message ?? `El módulo de visión respondió ${r.status}`);
    return j;
  }

  /** A camera started recording this match. */
  async recordingStarted(matchId: string, videoId: string): Promise<void> {
    const a = this.armed.get(matchId);
    if (!a) return;
    const cur = this.sessions.get(matchId);
    if (cur && !cur.done) return;  // one camera at a time
    try {
      await this.vision.ensure();
      const j = await this.call('POST', '/live/sessions', { videoId, matchId, cameraProfileId: a.cameraProfileId });
      const s: Running = { videoId, seq: 0, timer: null, status: j.session ?? null, done: false };
      this.sessions.set(matchId, s);
      this.byVideo.set(videoId, matchId);
      this.errors.delete(matchId);
      this.poll(matchId, s);
    } catch (e) {
      this.errors.set(matchId, `Visión en vivo: ${(e as Error).message}`);
      this.log.warn(`visión en vivo: ${(e as Error).message}`);
    }
    this.announce(matchId);
  }

  /** The recording ended: the session reads the rest of the file now (before the remux) and finishes what it has. */
  async recordingEnded(videoId: string): Promise<void> {
    if (!this.byVideo.has(videoId)) return;
    await this.endVideo(videoId);
  }

  private async endVideo(videoId: string) {
    try { await this.call('POST', `/live/sessions/${videoId}/end`); } catch (e) { this.log.warn(`visión en vivo (fin): ${(e as Error).message}`); }
  }

  private poll(matchId: string, s: Running) {
    const tick = async () => {
      s.timer = null;
      try {
        const j = await this.call('GET', `/live/sessions/${s.videoId}?after=${s.seq}`);
        s.status = j.status ?? s.status;
        if (j.events?.length) {
          s.seq = j.events.at(-1).seq;
          this.send(matchId, { type: 'vision', videoId: s.videoId, events: j.events, state: this.state(matchId) });
        }
        const st = String(s.status?.state ?? '');
        if ((st === 'ended' || st === 'error') && !j.events?.length) { s.done = true; this.announce(matchId); return; }
      } catch (e) {
        if (this.vision.state !== 'running') { s.done = true; this.errors.set(matchId, 'El módulo de visión se detuvo.'); this.announce(matchId); return; }
      }
      s.timer = setTimeout(() => void tick(), POLL_MS);
    };
    s.timer = setTimeout(() => void tick(), POLL_MS);
  }

  /** Everything the session found so far (for a device that joins late or missed events). */
  async snapshot(matchId: string): Promise<{ state: LiveVisionState; chain: unknown | null }> {
    const s = this.sessions.get(matchId);
    let chain: unknown | null = null;
    if (s) { try { chain = (await this.call('GET', `/live/sessions/${s.videoId}/chain`)).chain ?? null; } catch { chain = null; } }
    return { state: this.state(matchId), chain };
  }

  stopAll() {
    for (const s of this.sessions.values()) { if (s.timer) clearTimeout(s.timer); s.done = true; }
  }
}
