"""Analysis of a stored Videoteca video with the volleyball_analytics stack (job kind «analyze», GPU lane).

Decoding runs in its own thread (bounded queue). Per batch of frames:
- the ball: the stack's ball model (YOLOv8n-seg) on the full frame; when the ball is tracked but the full frame misses
  it, the model looks again in a crop around the Kalman prediction at native resolution (ROI);
- the players: yolo11l-pose (persons), through ByteTrack; feet projected on the court when the video is calibrated;
- the game state: every second of video becomes one window (16 frames, the whole picture at 224×224) that VideoMAE
  classifies as service / play / no-play → <video>.vision/gamestate.json (segments and rallies: gamestate/segments.py).
"""
from __future__ import annotations

import math
import queue
import threading
import time
from pathlib import Path

import cv2
import numpy as np

from .. import CLASSES, gamestate, stack
from ..errors import VisionError
from ..gamestate import preprocess as gs_pre
from ..jobs import Cancelled, Ctx
from ..store import Paths, now_iso, write_json
from . import calibration, results, runtime
from .ball import BallTracker, candidates, interpolate_gaps
from .players import PlayerTracker

BALL, PLAYER = CLASSES.index("ball"), CLASSES.index("player")
COURT_MARGIN = (1.5, 3.0)  # metres beyond the side lines / the end lines (servers stand behind the end line)
# conf: minimum score of any candidate; ballStartConf: to start (or restart) following the ball; playerConf: to track a player.
# gameState: classify the game state when its model is downloaded; gsBatch: windows per VideoMAE call.
DEFAULTS = {"batch": 8, "roi": True, "roiSize": 384, "conf": 0.1, "ballStartConf": 0.35, "playerConf": 0.25, "maxGap": 12, "imgsz": None,
            "gameState": True, "gsBatch": 4}


