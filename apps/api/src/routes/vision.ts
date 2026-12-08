/**
 * /api/vision — the vision module (see docs/VISION.md).
 *
 *   /api/vision/module…          handled here: install, start, stop, status of the Python environment
 *   /api/vision/videos/from-library   links a Videoteca video (by id) without copying it
 *   everything else              forwarded as-is to the Python service (started on first use)
 *
 * Every request needs a staff session; anything that changes something needs an editor role and the
 * header `x-vision: 1` (a cross-site form cannot set it; uploads here are multipart, not JSON).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Readable } from 'node:stream';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { canEdit } from '@volleyscope/domain';
import { HttpError } from '../lib/errors.js';
import type { VisionManager } from '../lib/vision.js';

const PASS_HEADERS = ['content-type', 'content-length', 'cache-control', 'content-disposition'];

export default async function visionRoutes(app: FastifyInstance, opts: { vision: VisionManager; dataDir: string }) {
  const vm = opts.vision;
  // Bodies are streamed to the Python service untouched (videos and dataset zips can be gigabytes).
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', (_req, _payload, done) => done(null, undefined));
  app.addHook('onRequest', app.authenticate);
  app.addHook('onRequest', async (req) => {
    if (req.method === 'GET' || req.method === 'HEAD') return;
    if (!canEdit(req.user_.role)) throw new HttpError(403, 'Tu rol no permite editar');
    if (req.headers['x-vision'] !== '1') throw new HttpError(400, 'Falta la cabecera x-vision');
  });

  const json = async (req: FastifyRequest): Promise<any> => {
    const chunks: Buffer[] = [];
    for await (const c of req.raw) chunks.push(c as Buffer);
    try { return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { throw new HttpError(400, 'Se requiere un cuerpo JSON'); }
  };

  // ───────────── Module ─────────────
  app.get('/module', async () => vm.status());
  app.get('/module/gpu', async () => {
    const g = await vm.gpu();
    return { ...g, torch: (await import('../lib/vision.js')).torchIndexFor(g.driver, g.gpu) };
  });
  app.get('/module/log', async (_req, reply) => reply.type('text/plain; charset=utf-8').send(vm.logTail(400)));
  app.post('/module/install', async (req) => {
    const b = await json(req);
    await vm.install(b.variant === 'cpu' || b.variant === 'cuda' ? b.variant : undefined);
    return vm.status();
  });
  app.post('/module/start', async () => { await vm.ensure(); return vm.status(); });
  app.post('/module/stop', async () => { await vm.stop(); return vm.status(); });

  // ───────────── Videoteca → training video ─────────────
  app.post('/videos/from-library', async (req) => {
    const b = await json(req);
    const { rows } = await app.db.query('SELECT id, label FROM videos WHERE id=$1 AND org_id=$2', [String(b.videoId ?? ''), req.user_.orgId]);
    if (!rows[0]) throw new HttpError(404, 'Video no encontrado');
    const file = path.join(opts.dataDir, 'videos', `${rows[0].id}.bin`);
    if (!existsSync(file)) throw new HttpError(410, 'El archivo de ese video ya no está');
    await vm.ensure();
    const r = await fetch(vm.url('/videos/link'), {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-vision-token': vm.token },
      body: JSON.stringify({ path: file, label: rows[0].label, libraryId: rows[0].id }),
    });
    const data = await r.json();
    if (!r.ok) throw Object.assign(new HttpError(r.status, data?.error?.message ?? 'Error del módulo de visión'), { details: data?.error });
    return data;
  });

  // ───────────── Videoteca videos: only the organisation's own ─────────────
  const ownIds = async (orgId: string, ids: string[]) => {
    const valid = ids.filter((i) => /^[A-Za-z0-9-]{1,64}$/.test(i));
    if (!valid.length) return new Set<string>();
    const { rows } = await app.db.query('SELECT id::text FROM videos WHERE org_id=$1 AND id::text = ANY($2::text[])', [orgId, valid]);
    return new Set(rows.map((r: { id: string }) => r.id));
  };

  // ───────────── Everything else → Python service ─────────────
  const forward = async (req: FastifyRequest, reply: FastifyReply) => {
    let sub = req.url.replace(/^\/api\/vision/, '') || '/';
    let jsonBody: string | null = null;
    const u = new URL(sub, 'http://x');
    if (u.pathname === '/library/analyses' || u.pathname === '/library/examples') {
      const ids = (u.searchParams.get('ids') ?? '').split(',').filter(Boolean);
      const own = await ownIds(req.user_.orgId, ids);
      u.searchParams.set('ids', ids.filter((i) => own.has(i)).join(','));
      sub = u.pathname + u.search;
    } else if (u.pathname.startsWith('/library/')) {
      const id = decodeURIComponent(u.pathname.split('/')[2] ?? '');
      if (!(await ownIds(req.user_.orgId, [id])).has(id)) throw new HttpError(404, 'Video no encontrado');
    } else if ((u.pathname === '/bench' || u.pathname === '/cameras') && req.method === 'POST') {
      const b = await json(req);
      if (b.videoId && !(await ownIds(req.user_.orgId, [String(b.videoId)])).has(String(b.videoId))) throw new HttpError(404, 'Video no encontrado');
      jsonBody = JSON.stringify(b);
    }
    try { await vm.ensure(); } catch (e: any) { throw new HttpError(e.statusCode ?? 503, e.message); }
    const headers: Record<string, string> = { 'x-vision-token': vm.token };
    for (const h of ['content-type', 'content-length']) if (req.headers[h] && jsonBody == null) headers[h] = String(req.headers[h]);
    if (jsonBody != null) headers['content-type'] = 'application/json';
    const hasBody = !['GET', 'HEAD'].includes(req.method);
    let r: Response;
    try {
      r = await fetch(vm.url(sub), {
        method: req.method, headers,
        body: jsonBody ?? (hasBody ? (Readable.toWeb(req.raw) as unknown as BodyInit) : undefined),
        // @ts-expect-error Node's fetch needs this to stream a request body
        duplex: hasBody && jsonBody == null ? 'half' : undefined,
      });
    } catch {
      throw new HttpError(503, 'El módulo de visión no responde. Reinícialo en Visión → Entrenamiento → Módulo.');
    }
    reply.status(r.status);
    for (const h of PASS_HEADERS) { const v = r.headers.get(h); if (v) reply.header(h, v); }
    // The Python service answers errors as {error:{code,message,hint}}; keep that shape for the client.
    return reply.send(r.body ? Readable.fromWeb(r.body as any) : null);
  };
  app.all('/*', forward);
}
