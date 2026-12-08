"""Player tracking with Ultralytics' ByteTrack (needs the `lap` package for the assignment step)."""
from __future__ import annotations

from types import SimpleNamespace

import numpy as np

# Ultralytics' defaults (cfg/trackers/bytetrack.yaml), with a longer buffer: players leave the frame and come back.
SETTINGS = dict(tracker_type="bytetrack", track_high_thresh=0.25, track_low_thresh=0.1, new_track_thresh=0.3,
                track_buffer=60, match_thresh=0.8, fuse_score=True)


class PlayerTracker:
    def __init__(self, fps: float, shape: tuple[int, int]):
        from ultralytics.trackers.byte_tracker import BYTETracker

        self.tracker = BYTETracker(SimpleNamespace(**SETTINGS, frame_rate=max(1, round(fps or 30))))
        self.shape = shape  # (h, w)
        self.seen: dict[int, list[int]] = {}  # track id → [first frame, last frame, frames]

    def update(self, frame: int, xyxy: np.ndarray, conf: np.ndarray) -> list[tuple[int, np.ndarray, float]]:
        """Returns (track id, xyxy, score) for the tracks confirmed in this frame."""
        from ultralytics.engine.results import Boxes

        data = np.zeros((len(xyxy), 6), np.float32)
        if len(xyxy):
            data[:, :4] = xyxy
            data[:, 4] = conf
            data[:, 5] = 1  # player class
        rows = self.tracker.update(Boxes(data, self.shape))
        out = []
        for r in rows:
            tid = int(r[4])
            out.append((tid, np.asarray(r[:4], np.float32), float(r[5])))
            s = self.seen.setdefault(tid, [frame, frame, 0])
            s[1] = frame
            s[2] += 1
        return out
