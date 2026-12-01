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
import { LiveHub } from './lib/hub.js';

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
  /** Built web app to serve from the same origin (one process/port for the whole venue setup). */
  webDist?: string;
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

  // CSRF defence in depth (cookie is also SameSite=Strict): state-changing requests must be JSON,
  // which a cross-site HTML form cannot send without a CORS preflight.
  app.addHook('preHandler', async (req, reply) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && req.body !== undefined) {
      if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) {
        return reply.status(415).send({ error: 'JSON body required' });
      }
    }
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
  }, { prefix: '/api' });
  // Live routes authenticate per request: a signed-in user OR a device that joined with a code.
  await app.register(liveRoutes, { prefix: '/api/live', hub });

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
