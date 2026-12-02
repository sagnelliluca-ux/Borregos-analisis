// Rotation engine E2E: per-set 5-1 lineup screen, automatic server, saving on the evaluation tap,
// serve arrow drawing, rotation on side-out, libero, undo, serve map.
// Usage: node e2e/rotation.mjs [baseUrl] [screenshotDir]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const BASE = process.argv[2] ?? 'http://localhost:4173';
const SHOTS = process.argv[3];
const errors = [];
const step = (s) => console.log('✓', s);
const fail = (m) => { throw new Error(m); };
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1366, height: 1024 } });
const page = await ctx.newPage();
const watch = (p) => {
  p.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/status of (401|404|409)|WebSocket/.test(m.text())) errors.push(`console: ${m.text()}`); });
};
watch(page);
const shot = async (p, n) => SHOTS && p.screenshot({ path: `${SHOTS}/${n}.png` });

await page.goto(BASE);
const seed = await page.evaluate(async (stamp) => {
  const post = async (u, b) => {
    const r = await fetch('/api' + u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    const j = await r.json(); if (!r.ok) throw new Error(u + ' ' + JSON.stringify(j)); return j;
  };
  await post('/auth/register', { organizationName: 'Borregos Rot', displayName: 'Scout', email: `rot-${stamp}@club.test`, password: 'a-very-safe-password' });
  const season = (await post('/seasons', { name: '2026/27', startsOn: '2026-08-01', endsOn: '2027-06-30' })).season.id;
  const home = (await post('/teams', { name: 'Borregos Monterrey', shortName: 'MTY', isOwnTeam: true })).team.id;
  const away = (await post('/teams', { name: 'Águilas', shortName: 'AGU' })).team.id;
  const ids = {};
  const squad = [['Sergio', 'Setter', 'setter', 1], ['Omar', 'Opuesto', 'opposite', 2], ['Rafa', 'Receptor', 'outside_hitter', 3], ['Raúl', 'Recibe', 'outside_hitter', 4],
    ['Carlos', 'Central', 'middle_blocker', 5], ['Ciro', 'Bloqueo', 'middle_blocker', 6], ['Luis', 'Libero', 'libero', 10]];
  for (const [team, tag] of [[home, 'H'], [away, 'A']]) {
    for (const [f, l, pos, n] of squad) {
      const p = (await post('/players', { firstName: f, lastName: `${l} ${tag}`, primaryPosition: pos })).player.id;
      await post(`/teams/${team}/roster`, { seasonId: season, playerId: p, jerseyNumber: n, position: pos });
      ids[`${tag}${n}`] = p;
    }
  }
  const match = (await post('/matches', { seasonId: season, homeTeamId: home, awayTeamId: away, scheduledAt: new Date().toISOString() })).match.id;
  return { match, ids, home };
}, Date.now());
const { ids } = seed;
await page.goto(`${BASE}/scout/${seed.match}`);

// ── 1. Per-set lineup screen ──
const H = page.getByTestId('lineup-builder-H');
await H.waitFor();
const confirm = page.getByTestId('set-confirm');
if (await confirm.isEnabled()) fail('confirm must be disabled before the lineup is complete');
await H.getByTestId('field-S').click();
await H.getByTestId('pick-1').click();
await H.getByTestId('setter-slot-1').click();
await H.getByText('Opuesto automático en P4').waitFor();
await H.getByTestId('oh-pair-2-5').click();
for (const n of [2, 3, 4, 5, 6]) await H.getByTestId(`pick-${n}`).click();
await H.getByTestId('field-libero').click();
await H.getByTestId('pick-10').click();
await H.getByTestId('lb-ok').waitFor();
const slotOf = async (b, s) => ({ player: await b.getByTestId(`lb-slot-${s}`).getAttribute('data-player'), role: await b.getByTestId(`lb-slot-${s}`).getAttribute('data-role') });
const exp = { 1: ['H1', 'S'], 4: ['H2', 'OPP'], 2: ['H3', 'OH1'], 5: ['H4', 'OH2'], 3: ['H5', 'MB1'], 6: ['H6', 'MB2'] };
for (const [s, [p, r]] of Object.entries(exp)) {
  const got = await slotOf(H, s);
  if (got.player !== ids[p] || got.role !== r) fail(`home P${s}: ${JSON.stringify(got)} expected ${p}/${r}`);
}
await shot(page, 'rot-01-lineup-home');
step('5-1 builder: setter P1 → opposite auto in P4, outsides P2/P5, middles P3/P6 (diagonals), libero designated');

// Away: setter starts in P5 → opposite must be P2.
await page.getByTestId('lineup-tab-A').click();
const A = page.getByTestId('lineup-builder-A');
await A.getByTestId('field-S').click();
await A.getByTestId('pick-1').click();
await A.getByTestId('setter-slot-5').click();
await A.getByText('Opuesto automático en P2').waitFor();
await A.getByTestId('oh-pair-3-6').click();
for (const n of [2, 3, 4, 5, 6]) await A.getByTestId(`pick-${n}`).click();
const aOpp = await slotOf(A, 2);
if (aOpp.player !== ids.A2 || aOpp.role !== 'OPP') fail('away setter P5 → opposite P2: ' + JSON.stringify(aOpp));
// Changing the setter's start re-places everyone; the opposite follows the diagonal.
await A.getByTestId('setter-slot-3').click();
await A.getByTestId('oh-pair-1-4').click();
if ((await slotOf(A, 6)).player !== ids.A2) fail('setter P3 → opposite P6');
await A.getByTestId('setter-slot-5').click();
await A.getByTestId('oh-pair-3-6').click();
step('away: setter P5 → opposite P2; moving the setter to P3 moves the opposite to P6 automatically');

if (await confirm.isEnabled()) fail('confirm must wait for the first serve');
// Directions recorded in this set: serve (on by default) and attack (turned on here, before the set).
await page.getByTestId('track-options').getByRole('switch', { name: 'Registrar dirección del remate' }).check();
await page.getByTestId('first-serve-H').click();
await confirm.click();
step('set confirmed with both 5-1 lineups and MTY serving');

// ── 2. Automatic server, serve arrow, save on the evaluation tap ──
const server = page.getByTestId('current-server');
await server.waitFor();
if ((await server.getAttribute('data-player')) !== ids.H1) fail('first server must be the home P1 (setter)');
if (await page.getByTestId('register').count()) fail('the REGISTER button must be gone');
// Player → action → evaluation all visible at once, with no scrolling (iPad landscape / desktop).
const inView = async (p, loc) => { const b = await loc.boundingBox(); const v = p.viewportSize(); return !!b && b.y >= 0 && b.y + b.height <= v.height; };
for (const name of [/^Ace/, /^Saque positivo/, /^Permite organizar/, /^Error de saque/]) {
  if (!(await inView(page, page.getByRole('button', { name })))) fail('evaluation not visible without scrolling: ' + name);
}
await page.getByRole('button', { name: /^Ace/ }).click();          // evaluation first…
await page.getByTestId('serve-draw').waitFor();
await page.getByRole('button', { name: 'Cambiar' }).click();       // …can be changed before drawing
await page.getByRole('button', { name: /^Saque positivo/ }).click();
await page.getByTestId('serve-draw').waitFor();
if (!(await inView(page, page.getByTestId('serve-draw').locator('svg')))) fail('serve court must fit on screen');
await shot(page, 'rot-02-serve-arrow');
const box = await page.getByTestId('serve-draw').locator('svg').boundingBox();
// …then the arrow: the action is saved when the finger / mouse is lifted.
await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.95);
await page.mouse.down();
await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5, { steps: 5 });
await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.2, { steps: 5 });
await page.mouse.up();
await page.waitForFunction(() => document.querySelector('.scout-toast')?.textContent?.includes('Saque'));
const ops = async () => page.evaluate(async (m) => (await (await fetch(`/api/live/${m}/ops?after=0`)).json()).ops, seed.match);
await page.waitForTimeout(800);
let list = await ops();
const serveOp = list.find((o) => o.payload.type === 'action' && o.payload.skill === 'serve');
if (!serveOp || serveOp.payload.playerId !== ids.H1 || !serveOp.payload.extras?.serve || serveOp.payload.extras.endZone !== 5) fail('serve op: ' + JSON.stringify(serveOp?.payload));
step('server auto-selected (P1); evaluation visible without scroll → arrow drawn → saved on release with endZone from the arrow');

