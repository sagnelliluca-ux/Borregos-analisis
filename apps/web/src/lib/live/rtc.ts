/**
 * Low-latency camera preview over the venue Wi-Fi (WebRTC, typically 0.1–0.3 s): the phone camera sends its
 * video directly to the studio screen; the server only relays the signalling (offer/answer/ICE) over the
 * match WebSocket. No STUN/TURN: both devices must be on the same local network.
 */
import type { LiveSync } from './sync';

type Sig = { kind: 'preview-request' } | { kind: 'preview-stop' } | { kind: 'offer' | 'answer'; sdp: RTCSessionDescriptionInit } | { kind: 'ice'; candidate: RTCIceCandidateInit };

const RTC_CONFIG: RTCConfiguration = { iceServers: [] };

/** Camera side: answers preview requests from studio screens with its live video. */
export class CameraPeers {
  private peers = new Map<string, RTCPeerConnection>();
  private off: () => void;

  constructor(private sync: LiveSync, private media: () => MediaStream | null) {
    this.off = sync.onSignal((from, data) => void this.handle(from, data as Sig));
  }

  private async handle(from: string, d: Sig) {
    if (!d || typeof d !== 'object') return;
    if (d.kind === 'preview-request') {
      this.close(from);
      const stream = this.media();
      if (!stream) return;
      const pc = new RTCPeerConnection(RTC_CONFIG);
      this.peers.set(from, pc);
      for (const t of stream.getVideoTracks()) {
        const sender = pc.addTrack(t, stream);
        const p = sender.getParameters();
        p.encodings = [{ ...(p.encodings?.[0] ?? {}), maxBitrate: 2_500_000, maxFramerate: 30 }];
        (p as RTCRtpSendParameters & { degradationPreference?: string }).degradationPreference = 'maintain-framerate';
        void sender.setParameters(p).catch(() => {});
      }
      pc.onicecandidate = (e) => { if (e.candidate) this.sync.signal(from, { kind: 'ice', candidate: e.candidate.toJSON() }); };
      pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.close(from); };
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.sync.signal(from, { kind: 'offer', sdp: pc.localDescription!.toJSON() });
    } else if (d.kind === 'answer') {
      await this.peers.get(from)?.setRemoteDescription(d.sdp).catch(() => {});
    } else if (d.kind === 'ice') {
      await this.peers.get(from)?.addIceCandidate(d.candidate).catch(() => {});
    } else if (d.kind === 'preview-stop') {
      this.close(from);
    }
  }

  /** The camera changed (other lens, resolution): keep every preview without renegotiating. */
  replaceVideo(track: MediaStreamTrack) {
    for (const pc of this.peers.values()) for (const s of pc.getSenders()) if (s.track?.kind === 'video') void s.replaceTrack(track).catch(() => {});
  }

  get viewers() { return this.peers.size; }
  private close(id: string) { this.peers.get(id)?.close(); this.peers.delete(id); }
  dispose() { this.off(); for (const id of [...this.peers.keys()]) this.close(id); }
}

/** Studio side: receives one camera's live video. Reconnects by itself if the link drops. */
export class CameraPreview {
  private pc: RTCPeerConnection | null = null;
  private off: () => void;
  private retry: number | null = null;
  private stopped = false;

  constructor(private sync: LiveSync, private cameraId: string, private onStream: (s: MediaStream | null, state: string) => void) {
    this.off = sync.onSignal((from, data) => { if (from === cameraId) void this.handle(data as Sig); });
  }

  start() {
    this.stopped = false;
    this.pc?.close();
    const pc = new RTCPeerConnection(RTC_CONFIG);
    this.pc = pc;
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.ontrack = (e) => {
      // As little buffering as possible: this is a monitor, not a broadcast.
      const r = e.receiver as RTCRtpReceiver & { jitterBufferTarget?: number; playoutDelayHint?: number };
      try { r.jitterBufferTarget = 0; } catch { /* not supported */ }
      try { r.playoutDelayHint = 0; } catch { /* not supported */ }
      this.onStream(e.streams[0] ?? new MediaStream([e.track]), pc.connectionState);
    };
    pc.onicecandidate = (e) => { if (e.candidate) this.sync.signal(this.cameraId, { kind: 'ice', candidate: e.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => {
      this.onStream(null, pc.connectionState);
      if ((pc.connectionState === 'failed' || pc.connectionState === 'disconnected') && !this.stopped) this.scheduleRetry();
    };
    if (!this.sync.signal(this.cameraId, { kind: 'preview-request' })) this.scheduleRetry();
  }

  private scheduleRetry() {
    if (this.retry || this.stopped) return;
    this.retry = window.setTimeout(() => { this.retry = null; if (!this.stopped) this.start(); }, 3000);
  }

  private async handle(d: Sig) {
    const pc = this.pc;
    if (!pc || !d) return;
    if (d.kind === 'offer') {
      await pc.setRemoteDescription(d.sdp);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.sync.signal(this.cameraId, { kind: 'answer', sdp: pc.localDescription!.toJSON() });
    } else if (d.kind === 'ice') {
      await pc.addIceCandidate(d.candidate).catch(() => {});
    }
  }

  /** Round-trip stats for the UI (frames decoded, current delay estimate). */
  async stats(): Promise<{ fps: number | null; jitterMs: number | null; height: number | null }> {
    if (!this.pc) return { fps: null, jitterMs: null, height: null };
    const r = await this.pc.getStats();
    let out = { fps: null as number | null, jitterMs: null as number | null, height: null as number | null };
    r.forEach((s: any) => {
      if (s.type === 'inbound-rtp' && s.kind === 'video') {
        out = { fps: s.framesPerSecond ?? null, jitterMs: s.jitterBufferDelay && s.jitterBufferEmittedCount ? Math.round((s.jitterBufferDelay / s.jitterBufferEmittedCount) * 1000) : null, height: s.frameHeight ?? null };
      }
    });
    return out;
  }

  stop() {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.sync.signal(this.cameraId, { kind: 'preview-stop' });
    this.pc?.close();
    this.pc = null;
  }
  dispose() { this.stop(); this.off(); }
}
