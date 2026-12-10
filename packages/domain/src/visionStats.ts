/**
 * Provisional statistics of one video, from its decoded action chain (vision.ts) — phase B.
 *
 * Nothing here is written to a match. A number counts only actions that are either automatic (sure enough by the
 * rules of vision.ts) or reviewed by you (confirmed or corrected); pending actions are kept apart, next to it, until
 * you review them. Contacts during «sin juego» and discarded candidates never count. Every number keeps the actions
 * it is made of, so each one can be traced to its clips on the video.
 *
 * Sides are the camera's («cerca» / «lejos»): which team is on which side, set by set, is decided when the actions
 * are accepted into a match (phase C). Players are not identified yet.
 */
import type { ConfidenceLevel, CourtSide, DecodedAction, DecodedChain, VisionChain, VisionSkill } from './vision.js';
import { decodeChain, VISION_SKILL_LABEL } from './vision.js';

export type StatSide = CourtSide | 'unknown';
export const STAT_SIDES: StatSide[] = ['near', 'far', 'unknown'];
export const STAT_SIDE_LABEL: Record<StatSide, string> = { near: 'Lado cercano', far: 'Lado lejano', unknown: 'Sin lado' };
/** In rally order. */
export const STAT_SKILLS: VisionSkill[] = ['serve', 'reception', 'set', 'attack', 'block', 'dig'];
/** A clip around an action: from 2 s before (the build-up) to 1.5 s after. */
export const CLIP_BEFORE_MS = 2000;
export const CLIP_AFTER_MS = 1500;

export interface StatCell { counted: DecodedAction[]; pending: DecodedAction[] }
export interface StatRally {
  index: number; startMs: number; endMs: number; durationS: number | null;
  /** Side of the serve that opened it (the first serve that counts), null when none counts. */
  serveSide: CourtSide | null; serviceSeen: boolean; counted: number; pending: number;
}
export interface ProvisionalStats {
  /** skill × side → the actions behind the number. */
  cells: Record<VisionSkill, Record<StatSide, StatCell>>;
  bySkill: Record<VisionSkill, StatCell>;
  bySide: Record<StatSide, StatCell>;
  totals: { counted: number; pending: number; auto: number; reviewed: number; outOfPlay: number; discarded: number };
  /** Confidence of the automatic actions that count (reviewed ones are yours: always sure). */
  levels: Record<ConfidenceLevel, number>;
  rallies: {
    /** true: rallies are the game state's (saque → sin juego); false: from the ball contacts (no game state). */
    fromGameState: boolean; count: number; withServe: number; meanS: number | null; longestS: number | null;
    serveSide: Record<StatSide, number>; items: StatRally[];
  };
  /** What these numbers cannot say, in words. */
  caveats: string[];
}

const cell = (): StatCell => ({ counted: [], pending: [] });
const sideOf = (a: DecodedAction): StatSide => a.side ?? 'unknown';
const counts = (a: DecodedAction) => a.status !== 'pendiente';

