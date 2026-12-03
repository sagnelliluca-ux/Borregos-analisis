// Live streaming contract (both servers): a phone joined by code acts as the camera, uploads its recording
// in real-time chunks; the server pushes it with the scoreboard overlay to an RTMP server (here a local
// FFmpeg listening, standing in for YouTube/Facebook). Needs ffmpeg on PATH.
// Usage: node apps/desktop/tests/stream-contract.mjs http://localhost:4100 [outDir]
import { randomUUID } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const BASE = process.argv[2] ?? 'http://localhost:4100';
const OUT = process.argv[3] ?? mkdtempSync(path.join(tmpdir(), 'bp-stream-'));
let passed = 0;
const fails = [];
const check = (name, cond, extra = '') => { if (cond) { passed++; console.log('✓', name); } else { fails.push(`${name} ${extra}`); console.log('✗', name, extra); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let cookie = '';
async function req(method, p, body, headers = {}) {
  const h = { ...headers };
  if (cookie && !h.authorization) h.cookie = cookie;
  if (body !== undefined && !h['content-type']) h['content-type'] = 'application/json';
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : (Buffer.isBuffer(body) ? body : JSON.stringify(body)) });
  const set = r.headers.get('set-cookie'); if (set && !h.authorization) cookie = set.split(';')[0];
  const t = await r.text(); let data = null; try { data = JSON.parse(t); } catch { /* binary */ }
  return { status: r.status, data };
}

// Media: 10 s VP8/Opus WebM (what Chrome/Android's MediaRecorder produces) and a transparent overlay with a blue box (over the yellow bar of the test pattern).
const src = path.join(OUT, 'camera.webm');
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30', '-f', 'lavfi', '-i', 'sine=f=440:r=48000',
  '-t', '10', '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '1500k', '-c:a', 'libopus', src]);
const ovFile = path.join(OUT, 'overlay.png');
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black@0.0:s=1280x720,format=rgba,drawbox=x=450:y=300:w=150:h=90:color=blue@1:t=fill:replace=1', '-frames:v', '1', ovFile]);

// "YouTube": a local RTMP server.
const recv = path.join(OUT, 'received.flv');
const rtmp = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-listen', '1', '-timeout', '60', '-f', 'flv', '-i', 'rtmp://127.0.0.1:19350/live/clave-secreta', '-c', 'copy', recv], { stdio: 'ignore' });
await sleep(800);

const stamp = Date.now();
check('register', (await req('POST', '/api/auth/register', { organizationName: `Stream ${stamp}`, displayName: 'Coach', email: `stream-${stamp}@t.test`, password: 'correct-horse-1' })).status === 201);
const home = (await req('POST', '/api/teams', { name: 'Borregos', shortName: 'MTY' })).data.team.id;
const away = (await req('POST', '/api/teams', { name: 'Rival', shortName: 'RIV' })).data.team.id;
const match = (await req('POST', '/api/matches', { homeTeamId: home, awayTeamId: away, scheduledAt: new Date().toISOString() })).data.match.id;
const sess = (await req('POST', `/api/live/${match}/session`)).data.session;
const camId = randomUUID();
const join = await req('POST', '/api/live/join', { code: sess.code, secret: sess.secret, deviceId: camId, label: 'Cámara', kind: 'phone' });
check('phone joins as camera', join.status === 200 && !!join.data.token);
const dev = { authorization: `Bearer ${join.data.token}` };

// Validation
check('stream start rejects non-RTMP URLs', (await req('POST', `/api/live/${match}/stream/start`, { destinations: [{ name: 'X', platform: 'custom', url: 'http://evil/x' }] })).status === 400);
check('stream start needs the organiser', (await req('POST', `/api/live/${match}/stream/start`, { destinations: [{ name: 'X', platform: 'custom', url: 'rtmp://127.0.0.1/x' }] }, dev)).status === 403);
check('device cannot create an uploaded (non-recording) video', (await req('POST', '/api/videos', { matchId: match, source: 'upload', label: 'x' }, dev)).status === 403);

// Arm the stream (organiser), then the camera starts a recording part flagged `stream`.
const st = await req('POST', `/api/live/${match}/stream/start`, {
  destinations: [{ name: 'YouTube (prueba)', platform: 'youtube', url: 'rtmp://127.0.0.1:19350/live/clave-secreta' }],
  format: 'landscape', quality: '720p', overlay: { show: true, position: 'tl', sets: true, serve: true, title: 'Prueba' },
});
check('stream armed (waiting for the camera)', st.status === 200 && st.data.stream.status === 'waiting', JSON.stringify(st.data));
check('public state hides the stream key', !JSON.stringify(st.data).includes('clave-secreta'));
const ov = await req('PUT', `/api/live/${match}/stream/overlay`, { png: readFileSync(ovFile).toString('base64') }, dev);
check('camera uploads the scoreboard overlay', ov.status === 200, JSON.stringify(ov.data));
check('overlay must be a PNG', (await req('PUT', `/api/live/${match}/stream/overlay`, { png: Buffer.from('nope').toString('base64') }, dev)).status === 400);

