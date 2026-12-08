// Videoteca + active vision model E2E: batch analysis → status → player with detections → calibration + camera
// profile → new active version makes results «Desactualizado» → Reanalizar → Medir rendimiento → delete.
// Usage: node e2e/vision-library.mjs [baseUrl] [screenshotDir]   (app with the vision module; `ffmpeg` on PATH)
// VIDEO=<file> analyses that video instead of a generated one. Without MODEL_READY=1 a tiny model is trained first
// (CPU, a few seconds): it exercises the pipeline, it does not detect anything meaningful.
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-e2e-vlib-'));
let sample = process.env.VIDEO;
if (!sample) {
  sample = path.join(tmp, 'partido.mp4');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=8',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', sample]);
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1500, height: 960 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|404|409)|WebSocket/.test(m.text())) errors.push(`console: ${m.text()}`); });
page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'Gimnasio, detrás del fondo' : undefined));
const shot = async (name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const until = async (fn, ms, what) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return; await page.waitForTimeout(500); } fail(`timeout: ${what}`); };
// API helper running inside the page (same session cookie).
const api = (m, u, b) => page.evaluate(async ([m, u, b]) => {
  const r = await fetch(u, { method: m, headers: { 'content-type': 'application/json', 'x-vision': '1' }, body: b ? JSON.stringify(b) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${m} ${u} ${r.status} ${JSON.stringify(j)}`);
  return j;
}, [m, u, b]);
const waitJob = async (id, ms = 600_000) => { let j; await until(async () => { j = (await api('GET', `/api/vision/jobs/${id}`)).job; return !['queued', 'running'].includes(j.status); }, ms, `job ${id}`); return j; };

async function tinyVersion() {
  const v = (await page.evaluate(async (bytes) => {
    const fd = new FormData(); fd.append('label', 'entrenamiento'); fd.append('file', new Blob([new Uint8Array(bytes)]), 'v.mp4');
    const r = await fetch('/api/vision/videos', { method: 'POST', headers: { 'x-vision': '1' }, body: fd });
    return r.json();
  }, [...fs.readFileSync(sample)])).video;
  await waitJob((await api('POST', `/api/vision/videos/${v.id}/extract`, { every: 30, maxFrames: 8 })).job.id);
  for (const f of (await api('GET', `/api/vision/frames?video=${v.id}`)).frames) {
    await api('PUT', `/api/vision/frames/${f.id}/labels`, { status: 'reviewed', boxes: [{ c: 0, x: 0.48, y: 0.38, w: 0.04, h: 0.06 }, { c: 1, x: 0.3, y: 0.45, w: 0.08, h: 0.35 }] });
  }
  const j = await waitJob((await api('POST', '/api/vision/train', { size: 'n', base: 'scratch', epochs: 1, imgsz: 160, batch: 4, workers: 0, patience: 0 })).job.id);
  if (j.status !== 'done') fail(`training: ${JSON.stringify(j.error)}`);
  await api('POST', `/api/vision/models/${j.result.versionId}/activate`, {});
  return j.result.versionId;
}

try {
  await page.goto(BASE);
  await page.evaluate(async (stamp) => {
    const post = async (u, b) => { const r = await fetch('/api' + u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); const j = await r.json(); if (!r.ok) throw new Error(u + JSON.stringify(j)); return j; };
    await post('/auth/register', { organizationName: 'Borregos Videoteca', displayName: 'Analista', email: `vlib-${stamp}@club.test`, password: 'a-very-safe-password' });
    const season = (await post('/seasons', { name: '2026/27', startsOn: '2026-08-01', endsOn: '2027-06-30' })).season.id;
    const home = (await post('/teams', { name: 'Borregos Monterrey', shortName: 'BOR', isOwnTeam: true, color: '#0f47c9' })).team.id;
    const away = (await post('/teams', { name: 'Halcones', shortName: 'HAL', color: '#d0632b' })).team.id;
    await post('/matches', { seasonId: season, homeTeamId: home, awayTeamId: away, scheduledAt: new Date().toISOString(), competition: 'Liga' });
  }, stamp);
  await api('POST', '/api/vision/module/start', {});
  const v1 = process.env.MODEL_READY ? (await api('GET', '/api/vision/models')).active : await tinyVersion();
  if (!v1) fail('no active version');
  step(`active model version ${v1}`);

  // ── Two videos in the Videoteca ──
  await page.goto(BASE + '/videos');
  for (const label of ['Cámara fondo', 'Cámara fondo (2.º set)']) {
    await page.getByRole('button', { name: 'Añadir video' }).click();
    await page.getByLabel('Nombre de la fuente').fill(label);
    await page.getByTestId('video-file').setInputFiles(sample);
    await page.getByRole('button', { name: 'Subir', exact: true }).click();
    await page.getByTestId('video-row').filter({ hasText: label }).filter({ hasText: 'Listo' }).waitFor({ timeout: 60_000 });
  }
  const rows = page.getByTestId('video-row');
  await until(async () => (await page.getByTestId('analysis-cell').filter({ hasText: 'Sin analizar' }).count()) === 2, 30_000, 'status «Sin analizar»');
  step('Videoteca shows «Sin analizar» on both videos');

  // ── Batch analysis ──
  await rows.nth(0).getByRole('checkbox').check();
  await rows.nth(1).getByRole('checkbox').check();
  await shot('l01-selected');
  await page.getByTestId('analyze-selected').click();
  await until(async () => (await page.locator('[data-testid="analysis-cell"][data-state="running"], [data-testid="analysis-cell"][data-state="queued"]').count()) >= 1, 20_000, 'queued / running');
  await shot('l02-analyzing');
  await until(async () => (await page.locator('[data-testid="analysis-cell"][data-state="done"]').count()) === 2, 900_000, 'both analysed');
  if ((await page.getByTestId('analysis-cell').first().innerText()).indexOf(v1) < 0) fail('version not shown');
  step('batch: both videos analysed one after the other («Analizado · v…»)');
  await shot('l03-analyzed');

  // ── Player with detections + calibration ──
  await rows.filter({ hasText: 'Cámara fondo (2.º set)' }).getByTestId('open-vision').click();
  await page.getByTestId('vp-state').getByText('Al día').waitFor();
  await page.getByTestId('vp-version').getByText(v1).waitFor();
  await page.getByTestId('vp-ball').getByText(/% de los fotogramas/).waitFor();
  await page.getByTestId('calibrate').click();
  await page.getByTestId('vp-handle-0').waitFor();
  const h0 = await page.getByTestId('vp-handle-0').boundingBox();
  await page.mouse.move(h0.x + h0.width / 2, h0.y + h0.height / 2);
  await page.mouse.down();
  await page.mouse.move(h0.x + 30, h0.y + 10, { steps: 5 });
  await page.mouse.up();
  await shot('l04-calibrating');
  await page.getByTestId('cal-save').click();
  await page.getByTestId('vp-calibration').getByText(/Calibrada a mano/).waitFor();
  // The court is drawn on the canvas once calibrated.
  const ink = await page.getByTestId('vp-canvas').evaluate((c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) n += d[i] ? 1 : 0; return n; });
  if (ink < 500) fail(`court not drawn (${ink} px)`);
  await page.getByRole('button', { name: 'Guardar como cámara' }).click();
  await page.getByTestId('vp-calibration').locator('b', { hasText: 'Gimnasio, detrás del fondo' }).waitFor();
  step('player page: detections + calibration by dragging, court drawn, saved as camera «Gimnasio, detrás del fondo»');
  await shot('l05-player');

  // Same camera on the other video, in one click.
  await page.goto(BASE + '/videos');
  await rows.filter({ hasText: /^Cámara fondo$|Cámara fondo\s/ }).first().getByTestId('open-vision').click();
  await page.getByLabel('Usar una cámara guardada').selectOption({ label: 'Gimnasio, detrás del fondo' });
  await page.getByTestId('vp-calibration').locator('b', { hasText: 'Gimnasio, detrás del fondo' }).waitFor();
  step('camera profile applied to the other video');

  // ── A new active version: «Desactualizado» → Reanalizar ──
  const v2 = process.env.MODEL_READY ? null : await tinyVersion();
  if (v2) {
    await page.goto(BASE + '/videos');
    await until(async () => (await page.locator('[data-testid="analysis-cell"][data-state="stale"]').count()) === 2, 30_000, 'stale after activating');
    await shot('l06-stale');
    await page.getByTestId('reanalyze').first().click();
    await until(async () => (await page.locator('[data-testid="analysis-cell"][data-state="done"]').count()) === 1, 900_000, 'reanalysed');
    if ((await page.locator('[data-testid="analysis-cell"][data-state="done"]').innerText()).indexOf(v2) < 0) fail('new version not shown');
    step(`activating ${v2} marks both «Desactualizado»; Reanalizar → «Analizado · ${v2}»`);
  }

  // ── Medir rendimiento ──
  await page.goto(BASE + '/vision/training?tab=module');
  await page.getByTestId('bench-panel').getByLabel('Video para medir').selectOption({ index: 1 });
  await page.getByTestId('bench-start').click();
  await page.getByTestId('bench-stages').waitFor({ timeout: 600_000 });
  const stages = await page.getByTestId('bench-stages').locator('tbody tr').count();
  if (stages < 8) fail(`bench stages: ${stages}`);
  step(`Medir rendimiento: ${stages} stages, GPU / memory / estimates shown`);
  await shot('l07-bench');

  // ── Deleting a video deletes its results ──
  await page.goto(BASE + '/videos');
  const gone = await page.getByTestId('video-row').filter({ hasText: 'Cámara fondo (2.º set)' });
  const vid = await gone.getByTestId('open-vision').getAttribute('href').then((h) => h.split('/')[2]);
  await gone.getByRole('button', { name: 'Más acciones' }).click();
  await page.getByRole('menuitem', { name: 'Eliminar' }).click();
  await gone.waitFor({ state: 'detached' });
  const r = await page.evaluate(async (id) => (await fetch(`/api/vision/library/${id}/analysis`)).status, vid);
  if (r !== 404) fail(`analysis still reachable after delete: ${r}`);
  step('deleting the video removes its detections');

  // ── Phone width ──
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() })).newPage();
  await phone.goto(BASE + '/videos');
  await phone.getByTestId('video-row').first().waitFor();
  const over = await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  if (over > 1) fail(`phone overflow ${over}px`);
  step('phone: Videoteca without horizontal scroll');

  if (errors.length) fail(errors.join('\n'));
  console.log('\nvision library e2e OK');
} finally {
  await browser.close();
}
