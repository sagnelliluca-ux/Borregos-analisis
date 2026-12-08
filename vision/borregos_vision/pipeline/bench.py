"""«Medir rendimiento»: how long every stage takes on this machine with the active model (job kind «bench»).

Measured: GPU and its memory, decoding (a Videoteca video or a generated 1080p picture), detection on the full
frame (FP32 and FP16 on CUDA, one frame and batches of 8), detection in the ball crop (ROI), ByteTrack, Kalman,
homography, the JPEG preview for the live mode. Results are kept in vision/benchmarks/<date>.json.
"""
from __future__ import annotations

import statistics
import time
from pathlib import Path

import cv2
import numpy as np

from .. import CLASSES, gpu
from ..jobs import Cancelled, Ctx
from ..store import Paths, now_iso, read_json, write_json
from . import calibration, results, runtime
from .ball import BallTracker
from .players import PlayerTracker

ROI = 384


def _median_ms(fn, n: int) -> float:
    xs = []
    for _ in range(n):
        t = time.perf_counter()
        fn()
        xs.append((time.perf_counter() - t) * 1000)
    return round(statistics.median(xs), 3)


def _gpu_mem() -> dict:
    try:
        import torch
        if not torch.cuda.is_available():
            return {}
        free, total = torch.cuda.mem_get_info()
        return {"freeMb": int(free / 2**20), "totalMb": int(total / 2**20), "peakAllocatedMb": int(torch.cuda.max_memory_allocated() / 2**20),
                "reservedMb": int(torch.cuda.memory_reserved() / 2**20)}
    except Exception:  # noqa: BLE001
        return {}


