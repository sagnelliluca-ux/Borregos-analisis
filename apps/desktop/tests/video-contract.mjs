// Video analysis contract test (both servers). Usage: node apps/desktop/tests/video-contract.mjs http://localhost:4100
// Needs `ffmpeg` on PATH to generate the sample video (the server under test also uses it for export).
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BASE = process.argv[2] ?? 'http://localhost:4100';
let passed = 0;
const fails = [];
const check = (name, cond, extra = '') => { if (cond) passed++; else fails.push(`${name} ${extra}`); };

class Client {
  constructor() { this.cookie = ''; this.bearer = ''; }
  async req(method, p, body, headers = {}) {
    const h = { ...headers };
    if (this.cookie) h.cookie = this.cookie;
    if (this.bearer) h.authorization = `Bearer ${this.bearer}`;
    if (body !== undefined && !h['content-type']) h['content-type'] = 'application/json';
    const res = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : (Buffer.isBuffer(body) || typeof body === 'string') ? body : JSON.stringify(body), redirect: 'manual' });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const buf = Buffer.from(await res.arrayBuffer());
    let data = null; try { data = JSON.parse(buf.toString()); } catch { /* binary */ }
    return { status: res.status, data, headers: res.headers, buf };
  }
  get(p, h) { return this.req('GET', p, undefined, h); } post(p, b = {}) { return this.req('POST', p, b); }
  patch(p, b) { return this.req('PATCH', p, b); } put(p, b, h) { return this.req('PUT', p, b, h); } del(p) { return this.req('DELETE', p); }
}

// Sample: 30 s, 640x360, with a burned-in clock, no audio (export must add silence).
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-video-'));
const sample = path.join(tmp, 'sample.mp4');
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=30', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', sample]);
const bytes = fs.readFileSync(sample);

const stamp = Date.now();
const admin = new Client();
await admin.post('/api/auth/register', { organizationName: 'Video Club', displayName: 'Coach', email: `video-${stamp}@t.test`, password: 'video-password-1' });
const time = await admin.get('/api/time');
check('/api/time returns server clock', time.status === 200 && Math.abs(time.data.now - Date.now()) < 5000);
const t1 = (await admin.post('/api/teams', { name: 'Borregos', shortName: 'BOR', isOwnTeam: true })).data.team.id;
const t2 = (await admin.post('/api/teams', { name: 'Rival', shortName: 'RIV' })).data.team.id;
const match = (await admin.post('/api/matches', { homeTeamId: t1, awayTeamId: t2, scheduledAt: new Date().toISOString() })).data.match.id;
const other = (await admin.post('/api/matches', { homeTeamId: t2, awayTeamId: t1, scheduledAt: new Date().toISOString() })).data.match.id;
const dev = randomUUID(); let seq = 0;
const T0 = Date.now() - 60_000;
const op = (atMs, payload) => ({ id: randomUUID(), deviceId: dev, deviceSeq: seq++, createdAt: new Date(T0 + atMs).toISOString(), payload });
const ops = [op(0, { type: 'set.start', firstServe: 'H', lineups: { H: null, A: null } }), op(5_000, { type: 'action', side: 'H', playerId: null, skill: 'serve', evaluation: 'ace' }), op(12_000, { type: 'action', side: 'A', playerId: null, skill: 'serve', evaluation: 'error' })];
await admin.post(`/api/live/${match}/ops`, { ops });
const otherOp = op(1000, { type: 'set.start', firstServe: 'A', lineups: { H: null, A: null } });
await admin.post(`/api/live/${other}/ops`, { ops: [otherOp] });

// ── Upload (resumable chunks) ──
const created = await admin.post('/api/videos', { matchId: match, label: 'Cámara principal', source: 'upload', fileName: 'sample.mp4', mime: 'video/mp4' });
check('create video', created.status === 201 && created.data.video.status === 'uploading' && created.data.video.syncPoints.length === 0, JSON.stringify(created.data));
const vid = created.data.video.id;
const CH = 256 * 1024;
let off = 0;
const first = await admin.put(`/api/videos/${vid}/content?offset=0`, bytes.subarray(0, CH), { 'content-type': 'application/octet-stream' });
check('first chunk', first.status === 200 && first.data.sizeBytes === Math.min(CH, bytes.length), JSON.stringify(first.data));
off = first.data.sizeBytes;
const wrong = await admin.put(`/api/videos/${vid}/content?offset=0`, bytes.subarray(0, 10), { 'content-type': 'application/octet-stream' });
check('wrong offset → 409 with resume position', wrong.status === 409 && wrong.data.details.sizeBytes === off, JSON.stringify(wrong.data));
while (off < bytes.length) {
  const r = await admin.put(`/api/videos/${vid}/content?offset=${off}`, bytes.subarray(off, off + CH), { 'content-type': 'application/octet-stream' });
  if (r.status !== 200) { fails.push('chunk ' + JSON.stringify(r.data)); break; }
  off = r.data.sizeBytes;
}
check('octet-stream rejected elsewhere (CSRF guard)', (await admin.req('POST', '/api/teams', Buffer.from('x'), { 'content-type': 'application/octet-stream' })).status === 415);
const fin = await admin.post(`/api/videos/${vid}/finalize`, { durationMs: 1 });
check('finalize: ready + duration probed', fin.data.video.status === 'ready' && Math.abs(fin.data.video.durationMs - 30_000) < 200 && fin.data.video.sizeBytes === bytes.length, JSON.stringify(fin.data.video));
check('closed video rejects chunks', (await admin.put(`/api/videos/${vid}/content?offset=${off}`, Buffer.from('x'), { 'content-type': 'application/octet-stream' })).status === 409);

