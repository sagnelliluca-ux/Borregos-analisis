"""Ball tracking: constant-velocity Kalman filter, gated association and ROI search.

Per frame the caller asks `predicted()` (where the ball should be), optionally runs a detection in a crop around it
(`roi_box`), then calls `update(candidates)`. Each frame ends with a state: detected in the full frame («det»),
recovered in the crop («roi»), only predicted («pred», shown for a few frames after the last detection) or unknown.
Stored videos get a second pass, `interpolate_gaps`, that fills short gaps between two detections («interp»):
something the live mode cannot do because it does not know the future.
"""
from __future__ import annotations

import math

import cv2
import numpy as np

INIT_CONF = 0.35       # a ball must be at least this sure to (re)start a track
KEEP_PRED = 5          # frames a prediction is shown after the last detection
MAX_PRED = 15          # frames the track survives without any detection


class BallTracker:
    def __init__(self, width: int, height: int):
        self.w, self.h = width, height
        kf = cv2.KalmanFilter(4, 2)
        kf.transitionMatrix = np.array([[1, 0, 1, 0], [0, 1, 0, 1], [0, 0, 1, 0], [0, 0, 0, 1]], np.float32)
        kf.measurementMatrix = np.array([[1, 0, 0, 0], [0, 1, 0, 0]], np.float32)
        kf.processNoiseCov = np.diag([1, 1, 6, 6]).astype(np.float32)  # a volleyball changes direction violently
        kf.measurementNoiseCov = np.eye(2, dtype=np.float32) * 4
        self.kf = kf
        self.active = False
        self.misses = 0
        self.size = (max(8.0, width / 120), max(8.0, width / 120))
        self._pred: tuple[float, float] | None = None

    # ── per frame ──
    def predicted(self) -> tuple[float, float] | None:
        """Advance one frame; the predicted centre (px), or None when there is no live track."""
        if not self.active:
            self._pred = None
            return None
        s = self.kf.predict()
        x, y = float(s[0, 0]), float(s[1, 0])
        if self.misses >= MAX_PRED or not (-self.w * 0.1 <= x <= self.w * 1.1 and -self.h * 0.1 <= y <= self.h * 1.1):
            self.active = False
            self._pred = None
            return None
        self._pred = (x, y)
        return self._pred

    def gate(self) -> float:
        """Search radius around the prediction (px): grows while the ball is not seen."""
        base = max(40.0, 4 * max(self.size))
        return base * (1 + 0.5 * self.misses)

    def roi_box(self, size: int) -> tuple[int, int, int, int] | None:
        """Square crop (x1, y1, x2, y2) of `size` px centred on the prediction, kept inside the frame."""
        if self._pred is None:
            return None
        s = min(size, self.w, self.h)
        x1 = int(round(min(max(self._pred[0] - s / 2, 0), self.w - s)))
        y1 = int(round(min(max(self._pred[1] - s / 2, 0), self.h - s)))
        return x1, y1, x1 + s, y1 + s

    def near(self, cands: list[tuple]) -> list[tuple]:
        if self._pred is None:
            return []
        g = self.gate()
        return [c for c in cands if math.hypot(c[0] - self._pred[0], c[1] - self._pred[1]) <= g]

    def update(self, cands: list[tuple]) -> tuple | None:
        """cands: (cx, cy, w, h, conf, src). Returns the state for this frame: (cx, cy, w, h, conf, src) or None."""
        chosen = None
        if self._pred is not None:
            close = self.near(cands)
            if close:
                # Closest wins, a sure detection a bit farther away beats an unsure one right on the prediction.
                chosen = min(close, key=lambda c: math.hypot(c[0] - self._pred[0], c[1] - self._pred[1]) / (0.5 + c[4]))
        if chosen is None:
            sure = [c for c in cands if c[4] >= INIT_CONF]
            if sure and (self._pred is None or self.misses >= 3):
                chosen = max(sure, key=lambda c: c[4])
                self._init(chosen)
                return chosen
        if chosen is not None:
            self.kf.correct(np.array([[chosen[0]], [chosen[1]]], np.float32))
            self.misses = 0
            self.size = (chosen[2], chosen[3])
            return chosen
        if self._pred is not None:
            self.misses += 1
            if self.misses <= KEEP_PRED:
                return (self._pred[0], self._pred[1], self.size[0], self.size[1], 0.0, "pred")
        return None

    def _init(self, c: tuple) -> None:
        self.kf.statePre = np.array([[c[0]], [c[1]], [0], [0]], np.float32)
        self.kf.statePost = np.array([[c[0]], [c[1]], [0], [0]], np.float32)
        self.kf.errorCovPost = np.eye(4, dtype=np.float32) * 50
        self.active = True
        self.misses = 0
        self.size = (c[2], c[3])


def candidates(xyxy: np.ndarray, conf: np.ndarray, src: str, offset: tuple[int, int] = (0, 0)) -> list[tuple]:
    ox, oy = offset
    return [((b[0] + b[2]) / 2 + ox, (b[1] + b[3]) / 2 + oy, b[2] - b[0], b[3] - b[1], float(c), src) for b, c in zip(xyxy, conf)]


def interpolate_gaps(states: list[tuple | None], max_gap: int = 12) -> tuple[list[tuple | None], int]:
    """Offline only: linear interpolation over gaps of at most `max_gap` frames between two real detections.
    Predictions inside such gaps are replaced; longer gaps stay empty (predictions there are dropped beyond
    KEEP_PRED frames, which the tracker already does). Returns the new list and how many frames were filled."""
    real = [i for i, s in enumerate(states) if s is not None and s[5] in ("det", "roi")]
    out = list(states)
    filled = 0
    for a, b in zip(real, real[1:]):
        gap = b - a - 1
        if gap <= 0 or gap > max_gap:
            continue
        sa, sb = states[a], states[b]
        for k in range(1, gap + 1):
            t = k / (gap + 1)
            out[a + k] = (sa[0] + (sb[0] - sa[0]) * t, sa[1] + (sb[1] - sa[1]) * t, (sa[2] + sb[2]) / 2, (sa[3] + sb[3]) / 2, 0.0, "interp")
            filled += 1
    return out, filled
