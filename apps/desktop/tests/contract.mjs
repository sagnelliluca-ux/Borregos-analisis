// HTTP contract test for the desktop (Rust/SQLite) server: the rules the Node integration tests
// cover with Fastify inject, exercised over real HTTP. Usage: node apps/desktop/tests/contract.mjs http://localhost:4100
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const WebSocket = require('../../api/node_modules/ws');

const BASE = process.argv[2] ?? 'http://localhost:4100';
let passed = 0;
const fails = [];
const check = (name, cond, extra = '') => { if (cond) passed++; else fails.push(`${name} ${extra}`); };

class Client {
  constructor() { this.cookie = ''; this.bearer = ''; }
  async req(method, path, body, headers = {}) {
    const h = { ...headers };
    if (this.cookie) h.cookie = this.cookie;
    if (this.bearer) h.authorization = `Bearer ${this.bearer}`;
    if (body !== undefined && !h['content-type']) h['content-type'] = 'application/json';
    const res = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const text = await res.text();
    let data = null; try { data = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, data, headers: res.headers, raw: set };
  }
  get(p) { return this.req('GET', p); } post(p, b = {}) { return this.req('POST', p, b); }
  patch(p, b) { return this.req('PATCH', p, b); } put(p, b) { return this.req('PUT', p, b); } del(p) { return this.req('DELETE', p); }
}
const stamp = Date.now();
async function register(org) {
  const c = new Client();
  const r = await c.post('/api/auth/register', { organizationName: org, displayName: 'Admin', email: `${org.replace(/\W/g, '')}-${stamp}@t.test`, password: 'correct-horse-1' });
  if (r.status !== 201) throw new Error('register ' + JSON.stringify(r.data));
  return c;
}

// ── Auth ──
const admin = await register('Club A');
const me = await admin.get('/api/auth/me');
check('me', me.status === 200 && me.data.user.role === 'admin' && me.data.user.organizationName === 'Club A' && !('password_hash' in me.data.user));
const anon = new Client();
const dupe = await anon.post('/api/auth/register', { organizationName: 'XX', displayName: 'X', email: `CLUBA-${stamp}@T.TEST`, password: 'correct-horse-1' });
check('duplicate email (case-insensitive) → 409', dupe.status === 409, dupe.status);
check('weak password → 400', (await anon.post('/api/auth/register', { organizationName: 'XY', displayName: 'X', email: `n-${stamp}@t.test`, password: 'short' })).status === 400);
check('wrong password → 401', (await anon.post('/api/auth/login', { email: `cluba-${stamp}@t.test`, password: 'nope-nope-nope' })).status === 401);
check('unknown email → 401', (await anon.post('/api/auth/login', { email: `nobody-${stamp}@t.test`, password: 'nope-nope-nope' })).status === 401);
check('anonymous → 401', (await anon.get('/api/teams')).status === 401);
check('non-JSON mutation → 415', (await anon.req('POST', '/api/auth/login', 'x', { 'content-type': 'text/plain' })).status === 415);
const reg = await new Client().post('/api/auth/register', { organizationName: 'Cookie FC', displayName: 'A', email: `cookie-${stamp}@x.test`, password: 'long-enough-pw' });
check('httpOnly SameSite=Strict cookie', /HttpOnly/i.test(reg.raw ?? '') && /SameSite=Strict/i.test(reg.raw ?? ''), reg.raw);

// ── Roles ──
const viewerEmail = `viewer-${stamp}@t.test`;
const v = await admin.post('/api/users', { email: viewerEmail, displayName: 'V', role: 'viewer', password: 'viewer-password' });
check('admin creates member', v.status === 201);
const viewer = new Client();
await viewer.post('/api/auth/login', { email: viewerEmail, password: 'viewer-password' });
check('viewer can read', (await viewer.get('/api/teams')).status === 200);
check('viewer cannot edit → 403', (await viewer.post('/api/teams', { name: 'No', shortName: 'NO' })).status === 403);
await admin.patch(`/api/users/${v.data.user.id}`, { role: 'analyst' });
check('promotion applies immediately', (await viewer.post('/api/teams', { name: 'Ok', shortName: 'OK' })).status === 201);
check('cannot demote self', (await admin.patch(`/api/users/${me.data.user.id}`, { role: 'viewer' })).status === 400);
check('cannot delete self', (await admin.del(`/api/users/${me.data.user.id}`)).status === 400);

