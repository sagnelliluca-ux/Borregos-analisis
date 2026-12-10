import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installPlan, torchIndexFor, VisionManager } from '../src/lib/vision.js';
import { buildApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { Client, registerOrg, TEST_DB } from './helpers.js';

describe('PyTorch index for the NVIDIA driver', () => {
  it('picks the newest CUDA the driver supports, CPU otherwise', () => {
    expect(torchIndexFor('581.57', 'NVIDIA GeForce RTX 4060 Laptop GPU').index).toBe('https://download.pytorch.org/whl/cu130');
    expect(torchIndexFor('572.16', 'RTX').index).toMatch(/cu128$/);
    expect(torchIndexFor('566.03', 'RTX').index).toMatch(/cu126$/);
    const old = torchIndexFor('531.79', 'RTX');
    expect(old.variant).toBe('cpu');
    expect(old.label).toMatch(/actualízalo/);
    expect(torchIndexFor(null, null).variant).toBe('cpu');
    expect(torchIndexFor('581.57', 'RTX', 'cpu').variant).toBe('cpu');
  });

  it('builds the uv commands in order, PyTorch before the rest', () => {
    const plan = installPlan({ uv: 'uv', venv: '/v', python: '/v/bin/python', appDir: '/app', torch: torchIndexFor('581.57', 'RTX') });
    expect(plan.map((s) => s.key)).toEqual(['python', 'torch', 'deps', 'check']);
    expect(plan[1]!.cmd).toEqual(['uv', 'pip', 'install', '--python', '/v/bin/python', 'torch==2.9.1', 'torchvision==0.24.1', '--index-url', 'https://download.pytorch.org/whl/cu130']);
    expect(plan[2]!.cmd.slice(-2)).toEqual(['-r', path.join('/app', 'requirements.txt')]);
  });
});

describe('module install (fake uv)', () => {
  it('runs every step, records the result and becomes «stopped» (ready to start)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'vision-'));
    const uv = path.join(dir, 'uv');
    // venv → creates a python that answers the final check; pip install → succeeds.
    writeFileSync(uv, `#!/bin/sh
echo "uv $*" >> "${dir}/calls.txt"
if [ "$1" = "venv" ]; then
  for last; do :; done
  mkdir -p "$last/bin"
  cat > "$last/bin/python" <<'EOS'
#!/bin/sh
echo '{"torch":"2.9.1","cuda":false,"ultralytics":"8.4.230"}'
EOS
  chmod +x "$last/bin/python"
fi
exit 0
`);
    chmodSync(uv, 0o755);
    const prev = { UV: process.env.UV, VP: process.env.VISION_PYTHON };
    process.env.UV = uv;
    delete process.env.VISION_PYTHON;
    try {
      const vm = new VisionManager(path.join(dir, 'data'), { info() {}, warn() {} });
      expect(vm.status().state).toBe('not_installed');
      await vm.install();
      for (let i = 0; i < 100 && vm.state === 'installing'; i++) await new Promise((r) => setTimeout(r, 50));
      const s = vm.status();
      expect(s.steps.map((x) => x.status)).toEqual(['done', 'done', 'done', 'done']);
      expect(s.state).toBe('stopped');
      expect(s.installed).toMatchObject({ torch: '2.9.1', ultralytics: '8.4.230', variant: 'cpu' });
      expect(s.log).toContain('pip install');
      expect(vm.python()).toBeTruthy();
    } finally {
      process.env.UV = prev.UV;
      if (prev.VP) process.env.VISION_PYTHON = prev.VP;
    }
  });
});

