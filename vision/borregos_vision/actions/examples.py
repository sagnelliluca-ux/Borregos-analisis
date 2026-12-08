"""Action examples labelled on your own Videoteca videos.

One example = one player doing one action at one moment of a video: the box of the player, the action, the full
frame (acciones/fotogramas/<video>_<ms>.jpg) and an enlarged crop of the player (acciones/ejemplos/<id>.jpg, with
room above the head for sets, attacks and blocks). The crop is what the pose model reads.

Videos you reserve for validation («Reservado para validación») never give pose prototypes: their examples are the
hand-labelled validation set, the metric that counts. On those videos label every action visible in the frame.
"""
from __future__ import annotations

import sqlite3
from pathlib import Path

import cv2
import numpy as np

from .. import ACTION_CLASSES, ACTION_LABELS
from ..errors import VisionError
from ..pipeline import results
from ..store import LOCK, Paths, new_id, now_iso, read_json, write_json

MIN_EXAMPLES = 5
GOOD_EXAMPLES = 10


def _index(p: Paths) -> dict:
    return read_json(p.examples_index, {}) or {}


def _save(p: Paths, idx: dict) -> None:
    write_json(p.examples_index, idx)


def validation_videos(p: Paths) -> list[str]:
    return list((read_json(p.validation_file, {}) or {}).get("videos") or [])


def set_validation(p: Paths, vid: str, reserved: bool) -> list[str]:
    with LOCK:
        v = [x for x in validation_videos(p) if x != vid] + ([vid] if reserved else [])
        write_json(p.validation_file, {"videos": v, "updatedAt": now_iso()})
        return v


def crop_box(box: list[float], w: int, h: int) -> tuple[int, int, int, int]:
    """Player box (normalised x1, y1, x2, y2) → pixel crop with room for the arms above the head."""
    x1, y1, x2, y2 = box[0] * w, box[1] * h, box[2] * w, box[3] * h
    bw, bh = max(4.0, x2 - x1), max(4.0, y2 - y1)
    cx1, cx2 = x1 - 0.30 * bw, x2 + 0.30 * bw
    cy1, cy2 = y1 - 0.40 * bh, y2 + 0.08 * bh
    # Never smaller than 64 px: tiny far-side players are upscaled by the pose model, not cropped to nothing.
    if cx2 - cx1 < 64:
        c = (cx1 + cx2) / 2
        cx1, cx2 = c - 32, c + 32
    if cy2 - cy1 < 64:
        c = (cy1 + cy2) / 2
        cy1, cy2 = c - 32, c + 32
    return max(0, int(cx1)), max(0, int(cy1)), min(w, int(round(cx2))), min(h, int(round(cy2)))


def frame_at(videos_dir: Path, vid: str, ms: int) -> tuple[np.ndarray, int | None, int]:
    """The frame shown at `ms`: by its index in the analysis (the same frame the overlay draws) when there is one."""
    path = results.video_file(videos_dir, vid)
    vdir = results.vision_dir(videos_dir, vid)
    index, at = None, int(ms)
    db = vdir / "detections.sqlite"
    if db.exists():
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        try:
            row = con.execute("SELECT frame, ms FROM frames ORDER BY ABS(ms - ?) LIMIT 1", (int(ms),)).fetchone()
        finally:
            con.close()
        if row and abs(row[1] - ms) <= 80:
            index, at = int(row[0]), int(row[1])
    cap = cv2.VideoCapture(str(path))
    try:
        if index is not None:
            cap.set(cv2.CAP_PROP_POS_FRAMES, index)
        else:
            cap.set(cv2.CAP_PROP_POS_MSEC, max(0, int(ms)))
        ok, img = cap.read()
    finally:
        cap.release()
    if not ok or img is None:
        raise VisionError("bad_position", "No hay fotograma en esa posición del video.")
    return img, index, at


def create(p: Paths, videos_dir: Path, vid: str, ms: int, box: list[float], action: str, track: int | None = None) -> dict:
    if action not in ACTION_CLASSES:
        raise VisionError("bad_param", "Acción desconocida.")
    if len(box) != 4 or not all(isinstance(v, (int, float)) for v in box):
        raise VisionError("bad_param", "La caja del jugador no es válida.")
    x1, y1, x2, y2 = (min(1.0, max(0.0, float(v))) for v in box)
    if x2 - x1 < 0.003 or y2 - y1 < 0.005:
        raise VisionError("bad_param", "La caja del jugador es demasiado pequeña.")
    img, index, at = frame_at(videos_dir, vid, ms)
    h, w = img.shape[:2]
    eid = new_id("e")
    p.examples_frames.mkdir(parents=True, exist_ok=True)
    p.examples_dir.mkdir(parents=True, exist_ok=True)
    frame_name = f"{vid}_{at}.jpg"
    if not (p.examples_frames / frame_name).exists():
        cv2.imwrite(str(p.examples_frames / frame_name), img, [cv2.IMWRITE_JPEG_QUALITY, 92])
    cx1, cy1, cx2, cy2 = crop_box([x1, y1, x2, y2], w, h)
    cv2.imwrite(str(p.examples_dir / f"{eid}.jpg"), img[cy1:cy2, cx1:cx2], [cv2.IMWRITE_JPEG_QUALITY, 92])
    ex = {"id": eid, "videoId": vid, "ms": at, "frame": index, "w": w, "h": h, "box": [round(v, 5) for v in (x1, y1, x2, y2)],
          "crop": [cx1, cy1, cx2, cy2], "action": action, "track": track, "frameImage": frame_name,
          "keypoints": None, "poseSha": None, "createdAt": now_iso(), "updatedAt": now_iso()}
    with LOCK:
        idx = _index(p)
        idx[eid] = ex
        _save(p, idx)
    return decorate(p, ex)


