import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { z } from 'zod';
import { canEdit } from '@volleyscope/domain';
import { tx } from '../db.js';
import { HttpError, notFound } from '../lib/errors.js';
import { OP_COLS, toOp, type LiveHub } from '../lib/hub.js';
import { MATCH_COLS, MATCH_FROM } from './matches.js';
import { log } from '../lib/activity.js';
import { runtime } from '../config.js';
import { DEFAULT_OVERLAY, type StreamManager } from '../lib/stream.js';
import type { LiveVision } from '../lib/livevision.js';

const SESSION_HOURS = 24;
const id = z.string().uuid();
const pid = z.string().min(1).max(64);
const kind = z.enum(['desktop', 'phone', 'tablet']);
const side = z.enum(['H', 'A']);
const slot = pid.optional();
const lineup = z.object({
  slots: z.object({ 1: slot, 2: slot, 3: slot, 4: slot, 5: slot, 6: slot }),
  liberos: z.array(pid).max(2).default([]),
  setterId: pid.nullish(),
  roles: z.record(pid, z.enum(['S', 'OPP', 'OH1', 'OH2', 'MB1', 'MB2'])).refine((r) => Object.keys(r).length <= 6).nullish(),
  system: z.enum(['5-1', 'custom']).nullish(),
}).nullable();
const unit = z.number().min(0).max(1);
const servePath = z.object({ x1: unit, y1: unit, x2: unit, y2: unit }).strict();
/** An action accepted from the video detection (visionAccept.ts): where it comes from, always traceable. */
const autoSource = z.object({
  source: z.literal('vision'), engine: z.string().min(1).max(40), confidence: z.number().min(0).max(1),
  videoId: z.string().min(1).max(64), ms: z.number().int().min(0).max(86_400_000),
  review: z.enum(['auto', 'confirmada', 'corregida']), batchId: z.string().min(1).max(64),
}).strict();
const extras = z.object({
  startZone: z.number().int().min(1).max(9).nullish(),
  endZone: z.number().int().min(1).max(9).nullish(),
  type: z.string().max(32).nullish(),
  blockers: z.number().int().min(0).max(3).nullish(),
  note: z.string().max(200).nullish(),
  serve: servePath.nullish(),
  attack: servePath.nullish(),
  auto: autoSource.nullish(),
}).strict();
const payload = z.discriminatedUnion('type', [
  z.object({ type: z.literal('set.start'), firstServe: side, lineups: z.object({ H: lineup, A: lineup }), track: z.object({ serve: z.boolean(), attack: z.boolean() }).strict().nullish(), media: z.object({ source: z.enum(['none', 'phone', 'computer']), stream: z.boolean() }).strict().nullish() }),
  z.object({ type: z.literal('action'), side, playerId: pid.nullable(), skill: z.string().max(32), evaluation: z.string().max(32), extras: extras.optional() }),
  z.object({ type: z.literal('point'), side, reason: z.string().max(60).optional() }),
  z.object({ type: z.literal('substitution'), side, outId: pid, inId: pid }),
  z.object({ type: z.literal('libero'), side, direction: z.enum(['in', 'out']), liberoId: pid, playerId: pid }),
  z.object({ type: z.literal('void'), targetId: id }),
  z.object({ type: z.literal('amend'), targetId: id, changes: z.object({ playerId: pid.nullable().optional(), evaluation: z.string().max(32).optional(), extras: extras.optional() }) }),
]);
const opSchema = z.object({
  id,
  deviceId: id,
  deviceSeq: z.number().int().min(0),
  createdAt: z.string().datetime({ offset: true }),
  payload,
});
const opsBody = z.object({ ops: z.array(opSchema).min(1).max(500) });
const matchParam = z.object({ matchId: id });
const joinBody = z.object({
  code: z.string().regex(/^\d{6}$/, 'El código tiene 6 dígitos'),
  secret: z.string().max(100).optional(),
  deviceId: id,
  label: z.string().trim().min(1).max(40),
  kind,
});

interface Principal { orgId: string; userId: string | null; deviceId: string | null; canWrite: boolean }

