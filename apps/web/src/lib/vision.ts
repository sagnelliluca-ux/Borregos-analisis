/** Client of /api/vision (the local vision module). Writes send `x-vision: 1` (checked by the server). */
import { ApiError } from './api';

/** The five actions of the app (volleyball_analytics' «receive» counts as defense / reception). */
export type ActionKey = 'block' | 'defense' | 'serve' | 'set' | 'spike';
export const ACTION_KEYS: ActionKey[] = ['block', 'defense', 'serve', 'set', 'spike'];
export const ACTION_LABEL: Record<ActionKey, string> = { block: 'Bloqueo', defense: 'Defensa / recepción', serve: 'Saque', set: 'Colocación', spike: 'Ataque' };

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
export interface Metrics { precision: number; recall: number; map50: number; map: number }

export type StackKey = 'balon' | 'jugadores' | 'cancha' | 'estado' | 'acciones';
export interface ServiceStatus {
  version: string; dataDir: string;
  gpu: { torch: string | null; cuda: boolean; device?: string; vramMb?: number; ultralytics?: string | null; error?: string };
  queue: { running: string[]; queued: string[] };
  live: boolean;
  library: boolean;
  stack: { ready: boolean; present: StackKey[]; missing: StackKey[] };
}

/** One model of the volleyball_analytics stack, as its card shows it. */
export interface StackModel {
  key: StackKey; label: string; role: string; model: string; task: string; imgsz: number;
  present: boolean; required: boolean; mb: number; transferMb: number;
  sha256: string | null; sha256Found: string | null; downloadedAt: string | null; importedAt: string | null;
  how: 'descarga' | 'importación manual' | 'conservado del motor anterior' | 'prueba' | null;
  /** Models published inside a ZIP on Google Drive: only the useful files leave it. */
  zip?: { name: string; zipBytes: number; page: string; host?: string; files: { member: string; file: string; size: number; crc32: string; compressed: number }[] };
  bytes?: number;
  /** Optional component it needs (transformers for the game state, dill for the court). */
  component?: string;
  source: { repo: string; commit?: string; author: string; trainedAt?: string; data?: string; release?: string; asset?: string; note?: string;
    drive?: { id: string; file: string; member: string; members: string[] } };
  license: { name: string; text: string; urls?: string[] };
  authorMetrics?: { map50?: number; map50_95?: number; precision?: number; recall?: number; accuracy?: number; f1?: number; leaked?: boolean; note: string };
  limits?: string[];
  names?: string[]; classMap?: Record<string, string>; aux?: Record<string, string>;
  partial?: Partial<Record<ActionKey, string>>; unvalidated?: number;
  evals: Record<string, ActionEval>;
}
export interface StackBackup { name: string; mb: number; readme: { at: string; moved: string[]; why: string; restore: string } | null }
export interface StackStatus {
  models: StackModel[]; ready: boolean; backups: StackBackup[];
  migration: { schemaVersion: number; migratedAt?: string; backup?: string | null; moved?: string[] };
  components: ComponentInfo[]; job: Job | null;
}

export type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'canceled' | 'interrupted';
export interface Job {
  id: string; kind: 'analyze' | 'bench' | 'actions' | 'actions-eval' | 'stack-download' | 'component';
  title: string; status: JobStatus;
  params: any; createdAt: string; startedAt: string | null; endedAt: string | null;
  progress: { pct?: number; message?: string; fps?: number } | null;
  result: any; error: { code: string; message: string; hint: string | null } | null;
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
  jobs: () => call<{ jobs: Job[] }>('GET', '/jobs'),
  job: (id: string) => call<{ job: Job }>('GET', `/jobs/${id}`),
  jobLog: (id: string) => fetch(`/api/vision/jobs/${id}/log?lines=400`, { credentials: 'same-origin' }).then((r) => r.text()),
  cancel: (id: string) => call<{ job: Job }>('POST', `/jobs/${id}/cancel`, {}),
  deleteJob: (id: string) => call<{ ok: true }>('DELETE', `/jobs/${id}`),
};

