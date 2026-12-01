import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, registerOrg, setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
let admin: Client;
let matchId: string;
let otherMatchId: string;
let code: string;
let secret: string;
const phone = { id: randomUUID(), client: null as unknown as Client };
let seq = 0;

const mkOp = (deviceId: string, payload: unknown, extra: Record<string, unknown> = {}) => ({
  id: randomUUID(), deviceId, deviceSeq: seq++, createdAt: new Date().toISOString(), payload, ...extra,
});

beforeAll(async () => {
  ctx = await setup();
  admin = await registerOrg(ctx.app);
  const t1 = (await admin.post('/api/teams', { name: 'Lions', shortName: 'LIO', isOwnTeam: true })).data.team.id;
  const t2 = (await admin.post('/api/teams', { name: 'Tigers', shortName: 'TIG' })).data.team.id;
  const r = await admin.post('/api/matches', { homeTeamId: t1, awayTeamId: t2, scheduledAt: new Date().toISOString(), competition: 'League' });
  expect(r.statusCode).toBe(201);
  matchId = r.data.match.id;
  otherMatchId = (await admin.post('/api/matches', { homeTeamId: t2, awayTeamId: t1, scheduledAt: new Date().toISOString() })).data.match.id;
});
afterAll(async () => { await ctx.app.close(); await ctx.pool.end(); });

describe('matches', () => {
  it('validates teams and pins the default dictionary', async () => {
    const m = (await admin.get(`/api/matches/${matchId}`)).data.match;
    expect(m.dictionaryId).toBeTruthy();
    expect(m.status).toBe('scheduled');
    const bad = await admin.post('/api/matches', { homeTeamId: m.homeTeamId, awayTeamId: m.homeTeamId, scheduledAt: new Date().toISOString() });
    expect(bad.statusCode).toBe(400);
    const boot = await admin.get(`/api/live/${matchId}/bootstrap`);
    expect(boot.data.dictionary.skills.map((s: any) => s.key)).toContain('attack');
    expect(boot.data.you.canWrite).toBe(true);
  });
});

describe('shared session & joining', () => {
  it('creates one session per match with a 6-digit code (idempotent)', async () => {
    const a = await admin.post(`/api/live/${matchId}/session`);
    expect(a.statusCode).toBe(201);
    expect(a.data.session.code).toMatch(/^\d{6}$/);
    code = a.data.session.code;
    secret = a.data.session.secret;
    const b = await admin.post(`/api/live/${matchId}/session`);
    expect(b.data.session.code).toBe(code);
  });

  it('anonymous callers cannot manage sessions or read data', async () => {
    const anon = new Client(ctx.app);
    expect((await anon.post(`/api/live/${matchId}/session`)).statusCode).toBe(401);
    expect((await anon.get(`/api/live/${matchId}/bootstrap`)).statusCode).toBe(401);
  });

  it('joins with the code, without an account, and gets a match-scoped token', async () => {
    const c = new Client(ctx.app);
    const wrong = await c.post('/api/live/join', { code: code === '000000' ? '000001' : '000000', deviceId: phone.id, label: 'iPhone', kind: 'phone' });
    expect(wrong.statusCode).toBe(404);
    const r = await c.post('/api/live/join', { code, deviceId: phone.id, label: 'iPhone de Marta', kind: 'phone' });
    expect(r.statusCode).toBe(200);
    expect(r.data.matchId).toBe(matchId);
    c.bearer = r.data.token;
    phone.client = c;
    expect((await c.get(`/api/live/${matchId}/bootstrap`)).statusCode).toBe(200);
    expect((await c.get(`/api/live/${otherMatchId}/bootstrap`)).statusCode).toBe(403);
    // Device tokens cannot use the management API.
    expect((await c.get('/api/teams')).statusCode).toBe(401);
  });

  it('QR join requires the correct secret', async () => {
    const c = new Client(ctx.app);
    expect((await c.post('/api/live/join', { code, secret: 'nope', deviceId: randomUUID(), label: 'x', kind: 'tablet' })).statusCode).toBe(404);
    expect((await c.post('/api/live/join', { code, secret, deviceId: randomUUID(), label: 'iPad', kind: 'tablet' })).statusCode).toBe(200);
  });

  it('rate-limits typed code guessing', async () => {
    const c = new Client(ctx.app);
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await c.post('/api/live/join', { code: '999999', deviceId: randomUUID(), label: 'x', kind: 'phone' })).statusCode);
    expect(statuses).toContain(429);
  });
});

