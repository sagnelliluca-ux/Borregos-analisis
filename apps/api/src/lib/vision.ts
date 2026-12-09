/**
 * Vision module manager (same contract as the desktop app, see docs/VISION.md).
 *
 * The module is a Python service (vision/borregos_vision) with its own environment under <data>/vision/runtime.
 * This manager installs that environment with uv (PyTorch from the index that matches the NVIDIA driver),
 * starts the service on 127.0.0.1 with a random token the first time it is needed, and stops it on shutdown.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type ModuleState = 'not_installed' | 'installing' | 'stopped' | 'starting' | 'running' | 'error';

export interface InstallStep { key: string; label: string; status: 'pending' | 'running' | 'done' | 'error' }

export interface TorchChoice { variant: 'cuda' | 'cpu'; index: string; label: string; driver: string | null; gpu: string | null }

export const TORCH = { torch: '2.9.1', torchvision: '0.24.1' };
export const PYTHON_VERSION = '3.12';

/** PyTorch index for an NVIDIA driver version (null = no NVIDIA GPU). CUDA wheels for Windows are not on PyPI. */
export function torchIndexFor(driver: string | null, gpu: string | null, force?: 'cuda' | 'cpu'): TorchChoice {
  const major = driver ? Number(driver.split('.')[0]) : NaN;
  const cpu = (why: string): TorchChoice => ({ variant: 'cpu', index: 'https://download.pytorch.org/whl/cpu', label: `CPU (${why})`, driver, gpu });
  if (force === 'cpu') return cpu('elegido a mano');
  if (!driver || !Number.isFinite(major)) return cpu('no se encontró una GPU NVIDIA');
  const cu = major >= 580 ? 'cu130' : major >= 570 ? 'cu128' : major >= 560 ? 'cu126' : null;
  if (!cu) return cpu(`controlador ${driver} demasiado antiguo: actualízalo a 560 o más`);
  return { variant: 'cuda', index: `https://download.pytorch.org/whl/${cu}`, label: `CUDA ${cu.slice(2, 4)}.${cu.slice(4)} (${gpu ?? 'NVIDIA'}, controlador ${driver})`, driver, gpu };
}

/** The uv commands that build the environment, in order (pure: tested on its own). */
export function installPlan(o: { uv: string; venv: string; python: string; appDir: string; torch: TorchChoice; torchIndexOverride?: string | null }) {
  const index = o.torchIndexOverride === 'pypi' ? [] : ['--index-url', o.torchIndexOverride || o.torch.index];
  return [
    { key: 'python', label: `Python ${PYTHON_VERSION}`, cmd: [o.uv, 'venv', '--python', PYTHON_VERSION, '--allow-existing', o.venv] },
    { key: 'torch', label: `PyTorch ${TORCH.torch} · ${o.torch.label}`, cmd: [o.uv, 'pip', 'install', '--python', o.python, `torch==${TORCH.torch}`, `torchvision==${TORCH.torchvision}`, ...index] },
    { key: 'deps', label: 'Ultralytics YOLO11, OpenCV y servidor', cmd: [o.uv, 'pip', 'install', '--python', o.python, '-r', path.join(o.appDir, 'requirements.txt')] },
    { key: 'check', label: 'Comprobación', cmd: [o.python, '-c', 'import json,torch,ultralytics,cv2,fastapi;print(json.dumps({"torch":torch.__version__,"cuda":torch.cuda.is_available(),"ultralytics":ultralytics.__version__}))'] },
  ];
}

const here = path.dirname(fileURLToPath(import.meta.url));

export class VisionManager {
  readonly root: string;
  readonly runtime: string;
  readonly appDir: string;
  /** Videoteca folder (<id>.bin): the service analyses those files and writes <id>.vision/ next to them. */
  readonly videosDir: string;
  private proc: ChildProcess | null = null;
  private starting: Promise<void> | null = null;
  state: ModuleState;
  port: number | null = null;
  token = randomBytes(24).toString('hex');
  error: string | null = null;
  steps: InstallStep[] = [];
  torch: TorchChoice | null = null;

