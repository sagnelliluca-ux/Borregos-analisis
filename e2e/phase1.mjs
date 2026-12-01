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
await page.getByRole('button', { name: 'Configurar un nuevo espacio' }).click();
await page.getByLabel('Programa / organización').fill('Lakeside Volley');
await page.getByLabel('Tu nombre').fill('Marta Coach');
await page.getByLabel('Correo electrónico').fill(`e2e-${stamp}@club.test`);
await page.getByLabel('Contraseña').fill('a-very-safe-password');
await page.getByRole('button', { name: 'Crear espacio' }).click();
await page.getByRole('heading', { name: /^Buen(os|as) / }).waitFor();
step('registered workspace and landed on dashboard');
await shot('01-dashboard-empty');

await page.getByRole('link', { name: 'Crear temporada' }).first().click();
await page.getByRole('button', { name: 'Nueva temporada' }).click();
await page.getByLabel('Nombre').fill('2026/27');
await page.getByLabel('Inicio').fill('2026-08-01');
await page.getByLabel('Fin').fill('2027-06-30');
await page.getByRole('button', { name: 'Guardar' }).click();
await page.getByRole('cell', { name: '2026/27' }).waitFor();
step('created season');

await page.getByRole('navigation').getByRole('link', { name: 'Equipos' }).click();
await page.getByRole('button', { name: 'Nuevo equipo' }).click();
await page.getByLabel('Nombre del equipo').fill('Lakeside Lions');
await page.getByLabel('Abreviatura (máx. 4)').fill('lak');
await page.getByLabel('Categoría').fill('Women Serie B1');
await page.getByLabel('Es un equipo de Borregos').check();
await page.getByRole('button', { name: 'Crear equipo' }).click();
await page.getByRole('heading', { name: 'Lakeside Lions' }).waitFor();
step('created own team');

const squad = [
  ['Sara', 'Bianchi', 'setter', 1], ['Giulia', 'Rossi', 'outside_hitter', 4], ['Elena', 'Conti', 'middle_blocker', 9],
  ['Chiara', 'Moretti', 'opposite', 11], ['Anna', 'Ferri', 'outside_hitter', 7], ['Marta', 'Galli', 'middle_blocker', 14],
  ['Laura', 'Neri', 'libero', 2],
];
for (const [first, last, pos, n] of squad) {
  await page.getByRole('button', { name: 'Añadir jugador' }).click();
  await page.getByRole('button', { name: 'Nuevo jugador' }).click();
  await page.getByLabel('Nombre', { exact: true }).fill(first);
  await page.getByLabel('Apellidos').fill(last);
  await page.getByLabel('Posición principal').selectOption(pos);
  await page.getByLabel('Estatura (cm)').fill(String(170 + n));
  await page.getByRole('button', { name: 'Continuar' }).click();
  await page.getByLabel('Número de camiseta').fill(String(n));
  await page.getByRole('dialog').getByRole('button', { name: 'Guardar' }).click();
  await page.getByRole('cell', { name: new RegExp(last) }).waitFor();
}
step('added 7 players to roster');

// Duplicate jersey number must be rejected with a clear message.
await page.getByRole('button', { name: 'Añadir jugador' }).click();
await page.getByRole('button', { name: 'Nuevo jugador' }).click();
await page.getByLabel('Nombre', { exact: true }).fill('Dup');
await page.getByLabel('Apellidos').fill('Number');
await page.getByRole('button', { name: 'Continuar' }).click();
await page.getByLabel('Número de camiseta').fill('9');
await page.getByRole('dialog').getByRole('button', { name: 'Guardar' }).click();
await page.getByText('Ese número de camiseta ya está en uso en esta plantilla').waitFor();
await page.getByLabel('Número de camiseta').fill('17');
await page.getByRole('dialog').getByRole('button', { name: 'Guardar' }).click();
await page.getByRole('cell', { name: /Number/ }).waitFor();
step('duplicate jersey rejected, then saved with free number');
await shot('02-roster');

// Lineup: assign slots 1..6 in order, designate libero, save.
await page.getByRole('tab', { name: 'Alineación inicial' }).click();
const order = ['Bianchi', 'Rossi', 'Conti', 'Moretti', 'Ferri', 'Galli'];
for (let s = 1; s <= 6; s++) {
  await page.getByRole('button', { name: new RegExp(`^Posición ${s}:`) }).click();
  await page.locator('.slot-pick button', { hasText: order[s - 1] }).click();
}
await page.locator('.slot-pick label', { hasText: 'Neri' }).locator('input').check();
await page.getByRole('button', { name: 'Guardar alineación' }).click();
await page.getByRole('button', { name: 'Guardada ✓' }).waitFor();
step('saved valid default lineup');
await shot('03-lineup');

// Rotate preview and verify setter moved from slot 1 to slot 6.
await page.getByRole('button', { name: /Rotar/ }).click();
await page.getByRole('button', { name: /^Posición 6: #1 Bianchi/ }).waitFor();
step('rotate moves setter 1 → 6');

// Reload: lineup persisted server-side.
await page.reload();
await page.getByRole('tab', { name: 'Alineación inicial' }).click();
await page.getByRole('button', { name: /^Posición 1: #1 Bianchi/ }).waitFor();
step('lineup persisted across reload');

await page.getByRole('navigation').getByRole('link', { name: 'Jugadores' }).click();
await page.getByLabel('Buscar jugadores').fill('rossi');
await page.getByRole('link', { name: /Rossi/ }).click();
await page.getByRole('heading', { name: 'Giulia Rossi' }).waitFor();
await page.getByRole('cell', { name: 'Lakeside Lions' }).waitFor();
step('player profile shows team history');
await shot('04-player');

await page.getByRole('navigation').getByRole('link', { name: 'Inicio' }).click();
await page.locator('.stat', { hasText: 'Jugadores' }).getByText('8').waitFor();
step('dashboard counts reflect real data');
await shot('05-dashboard');

await page.setViewportSize({ width: 820, height: 1180 });
await page.getByRole('navigation').getByRole('link', { name: 'Equipos' }).click();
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
