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

// ───────────── Videoteca analysis (detections, calibration, benchmark) ─────────────
export type AnalysisState = 'none' | 'queued' | 'running' | 'done' | 'stale' | 'error';
export interface AnalysisStatus {
  videoId: string; state: AnalysisState; version: string | null; activeVersion: string | null; analyzedAt: string | null;
  ballDetectedPct: number | null; fps: number | null; calibrated: boolean; jobId?: string;
  progress?: { pct?: number; message?: string; fps?: number } | null; error?: { message: string; hint: string | null } | null;
  lastError?: { message: string; hint: string | null } | null;
}
export interface Calibration { corners: [number, number][]; net: [number, number][]; source?: string; profileId?: string | null; profileName?: string | null; updatedAt?: string }
export interface CameraProfile extends Calibration { id: string; name: string }
export interface Analysis {
  schemaVersion: number; videoId: string; status: string; label?: string;
  model: { version: string; sha256: string; imgsz: number; half: boolean; device: string; backend: string };
  params: Record<string, unknown>; video: { width: number; height: number; fps: number | null; durationMs: number | null; frames: number };
  calibration: { present: boolean; source?: string | null; profileId?: string | null };
  startedAt: string; finishedAt: string;
  stats: {
    frames: number; ballDetected: number; ballDetectedPct: number; ballFullFramePct: number; ballRoiRecovered: number; ballRoiPct: number;
    ballInterpolated: number; ballInterpolatedPct: number; ballWithInterpolationPct: number; framesWithPlayersPct: number; avgPlayers: number; tracks: number;
    gaps: { fromMs: number; toMs: number; frames: number }[]; gapCount: number; jumps: { ms: number }[]; jumpCount: number;
  };
  timing: { fps: number; seconds: number; decodeMs: number; inferMs: number; roiMs: number; roiCalls: number; roiHits: number; trackMs: number; writeMs: number };
  validation: { framesCompared: number; tp: number; fp: number; fn: number; tn: number; precision: number | null; recall: number | null } | null;
}
/** One analysed frame: ball [cx, cy, w, h, conf, src] and players [[track, x1, y1, x2, y2, conf, courtX, courtY]] (normalised). */
export interface DetFrame { f: number; ms: number; b: [number, number, number, number, number, 'det' | 'roi' | 'interp' | 'pred'] | null; p: [number, number, number, number, number, number, number | null, number | null][] }
export interface BenchStage { key: string; label: string; ms: number; fps: number | null; preprocessMs?: number; inferenceMs?: number; postprocessMs?: number; playersPerFrame?: number }
export interface BenchResult {
  at: string; gpu: ServiceStatus['gpu'] & { cudaVersion?: string | null; capability?: string }; stages: BenchStage[]; notes: string[];
  model?: Analysis['model']; video?: { videoId: string; width: number; height: number };
  memory: { freeMb?: number; totalMb?: number; peakAllocatedMb?: number; reservedMb?: number }; memoryBefore?: BenchResult['memory'];
  estimates: { liveFps: number; liveLatencyMs: number; videoFps: number };
}

/** Analysis thresholds (defaults on the server: conf 0.1, ballStartConf 0.35, playerConf 0.25, model size, ROI 384). */
export interface AnalysisOptions { conf?: number; ballStartConf?: number; playerConf?: number; imgsz?: number | null; roi?: boolean; roiSize?: number }

export const libraryApi = {
  analyses: (ids: string[]) => call<{ analyses: Record<string, AnalysisStatus>; activeVersion: string | null }>('GET', `/library/analyses?ids=${ids.map(encodeURIComponent).join(',')}`),
  analyze: (id: string, label: string, options: AnalysisOptions = {}) => call<{ job: Job; existing?: boolean }>('POST', `/library/${id}/analyze`, { label, ...options }),
  analysis: (id: string) => call<{ analysis: Analysis | null; status: AnalysisStatus; calibration: Calibration | null }>('GET', `/library/${id}/analysis`),
  frames: (id: string, start: number, end: number) => call<{ frames: DetFrame[] }>('GET', `/library/${id}/frames?start=${Math.floor(start)}&end=${Math.ceil(end)}`),
  calibration: (id: string) => call<{ calibration: Calibration | null }>('GET', `/library/${id}/calibration`),
  saveCalibration: (id: string, c: Calibration) => call<{ calibration: Calibration }>('PUT', `/library/${id}/calibration`, c),
  deleteCalibration: (id: string) => call<{ ok: true }>('DELETE', `/library/${id}/calibration`),
  autoCalibration: (id: string, ms: number) => call<{ proposal: Calibration & { confidence: number } }>('POST', `/library/${id}/calibration/auto`, { ms }),
  applyCamera: (id: string, profileId: string) => call<{ calibration: Calibration }>('POST', `/library/${id}/calibration/profile`, { profileId }),
  cameras: () => call<{ cameras: CameraProfile[] }>('GET', '/cameras'),
  saveCamera: (name: string, videoId: string) => call<{ camera: CameraProfile }>('POST', '/cameras', { name, videoId }),
  deleteCamera: (id: string) => call<{ ok: true }>('DELETE', `/cameras/${id}`),
  bench: (videoId?: string | null) => call<{ job: Job }>('POST', '/bench', { videoId: videoId || null }),
  benchHistory: () => call<{ history: BenchResult[] }>('GET', '/bench'),
};

/** Image → court homography helpers for drawing the calibrated court on top of the video. */
export function homography(src: [number, number][], dst: [number, number][]): number[] {
  // Solves the 8 unknowns of H (h33 = 1) from 4 correspondences (Gaussian elimination with partial pivoting).
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i]!, [u, v] = dst[i]!;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let piv = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[piv]![c]!)) piv = r;
    [A[c], A[piv]] = [A[piv]!, A[c]!];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r]![c]! / A[c]![c]!;
      for (let k = c; k < 9; k++) A[r]![k]! -= f * A[c]![k]!;
    }
  }
  return [...A.map((row, i) => row[8]! / row[i]!), 1];
}
export function applyH(h: number[], x: number, y: number): [number, number] {
  const w = h[6]! * x + h[7]! * y + h[8]!;
  return [(h[0]! * x + h[1]! * y + h[2]!) / w, (h[3]! * x + h[4]! * y + h[5]!) / w];
}
export const COURT_CORNERS: [number, number][] = [[0, 0], [9, 0], [9, 18], [0, 18]];