// ── Range streaming ──
const full = await admin.get(`/api/videos/${vid}/stream`);
check('full stream 200', full.status === 200 && full.buf.length === bytes.length && full.headers.get('accept-ranges') === 'bytes');
const part = await admin.get(`/api/videos/${vid}/stream`, { range: 'bytes=100-199' });
check('range 206', part.status === 206 && part.buf.length === 100 && part.headers.get('content-range') === `bytes 100-199/${bytes.length}` && part.buf.equals(bytes.subarray(100, 200)));
const suffix = await admin.get(`/api/videos/${vid}/stream`, { range: 'bytes=-50' });
check('suffix range', suffix.status === 206 && suffix.buf.equals(bytes.subarray(bytes.length - 50)));
const open = await admin.get(`/api/videos/${vid}/stream`, { range: `bytes=${bytes.length - 10}-` });
check('open-ended range', open.status === 206 && open.buf.length === 10);
check('unsatisfiable range → 416', (await admin.get(`/api/videos/${vid}/stream`, { range: `bytes=${bytes.length + 5}-` })).status === 416);
check('anonymous stream → 401', (await new Client().get(`/api/videos/${vid}/stream`)).status === 401);
const rival = new Client();
await rival.post('/api/auth/register', { organizationName: 'Otro Club', displayName: 'X', email: `rival-video-${stamp}@t.test`, password: 'video-password-1' });
check('other club cannot stream → 404', (await rival.get(`/api/videos/${vid}/stream`)).status === 404);
check('other club sees no videos', (await rival.get('/api/videos')).data.videos.length === 0);

// Device joined to this match: read-only access to its own match.
const sess = (await admin.post(`/api/live/${match}/session`)).data.session;
const ipad = new Client();
const j = await ipad.post('/api/live/join', { code: sess.code, secret: sess.secret, deviceId: randomUUID(), label: 'iPad', kind: 'tablet' });
check('iPad streams via ?token=', (await new Client().get(`/api/videos/${vid}/stream?token=${j.data.token}`, { range: 'bytes=0-9' })).status === 206);
ipad.bearer = j.data.token;
check('iPad lists only its match videos', (await ipad.get('/api/videos')).data.videos.length === 1);
check('iPad analysis data limited to its match', (await ipad.get(`/api/analysis/data?matchIds=${other}`)).data.matches.map((m) => m.match.id).join() === match);
check('iPad cannot create clips', (await ipad.post('/api/clips', { videoId: vid, startMs: 0, endMs: 1000, title: 'x' })).status === 403);
check('iPad cannot sync', (await ipad.put(`/api/videos/${vid}/sync/${ops[1].id}`, { mediaMs: 1000 })).status === 403);

// ── Synchronization ──
const sp = await admin.put(`/api/videos/${vid}/sync/${ops[1].id}`, { mediaMs: 4_000 });
check('sync point stored', sp.status === 200 && sp.data.video.syncPoints.length === 1 && sp.data.video.syncPoints[0].mediaMs === 4_000);
const sp2 = await admin.put(`/api/videos/${vid}/sync/${ops[1].id}`, { mediaMs: 4_500 });
check('sync point updated (upsert)', sp2.data.video.syncPoints.length === 1 && sp2.data.video.syncPoints[0].mediaMs === 4_500);
check('op from another match → 400', (await admin.put(`/api/videos/${vid}/sync/${otherOp.id}`, { mediaMs: 1 })).status === 400);
const off2 = await admin.patch(`/api/videos/${vid}`, { offsetMs: -250, label: 'Cámara fondo' });
check('offset + label', off2.data.video.offsetMs === -250 && off2.data.video.label === 'Cámara fondo');
const orig = await admin.patch(`/api/videos/${vid}`, { originMs: T0 });
check('origin set and cleared', orig.data.video.originMs === T0 && (await admin.patch(`/api/videos/${vid}`, { originMs: null })).data.video.originMs === null);

// ── Analysis data ──
const data = (await admin.get(`/api/analysis/data?matchIds=${match}`)).data.matches;
check('analysis data', data.length === 1 && data[0].ops.length === 3 && data[0].videos.length === 1 && data[0].videos[0].syncPoints.length === 1
  && data[0].match.dictionary?.skills?.length > 0 && data[0].match.rules.bestOf === 5 && data[0].match.homeOwn === true, JSON.stringify(data[0]?.match));
check('bad match id → 400', (await admin.get('/api/analysis/data?matchIds=nope')).status === 400);