  constructor(dataDir: string, private log: { info: (...a: any[]) => void; warn: (...a: any[]) => void } = console) {
    this.root = path.join(dataDir, 'vision');
    this.runtime = path.join(this.root, 'runtime');
    this.appDir = process.env.VISION_APP_DIR ?? path.resolve(here, '../../../../vision');
    this.videosDir = path.join(dataDir, 'videos');
    mkdirSync(this.runtime, { recursive: true });
    this.state = this.python() ? 'stopped' : 'not_installed';
  }

  private venv() { return path.join(this.runtime, 'venv'); }
  private venvPython() { return process.platform === 'win32' ? path.join(this.venv(), 'Scripts', 'python.exe') : path.join(this.venv(), 'bin', 'python'); }
  /** VISION_PYTHON points at an existing environment (development); otherwise the one this manager installed. */
  python(): string | null {
    const p = process.env.VISION_PYTHON || this.venvPython();
    return existsSync(p) && (process.env.VISION_PYTHON || existsSync(path.join(this.runtime, 'installed.json'))) ? p : null;
  }
  private logFile() { return path.join(this.runtime, 'install.log'); }

  status() {
    let installed: unknown = null;
    try { installed = JSON.parse(readFileSync(path.join(this.runtime, 'installed.json'), 'utf8')); } catch { /* not installed by us */ }
    return {
      state: this.state, error: this.error, steps: this.steps, torch: this.torch, installed,
      /** An environment exists: the service can (re)start on the next request even after an error. */
      available: this.state !== 'installing' && !!this.python(),
      external: !!process.env.VISION_PYTHON, dataDir: this.root, port: this.port,
      log: this.logTail(40),
    };
  }

  logTail(lines = 200): string {
    try { return readFileSync(this.logFile(), 'utf8').replace(/\r/g, '\n').split('\n').filter(Boolean).slice(-lines).join('\n'); } catch { return ''; }
  }

  async gpu(): Promise<{ driver: string | null; gpu: string | null }> {
    const out = await run(['nvidia-smi', '--query-gpu=name,driver_version', '--format=csv,noheader'], () => {}).catch(() => null);
    const line = out?.ok ? out.out.split('\n').find((l) => l.includes(',')) : null;
    if (!line) return { driver: null, gpu: null };
    const [gpu, driver] = line.split(',').map((s) => s.trim());
    return { driver: driver || null, gpu: gpu || null };
  }

  /** Installs (or repairs) the environment in the background. */
  async install(force?: 'cuda' | 'cpu') {
    if (this.state === 'installing') return;
    const uv = process.env.UV || 'uv';
    await this.stop();
    this.state = 'installing';
    this.error = null;
    const g = await this.gpu();
    this.torch = torchIndexFor(g.driver, g.gpu, force);
    const plan = installPlan({ uv, venv: this.venv(), python: this.venvPython(), appDir: this.appDir, torch: this.torch, torchIndexOverride: process.env.VISION_TORCH_INDEX });
    this.steps = plan.map((s) => ({ key: s.key, label: s.label, status: 'pending' }));
    writeFileSync(this.logFile(), `Instalación ${new Date().toISOString()} · ${this.torch.label}\n`);
    void (async () => {
      for (const [i, s] of plan.entries()) {
        this.steps[i]!.status = 'running';
        appendFileSync(this.logFile(), `\n$ ${s.cmd.join(' ')}\n`);
        const r = await run(s.cmd, (chunk) => appendFileSync(this.logFile(), chunk)).catch((e: Error) => ({ ok: false, out: String(e.message) }));
        if (!r.ok) {
          this.steps[i]!.status = 'error';
          this.state = 'error';
          this.error = s.key === 'python' && /ENOENT/.test(r.out) ? 'No se encontró uv. Instálalo (docs.astral.sh/uv) o usa la app de Windows, que lo descarga sola.' : `Falló el paso «${s.label}». Revisa el registro.`;
          return;
        }
        this.steps[i]!.status = 'done';
        if (s.key === 'check') {
          const info = JSON.parse(r.out.trim().split('\n').pop() || '{}');
          const requirementsSha = createHash('sha256').update(readFileSync(path.join(this.appDir, 'requirements.txt'))).digest('hex');
          writeFileSync(path.join(this.runtime, 'installed.json'), JSON.stringify({ ...info, at: new Date().toISOString(), variant: this.torch!.variant, index: this.torch!.index, requirementsSha }, null, 1));
        }
      }
      this.state = 'stopped';
    })();
  }

