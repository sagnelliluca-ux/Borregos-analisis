"""Videos for training and frame extraction (OpenCV).

Positions come from the decoder's timestamps (CAP_PROP_POS_MSEC), never from frame_index / fps: the app's own
recordings are variable-frame-rate WebM, where the header frame count and fps are not reliable.
"""
from __future__ import annotations

import shutil
from pathlib import Path
from typing import Callable

import cv2
import numpy as np

from .errors import VisionError
from .store import LOCK, Paths, new_id, now_iso, read_json, write_json

THUMB_WIDTH = 320


# ───────────── Videos ─────────────

def probe(path: str | Path) -> dict:
    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise VisionError("video_unreadable", "No se pudo abrir el video.", "Prueba con un MP4 (H.264) o un WebM grabado por la app.")
    fps = cap.get(cv2.CAP_PROP_FPS) or 0.0
    frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    info = {
        "width": int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0),
        "height": int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0),
        "fps": round(fps, 3) if 0 < fps < 1000 else None,
        "durationMs": int(frames / fps * 1000) if fps and 0 < fps < 1000 and frames > 0 else None,
    }
    ok, _ = cap.read()
    cap.release()
    if not ok:
        raise VisionError("video_unreadable", "El video no tiene fotogramas legibles.")
    return info


def list_videos(p: Paths) -> list[dict]:
    vids = read_json(p.videos_index, {}) or {}
    frames = read_json(p.frames_index, {}) or {}
    counts: dict[str, int] = {}
    for f in frames.values():
        counts[f["videoId"]] = counts.get(f["videoId"], 0) + 1
    out = []
    for v in vids.values():
        out.append({**v, "frames": counts.get(v["id"], 0), "available": Path(v["path"]).exists()})
    return sorted(out, key=lambda v: v["createdAt"], reverse=True)


def add_video(p: Paths, src: Path, label: str, *, link: bool, library_id: str | None = None) -> dict:
    """Registers a video. Uploaded files are moved into videos/; Videoteca files are only referenced (link)."""
    info = probe(src)
    vid = new_id("v")
    if link:
        path = Path(src).resolve()
    else:
        path = p.videos / f"{vid}{Path(src).suffix.lower() or '.mp4'}"
        shutil.move(str(src), path)
    rec = {"id": vid, "label": label or Path(src).name, "path": str(path), "linked": link, "libraryId": library_id,
           "createdAt": now_iso(), **info}
    with LOCK:
        vids = read_json(p.videos_index, {}) or {}
        vids[vid] = rec
        write_json(p.videos_index, vids)
    return rec


def get_video(p: Paths, vid: str) -> dict:
    v = (read_json(p.videos_index, {}) or {}).get(vid)
    if not v:
        raise VisionError("not_found", "Ese video ya no existe.", status=404)
    if not Path(v["path"]).exists():
        raise VisionError("video_missing", "No se encuentra el archivo del video.", "Puede que se haya borrado de la Videoteca.", status=410)
    return v


def delete_video(p: Paths, vid: str, *, delete_frames: bool) -> None:
    with LOCK:
        vids = read_json(p.videos_index, {}) or {}
        v = vids.pop(vid, None)
        if not v:
            raise VisionError("not_found", "Ese video ya no existe.", status=404)
        write_json(p.videos_index, vids)
        if not v.get("linked"):
            Path(v["path"]).unlink(missing_ok=True)
        if delete_frames:
            frames = read_json(p.frames_index, {}) or {}
            for fid in [k for k, f in frames.items() if f["videoId"] == vid]:
                _remove_frame_files(p, fid)
                frames.pop(fid)
            write_json(p.frames_index, frames)


# ───────────── Frames ─────────────

def frame_id(video_id: str, ms: int) -> str:
    return f"{video_id}_{max(0, int(ms)):09d}"


def _save_frame(p: Paths, fid: str, img: np.ndarray) -> tuple[int, int]:
    h, w = img.shape[:2]
    cv2.imwrite(str(p.own_images / f"{fid}.jpg"), img, [cv2.IMWRITE_JPEG_QUALITY, 92])
    tw = THUMB_WIDTH
    th = max(1, round(h * tw / w))
    cv2.imwrite(str(p.own_thumbs / f"{fid}.jpg"), cv2.resize(img, (tw, th), interpolation=cv2.INTER_AREA), [cv2.IMWRITE_JPEG_QUALITY, 80])
    return w, h


def _remove_frame_files(p: Paths, fid: str) -> None:
    for d, ext in ((p.own_images, ".jpg"), (p.own_thumbs, ".jpg"), (p.own_labels, ".txt")):
        (d / f"{fid}{ext}").unlink(missing_ok=True)


