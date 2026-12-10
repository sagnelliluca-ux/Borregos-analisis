"""«Leer números y colores»: per player track, the jersey number (EasyOCR, digits only) and the shirt colour.

For every track of the analysis that lasts at least MIN_TRACK_MS, up to SAMPLES frames spread over its life (the
largest boxes of each stretch) are decoded; the torso is cut from the player's box (shoulders to waist), enlarged and
read with the digits-only allowlist. A track's proposal is a vote: the number with most confidence weight, read at
least twice and with at least SHARE of the weight — one reading alone never makes a proposal (a «14» at a distance
reads «1» with high confidence). Every reading is kept with its crop, so you can see what was read.

The shirt colour is the median colour (CIE Lab) of the centre of the torso; the tracks on court are split into two
colour groups by hue (k-means, k = 2, weighted by track length, started from the main axis) — each group is a team
once you say which. A track far from its group's centre (a libero, a referee) is marked as odd and gets no team by
colour.

Writes <video>.vision/numeros.json and the crops in <video>.vision/numeros/.
"""
from __future__ import annotations

import os
import time
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np

from .. import gpu, stack
from ..errors import VisionError
from ..jobs import Cancelled, Ctx
from ..pipeline import results
from ..store import Paths, now_iso, write_json

MIN_TRACK_MS = 1000
SAMPLES = 10
MIN_READS = 2
SHARE = 0.6
MIN_CONF = 0.3
TORSO = (0.10, 0.12, 0.90, 0.60)  # x1, y1, x2, y2 as fractions of the player's box
CROP_H = 128
KEEP_CROPS = 3
MIN_COLOR_GAP = 12.0  # weighted Lab distance between the two shirt colours (blue vs red in the clip: ~36)


def file(vdir: Path) -> Path:
    return vdir / "numeros.json"


def crops_dir(vdir: Path) -> Path:
    return vdir / "numeros"


def torso_crop(img: np.ndarray, box: list[float]) -> np.ndarray | None:
    """The torso of a player box (normalised x1, y1, x2, y2), enlarged to CROP_H pixels high."""
    h, w = img.shape[:2]
    x1, y1, x2, y2 = box[0] * w, box[1] * h, box[2] * w, box[3] * h
    bw, bh = x2 - x1, y2 - y1
    if bw < 8 or bh < 24:
        return None
    a, b = int(max(0, x1 + TORSO[0] * bw)), int(max(0, y1 + TORSO[1] * bh))
    c, d = int(min(w, x1 + TORSO[2] * bw)), int(min(h, y1 + TORSO[3] * bh))
    if c - a < 6 or d - b < 10:
        return None
    crop = img[b:d, a:c]
    s = max(1.0, CROP_H / crop.shape[0])
    return cv2.resize(crop, None, fx=s, fy=s, interpolation=cv2.INTER_CUBIC) if s > 1 else crop


def shirt_color(crop: np.ndarray) -> list[float]:
    """Median CIE Lab of the centre of the torso (the shirt, not the background around it)."""
    h, w = crop.shape[:2]
    centre = crop[int(0.2 * h):int(0.8 * h), int(0.25 * w):int(0.75 * w)]
    lab = cv2.cvtColor(centre, cv2.COLOR_BGR2LAB).reshape(-1, 3).astype(np.float32)
    return [round(float(v), 1) for v in np.median(lab, axis=0)]


def vote(readings: list[dict]) -> dict | None:
    """The number of a track: weighted by confidence, read at least MIN_READS times, with at least SHARE of the weight."""
    weight: dict[str, float] = defaultdict(float)
    count: dict[str, int] = defaultdict(int)
    for r in readings:
        weight[r["number"]] += r["conf"]
        count[r["number"]] += 1
    if not weight:
        return None
    top = max(weight, key=lambda k: (weight[k], count[k]))
    total = sum(weight.values())
    share = weight[top] / total
    if count[top] < MIN_READS or share < SHARE:
        return None
    mean = weight[top] / count[top]
    # Other numbers read on the same track: often the tracker switched to another player halfway.
    others = [{"number": k, "reads": count[k], "weight": round(weight[k], 3)} for k in sorted(weight, key=lambda k: -weight[k]) if k != top]
    return {"number": top, "conf": round(share * mean, 3), "reads": count[top], "of": len(readings), "share": round(share, 3), "others": others}


