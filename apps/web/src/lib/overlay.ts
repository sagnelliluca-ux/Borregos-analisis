import type { MatchState } from '@volleyscope/domain';
import type { Bootstrap } from './live/useLiveMatch';
import type { StreamOverlayPrefs } from './live/sync';

export interface ScoreData {
  home: { short: string; color: string; sets: number; points: number };
  away: { short: string; color: string; sets: number; points: number };
  setNumber: number | null;
  serving: 'H' | 'A' | null;
  finished: boolean;
}

export function scoreData(boot: Bootstrap, state: MatchState): ScoreData {
  const set = state.sets[state.sets.length - 1];
  const live = !!set && set.winner == null;
  return {
    home: { short: boot.match.homeShort, color: boot.match.homeColor, sets: state.setsWon.H, points: live ? set!.score.H : 0 },
    away: { short: boot.match.awayShort, color: boot.match.awayColor, sets: state.setsWon.A, points: live ? set!.score.A : 0 },
    setNumber: set ? (live ? set.number : null) : null,
    serving: live ? set!.servingSide : null,
    finished: state.phase === 'finished',
  };
}

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

const FONT = '"Inter", "SF Pro Display", "Segoe UI", system-ui, -apple-system, Arial, sans-serif';

/**
 * TV-style score bug on a transparent canvas of the stream's size (team colour, code, sets, points,
 * serving dot, set number / title). Same drawing for the live stream, OBS and the preview.
 */
export function drawScoreboard(ctx: CanvasRenderingContext2D, W: number, H: number, d: ScoreData, p: StreamOverlayPrefs) {
  ctx.clearRect(0, 0, W, H);
  if (!p.show) return;
  const s = Math.min(W, H) / 720;
  const rowH = 46 * s, headH = 30 * s, pad = 12 * s;
  const ptsW = 62 * s, setsW = p.sets ? 40 * s : 0;
  ctx.font = `800 ${26 * s}px ${FONT}`;
  const nameW = Math.max(ctx.measureText(d.home.short).width, ctx.measureText(d.away.short).width, 70 * s);
  const w = 10 * s + pad + nameW + pad + (p.serve ? 16 * s : 0) + setsW + ptsW;
  const head = p.title || d.setNumber || d.finished;
  const h = (head ? headH : 0) + rowH * 2;
  const m = 28 * s;
  const x = p.position === 'tl' || p.position === 'bl' ? m : W - m - w;
  const y = p.position === 'tl' || p.position === 'tr' ? m : H - m - h;

  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.35)'; ctx.shadowBlur = 18 * s; ctx.shadowOffsetY = 4 * s;
  rr(ctx, x, y, w, h, 10 * s); ctx.fillStyle = 'rgba(11,18,32,0.9)'; ctx.fill();
  ctx.restore();
  ctx.save();
  rr(ctx, x, y, w, h, 10 * s); ctx.clip();

  let yy = y;
  if (head) {
    ctx.fillStyle = '#1d4ed8'; ctx.fillRect(x, y, w, headH);
    ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle';
    ctx.font = `700 ${15 * s}px ${FONT}`;
    const right = d.finished ? 'FINAL' : d.setNumber ? `SET ${d.setNumber}` : '';
    const rw = right ? ctx.measureText(right).width : 0;
    if (right) ctx.fillText(right, x + w - pad - rw, y + headH / 2 + 1 * s);
    if (p.title) {
      ctx.font = `600 ${14 * s}px ${FONT}`;
      let t = p.title;
      while (t.length > 1 && ctx.measureText(t).width > w - pad * 3 - rw) t = t.slice(0, -1);
      ctx.fillText(t === p.title ? t : `${t}…`, x + pad, y + headH / 2 + 1 * s);
    }
    yy += headH;
  }
  (['H', 'A'] as const).forEach((side, i) => {
    const t = side === 'H' ? d.home : d.away;
    const ry = yy + i * rowH;
    if (i === 1) { ctx.fillStyle = 'rgba(255,255,255,0.08)'; ctx.fillRect(x, ry, w, 1 * s); }
    ctx.fillStyle = t.color || '#888'; ctx.fillRect(x, ry, 10 * s, rowH);
    ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle';
    ctx.font = `800 ${26 * s}px ${FONT}`;
    ctx.fillText(t.short, x + 10 * s + pad, ry + rowH / 2 + 1 * s);
    let cx = x + 10 * s + pad + nameW + pad;
    if (p.serve) {
      if (d.serving === side) { ctx.fillStyle = '#facc15'; ctx.beginPath(); ctx.arc(cx + 6 * s, ry + rowH / 2, 5 * s, 0, Math.PI * 2); ctx.fill(); }
      cx += 16 * s;
    }
    if (p.sets) {
      ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.fillRect(cx, ry, setsW, rowH);
      ctx.fillStyle = '#e5e7eb'; ctx.font = `700 ${22 * s}px ${FONT}`;
      const st = String(t.sets); ctx.fillText(st, cx + setsW / 2 - ctx.measureText(st).width / 2, ry + rowH / 2 + 1 * s);
      cx += setsW;
    }
    ctx.fillStyle = '#ffffff'; ctx.fillRect(cx, ry, ptsW, rowH);
    ctx.fillStyle = '#0b1220'; ctx.font = `800 ${28 * s}px ${FONT}`;
    const pt = String(t.points); ctx.fillText(pt, cx + ptsW / 2 - ctx.measureText(pt).width / 2, ry + rowH / 2 + 1 * s);
  });
  ctx.restore();
}

/** The overlay as a transparent PNG (base64, no data: prefix) at the stream's resolution. */
export function overlayPng(W: number, H: number, d: ScoreData, p: StreamOverlayPrefs): string {
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  drawScoreboard(c.getContext('2d')!, W, H, d, p);
  return c.toDataURL('image/png').split(',')[1]!;
}

export const streamSize = (format: 'landscape' | 'portrait', quality: '720p' | '1080p'): [number, number] => {
  const big = quality === '1080p';
  return format === 'portrait' ? (big ? [1080, 1920] : [720, 1280]) : (big ? [1920, 1080] : [1280, 720]);
};
