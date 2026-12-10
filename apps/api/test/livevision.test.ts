import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LiveVision } from '../src/lib/livevision.js';

/** A stand-in for the Python service: records the calls, serves a session whose events grow, then ends. */
let server: Server;
let port = 0;
const calls: { method: string; url: string; body: any }[] = [];
let state = 'running';
const events = [{ seq: 1, kind: 'window', data: { startMs: 0, endMs: 1000, state: 'service', conf: 0.9 } }];

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      calls.push({ method: req.method!, url: req.url!, body });
      res.setHeader('content-type', 'application/json');
      if (req.headers['x-vision-token'] !== 'tok') { res.statusCode = 401; return res.end('{}'); }
      if (req.method === 'POST' && req.url === '/live/warm') return res.end(JSON.stringify({ warm: { state: 'loading' } }));
      if (req.method === 'POST' && req.url === '/live/sessions') return res.end(JSON.stringify({ session: { state: 'loading', videoId: body.videoId } }));
      if (req.method === 'POST' && req.url?.endsWith('/end')) { state = 'ended'; return res.end(JSON.stringify({ session: { state: 'ending' } })); }
      const m = req.url?.match(/^\/live\/sessions\/([^/?]+)\?after=(\d+)$/);
      if (m) {
        const after = Number(m[2]);
        return res.end(JSON.stringify({ seq: events.at(-1)!.seq, status: { state, fps: 31.5 }, events: events.filter((e) => e.seq > after) }));
      }
      if (req.url?.endsWith('/chain')) return res.end(JSON.stringify({ chain: { live: true, candidates: [], seq: events.at(-1)!.seq } }));
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const until = async (fn: () => boolean, ms = 5000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 50)); } };

describe('LiveVision (server side of «Visión en vivo»)', () => {
  it('follows the recording of an armed match, relays its events and ends it before the remux', async () => {
    const vm: any = { state: 'running', port: 1, token: 'tok', url: (p: string) => `http://127.0.0.1:${port}${p}`, ensure: async () => {} };
    const sent: { m: string; msg: any }[] = [];
    const lv = new LiveVision(vm, (m, msg) => sent.push({ m, msg }), { warn: () => {} });
    // Not armed: a recording starts nothing.
    await lv.recordingStarted('m1', 'v0');
    expect(calls).toHaveLength(0);
    expect(lv.state('m1')).toMatchObject({ armed: false, videoId: null });
    // Armed with a saved camera: the next recording gets a session, and every device hears about it.
    expect(await lv.arm('m1', true, 'cam-1')).toMatchObject({ armed: true, cameraProfileId: 'cam-1' });
    expect(calls.at(-1)).toMatchObject({ method: 'POST', url: '/live/warm' });  // the models load as soon as it is on
    await lv.recordingStarted('m1', 'v1');
    expect(calls.at(-1)).toMatchObject({ method: 'POST', url: '/live/sessions', body: { videoId: 'v1', matchId: 'm1', cameraProfileId: 'cam-1' } });
    expect(lv.state('m1').videoId).toBe('v1');
    // A second camera recording at the same time: one camera at a time.
    await lv.recordingStarted('m1', 'v2');
    expect(calls.filter((c) => c.url === '/live/sessions')).toHaveLength(1);
    // The events reach the match's devices, in order.
    await until(() => sent.some((s) => s.msg.events?.length));
    const relay = sent.find((s) => s.msg.events)!;
    expect(relay).toMatchObject({ m: 'm1', msg: { type: 'vision', videoId: 'v1', events: [{ seq: 1, kind: 'window' }] } });
    events.push({ seq: 2, kind: 'window', data: { startMs: 1000, endMs: 2000, state: 'play', conf: 0.9 } });
    await until(() => sent.some((s) => s.msg.events?.[0]?.seq === 2));
    expect(sent.filter((s) => s.msg.events).flatMap((s) => s.msg.events.map((e: any) => e.seq))).toEqual([1, 2]);
    // A late device gets the chain so far.
    expect(await lv.snapshot('m1')).toMatchObject({ state: { videoId: 'v1' }, chain: { live: true, seq: 2 } });
    // Another video's end is not ours; ours ends the session (the server then remuxes the file).
    await lv.recordingEnded('other');
    expect(calls.some((c) => c.url.endsWith('/end'))).toBe(false);
    await lv.recordingEnded('v1');
    expect(calls.at(-1)).toMatchObject({ method: 'POST', url: '/live/sessions/v1/end' });
    await until(() => sent.some((s) => s.msg.state?.status?.state === 'ended' && !s.msg.events));
    // Off: armed no more; a new recording starts nothing.
    expect(await lv.arm('m1', false, null)).toMatchObject({ armed: false });
    const n = calls.length;
    await lv.recordingStarted('m1', 'v3');
    expect(calls.length).toBe(n);
    lv.stopAll();
  });

  it('says why when the vision module cannot start', async () => {
    const vm: any = { state: 'not_installed', port: null, token: 't', url: () => '', ensure: async () => { throw new Error('El módulo de visión no está instalado.'); } };
    const sent: any[] = [];
    const lv = new LiveVision(vm, (_m, msg) => sent.push(msg), { warn: () => {} });
    const st = await lv.arm('m2', true, null);
    expect(st).toMatchObject({ armed: true, error: 'El módulo de visión no está instalado.' });
    await lv.recordingStarted('m2', 'v9');
    expect(lv.state('m2').error).toMatch(/^Visión en vivo: El módulo de visión no está instalado/);
    expect(sent.at(-1)).toMatchObject({ type: 'vision', state: { armed: true } });
  });
});
