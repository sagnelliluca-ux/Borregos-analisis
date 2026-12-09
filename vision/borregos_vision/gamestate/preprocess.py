"""What the game-state model sees: a window of WINDOW_S seconds → FRAMES frames → FRAMES × 3 × SIZE × SIZE.

As the model was trained (1-second clips, one frame from the centre of each of 16 equal segments, ImageNet colour
normalisation). The window is measured in seconds, not frames, so 30 and 60 fps videos look the same to the model.

The WHOLE frame is resized to 224×224 (squeezed, never cropped). The standard Hugging Face preprocessing (shortest
side to 224, then the central 224×224) would keep only the middle 56 % of a 16:9 picture: with a side camera that
cuts both serving zones, and the serve is what starts a rally. volleyball_analytics' own inference squeezes too.
"""
from __future__ import annotations

import cv2
import numpy as np

WINDOW_S = 1.0
FRAMES = 16
SIZE = 224
MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)


def window_frames(fps: float) -> int:
    """How many video frames make one window."""
    return max(FRAMES, int(round(WINDOW_S * (fps or 30.0))))


def sample_indices(n_avail: int, num: int = FRAMES) -> list[int]:
    """The centre of each of `num` equal segments of the window (repeats frames if the window is short)."""
    seg = n_avail / num
    return [min(max(int(seg * i + seg / 2), 0), n_avail - 1) for i in range(num)]


def frame_to_input(img_bgr: np.ndarray) -> np.ndarray:
    """One BGR frame → 3 × SIZE × SIZE, normalised; the whole picture, squeezed."""
    rgb = cv2.cvtColor(cv2.resize(img_bgr, (SIZE, SIZE), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB)
    x = (rgb.astype(np.float32) / 255.0 - MEAN) / STD
    return x.transpose(2, 0, 1)


def prepare(window_bgr: list[np.ndarray]) -> np.ndarray:
    """The frames of one window (any number) → FRAMES × 3 × SIZE × SIZE float32."""
    if not window_bgr:
        raise ValueError("Ventana vacía")
    return np.stack([frame_to_input(window_bgr[i]) for i in sample_indices(len(window_bgr))])


def hf_center_crop_box(w: int, h: int) -> tuple[int, int, int, int]:
    """The part of a w×h frame the standard Hugging Face preprocessing would keep (for the test and the docs)."""
    s = SIZE / min(w, h)
    rw, rh = round(w * s), round(h * s)
    x0, y0 = (rw - SIZE) // 2, (rh - SIZE) // 2
    return int(x0 / s), int(y0 / s), int((x0 + SIZE) / s), int((y0 + SIZE) / s)