// ── Settings ──
check('settings default {}', JSON.stringify((await admin.get('/api/analysis/settings')).data.timing) === '{}');
const st = await admin.put('/api/analysis/settings', { timing: { defaultDelayMs: 1200, preRollMs: { attack: 4000 } } });
check('settings saved', st.status === 200 && (await admin.get('/api/analysis/settings')).data.timing.preRollMs.attack === 4000);
check('settings validated', (await admin.put('/api/analysis/settings', { timing: { defaultDelayMs: -5 } })).status === 400);

// ── Clips & playlists ──
const clip = await admin.post('/api/clips', { videoId: vid, opId: ops[1].id, startMs: 2_000, endMs: 7_000, title: 'Ace de prueba', skill: 'serve', tags: ['saque', 'ace'] });
check('clip created as a reference', clip.status === 201 && clip.data.clip.matchId === match && clip.data.clip.tags.length === 2);
check('clip end before start → 400', (await admin.post('/api/clips', { videoId: vid, startMs: 5_000, endMs: 1_000, title: 'x' })).status === 400);
const cu = await admin.patch(`/api/clips/${clip.data.clip.id}`, { title: 'Ace #1', endMs: 8_000 });
check('clip updated', cu.data.clip.title === 'Ace #1' && cu.data.clip.endMs === 8_000);
check('clips by match', (await admin.get(`/api/clips?matchId=${match}`)).data.clips.length === 1);
const pl = await admin.post('/api/playlists', { name: 'Saques', items: [{ kind: 'action', matchId: match, opId: ops[1].id }, { kind: 'clip', clipId: clip.data.clip.id }], settings: { gapMs: 500, loop: true, speed: 1 } });
check('playlist created', pl.status === 201 && pl.data.playlist.items.length === 2 && pl.data.playlist.settings.loop === true);
check('playlist invalid item → 400', (await admin.post('/api/playlists', { name: 'x', items: [{ kind: 'nope' }] })).status === 400);
check('playlist renamed', (await admin.patch(`/api/playlists/${pl.data.playlist.id}`, { name: 'Saques 2' })).data.playlist.name === 'Saques 2');
check('playlists listed', (await admin.get('/api/playlists')).data.playlists.length === 1);

// ── Export (FFmpeg, generated only on request) ──
const caps = await admin.get('/api/exports/capabilities');
check('ffmpeg available', caps.data.ffmpeg === true, JSON.stringify(caps.data));
const ex = await admin.post('/api/exports', { title: 'Compilación de prueba', items: [{ videoId: vid, startMs: 2_000, endMs: 5_000 }, { videoId: vid, startMs: 10_000, endMs: 12_000 }] });
check('export accepted', ex.status === 202 && ['queued', 'running'].includes(ex.data.export.status), JSON.stringify(ex.data));
let job;
for (let i = 0; i < 120; i++) { job = (await admin.get(`/api/exports/${ex.data.export.id}`)).data.export; if (['done', 'error'].includes(job.status)) break; await new Promise((r) => setTimeout(r, 500)); }
check('export done', job?.status === 'done' && job.progress === 1 && job.sizeBytes > 0, JSON.stringify(job));
const file = await admin.get(`/api/exports/${ex.data.export.id}/file`);
const outPath = path.join(tmp, 'out.mp4');
fs.writeFileSync(outPath, file.buf);
const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,height', '-of', 'json', outPath]).toString();
const pj = JSON.parse(probe);
const dur = Number(pj.format.duration);
check('export is a 5 s H.264+AAC 720p MP4', Math.abs(dur - 5) < 0.35 && pj.streams.some((s) => s.codec_name === 'h264' && s.height === 720) && pj.streams.some((s) => s.codec_name === 'aac'), probe);
check('download has filename', /attachment; filename\*=UTF-8''Compilaci%C3%B3n%20de%20prueba\.mp4/.test(file.headers.get('content-disposition') ?? ''), file.headers.get('content-disposition'));
check('export bad segment → 400', (await admin.post('/api/exports', { title: 'x', items: [{ videoId: vid, startMs: 5, endMs: 1 }] })).status === 400);

// ── External URL source ──
const url = await admin.post('/api/videos', { matchId: match, label: 'Transmisión', source: 'url', url: 'https://example.com/match.mp4' });
check('url source ready', url.status === 201 && url.data.video.status === 'ready' && url.data.video.url === 'https://example.com/match.mp4');
check('url stream redirects', (await admin.get(`/api/videos/${url.data.video.id}/stream`)).status === 302);

// ── Deleting video never touches scouting ──
check('delete video', (await admin.del(`/api/videos/${vid}`)).status === 200);
check('stream gone', (await admin.get(`/api/videos/${vid}/stream`)).status === 404);
check('events intact', (await admin.get(`/api/live/${match}/ops?after=0`)).data.ops.length === 3);
check('clips of deleted video removed', (await admin.get(`/api/clips?matchId=${match}`)).data.clips.length === 0);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${passed} passed, ${fails.length} failed`);
if (fails.length) { console.log('FAILED:\n - ' + fails.join('\n - ')); process.exit(1); }
console.log('VIDEO CONTRACT PASSED');
