import { ApiError, errorText } from '../api';
import { serverNow, syncClock } from '../clock';
import { videoApi, type VideoInfo } from './api';

const MIMES = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4;codecs=avc1,mp4a', 'video/mp4'];
export const pickMime = () => (typeof MediaRecorder === 'undefined' ? null : MIMES.find((m) => MediaRecorder.isTypeSupported(m)) ?? '');
const MAX_PUT = 8 * 1024 * 1024;

/**
 * Streams recorded bytes to the server while recording (append-only, resumable). Bytes stay in memory
 * until the server confirms them, so a dropped connection only delays the upload.
 */
export class Appender {
  private pending: Blob = new Blob([]);
  private base = 0;
  private busy = false;
  private retry = 0;
  constructor(private videoId: string, private mime: string, private onState: (sent: number, queued: number, err: string | null) => void, private token: string | null = null) {}
  push(b: Blob) { this.pending = new Blob([this.pending, b], { type: this.mime }); this.report(null); void this.pump(); }
  get queued() { return this.pending.size; }
  get sent() { return this.base; }
  private report(err: string | null) { this.onState(this.base, this.pending.size, err); }
  async pump(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.pending.size) {
        const chunk = this.pending.slice(0, MAX_PUT);
        try {
          const headers: Record<string, string> = { 'content-type': 'application/octet-stream' };
          if (this.token) headers.authorization = `Bearer ${this.token}`;
          const res = await fetch(`/api/videos/${this.videoId}/content?offset=${this.base}`, { method: 'PUT', credentials: 'same-origin', headers, body: chunk });
          const data = await res.json().catch(() => null);
          if (res.status === 409 && typeof data?.details?.sizeBytes === 'number') {
            const s = data.details.sizeBytes as number; // server already has part of it
            this.pending = this.pending.slice(Math.max(0, s - this.base)); this.base = s; continue;
          }
          if (!res.ok) throw new ApiError(res.status, data?.error ?? 'Error al subir');
          this.base = data.sizeBytes; this.pending = this.pending.slice(chunk.size); this.retry = 0;
          this.report(null);
        } catch (e) {
          if (e instanceof ApiError && e.status < 500) { this.report(errorText(e)); return; }
          this.retry = Math.min(this.retry + 1, 6);
          this.report(`Sin conexión: reintentando (${this.pending.size > 1e6 ? `${(this.pending.size / 1e6).toFixed(1)} MB` : 'datos'} en espera)`);
          await new Promise((r) => setTimeout(r, 1000 * this.retry));
        }
      }
    } finally { this.busy = false; }
  }
  async drain(): Promise<void> { while (this.pending.size) { await this.pump(); if (this.pending.size) await new Promise((r) => setTimeout(r, 500)); } }
}

export interface RecState { recording: boolean; streaming: boolean; startedAt: number | null; sent: number; queued: number; error: string | null; videoId: string | null }

/**
 * One recording part from a MediaStream to the server: the part's origin is set on the server clock when
 * the recorder actually starts, so every scouted action is placed in the video automatically.
 * `stream: true` asks the server to also push this part live (when a stream is armed for the match).
 */
export class RecordingSession {
  private rec: MediaRecorder | null = null;
  private app: Appender | null = null;
  private video: VideoInfo | null = null;
  state: RecState = { recording: false, streaming: false, startedAt: null, sent: 0, queued: 0, error: null, videoId: null };

  constructor(private matchId: string, private token: string | null, private onChange: (s: RecState) => void) {}

  private set(p: Partial<RecState>) { this.state = { ...this.state, ...p }; this.onChange(this.state); }

  async start(media: MediaStream, opts: { label: string; stream: boolean; timeslice?: number }) {
    const vapi = videoApi(this.token);
    const mime = pickMime() ?? '';
    await syncClock();
    const r = new MediaRecorder(media, mime ? { mimeType: mime, videoBitsPerSecond: 3_000_000 } : undefined);
    const type = r.mimeType || mime || 'video/webm';
    const ext = type.includes('mp4') ? 'mp4' : 'webm';
    const { video, streaming } = await vapi.createVideo({
      matchId: this.matchId, label: opts.label, source: 'recording', fileName: `${opts.label}.${ext}`, mime: type,
      stream: opts.stream, hasAudio: media.getAudioTracks().length > 0,
    });
    this.video = video;
    this.app = new Appender(video.id, type, (sent, queued, err) => this.set({ sent, queued, error: err }), this.token);
    r.ondataavailable = (e) => { if (e.data.size) this.app?.push(e.data); };
    r.onstart = () => {
      const origin = Math.round(serverNow());
      this.set({ startedAt: Date.now() });
      void vapi.updateVideo(video.id, { originMs: origin }).catch((x) => this.set({ error: errorText(x) }));
    };
    r.onerror = () => this.set({ error: 'La grabación se detuvo por un error del navegador.' });
    this.rec = r;
    // Short slices while streaming keep the live delay low; longer ones are enough for recording only.
    r.start(opts.timeslice ?? (opts.stream ? 500 : 1000));
    this.set({ recording: true, streaming: !!streaming, videoId: video.id, error: null, sent: 0, queued: 0 });
  }

  /** Stop and save (the part becomes a normal match video, synced with the scouting). */
  async stop(): Promise<VideoInfo | null> {
    const r = this.rec;
    if (!r || !this.video) return null;
    const startedAt = this.state.startedAt;
    await new Promise<void>((res) => { r.addEventListener('stop', () => res(), { once: true }); r.stop(); });
    this.rec = null;
    try {
      await this.app!.drain();
      const { video } = await videoApi(this.token).finalize(this.video.id, startedAt ? Date.now() - startedAt : undefined);
      this.set({ recording: false, streaming: false, startedAt: null, videoId: null });
      return video;
    } catch (e) {
      this.set({ error: errorText(e), recording: false, streaming: false });
      return null;
    }
  }

  get active() { return !!this.rec; }
}
