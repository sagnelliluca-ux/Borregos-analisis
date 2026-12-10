// «Visión en vivo» E2E (phase E): the computer camera (Chromium fake device playing a real match clip) records the
// match; live vision follows that recording and the controller gets the actions it sees as suggestions; one tap plus
// the evaluation saves the action, marked as coming from the video.
// Usage: CAMERA=<clip.y4m> node e2e/vision-live.mjs <baseUrl> [screenshotDir]
// The server needs the vision module with the stack models (as for e2e/vision-stack.mjs); on a CPU-only machine start
// it with VISION_LIVE_MAX_LAG_MS=600000 so nothing is skipped for being late (a GPU keeps up without it).
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.argv[2] ?? 'http://localhost:4100';
const SHOTS = process.argv[3];
const CAMERA = process.env.CAMERA;
if (!CAMERA || !fs.existsSync(CAMERA)) throw new Error('CAMERA=<clip.y4m> is required');
const errors = [];
const step = (s) => console.log('✓', s);
const fail = (m) => { throw new Error(m); };
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${CAMERA}`] });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 }, permissions: ['camera', 'microphone'] });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/status of (400|401|404|409)|WebSocket/.test(m.text())) errors.push(`console: ${m.text()}`); });
page.on('dialog', (d) => d.accept());
const shot = async (p, name) => SHOTS && p.screenshot({ path: `${SHOTS}/${name}.png` });
const until = async (fn, ms, what) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return; await page.waitForTimeout(1000); } fail(`timeout: ${what}`); };
const api = (m, u, b) => page.evaluate(async ([m, u, b]) => {
  const r = await fetch(u, { method: m, headers: { 'content-type': 'application/json', 'x-vision': '1' }, body: b ? JSON.stringify(b) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${m} ${u} ${r.status} ${JSON.stringify(j)}`);
  return j;
}, [m, u, b]);

