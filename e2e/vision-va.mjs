// volleyball_analytics as one more action engine, E2E: Entrenamiento → Acciones (its card with licence, classes it
// lacks, «Importar ZIP descargado» when Google Drive refuses, the version it becomes in the family «Acciones», not
// activated), Módulo (optional component «Estado de juego», «Medir rendimiento» with the action detectors and
// VideoMAE), Videoteca player (combined engine with two detectors: disagreements, «sin contacto», a selection that
// cannot tell a dig).
// Usage: node e2e/vision-va.mjs [baseUrl] [screenshotDir]
// Needs fixtures: VV_WEIGHTS=<VolleyVision best.pt>, VA_ZIP=<action_detection.zip as on Google Drive>, VISION_DATA,
// VIDEOS_DIR, VIDEO=<clip>, ANALYSIS=<its prepared .vision folder>; optional DET_MODELS=<a models/ folder with a
// detection version> for «Medir rendimiento».
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.argv[2] ?? 'http://localhost:4000';
const SHOTS = process.argv[3];
const stamp = Date.now();
const errors = [];
const step = (s) => console.log('✓', s);
const fail = (m) => { throw new Error(m); };
for (const k of ['VV_WEIGHTS', 'VA_ZIP', 'VISION_DATA', 'VIDEOS_DIR', 'VIDEO', 'ANALYSIS']) if (!process.env[k]) fail(`missing ${k}`);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1500, height: 960 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/status of (400|401|404|409)|WebSocket/.test(m.text())) errors.push(`console: ${m.text()}`); });
page.on('dialog', (d) => d.accept());
const shot = async (name, full = false) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: full });
const api = (m, u, b) => page.evaluate(async ([m, u, b]) => {
  const r = await fetch(u, { method: m, headers: { 'content-type': 'application/json', 'x-vision': '1' }, body: b ? JSON.stringify(b) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${m} ${u} ${r.status} ${JSON.stringify(j)}`);
  return j;
}, [m, u, b]);

try {
  await page.goto(BASE);
  await page.evaluate(async (stamp) => {
    const post = async (u, b) => { const r = await fetch('/api' + u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); const j = await r.json(); if (!r.ok) throw new Error(u + JSON.stringify(j)); return j; };
    await post('/auth/register', { organizationName: 'Borregos VA', displayName: 'Analista', email: `va-${stamp}@club.test`, password: 'a-very-safe-password' });
    const season = (await post('/seasons', { name: '2026/27', startsOn: '2026-08-01', endsOn: '2027-06-30' })).season.id;
    const home = (await post('/teams', { name: 'Italia', shortName: 'ITA', isOwnTeam: true, color: '#0f47c9' })).team.id;
    const away = (await post('/teams', { name: 'Japón', shortName: 'JPN', color: '#d0302b' })).team.id;
    await post('/matches', { seasonId: season, homeTeamId: home, awayTeamId: away, scheduledAt: new Date().toISOString(), competition: 'Amistoso' });
  }, stamp);
  await api('POST', '/api/vision/module/start', {});
  const models = path.join(process.env.VISION_DATA, 'models');
  const dst = path.join(models, 'motores', 'volleyvision', 'acciones_yolov8m.pt');
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(process.env.VV_WEIGHTS, dst);
  fs.writeFileSync(path.join(models, 'motores', 'vv-original.json'), JSON.stringify({ sha256: crypto.createHash('sha256').update(fs.readFileSync(dst)).digest('hex'), downloadedAt: new Date().toISOString() }));
  if (process.env.DET_MODELS) {
    fs.cpSync(path.join(process.env.DET_MODELS, 'versiones'), path.join(models, 'versiones'), { recursive: true });
    fs.copyFileSync(path.join(process.env.DET_MODELS, 'active.json'), path.join(models, 'active.json'));
  }

  // ── The clip, analysed ──
  await page.goto(BASE + '/videos');
  await page.getByRole('button', { name: 'Añadir video' }).click();
  await page.getByLabel('Nombre de la fuente').fill('Ita–Jpn (validación)');
  await page.getByTestId('video-file').setInputFiles(process.env.VIDEO);
  await page.getByRole('button', { name: 'Subir', exact: true }).click();
  await page.getByTestId('video-row').filter({ hasText: 'Ita–Jpn' }).filter({ hasText: 'Listo' }).waitFor({ timeout: 120_000 });
  const vid = await page.evaluate(async () => (await (await fetch('/api/videos')).json()).videos.find((v) => v.label.startsWith('Ita')).id);
  const out = path.join(process.env.VIDEOS_DIR, `${vid}.vision`);
  fs.mkdirSync(out, { recursive: true });
  for (const f of ['analysis.json', 'detections.sqlite', 'calibration.json']) fs.copyFileSync(path.join(process.env.ANALYSIS, f), path.join(out, f));
  const a = JSON.parse(fs.readFileSync(path.join(out, 'analysis.json'), 'utf8'));
  a.videoId = vid;
  fs.writeFileSync(path.join(out, 'analysis.json'), JSON.stringify(a));

  // ── Entrenamiento → Acciones: the engine card ──
  await page.goto(BASE + '/vision/training?tab=actions');
  const va = page.getByTestId('engine-va-actions');
  await va.getByText('Sin descargar').waitFor();
  await va.getByTestId('download-va-actions').getByText(/5,4 MB de un ZIP de 13 MB/).waitFor();
  await va.getByText(/GPL-2.0 \(repositorio\) · AGPL-3.0/).first().waitFor();
  await va.getByTestId('partial-va-actions').getByText(/Sin defensa/).waitFor();
  await va.getByText(/no cuenta/).waitFor();
  step('VolleyballAnalytics card: 5,4 MB of a 13 MB ZIP, GPL-2.0 · AGPL-3.0, «sin defensa», author metrics marked «no cuenta»');
  await shot('v01-card');
  // Google Drive refused: «Importar ZIP descargado» (the steps are shown, the ZIP goes through the app's server).
  await va.getByTestId('manual-va-actions').locator('summary').click();
  await va.getByText(/Descargar de todos modos/).waitFor();
  await va.getByTestId('import-va-actions').setInputFiles(process.env.VA_ZIP);
  await va.getByText('Importado').waitFor({ timeout: 120_000 });
  await va.getByTestId('engine-version-va-actions').getByText(/v001 de la familia Acciones · no activa/).waitFor();
  if (!(await va.innerText()).includes('✓ coincide')) fail('pinned SHA-256 of the imported file does not match');
  const row = page.getByTestId('version-acciones:v001');
  await row.getByText('VolleyballAnalytics · v001').waitFor();
  await row.getByText('Importado').waitFor();
  await row.getByText(/autor, con fuga/).waitFor();
  await row.getByText('solo recepción').waitFor();
  if (await row.getByText('Activa', { exact: true }).count()) fail('the imported version must not activate itself');
  step('«Importar ZIP descargado»: only best.pt extracted, SHA-256 ✓, registered as v001 of «Acciones», not active');
  await shot('v02-imported', true);

  // ── Módulo: optional component and «Medir rendimiento» ──
  await page.goto(BASE + '/vision/training?tab=module');
  const comp = page.getByTestId('component-estado-de-juego');
  await comp.getByText('transformers==5.27.0').waitFor();
  const installed = (await comp.innerText()).includes('Instalado');
  step(`«Estado de juego» component: ${installed ? 'transformers already in this environment' : 'not installed, «Activar» offered'}; packages and expected size shown`);
  if (process.env.DET_MODELS) {
    await page.getByTestId('bench-start').click();
    await page.getByTestId('bench-actions_acciones_v001').waitFor({ timeout: 900_000 });
    if (installed) await page.getByTestId('bench-gamestate').waitFor();
    step(`«Medir rendimiento»: VolleyballAnalytics${installed ? ' and VideoMAE' : ''} measured (ms, weights and GPU memory columns)`);
    await page.getByTestId('bench-stages').scrollIntoViewIfNeeded();
    await shot('v03-bench', true);
  }

  // ── Player: combined with two detectors ──
  await page.goto(BASE + `/videos/${vid}/vision`);
  const side = page.getByTestId('vp-actions');
  await side.waitFor();
  await side.getByLabel('Combinado').check();
  await side.getByTestId('detector-checks').waitFor();
  for (const k of ['vv-original', 'acciones:v001']) if (!(await side.getByTestId(`det-${k}`).isChecked())) await side.getByTestId(`det-${k}`).check();
  // VolleyballAnalytics alone cannot tell a dig.
  await side.getByTestId('det-vv-original').uncheck();
  await side.getByTestId('no-dig').waitFor();
  await side.getByTestId('det-vv-original').check();
  if (await side.getByTestId('no-dig').count()) fail('dig hint should disappear with VolleyVision selected');
  step('combined: VolleyVision + VolleyballAnalytics chosen; with VolleyballAnalytics alone the app warns that digs are not covered');
  await side.getByTestId('detect-actions').click();
  await side.getByTestId('chain-engine').waitFor({ timeout: 900_000 });
  const engLine = await side.getByTestId('chain-engine').innerText();
  if (!engLine.includes('VolleyVision original') || !engLine.includes('VolleyballAnalytics · v001')) fail(`engines line: ${engLine}`);
  await side.getByTestId('chain-notes').getByText(/sin validar en tus videos/).waitFor();
  await side.getByTestId('opinions').first().waitFor();
  const noContact = await side.getByTestId('action-item').filter({ hasText: 'Sin contacto' }).count();
  if (noContact < 1) fail('no «sin contacto» pending item');
  const ch = (await api('GET', `/api/vision/library/${vid}/actions`)).chain;
  const dis = ch.candidates.filter((c) => c.flags.includes('motores en desacuerdo')).length;
  step(`chain: ${ch.candidates.length} candidates, ${dis} with engines in disagreement (each engine's opinion shown), ${noContact} «posible acción sin contacto» pending`);
  await shot('v04-player');

  // ── Phone width ──
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() })).newPage();
  for (const u of ['/vision/training?tab=actions', '/vision/training?tab=module', `/videos/${vid}/vision`]) {
    await phone.goto(BASE + u);
    await phone.waitForTimeout(1500);
    const over = await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (over > 1) fail(`phone overflow ${over}px on ${u}`);
  }
  step('phone: Acciones, Módulo and the player without horizontal scroll');

  if (errors.length) fail(errors.join('\n'));
  console.log('\nvolleyball_analytics e2e OK');
} finally {
  await browser.close();
}
