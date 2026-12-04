// Multi-device live scouting E2E: a desktop dashboard, an iPhone and an iPad on the same match.
// Usage: node e2e/live.mjs [baseUrl] [screenshotDir]   (app must be running, fresh or existing DB)
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const BASE = process.argv[2] ?? 'http://localhost:4173';
const SHOTS = process.argv[3];
const stamp = Date.now();
const errors = [];
const step = (s) => console.log('✓', s);
const browser = await chromium.launch();

function watch(page, name) {
  page.on('pageerror', (e) => errors.push(`${name} pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/status of (401|404|409)|ERR_INTERNET_DISCONNECTED|WebSocket/.test(m.text())) errors.push(`${name} console: ${m.text()}`);
  });
  page.on('dialog', (d) => d.accept());
}
const shot = async (page, name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });

// ───────── Desktop: set up club, teams, match ─────────
const desk = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
watch(desk, 'desktop');
await desk.goto(BASE);
await desk.getByRole('button', { name: 'Configurar un nuevo espacio' }).click();
await desk.getByLabel('Programa / organización').fill('Lakeside Volley');
await desk.getByLabel('Tu nombre').fill('Marta');
await desk.getByLabel('Correo electrónico').fill(`live-${stamp}@club.test`);
await desk.getByLabel('Contraseña').fill('a-very-safe-password');
await desk.getByRole('button', { name: 'Crear espacio' }).click();
await desk.getByRole('heading', { name: /^Buen(os|as) / }).waitFor();

// Seed season, teams, roster and default lineup through the API (UI for these is covered by e2e/phase1.mjs).
const seeded = await desk.evaluate(async () => {
  const post = async (u, b, m = 'POST') => {
    const r = await fetch('/api' + u, { method: m, headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    const j = await r.json();
    if (!r.ok) throw new Error(u + ' ' + JSON.stringify(j));
    return j;
  };
  const season = (await post('/seasons', { name: '2026/27', startsOn: '2026-08-01', endsOn: '2027-06-30' })).season.id;
  const home = (await post('/teams', { name: 'Lakeside Lions', shortName: 'LAK', isOwnTeam: true, color: '#2563eb' })).team.id;
  const away = (await post('/teams', { name: 'Harbor Tigers', shortName: 'HAR', color: '#dc2626' })).team.id;
  const squad = [['Carlos', 'Vega', 'setter', 1], ['Diego', 'Ruiz', 'outside_hitter', 5], ['Andrés', 'Mora', 'middle_blocker', 7],
    ['Miguel', 'Soto', 'opposite', 9], ['Juan', 'Lara', 'outside_hitter', 12], ['Luis', 'Paz', 'middle_blocker', 15], ['Pablo', 'Gil', 'libero', 3], ['Hugo', 'Ríos', 'outside_hitter', 18]];
  const ids = [];
  for (const [f, l, pos, n] of squad) {
    const p = (await post('/players', { firstName: f, lastName: l, primaryPosition: pos })).player.id;
    await post(`/teams/${home}/roster`, { seasonId: season, playerId: p, jerseyNumber: n, position: pos });
    ids.push(p);
  }
  await post(`/teams/${home}/lineup`, { seasonId: season, slots: { 1: ids[0], 2: ids[1], 3: ids[2], 4: ids[3], 5: ids[4], 6: ids[5] }, liberos: [ids[6]] }, 'PUT');
  return { season, home, away };
});
await desk.reload();
await desk.getByRole('navigation').getByRole('link', { name: 'Partidos' }).click();
await desk.getByRole('button', { name: 'Nuevo partido' }).click();
await desk.getByLabel('Local').selectOption({ label: 'Lakeside Lions' });
await desk.getByLabel('Visitante').selectOption({ label: 'Harbor Tigers' });
await desk.getByLabel('Competición').fill('Liga Regional');
await desk.getByRole('button', { name: 'Crear y abrir' }).click();
await desk.getByTestId('scoreboard').waitFor();
const matchId = desk.url().split('/matches/')[1].split('/')[0];
step('desktop created match and opened live dashboard');

// Match centre side panel → «Dispositivos» (one QR: controller or camera).
await desk.getByRole('tab', { name: /^Dispositivos/ }).click();
await desk.getByRole('button', { name: 'Conectar dispositivos' }).click();
const code = (await desk.getByTestId('join-code').innerText()).trim();
const session = await desk.evaluate(async (id) => (await (await fetch(`/api/live/${id}/session`)).json()).session, matchId);
if (!/^\d{6}$/.test(code)) throw new Error('bad code ' + code);
step(`session open, code ${code}, QR rendered`);
await desk.locator('.qr-box svg').waitFor();

// ───────── iPhone: joins by typing the code on the keypad ─────────
const phoneCtx = await browser.newContext({ ...devices['iPhone 13'] });
const phone = await phoneCtx.newPage();
watch(phone, 'iphone');
await phone.goto(`${BASE}/join`);
for (const d of code) await phone.locator('.keypad').getByRole('button', { name: d, exact: true }).click();
await phone.getByText('¿Quién saca primero?').waitFor();
await phone.getByTestId('lineup-tab-H').getByText('Lista ✓').waitFor(); // saved default → 5-1 inferred from the roster positions
step('iPhone joined with the 6-digit code (no account)');
await shot(phone, 'live-01-phone-setstart');

// ───────── iPad: joins by "scanning" the QR (opening its URL) ─────────
const ipadCtx = await browser.newContext({ ...devices['iPad Pro 11 landscape'] });
const ipad = await ipadCtx.newPage();
watch(ipad, 'ipad');
await ipad.goto(`${BASE}/join?code=${code}&k=${encodeURIComponent(session.secret)}`);
await ipad.getByText('¿Quién saca primero?').waitFor();
step('iPad joined via QR link');
await desk.getByTestId('online-count').getByText('3 en línea').waitFor();
await desk.getByTestId('device-row').filter({ hasText: 'iPhone' }).getByText('en línea').waitFor();
step('desktop sees both devices online');

// Phone starts set 1 (LAK serves) using saved lineups.
await phone.getByTestId('first-serve-H').click();
await phone.getByTestId('set-confirm').click();
await phone.getByTestId('current-server').filter({ hasText: 'Vega' }).waitFor(); // P1 of the serving team, from the rules engine
await ipad.getByTestId('current-server').filter({ hasText: 'Vega' }).waitFor();
step('set started from phone with the confirmed 5-1 lineup; iPad follows; both show the server (#1 Vega, P1)');
await desk.getByTestId('current-server').filter({ hasText: 'Vega' }).waitFor(); // desktop scoreboard block: server + rotations
await desk.getByRole('tab', { name: 'Rallies' }).click();

const pts = async (side) => Number(await desk.getByTestId(`points-${side}`).innerText());
const until = async (fn, label, ms = 5000) => {
  const end = Date.now() + ms;
  while (!(await fn())) { if (Date.now() > end) throw new Error('timeout: ' + label); await new Promise((r) => setTimeout(r, 50)); }
};

// Here each device scouts one team, so both turn off the automatic team switch (covered by e2e/flow.mjs).
for (const d of [phone, ipad]) {
  await d.getByRole('button', { name: 'Ajustes' }).click();
  await d.getByRole('switch', { name: 'Cambio automático de equipo' }).uncheck();
  await d.getByRole('button', { name: 'Listo' }).click();
}
// Phone, portrait: one step per screen. #1 Vega → SAQUE → Ace (saved on the tap).
await shot(phone, 'live-02-phone-players');
await phone.getByRole('button', { name: /^1 Carlos Vega/ }).click();
await shot(phone, 'live-03-phone-skills');
await phone.getByRole('button', { name: 'SAQUE' }).click();
await shot(phone, 'live-04-phone-results');
const t0 = Date.now();
await phone.getByRole('button', { name: /^Ace/ }).click(); // saved on the tap
await phone.getByTestId('serve-skip').click();
await until(async () => (await pts('H')) === 1, 'desktop score H=1');
step(`phone recorded an ace → desktop score 1-0 in ${Date.now() - t0} ms`);
await phone.getByText('1 · Jugador').waitFor(); // back to player selection immediately
await phone.locator('.scout-toast').getByText(/#1 Vega · Saque · Ace/).waitFor();

// iPad, landscape, scouting the opponent: all three columns on one screen.
await ipad.getByRole('group', { name: 'Equipo que registras' }).getByRole('button', { name: 'HAR' }).click();
await shot(ipad, 'live-06-ipad');
await ipad.getByRole('button', { name: /^EQUIPO/ }).click();
await ipad.getByRole('button', { name: 'ATAQUE' }).click();
await ipad.getByRole('button', { name: /^Punto directo/ }).click();
await until(async () => (await pts('A')) === 1, 'desktop score A=1');
await phone.getByTestId('score-away').getByText('1').waitFor();
step('iPad recorded opponent kill → desktop and phone show 1-1');

// Mirror: HAR serves an ace (iPad) and LAK's reception error (phone) — one rally, one point.
await ipad.getByRole('button', { name: /^EQUIPO/ }).click();
await ipad.getByRole('button', { name: 'SAQUE' }).click();
await ipad.getByRole('button', { name: /^Ace/ }).click();
await ipad.getByTestId('serve-skip').click();
await phone.getByRole('button', { name: /^5 Diego Ruiz/ }).click();
await phone.getByRole('button', { name: 'RECEPCIÓN' }).click();
await phone.getByRole('button', { name: /^Error/ }).click();
await until(async () => (await desk.locator('.feed-action', { hasText: 'Ruiz' }).count()) === 1, 'reception error in feed');
if ((await pts('A')) !== 2 || (await pts('H')) !== 1) throw new Error(`mirror double-counted: ${await pts('H')}-${await pts('A')}`);
await desk.locator('.feed-action', { hasText: 'Ruiz' }).getByText('espejo').waitFor();
step('ace + reception error from two devices = one rally, one point (1-2)');

// Offline: the phone keeps recording; actions queue locally and sync on reconnect.
await phoneCtx.setOffline(true);
await phone.getByRole('button', { name: /^9 Miguel Soto/ }).click();
await phone.getByRole('button', { name: 'ATAQUE' }).click();
await phone.getByRole('button', { name: /^Punto directo/ }).click();
await phone.locator('[data-status="offline"]').getByText(/Sin conexión · 1 pendiente/).waitFor();
await phone.getByTestId('score-home').getByText('2').waitFor(); // local score updates immediately
if ((await pts('H')) !== 1) throw new Error('desktop should not have the offline action yet');
await shot(phone, 'live-07-phone-offline');
step('offline: phone shows "Sin conexión · 1 pendiente" and its local score 2-2; desktop still 1-2');
await phoneCtx.setOffline(false);
await until(async () => (await pts('H')) === 2, 'offline action synced', 20000);
await phone.locator('[data-status="connected"]').waitFor({ timeout: 20000 });
step('reconnected: pending action delivered, desktop 2-2, phone "Conectado"');

// LAK won the serve back with Soto's kill → rotated once: the former P2 (#5 Ruiz) is now the server.
await phone.getByTestId('current-server').filter({ hasText: 'Ruiz' }).waitFor();
await phone.getByRole('button', { name: /^12 Juan Lara/ }).click();
if (await phone.getByRole('button', { name: 'SAQUE' }).isEnabled()) throw new Error('only the P1 player may serve');
await phone.getByRole('button', { name: '‹ Atrás' }).click();
await phone.getByRole('button', { name: /^5 Diego Ruiz/ }).click();
await phone.getByRole('button', { name: 'SAQUE' }).click();
await phone.getByRole('button', { name: /^Error de saque/ }).click();
await phone.getByTestId('serve-skip').click();
await until(async () => (await pts('A')) === 3, 'serve error counted');
await phone.locator('.scout-toast').getByRole('button', { name: 'Deshacer' }).click();
await until(async () => (await pts('A')) === 2, 'undo applied on desktop');
step('undo on phone removed the serve error everywhere (back to 2-2)');

// Simultaneous identical actions from two devices → flagged as a possible duplicate, not silently dropped.
await ipad.getByRole('group', { name: 'Equipo que registras' }).getByRole('button', { name: 'LAK' }).click();
await ipad.getByRole('button', { name: /^5 Diego Ruiz/ }).click();
await ipad.getByRole('button', { name: 'SAQUE' }).click();
await phone.getByRole('button', { name: /^5 Diego Ruiz/ }).click();
await phone.getByRole('button', { name: 'SAQUE' }).click();
await ipad.getByRole('button', { name: /^Saque positivo/ }).click();
await phone.getByRole('button', { name: /^Saque positivo/ }).click();
await Promise.all([ipad.getByTestId('serve-skip').click(), phone.getByTestId('serve-skip').click()]);
await desk.getByRole('tab', { name: /^Avisos/ }).click();
await desk.getByTestId('issues').getByText(/Posible duplicado/).waitFor();
step('same action sent simultaneously from iPhone and iPad → both stored, flagged as possible duplicate');

// Correction from the desktop feed.
await desk.getByRole('tab', { name: 'Rallies' }).click();
const vegaRow = desk.locator('.feed-action', { hasText: 'Saque positivo' }).first();
await vegaRow.hover();
await vegaRow.getByRole('button', { name: 'Anular' }).click();
await desk.getByRole('tab', { name: /^Avisos/ }).click();
await desk.getByTestId('issues').waitFor();
await until(async () => (await desk.getByTestId('issues').getByText(/Posible duplicado/).count()) === 0, 'duplicate resolved');
step('desktop voided the duplicate; warning cleared');

// Stats on desktop reflect the events.
const statsH = desk.getByTestId('stats-H');
await statsH.getByRole('row', { name: /1 Vega/ }).waitFor();
const vegaCells = await statsH.getByRole('row', { name: /1 Vega/ }).locator('td').allInnerTexts();
if (vegaCells[1] !== '1' || vegaCells[2] !== '1' || vegaCells[3] !== '1') throw new Error('unexpected Vega stats ' + vegaCells.join('|'));
step('desktop stats: Vega 1 pt, 1 serve, 1 ace');
await shot(desk, 'live-08-desktop');

// Phone in landscape uses the side-by-side layout.
await phone.setViewportSize({ width: 844, height: 390 });
await shot(phone, 'live-09-phone-landscape');
const hOverflow = await phone.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
if (hOverflow) errors.push('phone landscape has horizontal overflow');

// Organiser closes the session → devices are disconnected.
await desk.getByRole('tab', { name: /^Dispositivos/ }).click();
await desk.getByRole('button', { name: 'Cerrar sesión compartida' }).click();
await phone.getByRole('heading', { name: 'Acceso cerrado' }).waitFor();
await ipad.getByRole('heading', { name: 'Acceso cerrado' }).waitFor();
step('closing the shared session disconnects iPhone and iPad');

await browser.close();
if (errors.length) { console.error('FAILED:\n' + errors.join('\n')); process.exit(1); }
console.log('LIVE E2E PASSED');
