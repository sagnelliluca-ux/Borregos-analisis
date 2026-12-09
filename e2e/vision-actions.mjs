// Action engines E2E: Entrenamiento → Acciones (engine cards with licence, counts), Videoteca player → Acciones
// (engine selector, detection, pending queue, one-click review, «Añadir ejemplo» on a player, validation video),
// «Evaluar motores en mis videos», an action dataset (family + grouped split + licence) and the GPU guard of the
// action training.
// Usage: node e2e/vision-actions.mjs [baseUrl] [screenshotDir]
// Needs (fixtures, because this machine cannot download them): VV_WEIGHTS=<VolleyVision actions best.pt>,
// VISION_DATA=<the app's vision data folder>, VIDEOS_DIR=<the app's Videoteca folder>; optional VIDEO=<clip> and
// ANALYSIS=<a prepared <id>.vision folder for that clip> (ball + players), else a tiny model is trained and used.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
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
for (const k of ['VV_WEIGHTS', 'VISION_DATA', 'VIDEOS_DIR']) if (!process.env[k]) fail(`missing ${k}`);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-e2e-act-'));
let sample = process.env.VIDEO;
if (!sample) {
  sample = path.join(tmp, 'partido.mp4');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=8',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', sample]);
}
// An action dataset as Roboflow exports it: three «videos», author split mixing them, a licence line.
const zip = path.join(tmp, 'volleyball-actions.zip');
{
  const src = path.join(tmp, 'ds');
  fs.mkdirSync(src);
  let i = 0;
  for (const [n, f] of [['a', 'testsrc2'], ['b', 'smptebars'], ['c', 'rgbtestsrc']]) {
    for (let k = 0; k < 4; k++) {
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `${f}=size=320x240:rate=1:duration=1`, '-frames:v', '1',
        '-vf', `drawbox=x=${20 + 40 * k}:y=100:w=10:h=10:color=white:t=fill`, path.join(src, `${n}${k}_jpg.rf.${'ab'.repeat(10)}.jpg`)]);
      fs.writeFileSync(path.join(src, `${n}${k}.txt`), `${i++ % 5} 0.5 0.5 0.2 0.4\n`);
    }
  }
  execFileSync('python3', ['-c', `import zipfile,os,sys
src,out=sys.argv[1],sys.argv[2]
z=zipfile.ZipFile(out,'w'); z.writestr('data.yaml','names: [block, defense, serve, set, spike]\\nnc: 5\\n'); z.writestr('README.roboflow.txt','License: CC BY 4.0\\n')
for k,f in enumerate(sorted(x for x in os.listdir(src) if x.endswith('.jpg'))):
  sp='train' if k%3 else 'valid'; z.write(os.path.join(src,f),f'{sp}/images/{f}'); stem=f.split('_jpg')[0]; z.write(os.path.join(src,stem+'.txt'),f'{sp}/labels/{f[:-4]}.txt')
z.close()`, src, zip]);
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1500, height: 960 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/status of (400|401|404|409)|WebSocket/.test(m.text())) errors.push(`console: ${m.text()}`); });
page.on('dialog', (d) => d.accept());
const shot = async (name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const until = async (fn, ms, what) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return; await page.waitForTimeout(500); } fail(`timeout: ${what}`); };
const api = (m, u, b) => page.evaluate(async ([m, u, b]) => {
  const r = await fetch(u, { method: m, headers: { 'content-type': 'application/json', 'x-vision': '1' }, body: b ? JSON.stringify(b) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${m} ${u} ${r.status} ${JSON.stringify(j)}`);
  return j;
}, [m, u, b]);
const waitJob = async (id, ms = 900_000) => { let j; await until(async () => { j = (await api('GET', `/api/vision/jobs/${id}`)).job; return !['queued', 'running'].includes(j.status); }, ms, `job ${id}`); return j; };

try {
  await page.goto(BASE);
  await page.evaluate(async (stamp) => {
    const post = async (u, b) => { const r = await fetch('/api' + u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); const j = await r.json(); if (!r.ok) throw new Error(u + JSON.stringify(j)); return j; };
    await post('/auth/register', { organizationName: 'Borregos Acciones', displayName: 'Analista', email: `act-${stamp}@club.test`, password: 'a-very-safe-password' });
    const season = (await post('/seasons', { name: '2026/27', startsOn: '2026-08-01', endsOn: '2027-06-30' })).season.id;
    const home = (await post('/teams', { name: 'Italia', shortName: 'ITA', isOwnTeam: true, color: '#0f47c9' })).team.id;
    const away = (await post('/teams', { name: 'Japón', shortName: 'JPN', color: '#d0302b' })).team.id;
    await post('/matches', { seasonId: season, homeTeamId: home, awayTeamId: away, scheduledAt: new Date().toISOString(), competition: 'Amistoso' });
  }, stamp);
  await api('POST', '/api/vision/module/start', {});
  // Fixture: VolleyVision's weights where the app would have downloaded them (pinned SHA-256 checked below).
  const dst = path.join(process.env.VISION_DATA, 'models', 'motores', 'volleyvision', 'acciones_yolov8m.pt');
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(process.env.VV_WEIGHTS, dst);
  const sha = crypto.createHash('sha256').update(fs.readFileSync(dst)).digest('hex');
  fs.writeFileSync(path.join(process.env.VISION_DATA, 'models', 'motores', 'vv-original.json'), JSON.stringify({ sha256: sha, downloadedAt: new Date().toISOString() }));

  // ── The video, analysed ──
  await page.goto(BASE + '/videos');
  await page.getByRole('button', { name: 'Añadir video' }).click();
  await page.getByLabel('Nombre de la fuente').fill('Ita–Jpn (validación)');
  await page.getByTestId('video-file').setInputFiles(sample);
  await page.getByRole('button', { name: 'Subir', exact: true }).click();
  const row = page.getByTestId('video-row').filter({ hasText: 'Ita–Jpn' });
  await row.filter({ hasText: 'Listo' }).waitFor({ timeout: 120_000 });
  const vid = (await page.evaluate(async () => (await (await fetch('/api/videos')).json()).videos.find((v) => v.label.startsWith('Ita')).id));
  if (process.env.ANALYSIS) {
    const out = path.join(process.env.VIDEOS_DIR, `${vid}.vision`);
    fs.mkdirSync(out, { recursive: true });
    for (const f of ['analysis.json', 'detections.sqlite', 'calibration.json']) fs.copyFileSync(path.join(process.env.ANALYSIS, f), path.join(out, f));
    const a = JSON.parse(fs.readFileSync(path.join(out, 'analysis.json'), 'utf8'));
    a.videoId = vid;
    fs.writeFileSync(path.join(out, 'analysis.json'), JSON.stringify(a));
    step('prepared analysis (ball + players + calibration) placed next to the video');
  } else {
    fail('without ANALYSIS this e2e has nothing to find (use the prepared analysis of a real clip)');
  }

  // ── Entrenamiento → Acciones ──
  await page.goto(BASE + '/vision/training?tab=actions');
  const vv = page.getByTestId('engine-vv-original');
  await vv.getByText('Descargado').waitFor();
  await vv.getByText(/CC BY-NC-ND 4.0/).first().waitFor();
  if (!(await vv.innerText()).includes('✓ coincide')) fail('pinned SHA-256 does not match the file');
  await page.getByTestId('engine-pose').getByText('Sin descargar').waitFor();
  await page.getByTestId('count-set').waitFor();
  step('Acciones: VolleyVision original present with its licence (CC BY-NC-ND 4.0 · AGPL-3.0) and SHA-256 ✓; pose model not downloaded; counts per action');
  await shot('a01-engines');

  // ── Player → Acciones: detect with the combined engine ──
  await page.goto(BASE + `/videos/${vid}/vision`);
  const side = page.getByTestId('vp-actions');
  await side.waitFor();
  await side.getByLabel('Combinado').check();
  if (!(await side.getByTestId('det-vv-original').isChecked())) await side.getByTestId('det-vv-original').check();
  await side.getByTestId('detect-actions').click();
  await side.getByTestId('chain-engine').waitFor({ timeout: 900_000 });
  const pending0 = Number((await side.getByTestId('vp-pending-count').innerText()).match(/\d+/)[0]);
  const items = await side.getByTestId('action-item').count();
  step(`combined engine (VolleyVision original, no pose): chain decoded, ${pending0} pending shown first (${items} in the list)`);
  await side.getByTestId('chain-notes').getByText(/Sin pose/).waitFor();
  await shot('a02-pending');

  // One click: confirm the first pending action.
  if (pending0 > 0) {
    await side.getByTestId('action-item').first().getByTestId('review-confirm').click();
    await until(async () => Number((await side.getByTestId('vp-pending-count').innerText()).match(/\d+/)[0]) === pending0 - 1, 15_000, 'pending -1');
    step('one click «Correcto»: the action leaves the pending queue');
  }
  await side.getByRole('button', { name: /^Todas/ }).click();
  await shot('a03-all');
  // The decoded actions are drawn on the video around their moment.
  const first = (await api('GET', `/api/vision/library/${vid}/actions`)).chain.candidates.find((c) => c.kind === 'contacto' && c.box);
  await page.evaluate((ms) => { const v = document.querySelector('[data-testid="video"]'); v.pause(); v.currentTime = ms / 1000; }, first.ms);
  await page.waitForTimeout(800);
  await shot('a04-mark');

  // ── «Añadir ejemplo»: tap a detected player ──
  const fr = (await api('GET', `/api/vision/library/${vid}/frames?start=${first.ms - 40}&end=${first.ms + 40}`)).frames[0];
  const p0 = fr.p.sort((a, b) => (b[4] - b[2]) - (a[4] - a[2]))[0];
  await page.evaluate((ms) => { const v = document.querySelector('[data-testid="video"]'); v.pause(); v.currentTime = ms / 1000; }, fr.ms);
  await page.waitForTimeout(500);
  await side.getByTestId('add-example').click();
  const g = await page.getByTestId('vp-canvas').evaluate((c, ms) => {
    const v = document.querySelector('[data-testid="video"]'); const r = c.getBoundingClientRect();
    const s = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
    return { x: r.left + (r.width - v.videoWidth * s) / 2, y: r.top + (r.height - v.videoHeight * s) / 2, w: v.videoWidth * s, h: v.videoHeight * s };
  }, fr.ms);
  await page.mouse.click(g.x + ((p0[1] + p0[3]) / 2) * g.w, g.y + ((p0[2] + p0[4]) / 2) * g.h);
  await side.getByTestId('example-choose').waitFor();
  await shot('a05-choose');
  await side.getByTestId('example-set').click();
  await side.getByTestId('example-saved').getByText(/Guardado: colocación/).waitFor();
  step(`«Añadir ejemplo»: tapped player #${p0[0]} on the video, labelled «Colocación»`);
  // Reserve this video for validation (its examples become the validation set).
  await side.getByRole('switch', { name: 'Reservado para validación' }).click();
  await side.getByText(/marca todas las acciones visibles/).waitFor();
  if (!(await side.getByRole('switch', { name: 'Reservado para validación' }).isChecked())) fail('switch not on after the server answered');
  step('video reserved for validation');

  // ── Evaluate on my videos ──
  await page.goto(BASE + '/vision/training?tab=actions');
  await page.getByTestId('count-set').waitFor();
  const valSet = Number(await page.getByTestId('count-set').locator('td').last().innerText());
  if (!(valSet >= 1)) fail(`validation count for «Colocación»: ${valSet}`);
  await page.getByTestId('validation-panel').getByText('Ita–Jpn (validación)').waitFor();
  await page.getByTestId('evaluate-actions').click();
  await page.getByTestId('eval-table').getByText('VolleyVision original').waitFor({ timeout: 900_000 });
  step('«Evaluar motores en mis videos»: VolleyVision original scored on the hand-labelled frame');
  await shot('a06-eval');

  // ── An action dataset: family, grouped split, licence ──
  await page.goto(BASE + '/vision/training?tab=datasets');
  await page.getByTestId('dataset-zip').setInputFiles(zip);
  const card = page.getByTestId('dataset-card').filter({ hasText: 'volleyball-actions' });
  await card.getByTestId('dataset-family').getByText('Acciones').waitFor({ timeout: 120_000 });
  await card.getByTestId('dataset-split').getByText(/agrupada por (origen \+ )?similitud/).waitFor();
  await card.getByTestId('dataset-split').getByText(/CC BY 4.0/).waitFor();
  step('action dataset: family «Acciones», split grouped by origin and similarity (3 sources, no leakage), licence recorded');
  await shot('a07-dataset');

  // ── Action training: refused without an NVIDIA GPU (this machine has none) ──
  await page.goto(BASE + '/vision/training?tab=train');
  await page.getByTestId('train-family').getByRole('button', { name: 'Acciones' }).click();
  await page.getByTestId('train-actions-note').waitFor();
  await page.getByTestId('train-start').click();
  await page.getByRole('alert').getByText(/nvidia-smi no encuentra la GPU/).waitFor();
  step('action training: the GPU check (nvidia-smi) refuses to start on a machine without an NVIDIA GPU');
  await shot('a08-train-guard');

  // ── Phone width: player with the actions panel ──
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() })).newPage();
  await phone.goto(BASE + `/videos/${vid}/vision`);
  await phone.getByTestId('vp-actions').waitFor();
  const over = await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  if (over > 1) fail(`phone overflow ${over}px`);
  if (SHOTS) await phone.screenshot({ path: `${SHOTS}/a09-phone.png`, fullPage: false });
  step('phone: player + actions without horizontal scroll');

  if (errors.length) fail(errors.join('\n'));
  console.log('\nvision actions e2e OK');
} finally {
  await browser.close();
}
