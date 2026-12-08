"""Analysis of a stored Videoteca video with the active model version (job kind «analyze», GPU lane).

Decoding runs in its own thread (bounded queue); detection runs in batches on the full frame; when the ball is
tracked but the full frame misses it, the model looks again in a crop around the Kalman prediction at native
resolution (ROI). Players go through ByteTrack, feet are projected on the court when the video is calibrated.
"""
from __future__ import annotations

import math
import queue
import threading
import time
from pathlib import Path

import cv2
import numpy as np

from .. import CLASSES, frames as frames_mod
from ..errors import VisionError
from ..jobs import Cancelled, Ctx
from ..store import Paths, now_iso, read_json
from . import calibration, results, runtime
from .ball import BallTracker, candidates, interpolate_gaps
from .players import PlayerTracker

BALL, PLAYER = CLASSES.index("ball"), CLASSES.index("player")
# conf: minimum score of any candidate; ballStartConf: to start (or restart) following the ball; playerConf: to track a player.
DEFAULTS = {"batch": 8, "roi": True, "roiSize": 384, "conf": 0.1, "ballStartConf": 0.35, "playerConf": 0.25, "maxGap": 12, "imgsz": None}


def _decoder(path: str, q: "queue.Queue", stop: threading.Event, stats: dict) -> None:
    cap = cv2.VideoCapture(path)
    i = 0
    try:
        while not stop.is_set():
            t0 = time.perf_counter()
            ok, img = cap.read()
            if not ok:
                break
            stats["decode"] += time.perf_counter() - t0
            q.put((i, int(cap.get(cv2.CAP_PROP_POS_MSEC) or 0), img))
            i += 1
    finally:
        cap.release()
        q.put(None)