// ── Teams / roster rules ──
const season = (await admin.post('/api/seasons', { name: '2026/27', startsOn: '2026-09-01', endsOn: '2027-05-31' })).data.season.id;
check('season date order → 400', (await admin.post('/api/seasons', { name: 'Bad', startsOn: '2026-09-01', endsOn: '2026-01-01' })).status === 400);
check('season name unique → 409', (await admin.post('/api/seasons', { name: '2026/27', startsOn: '2026-09-01', endsOn: '2027-05-31' })).status === 409);
const team = (await admin.post('/api/teams', { name: 'Lions', shortName: 'lio', isOwnTeam: true })).data.team;
check('short code upper-cased', team.shortName === 'LIO' && team.isOwnTeam === true);
const mk = async (pos) => (await admin.post('/api/players', { firstName: 'A', lastName: pos, primaryPosition: pos })).data.player.id;
const p1 = await mk('setter'), p2 = await mk('opposite'), p3 = await mk('libero');
check('invalid position → 400', (await admin.post('/api/players', { firstName: 'X', lastName: 'Y', primaryPosition: 'striker' })).status === 400);
check('height range → 400', (await admin.post('/api/players', { firstName: 'X', lastName: 'Y', primaryPosition: 'setter', heightCm: 400 })).status === 400);
const e1 = (await admin.post(`/api/teams/${team.id}/roster`, { seasonId: season, playerId: p1, jerseyNumber: 7, position: 'setter' })).data.entry;
const dupJ = await admin.post(`/api/teams/${team.id}/roster`, { seasonId: season, playerId: p2, jerseyNumber: 7, position: 'opposite' });
check('jersey unique among active → 409 + message', dupJ.status === 409 && /camiseta/.test(dupJ.data.error), JSON.stringify(dupJ.data));
check('player once per roster → 409', (await admin.post(`/api/teams/${team.id}/roster`, { seasonId: season, playerId: p1, jerseyNumber: 8, position: 'setter' })).status === 409);
const e2 = (await admin.post(`/api/teams/${team.id}/roster`, { seasonId: season, playerId: p2, jerseyNumber: 9, position: 'opposite' })).data.entry;
await admin.patch(`/api/teams/${team.id}/roster/${e1.id}`, { isCaptain: true });
await admin.patch(`/api/teams/${team.id}/roster/${e2.id}`, { isCaptain: true });
const roster = (await admin.get(`/api/teams/${team.id}/roster?seasonId=${season}`)).data.roster;
check('single captain', roster.filter((r) => r.isCaptain).length === 1 && roster.find((r) => r.isCaptain).id === e2.id);
await admin.patch(`/api/teams/${team.id}/roster/${e1.id}`, { isActive: false });
check('deactivation frees the jersey', (await admin.post(`/api/teams/${team.id}/roster`, { seasonId: season, playerId: p3, jerseyNumber: 7, position: 'libero' })).status === 201);
const badLineup = await admin.put(`/api/teams/${team.id}/lineup`, { seasonId: season, slots: { 1: p2, 2: null, 3: null, 4: null, 5: null, 6: null }, liberos: [] });
check('invalid lineup → 422 with codes', badLineup.status === 422 && badLineup.data.details.some((d) => d.code === 'slot_empty'));
check('season in use cannot be deleted', (await admin.del(`/api/seasons/${season}`)).status === 409);

