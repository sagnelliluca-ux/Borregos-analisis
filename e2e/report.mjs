// Match report E2E: a full match → P-2 style report with both logos, totals consistent with the score,
// printable on one A4 page. Usage: node e2e/report.mjs [baseUrl] [outDir]
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.argv[2] ?? 'http://localhost:4173';
const OUT = process.argv[3];
const errors = [];
const step = (s) => console.log('✓', s);
const fail = (m) => { throw new Error(m); };
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|404|409)|WebSocket/.test(m.text())) errors.push(`console: ${m.text()}`); });

await page.goto(BASE);
const seed = await page.evaluate(async (stamp) => {
  const post = async (u, b, method = 'POST') => {
    const r = await fetch('/api' + u, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    const j = await r.json(); if (!r.ok) throw new Error(u + ' ' + JSON.stringify(j)); return j;
  };
  await post('/auth/register', { organizationName: 'Borregos Reporte', displayName: 'Coach', email: `rep-${stamp}@club.test`, password: 'a-very-safe-password' });
  const season = (await post('/seasons', { name: '2026/27', startsOn: '2026-08-01', endsOn: '2027-06-30' })).season.id;
  const home = (await post('/teams', { name: 'Borregos Monterrey', shortName: 'MTY', isOwnTeam: true })).team.id;
  const away = (await post('/teams', { name: 'Águilas Blancas', shortName: 'AGU' })).team.id;
  const squads = {
    H: [['Santiago', 'Bernal', 'setter', 9], ['Jesús', 'Rodrigues', 'opposite', 5], ['Víctor', 'Miranda', 'outside_hitter', 11], ['Armando', 'Ayala', 'outside_hitter', 7],
      ['Alan', 'Alvarado', 'middle_blocker', 3], ['Luca', 'Sagnelli', 'middle_blocker', 17], ['Alfredo', 'Vázquez', 'libero', 16], ['Diego', 'Treviño', 'outside_hitter', 12]],
    A: [['Raúl', 'Cruz', 'setter', 8], ['Pedro', 'Luna', 'outside_hitter', 4], ['Iván', 'Soto', 'opposite', 10], ['Marco', 'Ríos', 'outside_hitter', 2],
      ['Óscar', 'Paz', 'middle_blocker', 6], ['Tomás', 'Gil', 'middle_blocker', 14], ['Hugo', 'León', 'libero', 1]],
  };
  const ids = { H: [], A: [] };
  for (const [side, team] of [['H', home], ['A', away]]) {
    for (const [f, l, pos, n] of squads[side]) {
      const p = (await post('/players', { firstName: f, lastName: l, primaryPosition: pos })).player.id;
      await post(`/teams/${team}/roster`, { seasonId: season, playerId: p, jerseyNumber: n, position: pos });
      ids[side].push(p);
    }
  }
  const roster = await (await fetch(`/api/teams/${home}/roster?seasonId=${season}`)).json();
  await post(`/teams/${home}/roster/${roster.roster.find((r) => r.playerId === ids.H[0]).id}`, { isCaptain: true }, 'PATCH');
  const match = (await post('/matches', { seasonId: season, homeTeamId: home, awayTeamId: away, scheduledAt: new Date().toISOString(), competition: 'Conferencia Nacional · Varonil', venue: 'Arena Borregos, Monterrey' })).match.id;

  // Full match, best of 5: MTY wins 3-1. Every rally has a real cause; time advances ~40 s per rally.
  const H = ids.H, A = ids.A;
  const LH = { slots: { 1: H[0], 2: H[2], 3: H[4], 4: H[1], 5: H[3], 6: H[5] }, liberos: [H[6]], setterId: H[0], roles: { [H[0]]: 'S', [H[1]]: 'OPP', [H[2]]: 'OH1', [H[3]]: 'OH2', [H[4]]: 'MB1', [H[5]]: 'MB2' }, system: '5-1' };
  const LA = { slots: { 1: A[0], 2: A[1], 3: A[4], 4: A[2], 5: A[3], 6: A[5] }, liberos: [A[6]], setterId: A[0], roles: { [A[0]]: 'S', [A[2]]: 'OPP', [A[1]]: 'OH1', [A[3]]: 'OH2', [A[4]]: 'MB1', [A[5]]: 'MB2' }, system: '5-1' };
  const dev = crypto.randomUUID();
  let seq = 0, t = Date.now() - 2.5 * 3600 * 1000;
  const ops = [];
  const op = (payload, dt = 40) => { t += dt * 1000; ops.push({ id: crypto.randomUUID(), deviceId: dev, deviceSeq: seq++, createdAt: new Date(t).toISOString(), payload }); };
  let rnd = 7; const r = (n) => { rnd = (rnd * 48271) % 2147483647; return rnd % n; };
  const pick = (arr) => arr[r(arr.length)];
  const hit = { H: [H[1], H[2], H[3], H[4], H[5]], A: [A[1], A[2], A[3], A[4], A[5]] };
  const setsPlan = [['H', 25, 21], ['A', 22, 25], ['H', 25, 18], ['H', 26, 24]];
  let first = 'H';
  for (const [si, [winner, h, a]] of setsPlan.entries()) {
    op({ type: 'set.start', firstServe: first, lineups: { H: LH, A: LA } }, si ? 240 : 0);
    if (si === 2) op({ type: 'substitution', side: 'H', outId: H[3], inId: H[7] }, 5);
    // Alternate points until the loser has all of theirs, then the winner closes the set: no early end.
    const lose = winner === 'H' ? 'A' : 'H';
    const W = Math.max(h, a), L = Math.min(h, a);
    const seqPts = [];
    for (let k = 0; k < L; k++) seqPts.push(winner, lose);
    for (let k = L; k < W; k++) seqPts.push(winner);
    for (const w of seqPts) {
      const l = w === 'H' ? 'A' : 'H';
      const kind = r(10);
      const arrow = (deep) => ({ x1: 0.3 + r(40) / 100, y1: deep ? 0.95 : 0.55, x2: 0.15 + r(70) / 100, y2: 0.1 + r(35) / 100 });
      if (kind < 5) {
        // Set → kill (assist for the setter), the attack drawn.
        op({ type: 'action', side: w, playerId: w === 'H' ? H[0] : A[0], skill: 'set', evaluation: 'positive' }, 3);
        op({ type: 'action', side: w, playerId: pick(hit[w]), skill: 'attack', evaluation: 'kill', extras: { attack: arrow(false) } });
      }
      else if (kind < 6) { op({ type: 'action', side: w, playerId: pick(hit[w]), skill: 'serve', evaluation: 'ace', extras: { serve: arrow(true) } }); op({ type: 'action', side: l, playerId: pick(hit[l]), skill: 'reception', evaluation: 'error' }, 1); }
      else if (kind < 7) { op({ type: 'action', side: l, playerId: pick(hit[l]), skill: 'attack', evaluation: 'blocked' }); op({ type: 'action', side: w, playerId: pick(hit[w]), skill: 'block', evaluation: 'point' }, 1); }
      else if (kind < 9) { op({ type: 'action', side: l, playerId: pick(hit[l]), skill: 'attack', evaluation: 'error' }); }
      else { op({ type: 'action', side: l, playerId: pick(hit[l]), skill: 'serve', evaluation: 'error' }); }
    }
    first = first === 'H' ? 'A' : 'H';
  }
  for (let i = 0; i < ops.length; i += 400) await post(`/live/${match}/ops`, { ops: ops.slice(i, i + 400) });
  return { match, plan: setsPlan };
}, Date.now());
step('seeded a full match (4 sets, MTY 3-1) with kills, aces, blocks, errors and a substitution');

// Match centre: finished → report prompt.
await page.goto(`${BASE}/matches/${seed.match}/live`);
await page.getByTestId('report-ready').waitFor();
await page.getByTestId('report-ready').getByRole('link', { name: 'Ver e imprimir reporte' }).click();
const rep = page.getByTestId('match-report');
await rep.waitFor();
step('finished match offers the report; opened it');

// Logos are the supplied files and render.
for (const [alt, file] of [['Conferencia Nacional', 'conferencia-nacional.svg'], ['Borregos MTY', 'borregos-mty.svg']]) {
  const img = rep.getByRole('img', { name: alt });
  if (!(await img.getAttribute('src')).endsWith(file)) fail('logo src ' + alt);
  if (!(await img.evaluate((el) => el.complete && el.naturalWidth > 0))) fail('logo not loaded: ' + alt);
}
step('header shows the Conferencia Nacional and Borregos MTY logos');

// Sets table matches the plan.
const setsText = await rep.locator('.rp-sets').innerText();
for (const [, h, a] of seed.plan) if (!setsText.includes(String(h)) || !setsText.includes(String(a))) fail('set score missing ' + h + '-' + a);
const totals = await rep.locator('.rp-sets tr.big').evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent.trim())));
const sum = (row) => row.slice(2, -1).filter(Boolean).reduce((n, x) => n + Number(x), 0);
if (totals[0][1] !== '3' || totals[1][1] !== '1') fail('sets won ' + JSON.stringify(totals));
if (sum(totals[0]) !== Number(totals[0].at(-1)) || sum(totals[1]) !== Number(totals[1].at(-1))) fail('totals');
step(`sets table: MTY 3 – AGU 1, totals ${totals[0].at(-1)}–${totals[1].at(-1)}`);