describe('ops ingestion', () => {
  it('stores ops, acknowledges with server sequence, and is idempotent on retry', async () => {
    const start = mkOp(phone.id, { type: 'set.start', firstServe: 'H', lineups: { H: null, A: null } });
    const r1 = await phone.client.post(`/api/live/${matchId}/ops`, { ops: [start] });
    expect(r1.statusCode).toBe(200);
    expect(r1.data.acks).toHaveLength(1);
    const r2 = await phone.client.post(`/api/live/${matchId}/ops`, { ops: [start] });
    expect(r2.data.acks[0].serverSeq).toBe(r1.data.acks[0].serverSeq);
    const { rows } = await ctx.pool.query('SELECT count(*)::int n FROM match_ops WHERE match_id=$1', [matchId]);
    expect(rows[0].n).toBe(1);
    expect((await admin.get(`/api/matches/${matchId}`)).data.match.status).toBe('live');
  });

  it('handles simultaneous sends from several devices without duplicates', async () => {
    const ipadId = randomUUID();
    const desk = randomUUID();
    const phoneOps = Array.from({ length: 10 }, () => mkOp(phone.id, { type: 'action', side: 'H', playerId: null, skill: 'serve', evaluation: 'positive' }));
    const deskOps = Array.from({ length: 10 }, () => mkOp(desk, { type: 'point', side: 'A' }));
    void ipadId;
    // Each batch is sent twice concurrently (e.g. a retry racing the original request).
    const results = await Promise.all([
      phone.client.post(`/api/live/${matchId}/ops`, { ops: phoneOps }),
      phone.client.post(`/api/live/${matchId}/ops`, { ops: phoneOps }),
      admin.post(`/api/live/${matchId}/ops`, { ops: deskOps }),
      admin.post(`/api/live/${matchId}/ops`, { ops: deskOps }),
    ]);
    expect(results.every((r) => r.statusCode === 200)).toBe(true);
    const { rows } = await ctx.pool.query('SELECT count(*)::int n, count(DISTINCT server_seq)::int s FROM match_ops WHERE match_id=$1', [matchId]);
    expect(rows[0]).toEqual({ n: 21, s: 21 });
    // Both copies acknowledge the same sequence numbers.
    expect(results[0]!.data.acks).toEqual(results[1]!.data.acks);
    const all = (await admin.get(`/api/live/${matchId}/ops?after=0`)).data.ops;
    expect(all).toHaveLength(21);
    expect(all[0]).toMatchObject({ deviceId: phone.id, payload: { type: 'set.start' } });
  });

  it('rejects a reused device sequence with a different id, spoofed devices, bad payloads and viewers', async () => {
    const reuse = mkOp(phone.id, { type: 'point', side: 'H' }, { deviceSeq: 0 });
    const r = await phone.client.post(`/api/live/${matchId}/ops`, { ops: [reuse] });
    expect(r.data.rejected).toHaveLength(1);
    expect((await phone.client.post(`/api/live/${matchId}/ops`, { ops: [mkOp(randomUUID(), { type: 'point', side: 'H' })] })).statusCode).toBe(403);
    expect((await phone.client.post(`/api/live/${matchId}/ops`, { ops: [mkOp(phone.id, { type: 'point', side: 'X' })] })).statusCode).toBe(400);
    expect((await phone.client.post(`/api/live/${matchId}/ops`, { ops: [mkOp(phone.id, { type: 'drop_table' })] })).statusCode).toBe(400);
    await admin.post('/api/users', { email: 'v@club.test', displayName: 'V', role: 'viewer', password: 'viewer-password' });
    const viewer = new Client(ctx.app);
    await viewer.post('/api/auth/login', { email: 'v@club.test', password: 'viewer-password' });
    expect((await viewer.get(`/api/live/${matchId}/bootstrap`)).data.you.canWrite).toBe(false);
    expect((await viewer.post(`/api/live/${matchId}/ops`, { ops: [mkOp(randomUUID(), { type: 'point', side: 'H' })] })).statusCode).toBe(403);
  });
});