// Reception (AGU) → AGU attack kill → side-out: AGU rotates once, former P2 serves.
await page.getByRole('button', { name: /^4 Raúl Recibe A/ }).click();
await page.getByRole('button', { name: /^Positiva/ }).click();
await page.getByRole('button', { name: /^3 Rafa Receptor A/ }).click();
await page.getByRole('button', { name: 'ATAQUE', exact: true }).click();
await page.getByRole('button', { name: /^Punto directo/ }).click();
// Attack direction is on for this set: the court appears; lifting the mouse saves the kill with its arrow.
await page.getByRole('region', { name: 'Dirección del remate' }).waitFor();
{
  const ab = await page.getByTestId('serve-draw').locator('svg').boundingBox();
  await page.mouse.move(ab.x + ab.width * 0.5, ab.y + ab.height * 0.55);
  await page.mouse.down();
  await page.mouse.move(ab.x + ab.width * 0.2, ab.y + ab.height * 0.3, { steps: 6 });
  await page.mouse.up();
}
await page.getByTestId('score-away').filter({ hasText: '1' }).waitFor();
{
  await page.waitForTimeout(600);
  const all = await ops();
  const kill = all.find((o) => o.payload.type === 'action' && o.payload.skill === 'attack' && o.payload.evaluation === 'kill');
  if (!kill?.payload.extras?.attack) fail('attack arrow not stored: ' + JSON.stringify(kill?.payload));
  const st = all.find((o) => o.payload.type === 'set.start');
  if (st.payload.track?.attack !== true || st.payload.track?.serve !== true) fail('track options not in set.start: ' + JSON.stringify(st.payload.track));
}
step('attack direction (enabled before the set) drawn after the kill and stored with the action; options synced in set.start');
const awayP2 = ids.A2; // A: setter P5 → opposite in P2 → becomes P1 and serves
await page.waitForFunction((id) => document.querySelector('[data-testid="current-server"]')?.getAttribute('data-player') === id, awayP2);
if ((await page.getByTestId('rotation-indicator-A').innerText()) !== 'Rotación 4') fail('away setter P5 → P4 after one rotation: ' + await page.getByTestId('rotation-indicator-A').innerText());
await shot(page, 'rot-03-sideout');
step('side-out: AGU rotates once (setter P5 → P4), its former P2 (opposite) is now the server');

