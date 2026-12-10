import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { canEdit } from '@volleyscope/domain';
import { HttpError, notFound } from '../lib/errors.js';
import { log } from '../lib/activity.js';
import { enqueue, exportCompilation, ffmpegVersion, probe, remuxRecording } from '../lib/media.js';
import { MATCH_COLS, MATCH_FROM } from './matches.js';
import type { StreamManager } from '../lib/stream.js';
import type { LiveVision } from '../lib/livevision.js';

const id = z.string().uuid();
const idParam = z.object({ id });
const CHUNK_MAX = 32 * 1024 * 1024;

interface Who { orgId: string; userId: string | null; canWrite: boolean; deviceMatchId: string | null }

const VIDEO_COLS = `v.id, v.match_id AS "matchId", v.label, v.source, v.url, v.file_name AS "fileName", v.mime,
  v.size_bytes AS "sizeBytes", v.status, v.duration_ms AS "durationMs", v.origin_ms AS "originMs", v.offset_ms AS "offsetMs",
  v.created_at AS "createdAt",
  COALESCE((SELECT json_agg(json_build_object('opId', sp.op_id, 'mediaMs', sp.video_ms) ORDER BY sp.video_ms) FROM video_sync_points sp WHERE sp.video_id = v.id), '[]') AS "syncPoints"`;
const CLIP_COLS = `c.id, c.video_id AS "videoId", c.match_id AS "matchId", c.action_ref AS "opId", c.start_ms AS "startMs", c.end_ms AS "endMs",
  c.title, c.player_id AS "playerId", c.skill, c.tags, c.notes, c.created_at AS "createdAt"`;

const playlistItem = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('action'), matchId: id, opId: id }),
  z.object({ kind: z.literal('clip'), clipId: id }),
]);
const playlistSettings = z.object({
  gapMs: z.number().int().min(0).max(10_000).optional(),
  loop: z.boolean().optional(),
  speed: z.number().min(0.25).max(4).optional(),
}).strict();
const timingSchema = z.object({
  delayMs: z.record(z.string().max(32), z.number().int().min(0).max(20_000)).optional(),
  defaultDelayMs: z.number().int().min(0).max(20_000).optional(),
  preRollMs: z.record(z.string().max(32), z.number().int().min(0).max(30_000)).optional(),
  postRollMs: z.record(z.string().max(32), z.number().int().min(0).max(30_000)).optional(),
  defaultPreRollMs: z.number().int().min(0).max(30_000).optional(),
  defaultPostRollMs: z.number().int().min(0).max(30_000).optional(),
}).strict();

