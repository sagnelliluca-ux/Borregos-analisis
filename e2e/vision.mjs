// Vision → Entrenamiento E2E: module ready → upload video → extract frames → label in the editor (keyboard)
// → import a YOLO zip → train (tiny, CPU) with live charts → version active → compare → retrain → cancel.
// Usage: node e2e/vision.mjs [baseUrl] [screenshotDir]
// Needs the app with the vision module available (Node server with VISION_PYTHON, or the .exe with the module installed),
// `ffmpeg` and `zip` on PATH. VIDEO=<file> uses that video instead of a generated one.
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-e2e-vision-'));
let sample = process.env.VIDEO;
if (!sample) {
  sample = path.join(tmp, 'entrenamiento.mp4');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=12',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', sample]);
}
// A tiny dataset in Roboflow's YOLO export layout.
const ds = path.join(tmp, 'ds');
for (const split of ['train', 'valid']) {
  fs.mkdirSync(path.join(ds, split, 'images'), { recursive: true });
  fs.mkdirSync(path.join(ds, split, 'labels'), { recursive: true });
  for (let i = 0; i < (split === 'train' ? 4 : 2); i++) {
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-ss', String(1 + i * 2), '-i', sample, '-frames:v', '1', '-y', path.join(ds, split, 'images', `${split}${i}.jpg`)]);
    fs.writeFileSync(path.join(ds, split, 'labels', `${split}${i}.txt`), '0 0.5 0.4 0.03 0.05\n1 0.3 0.6 0.08 0.3\n');
  }
}
fs.writeFileSync(path.join(ds, 'data.yaml'), 'names: [volleyball, person]\nnc: 2\n');
const zipFile = path.join(tmp, 'volleyball-yolo.zip');
execFileSync('zip', ['-qr', zipFile, '.'], { cwd: ds });

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1500, height: 960 } })).newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|404|409)|WebSocket/.test(m.text())) errors.push(`console: ${m.text()}`); });
page.on('dialog', (d) => d.accept());
const shot = async (name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const until = async (fn, ms, what) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return; await page.waitForTimeout(400); } fail(`timeout: ${what}`); };

