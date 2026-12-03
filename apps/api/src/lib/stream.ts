/**
 * Live streaming to Facebook / YouTube / Instagram / TikTok / Twitch / any RTMP(S) server.
 *
 * The phone camera uploads its recording in small chunks (as for any live recording). When a stream is
 * armed for the match, the camera starts a new recording part flagged `stream`; every chunk of that part
 * is also piped into FFmpeg, which composites the scoreboard overlay and pushes H.264/AAC to every
 * destination at once (tee muxer; a failing destination does not stop the others).
 *
 * The overlay is a full-frame transparent PNG drawn by the browser (same look as the app). FFmpeg reads
 * it as an image stream from a local TCP socket that receives the latest PNG twice per second, so
 * score changes appear within half a second. Stream keys stay in this process' memory only.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import net from 'node:net';
import type { FastifyBaseLogger } from 'fastify';
import { FFMPEG, ffmpegVersion } from './media.js';
import { log } from './activity.js';

export type Platform = 'youtube' | 'facebook' | 'instagram' | 'tiktok' | 'twitch' | 'custom';
export interface StreamDest { name: string; platform: Platform; url: string }
export interface OverlayPrefs { show: boolean; position: 'tl' | 'tr' | 'bl' | 'br'; sets: boolean; serve: boolean; title: string }
export interface StreamConfig { destinations: StreamDest[]; format: 'landscape' | 'portrait'; quality: '720p' | '1080p'; overlay: OverlayPrefs; cameraId?: string | null }
type Status = 'idle' | 'waiting' | 'starting' | 'live' | 'error' | 'ended';

interface State {
  status: Status;
  config: StreamConfig | null;
  overlay: OverlayPrefs;
  videoId: string | null;
  startedAt: number | null;
  error: string | null;
  failed: string[];
  stats: { kbps: number | null; fps: number | null; speed: number | null; seconds: number };
  proc: ChildProcessWithoutNullStreams | null;
  png: Buffer;
  feed: net.Server | null;
  stopping: boolean;
}

export const DEFAULT_OVERLAY: OverlayPrefs = { show: true, position: 'tl', sets: true, serve: true, title: '' };

/** 1×1 transparent PNG: the overlay before the first real one arrives (scaled to the frame by FFmpeg). */
const EMPTY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const dims = (c: StreamConfig): [number, number] => {
  const big = c.quality === '1080p';
  return c.format === 'portrait' ? (big ? [1080, 1920] : [720, 1280]) : (big ? [1920, 1080] : [1280, 720]);
};

/** FFmpeg arguments (kept identical in apps/desktop/src/server/stream.rs). */
export function ffmpegArgs(c: StreamConfig, input: { mime: string; hasAudio: boolean }, overlayPort: number): string[] {
  const [w, h] = dims(c);
  const kbps = c.quality === '1080p' ? 6000 : 3500;
  const fmt = input.mime.includes('mp4') ? 'mp4' : 'matroska';
  const fit = c.format === 'portrait'
    ? `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`
    : `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`;
  return [
    '-hide_banner', '-loglevel', 'warning', '-stats_period', '1', '-progress', 'pipe:1',
    '-fflags', '+genpts', '-analyzeduration', '2000000', '-probesize', '1000000', '-thread_queue_size', '1024',
    '-f', fmt, '-i', 'pipe:0',
    '-thread_queue_size', '64', '-f', 'image2pipe', '-framerate', '2', '-i', `tcp://127.0.0.1:${overlayPort}`,
    ...(input.hasAudio ? [] : ['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo']),
    '-filter_complex', `[0:v]${fit},setsar=1,fps=30,format=yuv420p[base];[1:v]scale=${w}:${h},format=rgba[ov];[base][ov]overlay=0:0:eof_action=repeat:repeatlast=1,format=yuv420p[v]`,
    '-map', '[v]', '-map', input.hasAudio ? '0:a:0?' : '2:a:0',
    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-b:v', `${kbps}k`, '-maxrate', `${kbps}k`, '-bufsize', `${kbps * 2}k`,
    '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2',
    '-flags', '+global_header', '-f', 'tee', c.destinations.map((d) => `[f=flv:onfail=ignore]${d.url}`).join('|'),
  ];
}

