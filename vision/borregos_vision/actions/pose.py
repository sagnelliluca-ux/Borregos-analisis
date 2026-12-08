"""Pose prototypes: the action of a player = the action of the most similar pose among your labelled examples.

Keypoints (17, COCO order) come from YOLO11-pose run on an enlarged crop of the player. They are normalised so that
the position on screen and the size of the player do not matter: origin at the middle of the shoulders, scale =
torso length (shoulders → hips) or, without hips, a third of the visible body height. Each prototype is also used
mirrored (left ↔ right), so a left-handed attacker matches a right-handed example.

Distance between two poses: weighted mean distance over the keypoints visible in both (arms weigh most: they tell a
set from a dig or a block); at least 6 shared keypoints, 2 of them on the arms. The score of each action is
exp(-d² / 2σ²) for its nearest prototype; `similarity` is that score for the best action (how close the pose is
to anything you labelled: a strange pose gets low confidence instead of a forced answer).
"""
from __future__ import annotations

import math

import numpy as np

from .. import ACTION_CLASSES

VIS = 0.35
SIGMA = 0.45
FLIP = [0, 2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15]
# nose, eyes, ears · shoulders · elbows · wrists · hips · knees · ankles
WEIGHTS = np.array([0.5] * 5 + [1.5, 1.5, 2.0, 2.0, 2.5, 2.5, 1.0, 1.0, 0.8, 0.8, 0.6, 0.6])
ARMS = slice(5, 11)


def _iou(a: np.ndarray, b: tuple) -> np.ndarray:
    x1 = np.maximum(a[:, 0], b[0]); y1 = np.maximum(a[:, 1], b[1])
    x2 = np.minimum(a[:, 2], b[2]); y2 = np.minimum(a[:, 3], b[3])
    inter = np.clip(x2 - x1, 0, None) * np.clip(y2 - y1, 0, None)
    area = (a[:, 2] - a[:, 0]) * (a[:, 3] - a[:, 1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / np.maximum(area, 1e-6)


def keypoints(loaded, crops: list[np.ndarray], targets: list[tuple[float, float, float, float]]) -> list[list]:
    """For each crop, the 17 keypoints [x, y, conf] (x, y normalised to the crop) of the person that overlaps the
    target box (the player, in crop pixels) the most; [] if the model finds nobody there."""
    if not crops:
        return []
    with loaded.lock:
        res = loaded.model.predict(crops, imgsz=loaded.imgsz, conf=0.15, half=loaded.half, device=loaded.device, verbose=False)
    out = []
    for r, crop, tb in zip(res, crops, targets):
        kp = getattr(r, "keypoints", None)
        if kp is None or r.boxes is None or len(r.boxes) == 0:
            out.append([])
            continue
        boxes = r.boxes.xyxy.cpu().numpy()
        data = kp.data.cpu().numpy()
        iou = _iou(boxes, tb)
        k = int(np.argmax(iou))
        if iou[k] < 0.1:
            out.append([])
            continue
        h, w = crop.shape[:2]
        out.append([[round(float(x) / w, 4), round(float(y) / h, 4), round(float(c), 3)] for x, y, c in data[k]])
    return out


def features(kp: list, crop_w: float, crop_h: float) -> tuple[np.ndarray, np.ndarray] | None:
    """Normalised keypoints (17, 2) and their visibility mask, or None if too little of the body is visible."""
    if not kp or len(kp) != 17:
        return None
    k = np.array(kp, dtype=np.float64)
    xy = k[:, :2] * np.array([crop_w, crop_h])
    vis = k[:, 2] >= VIS
    if vis.sum() < 6 or not (vis[5] or vis[6]):
        return None
    sh = xy[[i for i in (5, 6) if vis[i]]].mean(axis=0)
    hips = [i for i in (11, 12) if vis[i]]
    if hips:
        scale = float(np.linalg.norm(xy[hips].mean(axis=0) - sh))
    else:
        ys = xy[vis, 1]
        scale = float(ys.max() - ys.min()) / 3
    if scale < 1e-3:
        return None
    return (xy - sh) / scale, vis


def flipped(f: tuple[np.ndarray, np.ndarray]) -> tuple[np.ndarray, np.ndarray]:
    xy, vis = f
    return xy[FLIP] * np.array([-1.0, 1.0]), vis[FLIP]


def distance(a: tuple[np.ndarray, np.ndarray], b: tuple[np.ndarray, np.ndarray]) -> float | None:
    m = a[1] & b[1]
    if m.sum() < 6 or m[ARMS].sum() < 2:
        return None
    w = WEIGHTS[m]
    d2 = ((a[0][m] - b[0][m]) ** 2).sum(axis=1)
    return math.sqrt(float((w * d2).sum() / w.sum()))


class Prototypes:
    def __init__(self, examples: list[dict]):
        self.by_class: dict[str, list] = {c: [] for c in ACTION_CLASSES}
        for e in examples:
            cw, ch = e["crop"][2] - e["crop"][0], e["crop"][3] - e["crop"][1]
            f = features(e["keypoints"], cw, ch)
            if f is not None:
                self.by_class[e["action"]] += [f, flipped(f)]
        self.counts = {c: len(v) // 2 for c, v in self.by_class.items()}

    @property
    def empty(self) -> bool:
        return not any(self.by_class.values())

    def classify(self, f: tuple[np.ndarray, np.ndarray] | None) -> dict | None:
        """{"probs": {action: p}, "similarity": 0..1, "nearest": distance} or None (unreadable pose)."""
        if f is None or self.empty:
            return None
        best: dict[str, float] = {}
        for c, protos in self.by_class.items():
            ds = [d for d in (distance(f, q) for q in protos) if d is not None]
            if ds:
                best[c] = min(ds)
        if not best:
            return None
        score = {c: math.exp(-(d ** 2) / (2 * SIGMA ** 2)) for c, d in best.items()}
        total = sum(score.values()) or 1.0
        top = min(best.values())
        return {"probs": {c: round(score.get(c, 0.0) / total, 4) for c in ACTION_CLASSES},
                "similarity": round(math.exp(-(top ** 2) / (2 * SIGMA ** 2)), 4), "nearest": round(top, 4)}
