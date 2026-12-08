"""Bounding boxes of the own frames, stored as standard YOLO label files.

API boxes: {"c": class index, "x", "y", "w", "h"} normalized 0..1, (x, y) = top-left corner.
On disk (YOLO): "c cx cy w h" normalized, one line per box; an empty file = reviewed frame with nothing in it.
"""
from __future__ import annotations

from pathlib import Path

from . import CLASSES
from .errors import VisionError
from .store import LOCK, Paths, now_iso, read_json, write_json

STATUSES = ("new", "prelabeled", "reviewed")


def _clamp(v: float) -> float:
    return min(1.0, max(0.0, float(v)))


def clean_boxes(boxes: list[dict]) -> list[dict]:
    out = []
    for b in boxes or []:
        try:
            c = int(b["c"])
            x, y = _clamp(b["x"]), _clamp(b["y"])
            w, h = _clamp(b["w"]), _clamp(b["h"])
        except (KeyError, TypeError, ValueError):
            raise VisionError("bad_box", "Hay una caja con datos inválidos.")
        if not 0 <= c < len(CLASSES):
            raise VisionError("bad_box", "Hay una caja con una clase desconocida.")
        w, h = min(w, 1 - x), min(h, 1 - y)
        if w <= 0.0005 or h <= 0.0005:
            continue  # a click without dragging
        out.append({"c": c, "x": round(x, 6), "y": round(y, 6), "w": round(w, 6), "h": round(h, 6)})
    return out


def read_label_file(path: Path) -> list[dict]:
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return []
    out = []
    for line in text.splitlines():
        parts = line.split()
        if len(parts) < 5:
            continue
        c, cx, cy, w, h = int(float(parts[0])), *map(float, parts[1:5])
        out.append({"c": c, "x": cx - w / 2, "y": cy - h / 2, "w": w, "h": h})
    return out


def write_label_file(path: Path, boxes: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    lines = [f"{b['c']} {b['x'] + b['w'] / 2:.6f} {b['y'] + b['h'] / 2:.6f} {b['w']:.6f} {b['h']:.6f}" for b in boxes]
    path.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")


def get_labels(p: Paths, fid: str) -> list[dict]:
    return read_label_file(p.own_labels / f"{fid}.txt")


def set_labels(p: Paths, fid: str, boxes: list[dict], *, status: str, prelabel_model: str | None = None) -> dict:
    if status not in STATUSES:
        raise VisionError("bad_request", "Estado de etiquetado desconocido.")
    boxes = clean_boxes(boxes)
    with LOCK:
        index = read_json(p.frames_index, {}) or {}
        f = index.get(fid)
        if not f:
            raise VisionError("not_found", "Ese fotograma ya no existe.", status=404)
        if status == "new":
            (p.own_labels / f"{fid}.txt").unlink(missing_ok=True)
        else:
            write_label_file(p.own_labels / f"{fid}.txt", boxes)
        f.update({"status": status, "boxes": len(boxes) if status != "new" else 0, "updatedAt": now_iso()})
        if prelabel_model:
            f["prelabelModel"] = prelabel_model
        index[fid] = f
        write_json(p.frames_index, index)
        return f


def summary(p: Paths) -> dict:
    frames = (read_json(p.frames_index, {}) or {}).values()
    by = {s: 0 for s in STATUSES}
    for f in frames:
        by[f["status"]] = by.get(f["status"], 0) + 1
    return {"total": sum(by.values()), **by}