def run(ctx: Ctx, p: Paths, videos_dir: Path) -> dict:
    q_ = {**DEFAULTS, **{k: v for k, v in ctx.params.items() if k in DEFAULTS}}
    vid = ctx.params["videoId"]
    path = results.video_file(videos_dir, vid)
    vdir = results.vision_dir(videos_dir, vid)
    info = frames_mod.probe(path)
    w, h = info["width"], info["height"]
    fps = info.get("fps") or 30.0
    duration = info.get("durationMs") or 0
    ctx.progress(0.0, "Cargando el modelo")
    model = runtime.load(p)
    cal = calibration.video_calibration(vdir)
    H = calibration.homography(cal, w, h) if cal else None

    writer = results.Writer(vdir)
    stop = threading.Event()
    q: "queue.Queue" = queue.Queue(maxsize=48)
    st = {"decode": 0.0, "infer": 0.0, "roi": 0.0, "roiCalls": 0, "roiFound": 0, "track": 0.0, "write": 0.0}
    dec = threading.Thread(target=_decoder, args=(str(path), q, stop, st), daemon=True)
    ball = BallTracker(w, h, float(q_["ballStartConf"]), fps)
    players = PlayerTracker(fps, (h, w))
    balls: list[tuple | None] = []
    n_players = 0
    frames_with_players = 0
    t_start = time.time()
    last_report = 0.0
    dec.start()
    try:
        done = False
        while not done:
            batch = []
            while len(batch) < q_["batch"]:
                item = q.get()
                if item is None:
                    done = True
                    break
                batch.append(item)
            if not batch:
                break
            if ctx.cancelled():
                raise Cancelled()
            t0 = time.perf_counter()
            dets, _ = runtime.predict(model, [b[2] for b in batch], imgsz=q_["imgsz"] or model.imgsz, conf=q_["conf"], classes=[BALL, PLAYER])
            st["infer"] += time.perf_counter() - t0
            for (i, ms, img), (xyxy, cf, cl) in zip(batch, dets):
                t1 = time.perf_counter()
                pred = ball.predicted()
                cands = candidates(xyxy[cl == BALL], cf[cl == BALL], "det")
                if q_["roi"] and pred is not None and not ball.near(cands):
                    box = ball.roi_box(int(q_["roiSize"]))
                    if box:
                        x1, y1, x2, y2 = box
                        t2 = time.perf_counter()
                        [(rx, rc, _)], _ = runtime.predict(model, [img[y1:y2, x1:x2]], imgsz=int(q_["roiSize"]), conf=q_["conf"], classes=[BALL])
                        st["roi"] += time.perf_counter() - t2
                        st["roiCalls"] += 1
                        roi_c = candidates(rx, rc, "roi", (x1, y1))
                        if ball.near(roi_c):
                            st["roiFound"] += 1
                        cands += roi_c
                state = ball.update(cands)
                balls.append(state)
                pm = (cl == PLAYER) & (cf >= q_["playerConf"])
                tracks = players.update(i, xyxy[pm], cf[pm])
                feet = calibration.to_court(H, np.array([[(b[0] + b[2]) / 2, b[3]] for _, b, _ in tracks])) if H is not None and tracks else None
                prow = []
                for k, (tid, b, s) in enumerate(tracks):
                    court = [round(float(feet[k][0]), 2), round(float(feet[k][1]), 2)] if feet is not None else [None, None]
                    prow.append([tid, round(float(b[0]) / w, 5), round(float(b[1]) / h, 5), round(float(b[2]) / w, 5), round(float(b[3]) / h, 5), round(s, 3), *court])
                n_players += len(prow)
                frames_with_players += 1 if prow else 0
                st["track"] += time.perf_counter() - t1
                t3 = time.perf_counter()
                writer.add(i, ms, _ball_row(state, w, h), prow)
                st["write"] += time.perf_counter() - t3
            now = time.time()
            if now - last_report > 1:
                last_report = now
                done_frames = len(balls)
                rate = done_frames / max(1e-6, now - t_start)
                pct = (batch[-1][1] / duration) if duration else 0
                ctx.progress(min(0.98, pct), f"{done_frames} fotogramas · {rate:.1f} fps", fps=round(rate, 1))
        if ctx.cancelled():
            raise Cancelled()
        # Second pass, only possible on a stored video: fill short gaps between two detections.
        filled_states, filled = interpolate_gaps(balls, int(q_["maxGap"]))
        writer.set_balls([(i, _ball_row(s, w, h)) for i, (a, s) in enumerate(zip(balls, filled_states)) if a is not s])
        n = len(balls)
        if not n:
            raise VisionError("empty_video", "El video no tiene fotogramas legibles.")
        msl = _frame_ms(writer)
        stats = _stats(filled_states, msl, fps, st, n, filled, frames_with_players, n_players, len(players.seen), time.time() - t_start, w)
        stats["stats"]["staticDropped"] = ball.static_drops
        analysis = {
            "schemaVersion": results.SCHEMA_VERSION, "videoId": vid, "status": "done", "label": ctx.params.get("label"),
            "model": model.describe(), "params": q_, "video": {**info, "frames": n},
            "calibration": {"present": bool(cal), "source": (cal or {}).get("source"), "profileId": (cal or {}).get("profileId")},
            "startedAt": ctx.job.get("startedAt"), "finishedAt": now_iso(), **stats,
        }
        analysis["validation"] = validate_against_labels(p, vid, filled_states, msl, w, h)
        writer.finish(analysis, players.seen)
        return {"videoId": vid, "version": model.version, "ballDetectedPct": stats["stats"]["ballDetectedPct"], "fps": stats["timing"]["fps"]}
    except BaseException:
        stop.set()
        writer.abort()
        raise
    finally:
        stop.set()
        while dec.is_alive():  # unblock the decoder if it waits on a full queue
            try:
                q.get_nowait()
            except queue.Empty:
                dec.join(0.05)


def _ball_row(s: tuple | None, w: int, h: int) -> list | None:
    if s is None:
        return None
    return [round(float(s[0]) / w, 5), round(float(s[1]) / h, 5), round(float(s[2]) / w, 5), round(float(s[3]) / h, 5), round(float(s[4]), 3), s[5]]


def _frame_ms(writer: results.Writer) -> list[int]:
    writer.flush()
    return [r[0] for r in writer.db.execute("SELECT ms FROM frames ORDER BY frame")]


