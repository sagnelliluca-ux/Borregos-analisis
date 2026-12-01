import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://volleyscope:volleyscope@localhost:5432/volleyscope_test';

/** Fresh schema per test file: drop everything, re-run all migrations. */
export async function setup() {
  const pool = createPool(TEST_DB);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool, () => {});
  const app = await buildApp({ db: pool, jwtSecret: 'test-secret-test-secret-test-secret', databaseUrl: TEST_DB });
  return { app, pool };
}

/** Minimal cookie-jar client around fastify.inject. */
export class Client {
  cookie = '';
  constructor(private app: FastifyInstance) {}
  bearer = '';
  async req(method: string, url: string, body?: unknown): Promise<LightMyRequestResponse & { body: string; data: any }> {
    const res = await this.app.inject({
      method: method as any,
      url,
      headers: { ...(this.bearer ? { authorization: `Bearer ${this.bearer}` } : {}), ...(this.cookie ? { cookie: this.cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      payload: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers['set-cookie'];
    if (set) this.cookie = String(Array.isArray(set) ? set[0] : set).split(';')[0]!;
    return Object.assign(res, { data: res.body ? JSON.parse(res.body) : null });
  }
  get = (u: string) => this.req('GET', u);
  post = (u: string, b: unknown = {}) => this.req('POST', u, b);
  patch = (u: string, b: unknown) => this.req('PATCH', u, b);
  put = (u: string, b: unknown) => this.req('PUT', u, b);
  del = (u: string) => this.req('DELETE', u);
}

export async function registerOrg(app: FastifyInstance, email = 'admin@club.test', org = 'Test Club') {
  const c = new Client(app);
  const r = await c.post('/api/auth/register', { organizationName: org, displayName: 'Admin', email, password: 'correct-horse-1' });
  if (r.statusCode !== 201) throw new Error(r.body);
  return c;
}
