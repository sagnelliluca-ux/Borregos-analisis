/**
 * FFmpeg integration: probing, remuxing live recordings (so they are seekable) and exporting
 * compilations. FFmpeg is optional: without it the app still plays, syncs, searches and clips;
 * only file export and recording repair need it.
 */
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';

function run(args: string[], onStderr?: (chunk: string) => void): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    const p = spawn(FFMPEG, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let stderr = '';
    p.stderr.on('data', (d) => { const s = String(d); stderr = (stderr + s).slice(-20000); onStderr?.(s); });
    p.on('error', () => resolve({ code: -1, stderr: 'ffmpeg not available' }));
    p.on('close', (code) => resolve({ code: code ?? -1, stderr }));
  });
}

let available: Promise<string | null> | null = null;
/** FFmpeg version string, or null when it is not installed. Cached. */
export function ffmpegVersion(): Promise<string | null> {
  available ??= new Promise<string | null>((resolve) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-version'], { windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.on('error', () => resolve(null));
    p.on('close', (code) => resolve(code === 0 ? (out.match(/ffmpeg version (\S+)/)?.[1] ?? 'unknown') : null));
  });
  return available;
}

export interface Probe { durationMs: number | null; hasVideo: boolean; hasAudio: boolean }
export async function probe(file: string): Promise<Probe> {
  const r = await run(['-hide_banner', '-i', file]);
  const d = r.stderr.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
  return {
    durationMs: d ? Math.round(((+d[1]! * 60 + +d[2]!) * 60 + +d[3]!) * 1000) : null,
    hasVideo: /Stream #\S+.*Video:/.test(r.stderr),
    hasAudio: /Stream #\S+.*Audio:/.test(r.stderr),
  };
}

/** MediaRecorder WebM files have no seek index; a stream copy adds it (seconds, no re-encode). */
export async function remuxRecording(file: string): Promise<boolean> {
  const tmp = `${file}.remux.webm`;
  const r = await run(['-hide_banner', '-y', '-fflags', '+genpts', '-i', file, '-c', 'copy', '-f', 'webm', tmp]);
  if (r.code !== 0) { await fs.rm(tmp, { force: true }); return false; }
  await fs.rename(tmp, file);
  return true;
}

export interface ExportSegment { file: string; startMs: number; endMs: number }

/**
 * Cut each segment and join them into one MP4 (H.264 + AAC, 720p) for coaches' presentations.
 * Segments are re-encoded so cuts are frame-accurate and mixed sources (cameras, formats) join cleanly.
 */
export async function exportCompilation(segments: ExportSegment[], outFile: string, onProgress: (p: number) => void): Promise<void> {
  const work = `${outFile}.parts`;
  await fs.mkdir(work, { recursive: true });
  try {
    const parts: string[] = [];
    for (let i = 0; i < segments.length; i++) {
      const s = segments[i]!;
      const dur = Math.max(0.1, (s.endMs - s.startMs) / 1000);
      const info = await probe(s.file);
      const part = path.join(work, `part${String(i).padStart(4, '0')}.mp4`);
      const audio = info.hasAudio ? '0:a:0' : '1:a:0';
      const r = await run([
        '-hide_banner', '-y', '-ss', (s.startMs / 1000).toFixed(3), '-i', s.file,
        '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
        '-t', dur.toFixed(3), '-map', '0:v:0', '-map', audio,
        '-vf', 'scale=-2:720:flags=bicubic,fps=30,format=yuv420p',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22',
        '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2', '-shortest', '-movflags', '+faststart', part,
      ]);
      if (r.code !== 0) throw new Error(`No se pudo cortar el tramo ${i + 1}: ${r.stderr.split('\n').filter(Boolean).slice(-2).join(' ')}`);
      parts.push(part);
      onProgress((i + 1) / (segments.length + 1));
    }
    const list = path.join(work, 'list.txt');
    await fs.writeFile(list, parts.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'));
    const r = await run(['-hide_banner', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', outFile]);
    if (r.code !== 0) throw new Error(`No se pudo unir la compilación: ${r.stderr.split('\n').filter(Boolean).slice(-2).join(' ')}`);
    onProgress(1);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

/** One export at a time: keeps CPU free for live scouting. */
let chain: Promise<unknown> = Promise.resolve();
export function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const next = chain.then(job, job);
  chain = next.catch(() => undefined);
  return next;
}
