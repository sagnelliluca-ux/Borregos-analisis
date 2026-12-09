"""The action detector over a video, with its boxes tied to the player tracks of the analysis.

Two ways to run it:
- over the whole video, sampled (default 10 times a second): the «Detector» engine, which needs no ball;
- only in short windows around ball-contact candidates: the «Combinado» engine (much cheaper, and the way the live
  mode will run it), with one or several detectors giving their opinion on each contact; a light sweep of the rest
  of the video (a few frames a second) only looks for strong actions without a contact, which go to the pending
  queue and never count by themselves.

Several detectors share one decoding pass (`run_frames_multi`). A detector class named «ball» (volleyball_analytics)
is never an action: its boxes are returned apart, as an additional ball source.

VolleyVision declares an event when 3 of the last 5 boxes of the whole picture agree, whoever they belong to. Here
each action box is tied to the player track it overlaps (IoU ≥ 0.3) and the votes are counted per track: an event
needs ≥ 3 boxes of the same action on the same player within 0.5 s, and its time is the most confident box.
"""
from __future__ import annotations

import cv2
import numpy as np

from .. import ACTION_CLASSES
from ..jobs import Cancelled
from ..pipeline import runtime

IOU_MIN = 0.3


def iou(a, b) -> float:
    x1, y1 = max(a[0], b[0]), max(a[1], b[1])
    x2, y2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


AUX_BALL = "ball"


def _predict(loaded, imgs: list[np.ndarray], conf: float, aux: list | None = None) -> list[list[tuple[int, float, list[float]]]]:
    """Action boxes per image (our class index, confidence, normalised box). With `aux`, the boxes of a «ball» class
    are appended to it per image as (confidence, [cx, cy])."""
    with loaded.lock:
        res = loaded.model.predict(imgs, imgsz=loaded.imgsz, conf=conf, device=loaded.device, verbose=False, **runtime.precision(loaded.half))
    names = getattr(loaded.model, "names", None) or {}
    ball_ids = {int(k) for k, v in names.items() if str(v) == AUX_BALL and int(k) not in loaded.class_map}
    out = []
    for r, img in zip(res, imgs):
        h, w = img.shape[:2]
        dets, balls = [], []
        if r.boxes is not None and len(r.boxes):
            for b, c, k in zip(r.boxes.xyxy.cpu().numpy(), r.boxes.conf.cpu().numpy(), r.boxes.cls.cpu().numpy().astype(int)):
                box = [float(b[0]) / w, float(b[1]) / h, float(b[2]) / w, float(b[3]) / h]
                if int(k) in ball_ids:
                    balls.append((round(float(c), 4), [round((box[0] + box[2]) / 2, 4), round((box[1] + box[3]) / 2, 4)]))
                    continue
                ours = loaded.class_map.get(int(k))
                if ours is None:
                    continue
                dets.append((ours, float(c), box))
        out.append(dets)
        if aux is not None:
            aux.append(balls)
    return out


def tie(dets: list[tuple[int, float, list[float]]], players: list[list]) -> list[dict]:
    """Each action box → the player track it overlaps most (or None). `sideDoubt`: another player on the other side
    of the net overlaps the box almost as much (attacker and blocker at the net)."""
    out = []
    for cls, conf, box in dets:
        ranked = sorted(((iou(box, row[1:5]), row) for row in players), key=lambda x: -x[0])
        bi, best = ranked[0] if ranked else (0.0, None)
        ok = best is not None and bi >= IOU_MIN
        cy = best[7] if ok and len(best) > 7 else None
        doubt = False
        if ok and len(ranked) > 1:
            si, second = ranked[1]
            sy = second[7] if len(second) > 7 else None
            doubt = si >= max(IOU_MIN, 0.7 * bi) and cy is not None and sy is not None and (cy < 9) != (sy < 9)
        out.append({"cls": ACTION_CLASSES[cls], "conf": round(conf, 4), "box": [round(v, 4) for v in box],
                    "track": int(best[0]) if ok else None, "courtY": cy, "sideDoubt": doubt})
    return out


def iter_frames(video_path: str, wanted: list[int], cancelled=lambda: False):
    """Yields (index, image) for the given frame indices in order, reading forward and seeking only across long
    jumps (decoding 3 s of video is slower than a seek). Frame i = the i-th frame decoded, as in the analysis."""
    wanted = sorted(set(int(i) for i in wanted))
    cap = cv2.VideoCapture(video_path)
    pos = 0
    try:
        for fi in wanted:
            if cancelled():
                raise Cancelled()
            if fi - pos > 90 or fi < pos:
                cap.set(cv2.CAP_PROP_POS_FRAMES, fi)
                pos = fi
            img = None
            while pos <= fi:
                if not cap.grab():
                    break
                if pos == fi:
                    ok, img = cap.retrieve()
                    img = img if ok else None
                pos += 1
            if img is not None:
                yield fi, img
    finally:
        cap.release()


