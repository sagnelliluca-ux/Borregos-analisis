"""The active model version, loaded once per process and reused by every job (analysis, pre-labelling, live).

A loaded model is keyed by (version, SHA-256 of model.pt, precision); activating another version loads it on the next
request, and at most two models stay in memory (VRAM is shared with training and the live mode).
"""
from __future__ import annotations

from pathlib import Path

import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, field

import numpy as np

from .. import CLASSES, gpu
from ..errors import VisionError
from ..models import active_id, get_version, model_path, sha256, update_version
from ..store import Paths

_LOCK = threading.RLock()
_CACHE: "OrderedDict[tuple, Loaded]" = OrderedDict()
MAX_LOADED = 2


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


def _model_sha(p: Paths, vid: str) -> str:
    """SHA-256 of a version's weights, computed once and kept in its metadata."""
    meta = get_version(p, vid)
    sha = meta.get("sha256")
    if not sha:
        sha = sha256(model_path(p, vid))
        update_version(p, vid, {"sha256": sha})
    return sha


def resolve(p: Paths, version: str | None = None) -> tuple[str, str, int]:
    vid = version or active_id(p)
    if not vid:
        raise VisionError("no_model", "No hay una versión activa del modelo.", "Entrena una versión o activa una en Visión → Entrenamiento → Modelos.")
    meta = get_version(p, vid)
    return vid, _model_sha(p, vid), int((meta.get("params") or {}).get("imgsz", 960))


def load(p: Paths, version: str | None = None, *, half: bool | None = None) -> Loaded:
    """The detection model (ball, player, net): the active version of the family «deteccion», or `version`."""
    vid, sha, imgsz = resolve(p, version)

    def class_map(names: dict[int, str]) -> dict[int, int]:
        m = {k: CLASSES.index(v) for k, v in names.items() if v in CLASSES}
        if "ball" not in names.values() and "volleyball" in names.values():  # tolerate a model trained as «volleyball»
            m[[k for k, v in names.items() if v == "volleyball"][0]] = CLASSES.index("ball")
        if not m:
            raise VisionError("bad_model", f"La versión {vid} no detecta balón ni jugadores.", "Activa una versión entrenada con las clases balón y jugador.")
        return m

    return load_weights(vid, model_path(p, vid), sha, imgsz, class_map, half=half)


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


def predict(loaded: Loaded, images: list[np.ndarray], *, imgsz: int | None = None, conf: float = 0.1,
            classes: list[int] | None = None) -> tuple[list[tuple[np.ndarray, np.ndarray, np.ndarray]], dict]:
    """Batch inference. Returns per image (xyxy px float32 (N,4), conf (N,), our class index (N,)) and the mean
    Ultralytics timings in ms per image (preprocess, inference, postprocess) plus the wall time of the call."""
    model_classes = None
    if classes is not None:
        model_classes = [k for k, v in loaded.class_map.items() if v in classes]
    t0 = time.perf_counter()
    with loaded.lock:  # one inference at a time per model (shared by jobs and the live mode)
        res = loaded.model.predict(images, imgsz=imgsz or loaded.imgsz, conf=conf, half=loaded.half, device=loaded.device,
                                   classes=model_classes, verbose=False)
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
