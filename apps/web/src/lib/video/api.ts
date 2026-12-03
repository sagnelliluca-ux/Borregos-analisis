import type { VideoRef } from '@volleyscope/domain';
import { ApiError } from '../api';

export interface VideoInfo extends VideoRef {
  source: 'upload' | 'recording' | 'url';
  url: string | null;
  fileName: string;
  mime: string | null;
  sizeBytes: number;
  status: 'uploading' | 'processing' | 'ready' | 'error';
  createdAt: string;
  matchDate?: string; competition?: string | null; seasonId?: string | null;
  homeName?: string; awayName?: string; homeShort?: string; awayShort?: string;
}
export interface Clip {
  id: string; videoId: string; matchId: string; opId: string | null; startMs: number; endMs: number; title: string;
  playerId: string | null; skill: string | null; tags: string[]; notes: string | null; createdAt: string;
}
export type PlaylistItem = { kind: 'action'; matchId: string; opId: string } | { kind: 'clip'; clipId: string };
export interface PlaylistSettings { gapMs?: number; loop?: boolean; speed?: number }
export interface Playlist { id: string; name: string; description: string | null; items: PlaylistItem[]; settings: PlaylistSettings; createdAt: string; updatedAt: string }
export interface ExportJob { id: string; title: string; status: 'queued' | 'running' | 'done' | 'error'; progress: number; sizeBytes: number | null; error: string | null; createdAt: string }

/** Requests as staff (cookie) or as a joined device (bearer token, read-only). */
export function videoApi(token: string | null = null) {
  async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`/api${url}`, { method, credentials: 'same-origin', headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, data?.error ?? `Error ${res.status}`, data?.details);
    return data as T;
  }
  const q = (o: Record<string, string | undefined | null>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(o)) if (v) p.set(k, v);
    return p.toString() ? `?${p}` : '';
  };
  return {
    streamUrl: (videoId: string) => `/api/videos/${videoId}/stream${token ? `?token=${encodeURIComponent(token)}` : ''}`,
    videos: (matchId?: string) => req<{ videos: VideoInfo[] }>('GET', `/videos${q({ matchId })}`),
    createVideo: (b: { matchId: string; label: string; source: VideoInfo['source']; fileName?: string; mime?: string; url?: string; originMs?: number; stream?: boolean; hasAudio?: boolean }) =>
      req<{ video: VideoInfo; streaming?: boolean }>('POST', '/videos', b),
    updateVideo: (id: string, b: { label?: string; offsetMs?: number; originMs?: number | null; durationMs?: number }) => req<{ video: VideoInfo }>('PATCH', `/videos/${id}`, b),
    deleteVideo: (id: string) => req<{ ok: true }>('DELETE', `/videos/${id}`),
    finalize: (id: string, durationMs?: number) => req<{ video: VideoInfo }>('POST', `/videos/${id}/finalize`, durationMs != null ? { durationMs } : {}),
    setSync: (id: string, opId: string, mediaMs: number) => req<{ video: VideoInfo }>('PUT', `/videos/${id}/sync/${opId}`, { mediaMs: Math.max(0, Math.round(mediaMs)) }),
    clearSync: (id: string, opId: string) => req<{ video: VideoInfo }>('DELETE', `/videos/${id}/sync/${opId}`),
    analysisData: (o: { matchIds?: string[]; seasonId?: string }) => req<{ matches: any[] }>('GET', `/analysis/data${q({ matchIds: o.matchIds?.join(','), seasonId: o.seasonId })}`),
    settings: () => req<{ timing: Record<string, unknown> }>('GET', '/analysis/settings'),
    saveSettings: (timing: unknown) => req<{ timing: unknown }>('PUT', '/analysis/settings', { timing }),
    clips: (matchId?: string) => req<{ clips: Clip[] }>('GET', `/clips${q({ matchId })}`),
    createClip: (b: Omit<Clip, 'id' | 'matchId' | 'createdAt' | 'notes' | 'opId' | 'playerId' | 'skill'> & { opId?: string | null; playerId?: string | null; skill?: string | null; notes?: string | null }) =>
      req<{ clip: Clip }>('POST', '/clips', b),
    updateClip: (id: string, b: Partial<Pick<Clip, 'title' | 'startMs' | 'endMs' | 'tags' | 'notes'>>) => req<{ clip: Clip }>('PATCH', `/clips/${id}`, b),
    deleteClip: (id: string) => req<{ ok: true }>('DELETE', `/clips/${id}`),
    playlists: () => req<{ playlists: Playlist[] }>('GET', '/playlists'),
    createPlaylist: (b: { name: string; description?: string; items: PlaylistItem[]; settings?: PlaylistSettings }) => req<{ playlist: Playlist }>('POST', '/playlists', b),
    updatePlaylist: (id: string, b: Partial<{ name: string; items: PlaylistItem[]; settings: PlaylistSettings }>) => req<{ playlist: Playlist }>('PATCH', `/playlists/${id}`, b),
    deletePlaylist: (id: string) => req<{ ok: true }>('DELETE', `/playlists/${id}`),
    capabilities: () => req<{ ffmpeg: boolean; version: string | null }>('GET', '/exports/capabilities'),
    exports: () => req<{ exports: ExportJob[] }>('GET', '/exports'),
    exportJob: (id: string) => req<{ export: ExportJob }>('GET', `/exports/${id}`),
    createExport: (title: string, items: { videoId: string; startMs: number; endMs: number; label?: string }[]) => req<{ export: ExportJob }>('POST', '/exports', { title, items }),
    deleteExport: (id: string) => req<{ ok: true }>('DELETE', `/exports/${id}`),
    exportFileUrl: (id: string) => `/api/exports/${id}/file`,
  };
}