def _stats(states, msl, fps, st, n, filled, frames_with_players, n_players, tracks, elapsed, width) -> dict:
    det = sum(1 for s in states if s and s[5] == "det")
    roi = sum(1 for s in states if s and s[5] == "roi")
    interp = sum(1 for s in states if s and s[5] == "interp")
    pred = sum(1 for s in states if s and s[5] == "pred")
    # Gaps: spans of ≥ 0.5 s with no detected / recovered / interpolated ball.
    gaps, start = [], None
    for i, s in enumerate(states + [("end",)]):
        seen = s is not None and len(s) > 5 and s[5] in ("det", "roi", "interp")
        if not seen and s != ("end",) and start is None:
            start = i
        if (seen or s == ("end",)) and start is not None:
            if (i - start) >= max(1, round(fps / 2)):
                gaps.append({"fromMs": msl[start], "toMs": msl[min(i, n) - 1], "frames": i - start})
            start = None
    gaps.sort(key=lambda g: g["frames"], reverse=True)
    # Jumps: between two consecutive frames the ball cannot cross 15 % of the picture (≈ 4 m at 30 fps on a
    # behind-the-court view): such a pair means one of the two detections is something else.
    jumps = []
    prev = None
    for i, s in enumerate(states):
        if s and s[5] in ("det", "roi"):
            if prev is not None and i - prev[0] == 1 and math.hypot(s[0] - prev[1][0], s[1] - prev[1][1]) > 0.15 * width:
                jumps.append({"ms": msl[i]})
            prev = (i, s)
    pct = lambda x: round(100 * x / n, 1)
    return {
        "stats": {"frames": n, "ballDetected": det + roi, "ballDetectedPct": pct(det + roi), "ballFullFramePct": pct(det),
                  "ballRoiRecovered": roi, "ballRoiPct": pct(roi), "ballInterpolated": interp, "ballInterpolatedPct": pct(interp),
                  "ballWithInterpolationPct": pct(det + roi + interp), "ballPredicted": pred,
                  "framesWithPlayersPct": pct(frames_with_players), "avgPlayers": round(n_players / n, 1), "tracks": tracks,
                  "gaps": gaps[:20], "gapCount": len(gaps), "jumps": jumps[:20], "jumpCount": len(jumps)},
        "timing": {"fps": round(n / max(1e-6, elapsed), 1), "seconds": round(elapsed, 1),
                   "decodeMs": round(1000 * st["decode"] / n, 2), "inferMs": round(1000 * st["infer"] / n, 2),
                   "roiMs": round(1000 * st["roi"] / max(1, st["roiCalls"]), 2), "roiCalls": st["roiCalls"], "roiHits": st["roiFound"],
                   "trackMs": round(1000 * st["track"] / n, 3), "writeMs": round(1000 * st["write"] / n, 3)},
    }


def validate_against_labels(p: Paths, vid: str, states, msl: list[int], w: int, h: int) -> dict | None:
    """Precision / recall of the ball on the frames of this video reviewed by hand in Entrenamiento (if any)."""
    from ..labels import read_label_file

    vids = {v["id"] for v in (read_json(p.videos_index, {}) or {}).values() if v.get("libraryId") == vid}
    if not vids:
        return None
    gt = [f for f in (read_json(p.frames_index, {}) or {}).values() if f["videoId"] in vids and f["status"] == "reviewed"]
    if not gt:
        return None
    arr = np.array(msl)
    tp = fp = fn = tn = 0
    for f in gt:
        k = int(np.argmin(np.abs(arr - f["ms"])))
        if abs(int(arr[k]) - f["ms"]) > 50:
            continue
        balls = [b for b in read_label_file(p.own_labels / f"{f['id']}.txt") if b["c"] == BALL]
        s = states[k] if k < len(states) else None
        got = s is not None and s[5] in ("det", "roi", "interp")
        if not balls:
            fp += 1 if got else 0
            tn += 0 if got else 1
            continue
        if not got:
            fn += 1
            continue
        # Hand-reviewed frames have at most one ball; be tolerant if a frame has several boxes.
        g = min(balls, key=lambda b: math.hypot(s[0] - (b["x"] + b["w"] / 2) * w, s[1] - (b["y"] + b["h"] / 2) * h))
        gx, gy = (g["x"] + g["w"] / 2) * w, (g["y"] + g["h"] / 2) * h
        tol = max(12.0, math.hypot(g["w"] * w, g["h"] * h))
        if math.hypot(s[0] - gx, s[1] - gy) <= tol:
            tp += 1
        else:
            fp += 1
            fn += 1
    compared = tp + fp + fn + tn
    if not compared:
        return None
    return {"framesCompared": compared, "tp": tp, "fp": fp, "fn": fn, "tn": tn,
            "precision": round(tp / (tp + fp), 3) if tp + fp else None, "recall": round(tp / (tp + fn), 3) if tp + fn else None}