class FrameProcessor:
    """Ball and players of a batch of frames (shared by the analysis of a stored video and the live mode):
    - the ball: the ball model on the full frame; when the Kalman predicts the ball and the full frame misses it, the
      model looks again in a crop around the prediction at native resolution (ROI);
    - the players: the person model through ByteTrack; with a calibration, only the persons whose feet are on the
      court (plus a margin for the zones behind the lines) are followed, and their feet get court coordinates.
    `process(batch)` → per frame (frame index, ms, ball state, player rows) with rows [track, x1, y1, x2, y2, conf, cx, cy]."""

    def __init__(self, model, pmodel, w: int, h: int, fps: float, H, q: dict, st: dict):
        self.model, self.pmodel, self.w, self.h, self.H, self.q, self.st = model, pmodel, w, h, H, q, st
        self.ball = BallTracker(w, h, float(q["ballStartConf"]), fps)
        self.players = PlayerTracker(fps, (h, w))
        for k in ("offCourt", "infer", "players", "roi", "roiCalls", "roiFound", "track"):
            st.setdefault(k, 0)

    def process(self, batch: list[tuple[int, int, np.ndarray]]) -> list[tuple[int, int, tuple | None, list[list]]]:
        q, st, w, h, H = self.q, self.st, self.w, self.h, self.H
        t0 = time.perf_counter()
        imgs = [b[2] for b in batch]
        dets, _ = runtime.predict(self.model, imgs, imgsz=q["imgsz"] or self.model.imgsz, conf=q["conf"], classes=[BALL])
        st["infer"] += time.perf_counter() - t0
        t0 = time.perf_counter()
        pdets, _ = runtime.predict(self.pmodel, imgs, conf=min(float(q["playerConf"]), 0.25), classes=[PLAYER])
        st["players"] += time.perf_counter() - t0
        out = []
        for (i, ms, img), (xyxy, cf, cl), (pxy, pcf, pcl) in zip(batch, dets, pdets):
            t1 = time.perf_counter()
            pred = self.ball.predicted()
            cands = candidates(xyxy[cl == BALL], cf[cl == BALL], "det")
            if q["roi"] and pred is not None and not self.ball.near(cands):
                box = self.ball.roi_box(int(q["roiSize"]))
                if box:
                    x1, y1, x2, y2 = box
                    t2 = time.perf_counter()
                    [(rx, rc, _)], _ = runtime.predict(self.model, [img[y1:y2, x1:x2]], imgsz=int(q["roiSize"]), conf=q["conf"], classes=[BALL])
                    st["roi"] += time.perf_counter() - t2
                    st["roiCalls"] += 1
                    roi_c = candidates(rx, rc, "roi", (x1, y1))
                    if self.ball.near(roi_c):
                        st["roiFound"] += 1
                    cands += roi_c
            state = self.ball.update(cands)
            pm = (pcl == PLAYER) & (pcf >= q["playerConf"])
            pxy_, pcf_ = pxy[pm], pcf[pm]
            if H is not None and len(pxy_):
                # A generic person model also sees referees, bench and crowd: with a calibration, only the persons
                # whose feet are on the court (plus a margin for the zones behind the lines) are followed.
                on = calibration.to_court(H, np.array([[(b[0] + b[2]) / 2, b[3]] for b in pxy_]))
                keep = (on[:, 0] >= -COURT_MARGIN[0]) & (on[:, 0] <= 9 + COURT_MARGIN[0]) & (on[:, 1] >= -COURT_MARGIN[1]) & (on[:, 1] <= 18 + COURT_MARGIN[1])
                st["offCourt"] += int((~keep).sum())
                pxy_, pcf_ = pxy_[keep], pcf_[keep]
            tracks = self.players.update(i, pxy_, pcf_)
            feet = calibration.to_court(H, np.array([[(b[0] + b[2]) / 2, b[3]] for _, b, _ in tracks])) if H is not None and tracks else None
            prow = []
            for k, (tid, b, s) in enumerate(tracks):
                court = [round(float(feet[k][0]), 2), round(float(feet[k][1]), 2)] if feet is not None else [None, None]
                prow.append([tid, round(float(b[0]) / w, 5), round(float(b[1]) / h, 5), round(float(b[2]) / w, 5), round(float(b[3]) / h, 5), round(s, 3), *court])
            st["track"] += time.perf_counter() - t1
            out.append((i, ms, state, prow))
        return out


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
    info = results.probe(path)
    w, h = info["width"], info["height"]
    fps = info.get("fps") or 30.0
    duration = info.get("durationMs") or 0
    ctx.progress(0.0, "Cargando los modelos")
    model = runtime.load(p, "balon")
    pmodel = runtime.load(p, "jugadores")
    gs_model = None
    if q_["gameState"] and stack.present(p, "estado") and gamestate.available():
        gs_model = gamestate.load(p)
    win = gs_pre.window_frames(fps)
    picks = set(gs_pre.sample_indices(win))
    gs_buf: dict[int, list] = {}     # window index → preprocessed frames
    gs_ready: list[tuple[int, int]] = []  # (window index, frames in it)
    gs_windows: list[dict] = []
    gs_ms: dict[int, list[int]] = {}
    cal = calibration.video_calibration(vdir)
    H = calibration.homography(cal, w, h) if cal else None

    writer = results.Writer(vdir)
    stop = threading.Event()
    q: "queue.Queue" = queue.Queue(maxsize=48)
    st = {"offCourt": 0, "decode": 0.0, "infer": 0.0, "players": 0.0, "roi": 0.0, "roiCalls": 0, "roiFound": 0, "track": 0.0, "write": 0.0, "gs": 0.0, "gsWindows": 0}

    def classify_ready(final: bool = False):
        """VideoMAE on the complete windows (in small batches); the last, partial window at the end."""
        while gs_ready and (final or len(gs_ready) >= int(q_["gsBatch"])):
            chunk, gs_ready[:] = gs_ready[:int(q_["gsBatch"])], gs_ready[int(q_["gsBatch"]):]
            t = time.perf_counter()
            xs = np.stack([np.stack([gs_buf[k][j] for j in gs_pre.sample_indices(len(gs_buf[k]))]) for k, _ in chunk])
            for (k, _), r in zip(chunk, gs_model.classify(xs)):
                ms = gs_ms[k]
                gs_windows.append({"i": k, "startMs": ms[0], "endMs": ms[1], **r})
                del gs_buf[k]
            st["gs"] += time.perf_counter() - t
            st["gsWindows"] += len(chunk)
    dec = threading.Thread(target=_decoder, args=(str(path), q, stop, st), daemon=True)
    fp = FrameProcessor(model, pmodel, w, h, fps, H, q_, st)
    ball, players = fp.ball, fp.players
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
            if gs_model is not None:
                for i, ms, img in batch:
                    k, j = divmod(i, win)
                    if j in picks:
                        gs_buf.setdefault(k, []).append(gs_pre.frame_to_input(img))
                    m = gs_ms.setdefault(k, [ms, ms])
                    m[1] = ms + int(1000 / fps)
                    if j == win - 1:
                        gs_ready.append((k, win))
                classify_ready()
            for i, ms, state, prow in fp.process(batch):
                balls.append(state)
                n_players += len(prow)
                frames_with_players += 1 if prow else 0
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
        if gs_model is not None:
            last = max(gs_buf) if gs_buf else None
            # The last, partial second is classified only if it has at least half of its 16 frames.
            if last is not None and all(k != last for k, _ in gs_ready) and len(gs_buf[last]) >= gs_pre.FRAMES // 2:
                gs_ready.append((last, len(gs_buf[last])))
            gs_ready[:] = [x for x in gs_ready if x[0] in gs_buf]
            classify_ready(final=True)
        # Second pass, only possible on a stored video: fill short gaps between two detections.
        filled_states, filled = interpolate_gaps(balls, int(q_["maxGap"]))
        writer.set_balls([(i, _ball_row(s, w, h)) for i, (a, s) in enumerate(zip(balls, filled_states)) if a is not s])
        n = len(balls)
        if not n:
            raise VisionError("empty_video", "El video no tiene fotogramas legibles.")
        msl = _frame_ms(writer)
        stats = _stats(filled_states, msl, fps, st, n, filled, frames_with_players, n_players, len(players.seen), time.time() - t_start, w)
        stats["stats"]["staticDropped"] = ball.static_drops
        stats["stats"]["offCourtDropped"] = st["offCourt"]
        gs_out = None
        if gs_model is not None and gs_windows:
            gs_windows.sort(key=lambda x: x["i"])
            gs_out = {"schemaVersion": 1, "model": {"key": "estado", "sha256": gs_model.sha256, "half": gs_model.half, "device": gs_model.device},
                      "windowS": gs_pre.WINDOW_S, "framesPerWindow": win, "sampled": gs_pre.FRAMES, "createdAt": now_iso(),
                      "windows": [{k_: v for k_, v in x.items() if k_ != "i"} for x in gs_windows],
                      "corrections": (gamestate.read(vdir) or {}).get("corrections") or []}
            stats["timing"]["gameStateMsPerWindow"] = round(1000 * st["gs"] / max(1, st["gsWindows"]), 1)
            stats["stats"]["gameStateWindows"] = len(gs_windows)
        analysis = {
            "schemaVersion": results.SCHEMA_VERSION, "videoId": vid, "status": "done", "label": ctx.params.get("label"),
            "model": {**model.describe(), "version": "volleyball_analytics"}, "stack": stack.signature(p),
            "models": {"balon": model.describe(), "jugadores": pmodel.describe(), "estado": gs_out["model"] if gs_out else None},
            "params": q_, "video": {**info, "frames": n},
            "calibration": {"present": bool(cal), "source": (cal or {}).get("source"), "profileId": (cal or {}).get("profileId")},
            "startedAt": ctx.job.get("startedAt"), "finishedAt": now_iso(), **stats,
        }
        writer.finish(analysis, players.seen)
        if gs_out:  # (without the game-state model, a gamestate.json from before stays, with your corrections)
            write_json(gamestate.file(vdir), gs_out)
        return {"videoId": vid, "ballDetectedPct": stats["stats"]["ballDetectedPct"], "fps": stats["timing"]["fps"],
                "gameStateWindows": len(gs_windows) if gs_out else 0}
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
                   "playersMs": round(1000 * st["players"] / n, 2),
                   "roiMs": round(1000 * st["roi"] / max(1, st["roiCalls"]), 2), "roiCalls": st["roiCalls"], "roiHits": st["roiFound"],
                   "trackMs": round(1000 * st["track"] / n, 3), "writeMs": round(1000 * st["write"] / n, 3)},
    }