const CHUNK = 8 * 1024 * 1024;

/** Resumable chunked upload straight from disk (the file is never loaded whole into memory). */
export async function uploadChunks(videoId: string, blob: Blob, onProgress: (sent: number, total: number) => void, signal?: AbortSignal): Promise<void> {
  let offset = 0;
  let retries = 0;
  while (offset < blob.size) {
    if (signal?.aborted) throw new DOMException('Subida cancelada', 'AbortError');
    const chunk = blob.slice(offset, offset + CHUNK);
    try {
      const res = await fetch(`/api/videos/${videoId}/content?offset=${offset}`, {
        method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/octet-stream' }, body: chunk, signal,
      });
      const data = await res.json().catch(() => null);
      if (res.status === 409 && typeof data?.details?.sizeBytes === 'number') { offset = data.details.sizeBytes; continue; } // resume
      if (!res.ok) throw new ApiError(res.status, data?.error ?? 'Error al subir');
      offset = data.sizeBytes;
      retries = 0;
      onProgress(offset, blob.size);
    } catch (e) {
      if ((e as Error).name === 'AbortError' || (e instanceof ApiError && e.status < 500)) throw e;
      if (++retries > 5) throw e;
      await new Promise((r) => setTimeout(r, 1000 * retries));
    }
  }
}

/** Duration of a local file read from its metadata (no upload needed). */
export function readDuration(file: Blob): Promise<number | undefined> {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(file);
    v.preload = 'metadata';
    v.onloadedmetadata = () => { const d = v.duration; URL.revokeObjectURL(url); resolve(Number.isFinite(d) ? Math.round(d * 1000) : undefined); };
    v.onerror = () => { URL.revokeObjectURL(url); resolve(undefined); };
    v.src = url;
  });
}

export function fmtMs(ms: number, withTenths = false): string {
  const neg = ms < 0;
  const t = Math.abs(ms) / 1000;
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60);
  const base = `${h ? `${h}:${String(m).padStart(2, '0')}` : String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return (neg ? '−' : '') + (withTenths ? `${base}.${Math.floor((t % 1) * 10)}` : base);
}