/** Hide the stream key: scheme, host and the first part of the path only. */
export function maskUrl(u: string): string {
  try { const x = new URL(u); return `${x.protocol}//${x.host}/…`; } catch { return '…'; }
}

export class StreamManager {
  private states = new Map<string, State>();

  constructor(private broadcast: (matchId: string, msg: unknown) => void, private logger: FastifyBaseLogger) {}

  private state(matchId: string): State {
    let s = this.states.get(matchId);
    if (!s) {
      s = { status: 'idle', config: null, overlay: { ...DEFAULT_OVERLAY }, videoId: null, startedAt: null, error: null, failed: [],
        stats: { kbps: null, fps: null, speed: null, seconds: 0 }, proc: null, png: EMPTY_PNG, feed: null, stopping: false };
      this.states.set(matchId, s);
    }
    return s;
  }

  /** What every device may see (no stream keys). */
  public(matchId: string) {
    const s = this.state(matchId);
    return {
      status: s.status, overlay: s.overlay, videoId: s.videoId, startedAt: s.startedAt, error: s.error,
      format: s.config?.format ?? 'landscape', quality: s.config?.quality ?? '720p', stats: s.stats, cameraId: s.config?.cameraId ?? null,
      destinations: (s.config?.destinations ?? []).map((d) => ({ name: d.name, platform: d.platform, target: maskUrl(d.url), failed: s.failed.includes(d.name) })),
    };
  }

  private push(matchId: string) { this.broadcast(matchId, { type: 'stream', stream: this.public(matchId) }); }

  async start(matchId: string, config: StreamConfig) {
    if (!(await ffmpegVersion())) throw Object.assign(new Error('FFmpeg no está disponible en este equipo: no se puede transmitir'), { status: 409 });
    const s = this.state(matchId);
    if (s.proc) this.kill(s);
    Object.assign(s, { status: 'waiting', config, overlay: config.overlay, videoId: null, startedAt: null, error: null, failed: [],
      stats: { kbps: null, fps: null, speed: null, seconds: 0 }, stopping: false });
    log('info', 'stream', `Transmisión preparada: ${config.destinations.map((d) => d.name).join(', ')}`);
    this.push(matchId);
    return this.public(matchId);
  }

  stop(matchId: string) {
    const s = this.state(matchId);
    s.stopping = true;
    if (s.proc) {
      s.proc.stdin.end();
      const p = s.proc;
      setTimeout(() => { if (p.exitCode === null) p.kill('SIGKILL'); }, 5000).unref();
    }
    s.status = s.status === 'waiting' ? 'idle' : 'ended';
    s.videoId = null;
    this.closeFeed(s);
    log('info', 'stream', 'Transmisión detenida');
    this.push(matchId);
    return this.public(matchId);
  }

  setOverlayPrefs(matchId: string, prefs: OverlayPrefs) {
    const s = this.state(matchId);
    s.overlay = prefs;
    if (s.config) s.config.overlay = prefs;
    this.push(matchId);
    return this.public(matchId);
  }

  setOverlayImage(matchId: string, png: Buffer) { this.state(matchId).png = png; }

