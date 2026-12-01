import type { FastifyInstance, FastifyReply } from 'fastify';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { tx } from '../db.js';
import { HttpError } from '../lib/errors.js';
import { SESSION_COOKIE } from '../lib/auth.js';
import { config } from '../config.js';

export const passwordSchema = z.string().min(10, 'La contraseña debe tener al menos 10 caracteres').max(200);
const email = z.string().trim().toLowerCase().email();

const registerBody = z.object({
  organizationName: z.string().trim().min(2).max(120),
  displayName: z.string().trim().min(1).max(120),
  email,
  password: passwordSchema,
});
const loginBody = z.object({ email, password: z.string().min(1).max(200) });

// A real hash of a random string so that unknown-email logins take as long as wrong-password ones.
const DUMMY_HASH = bcrypt.hashSync('timing-equaliser-' + Math.random(), 10);

export default async function authRoutes(app: FastifyInstance) {
  async function startSession(reply: FastifyReply, userId: string) {
    const token = await reply.jwtSign({ sub: userId }, { expiresIn: `${config.sessionDays}d` });
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: app.secureCookies,
      path: '/',
      maxAge: config.sessionDays * 86400,
    });
  }

  /** Create a new organization together with its first (admin) user. */
  app.post('/register', async (req, reply) => {
    const body = registerBody.parse(req.body);
    const hash = await bcrypt.hash(body.password, 12);
    const user = await tx(app.db, async (c) => {
      const org = await c.query('INSERT INTO organizations(name) VALUES ($1) RETURNING id', [body.organizationName]);
      const u = await c.query(
        `INSERT INTO users(org_id, email, password_hash, display_name, role)
         VALUES ($1,$2,$3,$4,'admin')
         RETURNING id, org_id AS "orgId", email, display_name AS "displayName", role`,
        [org.rows[0].id, body.email, hash, body.displayName],
      );
      return u.rows[0];
    });
    await startSession(reply, user.id);
    return reply.status(201).send({ user: { ...user, organizationName: body.organizationName } });
  });

  app.post('/login', async (req, reply) => {
    const body = loginBody.parse(req.body);
    const { rows } = await app.db.query(
      `SELECT u.id, u.org_id AS "orgId", u.email, u.display_name AS "displayName", u.role, u.password_hash,
              o.name AS "organizationName"
       FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.email = $1`,
      [body.email],
    );
    const row = rows[0];
    const ok = await bcrypt.compare(body.password, row?.password_hash ?? DUMMY_HASH);
    if (!row || !ok) throw new HttpError(401, 'Correo o contraseña incorrectos');
    await app.db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [row.id]);
    await startSession(reply, row.id);
    const { password_hash: _, ...user } = row;
    return { user };
  });

  app.post('/logout', async (_req, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/me', { onRequest: app.authenticate }, async (req) => {
    const { rows } = await app.db.query('SELECT name FROM organizations WHERE id = $1', [req.user_.orgId]);
    return { user: { ...req.user_, organizationName: rows[0]?.name } };
  });
}