def kmeans2(points: np.ndarray, weights: np.ndarray, iters: int = 30) -> tuple[np.ndarray, np.ndarray]:
    """Two colour groups over the shirt colours. The split uses the hue (Lab a, b) far more than the lightness (which
    changes with the light), starts from the weighted median along the main axis (an odd shirt cannot take a group
    for itself), and iterates k-means. Returns labels and the centres (in full Lab)."""
    n = len(points)
    if n < 2:
        return np.zeros(n, int), (np.repeat(points[:1], 2, 0) if n else np.zeros((2, 3)))
    feat = points * np.array([0.25, 1.0, 1.0])
    w = weights / weights.sum()
    mean = (feat * w[:, None]).sum(0)
    cov = ((feat - mean).T * w) @ (feat - mean)
    axis = np.linalg.eigh(cov)[1][:, -1]
    proj = (feat - mean) @ axis
    order = np.argsort(proj)
    cut = proj[order][np.searchsorted(np.cumsum(w[order]), 0.5)]
    lab = (proj > cut).astype(int)
    if lab.min() == lab.max():
        lab[order[-1]] = 1 - lab[order[-1]]
    for _ in range(iters):
        centres = np.array([np.average(feat[lab == k], axis=0, weights=weights[lab == k]) for k in (0, 1)])
        new = np.argmin(np.linalg.norm(feat[:, None] - centres[None], axis=2), axis=1)
        if (new == lab).all() or new.min() == new.max():
            break
        lab = new
    full = np.array([np.average(points[lab == k], axis=0, weights=weights[lab == k]) for k in (0, 1)])
    return lab, full


def _dist(points: np.ndarray, centre: np.ndarray) -> np.ndarray:
    return np.linalg.norm((points - centre) * np.array([0.25, 1.0, 1.0]), axis=-1)


def lab_to_rgb(lab: list[float]) -> str:
    px = np.uint8([[lab]])
    b, g, r = cv2.cvtColor(px, cv2.COLOR_LAB2BGR)[0, 0]
    return f"#{int(r):02x}{int(g):02x}{int(b):02x}"


def plan_samples(frames: list[dict], fps: float) -> dict[int, list[tuple[int, int, list[float]]]]:
    """Track id → up to SAMPLES (frame, ms, box): the largest box of each equal stretch of the track's life."""
    by_track: dict[int, list[tuple[int, int, list[float]]]] = defaultdict(list)
    for f in frames:
        for p in f["p"]:
            by_track[int(p[0])].append((f["f"], f["ms"], p[1:5]))
    out = {}
    for tid, obs in by_track.items():
        if obs[-1][1] - obs[0][1] < MIN_TRACK_MS:
            continue
        bins = np.array_split(np.arange(len(obs)), min(SAMPLES, len(obs)))
        out[tid] = [max((obs[i] for i in b), key=lambda o: o[2][3] - o[2][1]) for b in bins if len(b)]
    return out


class Reader:
    """EasyOCR with the weights of the stack (never downloads by itself)."""

    def __init__(self, p: Paths):
        stack.require(p, "numeros")
        try:
            import easyocr  # noqa: F401
        except ImportError:
            raise VisionError("needs_component", "Falta el componente opcional «Números de camiseta» (EasyOCR).",
                              "Se instala al descargar el modelo en Visión → Modelos.")
        import easyocr
        cuda = gpu.device() != "cpu"
        if cuda:
            gpu.ensure_free(700, "el lector de números (EasyOCR)")
        net_dir = p.components / "easyocr-red"
        net_dir.mkdir(parents=True, exist_ok=True)
        self.reader = easyocr.Reader(["en"], gpu=cuda, model_storage_directory=str(stack.folder(p, "numeros")), user_network_directory=str(net_dir),
                                     download_enabled=False, verbose=False)
        self.sha = stack.sha_of(p, "numeros")

    def read(self, crop: np.ndarray) -> list[tuple[str, float]]:
        out = self.reader.readtext(crop, allowlist="0123456789", detail=1, paragraph=False)
        return [(t, float(c)) for _, t, c in out if 1 <= len(t) <= 2 and float(c) >= MIN_CONF]