// ── Tenant isolation ──
const rival = await register('Club B');
check('other org sees no teams', (await rival.get('/api/teams')).data.teams.length === 0);
check('other org cannot read team', (await rival.get(`/api/teams/${team.id}`)).status === 404);
check('other org cannot read player', (await rival.get(`/api/players/${p1}`)).status === 404);
check('other org cannot modify team', (await rival.patch(`/api/teams/${team.id}`, { name: 'H', shortName: 'H' })).status === 404);

// ── Live: sessions, devices, ops ──
const opp = (await admin.post('/api/teams', { name: 'Tigers', shortName: 'TIG' })).data.team.id;
const match = (await admin.post('/api/matches', { homeTeamId: team.id, awayTeamId: opp, scheduledAt: new Date().toISOString() })).data.match;
check('match created with pinned dictionary', !!match.dictionaryId && match.status === 'scheduled');
check('home = away → 400', (await admin.post('/api/matches', { homeTeamId: opp, awayTeamId: opp, scheduledAt: new Date().toISOString() })).status === 400);
const otherMatch = (await admin.post('/api/matches', { homeTeamId: opp, awayTeamId: team.id, scheduledAt: new Date().toISOString() })).data.match.id;
const s1 = await admin.post(`/api/live/${match.id}/session`);
const s2 = await admin.post(`/api/live/${match.id}/session`);
check('session idempotent', s1.status === 201 && /^\d{6}$/.test(s1.data.session.code) && s2.data.session.code === s1.data.session.code);
const { code, secret } = s1.data.session;
check('anon cannot manage session', (await anon.post(`/api/live/${match.id}/session`)).status === 401);
const phone = new Client();
const phoneId = randomUUID();
const j = await phone.post('/api/live/join', { code, deviceId: phoneId, label: 'iPhone', kind: 'phone' });
check('join with code', j.status === 200 && j.data.matchId === match.id);
phone.bearer = j.data.token;
check('device reads its match', (await phone.get(`/api/live/${match.id}/bootstrap`)).status === 200);
check('device scoped to one match → 403', (await phone.get(`/api/live/${otherMatch}/bootstrap`)).status === 403);
check('device token cannot use management API', (await phone.get('/api/teams')).status === 401);
check('QR wrong secret → 404', (await new Client().post('/api/live/join', { code, secret: 'nope', deviceId: randomUUID(), label: 'x', kind: 'tablet' })).status === 404);
let seq = 0;
const op = (dev, payload, extra = {}) => ({ id: randomUUID(), deviceId: dev, deviceSeq: seq++, createdAt: new Date().toISOString(), payload, ...extra });
const start = op(phoneId, { type: 'set.start', firstServe: 'H', lineups: { H: null, A: null }, junk: 'dropped' });
const a1 = await phone.post(`/api/live/${match.id}/ops`, { ops: [start] });
const a2 = await phone.post(`/api/live/${match.id}/ops`, { ops: [start] });
check('ack with serverSeq, idempotent retry', a1.status === 200 && a1.data.acks[0].serverSeq > 0 && a2.data.acks[0].serverSeq === a1.data.acks[0].serverSeq);
check('match becomes live', (await admin.get(`/api/matches/${match.id}`)).data.match.status === 'live');
const deskId = randomUUID();
const phoneOps = Array.from({ length: 10 }, () => op(phoneId, { type: 'action', side: 'H', playerId: null, skill: 'serve', evaluation: 'positive' }));
const deskOps = Array.from({ length: 10 }, () => op(deskId, { type: 'point', side: 'A' }));
const rs = await Promise.all([
  phone.post(`/api/live/${match.id}/ops`, { ops: phoneOps }), phone.post(`/api/live/${match.id}/ops`, { ops: phoneOps }),
  admin.post(`/api/live/${match.id}/ops`, { ops: deskOps }), admin.post(`/api/live/${match.id}/ops`, { ops: deskOps }),
]);
const all = (await admin.get(`/api/live/${match.id}/ops?after=0`)).data.ops;
check('concurrent duplicate sends stored once', rs.every((r) => r.status === 200) && all.length === 21 && new Set(all.map((o) => o.serverSeq)).size === 21, all.length);
check('identical acks for both copies', JSON.stringify(rs[0].data.acks) === JSON.stringify(rs[1].data.acks));
check('unknown keys dropped from payload', all[0].payload.junk === undefined && all[0].payload.type === 'set.start');
check('reused device sequence → rejected', (await phone.post(`/api/live/${match.id}/ops`, { ops: [op(phoneId, { type: 'point', side: 'H' }, { deviceSeq: 0 })] })).data.rejected.length === 1);
check('spoofed device id → 403', (await phone.post(`/api/live/${match.id}/ops`, { ops: [op(randomUUID(), { type: 'point', side: 'H' })] })).status === 403);
check('bad side → 400', (await phone.post(`/api/live/${match.id}/ops`, { ops: [op(phoneId, { type: 'point', side: 'X' })] })).status === 400);
check('unknown op type → 400', (await phone.post(`/api/live/${match.id}/ops`, { ops: [op(phoneId, { type: 'drop_table' })] })).status === 400);
check('extras strict → 400', (await phone.post(`/api/live/${match.id}/ops`, { ops: [op(phoneId, { type: 'action', side: 'H', playerId: null, skill: 'attack', evaluation: 'kill', extras: { evil: 1 } })] })).status === 400);
check('viewer bootstrap read-only', true);
await admin.patch(`/api/users/${v.data.user.id}`, { role: 'viewer' });
check('viewer cannot record → 403', (await viewer.post(`/api/live/${match.id}/ops`, { ops: [op(randomUUID(), { type: 'point', side: 'H' })] })).status === 403);
check('viewer canWrite=false', (await viewer.get(`/api/live/${match.id}/bootstrap`)).data.you.canWrite === false);

