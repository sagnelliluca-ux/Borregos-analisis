import pg from 'pg';
import type { WebSocket } from 'ws';
import type { FastifyBaseLogger } from 'fastify';

/** role: what the device does in this match (scout controller, phone camera, OBS overlay, studio screen). */
export interface DeviceInfo { id: string; label: string; kind: 'desktop' | 'phone' | 'tablet'; role?: 'scout' | 'camera' | 'overlay' | 'studio' }
interface Conn { socket: WebSocket; matchId: string; device: DeviceInfo; connectedAt: string; alive: boolean }

export const OP_COLS = `id, device_id AS "deviceId", device_seq AS "deviceSeq", payload, server_seq AS "serverSeq",
  to_char(client_created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt", match_id AS "matchId"`;

/** Shape sent to clients: exactly the domain MatchOp. */
export function toOp(r: any) {
  return { id: r.id, deviceId: r.deviceId, deviceSeq: r.deviceSeq, createdAt: r.createdAt, serverSeq: r.serverSeq, payload: r.payload };
}

/**
 * Realtime fan-out. Postgres NOTIFY (fired by a trigger on every committed op) is the
 * single source of "something changed", so this works across several API instances:
 * whichever instance stored the op, every instance pushes it to its own sockets.
 */
export class LiveHub {
  private conns = new Map<string, Set<Conn>>();
  private listener: pg.Client | null = null;
  private pending = new Map<string, Set<number>>();
  private flushTimer: NodeJS.Timeout | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(private pool: pg.Pool, private connectionString: string | null, private log: FastifyBaseLogger) {}

  async start() {
    this.heartbeat = setInterval(() => this.ping(), 15000);
    if (this.connectionString) await this.listen();
  }

  private async listen() {
    const client = new pg.Client({ connectionString: this.connectionString! });
    client.on('notification', (msg) => {
      try {
        const { m, s } = JSON.parse(msg.payload ?? '{}');
        if (!this.conns.has(m)) return;
        if (!this.pending.has(m)) this.pending.set(m, new Set());
        this.pending.get(m)!.add(Number(s));
        this.flushTimer ??= setTimeout(() => this.flush(), 5);
      } catch (e) {
        this.log.warn({ err: e }, 'bad match_ops notification');
      }
    });
    const reconnect = () => {
      if (this.stopped || this.listener !== client) return;
      this.listener = null;
      this.log.warn('realtime listener lost, reconnecting');
      // Clients may have missed ops while we were deaf: ask them to resync.
      this.broadcastAll({ type: 'resync' });
      setTimeout(() => this.listen().catch((e) => this.log.error(e)), 1000);
    };
    client.on('error', reconnect);
    client.on('end', reconnect);
    await client.connect();
    await client.query('LISTEN match_ops');
    this.listener = client;
  }

  private async flush() {
    this.flushTimer = null;
    const batch = [...this.pending.entries()];
    this.pending.clear();
    for (const [matchId, seqs] of batch) {
      const { rows } = await this.pool.query(`SELECT ${OP_COLS} FROM match_ops WHERE server_seq = ANY($1::bigint[]) ORDER BY server_seq`, [[...seqs]]);
      this.send(matchId, { type: 'ops', ops: rows.map(toOp) });
    }
  }

  add(matchId: string, socket: WebSocket, device: DeviceInfo) {
    const conn: Conn = { socket, matchId, device, connectedAt: new Date().toISOString(), alive: true };
    if (!this.conns.has(matchId)) this.conns.set(matchId, new Set());
    this.conns.get(matchId)!.add(conn);
    socket.on('pong', () => { conn.alive = true; });
    socket.on('close', () => {
      this.conns.get(matchId)?.delete(conn);
      if (this.conns.get(matchId)?.size === 0) this.conns.delete(matchId);
      this.broadcastPresence(matchId);
    });
    this.broadcastPresence(matchId);
    return conn;
  }

  connected(matchId: string) {
    const seen = new Map<string, { deviceId: string; label: string; kind: string; role: string; connectedAt: string }>();
    for (const c of this.conns.get(matchId) ?? []) seen.set(c.device.id, { deviceId: c.device.id, label: c.device.label, kind: c.device.kind, role: c.device.role ?? 'scout', connectedAt: c.connectedAt });
    return [...seen.values()];
  }

  /** Every open connection, for the System Control Center. */
  allDevices() {
    const out: { matchId: string; deviceId: string; label: string; kind: string; connectedAt: string; matchName: null }[] = [];
    for (const [matchId, set] of this.conns) for (const c of set) out.push({ matchId, deviceId: c.device.id, label: c.device.label, kind: c.device.kind, connectedAt: c.connectedAt, matchName: null });
    return out;
  }

  broadcastPresence(matchId: string) {
    this.send(matchId, { type: 'presence', devices: this.connected(matchId) });
  }

  /** Disconnect devices (all of a match, or one) after access was revoked. */
  kick(matchId: string, deviceId?: string) {
    for (const c of this.conns.get(matchId) ?? []) {
      if (!deviceId || c.device.id === deviceId) {
        if (c.device.kind === 'desktop' && !deviceId) continue; // organiser screens stay connected
        c.socket.send(JSON.stringify({ type: 'revoked' }));
        c.socket.close(4003, 'revoked');
      }
    }
  }

  send(matchId: string, msg: unknown) {
    const data = JSON.stringify(msg);
    for (const c of this.conns.get(matchId) ?? []) if (c.socket.readyState === 1) c.socket.send(data);
  }

  /** Message for one device of the match (all its open connections), e.g. WebRTC signalling. */
  sendTo(matchId: string, deviceId: string, msg: unknown) {
    const data = JSON.stringify(msg);
    for (const c of this.conns.get(matchId) ?? []) if (c.device.id === deviceId && c.socket.readyState === 1) c.socket.send(data);
  }

  private broadcastAll(msg: unknown) {
    for (const id of this.conns.keys()) this.send(id, msg);
  }

  private ping() {
    for (const set of this.conns.values()) {
      for (const c of set) {
        if (!c.alive) { c.socket.terminate(); continue; }
        c.alive = false;
        c.socket.ping();
      }
    }
  }

  async stop() {
    this.stopped = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.flushTimer) clearTimeout(this.flushTimer);
    for (const set of this.conns.values()) for (const c of set) c.socket.close(1001, 'server shutting down');
    const l = this.listener;
    this.listener = null;
    await l?.end().catch(() => {});
  }
}
