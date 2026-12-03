// Live recording E2E: camera (Chromium fake device) → recording streamed while scouting → actions placed automatically.
// Usage: node e2e/live-video.mjs [baseUrl] [screenshotDir]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.argv[2] ?? 'http://localhost:4173';
const SHOTS = process.argv[3];
const errors = [];
const step = (s) => console.log('✓', s);
const fail = (m) => { throw new Error(m); };
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 }, permissions: ['camera', 'microphone'] });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|404|409)|WebSocket/.test(m.text())) errors.push(`console: ${m.text()}`); });
page.on('dialog', (d) => d.accept());

await page.goto(BASE);
const seed = await page.evaluate(async (stamp) => {
  const post = async (u, b) => {
    const r = await fetch('/api' + u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    const j = await r.json(); if (!r.ok) throw new Error(u + ' ' + JSON.stringify(j)); return j;
  };
  await post('/auth/register', { organizationName: 'Borregos Live', displayName: 'Coach', email: `rec-${stamp}@club.test`, password: 'a-very-safe-password' });
  const season = (await post('/seasons', { name: '2026/27', startsOn: '2026-08-01', endsOn: '2027-06-30' })).season.id;
  const home = (await post('/teams', { name: 'Borregos Monterrey', shortName: 'BOR', isOwnTeam: true })).team.id;
  const away = (await post('/teams', { name: 'Águilas', shortName: 'AGU' })).team.id;
  const match = (await post('/matches', { seasonId: season, homeTeamId: home, awayTeamId: away, scheduledAt: new Date().toISOString() })).match.id;
  const dev = crypto.randomUUID();
  await post(`/live/${match}/ops`, { ops: [{ id: crypto.randomUUID(), deviceId: dev, deviceSeq: 0, createdAt: new Date().toISOString(), payload: { type: 'set.start', firstServe: 'H', lineups: { H: null, A: null } } }] });
  return { match, dev };
}, Date.now());
await page.reload();
await page.goto(`${BASE}/matches/${seed.match}/live`);
await page.getByText('Usar la cámara de este computador').click(); // inside «Cámaras y transmisión»
await page.getByTestId('live-recorder').getByRole('button', { name: 'Activar cámara' }).click();
await page.getByTestId('rec-start').click();
await page.getByTestId('rec-time').waitFor();
step('camera opened and recording started from the match centre');

// Scout an ace ~4 s into the recording (registered now; the serve happened 1.5 s earlier).
await page.waitForTimeout(4000);
const registered = await page.evaluate(async ({ match, dev }) => {
  const now = Date.now();
  const r = await fetch(`/api/live/${match}/ops`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ops: [{ id: crypto.randomUUID(), deviceId: dev, deviceSeq: 1, createdAt: new Date(now).toISOString(), payload: { type: 'action', side: 'H', playerId: null, skill: 'serve', evaluation: 'ace' } }] }) });
  if (!r.ok) throw new Error('op ' + r.status);
  return now;
}, seed);
await page.waitForTimeout(3500);
const net = await page.getByTestId('rec-net').innerText();
if (!/Subido [1-9]|Subido 0\.[1-9]/.test(net)) fail('chunks not streamed during recording: ' + net);
SHOTS && await page.screenshot({ path: `${SHOTS}/live-01-recording.png` });
step(`recording streams to the server while it runs (${net})`);

await page.getByTestId('rec-stop').click();
await page.getByTestId('rec-analyze').waitFor({ timeout: 30_000 });
const videos = await page.evaluate(async (m) => (await (await fetch(`/api/videos?matchId=${m}`)).json()).videos, seed.match);
const v = videos[0];
if (videos.length !== 1 || v.status !== 'ready' || v.source !== 'recording' || !v.originMs) fail('video ' + JSON.stringify(v));
if (!(v.durationMs > 6000 && v.durationMs < 12000)) fail('duration ' + v.durationMs);
const expected = registered - 1500 - v.originMs;
step(`recording saved (${(v.durationMs / 1000).toFixed(1)} s, origin on server clock); ace expected at ${(expected / 1000).toFixed(2)} s`);

await page.getByTestId('rec-analyze').click();
await page.getByTestId('results-summary').filter({ hasText: '1 acciones · 1 con video' }).waitFor();
const media = Number(await page.getByTestId('result-play').first().getAttribute('data-media-ms'));
if (Math.abs(media - expected) > 5) fail(`media ${media} vs ${expected}`);
if (expected < 2000 || expected > 4500) fail('ace should be ~2.5 s into the recording, got ' + expected);
await page.getByTestId('result-play').first().click();
await page.waitForTimeout(600);
const vt = await page.getByTestId('video').evaluate((el) => ({ t: el.currentTime * 1000, paused: el.paused, dur: el.duration }));
if (vt.paused || Math.abs(vt.t - Math.max(0, expected - 1500)) > 700) fail('playback ' + JSON.stringify(vt));
if (!Number.isFinite(vt.dur)) fail('recording is not seekable (no duration)');
SHOTS && await page.screenshot({ path: `${SHOTS}/live-02-analysis.png` });
step('the scouted ace is placed in the recording with no manual sync and plays from its pre-roll');

await browser.close();
if (errors.length) { console.error('FAILED:\n' + errors.join('\n')); process.exit(1); }
console.log('\nLive video E2E passed');