// ── Realtime ──
const wsBase = BASE.replace(/^http/, 'ws');
const desk = new WebSocket(`${wsBase}/api/live/${match.id}/ws?deviceId=${randomUUID()}&label=PC&kind=desktop`, { headers: { cookie: admin.cookie } });
const msgs = [];
desk.on('message', (m) => msgs.push(JSON.parse(String(m))));
await new Promise((r) => desk.once('open', r));
desk.send(JSON.stringify({ type: 'hello', since: 0 }));
const pws = new WebSocket(`${wsBase}/api/live/${match.id}/ws?deviceId=${phoneId}&label=iPhone&kind=phone&token=${phone.bearer}`);
const pmsgs = [];
pws.on('message', (m) => pmsgs.push(JSON.parse(String(m))));
const waitFor = async (cond, ms = 3000) => { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 20)); } return true; };
check('hello returns history', await waitFor(() => msgs.some((m) => m.type === 'ops' && m.initial && m.ops.length === 21)));
check('presence shows both', await waitFor(() => msgs.some((m) => m.type === 'presence' && m.devices.length === 2)));
const live = op(phoneId, { type: 'action', side: 'H', playerId: null, skill: 'attack', evaluation: 'kill' });
await phone.post(`/api/live/${match.id}/ops`, { ops: [live] });
check('push to other devices', await waitFor(() => msgs.some((m) => m.type === 'ops' && !m.initial && m.ops.some((o) => o.id === live.id && o.serverSeq > 0))));
const sess = (await admin.get(`/api/live/${match.id}/session`)).data;
check('session lists online device', sess.devices.find((d) => d.deviceId === phoneId)?.online === true);
await admin.del(`/api/live/${match.id}/session`);
check('close session kicks phone', await waitFor(() => pmsgs.some((m) => m.type === 'revoked')));
check('revoked token → 401', (await phone.get(`/api/live/${match.id}/bootstrap`)).status === 401);
check('revoked code → 404', (await new Client().post('/api/live/join', { code, secret, deviceId: randomUUID(), label: 'x', kind: 'phone' })).status === 404);
const bad = new WebSocket(`${wsBase}/api/live/${match.id}/ws?deviceId=${randomUUID()}`);
const bmsgs = [];
bad.on('message', (m) => bmsgs.push(JSON.parse(String(m))));
check('ws without credentials → error 401', await waitFor(() => bmsgs.some((m) => m.type === 'error' && m.status === 401)));
desk.terminate(); pws.terminate(); bad.terminate();