/** Small in-memory limiter for typed join codes (per IP). */
const attempts = new Map<string, { n: number; reset: number }>();
function rateLimit(key: string, max = 10, windowMs = 10 * 60_000) {
  const now = Date.now();
  const e = attempts.get(key);
  if (!e || e.reset < now) { attempts.set(key, { n: 1, reset: now + windowMs }); return; }
  if (++e.n > max) throw new HttpError(429, 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.');
}

const safeEq = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export default async function liveRoutes(app: FastifyInstance, opts: { hub: LiveHub; streams: StreamManager; liveVision?: LiveVision }) {
  const { hub, streams, liveVision } = opts;

  /** Who is calling: a joined device (bearer token) or a signed-in user (cookie). */
  async function principal(req: FastifyRequest, matchId: string): Promise<Principal> {
    const auth = req.headers.authorization;
    const token = auth?.startsWith('Bearer ') ? auth.slice(7) : (req.query as any)?.token;
    if (token) {
      let p: any;
      try { p = app.jwt.verify(token); } catch { throw new HttpError(401, 'La sesión del dispositivo caducó. Únete de nuevo.'); }
      if (p.typ !== 'device' || p.mid !== matchId) throw new HttpError(403, 'Este dispositivo está unido a otro partido');
      const { rows } = await app.db.query(
        `SELECT d.revoked_at AS d_rev, s.revoked_at AS s_rev, s.expires_at < now() AS expired
         FROM match_devices d JOIN live_sessions s ON s.match_id = d.match_id WHERE d.match_id=$1 AND d.device_id=$2`,
        [matchId, p.did],
      );
      const r = rows[0];
      if (!r || r.d_rev || r.s_rev || r.expired) throw new HttpError(401, 'El organizador cerró el acceso a este partido. Únete de nuevo.');
      return { orgId: p.org, userId: null, deviceId: p.did, canWrite: true };
    }
    let sub: string;
    try { sub = (await req.jwtVerify<{ sub: string }>({ onlyCookie: true })).sub; } catch { throw new HttpError(401, 'Sesión no iniciada'); }
    const { rows } = await app.db.query(
      `SELECT u.id, u.role, u.org_id FROM users u JOIN matches m ON m.org_id = u.org_id WHERE u.id=$1 AND m.id=$2`,
      [sub, matchId],
    );
    if (!rows[0]) throw notFound('Partido');
    return { orgId: rows[0].org_id, userId: rows[0].id, deviceId: null, canWrite: canEdit(rows[0].role) };
  }

  async function requireOrganiser(req: FastifyRequest, matchId: string) {
    const p = await principal(req, matchId);
    if (!p.userId || !p.canWrite) throw new HttpError(403, 'Solo los analistas con sesión iniciada pueden gestionar la sesión en vivo');
    return p;
  }

  async function activeSession(matchId: string) {
    const { rows } = await app.db.query(
      `SELECT join_code AS code, join_secret AS secret, expires_at AS "expiresAt" FROM live_sessions
       WHERE match_id=$1 AND revoked_at IS NULL AND expires_at > now()`,
      [matchId],
    );
    return rows[0] ?? null;
  }

  // ───── Session management (organiser, desktop) ─────
  app.get('/:matchId/session', async (req) => {
    const { matchId } = matchParam.parse(req.params);
    await requireOrganiser(req, matchId);
    const devices = await app.db.query(
      `SELECT device_id AS "deviceId", label, kind, joined_at AS "joinedAt", last_seen_at AS "lastSeenAt"
       FROM match_devices WHERE match_id=$1 AND revoked_at IS NULL ORDER BY joined_at`,
      [matchId],
    );
    const online = new Set(hub.connected(matchId).map((d) => d.deviceId));
    return {
      session: await activeSession(matchId),
      devices: devices.rows.map((d) => ({ ...d, online: online.has(d.deviceId) })),
    };
  });

  app.post('/:matchId/session', async (req, reply) => {
    const { matchId } = matchParam.parse(req.params);
    const p = await requireOrganiser(req, matchId);
    const existing = await activeSession(matchId);
    if (existing) return { session: existing };
    const session = await tx(app.db, async (c) => {
      await c.query('DELETE FROM live_sessions WHERE match_id=$1', [matchId]);
      for (let i = 0; i < 20; i++) {
        const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
        const { rows } = await c.query(
          `INSERT INTO live_sessions(match_id, join_code, join_secret, created_by, expires_at)
           VALUES ($1,$2,$3,$4, now() + make_interval(hours => $5))
           ON CONFLICT (join_code) WHERE revoked_at IS NULL DO NOTHING
           RETURNING join_code AS code, join_secret AS secret, expires_at AS "expiresAt"`,
          [matchId, code, randomBytes(24).toString('base64url'), p.userId, SESSION_HOURS],
        );
        if (rows[0]) return rows[0];
      }
      throw new HttpError(503, 'No se pudo generar un código, inténtalo de nuevo');
    });
    return reply.status(201).send({ session });
  });

  /** Close the session: the code stops working and every joined phone/tablet is disconnected. */
  app.delete('/:matchId/session', async (req) => {
    const { matchId } = matchParam.parse(req.params);
    await requireOrganiser(req, matchId);
    await app.db.query('UPDATE live_sessions SET revoked_at = now() WHERE match_id=$1 AND revoked_at IS NULL', [matchId]);
    await app.db.query('UPDATE match_devices SET revoked_at = now() WHERE match_id=$1 AND revoked_at IS NULL AND kind <> $2', [matchId, 'desktop']);
    hub.kick(matchId);
    return { ok: true };
  });

  app.delete('/:matchId/devices/:deviceId', async (req) => {
    const { matchId, deviceId } = z.object({ matchId: id, deviceId: id }).parse(req.params);
    await requireOrganiser(req, matchId);
    await app.db.query('UPDATE match_devices SET revoked_at = now() WHERE match_id=$1 AND device_id=$2', [matchId, deviceId]);
    hub.kick(matchId, deviceId);
    return { ok: true };
  });

  /** LAN addresses so the desktop can build a QR a phone on the same Wi-Fi can open. */
  app.get('/network', async () => {
    const addrs = Object.values(networkInterfaces()).flat()
      .filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a!.address);
    return { addresses: addrs, publicUrl: process.env.PUBLIC_URL ?? null, httpsPort: runtime.httpsPort };
  });

  // ───── Joining (no account needed: the code/QR is the credential) ─────
  app.post('/join', async (req) => {
    const b = joinBody.parse(req.body);
    if (!b.secret) rateLimit(`join:${req.ip}`);
    const { rows } = await app.db.query(
      `SELECT s.match_id, s.join_secret, s.expires_at, m.org_id FROM live_sessions s JOIN matches m ON m.id = s.match_id
       WHERE s.join_code=$1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
      [b.code],
    );
    const s = rows[0];
    if (!s || (b.secret && !safeEq(b.secret, s.join_secret))) throw new HttpError(404, 'Código no válido o caducado');
    const dev = await app.db.query(
      `INSERT INTO match_devices(match_id, device_id, label, kind) VALUES ($1,$2,$3,$4)
       ON CONFLICT (match_id, device_id) DO UPDATE SET label = EXCLUDED.label, kind = EXCLUDED.kind, last_seen_at = now()
       RETURNING revoked_at`,
      [s.match_id, b.deviceId, b.label, b.kind],
    );
    if (dev.rows[0].revoked_at) throw new HttpError(403, 'El organizador quitó este dispositivo del partido');
    const expiresIn = Math.max(60, Math.floor((new Date(s.expires_at).getTime() - Date.now()) / 1000));
    const token = app.jwt.sign({ typ: 'device', mid: s.match_id, did: b.deviceId, org: s.org_id }, { expiresIn });
    log('info', 'live', `Dispositivo unido: «${b.label}» (${b.kind})`);
    return { token, matchId: s.match_id, expiresAt: s.expires_at };
  });

  // ───── Match data for any participant ─────
  app.get('/:matchId/bootstrap', async (req) => {
    const { matchId } = matchParam.parse(req.params);
    const p = await principal(req, matchId);
    const m = await app.db.query(`SELECT ${MATCH_COLS} FROM ${MATCH_FROM} WHERE m.id=$1 AND m.org_id=$2`, [matchId, p.orgId]);
    const match = m.rows[0];
    if (!match) throw notFound('Partido');
    const dict = await app.db.query('SELECT definition FROM coding_dictionaries WHERE id=$1', [match.dictionaryId]);

    const teamData = async (teamId: string) => {
      // Roster of the match season; without a season, the team's most recent season with a roster.
      const season = match.seasonId ?? (await app.db.query(
        `SELECT r.season_id FROM team_roster r JOIN seasons s ON s.id = r.season_id WHERE r.team_id=$1 ORDER BY s.starts_on DESC LIMIT 1`, [teamId],
      )).rows[0]?.season_id ?? null;
      if (!season) return { roster: [], defaultLineup: null };
      const roster = await app.db.query(
        `SELECT r.player_id AS "playerId", r.jersey_number AS "jerseyNumber", r.position, p.first_name AS "firstName", p.last_name AS "lastName", r.is_captain AS "isCaptain"
         FROM team_roster r JOIN players p ON p.id = r.player_id WHERE r.team_id=$1 AND r.season_id=$2 AND r.is_active ORDER BY r.jersey_number`,
        [teamId, season],
      );
      const slots = await app.db.query('SELECT slot, player_id, role, system FROM team_default_lineups WHERE team_id=$1 AND season_id=$2', [teamId, season]);
      const libs = await app.db.query('SELECT player_id FROM team_default_liberos WHERE team_id=$1 AND season_id=$2', [teamId, season]);
      const defaultLineup = slots.rowCount === 6
        ? {
          slots: Object.fromEntries(slots.rows.map((r) => [r.slot, r.player_id])), liberos: libs.rows.map((r) => r.player_id),
          roles: slots.rows.some((r) => r.role) ? Object.fromEntries(slots.rows.filter((r) => r.role).map((r) => [r.player_id, r.role])) : null,
          system: slots.rows.find((r) => r.system)?.system ?? null,
        }
        : null;
      return { roster: roster.rows, defaultLineup };
    };
    const [home, away] = await Promise.all([teamData(match.homeTeamId), teamData(match.awayTeamId)]);
    return { match, dictionary: dict.rows[0]?.definition, home, away, you: { canWrite: p.canWrite, deviceId: p.deviceId } };
  });

  /** Catch-up read. Includes very recent rows too, so ops committed out of sequence order are never missed. */
  app.get('/:matchId/ops', async (req) => {
    const { matchId } = matchParam.parse(req.params);
    const { after } = z.object({ after: z.coerce.number().int().min(0).default(0) }).parse(req.query);
    await principal(req, matchId);
    const { rows } = await app.db.query(
      `SELECT ${OP_COLS} FROM match_ops WHERE match_id=$1 AND (server_seq > $2 OR received_at > now() - interval '30 seconds') ORDER BY server_seq`,
      [matchId, after],
    );
    return { ops: rows.map(toOp) };
  });

  /**
   * Idempotent ingestion with acknowledgements. Re-sending an op (retry after a lost
   * response, two tabs flushing the same outbox…) returns the original server sequence
   * instead of creating a second event.
   */
  app.post('/:matchId/ops', async (req) => {
    const { matchId } = matchParam.parse(req.params);
    const p = await principal(req, matchId);
    if (!p.canWrite) throw new HttpError(403, 'Tu rol no permite registrar acciones');
    const { ops } = opsBody.parse(req.body);
    if (p.deviceId && ops.some((o) => o.deviceId !== p.deviceId)) throw new HttpError(403, 'Los eventos deben llevar el identificador de este dispositivo');

    const acks: { id: string; serverSeq: number }[] = [];
    const rejected: { id: string; reason: string }[] = [];
    await tx(app.db, async (c) => {
      for (const o of ops) {
        const ins = await c.query(
          `INSERT INTO match_ops(id, match_id, device_id, device_seq, op_type, payload, author_id, client_created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING server_seq`,
          [o.id, matchId, o.deviceId, o.deviceSeq, o.payload.type, JSON.stringify(o.payload), p.userId, o.createdAt],
        );
        if (ins.rows[0]) { acks.push({ id: o.id, serverSeq: ins.rows[0].server_seq }); continue; }
        // Already stored: acknowledge it if it is the same op, otherwise report the clash.
        const ex = await c.query('SELECT match_id, server_seq, id FROM match_ops WHERE id=$1 OR (match_id=$2 AND device_id=$3 AND device_seq=$4)', [o.id, matchId, o.deviceId, o.deviceSeq]);
        const same = ex.rows.find((r) => r.id === o.id && r.match_id === matchId);
        if (same) acks.push({ id: o.id, serverSeq: same.server_seq });
        else rejected.push({ id: o.id, reason: 'Identificador de evento en conflicto' });
      }
      await c.query(`UPDATE matches SET status='live' WHERE id=$1 AND status='scheduled'`, [matchId]);
      if (p.deviceId) await c.query('UPDATE match_devices SET last_seen_at=now() WHERE match_id=$1 AND device_id=$2', [matchId, p.deviceId]);
    });
    return { acks, rejected };
  });

  /** Mark the match finished / reopen it (desktop). */
  // ───── Live streaming (Facebook, YouTube, Instagram, TikTok, Twitch, any RTMP server) ─────
  const overlayPrefs = z.object({
    show: z.boolean(), position: z.enum(['tl', 'tr', 'bl', 'br']), sets: z.boolean(), serve: z.boolean(), title: z.string().trim().max(60),
  }).strict();
  const streamStart = z.object({
    destinations: z.array(z.object({
      name: z.string().trim().min(1).max(40),
      platform: z.enum(['youtube', 'facebook', 'instagram', 'tiktok', 'twitch', 'custom']),
      url: z.string().trim().max(600).regex(/^rtmps?:\/\/[^\s|\[\]'"]+$/, 'Debe empezar por rtmp:// o rtmps:// (sin espacios)'),
    }).strict()).min(1).max(4),
    format: z.enum(['landscape', 'portrait']).default('landscape'),
    quality: z.enum(['720p', '1080p']).default('720p'),
    overlay: overlayPrefs.default(DEFAULT_OVERLAY),
    // Which phone camera goes live (several cameras may be connected).
    cameraId: id.nullish(),
  }).strict();

  app.get('/:matchId/stream', async (req) => {
    const { matchId } = matchParam.parse(req.params);
    await principal(req, matchId);
    return { stream: streams.public(matchId) };
  });
  app.post('/:matchId/stream/start', async (req) => {
    const { matchId } = matchParam.parse(req.params);
    await requireOrganiser(req, matchId);
    const b = streamStart.parse(req.body);
    try { return { stream: await streams.start(matchId, b) }; } catch (e) { throw new HttpError((e as { status?: number }).status ?? 500, (e as Error).message); }
  });
  app.post('/:matchId/stream/stop', async (req) => {
    const { matchId } = matchParam.parse(req.params);
    await requireOrganiser(req, matchId);
    return { stream: streams.stop(matchId) };
  });
  app.put('/:matchId/stream/overlay-settings', async (req) => {
    const { matchId } = matchParam.parse(req.params);
    await requireOrganiser(req, matchId);
    return { stream: streams.setOverlayPrefs(matchId, overlayPrefs.parse(req.body)) };
  });
  /** Scoreboard overlay image (transparent PNG drawn by the browser), sent by the camera or the studio screen. */
  app.put('/:matchId/stream/overlay', { bodyLimit: 4_000_000 }, async (req) => {
    const { matchId } = matchParam.parse(req.params);
    await principal(req, matchId);
    const { png } = z.object({ png: z.string().max(3_900_000) }).parse(req.body);
    const buf = Buffer.from(png, 'base64');
    if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new HttpError(400, 'La imagen del marcador no es un PNG');
    streams.setOverlayImage(matchId, buf);
    return { ok: true };
  });

  // ───── «Visión en vivo»: suggestions from the camera that records the match ─────
  app.get('/:matchId/vision', async (req) => {
    const { matchId } = matchParam.parse(req.params);
    await principal(req, matchId);
    if (!liveVision) return { state: null, chain: null };
    return liveVision.snapshot(matchId);
  });
  app.put('/:matchId/vision', async (req) => {
    const { matchId } = matchParam.parse(req.params);
    await requireOrganiser(req, matchId);
    const b = z.object({ on: z.boolean(), cameraProfileId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).nullish() }).strict().parse(req.body);
    if (!liveVision) throw new HttpError(503, 'La visión en vivo no está disponible en este servidor');
    return { state: await liveVision.arm(matchId, b.on, b.cameraProfileId ?? null) };
  });

  app.post('/:matchId/status', async (req) => {
    const { matchId } = matchParam.parse(req.params);
    await requireOrganiser(req, matchId);
    const { status } = z.object({ status: z.enum(['live', 'finished']) }).parse(req.body);
    await app.db.query('UPDATE matches SET status=$2 WHERE id=$1', [matchId, status]);
    return { ok: true };
  });

  // ───── Realtime channel ─────
  app.get('/:matchId/ws', { websocket: true }, (socket, req) => {
    // Listeners must be attached synchronously: messages sent right after "open"
    // (the client's hello) would otherwise be lost while we authenticate.
    const parsedParams = matchParam.safeParse(req.params);
    const matchId = parsedParams.success ? parsedParams.data.matchId : '';
    let me: { id: string } | null = null;
    const ready = authenticateSocket();
    socket.on('message', async (raw) => {
      const p = await ready;
      if (!p) return;
      try {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'signal') {
          // WebRTC signalling (offer/answer/ICE) between two devices of this match; the server only relays.
          if (me && typeof msg.to === 'string' && /^[0-9a-f-]{36}$/i.test(msg.to) && String(raw).length <= 65536) {
            hub.sendTo(matchId, msg.to, { type: 'signal', from: me.id, data: msg.data ?? null });
          }
          return;
        }
        if (msg.type === 'hello') {
          const after = Number.isFinite(msg.since) ? Number(msg.since) : 0;
          const { rows } = await app.db.query(
            `SELECT ${OP_COLS} FROM match_ops WHERE match_id=$1 AND (server_seq > $2 OR received_at > now() - interval '30 seconds') ORDER BY server_seq`,
            [matchId, after],
          );
          socket.send(JSON.stringify({ type: 'ops', ops: rows.map(toOp), initial: true }));
          socket.send(JSON.stringify({ type: 'presence', devices: hub.connected(matchId) }));
          socket.send(JSON.stringify({ type: 'stream', stream: streams.public(matchId) }));
          if (liveVision) socket.send(JSON.stringify({ type: 'vision', state: liveVision.state(matchId) }));
        }
      } catch (e) {
        req.log.warn({ err: e }, 'bad ws message');
      }
    });

    async function authenticateSocket(): Promise<Principal | null> {
      const q = z.object({ deviceId: id, label: z.string().max(40).default('Device'), kind: kind.default('desktop'), role: z.enum(['scout', 'camera', 'overlay', 'studio']).default('scout') }).safeParse(req.query);
      let p: Principal;
      try {
        if (!q.success || !matchId) throw new HttpError(400, 'Solicitud no válida');
        p = await principal(req, matchId);
      } catch (e) {
        socket.send(JSON.stringify({ type: 'error', status: (e as HttpError).status ?? 401, message: (e as Error).message }));
        socket.close(4001, 'unauthorized');
        return null;
      }
      const device = { id: p.deviceId ?? q.data.deviceId, label: q.data.label, kind: q.data.kind, role: q.data.role };
      me = device;
      if (p.userId) {
        await app.db.query(
          `INSERT INTO match_devices(match_id, device_id, label, kind, user_id) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (match_id, device_id) DO UPDATE SET last_seen_at = now(), label = EXCLUDED.label`,
          [matchId, device.id, device.label, device.kind, p.userId],
        );
      }
      hub.add(matchId, socket, device);
      return p;
    }
  });
}
