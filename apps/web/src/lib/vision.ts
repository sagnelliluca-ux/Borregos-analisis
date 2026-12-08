/** Client of /api/vision (the local vision module). Writes send `x-vision: 1` (checked by the server). */
import { ApiError } from './api';

export type ClassKey = 'ball' | 'player' | 'net';
export const CLASS_KEYS: ClassKey[] = ['ball', 'player', 'net'];
export const CLASS_LABEL: Record<ClassKey, string> = { ball: 'Balón', player: 'Jugador', net: 'Red' };

export interface Box { c: number; x: number; y: number; w: number; h: number }
export type FrameStatus = 'new' | 'prelabeled' | 'reviewed';
export const STATUS_LABEL: Record<FrameStatus, string> = { new: 'Sin etiquetar', prelabeled: 'Pre-etiquetado', reviewed: 'Revisado' };

export interface ModuleStatus {
  state: 'not_installed' | 'installing' | 'stopped' | 'starting' | 'running' | 'error';
  error: string | null;
  steps: { key: string; label: string; status: 'pending' | 'running' | 'done' | 'error' }[];
  torch: { variant: 'cuda' | 'cpu'; label: string; driver: string | null; gpu: string | null } | null;
  installed: { torch: string; cuda: boolean; ultralytics: string; at: string; variant: string } | null;
  available: boolean;
  external: boolean;
  dataDir: string;
  log: string;
}
export interface GpuProbe { driver: string | null; gpu: string | null; torch: { variant: 'cuda' | 'cpu'; label: string } }

export interface Version {
  id: string; createdAt: string; active: boolean; jobId: string; note: string;
  params: TrainParams; baseFrom: string | null;
  dataset: { train: number; val: number; boxes: Record<ClassKey, number> };
  metrics: Metrics; perClass: Record<ClassKey, (Metrics & { map: number }) | null>;
  epochs: number; bestEpoch: number | null; durationS: number | null; device: string | null;
  evals?: Record<string, { metrics: Metrics; perClass: Record<ClassKey, Metrics | null>; at: string }>;
}
export interface Metrics { precision: number; recall: number; map50: number; map: number }

export interface ServiceStatus {
  version: string; dataDir: string;
  gpu: { torch: string | null; cuda: boolean; device?: string; vramMb?: number; ultralytics?: string | null; error?: string };
  base: { key: string; label: string; mb: number; present: boolean }[];
  active: Version | null;
  labels: Record<FrameStatus | 'total', number>;
  queue: { running: string[]; queued: string[] };
  classes: { index: number; key: ClassKey; label: string }[];
  roboflowKey: string | null;
  defaults: TrainParams;
}

export interface TrainParams {
  size: 'n' | 's' | 'm'; epochs: number; imgsz: number; batch: number; patience: number;
  base: 'coco' | 'tobio-ball' | 'active' | 'scratch';
  includeOwn: boolean; includeUnreviewed: boolean; datasets: string[]; valRatio: number;
  lr0: number; optimizer: 'auto' | 'SGD' | 'Adam' | 'AdamW'; cosLr: boolean; closeMosaic: number; freeze: number;
  workers: number; cache: false | 'ram' | 'disk'; fliplr: number; scale: number; mosaic: number; mixup: number;
  copyPaste: number; seed: number; amp: boolean;
}

export interface TrainVideo {
  id: string; label: string; path: string; linked: boolean; libraryId: string | null; createdAt: string;
  width: number; height: number; fps: number | null; durationMs: number | null; frames: number; available: boolean;
}
export interface Frame { id: string; videoId: string; ms: number; w: number; h: number; status: FrameStatus; boxes: number; source: string; prelabelModel?: string; createdAt: string; updatedAt: string }

export interface Dataset {
  id: string; name: string; createdAt: string; names: string[]; mapping: Record<string, ClassKey | null>;
  source: { kind: 'roboflow' | 'zip'; url?: string };
  counts?: { train: number; val: number; boxes: Record<ClassKey, number>; dropped: number };
}

