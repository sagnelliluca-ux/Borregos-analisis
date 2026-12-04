// Video analysis E2E: upload → sync → search → jump → play all → clips → playlists → export → player page → iPad.
// Usage: node e2e/video.mjs [baseUrl] [screenshotDir]   (app running; needs `ffmpeg` on PATH to make the sample video)
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const BASE = process.argv[2] ?? 'http://localhost:4173';
const SHOTS = process.argv[3];
const stamp = Date.now();
const errors = [];
const step = (s) => console.log('✓', s);
const fail = (m) => { throw new Error(m); };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// 90 s sample with the elapsed seconds drawn on every frame (testsrc), so screenshots show the position.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-e2e-video-'));
const sample = path.join(tmp, 'partido.mp4');
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=90',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', sample]);

const browser = await chromium.launch();
function watch(page, name) {
  page.on('pageerror', (e) => errors.push(`${name} pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|404|409)|WebSocket/.test(m.text())) errors.push(`${name} console: ${m.text()}`); });
  page.on('dialog', (d) => d.accept());
}
const shot = async (page, name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const videoTime = (page) => page.getByTestId('video').evaluate((v) => ({ t: v.currentTime * 1000, paused: v.paused }));

const desk = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
watch(desk, 'desktop');
await desk.goto(BASE);

// ── Seed: account, season, teams, roster, match and the scouted events ──
// Real moments in the footage (s) and the evaluation; each op is registered `delay(skill)` later, as a scout would.
const DELAY = { serve: 1500, reception: 1500, attack: 2000 };
const PRE = { serve: 1500, reception: 2500, attack: 3000 };
const seed = await desk.evaluate(async ({ stamp, DELAY }) => {
  const post = async (u, b, m = 'POST') => {
    const r = await fetch('/api' + u, { method: m, headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    const j = await r.json();
    if (!r.ok) throw new Error(u + ' ' + JSON.stringify(j));
    return j;
  };
  await post('/auth/register', { organizationName: 'Borregos Video', displayName: 'Analista', email: `video-${stamp}@club.test`, password: 'a-very-safe-password' });
  const season = (await post('/seasons', { name: '2026/27', startsOn: '2026-08-01', endsOn: '2027-06-30' })).season.id;
  const home = (await post('/teams', { name: 'Borregos Monterrey', shortName: 'BOR', isOwnTeam: true, color: '#0f47c9' })).team.id;
  const away = (await post('/teams', { name: 'Halcones', shortName: 'HAL', color: '#d0632b' })).team.id;
  const players = {};
  for (const [f, l, pos, n] of [['Carlos', 'Vega', 'setter', 1], ['Diego', 'Ruiz', 'outside_hitter', 5], ['Miguel', 'Soto', 'opposite', 9]]) {
    const p = (await post('/players', { firstName: f, lastName: l, primaryPosition: pos })).player.id;
    await post(`/teams/${home}/roster`, { seasonId: season, playerId: p, jerseyNumber: n, position: pos });
    players[l] = p;
  }
  const T0 = Date.now() - 15 * 60_000; // footage starts 10 s after T0
  const match = (await post('/matches', { seasonId: season, homeTeamId: home, awayTeamId: away, scheduledAt: new Date(T0).toISOString(), competition: 'Liga' })).match.id;
  const dev = crypto.randomUUID(); let seq = 0;
  const op = (createdMs, payload) => ({ id: crypto.randomUUID(), deviceId: dev, deviceSeq: seq++, createdAt: new Date(createdMs).toISOString(), payload });
  const act = (videoS, side, player, skill, evaluation) => op(T0 + 10_000 + videoS * 1000 + DELAY[skill], { type: 'action', side, playerId: player ? players[player] : null, skill, evaluation });
  const ops = [
    op(T0, { type: 'set.start', firstServe: 'H', lineups: { H: null, A: null } }),
    act(10, 'H', 'Vega', 'serve', 'ace'),
    act(25, 'H', 'Vega', 'serve', 'positive'), act(26.5, 'A', null, 'reception', 'positive'), act(29, 'A', null, 'attack', 'kill'),
    act(40, 'A', null, 'serve', 'neutral'), act(41.5, 'H', 'Ruiz', 'reception', 'positive'), act(44, 'H', 'Ruiz', 'attack', 'kill'),
    act(55, 'H', 'Soto', 'serve', 'error'),
    act(65, 'A', null, 'serve', 'positive'), act(66.5, 'H', 'Ruiz', 'reception', 'perfect'), act(69, 'H', 'Soto', 'attack', 'kill'),
  ];
  await post(`/live/${match}/ops`, { ops });
  return { match, players, firstServe: ops[1].id };
}, { stamp, DELAY });
const EXPECTED = [10, 25, 26.5, 29, 40, 41.5, 44, 55, 65, 66.5, 69].map((s) => s * 1000);
await desk.reload();
step('seeded season, roster, match and 11 scouted actions');

// ── Phase 1: library + chunked upload ──
await desk.getByRole('navigation').getByRole('link', { name: 'Videoteca' }).click();
await desk.getByRole('button', { name: 'Añadir video' }).click();
await desk.getByTestId('video-file').setInputFiles(sample);
await desk.getByRole('button', { name: 'Subir', exact: true }).click();
await desk.getByTestId('video-row').filter({ hasText: 'Listo' }).waitFor({ timeout: 30_000 });
const row = await desk.getByTestId('video-row').innerText();
if (!/01:30/.test(row)) fail('duration not shown: ' + row);
await shot(desk, 'video-01-library');
step('uploaded through the library (resumable chunks), duration 01:30 detected');

// ── Phase 2/3: open analysis, sync with one anchor ──
await desk.getByRole('link', { name: 'Ver', exact: true }).click();
await desk.getByTestId('results-summary').waitFor();
let summary = await desk.getByTestId('results-summary').innerText();
if (!/^11 acciones · 0 con video/.test(summary)) fail('before sync: ' + summary);
await desk.getByTestId('results').getByRole('listitem').first().getByRole('checkbox').check();
await desk.getByTestId('video').evaluate((v) => new Promise((r) => { v.addEventListener('seeked', r, { once: true }); v.currentTime = 10; }));
await desk.getByRole('tab', { name: 'Sincronización' }).click();
await desk.getByTestId('pin-sync').click();
await desk.getByTestId('synced-count').filter({ hasText: '11 / 11' }).waitFor();
await shot(desk, 'video-02-sync');
step('one anchor (first serve at 0:10) places all 11 actions in the video');

await desk.getByRole('tab', { name: /^Resultados/ }).click();
summary = await desk.getByTestId('results-summary').innerText();
if (!/^11 acciones · 11 con video/.test(summary)) fail('after sync: ' + summary);
const medias = await desk.getByTestId('result-play').evaluateAll((els) => els.map((e) => Number(e.dataset.mediaMs)));
medias.forEach((m, i) => { if (!near(m, EXPECTED[i], 1)) fail(`action ${i} at ${m}, expected ${EXPECTED[i]}`); });
step('every action maps to its true moment in the footage (registration delay per skill removed)');

// ── Click a result: jumps to pre-roll and plays ──
await desk.getByTestId('result-play').last().click(); // Soto kill at 69 s, attack pre-roll 3 s
await desk.waitForTimeout(400);
let vt = await videoTime(desk);
if (!near(vt.t, 69_000 - PRE.attack, 600) || vt.paused) fail(`jump: ${JSON.stringify(vt)}`);
await desk.waitForTimeout(3400);
await shot(desk, 'video-03-jump');
vt = await videoTime(desk);
if (!(vt.t >= 69_000)) fail('did not reach event ' + vt.t);
step(`clicking an action plays it from ${((69_000 - PRE.attack) / 1000).toFixed(1)} s through the event (highlighted)`);

// ── Phase 4: filters ──
const count = async () => Number((await desk.getByTestId('results-summary').innerText()).split(' ')[0]);
const filters = desk.getByLabel('Filtros de búsqueda');
await filters.getByRole('button', { name: /^Ataque/ }).click();
if ((await count()) !== 3) fail('attack filter ' + (await count()));
await filters.locator('label', { hasText: 'Diego Ruiz' }).getByRole('checkbox').check();
if ((await count()) !== 1) fail('attack + Ruiz ' + (await count()));
await filters.getByRole('button', { name: /^Punto \d/ }).click();
if ((await count()) !== 1) fail('attack + Ruiz + point');
await desk.getByRole('button', { name: 'Limpiar' }).click();
await filters.getByRole('button', { name: /^Recepción/ }).click();
await filters.getByRole('group', { name: 'Equipo' }).getByRole('button', { name: 'Propio' }).click();
if ((await count()) !== 2) fail('own receptions ' + (await count()));
await filters.locator('summary', { hasText: 'Más filtros' }).click(); // zones, tactical phase, rally, rival, dates
await filters.getByRole('group', { name: 'Rally' }).getByRole('button', { name: 'Ganado' }).click();
if ((await count()) !== 2) fail('own receptions won');
await desk.getByRole('button', { name: 'Limpiar' }).click();
await desk.getByRole('button', { name: 'Saques rivales' }).click();
if ((await count()) !== 2) fail('rival serves ' + (await count()));
step('combinable filters (skill, player, evaluation, team, rally result, collections) return the recorded actions');

// ── Phase 6: play all in sequence ──
await desk.locator('select').filter({ hasText: 'Esperar al usuario' }).selectOption('0');
await desk.locator('select').filter({ hasText: '1.25×' }).selectOption('2');
await desk.getByTestId('play-all').click();
await desk.getByTestId('queue-status').filter({ hasText: 'Secuencia 1 de 2' }).waitFor();
vt = await videoTime(desk);
if (!near(vt.t, 40_000 - PRE.serve, 800)) fail('play all first clip at ' + vt.t);
await desk.getByTestId('queue-status').filter({ hasText: 'Secuencia 2 de 2' }).waitFor({ timeout: 10_000 });
await desk.waitForTimeout(300);
vt = await videoTime(desk);
if (!(vt.t >= 65_000 - PRE.serve - 200 && vt.t <= 69_500)) fail('play all second clip at ' + vt.t);
await shot(desk, 'video-04-playall');
await desk.waitForFunction(() => document.querySelector('[data-testid=video]').paused, null, { timeout: 10_000 });
vt = await videoTime(desk);
if (!near(vt.t, 65_000 + 4000, 700)) fail('sequence should stop at the end of the last clip, at ' + vt.t);
step('PLAY ALL plays both rival serves in order with pre/post roll and stops at the end');

// ── Timeline: click a marker ──
await desk.getByRole('button', { name: 'Limpiar' }).click();
await desk.getByTestId('timeline').getByRole('button', { name: /Recepción Perfecta/ }).click();
await desk.waitForTimeout(300);
vt = await videoTime(desk);
if (!near(vt.t, 66_500 - PRE.reception, 600)) fail('timeline click at ' + vt.t);
step('timeline marker click seeks to that action');

// ── Phase 7: clip from the focused action ──
await desk.getByTestId('new-clip').click();
await desk.getByRole('button', { name: 'Guardar clip' }).click();
await desk.getByRole('tab', { name: 'Clips (1)' }).waitFor();
step('clip created from the action (a reference, no file copy)');

// ── Playlists + export ──
await desk.getByRole('tab', { name: /^Resultados/ }).click();
await desk.getByRole('button', { name: 'Saques rivales' }).click();
await desk.getByRole('button', { name: 'Guardar como lista' }).click();
await desk.getByRole('dialog').getByRole('button', { name: 'Guardar' }).click();
await desk.getByRole('tab', { name: 'Listas (1)' }).waitFor();
await desk.locator('.plist-head').getByRole('button', { name: 'Reproducir', exact: true }).click();
await desk.getByTestId('queue-status').filter({ hasText: 'Secuencia 1 de 2' }).waitFor();
await desk.locator('.plist-head').getByRole('button', { name: 'Exportar' }).click();
await desk.getByTestId('export-download').waitFor({ timeout: 90_000 });
const href = await desk.getByTestId('export-download').getAttribute('href');
const exp = await desk.evaluate(async (u) => { const r = await fetch(u); const b = await r.arrayBuffer(); return { status: r.status, type: r.headers.get('content-type'), size: b.byteLength }; }, href);
if (exp.status !== 200 || !/mp4/.test(exp.type) || exp.size < 20_000) fail('export file ' + JSON.stringify(exp));
await shot(desk, 'video-05-playlist-export');
step(`playlist saved, played, and exported as one MP4 (${(exp.size / 1024).toFixed(0)} KB)`);

// ── Player page + comparison ──
await desk.goto(`${BASE}/players/${seed.players.Ruiz}`);
await desk.getByTestId('player-video').getByText('Colecciones de video').waitFor();
const tiles = await desk.getByTestId('player-video').innerText();
if (!/Acciones\s*3/.test(tiles)) fail('player video tiles ' + tiles);
await desk.getByLabel('Jugador para comparar').selectOption({ label: '#9 Miguel Soto (BOR)' });
await desk.getByRole('button', { name: 'Comparar', exact: true }).click();
await desk.getByTestId('compare-table').waitFor();
const cmp = await desk.getByTestId('compare-table').innerText();
if (!/Diego Ruiz/.test(cmp) || !/Miguel Soto/.test(cmp) || !/Puntos de ataque\s*1\s*1/.test(cmp)) fail('compare ' + cmp);
await shot(desk, 'video-06-compare');
step('player page shows video stats and collections; comparison table between players');

// ── iPad joined by code: read-only video review ──
const sess = await desk.evaluate(async (id) => (await (await fetch(`/api/live/${id}/session`, { method: 'POST' })).json()).session, seed.match);
const ipad = await (await browser.newContext({ ...devices['iPad Pro 11'] })).newPage();
watch(ipad, 'ipad');
await ipad.goto(`${BASE}/join?code=${sess.code}&k=${encodeURIComponent(sess.secret)}`);
await ipad.waitForURL(/\/scout\//);
await ipad.goto(`${BASE}/scout/${seed.match}/video`);
await ipad.getByTestId('results-summary').filter({ hasText: '11 acciones · 11 con video' }).waitFor();
await ipad.getByTestId('result-play').first().click();
await ipad.waitForTimeout(500);
vt = await videoTime(ipad);
if (!near(vt.t, 10_000 - PRE.serve, 700)) fail('ipad jump ' + vt.t);
if (await ipad.getByTestId('pin-sync').count()) fail('ipad must be read-only');
await shot(ipad, 'video-07-ipad');
step('iPad (joined with code) searches and plays the match video, read-only');

await browser.close();
if (errors.length) { console.error('FAILED:\n' + errors.join('\n')); process.exit(1); }
console.log('\nVideo E2E passed');