describe('/api/vision routes', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let pool: ReturnType<typeof createPool>;
  let c: Client;
  const dataDir = mkdtempSync(path.join(tmpdir(), 'vision-api-'));

  beforeAll(async () => {
    pool = createPool(TEST_DB);
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate(pool, () => {});
    app = await buildApp({ db: pool, jwtSecret: 'test-secret-test-secret-test-secret', databaseUrl: TEST_DB, dataDir });
    c = await registerOrg(app);
  });
  afterAll(async () => { await app.close(); await pool.end(); });

  it('needs a session, and the x-vision header to change anything', async () => {
    const anon = new Client(app);
    expect((await anon.get('/api/vision/module')).statusCode).toBe(401);
    expect((await c.get('/api/vision/module')).data.state).toMatch(/not_installed|stopped/);
    const r = await c.post('/api/vision/module/stop', {});
    expect(r.statusCode).toBe(400);
    expect(r.data.error).toMatch(/x-vision/);
  });

  it.skipIf(!process.env.VISION_PYTHON)('forwards to the Python service: status, multipart import, Videoteca by organisation, errors', async () => {
    const h = { cookie: c.cookie, 'x-vision': '1' };
    const st = await app.inject({ method: 'GET', url: '/api/vision/status', headers: h });
    expect(st.statusCode, st.body).toBe(200);
    expect(st.json().stack).toMatchObject({ ready: false, missing: ['balon', 'jugadores', 'cancha', 'estado', 'acciones', 'numeros'] });
    // Python errors keep their shape (code, message, hint).
    const bad = await app.inject({ method: 'POST', url: '/api/vision/stack/nada/download', headers: { ...h, 'content-type': 'application/json' }, payload: {} });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatchObject({ code: 'bad_param', message: expect.stringMatching(/Modelo desconocido/) });
    // A multipart upload is streamed through: «Importar ZIP descargado» with a file that is not the ZIP is refused clearly.
    {
      const fd = new FormData();
      fd.append('file', new Blob([Buffer.from('no es un zip')], { type: 'application/octet-stream' }), 'algo.bin');
      const req = new Request('http://x', { method: 'POST', body: fd });
      const up = await app.inject({ method: 'POST', url: '/api/vision/stack/balon/import', headers: { ...h, 'content-type': req.headers.get('content-type')! }, payload: Buffer.from(await req.arrayBuffer()) });
      expect(up.statusCode, up.body).toBe(400);
      expect(up.json().error.message).toMatch(/ball_segment\.zip/);
    }
    // A 2-second clip made with the module's own OpenCV.
    const vid = path.join(dataDir, 'clip.mp4');
    execFileSync(process.env.VISION_PYTHON!, ['-c', `import cv2,numpy as np
w=cv2.VideoWriter(${JSON.stringify(vid)},cv2.VideoWriter_fourcc(*'mp4v'),25,(320,192))
for i in range(50): w.write(np.full((192,320,3),(40,140,60),np.uint8))
w.release()`]);
    {
      // A Videoteca video (file stored as <data>/videos/<id>.bin).
      const org = (await pool.query('SELECT org_id FROM users LIMIT 1')).rows[0].org_id;
      const row = (await pool.query(`INSERT INTO videos (org_id, label, source, status, mime, file_name) VALUES ($1, 'Final', 'upload', 'ready', 'video/mp4', 'final.mp4') RETURNING id`, [org])).rows[0];
      mkdirSync(path.join(dataDir, 'videos'), { recursive: true });
      writeFileSync(path.join(dataDir, 'videos', `${row.id}.bin`), await import('node:fs').then((f) => f.readFileSync(vid)));
      // Without the ball and player models nothing is analysed, and the answer says what to download.
      const an = await app.inject({ method: 'POST', url: `/api/vision/library/${row.id}/analyze`, headers: { ...h, 'content-type': 'application/json' }, payload: {} });
      expect(an.statusCode).toBe(400);
      expect(an.json().error).toMatchObject({ code: 'no_model', hint: expect.stringMatching(/Visión → Modelos/) });

      // Videoteca analysis routes: the service sees the Videoteca folder; other organisations see nothing.
      const st = await app.inject({ method: 'GET', url: `/api/vision/library/analyses?ids=${row.id}`, headers: h });
      expect(st.json().analyses[row.id].state).toBe('none');
      const cal = await app.inject({ method: 'PUT', url: `/api/vision/library/${row.id}/calibration`, headers: { ...h, 'content-type': 'application/json' },
        payload: { corners: [[0.27, 0.45], [0.77, 0.45], [0.93, 0.9], [0.11, 0.9]] } });
      expect(cal.statusCode, cal.body).toBe(200);
      const other = await registerOrg(app, 'other@club.test', 'Otro club');
      const oh = { cookie: other.cookie, 'x-vision': '1' };
      expect((await app.inject({ method: 'GET', url: `/api/vision/library/${row.id}/calibration`, headers: oh })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: `/api/vision/library/analyses?ids=${row.id}`, headers: oh })).json().analyses).toEqual({});
      expect((await app.inject({ method: 'POST', url: '/api/vision/bench', headers: { ...oh, 'content-type': 'application/json' }, payload: { videoId: row.id } })).statusCode).toBe(404);
      // Validation labels and actions: same rule (by video). Labels only on a video reserved for validation.
      expect((await app.inject({ method: 'PUT', url: `/api/vision/library/${row.id}/validation`, headers: { ...oh, 'content-type': 'application/json' }, payload: { reserved: true } })).statusCode).toBe(404);
      const res = await app.inject({ method: 'PUT', url: `/api/vision/library/${row.id}/validation`, headers: { ...h, 'content-type': 'application/json' }, payload: { reserved: true } });
      expect(res.statusCode, res.body).toBe(200);
      const ex = await app.inject({ method: 'POST', url: `/api/vision/library/${row.id}/examples`, headers: { ...h, 'content-type': 'application/json' },
        payload: { ms: 400, box: [0.2, 0.4, 0.3, 0.9], action: 'set' } });
      expect(ex.statusCode, ex.body).toBe(200);
      const eid = ex.json().example.id;
      expect((await app.inject({ method: 'GET', url: `/api/vision/library/examples?ids=${row.id}`, headers: h })).json().examples.map((e: any) => e.id)).toEqual([eid]);
      expect((await app.inject({ method: 'GET', url: `/api/vision/library/examples?ids=${row.id}`, headers: oh })).json().examples).toEqual([]);
      expect((await app.inject({ method: 'GET', url: `/api/vision/library/${row.id}/examples/${eid}/image`, headers: oh })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: `/api/vision/library/${row.id}/actions`, headers: oh })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: `/api/vision/library/${row.id}/actions`, headers: h })).json()).toMatchObject({ chain: null, reserved: true });
      expect((await app.inject({ method: 'GET', url: `/api/vision/library/${row.id}/gamestate`, headers: oh })).statusCode).toBe(404);
      // Deleting the video deletes its .vision folder too.
      expect(existsSync(path.join(dataDir, 'videos', `${row.id}.vision`, 'calibration.json'))).toBe(true);
      const del = await app.inject({ method: 'DELETE', url: `/api/videos/${row.id}`, headers: { cookie: c.cookie } });
      expect(del.statusCode, del.body).toBe(200);
      expect(existsSync(path.join(dataDir, 'videos', `${row.id}.vision`))).toBe(false);
      // …and its action examples.
      const after = await app.inject({ method: 'GET', url: '/api/vision/actions/status', headers: h });
      expect(after.json().counts.perAction.set.validation).toBe(0);
    }
    expect((await c.get('/api/vision/module')).data.state).toBe('running');
  }, 120_000);
});
