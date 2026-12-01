import type { FastifyInstance } from 'fastify';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { USER_ROLES } from '@volleyscope/domain';
import { requireAdmin } from '../lib/auth.js';
import { HttpError, notFound } from '../lib/errors.js';
import { passwordSchema } from './auth.js';

const createBody = z.object({
  email: z.string().trim().toLowerCase().email(),
  displayName: z.string().trim().min(1).max(120),
  role: z.enum(USER_ROLES),
  password: passwordSchema,
});
const updateBody = z.object({ role: z.enum(USER_ROLES).optional(), displayName: z.string().trim().min(1).max(120).optional() });
const idParam = z.object({ id: z.string().uuid() });

const COLS = `id, email, display_name AS "displayName", role, created_at AS "createdAt", last_login_at AS "lastLoginAt"`;

/** Organization member management (admin only for writes). */
export default async function userRoutes(app: FastifyInstance) {
  app.get('/', async (req) => {
    const { rows } = await app.db.query(`SELECT ${COLS} FROM users WHERE org_id = $1 ORDER BY display_name`, [req.user_.orgId]);
    return { users: rows };
  });

  app.post('/', async (req, reply) => {
    requireAdmin(req);
    const b = createBody.parse(req.body);
    const hash = await bcrypt.hash(b.password, 12);
    const { rows } = await app.db.query(
      `INSERT INTO users(org_id, email, password_hash, display_name, role) VALUES ($1,$2,$3,$4,$5) RETURNING ${COLS}`,
      [req.user_.orgId, b.email, hash, b.displayName, b.role],
    );
    return reply.status(201).send({ user: rows[0] });
  });

  app.patch('/:id', async (req) => {
    requireAdmin(req);
    const { id } = idParam.parse(req.params);
    const b = updateBody.parse(req.body);
    if (id === req.user_.id && b.role && b.role !== 'admin') {
      throw new HttpError(400, 'No puedes quitarte tu propio rol de administrador');
    }
    const { rows } = await app.db.query(
      `UPDATE users SET role = COALESCE($3, role), display_name = COALESCE($4, display_name)
       WHERE id = $1 AND org_id = $2 RETURNING ${COLS}`,
      [id, req.user_.orgId, b.role ?? null, b.displayName ?? null],
    );
    if (!rows[0]) throw notFound('Usuario');
    return { user: rows[0] };
  });

  app.delete('/:id', async (req) => {
    requireAdmin(req);
    const { id } = idParam.parse(req.params);
    if (id === req.user_.id) throw new HttpError(400, 'No puedes eliminar tu propia cuenta');
    const r = await app.db.query('DELETE FROM users WHERE id = $1 AND org_id = $2', [id, req.user_.orgId]);
    if (!r.rowCount) throw notFound('Usuario');
    return { ok: true };
  });
}