const cv = await req('POST', '/api/videos', { matchId: match, source: 'recording', label: 'Cámara 1', fileName: 'cam.webm', mime: 'video/webm;codecs=vp8,opus', stream: true, hasAudio: true }, dev);
check('camera creates its recording part and it is streamed', cv.status === 201 && cv.data.streaming === true, JSON.stringify(cv.data));
const vid = cv.data.video.id;
check('camera sets the recording origin (server clock)', (await req('PATCH', `/api/videos/${vid}`, { originMs: Date.now() }, dev)).status === 200);

// Upload in real time: ~10 s of media in 0.5 s chunks.
const bytes = readFileSync(src);
const n = 20;
let off = 0;
for (let i = 0; i < n; i++) {
  const end = i === n - 1 ? bytes.length : Math.round((bytes.length * (i + 1)) / n);
  const r = await req('PUT', `/api/videos/${vid}/content?offset=${off}`, bytes.subarray(off, end), { ...dev, 'content-type': 'application/octet-stream' });
  if (r.status !== 200) { check('chunk upload', false, JSON.stringify(r.data)); break; }
  off = end;
  await sleep(500);
}
let live = null;
for (let i = 0; i < 20; i++) { live = (await req('GET', `/api/live/${match}/stream`)).data.stream; if (live.status === 'live') break; await sleep(500); }
check('stream reported live with stats', live?.status === 'live' && live.stats.seconds > 0, JSON.stringify(live));
const fin = await req('POST', `/api/videos/${vid}/finalize`, {}, dev);
check('recording saved for analysis', fin.status === 200 && fin.data.video.status === 'ready', JSON.stringify(fin.data));
await sleep(3000);
await req('POST', `/api/live/${match}/stream/stop`);
for (let i = 0; i < 20 && rtmp.exitCode === null; i++) await sleep(500);
rtmp.kill();

// What "YouTube" received: H.264 + AAC, ~10 s, with the red overlay box in the top-left corner.
const probe = existsSync(recv) ? execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height:format=duration', '-of', 'json', recv]).toString() : '{}';
const info = JSON.parse(probe);
const v = info.streams?.find((s) => s.codec_name === 'h264');
check('RTMP server received H.264 1280×720 + AAC', !!v && v.width === 1280 && v.height === 720 && info.streams.some((s) => s.codec_name === 'aac'), probe);
check('received ~10 s of video', Number(info.format?.duration) > 6, info.format?.duration);
const sample = (x, y) => [...execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-ss', '4', '-i', recv, '-frames:v', '1', '-vf', `crop=20:20:${x}:${y},scale=1:1`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])];
const inBox = sample(510, 330), outside = sample(510, 450);
check('scoreboard overlay burned into the stream (blue box over the yellow bar)', inBox[2] > 180 && inBox[0] < 80 && inBox[1] < 80 && outside[0] > 180 && outside[1] > 180 && outside[2] < 80, JSON.stringify({ inBox, outside }));
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', '4', '-i', recv, '-frames:v', '1', path.join(OUT, 'received-frame.png')]);
check('stream ended after stop', ['ended', 'idle'].includes((await req('GET', `/api/live/${match}/stream`)).data.stream.status));

// iPhone (Safari) records fragmented MP4 with H.264/AAC: the same pipeline must take it.
const mp4 = path.join(OUT, 'iphone.mp4');
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30', '-f', 'lavfi', '-i', 'sine=f=440:r=48000',
  '-t', '8', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', mp4]);
const recv2 = path.join(OUT, 'received-iphone.flv');
const rtmp2 = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-listen', '1', '-timeout', '60', '-f', 'flv', '-i', 'rtmp://127.0.0.1:19352/live/k2', '-c', 'copy', recv2], { stdio: 'ignore' });
await sleep(800);
await req('POST', `/api/live/${match}/stream/start`, { destinations: [{ name: 'Facebook (prueba)', platform: 'facebook', url: 'rtmp://127.0.0.1:19352/live/k2' }], format: 'portrait', quality: '720p' });
const cv2 = await req('POST', '/api/videos', { matchId: match, source: 'recording', label: 'iPhone', fileName: 'cam.mp4', mime: 'video/mp4', stream: true, hasAudio: true }, dev);
const b2 = readFileSync(mp4);
let o2 = 0;
for (let i = 0; i < 16; i++) {
  const end = i === 15 ? b2.length : Math.round((b2.length * (i + 1)) / 16);
  await req('PUT', `/api/videos/${cv2.data.video.id}/content?offset=${o2}`, b2.subarray(o2, end), { ...dev, 'content-type': 'application/octet-stream' });
  o2 = end; await sleep(500);
}
await req('POST', `/api/videos/${cv2.data.video.id}/finalize`, {}, dev);
await sleep(3000);
await req('POST', `/api/live/${match}/stream/stop`);
for (let i = 0; i < 20 && rtmp2.exitCode === null; i++) await sleep(500);
rtmp2.kill();
const p2 = existsSync(recv2) ? JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height:format=duration', '-of', 'json', recv2]).toString()) : {};
check('iPhone-style fragmented MP4 streamed in vertical 720×1280', p2.streams?.some((x) => x.codec_name === 'h264' && x.width === 720 && x.height === 1280) && Number(p2.format?.duration) > 5, JSON.stringify(p2));

console.log(`\n${passed} passed, ${fails.length} failed · output in ${OUT}`);
if (fails.length) { console.log('FAILED:\n - ' + fails.join('\n - ')); process.exit(1); }
console.log('STREAM CONTRACT PASSED');
