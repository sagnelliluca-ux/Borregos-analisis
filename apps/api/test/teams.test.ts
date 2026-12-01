import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerOrg, setup, type Client } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
let c: Client;
let seasonId: string;
let teamId: string;
const players: Record<string, string> = {};

beforeAll(async () => {
  ctx = await setup();
  c = await registerOrg(ctx.app);
  seasonId = (await c.post('/api/seasons', { name: '2026/27', startsOn: '2026-09-01', endsOn: '2027-05-31' })).data.season.id;
});
afterAll(async () => { await ctx.app.close(); await ctx.pool.end(); });

const SQUAD = [
  ['s', 'Ana', 'Setter', 'setter', 1], ['oh1', 'Bea', 'Outside', 'outside_hitter', 2], ['mb1', 'Cara', 'Middle', 'middle_blocker', 3],
  ['op', 'Dana', 'Oppo', 'opposite', 4], ['oh2', 'Eva', 'Wing', 'outside_hitter', 5], ['mb2', 'Fay', 'Block', 'middle_blocker', 6],
  ['l', 'Gia', 'Libero', 'libero', 7],
] as const;

describe('seasons', () => {
  it('validates date order and unique names', async () => {
    expect((await c.post('/api/seasons', { name: 'Bad', startsOn: '2026-09-01', endsOn: '2026-01-01' })).statusCode).toBe(400);
    expect((await c.post('/api/seasons', { name: '2026/27', startsOn: '2026-09-01', endsOn: '2027-05-31' })).statusCode).toBe(409);
  });
});

describe('teams, players, rosters', () => {
  it('creates a team (short name upper-cased) and lists it', async () => {
    const r = await c.post('/api/teams', { name: 'Lions VC', shortName: 'lio', isOwnTeam: true, color: '#e11d48' });
    expect(r.statusCode).toBe(201);
    expect(r.data.team.shortName).toBe('LIO');
    teamId = r.data.team.id;
    expect((await c.get('/api/teams')).data.teams).toHaveLength(1);
  });

  it('creates players and validates fields', async () => {
    for (const [k, first, last, pos] of SQUAD) {
      const r = await c.post('/api/players', { firstName: first, lastName: last, primaryPosition: pos, heightCm: 180 });
      expect(r.statusCode).toBe(201);
      players[k] = r.data.player.id;
    }
    expect((await c.post('/api/players', { firstName: 'X', lastName: 'Y', primaryPosition: 'striker' })).statusCode).toBe(400);
    expect((await c.post('/api/players', { firstName: 'X', lastName: 'Y', primaryPosition: 'setter', heightCm: 400 })).statusCode).toBe(400);
    const search = await c.get('/api/players?q=libero');
    expect(search.data.players.map((p: any) => p.lastName)).toEqual(['Libero']);
  });

  it('adds roster entries and enforces unique jersey numbers among active players', async () => {
    for (const [k, , , pos, n] of SQUAD) {
      const r = await c.post(`/api/teams/${teamId}/roster`, { seasonId, playerId: players[k], jerseyNumber: n, position: pos });
      expect(r.statusCode).toBe(201);
    }
    const extra = (await c.post('/api/players', { firstName: 'Hana', lastName: 'Bench', primaryPosition: 'outside_hitter' })).data.player.id;
    players.extra = extra;
    const dup = await c.post(`/api/teams/${teamId}/roster`, { seasonId, playerId: extra, jerseyNumber: 7, position: 'outside_hitter' });
    expect(dup.statusCode).toBe(409);
    expect(dup.data.error).toMatch(/camiseta/i);
    const again = await c.post(`/api/teams/${teamId}/roster`, { seasonId, playerId: players.s, jerseyNumber: 12, position: 'setter' });
    expect(again.statusCode).toBe(409);
    const ok = await c.post(`/api/teams/${teamId}/roster`, { seasonId, playerId: extra, jerseyNumber: 99, position: 'outside_hitter' });
    expect(ok.statusCode).toBe(201);
    expect((await c.get(`/api/teams/${teamId}/roster?seasonId=${seasonId}`)).data.roster).toHaveLength(8);
  });

  it('keeps a single captain per team-season', async () => {
    const roster = (await c.get(`/api/teams/${teamId}/roster?seasonId=${seasonId}`)).data.roster;
    const [a, b] = roster;
    await c.patch(`/api/teams/${teamId}/roster/${a.id}`, { isCaptain: true });
    await c.patch(`/api/teams/${teamId}/roster/${b.id}`, { isCaptain: true });
    const after = (await c.get(`/api/teams/${teamId}/roster?seasonId=${seasonId}`)).data.roster;
    expect(after.filter((r: any) => r.isCaptain).map((r: any) => r.id)).toEqual([b.id]);
  });

  it('frees a jersey number when a player is deactivated', async () => {
    const roster = (await c.get(`/api/teams/${teamId}/roster?seasonId=${seasonId}`)).data.roster;
    const bench = roster.find((r: any) => r.jerseyNumber === 99);
    await c.patch(`/api/teams/${teamId}/roster/${bench.id}`, { isActive: false });
    const p = (await c.post('/api/players', { firstName: 'Ivy', lastName: 'New', primaryPosition: 'opposite' })).data.player.id;
    expect((await c.post(`/api/teams/${teamId}/roster`, { seasonId, playerId: p, jerseyNumber: 99, position: 'opposite' })).statusCode).toBe(201);
  });
});

