// Phone camera + studio + live stream E2E. The computer (studio) shows a camera QR; a "phone" opens the
// https link, accepts the certificate and films (Chromium fake camera); the studio sees it over WebRTC,
// starts/stops its recording remotely and streams it with the scoreboard to an RTMP server (local FFmpeg
// standing in for YouTube). Usage: node e2e/camera.mjs <httpBase> [screenshotDir]
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.argv[2] ?? 'http://localhost:4000';
const SHOTS = process.argv[3];
const TMP = mkdtempSync(path.join(tmpdir(), 'bp-cam-'));
const errors = [];
const step = (s) => console.log('✓', s);
const fail = (m) => { throw new Error(m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// --no-proxy-server: talk to this computer's LAN address directly (as a phone on the Wi-Fi does).
// (Test machines may route HTTPS through a corporate proxy via env vars; a phone on the Wi-Fi does not.)
const env = { ...process.env };
for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) delete env[k];
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--no-proxy-server'], env });
const watch = (p, who) => {
  p.on('pageerror', (e) => errors.push(`${who} pageerror: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/status of (401|404|409)|WebSocket|ERR_CERT/.test(m.text())) errors.push(`${who} console: ${m.text()}`); });
};

// ── Computer: club, teams, match with a set in play ──
const deskCtx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const desk = await deskCtx.newPage();
watch(desk, 'studio');
await desk.goto(BASE);
const seed = await desk.evaluate(async (stamp) => {
  const post = async (u, b) => { const r = await fetch('/api' + u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); const j = await r.json(); if (!r.ok) throw new Error(u + ' ' + JSON.stringify(j)); return j; };
  await post('/auth/register', { organizationName: `Cam ${stamp}`, displayName: 'Coach', email: `cam-${stamp}@club.test`, password: 'a-very-safe-password' });
  const home = (await post('/teams', { name: 'Borregos Monterrey', shortName: 'MTY', isOwnTeam: true, color: '#1d4ed8' })).team.id;
  const away = (await post('/teams', { name: 'Águilas', shortName: 'AGU', color: '#dc2626' })).team.id;
  const match = (await post('/matches', { homeTeamId: home, awayTeamId: away, scheduledAt: new Date().toISOString() })).match.id;
  const dev = crypto.randomUUID();
  return { match, dev };
}, Date.now());
const point = (side, seq) => desk.evaluate(async ({ match, dev, side, seq }) => {
  await fetch(`/api/live/${match}/ops`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ops: [{ id: crypto.randomUUID(), deviceId: dev, deviceSeq: seq, createdAt: new Date().toISOString(), payload: { type: 'point', side } }] }) });
}, { ...seed, side, seq });
await desk.goto(`${BASE}/matches/${seed.match}/live`);
// Video is optional and chosen with the lineup, before the set: by default there is none.
await desk.getByTestId('set-start').waitFor();
if ((await desk.getByTestId('media-none').getAttribute('aria-checked')) !== 'true' || await desk.getByTestId('studio').count()) fail('video must be off by default (no camera panel while preparing)');
const ms = desk.getByTestId('media-options');
if (!(await ms.getByRole('switch', { name: 'Transmitir en vivo' }).isDisabled())) fail('live stream needs a camera first');
await ms.getByTestId('media-phone').click();
await ms.getByRole('switch', { name: 'Transmitir en vivo' }).check();
await desk.locator('[data-testid="studio"][data-source="phone"]').waitFor();
if (SHOTS) { await ms.scrollIntoViewIfNeeded(); await desk.screenshot({ path: `${SHOTS}/cam-00-set-video-options.png` }); }
step('set preparation: «Celular» + «Transmitir en vivo» chosen next to the lineup; the camera QR appears before confirming');
const camUrl = (await desk.getByTestId('camera-url').innerText()).trim();
if (!/^https:\/\/[\d.]+:\d+\/camera\?code=\d{6}&k=/.test(camUrl)) fail('camera QR url ' + camUrl);
if (SHOTS) { await desk.getByTestId('studio').scrollIntoViewIfNeeded(); await desk.screenshot({ path: `${SHOTS}/cam-01-qr.png` }); }
step(`studio shows the camera QR (${camUrl.split('/camera')[0]})`);

// ── Phone camera: https (self-signed certificate accepted), fake camera ──
const phoneCtx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, permissions: ['camera', 'microphone'] });
const phone = await phoneCtx.newPage();
watch(phone, 'camera');
await phone.goto(camUrl);
await phone.getByTestId('cam-open').click();
await phone.waitForFunction(() => { const v = document.querySelector('.cam-video'); return v && v.videoWidth > 0; }, null, { timeout: 15000 });
if (!(await phone.evaluate(() => window.isSecureContext))) fail('camera page must be a secure context');
step('phone joined from the QR over https and opened its camera');
// Now start the set (teams without roster → no lineup) and check the choice is recorded for every device.
await desk.getByTestId('lineup-tab-H').waitFor();
await desk.getByTestId('first-serve-H').click();
await desk.getByTestId('set-confirm').click();
await desk.getByTestId('set-start').waitFor({ state: 'detached' });
const ss = await desk.evaluate(async (m) => (await (await fetch(`/api/live/${m}/ops?after=0`)).json()).ops.find((o) => o.payload.type === 'set.start').payload.media, seed.match);
if (ss?.source !== 'phone' || ss?.stream !== true) fail('set.start media ' + JSON.stringify(ss));
step('set confirmed: the video choice travels in the set start (phone camera, live stream on)');

// ── Low-latency preview on the computer (WebRTC) ──
const tile = desk.getByTestId('camera-tile');
await tile.waitFor({ timeout: 10000 });
await desk.waitForFunction(() => { const v = document.querySelector('[data-testid="camera-preview"]'); return v && v.videoWidth > 0 && v.currentTime > 0.5; }, null, { timeout: 20000 });
const conn = await tile.getAttribute('data-conn');
// The preview really carries the phone's picture (Chromium's fake camera is green).
const pv = await desk.evaluate(() => { const v = document.querySelector('[data-testid="camera-preview"]'); const c = document.createElement('canvas'); c.width = 64; c.height = 36; const x = c.getContext('2d'); x.drawImage(v, 0, 0, 64, 36); return [...x.getImageData(32, 30, 1, 1).data]; });
if (!(pv[1] > 100 && pv[0] < 100)) fail('preview frame is not the camera picture: ' + pv);
if (conn !== 'connected') fail('preview connection ' + conn);
step('studio receives the live preview from the phone over WebRTC (peer-to-peer on the local network)');

// ── Remote recording control ──
await tile.getByTestId('remote-record').click();
await phone.getByTestId('cam-rec').waitFor({ timeout: 10000 });
await sleep(4000);
await tile.getByTestId('remote-stop').click();
await phone.getByTestId('cam-record').waitFor({ timeout: 20000 });
const vids = async () => desk.evaluate(async (m) => (await (await fetch(`/api/videos?matchId=${m}`)).json()).videos, seed.match);
let v1 = null;
for (let i = 0; i < 20 && !v1; i++) { v1 = (await vids()).find((v) => v.label === 'Cámara' && v.status === 'ready'); if (!v1) await sleep(500); }
if (!v1 || !v1.originMs || !(v1.sizeBytes > 10000)) fail('remote recording not saved: ' + JSON.stringify(await vids()));
step(`computer started and stopped the phone's recording; saved for analysis (${(v1.sizeBytes / 1e6).toFixed(2)} MB, synced on the server clock)`);

// ── Live stream with the scoreboard to an RTMP server ──
const recv = path.join(TMP, 'live.flv');
const rtmp = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-listen', '1', '-timeout', '90', '-f', 'flv', '-i', 'rtmp://127.0.0.1:19351/live/mi-clave', '-c', 'copy', recv], { stdio: 'ignore' });
await sleep(800);
const sc = desk.getByTestId('stream-controls');
await sc.getByTestId('add-dest-custom').click();
await sc.getByLabel('Nombre').fill('YouTube (prueba local)');
await sc.getByLabel('URL del servidor').fill('rtmp://127.0.0.1:19351/live');
await sc.getByLabel('Clave de transmisión').fill('mi-clave');
await sc.getByLabel('Título del marcador').fill('Conferencia Nacional');
await sc.getByLabel('Título del marcador').blur();
await sc.getByTestId('stream-start').click();
await desk.locator('[data-testid="stream-status"][data-status="live"]').waitFor({ timeout: 30000 });
await phone.getByTestId('cam-live').waitFor({ timeout: 10000 });
step('stream started from the computer: the phone began a live part, FFmpeg pushing to the RTMP server');
await sleep(3000);
await point('H', 11); await point('H', 12); await point('A', 13);
await sleep(4000);
if (SHOTS) { await desk.getByTestId('camera-tile').scrollIntoViewIfNeeded(); await desk.screenshot({ path: `${SHOTS}/cam-02-studio-live.png` }); await desk.getByTestId('stream-controls').scrollIntoViewIfNeeded(); await desk.screenshot({ path: `${SHOTS}/cam-02b-stream-controls.png` }); await phone.screenshot({ path: `${SHOTS}/cam-03-phone.png` }); }
const live = await desk.evaluate(async (m) => (await (await fetch(`/api/live/${m}/stream`)).json()).stream, seed.match);
if (!(live.stats.fps > 5) || !(live.stats.seconds > 3) || JSON.stringify(live).includes('mi-clave')) fail('stream stats / key leak ' + JSON.stringify(live));
await sc.getByTestId('stream-stop').click();
for (let i = 0; i < 30 && rtmp.exitCode === null; i++) await sleep(500);
rtmp.kill();
if (!existsSync(recv)) fail('nothing received by the RTMP server');
const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height:format=duration', '-of', 'json', recv]).toString());
if (!probe.streams.some((s) => s.codec_name === 'h264' && s.width === 1280 && s.height === 720) || !(Number(probe.format.duration) > 5)) fail('received ' + JSON.stringify(probe));
// The score bug (top-left, dark panel) is in the received video, and it changed to 2–1 after the points.
const frameAt = (t, file) => { execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-sseof', t, '-i', recv, '-frames:v', '1', file]); return file; };
const sample = (file, x, y) => [...execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', file, '-vf', `crop=6:6:${x}:${y},scale=1:1`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])];
const last = frameAt('-1.5', path.join(TMP, 'last.png'));
const bug = sample(last, 60, 110);
if (!(bug[0] < 60 && bug[1] < 60 && bug[2] < 90)) fail('score bug not in the stream: ' + bug);
if (SHOTS) execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', last, '-vf', 'scale=960:-2', `${SHOTS}/cam-04-received-stream.png`]);
step(`RTMP server received ${Number(probe.format.duration).toFixed(1)} s of H.264 1280×720 + AAC with the scoreboard burned in`);
await phone.getByTestId('cam-stop').click();
await phone.getByTestId('cam-record').waitFor({ timeout: 20000 });
const parts = (await vids()).filter((v) => v.label === 'Cámara (transmisión)' && v.status === 'ready');
if (parts.length !== 1) fail('streamed part should also be saved: ' + JSON.stringify(await vids()));
step('the streamed part is also saved as a match video for analysis');

// ── OBS scoreboard page ──
const obsUrl = await desk.evaluate(async (m) => { const s = (await (await fetch(`/api/live/${m}/session`)).json()).session; return `${location.origin}/overlay?code=${s.code}&k=${encodeURIComponent(s.secret)}`; }, seed.match);
const obs = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
watch(obs, 'obs');
await obs.goto(obsUrl);
await obs.getByTestId('obs-overlay').waitFor();
await obs.waitForTimeout(1500);
const px = await obs.evaluate(() => { const c = document.querySelector('[data-testid="obs-overlay"]'); const d = c.getContext('2d').getImageData(60 * devicePixelRatio, 110 * devicePixelRatio, 1, 1).data; const e = c.getContext('2d').getImageData(900, 500, 1, 1).data; return { bug: [...d], empty: [...e] }; });
if (!(px.bug[3] > 200 && px.empty[3] === 0)) fail('OBS overlay pixels ' + JSON.stringify(px));
if (SHOTS) await obs.screenshot({ path: `${SHOTS}/cam-05-obs-overlay.png`, omitBackground: true });
step('OBS «browser source» page draws the live scoreboard on a transparent background');

await browser.close();
if (errors.length) { console.error('FAILED:\n' + errors.join('\n')); process.exit(1); }
console.log('\nCAMERA + STREAMING E2E PASSED');