def run(ctx: Ctx, p: Paths, videos_dir: Path, reader: Reader | None = None) -> dict:
    t0 = time.time()
    vid = ctx.params["videoId"]
    vpath = results.video_file(videos_dir, vid)
    vdir = results.vision_dir(videos_dir, vid)
    a = results.summary(vdir)
    if not a:
        raise VisionError("not_analyzed", "Este video todavía no está analizado.", "Analiza primero el video (balón y jugadores).", status=409)
    ctx.progress(0.01, "Cargando el lector de números")
    reader = reader or Reader(p)
    frames = results.all_frames(vdir)
    fps = float(a["video"].get("fps") or 30.0)
    plan = plan_samples(frames, fps)
    wanted: dict[int, list[tuple[int, int, list[float]]]] = defaultdict(list)
    for tid, samples in plan.items():
        for f, ms, box in samples:
            wanted[f].append((tid, ms, box))
    readings: dict[int, list[dict]] = defaultdict(list)
    colors: dict[int, list[list[float]]] = defaultdict(list)
    best_crop: dict[int, tuple[float, np.ndarray]] = {}
    out_dir = crops_dir(vdir)
    out_dir.mkdir(parents=True, exist_ok=True)
    for old in out_dir.glob("*.jpg"):
        old.unlink()
    cap = cv2.VideoCapture(str(vpath))
    order = sorted(wanted)
    n_crops, t_ocr = 0, 0.0
    try:
        pos = 0
        for k, fi in enumerate(order):
            if ctx.cancelled():
                raise Cancelled()
            if fi - pos > 30 or fi < pos:  # far ahead: seek; close: read through
                cap.set(cv2.CAP_PROP_POS_FRAMES, fi)
                pos = fi
            while pos < fi:
                cap.grab()
                pos += 1
            ok, img = cap.read()
            pos += 1
            if not ok:
                continue
            for tid, ms, box in wanted[fi]:
                crop = torso_crop(img, box)
                if crop is None:
                    continue
                n_crops += 1
                colors[tid].append(shirt_color(crop))
                size = (box[3] - box[1]) * img.shape[0]
                if tid not in best_crop or size > best_crop[tid][0]:
                    best_crop[tid] = (size, crop)
                t1 = time.perf_counter()
                got = reader.read(crop)
                t_ocr += time.perf_counter() - t1
                for number, conf in got:
                    name = f"{tid}_{ms}.jpg"
                    if sum(1 for r in readings[tid] if r.get("crop")) < KEEP_CROPS:
                        cv2.imwrite(str(out_dir / name), crop, [cv2.IMWRITE_JPEG_QUALITY, 88])
                    else:
                        name = None
                    readings[tid].append({"ms": ms, "number": number.lstrip("0") or "0", "conf": round(conf, 3), "crop": name})
            if k % 10 == 0:
                ctx.progress(0.05 + 0.9 * (k + 1) / max(1, len(order)), f"Leyendo números: {k + 1} de {len(order)} fotogramas")
    finally:
        cap.release()
    for tid, (_, crop) in best_crop.items():
        cv2.imwrite(str(out_dir / f"{tid}.jpg"), crop, [cv2.IMWRITE_JPEG_QUALITY, 85])

    # Colour groups over the tracks that have a colour, weighted by how long each track lasts.
    tids = [t for t in plan if colors.get(t)]
    pts = np.array([np.median(np.array(colors[t]), axis=0) for t in tids], np.float64) if tids else np.zeros((0, 3))
    wts = np.array([plan[t][-1][1] - plan[t][0][1] for t in tids], np.float64) + 1
    labels, centres = kmeans2(pts, wts) if len(tids) else (np.array([], int), np.zeros((2, 3)))
    # Two colours only if they really differ: one shirt colour split in two would invent teams.
    two = len(tids) >= 2 and float(_dist(centres[0], centres[1])) >= MIN_COLOR_GAP
    spread = [float(np.median(_dist(pts[labels == g], centres[g]))) if (labels == g).any() else 0.0 for g in (0, 1)]
    tracks = {}
    for i, tid in enumerate(tids):
        g = int(labels[i])
        dist = float(_dist(pts[i], centres[g]))
        obs = plan[tid]
        tracks[str(tid)] = {
            "startMs": obs[0][1], "endMs": obs[-1][1], "samples": len(obs), "readings": readings.get(tid, []), "proposal": vote(readings.get(tid, [])),
            "color": [round(float(v), 1) for v in pts[i]], "rgb": lab_to_rgb([float(v) for v in pts[i]]), "group": g if two else None,
            # Far from its group's centre (3× the group's typical spread): a libero, a referee, another shirt.
            "odd": bool(two and dist > max(10.0, 3 * spread[g])), "thumb": f"{tid}.jpg" if tid in best_crop else None,
        }
    out = {
        "schemaVersion": 1, "createdAt": now_iso(), "model": {"key": "numeros", "sha256": reader.sha},
        "analysis": {"finishedAt": a.get("finishedAt")},
        "params": {"minTrackMs": MIN_TRACK_MS, "samples": SAMPLES, "minReads": MIN_READS, "share": SHARE, "minConf": MIN_CONF, "torso": TORSO},
        "groups": [{"index": g, "lab": [round(float(v), 1) for v in centres[g]], "rgb": lab_to_rgb([float(v) for v in centres[g]]),
                    "tracks": int((labels == g).sum())} for g in (0, 1)] if two else [],
        "tracks": tracks,
        "stats": {"tracks": len(tracks), "withProposal": sum(1 for t in tracks.values() if t["proposal"]), "crops": n_crops,
                  "readings": sum(len(t["readings"]) for t in tracks.values()), "seconds": round(time.time() - t0, 1),
                  "msPerCrop": round(1000 * t_ocr / max(1, n_crops), 1), "device": gpu.device()},
    }
    write_json(file(vdir), out)
    gpu.free_memory()
    return {"videoId": vid, **out["stats"]}
