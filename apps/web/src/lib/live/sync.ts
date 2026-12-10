import { applyLiveEvents, liveGap, type LiveChain, type LiveEvent, type LiveStatus, type MatchOp, type OpPayload } from '@volleyscope/domain';
import { deviceId as getDeviceId, deviceKind, defaultDeviceLabel, uuid } from './device';
import { localStore, type StoredOp } from './store';
import { serverNow, syncClock } from '../clock';

export type SyncStatus = 'connecting' | 'connected' | 'syncing' | 'pending' | 'offline' | 'revoked';

export type DeviceRole = 'scout' | 'camera' | 'overlay' | 'studio';
export interface PresenceDevice { deviceId: string; label: string; kind: string; role?: DeviceRole; connectedAt: string }

/** Live stream state pushed by the server (no stream keys). */
export interface StreamOverlayPrefs { show: boolean; position: 'tl' | 'tr' | 'bl' | 'br'; sets: boolean; serve: boolean; title: string }
export interface StreamState {
  status: 'idle' | 'waiting' | 'starting' | 'live' | 'error' | 'ended';
  overlay: StreamOverlayPrefs;
  videoId: string | null;
  startedAt: number | null;
  error: string | null;
  format: 'landscape' | 'portrait';
  quality: '720p' | '1080p';
  stats: { kbps: number | null; fps: number | null; speed: number | null; seconds: number };
  destinations: { name: string; platform: string; target: string; failed: boolean }[];
  /** The phone camera that goes live (null = any). */
  cameraId: string | null;
}
export type SignalHandler = (from: string, data: any) => void;

/** «Visión en vivo» as the server reports it (whether it is on for the match, and its session). */
export interface VisionLiveState { armed: boolean; cameraProfileId: string | null; videoId: string | null; status: LiveStatus | null; error: string | null }
export interface VisionLive { state: VisionLiveState; chain: LiveChain | null }

export interface SyncSnapshot {
  ops: StoredOp[];
  status: SyncStatus;
  pendingCount: number;
  presence: PresenceDevice[];
  lastError: string | null;
  loaded: boolean;
  stream: StreamState | null;
  vision: VisionLive | null;
}

const BATCH = 100;

/**
 * Bidirectional sync for one match on one device.
 *
 *  record() ──► IndexedDB outbox ──► POST /ops (idempotent) ──► ack { id, serverSeq }
 *                                                           │
 *  other devices ◄── WebSocket push ◄── Postgres NOTIFY ◄───┘
 *
 * The UI state is always replay(confirmed ops by serverSeq, then local pending ops),
 * so a recorded action is visible instantly and stays visible offline.
 */
export class LiveSync {
  readonly deviceId = getDeviceId();
  private ops = new Map<string, StoredOp>();
  private ws: WebSocket | null = null;
  private wsOpen = false;
  private wsFailures = 0;
  private flushing = false;
  private retryTimer: number | null = null;
  private wsTimer: number | null = null;
  private backoff = 1000;
  private wsBackoff = 1000;
  private closed = false;
  private revoked = false;
  private lastPostFailed = false;
  private presence: PresenceDevice[] = [];
  private stream: StreamState | null = null;
  private vision: VisionLive | null = null;
  private visionFetching = false;
  private signalHandlers = new Set<SignalHandler>();
  private lastError: string | null = null;
  private loaded = false;
  private listeners = new Set<(s: SyncSnapshot) => void>();
  private snapshot: SyncSnapshot;

  constructor(readonly matchId: string, private token: string | null, private label = defaultDeviceLabel(), private role: DeviceRole = 'scout') {
    this.snapshot = this.build();
  }

  async start() {
    for (const o of await localStore.opsFor(this.matchId)) this.ops.set(o.id, o);
    this.loaded = true;
    this.emit();
    void syncClock();
    window.addEventListener('online', this.onOnline);
    window.addEventListener('offline', this.onOffline);
    this.connect();
    void this.flush();
  }