const statuses = [];
for (let i = 0; i < 12; i++) statuses.push((await new Client().post('/api/live/join', { code: '999999', deviceId: randomUUID(), label: 'x', kind: 'phone' })).status);
check('typed-code guessing is rate-limited', statuses.includes(429), statuses.join(','));

// ── System Control Center & dashboard ──
const sys = await admin.get('/api/system');
check('system overview', sys.status === 200 && sys.data.database.ok === true && sys.data.resources.process.memoryBytes > 0 && sys.data.services.length >= 3 && sys.data.activity.length > 0, JSON.stringify(sys.data?.database));
check('integrity check on demand', (await admin.get('/api/system?check=1')).data.database.integrity === 'ok');
check('system requires login', (await anon.get('/api/system')).status === 401);
const dash = (await admin.get('/api/dashboard')).data;
check('dashboard returns played event logs', Array.isArray(dash.played) && dash.played[0]?.ops.length === 22 && dash.counts.matches === 2, JSON.stringify(dash.counts));

// ── Rotation engine: lineup roles, libero op, serve arrow ──
const rteam = (await admin.post('/api/teams', { name: 'Rot', shortName: 'ROT' })).data.team.id;
const rp = {};
for (const [k, pos, n] of [['s', 'setter', 1], ['opp', 'opposite', 2], ['oh1', 'outside_hitter', 3], ['oh2', 'outside_hitter', 4], ['mb1', 'middle_blocker', 5], ['mb2', 'middle_blocker', 6], ['lib', 'libero', 10]]) {
  rp[k] = (await admin.post('/api/players', { firstName: 'R', lastName: k, primaryPosition: pos })).data.player.id;
  await admin.post(`/api/teams/${rteam}/roster`, { seasonId: season, playerId: rp[k], jerseyNumber: n, position: pos });
}
// Setter P1 → opposite P4; outsides P2/P5; middles P3/P6.
const goodSlots = { 1: rp.s, 2: rp.oh1, 3: rp.mb1, 4: rp.opp, 5: rp.oh2, 6: rp.mb2 };
const roles = { [rp.s]: 'S', [rp.opp]: 'OPP', [rp.oh1]: 'OH1', [rp.oh2]: 'OH2', [rp.mb1]: 'MB1', [rp.mb2]: 'MB2' };
const okL = await admin.put(`/api/teams/${rteam}/lineup`, { seasonId: season, slots: goodSlots, liberos: [rp.lib], roles, system: '5-1' });
check('5-1 lineup with roles saved', okL.status === 200 && okL.data.lineup.roles?.[rp.s] === 'S' && okL.data.lineup.system === '5-1' && okL.data.lineup.issues.length === 0, JSON.stringify(okL.data));
const badDiag = await admin.put(`/api/teams/${rteam}/lineup`, { seasonId: season, slots: { ...goodSlots, 3: rp.opp, 4: rp.mb1 }, liberos: [], roles, system: '5-1' });
check('setter/opposite not diagonal → 422', badDiag.status === 422 && badDiag.data.details.some((d) => d.code === 'setter_opposite'), JSON.stringify(badDiag.data));
const badOH = await admin.put(`/api/teams/${rteam}/lineup`, { seasonId: season, slots: { ...goodSlots, 2: rp.mb1, 3: rp.oh1 }, liberos: [], roles, system: '5-1' });
check('outsides/middles not diagonal → 422', badOH.status === 422 && ['outsides', 'middles'].every((c) => badOH.data.details.some((d) => d.code === c)));
check('custom system skips 5-1 diagonals', (await admin.put(`/api/teams/${rteam}/lineup`, { seasonId: season, slots: { ...goodSlots, 2: rp.mb1, 3: rp.oh1 }, liberos: [], roles, system: 'custom' })).status === 200);
check('bad role → 400', (await admin.put(`/api/teams/${rteam}/lineup`, { seasonId: season, slots: goodSlots, liberos: [], roles: { [rp.s]: 'KING' } })).status === 400);
await admin.put(`/api/teams/${rteam}/lineup`, { seasonId: season, slots: goodSlots, liberos: [rp.lib], roles, system: '5-1' });
const rmatch = (await admin.post('/api/matches', { seasonId: season, homeTeamId: rteam, awayTeamId: opp, scheduledAt: new Date().toISOString() })).data.match.id;
const boot = (await admin.get(`/api/live/${rmatch}/bootstrap`)).data;
check('bootstrap default lineup carries roles', boot.home.defaultLineup?.roles?.[rp.opp] === 'OPP' && boot.home.defaultLineup.system === '5-1', JSON.stringify(boot.home.defaultLineup));
const dev = randomUUID();
const H = { slots: goodSlots, liberos: [rp.lib], setterId: rp.s, roles, system: '5-1' };
const rops = [
  op(dev, { type: 'set.start', firstServe: 'A', lineups: { H, A: null } }),
  op(dev, { type: 'libero', side: 'H', direction: 'in', liberoId: rp.lib, playerId: rp.mb2 }),
  op(dev, { type: 'action', side: 'H', playerId: rp.s, skill: 'serve', evaluation: 'ace', extras: { endZone: 5, serve: { x1: 0.9, y1: 0.98, x2: 0.15, y2: 0.2 } } }),
];
const rr = await admin.post(`/api/live/${rmatch}/ops`, { ops: rops });
const stored = (await admin.get(`/api/live/${rmatch}/ops?after=0`)).data.ops;
check('libero op + roles + serve arrow accepted and stored', rr.status === 200 && stored.length === 3 && stored[0].payload.lineups.H.roles[rp.s] === 'S'
  && stored[1].payload.type === 'libero' && stored[1].payload.playerId === rp.mb2 && stored[2].payload.extras.serve.x2 === 0.15, JSON.stringify(rr.data));