def extract(p: Paths, video_id: str, *, mode: str = "every", every: int = 30, threshold: float = 12.0,
            min_gap_ms: int = 1000, max_frames: int = 300, start_ms: int = 0, end_ms: int | None = None,
            progress: Callable[[float, str], None] = lambda *_: None,
            cancelled: Callable[[], bool] = lambda: False) -> dict:
    """Extracts frames into datasets/propio. mode='every': one frame every `every` frames.
    mode='scene': a frame whenever the picture changes enough (mean absolute difference of a 64×36 grey copy
    above `threshold`, 0–255 scale) and at least `min_gap_ms` after the previous one."""
    if mode not in ("every", "scene"):
        raise VisionError("bad_request", "Modo de extracción desconocido.")
    every = max(1, int(every))
    v = get_video(p, video_id)
    cap = cv2.VideoCapture(v["path"])
    if not cap.isOpened():
        raise VisionError("video_unreadable", "No se pudo abrir el video.")
    if start_ms > 0:
        cap.set(cv2.CAP_PROP_POS_MSEC, start_ms)
    duration = v.get("durationMs") or 0
    span = max(1, (end_ms or duration or 1) - start_ms)
    with LOCK:
        index = read_json(p.frames_index, {}) or {}
    added: list[str] = []
    skipped = 0
    n = 0
    last_small = None
    last_kept_ms = -10**9
    try:
        while len(added) < max_frames:
            if cancelled():
                break
            if not cap.grab():
                break
            n += 1
            ms = int(cap.get(cv2.CAP_PROP_POS_MSEC) or 0)
            if end_ms is not None and ms > end_ms:
                break
            if mode == "every":
                if (n - 1) % every:
                    continue
                ok, img = cap.retrieve()
                if not ok:
                    continue
            else:
                if (n - 1) % 3:  # compare every 3rd frame: plenty for a fixed camera and 3× faster
                    continue
                ok, img = cap.retrieve()
                if not ok:
                    continue
                small = cv2.resize(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), (64, 36), interpolation=cv2.INTER_AREA).astype(np.int16)
                changed = last_small is None or float(np.mean(np.abs(small - last_small))) >= threshold
                if not changed or ms - last_kept_ms < min_gap_ms:
                    continue
                last_small = small
            fid = frame_id(video_id, ms)
            if fid in index:
                skipped += 1
                continue
            w, h = _save_frame(p, fid, img)
            index[fid] = {"id": fid, "videoId": video_id, "ms": ms, "w": w, "h": h, "status": "new", "boxes": 0,
                          "source": "extract", "createdAt": now_iso(), "updatedAt": now_iso()}
            last_kept_ms = ms
            added.append(fid)
            if len(added) % 5 == 0:
                with LOCK:
                    cur = read_json(p.frames_index, {}) or {}
                    cur.update({k: index[k] for k in added if k not in cur})
                    write_json(p.frames_index, cur)
                progress(min(0.99, max(len(added) / max_frames, (ms - start_ms) / span)), f"{len(added)} fotogramas")
    finally:
        cap.release()
        with LOCK:
            cur = read_json(p.frames_index, {}) or {}
            cur.update({k: index[k] for k in added if k not in cur})
            write_json(p.frames_index, cur)
    return {"added": len(added), "skipped": skipped, "cancelled": cancelled()}


def grab_at(p: Paths, video_id: str, ms: int, *, source: str = "correction") -> dict:
    """One frame at a given position (used to send a badly detected frame to the label editor)."""
    v = get_video(p, video_id)
    cap = cv2.VideoCapture(v["path"])
    cap.set(cv2.CAP_PROP_POS_MSEC, max(0, int(ms)))
    ok, img = cap.read()
    real_ms = int(cap.get(cv2.CAP_PROP_POS_MSEC) or ms)
    cap.release()
    if not ok:
        raise VisionError("bad_position", "No hay fotograma en esa posición del video.")
    fid = frame_id(video_id, real_ms)
    with LOCK:
        index = read_json(p.frames_index, {}) or {}
        if fid not in index:
            w, h = _save_frame(p, fid, img)
            index[fid] = {"id": fid, "videoId": video_id, "ms": real_ms, "w": w, "h": h, "status": "new", "boxes": 0,
                          "source": source, "createdAt": now_iso(), "updatedAt": now_iso()}
            write_json(p.frames_index, index)
        return index[fid]


def list_frames(p: Paths, *, video_id: str | None = None, status: str | None = None) -> list[dict]:
    frames = (read_json(p.frames_index, {}) or {}).values()
    out = [f for f in frames if (not video_id or f["videoId"] == video_id) and (not status or f["status"] == status)]
    return sorted(out, key=lambda f: (f["videoId"], f["ms"]))


def get_frame(p: Paths, fid: str) -> dict:
    f = (read_json(p.frames_index, {}) or {}).get(fid)
    if not f:
        raise VisionError("not_found", "Ese fotograma ya no existe.", status=404)
    return f


def delete_frames(p: Paths, ids: list[str]) -> int:
    with LOCK:
        index = read_json(p.frames_index, {}) or {}
        n = 0
        for fid in ids:
            if index.pop(fid, None):
                _remove_frame_files(p, fid)
                n += 1
        write_json(p.frames_index, index)
    return n