export default async function videoRoutes(app: FastifyInstance, opts: { dataDir: string; streams?: StreamManager; liveVision?: LiveVision }) {
  const videoDir = path.join(opts.dataDir, 'videos');
  const exportDir = path.join(opts.dataDir, 'exports');
  await fs.mkdir(videoDir, { recursive: true });
  await fs.mkdir(exportDir, { recursive: true });
  const fileOf = (videoId: string) => path.join(videoDir, `${videoId}.bin`);

  // Raw chunks for uploads (the JSON-only guard exempts exactly this content type on this route).
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: CHUNK_MAX }, (_req, body, done) => done(null, body));

  /** Signed-in staff (cookie) or a phone/iPad joined to one match (bearer or ?token=). */
  async function who(req: FastifyRequest): Promise<Who> {
    const auth = req.headers.authorization;
    const token = auth?.startsWith('Bearer ') ? auth.slice(7) : (req.query as Record<string, string> | undefined)?.token;
    if (token) {
      let p: any;
      try { p = app.jwt.verify(token); } catch { throw new HttpError(401, 'La sesión del dispositivo caducó. Únete de nuevo.'); }
      if (p.typ !== 'device') throw new HttpError(401, 'Sesión no iniciada');
      const { rows } = await app.db.query(
        `SELECT d.revoked_at AS d_rev, s.revoked_at AS s_rev, s.expires_at < now() AS expired FROM match_devices d
         JOIN live_sessions s ON s.match_id = d.match_id WHERE d.match_id=$1 AND d.device_id=$2`, [p.mid, p.did]);
      const r = rows[0];
      if (!r || r.d_rev || r.s_rev || r.expired) throw new HttpError(401, 'El organizador cerró el acceso a este partido. Únete de nuevo.');
      return { orgId: p.org, userId: null, canWrite: false, deviceMatchId: p.mid };
    }
    let sub: string;
    try { sub = (await req.jwtVerify<{ sub: string }>({ onlyCookie: true })).sub; } catch { throw new HttpError(401, 'Sesión no iniciada'); }
    const { rows } = await app.db.query('SELECT id, org_id, role FROM users WHERE id=$1', [sub]);
    if (!rows[0]) throw new HttpError(401, 'Sesión no iniciada');
    return { orgId: rows[0].org_id, userId: rows[0].id, canWrite: canEdit(rows[0].role), deviceMatchId: null };
  }
  const staff = async (req: FastifyRequest, write = false) => {
    const w = await who(req);
    if (!w.userId) throw new HttpError(403, 'Solo el cuerpo técnico puede hacer esto');
    if (write && !w.canWrite) throw new HttpError(403, 'Tu rol no permite editar');
    return w;
  };
  /**
   * Staff editor, or a phone joined to the match acting as its camera: a device may only create and upload
   * live recordings of its own match (checked by the caller against the video).
   */
  const recorder = async (req: FastifyRequest) => {
    const w = await who(req);
    if (w.userId && !w.canWrite) throw new HttpError(403, 'Tu rol no permite editar');
    return w;
  };
  const deviceRecordingOnly = (w: Who, v: { source: string }) => {
    if (!w.userId && v.source !== 'recording') throw new HttpError(403, 'Este dispositivo solo puede subir su grabación');
  };
  const canSeeMatch = (w: Who, matchId: string | null) => !w.deviceMatchId || w.deviceMatchId === matchId;

  async function video(w: Who, videoId: string) {
    const { rows } = await app.db.query(`SELECT ${VIDEO_COLS}, v.org_id FROM videos v WHERE v.id=$1`, [videoId]);
    const v = rows[0];
    if (!v || v.org_id !== w.orgId || !canSeeMatch(w, v.matchId)) throw notFound('Video');
    delete v.org_id;
    return v;
  }
  async function assertMatch(orgId: string, matchId: string) {
    const r = await app.db.query('SELECT 1 FROM matches WHERE id=$1 AND org_id=$2', [matchId, orgId]);
    if (!r.rowCount) throw notFound('Partido');
  }

  app.get('/time', async () => ({ now: Date.now() }));

  // ───────────── Videos ─────────────
  app.get('/videos', async (req) => {
    const w = await who(req);
    const q = z.object({ matchId: id.optional() }).parse(req.query);
    const matchId = w.deviceMatchId ?? q.matchId ?? null;
    const { rows } = await app.db.query(
      `SELECT ${VIDEO_COLS}, m.scheduled_at AS "matchDate", m.competition, m.season_id AS "seasonId",
              h.name AS "homeName", a.name AS "awayName", h.short_name AS "homeShort", a.short_name AS "awayShort"
       FROM videos v JOIN matches m ON m.id = v.match_id JOIN teams h ON h.id = m.home_team_id JOIN teams a ON a.id = m.away_team_id
       WHERE v.org_id = $1 AND ($2::uuid IS NULL OR v.match_id = $2) ORDER BY m.scheduled_at DESC, v.created_at`,
      [w.orgId, matchId]);
    return { videos: rows };
  });

  app.post('/videos', async (req, reply) => {
    const w = await recorder(req);
    const b = z.object({
      matchId: id, label: z.string().trim().min(1).max(80).default('Video principal'),
      source: z.enum(['upload', 'recording', 'url']), fileName: z.string().trim().min(1).max(255).optional(),
      mime: z.string().max(100).optional(), url: z.string().url().max(2000).optional(), originMs: z.number().int().positive().optional(),
      // Phone camera: this recording part is also streamed live (when a stream is armed for the match).
      stream: z.boolean().optional(), hasAudio: z.boolean().optional(),
    }).parse(req.body);
    if (!w.userId && (b.source !== 'recording' || b.matchId !== w.deviceMatchId)) throw new HttpError(403, 'Este dispositivo solo puede grabar su partido');
    await assertMatch(w.orgId, b.matchId);
    if (b.source === 'url' && !b.url) throw new HttpError(400, 'Falta la dirección del video');
    const { rows } = await app.db.query(
      `INSERT INTO videos(org_id, match_id, label, source, url, file_name, mime, status, origin_ms, created_by, storage_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL) RETURNING id`,
      [w.orgId, b.matchId, b.label, b.source, b.url ?? null, b.fileName ?? (b.source === 'url' ? b.url : `${b.label}.webm`), b.mime ?? null,
       b.source === 'url' ? 'ready' : 'uploading', b.originMs ?? null, w.userId]);
    const vid = rows[0].id;
    if (b.source !== 'url') {
      await fs.writeFile(fileOf(vid), Buffer.alloc(0));
      await app.db.query('UPDATE videos SET storage_key=$2 WHERE id=$1', [vid, `${vid}.bin`]);
    }
    log('info', 'video', `Video añadido: «${b.label}» (${b.source})`);
    // A camera recording a match with «Visión en vivo» on: the vision session follows this recording.
    if (b.source === 'recording') void opts.liveVision?.recordingStarted(b.matchId, vid);
    const streaming = b.stream && b.source === 'recording' ? (await opts.streams?.attach(b.matchId, vid, { mime: b.mime ?? 'video/webm', hasAudio: b.hasAudio ?? true })) ?? false : false;
    return reply.status(201).send({ video: await video(w, vid), streaming });
  });

  /** Resumable chunked upload: each chunk says where it starts; a mismatch returns the size to resume from. */
  app.put('/videos/:id/content', async (req) => {
    const w = await recorder(req);
    const { id: vid } = idParam.parse(req.params);
    const { offset } = z.object({ offset: z.coerce.number().int().min(0) }).parse(req.query);
    const v = await video(w, vid);
    deviceRecordingOnly(w, v);
    if (v.source === 'url') throw new HttpError(400, 'Este video es una dirección externa');
    if (v.status !== 'uploading') throw new HttpError(409, 'El video ya está cerrado');
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length === 0) throw new HttpError(400, 'Bloque vacío');
    const file = fileOf(vid);
    const size = (await fs.stat(file)).size;
    if (offset !== size) throw new HttpError(409, 'Posición de bloque incorrecta', { sizeBytes: size });
    await fs.appendFile(file, body);
    opts.streams?.feed(vid, body);
    const sizeBytes = size + body.length;
    await app.db.query('UPDATE videos SET size_bytes=$2 WHERE id=$1', [vid, sizeBytes]);
    return { sizeBytes };
  });

  app.post('/videos/:id/finalize', async (req) => {
    const w = await recorder(req);
    const { id: vid } = idParam.parse(req.params);
    const b = z.object({ durationMs: z.number().int().min(0).optional() }).parse(req.body ?? {});
    const v = await video(w, vid);
    deviceRecordingOnly(w, v);
    opts.streams?.videoEnded(vid);
    // Before the remux rewrites the file: the live vision session takes what is left of it.
    await opts.liveVision?.recordingEnded(vid);
    if (v.source === 'url') return { video: v };
    const file = fileOf(vid);
    if ((await fs.stat(file)).size === 0) throw new HttpError(400, 'El video está vacío');
    await app.db.query(`UPDATE videos SET status='processing' WHERE id=$1`, [vid]);
    let durationMs = b.durationMs ?? null;
    if (await ffmpegVersion()) {
      if (v.source === 'recording') await remuxRecording(file);
      const p = await probe(file);
      durationMs = p.durationMs ?? durationMs;
    }
    await app.db.query(`UPDATE videos SET status='ready', duration_ms=$2, size_bytes=$3 WHERE id=$1`, [vid, durationMs, (await fs.stat(file)).size]);
    log('info', 'video', `Video listo: «${v.label}»${durationMs ? ` (${Math.round(durationMs / 1000)} s)` : ''}`);
    return { video: await video(w, vid) };
  });

  app.patch('/videos/:id', async (req) => {
    const w = await recorder(req);
    const { id: vid } = idParam.parse(req.params);
    const b = z.object({
      label: z.string().trim().min(1).max(80).optional(), originMs: z.number().int().positive().nullable().optional(),
      offsetMs: z.number().int().min(-3_600_000).max(3_600_000).optional(), durationMs: z.number().int().min(0).optional(),
    }).parse(req.body);
    deviceRecordingOnly(w, await video(w, vid));
    if (!w.userId) { b.label = undefined; b.offsetMs = undefined; } // a camera only sets its own start time
    await app.db.query(
      `UPDATE videos SET label=COALESCE($2,label), offset_ms=COALESCE($3,offset_ms), duration_ms=COALESCE($4,duration_ms),
         origin_ms = CASE WHEN $5 THEN $6::bigint ELSE origin_ms END WHERE id=$1`,
      [vid, b.label ?? null, b.offsetMs ?? null, b.durationMs ?? null, b.originMs !== undefined, b.originMs ?? null]);
    return { video: await video(w, vid) };
  });

  app.delete('/videos/:id', async (req) => {
    const w = await staff(req, true);
    const { id: vid } = idParam.parse(req.params);
    const v = await video(w, vid);
    await app.db.query('DELETE FROM videos WHERE id=$1', [vid]);
    await fs.rm(fileOf(vid), { force: true });
    // Its vision results (detections, calibration) live next to it.
    await fs.rm(path.join(videoDir, `${vid}.vision`), { recursive: true, force: true });
    log('info', 'video', `Video eliminado: «${v.label}» (los eventos del partido no cambian)`);
    return { ok: true };
  });

  /** HTTP Range streaming: the player only downloads what it shows, so long matches never load into memory. */
  app.get('/videos/:id/stream', async (req, reply) => {
    const w = await who(req);
    const { id: vid } = idParam.parse(req.params);
    const v = await video(w, vid);
    if (v.source === 'url') return reply.redirect(v.url);
    return sendRange(req, reply, fileOf(vid), v.mime || 'video/mp4');
  });

  // ───────────── Synchronization points ─────────────
  app.put('/videos/:id/sync/:opId', async (req) => {
    const w = await staff(req, true);
    const { id: vid, opId } = z.object({ id, opId: id }).parse(req.params);
    const { mediaMs } = z.object({ mediaMs: z.number().int().min(0) }).parse(req.body);
    const v = await video(w, vid);
    const ok = await app.db.query('SELECT 1 FROM match_ops WHERE id=$1 AND match_id=$2', [opId, v.matchId]);
    if (!ok.rowCount) throw new HttpError(400, 'El evento no pertenece al partido de este video');
    await app.db.query(`INSERT INTO video_sync_points(video_id, op_id, video_ms) VALUES ($1,$2,$3)
      ON CONFLICT (video_id, op_id) DO UPDATE SET video_ms = EXCLUDED.video_ms`, [vid, opId, mediaMs]);
    return { video: await video(w, vid) };
  });
  app.delete('/videos/:id/sync/:opId', async (req) => {
    const w = await staff(req, true);
    const { id: vid, opId } = z.object({ id, opId: id }).parse(req.params);
    await video(w, vid);
    await app.db.query('DELETE FROM video_sync_points WHERE video_id=$1 AND op_id=$2', [vid, opId]);
    return { video: await video(w, vid) };
  });

  // ───────────── Analysis data (events + videos + players) ─────────────
  app.get('/analysis/data', async (req) => {
    const w = await who(req);
    const q = z.object({ matchIds: z.string().max(4000).optional(), seasonId: id.optional() }).parse(req.query);
    let ids = q.matchIds ? q.matchIds.split(',').filter(Boolean) : [];
    if (ids.some((x) => !id.safeParse(x).success)) throw new HttpError(400, 'Identificador no válido');
    if (w.deviceMatchId) ids = [w.deviceMatchId];
    const { rows: matches } = await app.db.query(
      `SELECT ${MATCH_COLS}, d.definition AS dictionary FROM ${MATCH_FROM} LEFT JOIN coding_dictionaries d ON d.id = m.dictionary_id
       WHERE m.org_id=$1 AND (cardinality($2::uuid[]) = 0 OR m.id = ANY($2::uuid[])) AND ($3::uuid IS NULL OR m.season_id = $3)
       AND (cardinality($2::uuid[]) > 0 OR m.status IN ('live','finished'))
       ORDER BY m.scheduled_at DESC LIMIT 100`, [w.orgId, ids, q.seasonId ?? null]);
    const out = [];
    for (const m of matches) {
      const ops = (await app.db.query(
        `SELECT id, device_id AS "deviceId", device_seq AS "deviceSeq", payload, server_seq AS "serverSeq", client_created_at AS "createdAt"
         FROM match_ops WHERE match_id=$1 ORDER BY server_seq`, [m.id])).rows.map((o) => ({ ...o, createdAt: new Date(o.createdAt).toISOString() }));
      const videos = (await app.db.query(`SELECT ${VIDEO_COLS} FROM videos v WHERE v.match_id=$1 AND v.status='ready' ORDER BY v.created_at`, [m.id])).rows;
      const players = (await app.db.query(
        `SELECT p.id AS "playerId", p.first_name AS "firstName", p.last_name AS "lastName", p.primary_position AS position,
           (SELECT r.jersey_number FROM team_roster r WHERE r.player_id = p.id AND r.team_id IN ($2,$3) AND ($4::uuid IS NULL OR r.season_id = $4)
            ORDER BY r.is_active DESC LIMIT 1) AS "jerseyNumber",
           (SELECT r.team_id FROM team_roster r WHERE r.player_id = p.id AND r.team_id IN ($2,$3) ORDER BY r.is_active DESC LIMIT 1) AS "teamId"
         FROM players p WHERE p.org_id=$1 AND EXISTS (SELECT 1 FROM team_roster r WHERE r.player_id = p.id AND r.team_id IN ($2,$3))`,
        [w.orgId, m.homeTeamId, m.awayTeamId, m.seasonId])).rows;
      const { dictionary, ...match } = m;
      out.push({
        match: { ...match, rules: { bestOf: m.bestOf, setPoints: m.setPoints, tiebreakPoints: m.tiebreakPoints }, dictionary },
        ops, videos: videos.map((v) => ({ ...v, originMs: v.originMs == null ? null : Number(v.originMs), sizeBytes: Number(v.sizeBytes) })), players,
      });
    }
    return { matches: out };
  });

  app.get('/analysis/settings', async (req) => {
    const w = await who(req);
    const { rows } = await app.db.query('SELECT timing FROM analysis_settings WHERE org_id=$1', [w.orgId]);
    return { timing: rows[0]?.timing ?? {} };
  });
  app.put('/analysis/settings', async (req) => {
    const w = await staff(req, true);
    const { timing } = z.object({ timing: timingSchema }).parse(req.body);
    await app.db.query(`INSERT INTO analysis_settings(org_id, timing) VALUES ($1,$2)
      ON CONFLICT (org_id) DO UPDATE SET timing = EXCLUDED.timing, updated_at = now()`, [w.orgId, JSON.stringify(timing)]);
    return { timing };
  });

  // ───────────── Clips (references to the original video; nothing is duplicated) ─────────────
  const clipBody = z.object({
    videoId: id, opId: id.nullish(), startMs: z.number().int().min(0), endMs: z.number().int().min(1),
    title: z.string().trim().min(1).max(120), playerId: id.nullish(), skill: z.string().max(32).nullish(),
    tags: z.array(z.string().trim().min(1).max(32)).max(20).default([]), notes: z.string().max(2000).nullish(),
  }).refine((c) => c.endMs > c.startMs, { message: 'El final debe ser posterior al inicio', path: ['endMs'] });

  app.get('/clips', async (req) => {
    const w = await who(req);
    const q = z.object({ matchId: id.optional() }).parse(req.query);
    const matchId = w.deviceMatchId ?? q.matchId ?? null;
    const { rows } = await app.db.query(`SELECT ${CLIP_COLS} FROM video_clips c WHERE c.org_id=$1 AND ($2::uuid IS NULL OR c.match_id=$2) ORDER BY c.created_at DESC`, [w.orgId, matchId]);
    return { clips: rows };
  });
  app.post('/clips', async (req, reply) => {
    const w = await staff(req, true);
    const b = clipBody.parse(req.body);
    const v = await video(w, b.videoId);
    const { rows } = await app.db.query(
      `INSERT INTO video_clips(org_id, match_id, video_id, action_ref, start_ms, end_ms, title, player_id, skill, tags, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [w.orgId, v.matchId, b.videoId, b.opId ?? null, b.startMs, b.endMs, b.title, b.playerId ?? null, b.skill ?? null, JSON.stringify(b.tags), b.notes ?? null, w.userId]);
    return reply.status(201).send({ clip: (await app.db.query(`SELECT ${CLIP_COLS} FROM video_clips c WHERE c.id=$1`, [rows[0].id])).rows[0] });
  });
  app.patch('/clips/:id', async (req) => {
    const w = await staff(req, true);
    const { id: cid } = idParam.parse(req.params);
    const b = z.object({
      title: z.string().trim().min(1).max(120).optional(), startMs: z.number().int().min(0).optional(), endMs: z.number().int().min(1).optional(),
      tags: z.array(z.string().trim().min(1).max(32)).max(20).optional(), notes: z.string().max(2000).nullish(), playerId: id.nullish(),
    }).parse(req.body);
    const { rowCount } = await app.db.query(
      `UPDATE video_clips SET title=COALESCE($3,title), start_ms=COALESCE($4,start_ms), end_ms=COALESCE($5,end_ms), tags=COALESCE($6,tags),
         notes=CASE WHEN $7 THEN $8 ELSE notes END, player_id=CASE WHEN $9 THEN $10::uuid ELSE player_id END
       WHERE id=$1 AND org_id=$2 AND COALESCE($5,end_ms) > COALESCE($4,start_ms)`,
      [cid, w.orgId, b.title ?? null, b.startMs ?? null, b.endMs ?? null, b.tags ? JSON.stringify(b.tags) : null,
       b.notes !== undefined, b.notes ?? null, b.playerId !== undefined, b.playerId ?? null]);
    if (!rowCount) throw notFound('Clip');
    return { clip: (await app.db.query(`SELECT ${CLIP_COLS} FROM video_clips c WHERE c.id=$1`, [cid])).rows[0] };
  });
  app.delete('/clips/:id', async (req) => {
    const w = await staff(req, true);
    const { id: cid } = idParam.parse(req.params);
    const { rowCount } = await app.db.query('DELETE FROM video_clips WHERE id=$1 AND org_id=$2', [cid, w.orgId]);
    if (!rowCount) throw notFound('Clip');
    return { ok: true };
  });

  // ───────────── Playlists ─────────────
  const PL_COLS = `id, name, description, items, settings, created_at AS "createdAt", updated_at AS "updatedAt"`;
  const plBody = z.object({ name: z.string().trim().min(1).max(120), description: z.string().max(2000).nullish(), items: z.array(playlistItem).max(500), settings: playlistSettings.default({}) });
  app.get('/playlists', async (req) => {
    const w = await staff(req);
    return { playlists: (await app.db.query(`SELECT ${PL_COLS} FROM playlists WHERE org_id=$1 ORDER BY updated_at DESC`, [w.orgId])).rows };
  });
  app.post('/playlists', async (req, reply) => {
    const w = await staff(req, true);
    const b = plBody.parse(req.body);
    const { rows } = await app.db.query(`INSERT INTO playlists(org_id, name, description, items, settings, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${PL_COLS}`,
      [w.orgId, b.name, b.description ?? null, JSON.stringify(b.items), JSON.stringify(b.settings), w.userId]);
    return reply.status(201).send({ playlist: rows[0] });
  });
  app.patch('/playlists/:id', async (req) => {
    const w = await staff(req, true);
    const { id: pid } = idParam.parse(req.params);
    const b = plBody.partial().parse(req.body);
    const { rows } = await app.db.query(
      `UPDATE playlists SET name=COALESCE($3,name), description=COALESCE($4,description), items=COALESCE($5,items), settings=COALESCE($6,settings), updated_at=now()
       WHERE id=$1 AND org_id=$2 RETURNING ${PL_COLS}`,
      [pid, w.orgId, b.name ?? null, b.description ?? null, b.items ? JSON.stringify(b.items) : null, b.settings ? JSON.stringify(b.settings) : null]);
    if (!rows[0]) throw notFound('Lista');
    return { playlist: rows[0] };
  });
  app.delete('/playlists/:id', async (req) => {
    const w = await staff(req, true);
    const { id: pid } = idParam.parse(req.params);
    const { rowCount } = await app.db.query('DELETE FROM playlists WHERE id=$1 AND org_id=$2', [pid, w.orgId]);
    if (!rowCount) throw notFound('Lista');
    return { ok: true };
  });

  // ───────────── Export (generated only on request) ─────────────
  const EXP_COLS = `id, title, status, progress, items, size_bytes AS "sizeBytes", error, created_at AS "createdAt", finished_at AS "finishedAt"`;
  app.get('/exports/capabilities', async (req) => {
    await staff(req);
    const v = await ffmpegVersion();
    return { ffmpeg: !!v, version: v };
  });
  app.get('/exports', async (req) => {
    const w = await staff(req);
    return { exports: (await app.db.query(`SELECT ${EXP_COLS} FROM video_exports WHERE org_id=$1 ORDER BY created_at DESC LIMIT 50`, [w.orgId])).rows };
  });
  app.get('/exports/:id', async (req) => {
    const w = await staff(req);
    const { id: eid } = idParam.parse(req.params);
    const { rows } = await app.db.query(`SELECT ${EXP_COLS} FROM video_exports WHERE id=$1 AND org_id=$2`, [eid, w.orgId]);
    if (!rows[0]) throw notFound('Exportación');
    return { export: rows[0] };
  });
  app.post('/exports', async (req, reply) => {
    const w = await staff(req, true);
    const b = z.object({
      title: z.string().trim().min(1).max(120),
      items: z.array(z.object({ videoId: id, startMs: z.number().int().min(0), endMs: z.number().int().min(1), label: z.string().max(200).optional() })).min(1).max(300),
    }).parse(req.body);
    if (!(await ffmpegVersion())) throw new HttpError(503, 'La exportación necesita FFmpeg, que no está disponible en este equipo');
    const segments: { file: string; startMs: number; endMs: number }[] = [];
    for (const it of b.items) {
      if (it.endMs <= it.startMs) throw new HttpError(400, 'Cada tramo debe terminar después de empezar');
      const v = await video(w, it.videoId);
      if (v.source === 'url' || v.status !== 'ready') throw new HttpError(400, `El video «${v.label}» no se puede exportar`);
      segments.push({ file: fileOf(it.videoId), startMs: it.startMs, endMs: it.endMs });
    }
    const { rows } = await app.db.query(`INSERT INTO video_exports(org_id, title, items, created_by) VALUES ($1,$2,$3,$4) RETURNING ${EXP_COLS}`,
      [w.orgId, b.title, JSON.stringify(b.items), w.userId]);
    const job = rows[0];
    const out = path.join(exportDir, `${job.id}.mp4`);
    void enqueue(async () => {
      await app.db.query(`UPDATE video_exports SET status='running' WHERE id=$1`, [job.id]);
      try {
        await exportCompilation(segments, out, (p) => { void app.db.query('UPDATE video_exports SET progress=$2 WHERE id=$1', [job.id, p]); });
        const size = (await fs.stat(out)).size;
        await app.db.query(`UPDATE video_exports SET status='done', progress=1, size_bytes=$2, finished_at=now() WHERE id=$1`, [job.id, size]);
        log('info', 'export', `Compilación lista: «${b.title}» (${segments.length} tramos)`);
      } catch (e) {
        await app.db.query(`UPDATE video_exports SET status='error', error=$2, finished_at=now() WHERE id=$1`, [job.id, (e as Error).message.slice(0, 500)]);
        log('error', 'export', `Exportación fallida: ${(e as Error).message}`);
      }
    });
    return reply.status(202).send({ export: job });
  });
  app.get('/exports/:id/file', async (req, reply) => {
    const w = await staff(req);
    const { id: eid } = idParam.parse(req.params);
    const { rows } = await app.db.query(`SELECT title, status FROM video_exports WHERE id=$1 AND org_id=$2`, [eid, w.orgId]);
    if (!rows[0] || rows[0].status !== 'done') throw notFound('Exportación');
    const name = `${rows[0].title.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'compilacion'}.mp4`;
    reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
    return sendRange(req, reply, path.join(exportDir, `${eid}.mp4`), 'video/mp4');
  });
  app.delete('/exports/:id', async (req) => {
    const w = await staff(req, true);
    const { id: eid } = idParam.parse(req.params);
    const { rowCount } = await app.db.query(`DELETE FROM video_exports WHERE id=$1 AND org_id=$2 AND status IN ('done','error')`, [eid, w.orgId]);
    if (!rowCount) throw notFound('Exportación');
    await fs.rm(path.join(exportDir, `${eid}.mp4`), { force: true });
    return { ok: true };
  });

}

async function sendRange(req: FastifyRequest, reply: FastifyReply, file: string, mime: string) {
  let size: number;
  try { size = (await fs.stat(file)).size; } catch { throw notFound('Archivo'); }
  reply.header('Accept-Ranges', 'bytes').header('Content-Type', mime).header('Cache-Control', 'private, max-age=3600');
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
  if (!m || size === 0) {
    reply.header('Content-Length', size);
    return reply.send(createReadStream(file));
  }
  let start = m[1] ? Number(m[1]) : NaN;
  let end = m[2] ? Number(m[2]) : size - 1;
  if (Number.isNaN(start)) { start = Math.max(0, size - end); end = size - 1; }
  if (start >= size || start > end) {
    return reply.status(416).header('Content-Range', `bytes */${size}`).send();
  }
  end = Math.min(end, size - 1);
  reply.status(206).header('Content-Range', `bytes ${start}-${end}/${size}`).header('Content-Length', end - start + 1);
  return reply.send(createReadStream(file, { start, end }));
}
