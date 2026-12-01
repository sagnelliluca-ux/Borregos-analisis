import type { FastifyInstance } from 'fastify';
import os from 'node:os';
import type { LiveHub } from '../lib/hub.js';
import { recent, startedAt } from '../lib/activity.js';
import { ffmpegVersion } from '../lib/media.js';

let lastCpu = process.cpuUsage();
let lastAt = process.hrtime.bigint();
let lastSys = os.cpus().map((c) => c.times);

/** System Control Center data for the server deployment (same shape as the desktop app). */
export default async function systemRoutes(app: FastifyInstance, opts: { hub: LiveHub }) {
  app.get('/', async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const now = process.hrtime.bigint();
    const cpu = process.cpuUsage(lastCpu);
    const elapsedUs = Number(now - lastAt) / 1000;
    lastCpu = process.cpuUsage(); lastAt = now;
    const cores = os.cpus();
    const sys = cores.map((c) => c.times);
    let busy = 0, total = 0;
    sys.forEach((t, i) => {
      const p = lastSys[i] ?? t;
      const d = (k: keyof typeof t) => t[k] - p[k];
      const all = d('user') + d('nice') + d('sys') + d('idle') + d('irq');
      busy += all - d('idle'); total += all;
    });
    lastSys = sys;
    const mem = process.memoryUsage();
    let dbOk = true, size = 0, counts: Record<string, number> = {}, lastEventAt: string | null = null;
    try {
      const r = await app.db.query(`SELECT pg_database_size(current_database()) AS size,
        (SELECT count(*) FROM matches) AS matches, (SELECT count(*) FROM match_ops) AS events, (SELECT count(*) FROM players) AS players,
        (SELECT count(*) FROM teams) AS teams, (SELECT count(*) FROM users) AS users, (SELECT max(received_at) FROM match_ops) AS last`);
      const row = r.rows[0];
      size = Number(row.size);
      counts = { matches: row.matches, events: row.events, players: row.players, teams: row.teams, users: row.users };
      lastEventAt = row.last ? new Date(row.last).toISOString() : null;
    } catch { dbOk = false; }
    const devices = opts.hub.allDevices();
    return {
      app: { name: 'Borregos Performance', version: '1.0.0', startedAt, platform: `${process.platform} ${process.arch}`, dataDir: null, runtime: 'server' },
      resources: {
        process: { cpuPercent: elapsedUs ? Math.round(((cpu.user + cpu.system) / elapsedUs / cores.length) * 1000) / 10 : 0, memoryBytes: mem.rss, virtualMemoryBytes: mem.heapTotal, pid: process.pid },
        system: { cpuPercent: total ? Math.round((busy / total) * 1000) / 10 : 0, cpuCount: cores.length, totalMemoryBytes: os.totalmem(), usedMemoryBytes: os.totalmem() - os.freemem() },
      },
      database: { ok: dbOk, path: 'PostgreSQL', sizeBytes: size, walBytes: 0, journalMode: 'postgres', integrity: q.check === '1' ? (dbOk ? 'ok' : 'error') : null, counts, lastEventAt },
      services: [
        { name: 'Servidor (HTTP)', status: 'ok', detail: `Node ${process.version}` },
        { name: 'Tiempo real (WebSocket)', status: 'ok', detail: `${devices.length} conexión(es) activa(s)` },
        { name: 'Base de datos (PostgreSQL)', status: dbOk ? 'ok' : 'error', detail: dbOk ? 'Conectada' : 'Sin conexión' },
      ],
      network: { port: null, addresses: Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a!.address), lanUrls: [] },
      video: await (async () => {
        const v = (await app.db.query('SELECT count(*)::int AS n, coalesce(sum(size_bytes),0)::bigint AS b FROM videos')).rows[0];
        const ff = await ffmpegVersion();
        return { status: ff ? 'ok' : 'error', count: v.n, bytes: Number(v.b),
          message: `${v.n} video(s) · ${(Number(v.b) / 1e9).toFixed(1)} GB · ${ff ? `FFmpeg ${ff} listo para exportar` : 'FFmpeg no disponible: la exportación a MP4 está desactivada'}` };
      })(),
      devices,
      errors: recent('error', 50),
      activity: recent(q.level && ['info', 'warn', 'error'].includes(q.level) ? q.level : undefined, 200),
    };
  });
}
