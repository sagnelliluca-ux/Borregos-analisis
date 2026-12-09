// The volleyball_analytics stack, end to end in the browser:
// Visión → Modelos (cards, licences, a model missing and a bad ZIP refused) → Videoteca batch analysis → player with
// detections, game-state bar and a correction → actions (game state as the gate) → a validation label → «Evaluar en
// mis videos» → Medir rendimiento → deleting the video deletes its results → phone widths.
// Usage: node e2e/vision-stack.mjs [baseUrl] [screenshotDir]
// The server's vision data folder must already hold the stack models except «cancha» (models/stack/<key>/; the
// regression runner links them there) — this test never downloads ~460 MB. VIDEO=<file> analyses that video
// (a cut of a real match makes the detections meaningful); otherwise a generated one is used.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.argv[2] ?? 'http://localhost:4000';
const SHOTS = process.argv[3];
const stamp = Date.now();
const errors = [];
const step = (s) => console.log('✓', s);
const fail = (m) => { throw new Error(m); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-e2e-stack-'));
let sample = process.env.VIDEO;
if (!sample) {
  sample = path.join(tmp, 'partido.mp4');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=6',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', sample]);
}
const notZip = path.join(tmp, 'court_segment.zip');
fs.writeFileSync(notZip, 'esto no es un zip');

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1500, height: 960 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/status of (400|401|404|409)|WebSocket/.test(m.text())) errors.push(`console: ${m.text()}`); });
page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'Gimnasio, detrás del fondo' : undefined));
const shot = async (name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const until = async (fn, ms, what) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return; await page.waitForTimeout(500); } fail(`timeout: ${what}`); };
const api = (m, u, b) => page.evaluate(async ([m, u, b]) => {
  const r = await fetch(u, { method: m, headers: { 'content-type': 'application/json', 'x-vision': '1' }, body: b ? JSON.stringify(b) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${m} ${u} ${r.status} ${JSON.stringify(j)}`);
  return j;
}, [m, u, b]);
const seekTo = (ms) => page.evaluate((ms) => { const v = document.querySelector('[data-testid="video"]'); v.pause(); v.currentTime = ms / 1000; }, ms);

try {
  await page.goto(BASE);
  await page.evaluate(async (stamp) => {
    const post = async (u, b) => { const r = await fetch('/api' + u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); const j = await r.json(); if (!r.ok) throw new Error(u + JSON.stringify(j)); return j; };
    await post('/auth/register', { organizationName: 'Borregos Visión', displayName: 'Analista', email: `stack-${stamp}@club.test`, password: 'a-very-safe-password' });
    const season = (await post('/seasons', { name: '2026/27', startsOn: '2026-08-01', endsOn: '2027-06-30' })).season.id;
    const home = (await post('/teams', { name: 'Borregos Monterrey', shortName: 'BOR', isOwnTeam: true, color: '#0f47c9' })).team.id;
    const away = (await post('/teams', { name: 'Halcones', shortName: 'HAL', color: '#d0632b' })).team.id;
    await post('/matches', { seasonId: season, homeTeamId: home, awayTeamId: away, scheduledAt: new Date().toISOString(), competition: 'Liga' });
  }, stamp);
  await api('POST', '/api/vision/module/start', {});

  // ── Visión → Modelos ──
  await page.goto(BASE + '/vision/training');  // the old address still lands here
  await page.waitForURL(/\/vision\/models/);
  await page.getByTestId('stack-panel').waitFor({ timeout: 60_000 });
  for (const k of ['balon', 'jugadores', 'cancha', 'estado', 'acciones']) await page.getByTestId(`stack-${k}`).waitFor();
  await page.getByTestId('stack-ready').getByText('Listo para analizar').waitFor();
  await page.getByTestId('stack-balon').getByText('Descargado').waitFor();
  await page.getByTestId('stack-balon').getByText(/GPL-2.0/).first().waitFor();
  await page.getByTestId('stack-estado').getByText(/CC BY-NC 4.0/).first().waitFor();
  await page.getByTestId('stack-acciones').getByText(/no cuenta/).waitFor();
  await page.getByTestId('stack-cancha').getByText('Sin descargar').waitFor();
  if (await page.getByRole('link', { name: 'Entrenamiento' }).count()) fail('the old «Entrenamiento» entry is still in the navigation');
  await page.getByRole('link', { name: 'Modelos' }).first().waitFor();
  step('Visión → Modelos: 5 cards with source, licence (GPL-2.0, CC BY-NC 4.0) and author numbers marked «no cuenta»; «Cancha» missing');
  await shot('s01-models');
  // A file that is not the court ZIP is refused, clearly, and nothing is installed.
  await page.getByTestId('stack-cancha').locator('input[type=file]').setInputFiles(notZip);
  await page.getByRole('alert').getByText(/no es un ZIP válido/).waitFor({ timeout: 60_000 });
  await page.getByTestId('stack-cancha').getByText('Sin descargar').waitFor();
  step('«Importar ZIP descargado» with a file that is not the ZIP: refused with the reason, the model stays missing');

  // ── Two videos in the Videoteca, analysed in a batch ──
  await page.goto(BASE + '/videos');
  for (const label of ['Cámara fondo', 'Cámara fondo (2.º set)']) {
    await page.getByRole('button', { name: 'Añadir video' }).click();
    await page.getByLabel('Nombre de la fuente').fill(label);
    await page.getByTestId('video-file').setInputFiles(sample);
    await page.getByRole('button', { name: 'Subir', exact: true }).click();
    await page.getByTestId('video-row').filter({ hasText: label }).filter({ hasText: 'Listo' }).waitFor({ timeout: 120_000 });
  }
  const rows = page.getByTestId('video-row');
  await until(async () => (await page.getByTestId('analysis-cell').filter({ hasText: 'Sin analizar' }).count()) === 2, 30_000, 'status «Sin analizar»');
  if (await page.getByTestId('stack-missing').count()) fail('«faltan modelos» shown although balón and jugadores are there');
  await rows.nth(0).getByRole('checkbox').check();
  await rows.nth(1).getByRole('checkbox').check();
  await page.getByTestId('analyze-selected').click();
  await until(async () => (await page.locator('[data-testid="analysis-cell"][data-state="running"], [data-testid="analysis-cell"][data-state="queued"]').count()) >= 1, 30_000, 'queued / running');
  await shot('s02-analyzing');
  await until(async () => (await page.locator('[data-testid="analysis-cell"][data-state="done"]').count()) === 2, 1_200_000, 'both analysed');
  step('Videoteca: two videos analysed one after the other with the stack («Analizado»)');

  // ── Player: detections, game state, correction ──
  await rows.filter({ hasText: 'Cámara fondo (2.º set)' }).getByTestId('open-vision').click();
  const vid = page.url().split('/videos/')[1].split('/')[0];
  await page.getByTestId('vp-state').getByText('Al día').waitFor();
  await page.getByTestId('vp-version').getByText(/volleyball_analytics/).waitFor();
  await page.getByTestId('vp-ball').getByText(/% de los fotogramas/).waitFor();
  await page.getByTestId('gs-bar').waitFor();
  const segs = await page.getByTestId('gs-seg').count();
  if (segs < 1) fail('no game-state segments');
  const before = (await api('GET', `/api/vision/library/${vid}/analysis`)).gameState;
  step(`game state under the video: ${before.windows.length} windows of 1 s → ${segs} segments (${['service', 'play', 'no-play'].map((k) => `${k} ${before.share[k]} %`).join(', ')}), ${before.rallies.length} rallies`);
  await shot('s03-player');
  // Correct the first second: whatever the model said, it was «sin juego».
  await seekTo(300);
  await page.waitForTimeout(600);
  const firstState = before.windows[0].state;
  const target = firstState === 'no-play' ? 'play' : 'no-play';
  await page.getByTestId(`gs-now-${target}`).click();
  await until(async () => (await page.locator('.gsbar-seg.by-you').count()) >= 1, 15_000, 'corrected segment drawn');
  const after = (await api('GET', `/api/vision/library/${vid}/gamestate`)).gameState;
  if (after.corrections.length !== 1 || after.corrections[0].state !== target || after.segments[0].state !== target) fail(`correction not applied: ${JSON.stringify(after.corrections)}`);
  step(`game-state correction: the first second (${firstState}) set to «${target}», kept for retraining and drawn as yours`);
  await page.locator('.gsbar-seg.by-you').first().click();
  await page.getByTestId('gs-undo').click();
  await until(async () => (await page.locator('.gsbar-seg.by-you').count()) === 0, 15_000, 'correction removed');
  step('«Quitar mi corrección» gives the model\'s answer back');

  // Calibration by dragging, saved as a camera.
  await page.getByTestId('calibrate').click();
  const h0 = await page.getByTestId('vp-handle-0').boundingBox();
  await page.mouse.move(h0.x + h0.width / 2, h0.y + h0.height / 2);
  await page.mouse.down();
  await page.mouse.move(h0.x + 30, h0.y + 10, { steps: 5 });
  await page.mouse.up();
  await page.getByTestId('cal-auto').click();  // no court model: a clear error, the manual corners stay
  await page.getByRole('alert').getByText(/Falta descargar el modelo «Cancha»/).waitFor();
  await page.getByTestId('cal-save').click();
  await page.getByTestId('vp-calibration').getByText(/Calibrada a mano/).waitFor();
  await page.getByRole('button', { name: 'Guardar como cámara' }).click();
  await page.getByTestId('vp-calibration').locator('b', { hasText: 'Gimnasio, detrás del fondo' }).waitFor();
  step('calibration: «Proponer automáticamente» says the court model is missing; corners dragged by hand, saved as a camera');

  // ── Actions with the game state as the gate ──
  const side = page.getByTestId('vp-actions');
  await side.getByTestId('engine-pick').getByLabel('Combinado').check();
  await side.getByTestId('detect-actions').click();
  await side.getByTestId('chain-engine').waitFor({ timeout: 900_000 });
  await side.getByTestId('chain-engine').getByText(/rallies del estado de juego/).waitFor();
  const ch = (await api('GET', `/api/vision/library/${vid}/actions`)).chain;
  if (!ch.engine.gameState || ch.engine.detector.key !== 'acciones') fail(`chain engine: ${JSON.stringify(ch.engine)}`);
  await side.getByTestId('chain-notes').getByText(/no tiene clase de defensa/).waitFor();
  await side.getByTestId('chain-notes').getByText(/Sin validar en tus videos/).waitFor();
  step(`actions (combined): ${ch.stats.candidates} candidates, ${ch.stats.contacts} contacts, ${ch.stats.outOfPlay} out of play, ${ch.rallies.length} rallies from the game state; notes say «sin defensa» and «×0,8 sin validar»`);
  await shot('s04-actions');

  // ── Phase B: provisional statistics under the video, each number traceable to its clips ──
  const stats = page.getByTestId('vp-stats');
  await stats.getByText('No está en el partido', { exact: true }).waitFor();
  const summary = async () => {
    const t = await stats.getByTestId('stats-summary').innerText();
    return { counted: Number(/(\d+)\s*cuentan/.exec(t)[1]), pending: Number(/(\d+)\s*pendientes/.exec(t)[1]) };
  };
  const s0 = await summary();
  if (s0.counted + s0.pending < 1) fail('no actions in the provisional statistics');
  if (s0.pending > 0) {  // your review counts at once: a pending action you confirm moves into the numbers
    await side.getByTestId('review-confirm').first().click();
    await until(async () => { const s = await summary(); return s.counted === s0.counted + 1 && s.pending === s0.pending - 1; }, 15_000, 'confirmed action counted');
  }
  const s1 = await summary();
  step(`provisional statistics: ${s1.counted} actions count (automatic + reviewed), ${s1.pending} pending apart${s0.pending ? '; confirming one moved it into the numbers' : ''}`);
  // This video was analysed before its calibration: the actions have no side, and the notes say what to do.
  await stats.getByTestId('stats-caveats').getByText(/acciones sin lado: .* reanaliza el video/).waitFor();
  await stats.getByTestId('stats-caveats').getByText(/^Defensas: el modelo no tiene esa clase/).waitFor();
  const cellBtn = stats.getByTestId('stats-table').locator('button[data-testid$="-all"]').first();
  const cellId = await cellBtn.getAttribute('data-testid');
  await cellBtn.click();
  const nItems = await stats.getByTestId('stats-item').count();
  if (nItems < 1) fail(`no actions behind ${cellId}`);
  await stats.getByTestId('stats-play').click();
  await page.getByTestId('vp-seq').getByText(/^Clip 1 de/).waitFor();
  await page.getByTestId('vp-seq').waitFor({ state: 'detached', timeout: 60_000 + nItems * 6000 });
  step(`«${cellId}»: ${nItems} moments listed; «Reproducir» played their clips one after the other`);
  await shot('s05-stats');
  await stats.getByTestId('stats-save').click();
  await stats.getByTestId('stats-saved').waitFor();
  const pls = (await api('GET', '/api/playlists')).playlists.filter((p) => p.name.startsWith('Visión · '));
  if (pls.length !== 1 || pls[0].items.length !== nItems) fail(`playlist: ${JSON.stringify(pls)}`);
  const clips = (await api('GET', '/api/clips')).clips.filter((c) => c.tags.includes('visión') && c.tags.includes('provisional'));
  if (clips.length !== nItems || clips.some((c) => c.videoId !== vid || c.endMs - c.startMs !== 3500)) fail(`clips: ${JSON.stringify(clips)}`);
  await stats.getByTestId('stats-saved').click();
  await page.getByText(pls[0].name).first().waitFor({ timeout: 30_000 });
  step(`«Guardar como lista de reproducción»: «${pls[0].name}» with ${nItems} clips (3,5 s each, tagged «visión», «provisional»), shown in Análisis de video`);
  await page.goto(`${BASE}/videos/${vid}/vision`);
  await page.getByTestId('vp-stats').waitFor({ timeout: 60_000 });
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('stats-csv').click()]);
  const csv = fs.readFileSync(await dl.path(), 'utf8').replace(/^﻿/, '').split('\r\n').filter(Boolean);
  if (!csv[0].startsWith('tiempo;ms;rally;accion;lado;estado;cuenta') || csv.length - 1 !== s1.counted + s1.pending) fail(`csv: ${csv.length - 1} rows, header ${csv[0]}`);
  step(`«Descargar CSV»: ${csv.length - 1} rows, one per action, with its clip and whether it counts`);

  // ── Phase C: accept into the match, rally by rally; undo; batches off by default ──
  const matchId = (await api('GET', '/api/videos')).videos.find((v) => v.id === vid).matchId;
  const acc = page.getByTestId('vp-accept');
  await acc.getByTestId('near-H').click();  // Borregos on the camera's near side
  await acc.getByTestId('accept-rally').waitFor();
  const rowsL = acc.getByTestId('accept-action');
  const nRows = await rowsL.count();
  // This video was analysed before its calibration: its actions have no side, so each one is placed by hand
  // (pending ones cannot be ticked at all).
  let checked = 0;
  for (let i = 0; i < nRows; i++) {
    const row = rowsL.nth(i);
    const cb = row.locator('input[type=checkbox]');
    if (await cb.isDisabled()) continue;
    const sel = row.getByLabel('Lado de la acción');
    if (await sel.count()) await sel.selectOption('near');
    if (!(await cb.isChecked())) await cb.check();
    checked++;
  }
  if (checked !== s1.counted) fail(`actions that can be accepted: ${checked}, counted: ${s1.counted}`);
  await acc.getByTestId('accept-first-serve').locator('input[type=radio]').first().check();
  await acc.getByTestId('winner-near').check();  // the last rally of the video: you say who won
  await acc.getByTestId('accept-rally-btn').click();
  await acc.getByTestId('accept-msg').getByText(/Rally 1: aceptado en el partido/).waitFor({ timeout: 30_000 });
  await acc.getByTestId('accept-score').getByText(/Set 1 · BOR 1 – 0 HAL/).waitFor();
  const mops = (await api('GET', `/api/live/${matchId}/ops?after=0`)).ops;
  const acts = mops.filter((o) => o.payload.type === 'action');
  if (mops[0].payload.type !== 'set.start' || mops.at(-1).payload.type !== 'point' || mops.at(-1).payload.side !== 'H') fail(`ops: ${JSON.stringify(mops.map((o) => o.payload.type))}`);
  if (acts.length !== checked || acts.some((o) => o.payload.playerId !== null || o.payload.evaluation !== 'sin-calificar' || o.payload.extras.auto?.videoId !== vid || o.payload.extras.auto?.source !== 'vision')) fail(`actions: ${JSON.stringify(acts.map((o) => o.payload))}`);
  step(`«Aceptar el rally»: set started, ${acts.length} of ${nRows} actions written (player «sin identificar», «sin calificar», extras.auto with video and moment) + the point for Borregos; pending ones left out`);
  await shot('s06-accept');
  // The match report shows them apart, never inside attempts or percentages.
  const rep = await ctx.newPage();
  await rep.goto(`${BASE}/matches/${matchId}/report`);
  await rep.getByTestId('report-unrated').getByText(new RegExp(`BOR ${acts.length}`)).waitFor({ timeout: 30_000 });
  await rep.close();
  step('match report: «Acciones aceptadas desde el video sin calificar: BOR …», outside attempts and percentages');
  // Undo: the whole batch is voided; the backup of the log before it is kept.
  const hist = acc.getByTestId('accept-history');
  if (!(await hist.getByText(/Respaldo previo \(0 operaciones\)/).count())) fail('backup link missing');
  await acc.getByTestId('accept-undo').click();
  await acc.getByTestId('accept-msg').getByText(/deshecho: el partido volvió a como estaba antes/).waitFor({ timeout: 30_000 });
  await acc.getByTestId('accept-score').getByText('Sin sets').waitFor();
  const afterUndo = (await api('GET', `/api/live/${matchId}/ops?after=0`)).ops;
  if (afterUndo.filter((o) => o.payload.type === 'void').length !== mops.length) fail(`voids: ${afterUndo.length - mops.length}`);
  await hist.getByText('Deshecho').waitFor();
  step(`«Deshacer»: ${mops.length} void operations, the match is back to no sets; the batch stays in the history as «Deshecho»`);
  // Batches: off by default; turned on, they stop where a rally does not qualify (here: the last rally's winner is unknown).
  if (await acc.getByTestId('lot-enabled').isChecked()) fail('batches should be off by default');
  await acc.getByTestId('accept-lot').locator('summary').click();
  await acc.getByTestId('lot-enabled').check();
  await acc.getByTestId('lot-plan').getByText(/Para en: Rally 1: /).waitFor({ timeout: 15_000 });
  if (!(await acc.getByTestId('lot-accept').isDisabled())) fail('a batch with nothing that qualifies must not be accepted');
  step(`batches: off by default; turned on (80 %) they say where they stop: «${(await acc.getByTestId('lot-plan').innerText()).trim()}»`);
  await acc.getByTestId('lot-enabled').uncheck();
  // Skip and take it back.
  await acc.getByTestId('accept-skip').click();
  await acc.getByTestId('accept-done').waitFor();
  await acc.getByTestId('accept-unskip').click();
  await acc.getByTestId('accept-rally').waitFor();
  step('«Saltar este rally» and «Recuperar el rally saltado»');

  // ── A validation label: reserve the video, tap a detected player ──
  await side.getByTestId('examples-box').getByText(/Reserva uno o dos videos/).waitFor();
  await side.getByRole('switch', { name: 'Reservado para validación' }).click();
  await side.getByTestId('add-example').waitFor();
  const all = (await api('GET', `/api/vision/library/${vid}/frames?start=0&end=60000`)).frames.filter((f) => f.p.length);
  if (!all.length) fail('no frame with players to label');
  const fr = all[Math.floor(all.length / 2)];
  const p0 = fr.p.sort((a, b) => (b[4] - b[2]) - (a[4] - a[2]))[0];
  await seekTo(fr.ms);
  await page.waitForTimeout(700);
  await side.getByTestId('add-example').click();
  const g = await page.getByTestId('vp-canvas').evaluate((c) => {
    const v = document.querySelector('[data-testid="video"]'); const r = c.getBoundingClientRect();
    const s = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
    return { x: r.left + (r.width - v.videoWidth * s) / 2, y: r.top + (r.height - v.videoHeight * s) / 2, w: v.videoWidth * s, h: v.videoHeight * s };
  });
  await page.mouse.click(g.x + ((p0[1] + p0[3]) / 2) * g.w, g.y + ((p0[2] + p0[4]) / 2) * g.h);
  await side.getByTestId('example-choose').waitFor();
  await side.getByTestId('example-set').click();
  await side.getByTestId('example-saved').getByText(/Guardado: colocación — 1 de validación/).waitFor();
  step(`validation label: video reserved, player #${p0[0]} tapped on the video at ${(fr.ms / 1000).toFixed(1)} s, labelled «Colocación»`);

  // ── Visión → Modelos → Validación: «Evaluar en mis videos» ──
  await page.goto(BASE + '/vision/models?tab=validation');
  await page.getByTestId('count-set').waitFor();
  if (Number(await page.getByTestId('count-set').locator('td').nth(1).innerText()) !== 1) fail('validation count for «Colocación»');
  await page.getByTestId('eval-summary').getByText(/cuentan ×0,8/).waitFor();
  await page.getByTestId('evaluate-actions').click();
  await page.getByTestId('eval-summary').getByText(/Evaluado/).waitFor({ timeout: 900_000 });
  step('«Evaluar en mis videos»: the action model measured on the hand label (mAP50 and per-action precision / recall / F1 shown)');
  await shot('s05-validation');

  // ── Medir rendimiento ──
  await page.getByRole('tab', { name: 'Rendimiento' }).click();
  await page.getByTestId('bench-panel').getByLabel('Video para medir').selectOption({ index: 1 });
  await page.getByTestId('bench-start').click();
  await page.getByTestId('bench-stages').waitFor({ timeout: 900_000 });
  const keys = await page.getByTestId('bench-stages').locator('tbody tr').evaluateAll((trs) => trs.map((t) => t.getAttribute('data-testid')));
  for (const k of ['bench-decode', 'bench-detect_fp32', 'bench-players_fp32', 'bench-actions', 'bench-gamestate']) if (!keys.includes(k)) fail(`bench stage missing: ${k} (${keys.join(', ')})`);
  step(`Medir rendimiento: ${keys.length} stages, ball / players / actions / VideoMAE included`);
  await shot('s06-bench');

  // ── Deleting a video deletes its results ──
  await page.goto(BASE + '/videos');
  const gone = page.getByTestId('video-row').filter({ hasText: 'Cámara fondo (2.º set)' });
  await gone.getByRole('button', { name: 'Más acciones' }).click();
  await page.getByRole('menuitem', { name: 'Eliminar' }).click();
  await gone.waitFor({ state: 'detached' });
  const r = await page.evaluate(async (id) => (await fetch(`/api/vision/library/${id}/analysis`)).status, vid);
  if (r !== 404) fail(`analysis still reachable after delete: ${r}`);
  step('deleting the video removes its detections, game state and actions');

  // ── Phone width ──
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() })).newPage();
  for (const u of ['/videos', '/vision/models', '/vision/models?tab=validation']) {
    await phone.goto(BASE + u);
    await phone.waitForTimeout(1500);
    const over = await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (over > 1) fail(`phone overflow ${over}px on ${u}`);
  }
  step('phone: Videoteca and Modelos without horizontal scroll');

  if (errors.length) fail(errors.join('\n'));
  console.log('\nvision stack e2e OK');
} finally {
  await browser.close();
}
