// End-to-end smoke test for Phase 1 against a running app (default http://localhost:4173).
// Usage: node e2e/phase1.mjs [baseUrl] [screenshotDir]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.argv[2] ?? 'http://localhost:4173';
const SHOTS = process.argv[3];
const stamp = Date.now();
const errors = [];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => m.type() === 'error' && !/status of (401|409)/.test(m.text()) && errors.push(`console: ${m.text()}`));
page.on('dialog', (d) => d.accept());
const shot = async (name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
const step = (s) => console.log('✓', s);

await page.goto(BASE);
await page.getByRole('button', { name: 'New club? Create a workspace' }).click();
await page.getByLabel('Club / organization').fill('Lakeside Volley');
await page.getByLabel('Your name').fill('Marta Coach');
await page.getByLabel('Email').fill(`e2e-${stamp}@club.test`);
await page.getByLabel('Password').fill('a-very-safe-password');
await page.getByRole('button', { name: 'Create workspace' }).click();
await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
step('registered workspace and landed on dashboard');
await shot('01-dashboard-empty');

await page.getByRole('link', { name: 'Create a season' }).first().click();
await page.getByRole('button', { name: 'New season' }).click();
await page.getByLabel('Name').fill('2026/27');
await page.getByLabel('Starts').fill('2026-08-01');
await page.getByLabel('Ends').fill('2027-06-30');
await page.getByRole('button', { name: 'Save' }).click();
await page.getByRole('cell', { name: '2026/27' }).waitFor();
step('created season');

await page.getByRole('link', { name: 'Teams', exact: true }).click();
await page.getByRole('button', { name: 'New team' }).click();
await page.getByLabel('Team name').fill('Lakeside Lions');
await page.getByLabel('Short code (≤4)').fill('lak');
await page.getByLabel('Category').fill('Women Serie B1');
await page.getByLabel('This is one of our own teams').check();
await page.getByRole('button', { name: 'Create team' }).click();
await page.getByRole('heading', { name: 'Lakeside Lions' }).waitFor();
step('created own team');

const squad = [
  ['Sara', 'Bianchi', 'setter', 1], ['Giulia', 'Rossi', 'outside_hitter', 4], ['Elena', 'Conti', 'middle_blocker', 9],
  ['Chiara', 'Moretti', 'opposite', 11], ['Anna', 'Ferri', 'outside_hitter', 7], ['Marta', 'Galli', 'middle_blocker', 14],
  ['Laura', 'Neri', 'libero', 2],
];
for (const [first, last, pos, n] of squad) {
  await page.getByRole('button', { name: 'Add player' }).click();
  await page.getByRole('button', { name: 'New player' }).click();
  await page.getByLabel('First name').fill(first);
  await page.getByLabel('Last name').fill(last);
  await page.getByLabel('Primary position').selectOption(pos);
  await page.getByLabel('Height (cm)').fill(String(170 + n));
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Jersey number').fill(String(n));
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await page.getByRole('cell', { name: new RegExp(last) }).waitFor();
}
step('added 7 players to roster');

// Duplicate jersey number must be rejected with a clear message.
await page.getByRole('button', { name: 'Add player' }).click();
await page.getByRole('button', { name: 'New player' }).click();
await page.getByLabel('First name').fill('Dup');
await page.getByLabel('Last name').fill('Number');
await page.getByRole('button', { name: 'Continue' }).click();
await page.getByLabel('Jersey number').fill('9');
await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
await page.getByText('That jersey number is already taken on this roster').waitFor();
await page.getByLabel('Jersey number').fill('17');
await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
await page.getByRole('cell', { name: /Number/ }).waitFor();
step('duplicate jersey rejected, then saved with free number');
await shot('02-roster');

// Lineup: assign slots 1..6 in order, designate libero, save.
await page.getByRole('tab', { name: 'Starting lineup' }).click();
const order = ['Bianchi', 'Rossi', 'Conti', 'Moretti', 'Ferri', 'Galli'];
for (let s = 1; s <= 6; s++) {
  await page.getByRole('button', { name: new RegExp(`^Slot ${s}:`) }).click();
  await page.locator('.slot-pick button', { hasText: order[s - 1] }).click();
}
await page.locator('.slot-pick label', { hasText: 'Neri' }).locator('input').check();
await page.getByRole('button', { name: 'Save lineup' }).click();
await page.getByRole('button', { name: 'Saved ✓' }).waitFor();
step('saved valid default lineup');
await shot('03-lineup');

// Rotate preview and verify setter moved from slot 1 to slot 6.
await page.getByRole('button', { name: /Rotate/ }).click();
await page.getByRole('button', { name: /^Slot 6: #1 Bianchi/ }).waitFor();
step('rotate moves setter 1 → 6');

// Reload: lineup persisted server-side.
await page.reload();
await page.getByRole('tab', { name: 'Starting lineup' }).click();
await page.getByRole('button', { name: /^Slot 1: #1 Bianchi/ }).waitFor();
step('lineup persisted across reload');

await page.getByRole('link', { name: 'Players' }).click();
await page.getByLabel('Search players').fill('rossi');
await page.getByRole('link', { name: /Rossi/ }).click();
await page.getByRole('heading', { name: 'Giulia Rossi' }).waitFor();
await page.getByRole('cell', { name: 'Lakeside Lions' }).waitFor();
step('player profile shows team history');
await shot('04-player');

await page.getByRole('link', { name: 'Dashboard' }).click();
await page.locator('.stat', { hasText: 'Players' }).getByText('8').waitFor();
step('dashboard counts reflect real data');
await shot('05-dashboard');

await page.setViewportSize({ width: 820, height: 1180 });
await page.getByRole('link', { name: 'Teams', exact: true }).click();
await shot('06-tablet-teams');
const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
if (overflow) errors.push('horizontal overflow at tablet width');
step('tablet layout check');

await browser.close();
if (errors.length) {
  console.error('FAILED:\n' + errors.join('\n'));
  process.exit(1);
}
console.log('E2E PASSED');