  stop() {
    this.closed = true;
    window.removeEventListener('online', this.onOnline);
    window.removeEventListener('offline', this.onOffline);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.wsTimer) clearTimeout(this.wsTimer);
    this.ws?.close();
  }

  /** Peer-to-peer message (WebRTC offer/answer/ICE, camera commands) to one device of this match, via the server. */
  signal(to: string, data: unknown): boolean {
    if (!this.ws || !this.wsOpen) return false;
    this.ws.send(JSON.stringify({ type: 'signal', to, data }));
    return true;
  }
  onSignal(fn: SignalHandler): () => void { this.signalHandlers.add(fn); return () => this.signalHandlers.delete(fn); }
  get connected() { return this.wsOpen; }

  subscribe(fn: (s: SyncSnapshot) => void): () => void {
    this.listeners.add(fn);
    fn(this.snapshot);
    return () => this.listeners.delete(fn);
  }

  getSnapshot = () => this.snapshot;

  /** Record a new operation: persisted locally first, then sent. Returns the op id. */
  async record(payload: OpPayload): Promise<string> {
    const op: StoredOp = {
      id: uuid(), deviceId: this.deviceId, deviceSeq: await localStore.nextSeq(this.deviceId),
      // Stamped in server time so events from every device share one timeline with the video.
      createdAt: new Date(serverNow()).toISOString(), serverSeq: null, payload, matchId: this.matchId, status: 'pending',
    };
    await localStore.put(op);
    this.ops.set(op.id, op);
    this.emit();
    void this.flush();
    return op.id;
  }

  // ───── Outbox ─────
  private async flush() {
    if (this.flushing || this.closed || this.revoked) return;
    const pending = [...this.ops.values()].filter((o) => o.status === 'pending').sort((a, b) => a.deviceSeq - b.deviceSeq);
    if (!pending.length) return;
    this.flushing = true;
    this.emit();
    try {
      const batch = pending.slice(0, BATCH).map(({ matchId: _m, status: _s, rejectReason: _r, serverSeq: _q, ...op }) => op);
      const res = await fetch(`/api/live/${this.matchId}/ops`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) },
        body: JSON.stringify({ ops: batch }),
      });
      if (res.status === 401 || res.status === 403) {
        const body = await res.json().catch(() => ({}));
        this.lastError = body.error ?? 'Acceso denegado';
        if (res.status === 401) this.revoked = true;
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { acks, rejected } = (await res.json()) as { acks: { id: string; serverSeq: number }[]; rejected: { id: string; reason: string }[] };
      const changed: StoredOp[] = [];
      for (const a of acks) {
        const o = this.ops.get(a.id);
        if (o) { o.status = 'confirmed'; o.serverSeq = a.serverSeq; changed.push(o); }
      }
      for (const r of rejected) {
        const o = this.ops.get(r.id);
        if (o) { o.status = 'rejected'; o.rejectReason = r.reason; changed.push(o); }
      }
      await localStore.putMany(changed);
      this.lastPostFailed = false;
      this.lastError = null;
      this.backoff = 1000;
    } catch {
      // Network failure: keep the ops in the outbox and retry with backoff.
      this.lastPostFailed = true;
      this.scheduleRetry();
    } finally {
      this.flushing = false;
      this.emit();
    }
    if (!this.lastPostFailed && [...this.ops.values()].some((o) => o.status === 'pending')) void this.flush();
  }

  private scheduleRetry() {
    if (this.retryTimer || this.closed) return;
    this.retryTimer = window.setTimeout(() => { this.retryTimer = null; void this.flush(); }, this.backoff);
    this.backoff = Math.min(this.backoff * 2, 15000);
  }

  // ───── Realtime channel ─────
  private connect() {
    if (this.closed || this.revoked) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const q = new URLSearchParams({ deviceId: this.deviceId, label: this.label, kind: deviceKind(), role: this.role });
    if (this.token) q.set('token', this.token);
    const ws = new WebSocket(`${proto}://${location.host}/api/live/${this.matchId}/ws?${q}`);
    this.ws = ws;
    ws.onopen = () => {
      this.wsOpen = true;
      this.wsFailures = 0;
      this.wsBackoff = 1000;
      ws.send(JSON.stringify({ type: 'hello', since: this.maxServerSeq() }));
      void this.flush();
      this.emit();
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'ops') void this.merge(msg.ops as MatchOp[]);
      else if (msg.type === 'presence') { this.presence = msg.devices; this.emit(); }
      else if (msg.type === 'stream') { this.stream = msg.stream; this.emit(); }
      else if (msg.type === 'vision') this.onVision(msg.state as VisionLiveState, msg.videoId ?? null, (msg.events ?? []) as LiveEvent[]);
      else if (msg.type === 'signal') { for (const h of this.signalHandlers) h(msg.from, msg.data); }
      else if (msg.type === 'resync') ws.send(JSON.stringify({ type: 'hello', since: this.maxServerSeq() }));
      else if (msg.type === 'revoked' || (msg.type === 'error' && msg.status === 401)) {
        this.revoked = true;
        this.lastError = msg.message ?? 'El organizador cerró el acceso a este partido';
        this.emit();
      } else if (msg.type === 'error') {
        this.lastError = msg.message;
        this.emit();
      }
    };
    ws.onclose = () => {
      this.wsOpen = false;
      this.wsFailures++;
      this.ws = null;
      this.emit();
      if (this.closed || this.revoked) return;
      this.wsTimer = window.setTimeout(() => this.connect(), this.wsBackoff);
      this.wsBackoff = Math.min(this.wsBackoff * 2, 10000);
    };
  }

  /** Live vision: new events go onto the chain; a new recording or missed events → the whole chain again. */
  private onVision(state: VisionLiveState, videoId: string | null, events: LiveEvent[]) {
    const chain = this.vision?.chain ?? null;
    this.vision = { state, chain };
    const vid = videoId ?? state.videoId;
    if (vid && (!chain || chain.videoId !== vid || liveGap(chain, events))) void this.fetchVision();
    else if (chain && events.length) this.vision = { state, chain: applyLiveEvents(chain, events) };
    this.emit();
  }

  /** Everything live vision found so far (joining late, after missing events, or a new recording). */
  async fetchVision() {
    if (this.visionFetching) return;
    this.visionFetching = true;
    try {
      const res = await fetch(`/api/live/${this.matchId}/vision`, { credentials: 'same-origin', headers: this.token ? { authorization: `Bearer ${this.token}` } : undefined });
      if (!res.ok) return;
      const body = await res.json() as { state: VisionLiveState | null; chain: LiveChain | null };
      if (body.state) this.vision = { state: body.state, chain: body.chain };
      this.emit();
    } catch { /* offline: the next event tries again */ } finally { this.visionFetching = false; }
  }

  /** Merge ops pushed by the server (own echoes are deduplicated by id). */
  private async merge(incoming: MatchOp[]) {
    const changed: StoredOp[] = [];
    for (const op of incoming) {
      const cur = this.ops.get(op.id);
      if (cur?.status === 'confirmed' && cur.serverSeq === op.serverSeq) continue;
      const stored: StoredOp = { ...op, matchId: this.matchId, status: 'confirmed' };
      this.ops.set(op.id, stored);
      changed.push(stored);
    }
    if (changed.length) {
      await localStore.putMany(changed);
      this.emit();
    }
  }

  private maxServerSeq() {
    let m = 0;
    for (const o of this.ops.values()) if (o.serverSeq && o.serverSeq > m) m = o.serverSeq;
    return m;
  }

  private onOnline = () => {
    this.backoff = 1000;
    if (!this.ws) { if (this.wsTimer) clearTimeout(this.wsTimer); this.connect(); }
    void this.flush();
  };
  private onOffline = () => this.emit();

  private build(): SyncSnapshot {
    const ops = [...this.ops.values()];
    const pendingCount = ops.filter((o) => o.status === 'pending').length;
    let status: SyncStatus;
    if (this.revoked) status = 'revoked';
    else if (this.flushing) status = 'syncing';
    else if (!navigator.onLine || (!this.wsOpen && this.lastPostFailed)) status = 'offline';
    else if (pendingCount > 0) status = 'pending';
    else if (!this.wsOpen) status = this.wsFailures > 0 ? 'offline' : 'connecting';
    else status = 'connected';
    return { ops, status, pendingCount, presence: this.presence, lastError: this.lastError, loaded: this.loaded, stream: this.stream, vision: this.vision };
  }

  private emit() {
    this.snapshot = this.build();
    for (const l of this.listeners) l(this.snapshot);
  }
}