  /** A camera created a recording part flagged for streaming: start FFmpeg on it if a stream is armed. */
  async attach(matchId: string, videoId: string, input: { mime: string; hasAudio: boolean }): Promise<boolean> {
    const s = this.state(matchId);
    if (s.status !== 'waiting' && s.status !== 'live' && s.status !== 'starting' && s.status !== 'error') return false;
    if (!s.config) return false;
    if (s.proc) this.kill(s);
    const feed = net.createServer((sock) => {
      sock.setNoDelay(true);
      const t = setInterval(() => { if (!sock.destroyed && sock.writableLength < 4_000_000) sock.write(s.png); }, 500);
      sock.on('close', () => clearInterval(t));
      sock.on('error', () => clearInterval(t));
    });
    await new Promise<void>((r) => feed.listen(0, '127.0.0.1', () => r()));
    s.feed = feed;
    const port = (feed.address() as net.AddressInfo).port;
    const proc = spawn(FFMPEG, ffmpegArgs(s.config, input, port), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    Object.assign(s, { proc, videoId, status: 'starting', error: null, startedAt: Date.now(), stopping: false, failed: [] });
    let stderr = '';
    proc.stdin.on('error', () => { /* FFmpeg exited; reported on close */ });
    proc.stdout.on('data', (d) => {
      const kv = Object.fromEntries(String(d).split('\n').map((l) => l.split('=')).filter((x) => x.length === 2).map(([k, v]) => [k!.trim(), v!.trim()]));
      if (kv.out_time_us && Number(kv.out_time_us) > 0) {
        s.stats = {
          kbps: kv.bitrate && kv.bitrate !== 'N/A' ? Math.round(parseFloat(kv.bitrate)) : s.stats.kbps,
          fps: kv.fps ? Number(kv.fps) : s.stats.fps,
          speed: kv.speed && kv.speed !== 'N/A' ? parseFloat(kv.speed) : s.stats.speed,
          seconds: Math.round(Number(kv.out_time_us) / 1e6),
        };
        if (s.status === 'starting') { s.status = 'live'; log('info', 'stream', 'Transmisión en vivo'); }
        this.push(matchId);
      }
    });
    proc.stderr.on('data', (d) => {
      const text = String(d);
      stderr = (stderr + text).slice(-4000);
      // tee: "Slave muxer #N failed …" → that destination is down, the others continue.
      for (const m of text.matchAll(/Slave muxer #(\d+) failed/g)) {
        const dest = s.config?.destinations[Number(m[1])];
        if (dest && !s.failed.includes(dest.name)) { s.failed.push(dest.name); log('warn', 'stream', `Destino caído: ${dest.name}`); this.push(matchId); }
      }
    });
    proc.on('error', (e) => { s.status = 'error'; s.error = `No se pudo iniciar FFmpeg: ${e.message}`; this.push(matchId); });
    proc.on('close', (code) => {
      if (s.proc !== proc) return;
      s.proc = null;
      this.closeFeed(s);
      if (s.stopping || code === 0) { if (s.status !== 'idle') s.status = 'ended'; }
      else {
        s.status = 'error';
        const last = stderr.trim().split('\n').filter(Boolean).slice(-2).join(' · ');
        s.error = friendlyError(last);
        log('error', 'stream', `Transmisión interrumpida: ${last}`);
        this.logger.warn({ code, stderr: last }, 'stream ffmpeg exited');
      }
      this.push(matchId);
    });
    this.push(matchId);
    return true;
  }

  /** Recording chunk of `videoId`: also goes to FFmpeg when that part is being streamed. */
  feed(videoId: string, chunk: Buffer) {
    for (const s of this.states.values()) {
      if (s.videoId === videoId && s.proc && !s.proc.stdin.destroyed) s.proc.stdin.write(chunk);
    }
  }

  /** The streamed part ended (camera stopped): let FFmpeg flush and finish. */
  videoEnded(videoId: string) {
    for (const [mid, s] of this.states) {
      if (s.videoId === videoId && s.proc) { s.stopping = true; s.proc.stdin.end(); s.videoId = null; this.push(mid); }
    }
  }

  private closeFeed(s: State) { s.feed?.close(); s.feed = null; }
  private kill(s: State) { const p = s.proc; s.proc = null; p?.stdin.destroy(); p?.kill('SIGKILL'); this.closeFeed(s); }

  stopAll() { for (const s of this.states.values()) if (s.proc) this.kill(s); }
}

function friendlyError(msg: string): string {
  if (/All tee outputs failed|Connection refused|Input\/output error|Broken pipe|Server returned 4/.test(msg)) return `Ningún destino aceptó la transmisión: revisa la URL y la clave del stream. (${msg.slice(0, 160)})`;
  if (/Invalid data found|could not find codec|EBML/.test(msg)) return `El video de la cámara no se pudo leer. (${msg.slice(0, 160)})`;
  return msg ? msg.slice(0, 240) : 'FFmpeg se detuvo inesperadamente';
}