try {
  await page.goto(BASE);
  await page.evaluate(async (stamp) => {
    const r = await fetch('/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ organizationName: 'Borregos Visión', displayName: 'Analista', email: `vision-${stamp}@club.test`, password: 'a-very-safe-password' }) });
    if (!r.ok) throw new Error(await r.text());
  }, stamp);

  // ── Sidebar entry and the module ──
  await page.goto(BASE + '/');
  await page.getByRole('link', { name: 'Entrenamiento' }).click();
  await page.getByRole('heading', { name: 'Entrenamiento', exact: true }).waitFor();
  await page.getByRole('tab', { name: 'Módulo' }).click();
  await page.getByTestId('module-panel').getByText(/Instalado|En marcha/).waitFor({ timeout: 90_000 });
  await page.getByTestId('gpu-badge').waitFor({ timeout: 60_000 });
  step('sidebar «Visión → Entrenamiento»; module installed and running');
  await shot('v01-module');

  // ── Upload and extract ──
  await page.getByRole('tab', { name: /Fotogramas/ }).click();
  await page.getByTestId('train-video-file').setInputFiles(sample);
  await page.getByTestId('extract-every').waitFor({ timeout: 60_000 });
  await page.getByTestId('extract-every').fill('60');
  await shot('v02-extract');
  await page.getByTestId('extract-start').click();
  await until(async () => (await page.getByTestId('frame-card').count()) >= 5, 60_000, 'frames extracted');
  const nFrames = await page.getByTestId('frame-card').count();
  step(`video uploaded, ${nFrames} frames extracted (one every 60)`);
  await shot('v03-frames');

  // ── Label editor ──
  await page.getByTestId('open-editor').click();
  await page.getByTestId('label-editor').waitFor();
  const svg = page.getByTestId('le-svg');
  const draw = async (x1, y1, x2, y2) => {
    const b = await svg.boundingBox();
    await page.mouse.move(b.x + b.width * x1, b.y + b.height * y1);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width * (x1 + x2) / 2, b.y + b.height * (y1 + y2) / 2, { steps: 4 });
    await page.mouse.move(b.x + b.width * x2, b.y + b.height * y2, { steps: 4 });
    await page.mouse.up();
  };
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(250);
    await page.keyboard.press('1');
    await draw(0.48, 0.38, 0.52, 0.44);
    await page.keyboard.press('2');
    await draw(0.25 + i * 0.05, 0.45, 0.33 + i * 0.05, 0.8);
    if (i === 0) {
      if ((await page.getByTestId('le-box').count()) !== 2) fail('two boxes expected');
      // Pressing 2 after drawing the ball picks the class of the next box: the ball stays a ball.
      const classes = await page.locator('.le-boxrow').allTextContents();
      if (!/^Balón/.test(classes[0].trim()) || !/^Jugador/.test(classes[1].trim())) fail(`box classes: ${classes.join(' | ')}`);
      // Tab selects a box; 3 turns it into «Red»; Ctrl+Z undoes it.
      await page.keyboard.press('Tab');
      await page.keyboard.press('3');
      await page.getByText('Red', { exact: true }).first().waitFor();
      await page.keyboard.press('Control+z');
      await shot('v04-editor');
    }
    await page.keyboard.press('Enter');
    await until(async () => (await page.getByTestId('le-pos').textContent())?.startsWith(`${i + 2} /`), 10_000, `frame ${i + 2}`);
  }
  step('4 frames labelled with the keyboard (1/2 class, drag to draw, Tab, 3, Ctrl+Z, Enter = reviewed + next)');
  await page.getByRole('link', { name: '← Fotogramas' }).click();
  await page.getByRole('button', { name: /Revisados 4/ }).waitFor();
  step('frame grid shows 4 reviewed');

  // ── Dataset zip ──
  await page.getByRole('tab', { name: 'Datasets' }).click();
  await page.getByTestId('dataset-zip').setInputFiles(zipFile);
  await page.getByTestId('dataset-card').waitFor({ timeout: 60_000 });
  const card = page.getByTestId('dataset-card');
  if ((await card.getByRole('combobox').nth(0).inputValue()) !== 'ball' || (await card.getByRole('combobox').nth(1).inputValue()) !== 'player') fail('class mapping guess');
  step('YOLO zip imported; classes mapped (volleyball → Balón, person → Jugador)');
  await shot('v05-datasets');

  // ── Train ──
  await page.getByRole('tab', { name: 'Entrenar' }).click();
  const form = page.getByTestId('train-form');
  await form.getByRole('button', { name: 'YOLO11n' }).click();
  await page.getByTestId('train-base').selectOption('scratch');
  await page.getByTestId('train-epochs').fill('3');
  await page.getByTestId('train-imgsz').selectOption('320');
  await form.getByLabel('Automático').uncheck();
  await page.getByTestId('train-batch').fill('4');
  await shot('v06-train-form');
  await page.getByTestId('train-start').click();
  await page.getByTestId('train-job').waitFor();
  await until(async () => (await page.getByTestId('chart-loss').locator('svg').count()) > 0, 180_000, 'first epoch on the chart');
  step('training started; live charts after the first epoch');
  await shot('v07-training');
  await page.getByText(/Listo: se guardó la versión v001/).waitFor({ timeout: 300_000 });
  if ((await page.getByTestId('chart-map').locator('path[stroke]').count()) < 2) fail('mAP chart lines');
  step('training finished → version v001');
  await shot('v08-trained');

  // ── Models ──
  await page.getByRole('tab', { name: 'Modelos' }).click();
  await page.getByTestId('version-row').first().getByText('Activa').waitFor();
  await page.getByTestId('version-row').first().getByRole('checkbox').check();
  await page.getByTestId('compare').click();
  await page.getByTestId('compare-result').getByRole('cell', { name: 'mAP50', exact: true }).waitFor({ timeout: 120_000 });
  step('v001 active (first version); fair re-evaluation on one validation set');
  await shot('v09-models');

  // ── Retrain with a correction, then cancel ──
  await page.getByRole('tab', { name: /Fotogramas/ }).click();
  await page.getByTestId('frame-card').nth(4).click();
  await page.getByTestId('label-editor').waitFor();
  await page.waitForTimeout(300);
  await page.keyboard.press('1');
  await draw(0.6, 0.3, 0.64, 0.36);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  await page.goto(BASE + '/vision/training?tab=train');
  await page.getByTestId('retrain').click();
  await page.getByTestId('train-cancel').waitFor({ timeout: 30_000 });
  await page.getByTestId('train-cancel').click();
  await page.getByTestId('train-job').getByText('Cancelado').waitFor({ timeout: 60_000 });
  step('one-click retrain with the new correction; cancelled');

  // ── Phone width: no horizontal overflow ──
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, storageState: await page.context().storageState() })).newPage();
  await phone.goto(BASE + '/vision/training?tab=frames');
  await phone.getByTestId('frame-grid').waitFor();
  const over = await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  if (over > 1) fail(`phone overflow ${over}px`);
  step('phone layout without horizontal scroll');

  if (errors.length) fail(errors.join('\n'));
  console.log('\nvision e2e OK');
} finally {
  await browser.close();
}
