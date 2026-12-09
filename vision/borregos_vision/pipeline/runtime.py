"""The models of the stack (stack.py), loaded once per process and reused by every job (analysis, actions, live).

A loaded model is keyed by (name, SHA-256 of its file, precision); at most three stay in memory (VRAM is shared
with the live mode), and before loading one the free GPU memory is checked.
"""
from __future__ import annotations

from pathlib import Path

import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, field

import numpy as np

from .. import CLASSES, gpu, stack
from ..errors import VisionError
from ..store import Paths

_LOCK = threading.RLock()
_CACHE: "OrderedDict[tuple, Loaded]" = OrderedDict()
MAX_LOADED = 3


@dataclass
class Loaded:
    version: str
    sha256: str
    imgsz: int
    half: bool
    device: str
    model: object
    class_map: dict = field(default_factory=dict)  # model class index → our class index
    lock: threading.Lock = field(default_factory=threading.Lock)

    def describe(self) -> dict:
        return {"version": self.version, "sha256": self.sha256, "imgsz": self.imgsz, "half": self.half,
                "device": self.device, "backend": "pytorch"}


def _ball_map(names: dict[int, str]) -> dict[int, int]:
    """The ball model: its single class («ball» / «volleyball») is our ball."""
    m = {k: CLASSES.index("ball") for k, v in names.items() if v in ("ball", "volleyball", "sports ball")}
    if not m:
        raise VisionError("bad_model", "El modelo de balón no tiene la clase balón.")
    return m


def _player_map(names: dict[int, str]) -> dict[int, int]:
    """The pose model (COCO): «person» is our player."""
    m = {k: CLASSES.index("player") for k, v in names.items() if v == "person"}
    if not m:
        raise VisionError("bad_model", "El modelo de jugadores no detecta personas.")
    return m


CLASS_MAPS = {"balon": _ball_map, "jugadores": _player_map}


def load(p: Paths, key: str, *, half: bool | None = None) -> Loaded:
    """A model of the stack by key: «balon», «jugadores», «cancha» (the action detector: actions/engines.py)."""
    stack.require(p, key)
    m = stack.MODELS[key]
    class_map = CLASS_MAPS.get(key, lambda names: {k: 0 for k in names})
    return load_weights(key, stack.path(p, key), stack.sha_of(p, key), m["imgsz"], class_map, half=half, task=m["task"])


def load_weights(name: str, path, sha: str, imgsz: int, class_map_of, *, half: bool | None = None, task: str | None = None) -> Loaded:
    """Any Ultralytics model (the detection versions, an action detector, the pose model), cached by its SHA-256.
    `class_map_of(names)` maps the model's class names to our class indices (and may refuse the model)."""
    from ultralytics import YOLO

    dev = gpu.device()
    half = (dev != "cpu") if half is None else (half and dev != "cpu")
    key = (name, sha, half)
    with _LOCK:
        if key in _CACHE:
            _CACHE.move_to_end(key)
            return _CACHE[key]
        # Shared GPU: check there is room before loading (weights in memory + its working memory, roughly 3× the file).
        if dev != "cpu":
            gpu.ensure_free(int(3 * Path(path).stat().st_size / 2**20) + 300, f"cargar «{name}»")
        model = YOLO(str(path), task=task) if task else YOLO(str(path))
        names = {int(k): str(v).lower() for k, v in model.names.items()}
        loaded = Loaded(name, sha, imgsz, half, dev, model, class_map_of(names))
        # Warm-up: the first CUDA inference allocates and compiles kernels; measuring it would distort timings.
        with loaded.lock:
            model.predict([np.zeros((imgsz, imgsz, 3), np.uint8)], imgsz=imgsz, half=half, device=dev, verbose=False)
        _CACHE[key] = loaded
        while len(_CACHE) > MAX_LOADED:
            _CACHE.popitem(last=False)
            gpu.free_memory()
        return loaded


def unload_all() -> None:
    with _LOCK:
        _CACHE.clear()
    gpu.free_memory()


def precision(half: bool) -> dict:
    """FP16 on the GPU (Ultralytics 8.4: `quantize=16`, which replaced the deprecated `half`), FP32 otherwise."""
    return {"quantize": 16} if half else {}


def predict(loaded: Loaded, images: list[np.ndarray], *, imgsz: int | None = None, conf: float = 0.1,
            classes: list[int] | None = None) -> tuple[list[tuple[np.ndarray, np.ndarray, np.ndarray]], dict]:
    """Batch inference. Returns per image (xyxy px float32 (N,4), conf (N,), our class index (N,)) and the mean
    Ultralytics timings in ms per image (preprocess, inference, postprocess) plus the wall time of the call."""
    model_classes = None
    if classes is not None:
        model_classes = [k for k, v in loaded.class_map.items() if v in classes]
    t0 = time.perf_counter()
    with loaded.lock:  # one inference at a time per model (shared by jobs and the live mode)
        res = loaded.model.predict(images, imgsz=imgsz or loaded.imgsz, conf=conf, device=loaded.device,
                                   classes=model_classes, verbose=False, **precision(loaded.half))
    wall = (time.perf_counter() - t0) * 1000
    out = []
    speed = {"preprocess": 0.0, "inference": 0.0, "postprocess": 0.0}
    for r in res:
        b = r.boxes
        xyxy = b.xyxy.cpu().numpy().astype(np.float32) if len(b) else np.zeros((0, 4), np.float32)
        cf = b.conf.cpu().numpy().astype(np.float32) if len(b) else np.zeros((0,), np.float32)
        cl = b.cls.cpu().numpy().astype(int) if len(b) else np.zeros((0,), int)
        ours = np.array([loaded.class_map.get(int(c), -1) for c in cl], int)
        keep = ours >= 0
        out.append((xyxy[keep], cf[keep], ours[keep]))
        for k in speed:
            speed[k] += float(r.speed.get(k) or 0.0)
    n = max(1, len(res))
    timing = {k: v / n for k, v in speed.items()}
    timing["wall"] = wall / n
    return out, timing
