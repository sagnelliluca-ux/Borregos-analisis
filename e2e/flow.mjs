// Automatic team switching in the controller (one device scouting both teams).
// Usage: node e2e/flow.mjs [baseUrl] [screenshotDir]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.argv[2] ?? 'http://localhost:4173';
const SHOTS = process.argv[3];
const errors = [];
const step = (s) => console.log('✓', s);
const fail = (m) => { throw new Error(m); };
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1366, height: 1000 } })).newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|404|409)|WebSocket/.test(m.text())) errors.push(`console: ${m.text()}`); });
const shot = async (n) => SHOTS && page.screenshot({ path: `${SHOTS}/${n}.png` });

await page.goto(BASE);
const match = await page.evaluate(async (stamp) => {
  const post = async (u, b, m = 'POST') => {
    const r = await fetch('/api' + u, { method: m, headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    const j = await r.json(); if (!r.ok) throw new Error(u + ' ' + JSON.stringify(j)); return j;
  };
  await post('/auth/register', { organizationName: 'Borregos Flow', displayName: 'Scout', email: `flow-${stamp}@club.test`, password: 'a-very-safe-password' });
  const season = (await post('/seasons', { name: '2026/27', startsOn: '2026-08-01', endsOn: '2027-06-30' })).season.id;
  const home = (await post('/teams', { name: 'Borregos Monterrey', shortName: 'MTY', isOwnTeam: true })).team.id;
  const away = (await post('/teams', { name: 'Prueba', shortName: 'PRUE' })).team.id;
  for (const [team, list] of [[home, [['Alan', 'Alvarado', 'middle_blocker', 3], ['Jesus', 'Rodrigues', 'opposite', 5]]], [away, [['Pedro', 'Luna', 'outside_hitter', 4], ['Raúl', 'Cruz', 'setter', 8]]]]) {
    for (const [f, l, pos, n] of list) {
      const p = (await post('/players', { firstName: f, lastName: l, primaryPosition: pos })).player.id;
      await post(`/teams/${team}/roster`, { seasonId: season, playerId: p, jerseyNumber: n, position: pos });
    }
  }
  const m = (await post('/matches', { seasonId: season, homeTeamId: home, awayTeamId: away, scheduledAt: new Date().toISOString() })).match.id;
  await post(`/live/${m}/ops`, { ops: [{ id: crypto.randomUUID(), deviceId: crypto.randomUUID(), deviceSeq: 0, createdAt: new Date().toISOString(), payload: { type: 'set.start', firstServe: 'H', lineups: { H: null, A: null } } }] });
  return m;
}, Date.now());
await page.goto(`${BASE}/scout/${match}`);

const banner = page.getByTestId('flow-banner');
const team = async () => (await page.getByRole('group', { name: 'Equipo que registras' }).locator('[aria-pressed="true"]').innerText()).trim();
const score = async () => `${await page.getByTestId('score-home').innerText()}-${await page.getByTestId('score-away').innerText()}`;
const enabled = async (name) => page.getByRole('button', { name, exact: true }).isEnabled();
const expectBanner = async (re) => { await banner.filter({ hasText: re }).waitFor({ timeout: 5000 }); };
// No "register" button: tapping the evaluation saves the action at once.
const register = async () => {};

// 1. Serve by MTY only.
await expectBanner(/Ahora: Saque de MTY/);
if ((await team()) !== 'MTY') fail('should start on the serving team');
if (await enabled('RECEPCIÓN') || await enabled('ATAQUE')) fail('only SAQUE should be possible');
await page.getByRole('button', { name: /^3 Alan Alvarado/ }).click();
await page.getByRole('button', { name: /^Ace/ }).click();
await page.getByTestId('serve-skip').click(); // serve: evaluation → (optional arrow) → saved
await register();
step('starts on the serving team (MTY) with only SAQUE available; ace registered');

// 2. Ace → automatically PRUE, reception error fixed: only choose the player.
await expectBanner(/Ahora: Recepción de PRUE · Error/);
if ((await team()) !== 'PRUE') fail('should switch to PRUE');
await shot('flow-01-ace-reception');
if (await page.getByTestId('register').count()) fail('the REGISTER button must be gone');
await page.getByRole('button', { name: /^4 Pedro Luna/ }).click(); // single possible evaluation: saved on the player tap
await expectBanner(/Ahora: Saque de MTY/);
if ((await score()) !== '1-0') fail('the ace must count once: ' + (await score()));
if ((await team()) !== 'MTY') fail('back to MTY serving');
step('ace → switched to PRUE, only reception "Error" (player picked) → point counted once (1-0), back to MTY serve');

// 3. Positive serve → PRUE reception limited to Negativa / Positiva.
await page.getByRole('button', { name: /^5 Jesus Rodrigues/ }).click();
await page.getByRole('button', { name: /^Saque positivo/ }).click();
await page.getByTestId('serve-skip').click(); // serve: evaluation → (optional arrow) → saved
await register();
await expectBanner(/Ahora: Recepción de PRUE/);
await page.getByRole('button', { name: /^8 Raúl Cruz/ }).click();
const allowed = await page.locator('.result-btn:not(:disabled) .label').allInnerTexts();
if (allowed.join('|') !== 'Positiva|Negativa') fail('reception after a positive serve: ' + allowed.join('|'));
await shot('flow-02-limited-reception');
await page.getByRole('button', { name: /^Positiva/ }).click();
await register();
step('positive serve → PRUE reception limited to Positiva/Negativa');

// 4. Rally continues on PRUE: set/attack, no serve or reception.
await expectBanner(/Ahora: Colocación \/ Ataque \/ Free ball \/ Error de PRUE/);
if (await enabled('SAQUE') || await enabled('RECEPCIÓN')) fail('serve/reception must be disabled mid-rally');
await page.getByRole('button', { name: /^4 Pedro Luna/ }).click();
await page.getByRole('button', { name: 'ATAQUE', exact: true }).click();
await page.getByRole('button', { name: /^Defendido/ }).click();
await register();
await expectBanner(/Ahora: Bloqueo \/ Defensa \/ Error de MTY/);
if ((await team()) !== 'MTY') fail('after the attack the other team defends');
step('reception → PRUE builds the attack → switches to MTY for block/defense');

// 5. MTY digs and kills → point, MTY keeps serving.
await page.getByRole('button', { name: /^3 Alan Alvarado/ }).click();
await page.getByRole('button', { name: 'DEFENSA', exact: true }).click();
await page.getByRole('button', { name: /^Defensa positiva/ }).click();
await register();
await page.getByRole('button', { name: /^5 Jesus Rodrigues/ }).click();
await page.getByRole('button', { name: 'ATAQUE', exact: true }).click();
await page.getByRole('button', { name: /^Punto directo/ }).click();
await register();
await expectBanner(/Ahora: Saque de MTY/);
if ((await score()) !== '2-0') fail('score after kill ' + (await score()));
step('dig → counter-attack kill → 2-0, MTY serves');

// 6. Serve error → point to PRUE, PRUE serves next.
await page.getByRole('button', { name: /^3 Alan Alvarado/ }).click();
await page.getByRole('button', { name: /^Error de saque/ }).click();
await page.getByTestId('serve-skip').click(); // serve: evaluation → (optional arrow) → saved
await register();
await expectBanner(/Ahora: Saque de PRUE/);
if ((await team()) !== 'PRUE' || (await score()) !== '2-1') fail('after serve error: ' + (await team()) + ' ' + (await score()));
step('serve error → 2-1 and the controller is ready on PRUE to serve');

// 7. Manual override and return.
await page.getByRole('group', { name: 'Equipo que registras' }).getByRole('button', { name: 'MTY' }).click();
await expectBanner(/Fuera de la secuencia: le toca a PRUE/);
await page.getByRole('button', { name: /^3 Alan Alvarado/ }).click();
if (!(await enabled('ATAQUE')) || !(await enabled('RECEPCIÓN'))) fail('off-sequence: all actions available');
await page.getByRole('button', { name: /^Volver a PRUE/ }).click();
await expectBanner(/Ahora: Saque de PRUE/);
step('manual team change is possible (all actions) and "Volver" restores the sequence');

await browser.close();
if (errors.length) { console.error('FAILED:\n' + errors.join('\n')); process.exit(1); }
console.log('\nFLOW E2E PASSED');
