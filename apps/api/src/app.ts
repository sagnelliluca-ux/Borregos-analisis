import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import jwt from '@fastify/jwt';
import type pg from 'pg';
import authPlugin, { SESSION_COOKIE } from './lib/auth.js';
import { registerErrorHandler } from './lib/errors.js';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import seasonRoutes from './routes/seasons.js';
import teamRoutes from './routes/teams.js';
import playerRoutes from './routes/players.js';
import dashboardRoutes from './routes/dashboard.js';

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
}

export async function buildApp(opts: AppOptions) {
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 1_000_000 });
  app.decorate('db', opts.db);
  app.decorate('secureCookies', opts.secureCookies ?? false);
  registerErrorHandler(app);

  await app.register(cookie);
  await app.register(jwt, { secret: opts.jwtSecret, cookie: { cookieName: SESSION_COOKIE, signed: false } });
  await app.register(authPlugin);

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
  }, { prefix: '/api' });

  return app;
}