export type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'canceled' | 'interrupted';
export interface Job {
  id: string; kind: 'train' | 'evaluate' | 'prelabel' | 'extract' | 'import' | 'download'; title: string; status: JobStatus;
  params: any; createdAt: string; startedAt: string | null; endedAt: string | null;
  progress: { pct?: number; message?: string; epoch?: number; epochs?: number; eta?: number | null; device?: string } | null;
  result: any; error: { code: string; message: string; hint: string | null } | null;
  dataset?: { train: number; val: number; boxes: Record<ClassKey, number> };
}
export interface EpochPoint {
  epoch: number; epochs: number; loss: Record<string, number>; valLoss: Record<string, number>;
  precision: number; recall: number; map50: number; map: number;
  ball: { precision: number; recall: number; map50: number } | null; epochTime: number; eta: number | null; gpuMemGb: number | null;
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/vision${url}`, {
    method, credentials: 'same-origin',
    headers: { ...(method !== 'GET' ? { 'x-vision': '1' } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return parse<T>(res);
}

async function parse<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401) window.dispatchEvent(new Event('vs:unauthorized'));
    // Python errors: {error:{code,message,hint}}; Node errors: {error:'…', details}.
    const e = data?.error;
    const obj = typeof e === 'object' && e ? e : (typeof data?.details === 'object' && data.details) || {};
    throw new ApiError(res.status, (typeof e === 'string' ? e : obj.message) ?? `La solicitud falló (${res.status})`, { code: obj.code, hint: obj.hint });
  }
  return data as T;
}

/** Upload with progress (videos can be several GB). */
export function upload<T>(url: string, form: FormData, onProgress?: (f: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `/api/vision${url}`);
    x.setRequestHeader('x-vision', '1');
    x.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    x.onerror = () => reject(new TypeError('Sin conexión con el servidor'));
    x.onload = () => {
      void parse<T>(new Response(x.responseText || 'null', { status: x.status, headers: { 'content-type': 'application/json' } })).then(resolve, reject);
    };
    x.send(form);
  });
}

export const visionApi = {
  module: () => call<ModuleStatus>('GET', '/module'),
  gpu: () => call<GpuProbe>('GET', '/module/gpu'),
  install: (variant?: 'cuda' | 'cpu') => call<ModuleStatus>('POST', '/module/install', { variant }),
  start: () => call<ModuleStatus>('POST', '/module/start', {}),
  stop: () => call<ModuleStatus>('POST', '/module/stop', {}),
  moduleLog: () => fetch('/api/vision/module/log', { credentials: 'same-origin' }).then((r) => r.text()),

  status: () => call<ServiceStatus>('GET', '/status'),
  setRoboflowKey: (roboflowKey: string) => call<{ ok: true }>('PUT', '/settings', { roboflowKey }),
  downloadBase: (keys?: string[]) => call<{ job: Job }>('POST', '/base-models/download', { keys }),

  videos: () => call<{ videos: TrainVideo[] }>('GET', '/videos'),
  fromLibrary: (videoId: string) => call<{ video: TrainVideo }>('POST', '/videos/from-library', { videoId }),
  deleteVideo: (id: string, frames: boolean) => call<{ ok: true }>('DELETE', `/videos/${id}?frames_too=${frames}`),
  extract: (id: string, o: { mode: 'every' | 'scene'; every?: number; threshold?: number; minGapMs?: number; maxFrames?: number; startMs?: number; endMs?: number | null }) =>
    call<{ job: Job }>('POST', `/videos/${id}/extract`, o),
  grab: (id: string, ms: number) => call<{ frame: Frame }>('POST', `/videos/${id}/grab`, { ms }),

  frames: (q: { video?: string; status?: string } = {}) => {
    const s = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]).toString();
    return call<{ frames: Frame[]; summary: Record<FrameStatus | 'total', number> }>('GET', `/frames${s ? `?${s}` : ''}`);
  },
  frame: (id: string) => call<{ frame: Frame; boxes: Box[] }>('GET', `/frames/${id}`),
  imageUrl: (id: string) => `/api/vision/frames/${id}/image`,
  thumbUrl: (id: string) => `/api/vision/frames/${id}/thumb`,
  saveLabels: (id: string, boxes: Box[], status: FrameStatus) => call<{ frame: Frame }>('PUT', `/frames/${id}/labels`, { boxes, status }),
  deleteFrames: (ids: string[]) => call<{ deleted: number }>('POST', '/frames/delete', { ids }),
  prelabel: (o: { ids?: string[]; overwrite?: boolean; source?: 'auto' | 'active' | 'tobio' } = {}) => call<{ job: Job }>('POST', '/prelabel', o),

  datasets: () => call<{ datasets: Dataset[]; defaultRef: string; classes: ClassKey[] }>('GET', '/datasets'),
  importRoboflow: (ref: string) => call<{ job: Job }>('POST', '/datasets/roboflow', { ref }),
  setMapping: (id: string, mapping: Record<string, ClassKey | null>) => call<{ dataset: Dataset }>('PUT', `/datasets/${id}/mapping`, { mapping }),
  deleteDataset: (id: string) => call<{ ok: true }>('DELETE', `/datasets/${id}`),

  train: (p: Partial<TrainParams>) => call<{ job: Job }>('POST', '/train', p),
  retrain: () => call<{ job: Job }>('POST', '/retrain', {}),
  jobs: () => call<{ jobs: Job[] }>('GET', '/jobs'),
  job: (id: string) => call<{ job: Job; series: EpochPoint[] }>('GET', `/jobs/${id}`),
  jobLog: (id: string) => fetch(`/api/vision/jobs/${id}/log?lines=400`, { credentials: 'same-origin' }).then((r) => r.text()),
  cancel: (id: string) => call<{ job: Job }>('POST', `/jobs/${id}/cancel`, {}),
  resume: (id: string) => call<{ job: Job }>('POST', `/jobs/${id}/resume`, {}),
  deleteJob: (id: string) => call<{ ok: true }>('DELETE', `/jobs/${id}`),

  versions: () => call<{ versions: Version[]; active: string | null }>('GET', '/models'),
  activate: (id: string) => call<{ versionId: string }>('POST', `/models/${id}/activate`, {}),
  setNote: (id: string, note: string) => call<{ version: Version }>('PATCH', `/models/${id}`, { note }),
  deleteVersion: (id: string) => call<{ ok: true }>('DELETE', `/models/${id}`),
  evaluate: (versions: string[]) => call<{ job: Job }>('POST', '/models/evaluate', { versions }),
};

export const fmtClock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
export const fmtEta = (s: number | null | undefined) => {
  if (s == null || !Number.isFinite(s)) return '—';
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
};
export const fmt3 = (v: number | null | undefined) => (v == null ? '—' : v.toFixed(3));
export const isActive = (j: Job) => j.status === 'queued' || j.status === 'running';
export const hintOf = (e: unknown): string | null => (e instanceof ApiError ? e.details?.hint ?? null : null);