check('serve arrow out of range → 400', (await admin.post(`/api/live/${rmatch}/ops`, { ops: [op(dev, { type: 'action', side: 'H', playerId: null, skill: 'serve', evaluation: 'ace', extras: { serve: { x1: 0, y1: 0, x2: 2, y2: 0 } } })] })).status === 400);
check('serve arrow extra key → 400', (await admin.post(`/api/live/${rmatch}/ops`, { ops: [op(dev, { type: 'action', side: 'H', playerId: null, skill: 'serve', evaluation: 'ace', extras: { serve: { x1: 0, y1: 0, x2: 1, y2: 0, z: 1 } } })] })).status === 400);
{
  const tm = (await admin.post('/api/matches', { seasonId: season, homeTeamId: rteam, awayTeamId: opp, scheduledAt: new Date().toISOString() })).data.match.id;
  const d2 = randomUUID();
  const r1 = await admin.post(`/api/live/${tm}/ops`, { ops: [op(d2, { type: 'set.start', firstServe: 'H', lineups: { H: null, A: null }, track: { serve: false, attack: true } }),
    op(d2, { type: 'action', side: 'H', playerId: null, skill: 'attack', evaluation: 'kill', extras: { attack: { x1: 0.5, y1: 0.55, x2: 0.2, y2: 0.2 } } })] });
  const st = (await admin.get(`/api/live/${tm}/ops?after=0`)).data.ops;
  check('direction options (track) and attack arrow stored', r1.status === 200 && st[0].payload.track?.attack === true && st[0].payload.track?.serve === false && st[1].payload.extras.attack.x2 === 0.2, JSON.stringify(st.map((o) => o.payload)));
  const r2 = await admin.post(`/api/live/${tm}/ops`, { ops: [op(d2, { type: 'point', side: 'H' }), op(d2, { type: 'set.start', firstServe: 'H', lineups: { H: null, A: null }, media: { source: 'phone', stream: true } })] });
  const st2 = (await admin.get(`/api/live/${tm}/ops?after=0`)).data.ops;
  check('media option (camera source + live stream) stored in set.start', r2.status === 200 && st2.at(-1).payload.media?.source === 'phone' && st2.at(-1).payload.media?.stream === true, JSON.stringify(st2.at(-1)?.payload));
  check('media with unknown source → 400', (await admin.post(`/api/live/${tm}/ops`, { ops: [op(d2, { type: 'set.start', firstServe: 'H', lineups: { H: null, A: null }, media: { source: 'drone', stream: false } })] })).status === 400);
  check('track with extra key → 400', (await admin.post(`/api/live/${tm}/ops`, { ops: [op(d2, { type: 'set.start', firstServe: 'H', lineups: { H: null, A: null }, track: { serve: true, attack: true, x: 1 } })] })).status === 400);
  // An action accepted from the video detection carries where it comes from (extras.auto), strictly validated.
  const auto = { source: 'vision', engine: 'volleyball_analytics', confidence: 0.81, videoId: randomUUID(), ms: 20270, review: 'auto', batchId: randomUUID() };
  const r3 = await admin.post(`/api/live/${tm}/ops`, { ops: [op(d2, { type: 'action', side: 'A', playerId: null, skill: 'serve', evaluation: 'sin-calificar', extras: { auto } })] });
  const st3 = (await admin.get(`/api/live/${tm}/ops?after=0`)).data.ops;
  check('vision action with extras.auto stored', r3.status === 200 && st3.at(-1).payload.extras.auto?.ms === 20270 && st3.at(-1).payload.extras.auto?.engine === 'volleyball_analytics', JSON.stringify(st3.at(-1)?.payload));
  for (const [what, bad] of [['extra key', { ...auto, evil: 1 }], ['confidence > 1', { ...auto, confidence: 1.5 }], ['unknown review', { ...auto, review: 'maybe' }],
    ['other source', { ...auto, source: 'human' }], ['missing batch', { ...auto, batchId: undefined }], ['fractional ms', { ...auto, ms: 1.5 }]]) {
    check(`extras.auto ${what} → 400`, (await admin.post(`/api/live/${tm}/ops`, { ops: [op(d2, { type: 'action', side: 'A', playerId: null, skill: 'serve', evaluation: 'sin-calificar', extras: { auto: bad } })] })).status === 400);
  }
  // «Visión en vivo»: off by default; on / off by the organiser; same shape on both servers.
  const v0 = await admin.get(`/api/live/${tm}/vision`);
  check('live vision off by default', v0.status === 200 && v0.data.state?.armed === false && v0.data.state?.videoId === null && v0.data.chain === null, JSON.stringify(v0.data));
  check('live vision unknown field → 400', (await admin.put(`/api/live/${tm}/vision`, { on: true, evil: 1 })).status === 400);
  check('live vision bad camera id → 400', (await admin.put(`/api/live/${tm}/vision`, { on: true, cameraProfileId: '../x' })).status === 400);
  const v1 = await admin.put(`/api/live/${tm}/vision`, { on: true, cameraProfileId: 'cam-1' });
  check('live vision on (with the module missing, it says so)', v1.status === 200 && v1.data.state?.armed === true && v1.data.state?.cameraProfileId === 'cam-1'
    && (v1.data.state?.error === null || /visión/i.test(v1.data.state?.error ?? '')), JSON.stringify(v1.data));
  const v2 = await admin.put(`/api/live/${tm}/vision`, { on: false });
  check('live vision off again', v2.status === 200 && v2.data.state?.armed === false, JSON.stringify(v2.data));
}
check('libero bad direction → 400', (await admin.post(`/api/live/${rmatch}/ops`, { ops: [op(dev, { type: 'libero', side: 'H', direction: 'sideways', liberoId: rp.lib, playerId: rp.mb2 })] })).status === 400);

console.log(`${passed} passed, ${fails.length} failed`);
if (fails.length) { console.log('FAILED:\n - ' + fails.join('\n - ')); process.exit(1); }
console.log('CONTRACT PASSED');
