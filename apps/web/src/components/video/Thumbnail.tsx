import { useEffect, useRef, useState } from 'react';

/**
 * Frame thumbnails captured in the browser from the streamed video (no server work, no extra files).
 * One hidden decoder per video works through a queue; results are cached for the session.
 */
const cache = new Map<string, string>();
const queues = new Map<string, { el: HTMLVideoElement; jobs: { ms: number; key: string; done: (u: string | null) => void }[]; busy: boolean }>();

function capture(src: string, videoId: string, ms: number): Promise<string | null> {
  const key = `${videoId}:${Math.round(ms / 250)}`;
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve) => {
    let q = queues.get(videoId);
    if (!q) {
      const el = document.createElement('video');
      el.muted = true; el.preload = 'auto'; el.crossOrigin = 'use-credentials'; el.src = src;
      q = { el, jobs: [], busy: false };
      queues.set(videoId, q);
    }
    q.jobs.push({ ms, key, done: resolve });
    void pump(q);
  });
}

async function pump(q: { el: HTMLVideoElement; jobs: { ms: number; key: string; done: (u: string | null) => void }[]; busy: boolean }) {
  if (q.busy) return;
  q.busy = true;
  while (q.jobs.length) {
    const job = q.jobs.shift()!;
    const url = await new Promise<string | null>((resolve) => {
      const el = q.el;
      const fail = setTimeout(() => resolve(null), 6000);
      const onSeeked = () => {
        clearTimeout(fail);
        try {
          const c = document.createElement('canvas');
          c.width = 160; c.height = 90;
          c.getContext('2d')!.drawImage(el, 0, 0, 160, 90);
          resolve(c.toDataURL('image/jpeg', 0.7));
        } catch { resolve(null); }
      };
      el.addEventListener('seeked', onSeeked, { once: true });
      const go = () => { el.currentTime = job.ms / 1000; };
      if (el.readyState >= 1) go(); else el.addEventListener('loadedmetadata', go, { once: true });
    });
    if (url) cache.set(job.key, url);
    job.done(url);
  }
  q.busy = false;
}

export function Thumbnail({ src, videoId, ms }: { src: string; videoId: string; ms: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(() => cache.get(`${videoId}:${Math.round(ms / 250)}`) ?? null);
  useEffect(() => {
    if (url) return;
    const el = ref.current;
    if (!el) return;
    let alive = true;
    // Only visible rows decode a frame.
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        io.disconnect();
        void capture(src, videoId, ms).then((u) => { if (alive) setUrl(u); });
      }
    }, { rootMargin: '200px' });
    io.observe(el);
    return () => { alive = false; io.disconnect(); };
  }, [src, videoId, ms, url]);
  return <div ref={ref} className="thumb">{url ? <img src={url} alt="" /> : <span className="skeleton" />}</div>;
}