def run_frames_multi(loadeds: dict, video_path: str, wanted: list[int], players_of, conf: float = 0.25, batch: int = 8,
                     progress=lambda *_: None, cancelled=lambda: False, aux: dict | None = None,
                     label: str | None = None) -> dict[str, dict[int, list[dict]]]:
    """Runs every detector of `loadeds` ({key: loaded}) on the given frame indices, decoding each frame once.
    Returns {key: {frame: [tied detections]}}; with `aux` ({}), fills aux[key][frame] = [(conf, [cx, cy])] with the
    boxes of a «ball» class."""
    out: dict[str, dict[int, list[dict]]] = {k: {} for k in loadeds}
    total = len(set(wanted))
    pending: list[tuple[int, np.ndarray]] = []

    def flush():
        if not pending:
            return
        imgs = [im for _, im in pending]
        for key, loaded in loadeds.items():
            balls: list | None = [] if aux is not None else None
            res = _predict(loaded, imgs, conf, balls)
            for i, ((fi, _), dets) in enumerate(zip(pending, res)):
                out[key][fi] = tie(dets, players_of(fi))
                if balls and balls[i]:
                    aux.setdefault(key, {})[fi] = balls[i]
        pending.clear()

    names = label or ("Detectores de acciones" if len(loadeds) > 1 else "Detector de acciones")
    for k, (fi, img) in enumerate(iter_frames(video_path, wanted, cancelled)):
        pending.append((fi, img))
        if len(pending) >= batch:
            flush()
            progress(k / max(1, total), f"{names} · {k} de {total} fotogramas")
    flush()
    return out


def run_frames(loaded, video_path: str, wanted: list[int], players_of, conf: float = 0.25, batch: int = 8,
               progress=lambda *_: None, cancelled=lambda: False) -> dict[int, list[dict]]:
    """Runs one detector on the given frame indices. Returns {frame: [tied detections]}."""
    return run_frames_multi({"_": loaded}, video_path, wanted, players_of, conf, batch, progress, cancelled)["_"]


def vote_tracks(by_frame: dict[int, list[dict]], frame_ms: dict[int, int], sample_fps: float,
                min_hits: int = 3, window_s: float = 0.5) -> list[dict]:
    """Per-track voting: events of the «Detector» engine (one per player and action, at its most confident box)."""
    per_track: dict[int, list[tuple[int, dict]]] = {}
    for fi in sorted(by_frame):
        for d in by_frame[fi]:
            if d["track"] is not None:
                per_track.setdefault(d["track"], []).append((fi, d))
    gap_ms = max(window_s * 1000, 2.5 * 1000 / max(1.0, sample_fps))
    events = []
    for track, items in per_track.items():
        seg: list[tuple[int, dict]] = []
        segs = []
        for fi, d in items:
            if seg and frame_ms[fi] - frame_ms[seg[-1][0]] > gap_ms:
                segs.append(seg)
                seg = []
            seg.append((fi, d))
        if seg:
            segs.append(seg)
        for s in segs:
            votes: dict[str, list[float]] = {}
            for _, d in s:
                votes.setdefault(d["cls"], []).append(d["conf"])
            top = max(votes, key=lambda c: (len(votes[c]), max(votes[c])))
            if len(votes[top]) < min_hits:
                continue
            fi, best = max(((fi, d) for fi, d in s if d["cls"] == top), key=lambda x: x[1]["conf"])
            scores = {c: round(float(np.mean(sorted(v, reverse=True)[:3])) * min(1.0, len(v) / min_hits), 4) for c, v in votes.items()}
            doubt = sum(1 for _, d in s if d.get("sideDoubt")) * 2 >= len(s)
            events.append({"frame": fi, "ms": frame_ms[fi], "track": track, "box": best["box"], "courtY": best["courtY"], "sideDoubt": doubt,
                           "det": {c: scores.get(c, 0.0) for c in ACTION_CLASSES}, "hits": {c: len(v) for c, v in votes.items()}})
    return sorted(events, key=lambda e: e["ms"])


def window_scores(by_frame: dict[int, list[dict]], frames: list[int], track: int | None, ball: list[float] | None) -> dict[str, float] | None:
    """Detector evidence for one contact: the best score of each action on the contact's player within the window;
    boxes not tied to that player count (×0.8) only if they contain the ball."""
    seen = False
    best = {c: 0.0 for c in ACTION_CLASSES}
    for fi in frames:
        if fi not in by_frame:
            continue
        seen = True
        for d in by_frame[fi]:
            s = d["conf"]
            if track is not None and d["track"] == track:
                pass
            elif ball is not None and d["box"][0] <= ball[0] <= d["box"][2] and d["box"][1] - 0.05 <= ball[1] <= d["box"][3]:
                s *= 0.8
            else:
                continue
            best[d["cls"]] = max(best[d["cls"]], s)
    return {c: round(v, 4) for c, v in best.items()} if seen else None