  /** Starts the service if needed and resolves when it answers /health. */
  ensure(): Promise<void> {
    if (this.state === 'running' && this.proc && this.proc.exitCode === null) return Promise.resolve();
    if (this.starting) return this.starting;
    const py = this.python();
    if (!py) return Promise.reject(Object.assign(new Error('El módulo de visión no está instalado. Instálalo en Visión → Entrenamiento → Módulo.'), { statusCode: 409 }));
    this.starting = (async () => {
      this.state = 'starting';
      this.error = null;
      await this.syncRequirements();
      this.port = await freePort();
      const child = spawn(py, ['-m', 'borregos_vision', '--data-dir', this.root, '--port', String(this.port), '--videos-dir', this.videosDir], {
        cwd: this.root,
        env: { ...process.env, VISION_TOKEN: this.token, VISION_UV: process.env.UV || 'uv', PYTHONPATH: [this.appDir, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter), PYTHONUNBUFFERED: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      this.proc = child;
      let tail = '';
      const keep = (b: Buffer) => { tail = (tail + b.toString()).slice(-4000); };
      child.stdout!.on('data', keep);
      child.stderr!.on('data', keep);
      child.on('exit', (code) => {
        if (this.proc === child) {
          this.proc = null;
          if (this.state !== 'stopped') { this.state = 'error'; this.error = `El módulo de visión se cerró (código ${code}). ${tail.trim().split('\n').slice(-3).join(' ')}`; this.log.warn(this.error); }
        }
      });
      const t0 = Date.now();
      while (Date.now() - t0 < 90_000) {
        if (child.exitCode !== null) throw Object.assign(new Error(this.error ?? 'El módulo de visión no arrancó.'), { statusCode: 503 });
        try {
          const r = await fetch(`http://127.0.0.1:${this.port}/health`);
          if (r.ok) { this.state = 'running'; this.log.info(`Módulo de visión en 127.0.0.1:${this.port}`); return; }
        } catch { /* not listening yet */ }
        await new Promise((res) => setTimeout(res, 300));
      }
      child.kill();
      throw Object.assign(new Error('El módulo de visión tardó demasiado en arrancar.'), { statusCode: 503 });
    })().finally(() => { this.starting = null; });
    return this.starting;
  }

  /** A newer app may need packages the installed environment lacks (e.g. `lap`): install what changed. */
  private async syncRequirements() {
    if (process.env.VISION_PYTHON) return;
    const file = path.join(this.runtime, 'installed.json');
    let rec: Record<string, unknown> = {};
    try { rec = JSON.parse(readFileSync(file, 'utf8')); } catch { return; }
    const sha = createHash('sha256').update(readFileSync(path.join(this.appDir, 'requirements.txt'))).digest('hex');
    if (rec.requirementsSha === sha) return;
    appendFileSync(this.logFile(), `\nActualizando dependencias del módulo ${new Date().toISOString()}\n`);
    const r = await run([process.env.UV || 'uv', 'pip', 'install', '--python', this.venvPython(), '-r', path.join(this.appDir, 'requirements.txt')], (c) => appendFileSync(this.logFile(), c)).catch(() => null);
    if (r?.ok) writeFileSync(file, JSON.stringify({ ...rec, requirementsSha: sha }, null, 1));
    else this.log.warn('No se pudieron actualizar las dependencias del módulo de visión');
  }

  url(p: string) { return `http://127.0.0.1:${this.port}${p}`; }

  async stop() {
    const child = this.proc;
    this.proc = null;
    if (this.state !== 'not_installed' && this.state !== 'installing') this.state = this.python() ? 'stopped' : 'not_installed';
    if (!child || child.exitCode !== null) return;
    child.kill('SIGTERM');
    await new Promise<void>((res) => { const t = setTimeout(() => { child.kill('SIGKILL'); res(); }, 5000); child.once('exit', () => { clearTimeout(t); res(); }); });
  }
}

function run(cmd: string[], onData: (s: string) => void): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd[0]!, cmd.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    const on = (b: Buffer) => { const s = b.toString(); out = (out + s).slice(-20000); onData(s); };
    child.stdout.on('data', on);
    child.stderr.on('data', on);
    child.on('error', reject);
    child.on('exit', (code) => resolve({ ok: code === 0, out }));
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const a = s.address(); s.close(() => resolve(typeof a === 'object' && a ? a.port : 0)); });
  });
}