describe('realtime', () => {
  let base = '';
  beforeAll(async () => {
    await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    base = `ws://127.0.0.1:${(ctx.app.server.address() as any).port}`;
  });
  const connect = (path: string, headers: Record<string, string> = {}) => new WebSocket(base + path, { headers });
  it('pushes ops committed by one device to every connected device, with presence', async () => {
    const deskWs = connect(`/api/live/${matchId}/ws?deviceId=${randomUUID()}&label=PC&kind=desktop`, { cookie: admin.cookie });
    const phoneWs = connect(`/api/live/${matchId}/ws?deviceId=${phone.id}&label=iPhone&kind=phone&token=${phone.client.bearer}`);
    const phoneMsgs: any[] = [];
    phoneWs.on('message', (m) => phoneMsgs.push(JSON.parse(String(m))));
    const received: any[] = [];
    deskWs.on('message', (m) => { received.push(JSON.parse(String(m))); if (process.env.DBG) console.log('DESK', String(m).slice(0, 160)); });
    await new Promise((r) => deskWs.once('open', r));
    deskWs.send(JSON.stringify({ type: 'hello', since: 0 }));
    await waitFor(() => received.some((m) => m.type === 'ops' && m.initial));
    expect(received.find((m) => m.initial).ops.length).toBe(21);
    await waitFor(() => received.some((m) => m.type === 'presence' && m.devices.length === 2));

    const op = mkOp(phone.id, { type: 'action', side: 'H', playerId: null, skill: 'attack', evaluation: 'kill' });
    await phone.client.post(`/api/live/${matchId}/ops`, { ops: [op] });
    await waitFor(() => received.some((m) => m.type === 'ops' && !m.initial && m.ops.some((o: any) => o.id === op.id)));
    const pushed = received.find((m) => m.type === 'ops' && !m.initial).ops[0];
    expect(pushed.serverSeq).toBeGreaterThan(0);

    const session = (await admin.get(`/api/live/${matchId}/session`)).data;
    expect(session.devices.find((d: any) => d.deviceId === phone.id).online).toBe(true);

    // Closing the session disconnects phones/tablets and invalidates their tokens.
    await admin.del(`/api/live/${matchId}/session`);
    await waitFor(() => phoneMsgs.some((m) => m.type === 'revoked'));
    expect((await phone.client.get(`/api/live/${matchId}/bootstrap`)).statusCode).toBe(401);
    expect((await phone.client.post('/api/live/join', { code, secret, deviceId: randomUUID(), label: 'x', kind: 'phone' })).statusCode).toBe(404);
    deskWs.terminate();
  });

  it('rejects websocket connections without credentials', async () => {
    const ws = connect(`/api/live/${matchId}/ws?deviceId=${randomUUID()}`);
    const msgs: any[] = [];
    ws.on('message', (m) => msgs.push(JSON.parse(String(m))));
    await waitFor(() => msgs.some((m) => m.type === 'error'));
    expect(msgs[0].status).toBe(401);
  });
});

async function waitFor(cond: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout waiting for condition: ' + cond.toString());
    await new Promise((r) => setTimeout(r, 20));
  }
}