try {
  await page.goto(BASE);
  const seed = await page.evaluate(async (stamp) => {
    const post = async (u, b) => { const r = await fetch('/api' + u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); const j = await r.json(); if (!r.ok) throw new Error(u + JSON.stringify(j)); return j; };
    await post('/auth/register', { organizationName: 'Borregos Vivo', displayName: 'Analista', email: `vivo-${stamp}@club.test`, password: 'a-very-safe-password' });
    const season = (await post('/seasons', { name: '2026/27', startsOn: '2026-08-01', endsOn: '2027-06-30' })).season.id;
    const home = (await post('/teams', { name: 'Borregos Monterrey', shortName: 'BOR', isOwnTeam: true })).team.id;
    const away = (await post('/teams', { name: 'Halcones', shortName: 'HAL' })).team.id;
    for (const [team, n, last] of [[home, 16, 'Rossi'], [home, 8, 'Garza'], [away, 21, 'Ito'], [away, 2, 'Sato']]) {
      const p = (await post('/players', { firstName: 'Jugador', lastName: last, primaryPosition: 'outside_hitter' })).player.id;
      await post(`/teams/${team}/roster`, { seasonId: season, playerId: p, jerseyNumber: n, position: 'outside_hitter' });
    }
    const match = (await post('/matches', { seasonId: season, homeTeamId: home, awayTeamId: away, scheduledAt: new Date().toISOString() })).match.id;
    await post(`/live/${match}/ops`, { ops: [{ id: crypto.randomUUID(), deviceId: crypto.randomUUID(), deviceSeq: 0, createdAt: new Date().toISOString(),
      payload: { type: 'set.start', firstServe: 'A', lineups: { H: null, A: null }, media: { source: 'computer', stream: false } } }] });
    return { match };
  }, Date.now());
  await api('POST', '/api/vision/module/start', {});
  // The camera behind the court, saved once (as «Guardar como cámara» does after calibrating a video).
  const cam = (await api('POST', '/api/vision/cameras', { name: 'Transmisión, detrás del fondo',
    calibration: { corners: [[0.2398, 0.5069], [0.7695, 0.5028], [0.9492, 0.9486], [0.0695, 0.9292]], net: [[0.26, 0.41], [0.74, 0.41]] } })).camera;
  step('match in set 1 (Halcones serve), rosters with the shirt numbers of the clip, a saved camera');

  // ── Match centre: live vision on, with the saved camera ──
  await page.goto(`${BASE}/matches/${seed.match}/live`);
  const card = page.getByTestId('vision-live-card');
  await card.waitFor({ timeout: 60_000 });
  await card.getByRole('switch', { name: 'Visión en vivo' }).click();
  await card.getByTestId('vision-live-camera').locator(`option[value="${cam.id}"]`).waitFor({ state: 'attached', timeout: 60_000 });
  await card.getByTestId('vision-live-camera').selectOption(cam.id);
  await until(async () => { const s = (await api('GET', `/api/live/${seed.match}/vision`)).state; return s.armed && s.cameraProfileId === cam.id; }, 30_000, 'armed with the camera');
  // Switching it on loads the models ahead (not when the recording starts).
  await until(async () => (await api('GET', '/api/vision/live/warm')).warm.state === 'ready', 180_000, 'models loaded ahead');
  const warm = (await api('GET', '/api/vision/live/warm')).warm;
  step(`«Visión en vivo» on in the match centre with «${cam.name}»; models loaded ahead in ${warm.seconds} s (${warm.loaded.join(', ')})`);

  // ── The controller (same analyst, another tab) ──
  const ctl = await ctx.newPage();
  ctl.on('pageerror', (e) => errors.push(`controller pageerror: ${e.message}`));
  await ctl.goto(`${BASE}/scout/${seed.match}`);
  await ctl.getByTestId('vision-live').waitFor({ timeout: 60_000 });
  await ctl.getByTestId('vision-live-status').getByText(/esperando que la cámara grabe/).waitFor();
  step('controller: the «Cámara» strip says it waits for the camera to record');

  // ── Record with the computer camera (the fake device plays the clip) ──
  await page.locator('[data-testid="studio"][data-source="computer"]').waitFor();
  await page.getByTestId('live-recorder').getByRole('button', { name: 'Activar cámara' }).click();
  await page.getByTestId('rec-start').click();
  await page.getByTestId('rec-time').waitFor();
  const t0 = Date.now();
  await until(async () => !!(await api('GET', `/api/live/${seed.match}/vision`)).state.videoId, 30_000, 'session on the recording');
  const vid = (await api('GET', `/api/live/${seed.match}/vision`)).state.videoId;
  step(`recording started: live vision follows video ${vid.slice(0, 8)}…`);
  await card.getByTestId('vision-live-facts').getByText('Siguiendo la grabación').waitFor({ timeout: 60_000 });
  await ctl.getByTestId('vision-live-status').getByText(/fps/).waitFor({ timeout: 120_000 });
  // Record two passes of the clip (the fake camera loops it), then stop: the session finishes what it has.
  await page.waitForTimeout(Math.max(0, 16_000 - (Date.now() - t0)));
  await shot(page, 'v01-match-centre');
  await page.getByTestId('rec-stop').click();
  await page.getByTestId('rec-analyze').waitFor({ timeout: 120_000 });
  const videos = (await api('GET', `/api/videos?matchId=${seed.match}`)).videos;
  const v = videos.find((x) => x.id === vid);
  if (!v || v.status !== 'ready' || v.source !== 'recording') fail(`recording: ${JSON.stringify(v)}`);
  step(`recording stopped and saved (${(v.durationMs / 1000).toFixed(1)} s): the session took the rest of the file before the remux`);

  // ── A suggestion in the controller → one tap, then the evaluation ──
  const sug = ctl.getByTestId('vision-suggestion');
  await sug.first().waitFor({ timeout: 900_000 });
  const chain = (await api('GET', `/api/live/${seed.match}/vision`)).chain;
  const n = await sug.count();
  const text = (await sug.first().innerText()).replace(/\s+/g, ' ').trim();
  await shot(ctl, 'v02-controller-suggestions');
  step(`controller: ${n} suggestion(s) for the rally being played, e.g. «${text}» (${chain.candidates.length} touches seen, ${chain.windows.length} s of game state)`);
  const before = (await api('GET', `/api/live/${seed.match}/ops?after=0`)).ops.length;
  await sug.first().getByTestId('vision-suggestion-use').click();
  // Without a known team (no serve seen yet in the set) nothing is guessed: the scouter chooses team and player first.
  let chose = null;
  if (await ctl.getByTestId('vision-pending').count()) {
    if (await ctl.locator('.result-btn:not([disabled])').count()) fail('a team-less suggestion should not jump to the result');
    await ctl.locator('.side-toggle button', { hasText: 'BOR' }).click();
    await ctl.locator('.team-btn').click();
    chose = 'BOR';
    step('the suggestion had no team («¿equipo?»): the controller asked for it — BOR, «Equipo» — before the result');
  }
  const result = ctl.locator('.result-btn:not([disabled])').first();
  await result.waitFor();
  const evalLabel = (await result.locator('.label').innerText()).trim();
  await result.click();
  let mine;
  await until(async () => {
    const ops = (await api('GET', `/api/live/${seed.match}/ops?after=0`)).ops;
    mine = ops.slice(before).find((o) => o.payload.type === 'action');
    return !!mine;
  }, 30_000, 'action saved');
  const auto = mine.payload.extras?.auto;
  if (!auto || auto.source !== 'vision' || auto.videoId !== vid || auto.review !== 'confirmada' || !(auto.ms >= 0)) fail(`extras.auto: ${JSON.stringify(mine.payload)}`);
  if (chose && mine.payload.side !== 'H') fail(`the team chosen by the scouter: ${JSON.stringify(mine.payload)}`);
  step(`one tap + «${evalLabel}»: ${mine.payload.skill} for ${mine.payload.side === 'H' ? 'BOR' : 'HAL'}${mine.payload.playerId ? ' with its player' : ''} saved, extras.auto = vision · ${auto.engine} · ${(auto.ms / 1000).toFixed(2)} s in the recording · confirmada`);
  // Not suggested again.
  await ctl.waitForTimeout(1500);
  const again = await ctl.getByTestId('vision-suggestion').filter({ hasText: text.split(' ')[0] }).count();
  if (again >= n && n === 1) fail('the used suggestion is still shown');
  step('the suggestion used is not shown again');

  // ── The session ends with the recording; the module leaves «en vivo» ──
  await until(async () => ['ended', 'error'].includes((await api('GET', `/api/live/${seed.match}/vision`)).state.status?.state), 900_000, 'session ended');
  const st = (await api('GET', `/api/live/${seed.match}/vision`)).state.status;
  if (st.state !== 'ended') fail(`session: ${JSON.stringify(st)}`);
  step(`session ended: ${st.windows} s of game state (${st.windowsPlayed} in play, ${st.windowsGated} skipped as «sin juego», ${st.windowsDropped} dropped for being late), ${st.candidates} touches, ${st.fps ?? '—'} fps on this machine`);
  await shot(page, 'v03-match-centre-ended');
  await card.getByRole('switch', { name: 'Visión en vivo' }).click();
  await until(async () => !(await api('GET', `/api/live/${seed.match}/vision`)).state.armed, 15_000, 'off');
  step('«Visión en vivo» off');
  if (errors.length) fail(errors.join('\n'));
  console.log('\nvision live e2e OK');
} finally {
  await browser.close();
}