export function provisionalStats(chain: VisionChain, decoded: DecodedChain = decodeChain(chain)): ProvisionalStats {
  const cells = Object.fromEntries(STAT_SKILLS.map((k) => [k, Object.fromEntries(STAT_SIDES.map((s) => [s, cell()]))])) as ProvisionalStats['cells'];
  const bySkill = Object.fromEntries(STAT_SKILLS.map((k) => [k, cell()])) as ProvisionalStats['bySkill'];
  const bySide = Object.fromEntries(STAT_SIDES.map((s) => [s, cell()])) as ProvisionalStats['bySide'];
  const levels: Record<ConfidenceLevel, number> = { alta: 0, media: 0, baja: 0 };
  for (const a of decoded.actions) {
    const where = counts(a) ? 'counted' : 'pending';
    cells[a.skill][sideOf(a)][where].push(a);
    bySkill[a.skill][where].push(a);
    bySide[sideOf(a)][where].push(a);
    if (a.status === 'auto') levels[a.level]++;
  }
  const fromGameState = !!chain.engine.gameState && (chain.rallies?.length ?? 0) > 0;
  const real = (chain.rallies?.length ?? 0) > 0;
  const items: StatRally[] = real ? decoded.rallies.map((r) => {
    const serve = r.actions.find((a) => a.skill === 'serve' && counts(a));
    return {
      index: r.index, startMs: r.startMs, endMs: r.endMs, durationS: r.endMs > r.startMs ? Math.round((r.endMs - r.startMs) / 100) / 10 : null,
      serveSide: serve?.side ?? null, serviceSeen: r.serviceMs != null, counted: r.actions.filter(counts).length,
      pending: r.actions.filter((a) => !counts(a)).length,
    };
  }) : [];
  const durs = items.map((r) => r.durationS).filter((d): d is number => d != null);
  const serveSide: Record<StatSide, number> = { near: 0, far: 0, unknown: 0 };
  for (const r of items) serveSide[r.serveSide ?? 'unknown']++;
  const reviewed = decoded.summary.confirmed + decoded.summary.corrected;

  const caveats = ['Provisional: no está en el partido. Cuentan las acciones automáticas y las que revisaste; las pendientes van aparte hasta que las revises.'];
  if (!chain.engine.gameState) caveats.push('Sin estado de juego: los rallies salen de los contactos con el balón.');
  if (chain.engine.digCovered === false) caveats.push('Defensas: el modelo no tiene esa clase, así que ninguna cuenta hasta que la confirmes.');
  if ((chain.reliability.unvalidated ?? 1) < 1 && chain.reliability.source !== 'mis-videos') caveats.push('Modelo sin validar en tus videos: sus puntuaciones cuentan ×0,8 (más pendientes).');
  const noSide = decoded.actions.filter((x) => x.side == null).length;
  if (noSide) caveats.push(`${noSide} de ${decoded.actions.length} acciones sin lado: el lado sale de dónde pisa el jugador, así que hace falta calibrar la cancha${chain.calibrated ? ' (si calibraste después de analizar, reanaliza el video)' : ''}.`);
  if (chain.view === 'lateral') caveats.push('Cámara lateral: confianzas más bajas.');
  caveats.push('Los lados son los de la cámara; qué equipo está en cada lado se decide al aceptar en el partido. Los jugadores salen de «Jugadores» cuando confirmas quién es cada uno.');

  return {
    cells, bySkill, bySide, levels,
    totals: { counted: decoded.actions.filter(counts).length, pending: decoded.summary.pending, auto: decoded.summary.auto, reviewed,
      outOfPlay: decoded.summary.outOfPlay, discarded: decoded.summary.discarded },
    rallies: {
      fromGameState, count: items.length, withServe: items.filter((r) => r.serveSide != null).length,
      meanS: durs.length ? Math.round((durs.reduce((x, y) => x + y, 0) / durs.length) * 10) / 10 : null,
      longestS: durs.length ? Math.max(...durs) : null, serveSide, items,
    },
    caveats,
  };
}

/** The clip of an action on its video. */
export function clipOf(a: Pick<DecodedAction, 'ms'>): { startMs: number; endMs: number } {
  return { startMs: Math.max(0, a.ms - CLIP_BEFORE_MS), endMs: a.ms + CLIP_AFTER_MS };
}

const STATUS_TEXT: Record<DecodedAction['status'], string> = { auto: 'automática', pendiente: 'pendiente', confirmada: 'confirmada', corregida: 'corregida' };
const clock = (ms: number) => `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(1).padStart(4, '0')}`;
const csvCell = (v: string | number | null) => {
  const s = v == null ? '' : String(v);
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Every action of the video, one per row (for a spreadsheet; «;» separated, as Excel in Spanish expects). */
export function provisionalCsv(decoded: DecodedChain): string {
  const head = ['tiempo', 'ms', 'rally', 'accion', 'lado', 'estado', 'cuenta', 'confianza_pct', 'seguimiento_jugador', 'clip_inicio_ms', 'clip_fin_ms', 'motivos'];
  const rows = decoded.actions.map((a) => {
    const c = clipOf(a);
    return [clock(a.ms), a.ms, a.rally + 1, VISION_SKILL_LABEL[a.skill], STAT_SIDE_LABEL[sideOf(a)], STATUS_TEXT[a.status], counts(a) ? 'sí' : 'no',
      Math.round(a.conf * 100), a.track, c.startMs, c.endMs, a.reasons.join(' · ')];
  });
  return [head, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n';
}