// Scoring breakdown adds up to each team's points; player totals add up to the credited points.
const perf = await page.evaluate(() => {
  const t = document.querySelector('[data-testid="report-performance"]');
  const groups = [...t.querySelectorAll('tbody.rp-grp')].map((g) => {
    const first = g.querySelector('tr');
    const tds = [...first.querySelectorAll('td')].map((x) => x.textContent.trim());
    return { label: tds[3], H: Number(tds[0] || 0), A: Number(tds[4] || 0) };
  });
  return groups;
});
const g = (l) => perf.find((x) => x.label === l);
for (const s of ['H', 'A']) {
  const parts = ['Ataque', 'Bloqueo', 'Saque', 'Error rival', 'Punto sin acción'].map((l) => g(l)?.[s] ?? 0).reduce((a, b) => a + b, 0);
  const total = g('Total')[s];
  const score = Number(totals[s === 'H' ? 0 : 1].at(-1));
  if (parts !== total || total !== score) fail(`${s}: parts ${parts} total ${total} score ${score}`);
}
if (!(g('Saque').H > 0 && g('Bloqueo').H > 0 && g('Ataque').H > 0 && g('Error rival').H > 0)) fail('every scoring category should appear: ' + JSON.stringify(perf));
step('attack + block + serve + opponent errors = total points = scoreboard, for both teams');
const players = await page.evaluate(() => [...document.querySelectorAll('[data-testid="report-team-H"] tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((x) => x.textContent.trim())));
const credited = g('Ataque').H + g('Bloqueo').H + g('Saque').H;
const playerSum = players.reduce((n, row) => n + Number(row.at(-1) || 0), 0);
if (playerSum > credited || playerSum === 0) fail(`player totals ${playerSum} vs credited ${credited}`);
if (!players.some((row) => row[1].includes('Bernal (C)'))) fail('captain mark');
if (!players.some((row) => row[1].includes('Vázquez (L)'))) fail('libero mark');
const subCells = await rep.locator('[data-testid="report-team-H"] .rp-cell.sub').allInnerTexts();
if (!subCells.includes('7')) fail('substitute cell should show #7 (replaced): ' + subCells.join(','));
const startCells = await rep.locator('[data-testid="report-team-H"] .rp-cell.start').count();
if (startCells !== 6 * 4) fail('starting position cells ' + startCells);
step('team sheet: starting positions per set, substitute #12 shown with the replaced #7, (C) and (L) marks, points by set');

if (OUT) await rep.screenshot({ path: `${OUT}/report-sheet.png` });

// Sheet 2: box score per player (points, serve, reception, attack, block, other) + tendencies.
const box = page.getByTestId('boxscore-H');
await box.waitFor();
const boxRows = await box.locator('tbody tr').evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll('td')].map((x) => x.textContent.trim())));
const tot = boxRows.at(-1);
if (tot[1] !== 'Total') fail('box score total row');
// Columns after No, Name and S1..S4: Puntos Tot = first stat column.
const nS = 5; // best of 5: S1..S5
const ptsCol = 2 + nS;
if (Number(tot[ptsCol]) !== g('Ataque').H + g('Bloqueo').H + g('Saque').H) fail(`box total points ${tot[ptsCol]} vs P-2 ${g('Ataque').H + g('Bloqueo').H + g('Saque').H}`);
const bernal = boxRows.find((r) => r[1].startsWith('Bernal'));
if (!(Number(bernal.at(-1)) > 0)) fail('setter should have assists: ' + bernal.join('|'));
const starts = boxRows.find((r) => r[1].startsWith('Alvarado')).slice(2, 2 + 4);
if (starts.join(',') !== '3,3,3,3') fail('S1..S4 starting positions ' + starts);
if (boxRows.find((r) => r[1].startsWith('Treviño'))[2 + 2] !== '*') fail('substitute marked * in S3');
step(`box score: Total points ${tot[ptsCol]} match the P-2 sheet; S1–S4 positions, * for substitutes, assists for the setter`);
const arrowsServe = await page.getByTestId('tendency-H-serve').getByTestId('tendency-arrow').count();
const arrowsAttack = await page.getByTestId('tendency-H-attack').getByTestId('tendency-arrow').count();
if (!arrowsServe || !arrowsAttack) fail(`tendency arrows serve ${arrowsServe} attack ${arrowsAttack}`);
const zoneSum = await page.getByTestId('tendency-H-attack').locator('[data-zone]').evaluateAll((z) => z.reduce((n, x) => n + Number(x.dataset.count), 0));
if (zoneSum > arrowsAttack) fail('zone counts');
if (OUT) await page.getByTestId('player-stats').screenshot({ path: `${OUT}/report-stats.png` });
step(`tendencies: MTY ${arrowsServe} serves and ${arrowsAttack} attacks drawn, shaded by landing zone with %`);