def run(ctx: Ctx, p: Paths, videos_dir: Path) -> dict:
    info = gpu.info()
    cuda = bool(info.get("cuda"))
    n = int(ctx.params.get("iterations") or (40 if cuda else 6))
    out: dict = {"at": now_iso(), "gpu": {**info}, "stages": [], "notes": []}
    try:
        import torch
        if cuda:
            torch.cuda.reset_peak_memory_stats()
    except Exception:  # noqa: BLE001
        pass
    out["memoryBefore"] = _gpu_mem()

    def stage(key: str, label: str, ms: float, **extra):
        out["stages"].append({"key": key, "label": label, "ms": ms, "fps": round(1000 / ms, 1) if ms > 0 else None, **extra})

    def check():
        if ctx.cancelled():
            raise Cancelled()

    # ── Frames: a Videoteca video if one was chosen, otherwise a generated 1080p picture ──
    frames: list[np.ndarray] = []
    vid = ctx.params.get("videoId")
    ctx.progress(0.05, "Decodificando")
    if vid:
        path = results.video_file(videos_dir, vid)
        cap = cv2.VideoCapture(str(path))
        times = []
        for _ in range(max(60, n)):
            t = time.perf_counter()
            ok, img = cap.read()
            if not ok:
                break
            times.append((time.perf_counter() - t) * 1000)
            if len(frames) < 16:
                frames.append(img)
        cap.release()
        if not frames:
            raise ValueError("El video no tiene fotogramas legibles.")
        h, w = frames[0].shape[:2]
        stage("decode", f"Decodificar video ({w}×{h})", round(statistics.median(times), 3))
        out["video"] = {"videoId": vid, "width": w, "height": h}
    else:
        rng = np.random.default_rng(0)
        base = rng.integers(0, 255, (1080, 1920, 3), dtype=np.uint8)
        frames = [np.roll(base, k * 7, axis=1) for k in range(16)]
        out["notes"].append("Sin video elegido: no se midió la decodificación; se usó una imagen 1080p generada.")
    h, w = frames[0].shape[:2]
    check()

    # ── Detection ──
    ctx.progress(0.15, "Cargando el modelo")
    variants = [True, False] if cuda else [False]
    for half in variants:
        model = runtime.load(p, half=half)
        prec = "FP16" if half else "FP32"
        ctx.progress(0.2 if half else 0.45, f"Detección {prec}")
        speeds = []
        def one():
            _, s = runtime.predict(model, [frames[len(speeds) % len(frames)]], conf=0.1)
            speeds.append(s)
        ms = _median_ms(one, n)
        pre = round(statistics.median(s["preprocess"] for s in speeds), 2)
        inf = round(statistics.median(s["inference"] for s in speeds), 2)
        post = round(statistics.median(s["postprocess"] for s in speeds), 2)
        stage(f"detect_{prec.lower()}", f"Detección fotograma completo {model.imgsz} px ({prec})", ms,
              preprocessMs=pre, inferenceMs=inf, postprocessMs=post)
        check()
        batch = frames[:8]
        bms = _median_ms(lambda: runtime.predict(model, batch, conf=0.1), max(3, n // 8)) / len(batch)
        stage(f"detect_batch_{prec.lower()}", f"Detección por lotes de 8 ({prec}, análisis de video)", round(bms, 3))
        crop = frames[0][h // 3:h // 3 + ROI, w // 3:w // 3 + ROI]
        rms = _median_ms(lambda: runtime.predict(model, [crop], imgsz=ROI, conf=0.1, classes=[CLASSES.index("ball")]), n)
        stage(f"roi_{prec.lower()}", f"Detección en recorte del balón {ROI} px ({prec})", rms)
        check()
    out["model"] = model.describe()

    # ── Tracking, Kalman, homography, preview ──
    ctx.progress(0.8, "Seguimiento y vista previa")
    dets, _ = runtime.predict(model, frames, conf=0.1)
    pt = PlayerTracker(30, (h, w))
    k = [0]
    def track():
        xyxy, cf, cl = dets[k[0] % len(dets)]
        m = cl == CLASSES.index("player")
        pt.update(k[0], xyxy[m], cf[m])
        k[0] += 1
    stage("track", "Seguimiento de jugadores (ByteTrack)", _median_ms(track, 200), playersPerFrame=round(float(np.mean([(d[2] == CLASSES.index("player")).sum() for d in dets])), 1))
    bt = BallTracker(w, h)
    bt.update([(w / 2, h / 2, 12, 12, 0.9, "det")])
    stage("kalman", "Kalman del balón", _median_ms(lambda: (bt.predicted(), bt.update([(w / 2, h / 2, 12, 12, 0.9, "det")])), 500))
    H = calibration.homography({"corners": [[0.27, 0.45], [0.77, 0.45], [0.93, 0.9], [0.11, 0.9]]}, w, h)
    pts = np.random.default_rng(1).random((14, 2)).astype(np.float32) * [w, h]
    stage("homography", "Homografía a metros (14 jugadores)", _median_ms(lambda: calibration.to_court(H, pts), 500))
    small = cv2.resize(frames[0], (960, 540))
    stage("preview", "Vista previa JPEG 960×540 (modo en vivo)", _median_ms(lambda: cv2.imencode(".jpg", small, [cv2.IMWRITE_JPEG_QUALITY, 75]), 50))

    out["memory"] = _gpu_mem()
    # Pipeline estimates: in the live mode stages run in parallel threads, so the slowest one sets the frame rate
    # and the sum is the delay; a stored video is analysed in batches.
    by = {s["key"]: s["ms"] for s in out["stages"]}
    det = by.get("detect_fp16", by.get("detect_fp32"))
    out["estimates"] = {
        "liveFps": round(1000 / max(det, by.get("decode", 0)), 1),
        "liveLatencyMs": round(by.get("decode", 0) + det + by["track"] + by["kalman"] + by["preview"], 1),
        "videoFps": round(1000 / max(by.get("detect_batch_fp16", by.get("detect_batch_fp32")), by.get("decode", 0)), 1),
    }
    if not cuda:
        out["notes"].append("Sin GPU NVIDIA: todo corre en la CPU. Estos números no representan una laptop con GPU.")
    d = p.root / "benchmarks"
    d.mkdir(parents=True, exist_ok=True)
    write_json(d / f"{out['at'].replace(':', '-')}.json", out)
    return out


def history(p: Paths, limit: int = 10) -> list[dict]:
    d = p.root / "benchmarks"
    files = sorted(d.glob("*.json"), reverse=True)[:limit] if d.exists() else []
    return [x for x in (read_json(f) for f in files) if x]
