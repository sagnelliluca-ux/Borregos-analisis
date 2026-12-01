import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, registerOrg, setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.app.close(); await ctx.pool.end(); });

describe('auth', () => {
  it('registers an organization with an admin and opens a session', async () => {
    const c = await registerOrg(ctx.app);
    const me = await c.get('/api/auth/me');
    expect(me.statusCode).toBe(200);
    expect(me.data.user).toMatchObject({ email: 'admin@club.test', role: 'admin', organizationName: 'Test Club' });
    expect(me.data.user.password_hash).toBeUndefined();
  });

  it('sets an httpOnly, SameSite=Strict session cookie', async () => {
    const c = new Client(ctx.app);
    const r = await c.post('/api/auth/register', { organizationName: 'Cookie FC', displayName: 'A', email: 'cookie@x.test', password: 'long-enough-pw' });
    const raw = String(r.headers['set-cookie']);
    expect(raw).toMatch(/HttpOnly/);
    expect(raw).toMatch(/SameSite=Strict/);
  });

  it('rejects duplicate email, weak password, bad login, and anonymous access', async () => {
    const c = new Client(ctx.app);
    expect((await c.post('/api/auth/register', { organizationName: 'XX', displayName: 'X', email: 'ADMIN@club.test', password: 'correct-horse-1' })).statusCode).toBe(409);
    expect((await c.post('/api/auth/register', { organizationName: 'XY', displayName: 'X', email: 'new@club.test', password: 'short' })).statusCode).toBe(400);
    expect((await c.post('/api/auth/login', { email: 'admin@club.test', password: 'wrong-password' })).statusCode).toBe(401);
    expect((await c.post('/api/auth/login', { email: 'nobody@club.test', password: 'wrong-password' })).statusCode).toBe(401);
    expect((await c.get('/api/teams')).statusCode).toBe(401);
  });

  it('logs in case-insensitively and logs out', async () => {
    const c = new Client(ctx.app);
    const r = await c.post('/api/auth/login', { email: 'Admin@Club.test', password: 'correct-horse-1' });
    expect(r.statusCode).toBe(200);
    expect((await c.get('/api/auth/me')).statusCode).toBe(200);
    await c.post('/api/auth/logout');
    expect((await c.get('/api/auth/me')).statusCode).toBe(401);
  });

  it('rejects non-JSON state-changing requests (CSRF guard)', async () => {
    const r = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'text/plain' }, payload: 'x' });
    expect([415, 400]).toContain(r.statusCode);
  });

  it('enforces roles: viewer cannot edit, only admin manages users', async () => {
    const admin = new Client(ctx.app);
    await admin.post('/api/auth/login', { email: 'admin@club.test', password: 'correct-horse-1' });
    const created = await admin.post('/api/users', { email: 'viewer@club.test', displayName: 'Viewer', role: 'viewer', password: 'viewer-password' });
    expect(created.statusCode).toBe(201);

    const viewer = new Client(ctx.app);
    await viewer.post('/api/auth/login', { email: 'viewer@club.test', password: 'viewer-password' });
    expect((await viewer.get('/api/teams')).statusCode).toBe(200);
    expect((await viewer.post('/api/teams', { name: 'Nope', shortName: 'NO' })).statusCode).toBe(403);
    expect((await viewer.post('/api/users', { email: 'z@club.test', displayName: 'Z', role: 'admin', password: 'zzzzzzzzzzzz' })).statusCode).toBe(403);

    // Promotion applies immediately because the user is reloaded on each request.
    await admin.patch(`/api/users/${created.data.user.id}`, { role: 'analyst' });
    expect((await viewer.post('/api/teams', { name: 'Now OK', shortName: 'OK' })).statusCode).toBe(201);

    const me = (await admin.get('/api/auth/me')).data.user;
    expect((await admin.patch(`/api/users/${me.id}`, { role: 'viewer' })).statusCode).toBe(400);
    expect((await admin.del(`/api/users/${me.id}`)).statusCode).toBe(400);
  });
});
