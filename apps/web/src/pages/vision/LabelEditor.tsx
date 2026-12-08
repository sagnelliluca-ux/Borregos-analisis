import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { errorText } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { CLASS_KEYS, CLASS_LABEL, fmtClock, STATUS_LABEL, visionApi, type Box, type Frame, type FrameStatus } from '../../lib/vision';

type Drag =
  | { kind: 'draw'; x0: number; y0: number; x: number; y: number }
  | { kind: 'move'; i: number; dx: number; dy: number; start: Box }
  | { kind: 'resize'; i: number; corner: 'nw' | 'ne' | 'sw' | 'se'; start: Box }
  | { kind: 'pan'; cx: number; cy: number; px: number; py: number };

const MIN_PX = 3; // smaller drags are clicks, not boxes
const SHORTCUTS: [string, string][] = [
  ['1 · 2 · 3', 'Clase de la próxima caja; si elegiste una caja (clic o Tab), cambia la suya'],
  ['Arrastrar', 'Dibujar una caja (en vacío) · mover (sobre una caja) · ajustar (esquinas)'],
  ['Enter', 'Guardar como revisado y pasar al siguiente'],
  ['→ / D · ← / A', 'Siguiente · anterior (guarda los cambios sin marcar revisado)'],
  ['Supr · X', 'Borrar la caja elegida'],
  ['Tab', 'Elegir la siguiente caja'],
  ['Alt + flechas', 'Mover la caja 1 px (con Mayús, 10 px)'],
  ['Ctrl + Z', 'Deshacer'],
  ['Rueda · + / − · 0', 'Zoom · restablecer'],
  ['Espacio + arrastrar', 'Desplazar la imagen con zoom'],
  ['H', 'Ocultar o mostrar las cajas'],
  ['Esc', 'Soltar la caja elegida'],
];