/** The models: the volleyball_analytics stack (download, manual import of a Drive ZIP, backups from before). */
export const stackApi = {
  get: () => call<StackStatus>('GET', '/stack'),
  download: (key: StackKey) => call<{ job: Job }>('POST', `/stack/${key}/download`, {}),
  importZip: (key: StackKey, file: File, onProgress?: (f: number) => void) => {
    const form = new FormData();
    form.append('file', file, file.name);
    return upload<{ result: { key: string; sha256: string }; model: StackModel }>(`/stack/${key}/import`, form, onProgress);
  },
  deleteBackup: (name: string) => call<{ backups: StackBackup[] }>('DELETE', `/stack/backups/${encodeURIComponent(name)}`),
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

// ───────────── Videoteca analysis (detections, game state, calibration, benchmark) ─────────────
export type AnalysisState = 'none' | 'queued' | 'running' | 'done' | 'stale' | 'error';
export interface AnalysisStatus {
  videoId: string; state: AnalysisState; version: string | null; analyzedAt: string | null;
  ballDetectedPct: number | null; fps: number | null; calibrated: boolean; gameState: boolean; jobId?: string;
  progress?: { pct?: number; message?: string; fps?: number } | null; error?: { code?: string; message: string; hint: string | null } | null;
  lastError?: { message: string; hint: string | null } | null;
}
export interface Calibration { corners: [number, number][]; net: [number, number][]; source?: string; profileId?: string | null; profileName?: string | null; updatedAt?: string }
export interface CameraProfile extends Calibration { id: string; name: string }
export interface ModelUsed { version: string; sha256: string; imgsz: number; half: boolean; device: string; backend: string }
export interface Analysis {
  schemaVersion: number; videoId: string; status: string; label?: string;
  model: ModelUsed;
  /** Which stack files it was made with (balón, jugadores, estado): another file makes it «desactualizado». */
  stack?: Record<'balon' | 'jugadores' | 'estado', string | null>;
  models?: { balon: ModelUsed; jugadores: ModelUsed; estado: { key: string; sha256: string; half: boolean; device: string } | null };
  params: Record<string, unknown>; video: { width: number; height: number; fps: number | null; durationMs: number | null; frames: number };
  calibration: { present: boolean; source?: string | null; profileId?: string | null };
  startedAt: string; finishedAt: string;
  stats: {
    frames: number; ballDetected: number; ballDetectedPct: number; ballFullFramePct: number; ballRoiRecovered: number; ballRoiPct: number;
    ballInterpolated: number; ballInterpolatedPct: number; ballWithInterpolationPct: number; framesWithPlayersPct: number; avgPlayers: number; tracks: number;
    gaps: { fromMs: number; toMs: number; frames: number }[]; gapCount: number; jumps: { ms: number }[]; jumpCount: number;
    /** Persons outside the court (+ margin) with a calibration: referees, bench, crowd. */
    offCourtDropped?: number; gameStateWindows?: number;
  };
  timing: { fps: number; seconds: number; decodeMs: number; inferMs: number; playersMs?: number; roiMs: number; roiCalls: number; roiHits: number; trackMs: number; writeMs: number;
    gameStateMsPerWindow?: number };
}
/** One analysed frame: ball [cx, cy, w, h, conf, src] and players [[track, x1, y1, x2, y2, conf, courtX, courtY]] (normalised). */
export interface DetFrame { f: number; ms: number; b: [number, number, number, number, number, 'det' | 'roi' | 'interp' | 'pred'] | null; p: [number, number, number, number, number, number, number | null, number | null][] }

/** Game state: 1 s windows classified by VideoMAE, your corrections, and what comes out of them. */
export type GameStateKey = 'service' | 'play' | 'no-play';
export const GAME_STATE_LABEL: Record<GameStateKey, string> = { service: 'Saque', play: 'Juego', 'no-play': 'Sin juego' };
export interface GameStateWindow { startMs: number; endMs: number; state: GameStateKey; conf: number; probs?: Record<GameStateKey, number> }
export interface GameStateSegment { state: GameStateKey; startMs: number; endMs: number; conf: number; byYou: boolean }
export interface GameState {
  schemaVersion: number; model: { key?: string; sha256: string; half?: boolean; device?: string }; windowS: number; framesPerWindow: number;
  windows: GameStateWindow[]; corrections: { startMs: number; endMs: number; state: GameStateKey; at: string }[];
  segments: GameStateSegment[]; rallies: { index: number; startMs: number; endMs: number; serviceMs: number | null; flags: string[] }[];
  share: Record<GameStateKey, number>; smoothed: number; corrected: number;
}

export interface BenchStage {
  key: string; label: string; ms: number; fps: number | null; preprocessMs?: number; inferenceMs?: number; postprocessMs?: number; playersPerFrame?: number;
  /** Action model and VideoMAE: weights in memory and the peak GPU memory of one inference (null on CPU). */
  weightsMb?: number; vramPeakMb?: number | null; note?: string; engine?: string;
}
export interface BenchResult {
  at: string; gpu: ServiceStatus['gpu'] & { cudaVersion?: string | null; capability?: string }; stages: BenchStage[]; notes: string[];
  model?: ModelUsed; video?: { videoId: string; width: number; height: number };
  memory: { freeMb?: number; totalMb?: number; peakAllocatedMb?: number; reservedMb?: number }; memoryBefore?: BenchResult['memory'];
  estimates: { liveFps: number; liveLatencyMs: number; videoFps: number; gameStateMsPerVideoSecond?: Record<'1' | '2', number> };
}

/** Analysis thresholds (defaults on the server: conf 0.1, ballStartConf 0.35, playerConf 0.25, model size, ROI 384). */
export interface AnalysisOptions { conf?: number; ballStartConf?: number; playerConf?: number; imgsz?: number | null; roi?: boolean; roiSize?: number; gameState?: boolean }

export const libraryApi = {
  analyses: (ids: string[]) => call<{ analyses: Record<string, AnalysisStatus>; stackReady: boolean; missing: string[] }>('GET', `/library/analyses?ids=${ids.map(encodeURIComponent).join(',')}`),
  analyze: (id: string, label: string, options: AnalysisOptions = {}) => call<{ job: Job; existing?: boolean }>('POST', `/library/${id}/analyze`, { label, ...options }),
  analysis: (id: string) => call<{ analysis: Analysis | null; status: AnalysisStatus; calibration: Calibration | null; gameState: GameState | null }>('GET', `/library/${id}/analysis`),
  frames: (id: string, start: number, end: number) => call<{ frames: DetFrame[] }>('GET', `/library/${id}/frames?start=${Math.floor(start)}&end=${Math.ceil(end)}`),
  /** Your correction of a stretch of the game state (state null removes the corrections it overlaps). */
  correctGameState: (id: string, startMs: number, endMs: number, state: GameStateKey | null) =>
    call<{ gameState: GameState }>('PUT', `/library/${id}/gamestate/correction`, { startMs, endMs, state }),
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

// ───────────── Actions: the stack's action model, your validation labels, detection per video ─────────────
export type ActionEval = {
  kind: 'detector'; at: string; frames?: number; videos?: number;
  metrics?: Metrics; perClass: Record<string, ({ precision: number | null; recall: number | null; f1?: number; map50?: number }) | null>;
  boxes?: Record<string, number>; partial?: Partial<Record<ActionKey, string>>;
};
export interface ActionCounts {
  perAction: Record<ActionKey, { label: string; validation: number }>;
  validationVideos: string[]; validationFrames: number;
}
export interface ActionsStatus {
  classes: { key: ActionKey; label: string }[]; model: StackModel; available: boolean;
  counts: ActionCounts; jobs: { 'actions-eval': Job | null };
}
export interface ActionExample {
  id: string; videoId: string; ms: number; frame: number | null; box: [number, number, number, number]; action: ActionKey; label: string;
  track: number | null; validation: boolean; createdAt: string;
}
export type ActionEngine = 'combined' | 'detector';
export const ENGINE_LABEL: Record<ActionEngine | 'pose', string> = { combined: 'Combinado', detector: 'Detector', pose: 'Prototipos de pose (anterior)' };

export const actionsApi = {
  status: () => call<ActionsStatus>('GET', '/actions/status'),
  /** «Evaluar en mis videos»: the action model on the hand labels of your validation videos. */
  evaluate: () => call<{ job: Job }>('POST', '/actions/evaluate', {}),
  examples: (videoIds: string[]) => call<{ examples: ActionExample[]; counts: ActionCounts }>('GET', `/library/examples?ids=${videoIds.map(encodeURIComponent).join(',')}`),
  exampleImageUrl: (videoId: string, id: string) => `/api/vision/library/${videoId}/examples/${id}/image`,
  addExample: (videoId: string, b: { ms: number; box: number[]; action: ActionKey; track?: number | null }) =>
    call<{ example: ActionExample; counts: ActionCounts }>('POST', `/library/${videoId}/examples`, b),
  updateExample: (videoId: string, id: string, action: ActionKey) => call<{ example: ActionExample; counts: ActionCounts }>('PATCH', `/library/${videoId}/examples/${id}`, { action }),
  deleteExample: (videoId: string, id: string) => call<{ ok: true; counts: ActionCounts }>('DELETE', `/library/${videoId}/examples/${id}`),
  setValidation: (videoId: string, reserved: boolean) => call<{ validationVideos: string[]; counts: ActionCounts }>('PUT', `/library/${videoId}/validation`, { reserved }),
  actions: (videoId: string) => call<{ chain: import('@volleyscope/domain').VisionChain | null; job: Job | null; lastError: Job['error'];
    reserved: boolean; examples: ActionExample[] }>('GET', `/library/${videoId}/actions`),
  detect: (videoId: string, o: { engine: ActionEngine; scanFps?: number; label?: string }) =>
    call<{ job: Job; existing?: boolean }>('POST', `/library/${videoId}/actions`, o),
  /** `pred`: what the app predicted before you looked (kept for the calibration of your reviews). */
  review: (videoId: string, id: string, decision: import('@volleyscope/domain').ReviewDecision | null,
    pred?: { cls: ActionKey; conf: number } | null) =>
    call<{ reviews: Record<string, unknown> }>('PUT', `/library/${videoId}/actions/review`, { id, decision, ...(pred ? { pred } : {}) }),
  /** Per action, over all your reviews: how often it was right and from what confidence it is right 9 times out of 10. */
  calibration: () => call<{ calibration: import('@volleyscope/domain').VisionCalibration }>('GET', '/actions/calibration'),
  deleteActions: (videoId: string) => call<{ ok: true }>('DELETE', `/library/${videoId}/actions`),
};

// ───────────── Phase C: acceptance into the match (the record and backups; ops go through /api/live) ─────────────
export interface AcceptBatch {
  id: string; at: string; kind: 'rally' | 'lote'; threshold: number | null; rallies: { startMs: number; endMs: number }[];
  before: Record<string, unknown>; after?: Record<string, unknown>; backup: string; backupOps: number;
  opIds: string[]; state: 'escribiendo' | 'hecho' | 'deshecho'; undoneAt: string | null; undoOpIds: string[];
  summary: { actions?: number; points?: number; setStart?: boolean; label?: string };
}
export interface AcceptanceRecord {
  schemaVersion: number; matchId: string | null; nearTeam: 'H' | 'A' | null; lot: { enabled: boolean; threshold: number };
  batches: AcceptBatch[]; skipped: { startMs: number; endMs: number; at: string }[];
}
export const acceptanceApi = {
  get: (videoId: string) => call<{ acceptance: AcceptanceRecord | null }>('GET', `/library/${videoId}/acceptance`),
  setup: (videoId: string, b: { matchId?: string; nearTeam?: 'H' | 'A'; lot?: { enabled?: boolean; threshold?: number } }) =>
    call<{ acceptance: AcceptanceRecord }>('PUT', `/library/${videoId}/acceptance/setup`, b),
  startBatch: (videoId: string, b: { id: string; kind: 'rally' | 'lote'; threshold: number | null; matchId: string; rallies: { startMs: number; endMs: number }[];
    before: Record<string, unknown>; backup: { ops: unknown[] }; opIds: string[]; summary: AcceptBatch['summary'] }) =>
    call<{ acceptance: AcceptanceRecord }>('POST', `/library/${videoId}/acceptance/batches`, b),
  finishBatch: (videoId: string, id: string, b: { state: 'hecho' | 'deshecho'; opIds?: string[]; after?: Record<string, unknown>; undoOpIds?: string[] }) =>
    call<{ acceptance: AcceptanceRecord }>('PATCH', `/library/${videoId}/acceptance/batches/${encodeURIComponent(id)}`, b),
  backupUrl: (videoId: string, id: string) => `/api/vision/library/${videoId}/acceptance/batches/${encodeURIComponent(id)}/backup`,
  skip: (videoId: string, r: { startMs: number; endMs: number }, skipped: boolean) =>
    call<{ acceptance: AcceptanceRecord }>('PUT', `/library/${videoId}/acceptance/skips`, { ...r, skipped }),
};

// ───────────── Players: jersey numbers read per track, your identities, colour groups ─────────────
export interface NumberReading { ms: number; number: string; conf: number; crop: string | null }
export interface TrackNumbers {
  startMs: number; endMs: number; samples: number; readings: NumberReading[];
  proposal: { number: string; conf: number; reads: number; of: number; share: number; others: { number: string; reads: number; weight: number }[] } | null;
  color: number[]; rgb: string; group: 0 | 1 | null; odd: boolean; thumb: string | null;
}
export interface NumbersResult {
  schemaVersion: number; createdAt: string; analysis: { finishedAt: string | null };
  groups: { index: 0 | 1; lab: number[]; rgb: string; tracks: number }[]; tracks: Record<string, TrackNumbers>;
  stats: { tracks: number; withProposal: number; crops: number; readings: number; seconds: number; msPerCrop: number; device: string };
}
export interface Identity { playerId: string | null; number: string | null; team: 'H' | 'A'; how: 'manual' | 'lectura' | 'continuación'; at: string }
export interface Identities {
  analysis: string | null; groupTeams: Record<string, 'H' | 'A'>; identities: Record<string, Identity>; rejected: Record<string, string[]>; notLike?: Record<string, string[]>;
  carried?: { at: string; kept: number; lost: number };
}
export interface TrackSpan { startMs: number; endMs: number; first: number[]; last: number[]; n: number; anchor?: { ms: number; box: number[] } }
export interface PlayerSuggestion { track: string; like: string; playerId: string | null; number: string | null; team: 'H' | 'A'; reason: 'continuación' | 'mismo número'; gapMs?: number; score: number }
export interface PlayersState {
  analyzed: boolean; numbers: NumbersResult | null; stale: boolean; identities: Identities | null; suggestions: PlayerSuggestion[];
  spans: Record<string, TrackSpan>; reader: { model: boolean; component: boolean }; job: Job | null; lastError: Job['error'];
}
export const playersApi = {
  get: (videoId: string) => call<PlayersState>('GET', `/library/${videoId}/players`),
  readNumbers: (videoId: string) => call<{ job: Job }>('POST', `/library/${videoId}/numbers`, {}),
  setIdentity: (videoId: string, track: string, b: { playerId: string | null; number: string | null; team: 'H' | 'A'; how: Identity['how'] }) =>
    call<{ identities: Identities }>('PUT', `/library/${videoId}/players/tracks/${track}`, b),
  /** `reject`: «it is not number N»; `notLike`: «it is not the player of track K» (no to a suggestion). */
  clearIdentity: (videoId: string, track: string, reject?: string | null, notLike?: string | null) => {
    const q = new URLSearchParams();
    if (reject) q.set('reject', reject);
    if (notLike) q.set('notLike', notLike);
    return call<{ identities: Identities }>('DELETE', `/library/${videoId}/players/tracks/${track}${q.size ? `?${q}` : ''}`);
  },
  setGroup: (videoId: string, group: 0 | 1, team: 'H' | 'A' | null) => call<{ identities: Identities }>('PUT', `/library/${videoId}/players/groups/${group}`, { team }),
  cropUrl: (videoId: string, name: string) => `/api/vision/library/${videoId}/players/crops/${encodeURIComponent(name)}`,
};

/** The match a video belongs to, as the live controllers load it (teams, rosters, dictionary, rules). */
export async function loadMatchBoot(matchId: string): Promise<import('./live/useLiveMatch').Bootstrap> {
  const r = await fetch(`/api/live/${matchId}/bootstrap`, { credentials: 'same-origin' });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${r.status}`);
  return body;
}

/** What the player page knows about a track: who it is (confirmed), or its team by colour. */
export interface TrackWho { label: string; playerId: string | null; team: 'H' | 'A' | null; confirmed: boolean }
export function trackWho(st: PlayersState | null | undefined, boot: import('./live/useLiveMatch').Bootstrap | null | undefined): Record<number, TrackWho> {
  const out: Record<number, TrackWho> = {};
  if (!st?.identities) return out;
  const roster = (t: 'H' | 'A') => (boot ? (t === 'H' ? boot.home.roster : boot.away.roster) : []);
  for (const [tid, id] of Object.entries(st.identities.identities)) {
    const p = id.playerId ? roster(id.team).find((x) => x.playerId === id.playerId) : undefined;
    out[Number(tid)] = { label: p ? `${p.jerseyNumber} ${p.lastName}` : id.number ? `#${id.number}` : 'identificado', playerId: id.playerId, team: id.team, confirmed: true };
  }
  for (const [tid, t] of Object.entries(st.numbers?.tracks ?? {})) {
    const k = Number(tid);
    if (out[k] || t.odd || t.group == null) continue;
    const team = st.identities.groupTeams[String(t.group)] ?? null;
    if (team) out[k] = { label: `#${tid}`, playerId: null, team, confirmed: false };
  }
  return out;
}

// ───────────── Optional components (transformers for «Estado de juego», dill for «Cancha») ─────────────
export interface ComponentInfo {
  key: string; label: string; packages: string[]; module: string; expected: { count: number; mb: number }; license: string; why: string;
  /** Installed version of its module, or null. */
  installed: string | null;
  record: { installedAt?: string; removedAt?: string; added?: Record<string, string>; count?: number; sizeMb?: number; unchanged?: number;
    backup?: string; revertCommand?: string; version?: string; sameAsBackup?: boolean | null } | null;
}
export const componentsApi = {
  list: () => call<{ components: ComponentInfo[]; job: Job | null }>('GET', '/components'),
  install: (key: string) => call<{ job: Job; existing?: boolean }>('POST', `/components/${encodeURIComponent(key)}/install`, {}),
  remove: (key: string) => call<{ job: Job; existing?: boolean }>('POST', `/components/${encodeURIComponent(key)}/remove`, {}),
};
