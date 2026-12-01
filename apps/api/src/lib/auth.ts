import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { canEdit, type UserRole } from '@volleyscope/domain';
import { HttpError } from './errors.js';

export interface SessionUser {
  id: string;
  orgId: string;
  email: string;
  displayName: string;
  role: UserRole;
}

declare module 'fastify' {
  interface FastifyRequest {
    user_: SessionUser;
  }
  interface FastifyInstance {
    authenticate: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

export const SESSION_COOKIE = 'vs_session';

export default fp(async function authPlugin(app: FastifyInstance) {
  app.decorateRequest('user_', null as unknown as SessionUser);

  /** Verify the session cookie and load the user fresh from the DB (role changes and deletions apply immediately). */
  app.decorate('authenticate', async (req: FastifyRequest) => {
    let payload: { sub: string };
    try {
      payload = await req.jwtVerify<{ sub: string }>({ onlyCookie: true });
    } catch {
      throw new HttpError(401, 'Not authenticated');
    }
    const { rows } = await app.db.query(
      `SELECT id, org_id AS "orgId", email, display_name AS "displayName", role FROM users WHERE id = $1`,
      [payload.sub],
    );
    if (!rows[0]) throw new HttpError(401, 'Not authenticated');
    req.user_ = rows[0];
  });
});

export function requireEditor(req: FastifyRequest) {
  if (!canEdit(req.user_.role)) throw new HttpError(403, 'Your role does not allow editing');
}
export function requireAdmin(req: FastifyRequest) {
  if (req.user_.role !== 'admin') throw new HttpError(403, 'Administrator role required');
}