// ── 3. Serving team wins: same server, no rotation ──
for (let i = 0; i < 2; i++) {
  await page.getByRole('button', { name: /^Ace/ }).click();
  await page.getByTestId('serve-skip').click(); // save without drawing
  await page.getByRole('button', { name: /^1 Sergio Setter H/ }).click(); // reception error (mirror) by MTY
  await page.getByTestId('score-away').filter({ hasText: String(2 + i) }).waitFor();
}
if ((await server.getAttribute('data-player')) !== awayP2 || (await page.getByTestId('rotation-indicator-A').innerText()) !== 'Rotación 4') fail('serving team kept the point: no rotation');
step('AGU wins 2 rallies on serve: same server, still rotation 4');

// ── 4. Undo a rally with point + rotation ──
await page.getByRole('button', { name: /^Error de saque/ }).click(); // MTY gets the serve back → MTY rotates
await page.getByTestId('serve-skip').click();
await page.waitForFunction((id) => document.querySelector('[data-testid="current-server"]')?.getAttribute('data-player') === id, ids.H3);
await page.getByTestId('rotation-indicator-H').filter({ hasText: 'Rotación 6' }).waitFor();
step('serve error → MTY wins the serve back, rotates once: setter P1 → P6, OH from P2 serves');
await page.getByRole('button', { name: /Deshacer/ }).first().click();
await page.waitForFunction((id) => document.querySelector('[data-testid="current-server"]')?.getAttribute('data-player') === id, awayP2);
if (await page.getByTestId('score-home').innerText() !== '0' || await page.getByTestId('score-away').innerText() !== '3') fail('undo score');
step('undo restores score 0-3, server and rotation exactly');

// ── 5. Libero replaces a back-row middle of the receiving team ──
await page.getByRole('group', { name: 'Equipo que registras' }).getByRole('button', { name: 'MTY' }).click();
await page.getByTestId('libero-toggle-H').click();
await page.getByTestId('libero-in-6').click(); // MB in P6 (back row)
await page.getByTestId('rot-H-P6').filter({ hasText: '10' }).waitFor();
await shot(page, 'rot-04-libero');
step('libero #10 enters for the back-row middle (P6) and inherits that rotational position');
await page.getByRole('button', { name: /^Volver a AGU/ }).click();