def decorate(p: Paths, ex: dict, val: set[str] | None = None) -> dict:
    val = set(validation_videos(p)) if val is None else val
    return {**ex, "label": ACTION_LABELS[ex["action"]], "validation": ex["videoId"] in val, "hasPose": bool(ex.get("keypoints"))}


def list_examples(p: Paths, video: str | None = None) -> list[dict]:
    val = set(validation_videos(p))
    out = [decorate(p, e, val) for e in _index(p).values() if not video or e["videoId"] == video]
    return sorted(out, key=lambda e: (e["videoId"], e["ms"]))


def get(p: Paths, eid: str) -> dict:
    e = _index(p).get(eid)
    if not e:
        raise VisionError("not_found", "Ese ejemplo ya no existe.", status=404)
    return e


def update(p: Paths, eid: str, action: str) -> dict:
    if action not in ACTION_CLASSES:
        raise VisionError("bad_param", "Acción desconocida.")
    with LOCK:
        idx = _index(p)
        if eid not in idx:
            raise VisionError("not_found", "Ese ejemplo ya no existe.", status=404)
        idx[eid] = {**idx[eid], "action": action, "updatedAt": now_iso()}
        _save(p, idx)
        return decorate(p, idx[eid])


def delete(p: Paths, eid: str) -> None:
    with LOCK:
        idx = _index(p)
        e = idx.pop(eid, None)
        if not e:
            raise VisionError("not_found", "Ese ejemplo ya no existe.", status=404)
        _save(p, idx)
        (p.examples_dir / f"{eid}.jpg").unlink(missing_ok=True)
        if not any(x.get("frameImage") == e.get("frameImage") for x in idx.values()):
            (p.examples_frames / e["frameImage"]).unlink(missing_ok=True)


def prune_deleted_videos(p: Paths, videos_dir: Path | None) -> int:
    """Examples of a Videoteca video that was deleted go with it (like its .vision folder)."""
    if not videos_dir:
        return 0
    idx = _index(p)
    gone = [eid for eid, e in idx.items() if not (videos_dir / f"{e['videoId']}.bin").exists()]
    for eid in gone:
        delete(p, eid)
    if gone:
        with LOCK:
            vids = {e["videoId"] for e in _index(p).values()}
            keep = [v for v in validation_videos(p) if (videos_dir / f"{v}.bin").exists() or v in vids]
            write_json(p.validation_file, {"videos": keep, "updatedAt": now_iso()})
    return len(gone)


def set_keypoints(p: Paths, updates: dict[str, tuple[list | None, str]]) -> None:
    with LOCK:
        idx = _index(p)
        for eid, (kp, sha) in updates.items():
            if eid in idx:
                idx[eid] = {**idx[eid], "keypoints": kp, "poseSha": sha}
        _save(p, idx)


def counts(p: Paths) -> dict:
    """How many examples per action: prototypes (videos not reserved), with pose, and validation."""
    val = set(validation_videos(p))
    per = {c: {"label": ACTION_LABELS[c], "prototypes": 0, "withPose": 0, "validation": 0} for c in ACTION_CLASSES}
    for e in _index(p).values():
        c = per[e["action"]]
        if e["videoId"] in val:
            c["validation"] += 1
        else:
            c["prototypes"] += 1
            c["withPose"] += 1 if e.get("keypoints") else 0
    ready = all(v["withPose"] >= MIN_EXAMPLES for v in per.values())
    return {"perAction": per, "min": MIN_EXAMPLES, "good": GOOD_EXAMPLES, "readyForPose": ready, "validationVideos": sorted(val),
            "validationFrames": len({e["frameImage"] for e in _index(p).values() if e["videoId"] in val})}


def prototypes(p: Paths, pose_sha: str) -> list[dict]:
    """Examples usable as pose prototypes: not from a validation video, keypoints from this pose model."""
    val = set(validation_videos(p))
    return [e for e in _index(p).values() if e["videoId"] not in val and e.get("keypoints") and e.get("poseSha") == pose_sha]


def validation_examples(p: Paths) -> list[dict]:
    val = set(validation_videos(p))
    return [e for e in _index(p).values() if e["videoId"] in val]


def missing_pose(p: Paths, pose_sha: str) -> list[dict]:
    """Examples not yet read by this pose model (one where it found nobody keeps keypoints [] and is not retried)."""
    return [e for e in _index(p).values() if e.get("poseSha") != pose_sha]
