"""Pre-labelling: proposes boxes on frames that nobody has reviewed yet.

With an active version it uses that model (ball, player, net). Without one it uses Tobio's ball and player
detectors (there is no net detector until the first own model). Reviewed frames are never touched.
"""
from __future__ import annotations

import cv2

from . import CLASSES, gpu
from .errors import VisionError
from .labels import set_labels
from .models import BASE_MODELS, active_id, base_path
from .store import Paths, read_json

BATCH = 8


def _detectors(p: Paths, source: str = "auto") -> tuple[list[tuple], str]:
    """source: 'auto' (active version, else Tobio), 'active' or 'tobio'."""
    from ultralytics import YOLO

    vid = active_id(p) if source in ("auto", "active") else None
    if source == "active" and not vid:
        raise VisionError("no_model", "Todavía no hay una versión activa.", "Entrena una versión o usa los modelos de Tobio.")
    if vid:
        # The same loaded model as the Videoteca analysis and the live mode (one loader, kept in memory).
        from .pipeline import runtime
        return [runtime.load(p, vid)], vid
    dets = []
    for key, imgsz, conf in (("ball", 1280, 0.2), ("player", 640, 0.3)):
        path = base_path(p, key)
        if path.exists():
            dets.append((YOLO(str(path)), BASE_MODELS[key]["classes"], imgsz, conf))
    if not dets:
        raise VisionError("no_model", "No hay ningún modelo para pre-etiquetar.",
                          "Descarga los modelos base de Tobio en «Módulo» o entrena una primera versión.")
    return dets, "tobio"


def run(p: Paths, ids: list[str] | None, *, overwrite: bool, progress, cancelled, source: str = "auto") -> dict:
    index = read_json(p.frames_index, {}) or {}
    allowed = {"new", "prelabeled"} if overwrite else {"new"}
    targets = [f for f in index.values() if f["status"] in allowed and (not ids or f["id"] in ids)]
    if not targets:
        return {"labelled": 0, "model": None}
    dets, model_name = _detectors(p, source)
    dev = gpu.device()
    done = 0
    try:
        for i in range(0, len(targets), BATCH):
            if cancelled():
                break
            chunk = targets[i:i + BATCH]
            files = [str(p.own_images / f"{f['id']}.jpg") for f in chunk]
            boxes: dict[str, list[dict]] = {f["id"]: [] for f in chunk}
            for det in dets:
                if not isinstance(det, tuple):  # the active version, through the shared runtime
                    from .pipeline import runtime
                    imgs = [cv2.imread(fp) for fp in files]
                    found, _ = runtime.predict(det, imgs, conf=0.25)
                    for f, img, (xyxy, _, cl) in zip(chunk, imgs, found):
                        hh, ww = img.shape[:2]
                        for (x1, y1, x2, y2), c in zip(xyxy.tolist(), cl.tolist()):
                            boxes[f["id"]].append({"c": int(c), "x": x1 / ww, "y": y1 / hh, "w": (x2 - x1) / ww, "h": (y2 - y1) / hh})
                    continue
                model, mapping, imgsz, conf = det
                names = {int(k): str(v).lower() for k, v in model.names.items()}
                for f, res in zip(chunk, model.predict(files, imgsz=imgsz, conf=conf, device=dev, verbose=False)):
                    for (x1, y1, x2, y2), c in zip(res.boxes.xyxyn.tolist(), res.boxes.cls.tolist()):
                        ours = mapping.get(names.get(int(c), ""))
                        if ours:
                            boxes[f["id"]].append({"c": CLASSES.index(ours), "x": x1, "y": y1, "w": x2 - x1, "h": y2 - y1})
            for f in chunk:
                set_labels(p, f["id"], boxes[f["id"]], status="prelabeled", prelabel_model=model_name)
            done += len(chunk)
            progress(done / len(targets), f"{done} de {len(targets)} fotogramas")
    finally:
        del dets  # Tobio's models are freed; the active version stays loaded in the shared runtime
        gpu.free_memory()
    return {"labelled": done, "model": model_name}