/** Full-screen box editor for the own training frames (balón, jugador, red), keyboard first. */
export function LabelEditor() {
  const { frameId = '' } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { canEdit } = useAuth();
  const filter = { video: params.get('video') ?? undefined, status: params.get('status') ?? undefined };
  const list = useQuery({ queryKey: ['vision-frames-editor', filter.video ?? '', filter.status ?? ''], queryFn: () => visionApi.frames(filter), staleTime: Infinity });
  // The order is frozen when the editor opens: a frame that stops matching the filter (e.g. now reviewed) keeps its place.
  const [order, setOrder] = useState<string[] | null>(null);
  useEffect(() => { if (!order && list.data) setOrder(list.data.frames.map((f) => f.id)); }, [list.data, order]);
  const ids = order ?? [];
  const pos = ids.indexOf(frameId);

  const [frame, setFrame] = useState<Frame | null>(null);
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [history, setHistory] = useState<Box[][]>([]);
  const [dirty, setDirty] = useState(false);
  const [sel, setSel] = useState<number | null>(null);
  // true when the user chose the box (click, Tab, list); a box just drawn is selected but not chosen.
  const [chosen, setChosen] = useState(false);
  const [cls, setCls] = useState(0);
  const [hide, setHide] = useState(false);
  const [zoom, setZoom] = useState({ s: 1, x: 0, y: 0 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const [space, setSpace] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [stage, setStage] = useState({ w: 800, h: 500 });
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const state = useRef({ frameId, boxes, dirty, frame });
  state.current = { frameId, boxes, dirty, frame };

  // Load the frame.
  useEffect(() => {
    let off = false;
    setErr(null);
    visionApi.frame(frameId).then((r) => {
      if (off) return;
      setFrame(r.frame); setBoxes(r.boxes); setHistory([]); setDirty(false); setSel(null); setZoom({ s: 1, x: 0, y: 0 });
    }, (e) => !off && setErr(errorText(e)));
    return () => { off = true; };
  }, [frameId]);
  // Prefetch the next image.
  useEffect(() => { const n = ids[pos + 1]; if (n) new Image().src = visionApi.imageUrl(n); }, [pos, ids]);
  // Fit the image to the stage.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setStage({ w: e!.contentRect.width, h: e!.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const save = useCallback(async (status: FrameStatus) => {
    const s = state.current;
    if (!s.frame) return true;
    setSaving(true);
    try {
      const r = await visionApi.saveLabels(s.frameId, s.boxes, status);
      setFrame(r.frame); setDirty(false);
      void qc.invalidateQueries({ queryKey: ['vision-frames'] });
      void qc.invalidateQueries({ queryKey: ['vision-status'] });
      return true;
    } catch (e) { setErr(errorText(e)); return false; } finally { setSaving(false); }
  }, [qc]);
  // Leaving with unsaved edits keeps them (without marking the frame reviewed).
  useEffect(() => () => {
    const s = state.current;
    if (s.dirty && s.frame) void visionApi.saveLabels(s.frameId, s.boxes, s.frame.status === 'new' ? (s.boxes.length ? 'prelabeled' : 'new') : s.frame.status);
  }, [frameId]);

  const go = useCallback(async (delta: number, status?: FrameStatus) => {
    const s = state.current;
    if (status) { if (!(await save(status))) return; }
    else if (s.dirty && s.frame) { if (!(await save(s.frame.status === 'new' ? (s.boxes.length ? 'prelabeled' : 'new') : s.frame.status))) return; }
    const next = ids[pos + delta];
    if (next) navigate(`/vision/label/${next}?${params.toString()}`, { replace: true });
    else if (status) navigate(`/vision/training?tab=frames`);
  }, [ids, pos, params, navigate, save]);

  const edit = (next: Box[]) => { setHistory((h) => [...h.slice(-50), boxes]); setBoxes(next); setDirty(true); };
  const undo = () => setHistory((h) => { if (!h.length) return h; setBoxes(h[h.length - 1]!); setDirty(true); setSel(null); return h.slice(0, -1); });

  // Geometry: the image keeps its aspect ratio inside the stage, times the zoom, shifted by the pan.
  const fw = frame?.w ?? 16, fh = frame?.h ?? 9;
  const fit = Math.min(stage.w / fw, stage.h / fh) || 1;
  const dispW = fw * fit * zoom.s, dispH = fh * fit * zoom.s;
  const left = (stage.w - dispW) / 2 + zoom.x, top = (stage.h - dispH) / 2 + zoom.y;
  const toNorm = (e: { clientX: number; clientY: number }) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const pxNorm = MIN_PX / Math.max(1, dispW);

  const zoomAt = (factor: number, cx = stage.w / 2, cy = stage.h / 2) => setZoom((z) => {
    const s = Math.min(12, Math.max(1, z.s * factor));
    if (s === 1) return { s: 1, x: 0, y: 0 };
    // Keep the point under the cursor in place.
    const k = s / z.s;
    const ox = cx - stage.w / 2 - z.x, oy = cy - stage.h / 2 - z.y;
    return { s, x: z.x - ox * (k - 1), y: z.y - oy * (k - 1) };
  });

  // Keyboard.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      const k = e.key;
      if (k === ' ') { setSpace(true); e.preventDefault(); return; }
      if (!canEdit && !['ArrowRight', 'ArrowLeft', 'd', 'a', 'h', 'H'].includes(k)) return;
      if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
      if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 's') { e.preventDefault(); void save('reviewed'); return; }
      if (e.altKey && sel != null && k.startsWith('Arrow')) {
        e.preventDefault();
        const step = (e.shiftKey ? 10 : 1) / fw, stepY = (e.shiftKey ? 10 : 1) / fh;
        const b = boxes[sel]!;
        const nb = { ...b, x: Math.min(1 - b.w, Math.max(0, b.x + (k === 'ArrowRight' ? step : k === 'ArrowLeft' ? -step : 0))), y: Math.min(1 - b.h, Math.max(0, b.y + (k === 'ArrowDown' ? stepY : k === 'ArrowUp' ? -stepY : 0))) };
        edit(boxes.map((x, i) => (i === sel ? nb : x)));
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (k === '1' || k === '2' || k === '3') {
        const c = Number(k) - 1;
        setCls(c);
        if (chosen && sel != null && boxes[sel] && boxes[sel]!.c !== c) edit(boxes.map((b, i) => (i === sel ? { ...b, c } : b)));
      } else if (k === 'Enter') { e.preventDefault(); void go(1, 'reviewed'); }
      else if (k === 'ArrowRight' || k === 'd' || k === 'D') { e.preventDefault(); void go(1); }
      else if (k === 'ArrowLeft' || k === 'a' || k === 'A') { e.preventDefault(); void go(-1); }
      else if ((k === 'Delete' || k === 'Backspace' || k === 'x' || k === 'X') && sel != null) { e.preventDefault(); edit(boxes.filter((_, i) => i !== sel)); setSel(null); }
      else if (k === 'Tab') { e.preventDefault(); if (boxes.length) { setChosen(true); setSel((s) => (s == null ? 0 : (s + (e.shiftKey ? boxes.length - 1 : 1)) % boxes.length)); } }
      else if (k === 'Escape') { setSel(null); setDrag(null); }
      else if (k === 'h' || k === 'H') setHide((v) => !v);
      else if (k === '+' || k === '=') zoomAt(1.4);
      else if (k === '-' || k === '_') zoomAt(1 / 1.4);
      else if (k === '0') setZoom({ s: 1, x: 0, y: 0 });
    };
    const up = (e: KeyboardEvent) => { if (e.key === ' ') setSpace(false); };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }); // re-bound every render: the handlers read the latest state

  // Pointer.
  const onDown = (e: React.PointerEvent, target?: { i: number; corner?: 'nw' | 'ne' | 'sw' | 'se' }) => {
    if (e.button === 1 || space) { setDrag({ kind: 'pan', cx: e.clientX, cy: e.clientY, px: zoom.x, py: zoom.y }); e.preventDefault(); (e.currentTarget as Element).setPointerCapture?.(e.pointerId); return; }
    if (e.button !== 0 || !canEdit) return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    const p = toNorm(e);
    if (target?.corner) { setSel(target.i); setChosen(true); setDrag({ kind: 'resize', i: target.i, corner: target.corner, start: boxes[target.i]! }); return; }
    if (target) { const b = boxes[target.i]!; setSel(target.i); setChosen(true); setDrag({ kind: 'move', i: target.i, dx: p.x - b.x, dy: p.y - b.y, start: b }); return; }
    setSel(null);
    setDrag({ kind: 'draw', x0: p.x, y0: p.y, x: p.x, y: p.y });
  };
  const onMove = (e: React.PointerEvent) => {
    if (!canvasRef.current) return;
    const p = toNorm(e);
    setHover(p);
    if (!drag) return;
    if (drag.kind === 'pan') { setZoom((z) => ({ ...z, x: drag.px + e.clientX - drag.cx, y: drag.py + e.clientY - drag.cy })); return; }
    if (drag.kind === 'draw') { setDrag({ ...drag, x: p.x, y: p.y }); return; }
    const b = drag.start;
    if (drag.kind === 'move') {
      const nb = { ...b, x: Math.min(1 - b.w, Math.max(0, p.x - drag.dx)), y: Math.min(1 - b.h, Math.max(0, p.y - drag.dy)) };
      setBoxes((bs) => bs.map((x, i) => (i === drag.i ? nb : x)));
      return;
    }
    let x1 = b.x, y1 = b.y, x2 = b.x + b.w, y2 = b.y + b.h;
    if (drag.corner.includes('w')) x1 = p.x; else x2 = p.x;
    if (drag.corner.includes('n')) y1 = p.y; else y2 = p.y;
    const nb = { c: b.c, x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
    setBoxes((bs) => bs.map((x, i) => (i === drag.i ? nb : x)));
  };
  const onUp = () => {
    if (!drag) return;
    if (drag.kind === 'draw') {
      const nb = { c: cls, x: Math.min(drag.x0, drag.x), y: Math.min(drag.y0, drag.y), w: Math.abs(drag.x - drag.x0), h: Math.abs(drag.y - drag.y0) };
      if (nb.w >= pxNorm && nb.h >= pxNorm * (dispW / Math.max(1, dispH))) { edit([...boxes, nb]); setSel(boxes.length); setChosen(false); }
    } else if (drag.kind === 'move' || drag.kind === 'resize') {
      const moved = JSON.stringify(boxes[drag.i]) !== JSON.stringify(drag.start);
      if (moved) { setHistory((h) => [...h.slice(-50), boxes.map((x, i) => (i === drag.i ? drag.start : x))]); setDirty(true); }
    }
    setDrag(null);
  };

  const counts = useMemo(() => CLASS_KEYS.map((_, c) => boxes.filter((b) => b.c === c).length), [boxes]);
  const draft = drag?.kind === 'draw' ? { x: Math.min(drag.x0, drag.x), y: Math.min(drag.y0, drag.y), w: Math.abs(drag.x - drag.x0), h: Math.abs(drag.y - drag.y0) } : null;
  const backUrl = `/vision/training?tab=frames`;

  return (
    <div className="le" data-testid="label-editor">
      <div className="le-stage" ref={stageRef} onWheel={(e) => { const r = stageRef.current!.getBoundingClientRect(); zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX - r.left, e.clientY - r.top); }}
        style={{ cursor: space || drag?.kind === 'pan' ? 'grab' : undefined }}>
        {err && <div className="alert alert-error le-err">{err}</div>}
        {frame && (
          <div className="le-canvas" ref={canvasRef} style={{ left, top, width: dispW, height: dispH }}>
            <img src={visionApi.imageUrl(frame.id)} alt="" draggable={false} />
            <svg className="le-svg" viewBox="0 0 1 1" preserveAspectRatio="none" data-testid="le-svg"
              onPointerDown={(e) => onDown(e)} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={() => setHover(null)}
              style={{ cursor: canEdit && !space ? 'crosshair' : undefined }}>
              {hover && !drag && canEdit && <g className="le-guides"><line x1={hover.x} x2={hover.x} y1={0} y2={1} /><line x1={0} x2={1} y1={hover.y} y2={hover.y} /></g>}
              {!hide && boxes.map((b, i) => (
                <g key={i} className={`le-box cls-${CLASS_KEYS[b.c]} ${sel === i ? 'sel' : ''}`}>
                  <rect x={b.x} y={b.y} width={b.w} height={b.h} onPointerDown={(e) => onDown(e, { i })} data-testid="le-box" />
                  {sel === i && canEdit && (['nw', 'ne', 'sw', 'se'] as const).map((c) => (
                    <rect key={c} className="le-handle" x={(c.includes('w') ? b.x : b.x + b.w) - 5 / dispW} y={(c.includes('n') ? b.y : b.y + b.h) - 5 / dispH}
                      width={10 / dispW} height={10 / dispH} onPointerDown={(e) => onDown(e, { i, corner: c })} />
                  ))}
                </g>
              ))}
              {draft && <rect className={`le-draft cls-${CLASS_KEYS[cls]}`} x={draft.x} y={draft.y} width={draft.w} height={draft.h} />}
            </svg>
            {!hide && boxes.map((b, i) => (
              <span key={i} className={`le-tag cls-${CLASS_KEYS[b.c]}`} style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%` }}>{CLASS_LABEL[CLASS_KEYS[b.c]!]}</span>
            ))}
          </div>
        )}
        {zoom.s > 1 && <div className="le-zoom badge">{Math.round(zoom.s * 100)} % · 0 para restablecer</div>}
      </div>

      <aside className="le-side">
        <div className="le-side-head">
          <Link to={backUrl} className="btn btn-sm btn-ghost">← Fotogramas</Link>
          <div className="spacer" />
          <span className="num faint" data-testid="le-pos">{pos >= 0 ? `${pos + 1} / ${ids.length}` : ''}</span>
        </div>
        {frame && <div className="le-info">
          <span className="num">{fmtClock(frame.ms)}</span>
          <span className={`badge ${frame.status === 'reviewed' ? 'badge-success' : frame.status === 'prelabeled' ? 'badge-accent' : ''}`} data-testid="le-status">{STATUS_LABEL[frame.status]}</span>
          {frame.prelabelModel && frame.status !== 'reviewed' && <span className="faint">propuesta de {frame.prelabelModel === 'tobio' ? 'Tobio' : frame.prelabelModel}</span>}
          {dirty && <span className="badge badge-warning">Sin guardar</span>}
        </div>}
        <div className="le-classes" role="radiogroup" aria-label="Clase de la caja nueva">
          {CLASS_KEYS.map((k, c) => (
            <button key={k} role="radio" aria-checked={cls === c} className={`le-class cls-${k} ${cls === c ? 'on' : ''}`} disabled={!canEdit}
              onClick={() => { setCls(c); if (chosen && sel != null && boxes[sel] && boxes[sel]!.c !== c) edit(boxes.map((b, i) => (i === sel ? { ...b, c } : b))); }}>
              <i /> <span>{CLASS_LABEL[k]}</span> <span className="num faint">{counts[c]}</span> <kbd>{c + 1}</kbd>
            </button>
          ))}
        </div>
        <div className="le-boxes">
          {!boxes.length ? <div className="faint">Sin cajas. Arrastra sobre la imagen para dibujar una; si no hay nada que marcar, Enter la guarda como revisada y vacía.</div>
            : boxes.map((b, i) => (
              <button key={i} className={`le-boxrow ${sel === i ? 'on' : ''}`} onClick={() => { setSel(i); setChosen(true); }}>
                <i className={`cls-${CLASS_KEYS[b.c]}`} /> {CLASS_LABEL[CLASS_KEYS[b.c]!]}
                <span className="num faint">{Math.round(b.w * fw)}×{Math.round(b.h * fh)} px</span>
                {canEdit && <span className="le-del" role="button" aria-label="Borrar caja" onClick={(e) => { e.stopPropagation(); edit(boxes.filter((_, j) => j !== i)); setSel(null); }}>✕</span>}
              </button>
            ))}
        </div>
        {canEdit && <div className="le-actions">
          <button className="btn btn-primary" disabled={saving || !frame} onClick={() => go(1, 'reviewed')} data-testid="le-save-next">Revisado y siguiente <kbd>Enter</kbd></button>
          <div className="row-wrap">
            <button className="btn btn-sm" disabled={pos <= 0} onClick={() => go(-1)}>← Anterior</button>
            <button className="btn btn-sm" disabled={pos < 0 || pos >= ids.length - 1} onClick={() => go(1)}>Siguiente →</button>
            <button className="btn btn-sm btn-ghost" disabled={!history.length} onClick={undo}>Deshacer</button>
          </div>
        </div>}
        <details className="le-help" open>
          <summary>Atajos de teclado</summary>
          <dl>{SHORTCUTS.map(([k, v]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}</dl>
        </details>
      </aside>
    </div>
  );
}