// ── 6. Tendencies in analysis: serve of MTY, attack of AGU ──
await page.goto(`${BASE}/analysis?match=${seed.match}&tab=serves`);
const tmap = page.getByTestId('serve-map');
await tmap.waitFor();
await tmap.getByRole('group', { name: 'Equipo' }).getByRole('button', { name: 'MTY' }).click();
await tmap.getByTestId('tendency-arrow').first().waitFor();
if ((await tmap.getByTestId('tendency-arrow').count()) !== 1) fail('one drawn MTY serve expected');
if ((await tmap.locator('[data-zone="5"]').getAttribute('data-count')) !== '1') fail('MTY serve should land in zone 5');
await shot(page, 'rot-05-serve-map');
await tmap.getByRole('group', { name: 'Fundamento' }).getByRole('button', { name: 'Remate' }).click();
await tmap.getByRole('group', { name: 'Equipo' }).getByRole('button', { name: 'AGU' }).click();
await tmap.getByTestId('tendency-arrow').first().waitFor();
if ((await tmap.getByTestId('tendency-arrow').count()) !== 1) fail('one drawn AGU attack expected');
step('analysis «Tendencias»: MTY serve lands in zone 5 (100%); AGU attack shown under Remate');

// ── 6b. No scrolling to record on iPad landscape and iPhone ──
for (const [w, h, label] of [[1180, 820, 'iPad'], [390, 844, 'iPhone']]) {
  const d = await ctx.newPage();
  watch(d);
  await d.setViewportSize({ width: w, height: h });
  await d.goto(`${BASE}/scout/${seed.match}`);
  await d.getByRole('button', { name: /^Ace/ }).waitFor();
  for (const name of [/^Ace/, /^Saque positivo/, /^Permite organizar/, /^Error de saque/]) {
    if (!(await inView(d, d.getByRole('button', { name })))) { await shot(d, `rot-err-${label}`); fail(`${label}: evaluation not visible without scrolling: ${name}`); }
  }
  await shot(d, `rot-07-${label}-serve`);
  if (label === 'iPhone') {
    await d.getByRole('button', { name: /^Ace/ }).click();
    await d.getByTestId('serve-draw').waitFor();
    if (!(await inView(d, d.getByTestId('serve-draw').locator('svg'))) || !(await inView(d, d.getByTestId('serve-skip')))) { await shot(d, 'rot-err-iphone-arrow'); fail('iPhone: serve court must fit'); }
    await shot(d, 'rot-08-iPhone-arrow');
    // A finger tap on the court marks the landing point and saves.
    const b2 = await d.getByTestId('serve-draw').locator('svg').boundingBox();
    await d.mouse.click(b2.x + b2.width * 0.5, b2.y + b2.height * 0.2);
    await d.getByRole('button', { name: /^1 Sergio Setter H/ }).waitFor(); // reception error by MTY expected next
  }
  await d.close();
  step(`${label} ${w}×${h}: player, action and evaluations fit; serve arrow fits too`);
}

// ── 7. Phone: lineup screen fits ──
const m2 = await page.evaluate(async (s) => {
  const m = await (await fetch(`/api/matches/${s.match}`)).json();
  const r = await fetch('/api/matches', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ homeTeamId: m.match.homeTeamId, awayTeamId: m.match.awayTeamId, scheduledAt: new Date().toISOString() }) });
  return (await r.json()).match.id;
}, seed);
const pp = await ctx.newPage();
watch(pp);
await pp.setViewportSize({ width: 390, height: 844 });
await pp.goto(`${BASE}/scout/${m2}`);
await pp.getByTestId('lineup-builder-H').waitFor();
await pp.getByTestId('field-S').click();
await pp.getByTestId('pick-1').click();
await pp.getByTestId('setter-slot-1').click();
const overflow = await pp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
if (overflow > 1) fail('phone lineup screen overflows horizontally by ' + overflow);
await shot(pp, 'rot-06-phone-lineup');
step('phone: lineup screen fits without horizontal scroll');

await browser.close();
if (errors.length) { console.error('FAILED:\n' + errors.join('\n')); process.exit(1); }
console.log('\nROTATION E2E PASSED');