describe('default lineup', () => {
  const slots = () => ({ 1: players.s, 2: players.oh1, 3: players.mb1, 4: players.op, 5: players.oh2, 6: players.mb2 });

  it('rejects invalid lineups with domain error codes', async () => {
    const r = await c.put(`/api/teams/${teamId}/lineup`, { seasonId, slots: { ...slots(), 3: players.l }, liberos: [] });
    expect(r.statusCode).toBe(422);
    expect(r.data.details.map((d: any) => d.code)).toContain('libero_in_six');
  });

  it('saves a valid lineup and returns it with no issues', async () => {
    const r = await c.put(`/api/teams/${teamId}/lineup`, { seasonId, slots: slots(), liberos: [players.l] });
    expect(r.statusCode).toBe(200);
    expect(r.data.lineup).toMatchObject({ isSet: true, issues: [], liberos: [players.l] });
    expect(r.data.lineup.slots['1']).toBe(players.s);
  });

  it('re-validates after roster changes and removes deactivated players', async () => {
    const roster = (await c.get(`/api/teams/${teamId}/roster?seasonId=${seasonId}`)).data.roster;
    const opp = roster.find((r: any) => r.playerId === players.op);
    await c.patch(`/api/teams/${teamId}/roster/${opp.id}`, { position: 'outside_hitter' });
    let l = (await c.get(`/api/teams/${teamId}/lineup?seasonId=${seasonId}`)).data.lineup;
    expect(l.issues.map((i: any) => i.code)).toContain('setter_opposite');

    await c.patch(`/api/teams/${teamId}/roster/${opp.id}`, { isActive: false });
    l = (await c.get(`/api/teams/${teamId}/lineup?seasonId=${seasonId}`)).data.lineup;
    expect(l.slots['4']).toBeNull();
    expect(l.issues.map((i: any) => i.code)).toContain('slot_empty');
  });

  it('player profile lists memberships', async () => {
    const r = await c.get(`/api/players/${players.s}`);
    expect(r.data.memberships).toHaveLength(1);
    expect(r.data.memberships[0]).toMatchObject({ teamShort: 'LIO', jerseyNumber: 1, seasonName: '2026/27' });
    expect(r.data.scoutedMatches).toBe(0);
  });
});

describe('tenant isolation', () => {
  it('another organization cannot read or modify this org’s data', async () => {
    const other = await registerOrg(ctx.app, 'rival@other.test', 'Rival Club');
    expect((await other.get('/api/teams')).data.teams).toHaveLength(0);
    expect((await other.get(`/api/teams/${teamId}`)).statusCode).toBe(404);
    expect((await other.get(`/api/players/${players.s}`)).statusCode).toBe(404);
    expect((await other.patch(`/api/teams/${teamId}`, { name: 'Hacked', shortName: 'HAX' })).statusCode).toBe(404);
    expect((await other.get(`/api/teams/${teamId}/roster?seasonId=${seasonId}`)).statusCode).toBe(404);
    // Cannot attach a foreign player to its own team either.
    const ownSeason = (await other.post('/api/seasons', { name: 'S', startsOn: '2026-01-01', endsOn: '2026-12-31' })).data.season.id;
    const ownTeam = (await other.post('/api/teams', { name: 'R', shortName: 'R' })).data.team.id;
    expect((await other.post(`/api/teams/${ownTeam}/roster`, { seasonId: ownSeason, playerId: players.s, jerseyNumber: 1, position: 'setter' })).statusCode).toBe(404);
  });

  it('season with roster cannot be deleted', async () => {
    expect((await c.del(`/api/seasons/${seasonId}`)).statusCode).toBe(409);
  });

  it('dashboard reports real counts', async () => {
    const d = (await c.get('/api/dashboard')).data;
    expect(d.counts).toMatchObject({ teams: 1, players: 9, matches: 0 });
    expect(d.currentSeason.name).toBe('2026/27');
    expect(d.upcomingMatches).toEqual([]);
  });
});
