import './lib/zod-es.js';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import jwt from '@fastify/jwt';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import type pg from 'pg';
import authPlugin, { SESSION_COOKIE } from './lib/auth.js';
import { registerErrorHandler } from './lib/errors.js';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import seasonRoutes from './routes/seasons.js';
import teamRoutes from './routes/teams.js';
import playerRoutes from './routes/players.js';
import dashboardRoutes from './routes/dashboard.js';
import matchRoutes from './routes/matches.js';
import liveRoutes from './routes/live.js';
import { LiveVision } from './lib/livevision.js';
import { LiveHub } from './lib/hub.js';
import { StreamManager } from './lib/stream.js';
import systemRoutes from './routes/system.js';
import videoRoutes from './routes/video.js';
import visionRoutes from './routes/vision.js';
import { VisionManager } from './lib/vision.js';
import { tmpdir } from 'node:os';
import path from 'node:path';

declare module 'fastify' {
  interface FastifyInstance {
    db: pg.Pool;
    secureCookies: boolean;
  }
}

export interface AppOptions {
  db: pg.Pool;
  jwtSecret: string;
  secureCookies?: boolean;
  logger?: boolean;
  /** Connection string for the realtime LISTEN connection. Without it, live push is disabled. */
  databaseUrl?: string;
  /** Where uploaded videos and exports are stored. */
  dataDir?: string;
  /** Built web app to serve from the same origin (one process/port for the whole venue setup). */
  webDist?: string;
  /** Source folder of brand assets (used in development, before a build copies them). */
  brandDir?: string;
}

export async function buildApp(opts: AppOptions) {
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 1_000_000 });
  app.decorate('db', opts.db);
  app.decorate('secureCookies', opts.secureCookies ?? false);
  registerErrorHandler(app);

  await app.register(cookie);
  await app.register(jwt, { secret: opts.jwtSecret, cookie: { cookieName: SESSION_COOKIE, signed: false } });
  await app.register(authPlugin);
  await app.register(websocket, { options: { maxPayload: 1_000_000 } });

  const hub = new LiveHub(opts.db, opts.databaseUrl ?? null, app.log);
  await hub.start();
  app.addHook('onClose', async () => { await hub.stop(); });
  const streams = new StreamManager((m, msg) => hub.send(m, msg), app.log);
  app.addHook('onClose', async () => { streams.stopAll(); });

  // CSRF defence in depth (cookie is also SameSite=Strict): state-changing requests must be JSON,
  // which a cross-site HTML form cannot send without a CORS preflight.
  app.addHook('preHandler', async (req, reply) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && req.body !== undefined) {
      const type = String(req.headers['content-type'] ?? '');
      const videoChunk = type.startsWith('application/octet-stream') && /^\/api\/videos\/[^/]+\/content(\?|$)/.test(req.url);
      if (!type.startsWith('application/json') && !videoChunk) {
        return reply.status(415).send({ error: 'Se requiere un cuerpo JSON' });
      }
    }
  });

  /**
   * Which official logo files exist in /brand/ (see apps/web/public/brand/README.md).
   * Lets the client show the logo without probing URLs that may 404.
   */
  app.get('/api/brand', async () => {
    const dirs = [opts.webDist && path.join(opts.webDist, 'brand'), opts.brandDir].filter((d): d is string => !!d);
    const find = (names: string[]) => names.find((n) => dirs.some((d) => existsSync(path.join(d, n))));
    const main = find(['logo.svg', 'logo.png']);
    const onDark = find(['logo-on-dark.svg', 'logo-on-dark.png']);
    return { main: main ? `/brand/${main}` : null, onDark: onDark ? `/brand/${onDark}` : null };
  });

  app.get('/api/health', async () => {
    await opts.db.query('SELECT 1');
    return { ok: true };
  });

  await app.register(authRoutes, { prefix: '/api/auth' });
  await app.register(async (secured) => {
    secured.addHook('onRequest', secured.authenticate);
    await secured.register(userRoutes, { prefix: '/users' });
    await secured.register(seasonRoutes, { prefix: '/seasons' });
    await secured.register(teamRoutes, { prefix: '/teams' });
    await secured.register(playerRoutes, { prefix: '/players' });
    await secured.register(dashboardRoutes, { prefix: '/dashboard' });
    await secured.register(matchRoutes, { prefix: '/matches' });
    await secured.register(systemRoutes, { prefix: '/system', hub });
  }, { prefix: '/api' });
  // Vision module (Python service for computer vision), and its live mode for the cameras of a match.
  const dataDir = opts.dataDir ?? path.join(tmpdir(), 'volleyscope-data');
  const vision = new VisionManager(dataDir, app.log);
  const liveVision = new LiveVision(vision, (m, msg) => hub.send(m, msg), app.log);
  app.addHook('onClose', async () => { liveVision.stopAll(); await vision.stop(); });
  // Video analysis: authenticates per request (staff session or a device joined to that match).
  await app.register(videoRoutes, { prefix: '/api', dataDir, streams, liveVision });
  // Live routes authenticate per request: a signed-in user OR a device that joined with a code.
  await app.register(liveRoutes, { prefix: '/api/live', hub, streams, liveVision });
  // Vision module routes: staff only, forwarded to 127.0.0.1.
  await app.register(visionRoutes, { prefix: '/api/vision', vision, dataDir });

  if (opts.webDist && existsSync(opts.webDist)) {
    await app.register(fastifyStatic, { root: opts.webDist, wildcard: true });
    // Single-page app: any non-API GET that is not a file returns index.html.
    app.setNotFoundHandler((req, reply) => {
      const isAsset = /\.[a-z0-9]+$/i.test(req.url.split('?')[0]!);
      if (req.method === 'GET' && !req.url.startsWith('/api/') && !isAsset) return reply.type('text/html').sendFile('index.html');
      return reply.status(404).send({ error: 'Not found' });
    });
  }

  return app;
}