// Per set: Set 2 only.
await page.getByTestId('report-scope').getByRole('button', { name: 'Set 2' }).click();
await page.locator('[data-testid="match-report"][data-scope="2"]').waitFor();
const s2 = await page.locator('.rp-sets tr.big').evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent.trim())));
if (s2[0].length !== 4 || s2[0][2] !== String(seed.plan[1][1]) || s2[1][2] !== String(seed.plan[1][2])) fail('set 2 scope ' + JSON.stringify(s2));
if (s2[1][1] !== '1' || s2[0][1] !== '0') fail('set 2 winner AGU ' + JSON.stringify(s2));
step(`Set 2 view: only that set (MTY ${s2[0][2]} – AGU ${s2[1][2]}), its line-up, stats and tendencies`);

// Printing: one match = 2 A4 pages; "Todo" = match + every set.
const pagesOf = async () => {
  await page.emulateMedia({ media: 'print' });
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  await page.emulateMedia({ media: 'screen' });
  return { pdf, n: (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length };
};
await page.getByTestId('report-scope').getByRole('button', { name: 'Partido' }).click();
await page.locator('[data-testid="match-report"][data-scope="match"]').waitFor();
const one = await pagesOf();
if (OUT) writeFileSync(`${OUT}/reporte-partido.pdf`, one.pdf);
if (one.n !== 2) fail('match report must print on 2 A4 pages, got ' + one.n);
await page.getByTestId('report-scope').getByRole('button', { name: 'Todo' }).click();
await page.locator('[data-testid="match-report"]').nth(4).waitFor();
const all = await pagesOf();
if (OUT) writeFileSync(`${OUT}/reporte-completo-por-sets.pdf`, all.pdf);
if (all.n !== 10) fail('match + 4 sets must print on 10 pages, got ' + all.n);
step('prints: match = 2 A4 pages (result + player stats); "Todo" = 10 pages (match + each set)');

await browser.close();
if (errors.length) { console.error('FAILED:\n' + errors.join('\n')); process.exit(1); }
console.log('\nREPORT E2E PASSED');
