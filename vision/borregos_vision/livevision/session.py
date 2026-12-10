"""One live session: the recording of a camera while the match is played → game state, ball, players, actions as
suggestions for the scouter.

Threads: the reader follows the growing file (FFmpeg), a decoder groups frames into 1 s windows, the worker
processes windows in order:
1. the game state (VideoMAE) classifies the window — it is the gate: only a window in «saque» or «juego» (or the one
   right after, so the end of a rally is not cut) goes through the heavy models; the rest is skipped;
2. ball (with the ROI search) and players (ByteTrack, court filter with the camera's calibration) — the same
   processing as the analysis of a stored video (pipeline.analyze.FrameProcessor);
3. contacts on the last seconds of ball trajectory, once they are 0.4 s old (the fit needs what comes after the
   touch); each contact is tied to its player and side, the action model looks around it, and it becomes a candidate
   exactly as in the actions job (actions.job.finish_candidate): the app names it with the same rally rules;
4. the shirt number of the players on screen (EasyOCR, a few crops per second, voted per track) when the optional
   reader is installed: it only proposes.

If processing falls behind by more than `maxLagMs`, the oldest waiting windows are dropped (and counted): live
suggestions are worth little when late; the stored video can be analysed completely afterwards.

Everything goes out as numbered events (window, candidate, rallies, number, status) that the server relays to the
devices of the match. Nothing is written to the match here.
"""
from __future__ import annotations

import collections
import os
import threading
import time
from pathlib import Path

import cv2
import numpy as np

from .. import components, gamestate, stack
from ..actions import contacts, detector, engines
from ..actions import calibration as action_calibration
from ..actions import chain as chain_mod
from ..actions import job as actions_job
from ..errors import VisionError
from ..gamestate import preprocess as gs_pre
from ..gamestate import segments as gs_seg
from ..pipeline import analyze, calibration, results
from ..players import numbers
from ..store import Paths, now_iso, write_json
from .reader import GrowingReader

PLAY = ("service", "play")
DEFAULTS = {**{k: analyze.DEFAULTS[k] for k in ("batch", "roi", "roiSize", "conf", "ballStartConf", "playerConf", "imgsz")},
            # How far behind before windows are dropped; VISION_LIVE_MAX_LAG_MS changes it (slow machines, tests).
            "fps": 30.0, "maxWidth": 1280, "maxLagMs": int(os.environ.get("VISION_LIVE_MAX_LAG_MS") or 4000), "lookaheadMs": 400, "detConf": 0.25,
            "contactThreshold": contacts.THRESHOLD, "ocr": True, "ocrPerWindow": 3}
LIMITS = {"fps": (5, 60), "maxWidth": (320, 1920), "maxLagMs": (1000, 600_000), "lookaheadMs": (200, 2000), "detConf": (0.01, 0.95),
          "contactThreshold": (0.02, 0.5), "ocrPerWindow": (0, 20), "batch": (1, 32)}
RECENT_S = 4.0        # ball trajectory kept for the contact search
IMAGES_S = 1.5        # pictures kept for the action model around a contact (0.5 s before, 0.25 s after)
DET_WIDTH = 960       # those pictures are kept at this width (the action model works at 640)
MAX_EVENTS = 20_000
_READERS: dict[str, "numbers.Reader"] = {}   # EasyOCR, once per weights (loading it takes seconds)
_READERS_LOCK = threading.Lock()


def ocr_reader(p: Paths) -> "numbers.Reader":
    with _READERS_LOCK:
        sha = stack.sha_of(p, "numeros")
        if sha not in _READERS:
            _READERS.clear()
            _READERS[sha] = numbers.Reader(p)
        return _READERS[sha]


def warm(p: Paths, ocr: bool = True) -> dict:
    """Loads the models of a live session ahead (they stay in memory): switching live vision on before the set means
    the first seconds of the recording are not spent loading. Returns what was loaded and how long it took."""
    from ..pipeline import runtime

    t0 = time.time()
    done, notes = [], []
    for key in ("balon", "jugadores"):
        runtime.load(p, key)
        done.append(key)
    if stack.present(p, "estado") and gamestate.available():
        gamestate.load(p)
        done.append("estado")
    if engines.available(p):
        engines.load_detector(p, engines.KEY)
        done.append("acciones")
    if ocr and stack.present(p, "numeros") and components.installed("numeros"):
        try:
            ocr_reader(p)
            done.append("numeros")
        except VisionError as e:
            notes.append(e.message)
    return {"loaded": done, "notes": notes, "seconds": round(time.time() - t0, 1)}


def options(body: dict | None) -> dict:
    q = {**DEFAULTS, **{k: v for k, v in (body or {}).items() if k in DEFAULTS}}
    for k, (lo, hi) in LIMITS.items():
        try:
            q[k] = type(DEFAULTS[k])(q[k])
        except (TypeError, ValueError):
            raise VisionError("bad_param", f"{k}: no es un número válido.")
        if not lo <= q[k] <= hi:
            raise VisionError("bad_param", f"{k}: debe estar entre {lo} y {hi}.")
    q["ocr"] = bool(q["ocr"])
    return q


class Session:
    def __init__(self, p: Paths, videos_dir: Path, video_id: str, match_id: str | None, params: dict | None = None,
                 camera_profile: str | None = None):
        self.p, self.videos_dir, self.vid, self.match_id = p, videos_dir, video_id, match_id
        self.q = options(params)
        self.path = results.video_file(videos_dir, video_id)
        self.vdir = results.vision_dir(videos_dir, video_id)
        self.camera_profile = camera_profile
        self.reader = GrowingReader(self.path, self.q["fps"], self.q["maxWidth"])
        self.lock = threading.Lock()
        self.events: list[dict] = []
        self.seq = 0
        self.status = {"videoId": video_id, "matchId": match_id, "state": "starting", "startedAt": now_iso(), "endedAt": None,
                       "error": None, "notes": [], "models": {}, "decodedMs": 0, "processedMs": 0, "lagMs": 0, "fps": None,
                       "framesProcessed": 0, "windows": 0, "windowsPlayed": 0, "windowsGated": 0, "windowsDropped": 0,
                       "candidates": 0, "gameState": None, "timing": {}}
        self.windows: list[dict] = []
        self.cands: list[dict] = []
        self.rallies: list[dict] = []
        self.numbers: dict[str, dict] = {}
        self._readings: dict[str, list[dict]] = collections.defaultdict(list)
        self._recent: collections.deque = collections.deque()
        self._images: collections.OrderedDict = collections.OrderedDict()
        self._players_at: dict[int, list] = {}
        self._last_contact_ms = -10_000
        self._prev_state: str | None = None
        self._queue: collections.deque = collections.deque()
        self._q_cv = threading.Condition()
        self._decoded_all = False
        self._st: dict = {}
        self._rate: collections.deque = collections.deque(maxlen=120)
        self._thread = threading.Thread(target=self._run, daemon=True, name=f"vivo-{video_id[:8]}")

    # ───── events ─────
    def _emit(self, kind: str, data) -> None:
        with self.lock:
            self.seq += 1
            self.events.append({"seq": self.seq, "kind": kind, "data": data})
            del self.events[:-MAX_EVENTS]

    def _set(self, **kw) -> None:
        with self.lock:
            self.status.update(kw)

    def events_after(self, after: int, limit: int = 500) -> dict:
        with self.lock:
            ev = [e for e in self.events if e["seq"] > after][:limit]
            return {"seq": self.seq, "status": dict(self.status), "events": ev}

    def chain(self) -> dict:
        """Everything so far, in the shape of chain.json (the app decodes it with the same rally rules)."""
        with self.lock:
            return {**self._chain_head, "createdAt": now_iso(), "candidates": list(self.cands), "rallies": list(self.rallies),
                    "outOfPlay": [c["id"] for c in self.cands if "fuera de juego" in c["flags"]],
                    "numbers": dict(self.numbers), "windows": list(self.windows), "status": dict(self.status), "seq": self.seq}

    # ───── lifecycle ─────
    def start(self) -> None:
        self._chain_head = {"schemaVersion": chain_mod.SCHEMA, "videoId": self.vid, "live": True,
                            "engine": {"mode": "combined", "detector": None, "detectors": [], "digCovered": False, "gameState": None},
                            "video": None, "view": "desconocida", "calibrated": False, "reliability": None, "params": self.q, "flags": []}
        self._thread.start()

    def end(self) -> None:
        """The recording ended: the reader takes the rest of the file now; the windows already decoded are still processed."""
        self.reader.end()
        if self.status["state"] in ("starting", "loading", "running"):
            self._set(state="ending")

    def running(self) -> bool:
        return self._thread.is_alive()

    def join(self, timeout: float | None = None) -> None:
        self._thread.join(timeout)

    # ───── worker ─────
    def _load(self) -> None:
        from ..pipeline import runtime

        p = self.p
        self._set(state="loading")
        self.model = runtime.load(p, "balon")
        self.pmodel = runtime.load(p, "jugadores")
        models = {"balon": self.model.describe(), "jugadores": self.pmodel.describe()}
        notes = []
        self.gs = None
        if stack.present(p, "estado") and gamestate.available():
            self.gs = gamestate.load(p)
            models["estado"] = {"sha256": self.gs.sha256, "device": self.gs.device}
        else:
            notes.append("Sin estado de juego: no hay compuerta y todo el video pasa por los modelos.")
        self.det, self.det_keys, self.infos, self.partial = None, [], {}, {}
        if engines.available(p):
            key = engines.KEY
            self.det = engines.load_detector(p, key)
            self.det_keys, self.infos = [key], {key: engines.info(p, key)}
            self.partial = {key: self.infos[key].get("partial") or {}}
            models["acciones"] = {"sha256": self.infos[key]["sha256"]}
        else:
            notes.append("Sin el modelo de acciones: los toques salen sin nombre de acción.")
        self.ocr = None
        if self.q["ocr"] and self.q["ocrPerWindow"] > 0 and stack.present(p, "numeros") and components.installed("numeros"):
            try:
                self.ocr = ocr_reader(p)
                models["numeros"] = {"sha256": self.ocr.sha}
            except VisionError as e:
                notes.append(f"Números de camiseta: {e.message}")
        # The camera's calibration (a saved camera): court filter, sides, view. It also stays on the video.
        self.cal = None
        if self.camera_profile:
            prof = calibration.get_profile(p, self.camera_profile)
            self.cal = {**prof, "source": "profile", "profileId": prof["id"], "profileName": prof["name"]}
            calibration.save_video_calibration(self.vdir, self.cal)
        else:
            notes.append("Sin cámara calibrada: las acciones salen sin lado (el equipo lo eliges tú).")
        self.view = actions_job.view_of(self.cal)
        self.rel = actions_job.reliability(p, "combined", self.det_keys, self.view)
        self.fac = {k: actions_job._engine_factors(p, k)[0] for k in self.det_keys}
        flags = [f"{self.infos[k]['label']}: sin validar en tus videos (cuenta ×{self.infos[k]['unvalidated']})"
                 for k in self.det_keys if self.infos[k].get("unvalidated", 1.0) < 1.0 and not actions_job._engine_factors(p, k)[1]]
        if not self.gs:
            flags.append("sin estado de juego")
        dinfo = [{"key": k, "label": self.infos[k]["label"], "sha256": self.infos[k]["sha256"], "imgsz": self.infos[k]["imgsz"],
                  "partial": self.infos[k].get("partial") or {}} for k in self.det_keys]
        self._chain_head.update({
            "engine": {"mode": "combined", "detector": ({k: v for k, v in dinfo[0].items() if k in ("key", "label", "sha256", "imgsz")} if dinfo else None),
                       "detectors": dinfo, "digCovered": False, "gameState": {"sha256": self.gs.sha256, "rallies": 0} if self.gs else None},
            "view": self.view, "calibrated": bool(self.cal), "reliability": self.rel, "flags": flags,
            # Your measured thresholds (actions/calibration.py): live suggestions are automatic or doubtful as in the Videoteca.
            "calibration": action_calibration.current(self.videos_dir)})
        self._set(models=models, notes=notes)

    def _decode(self) -> None:
        win = gs_pre.window_frames(self.q["fps"])
        buf: list = []
        try:
            for i, ms, img in self.reader.frames():
                buf.append((i, ms, img))
                self._set(decodedMs=ms)
                if len(buf) == win:
                    self._push(buf)
                    buf = []
            if len(buf) >= max(1, win // 2):
                self._push(buf)
        finally:
            with self._q_cv:
                self._decoded_all = True
                self._q_cv.notify_all()

    def _push(self, frames: list) -> None:
        with self._q_cv:
            self._queue.append(frames)
            self._q_cv.notify_all()

    def _next_window(self) -> list | None:
        with self._q_cv:
            while not self._queue and not self._decoded_all:
                self._q_cv.wait(0.5)
            if not self._queue:
                return None
            # Falling behind: live suggestions are only useful on time — drop the oldest waiting windows.
            backlog_ms = 1000 * (len(self._queue) - 1)
            dropped = 0
            while len(self._queue) > 1 and backlog_ms > self.q["maxLagMs"]:
                self._queue.popleft()
                backlog_ms -= 1000
                dropped += 1
            frames = self._queue.popleft()
        if dropped:
            with self.lock:
                self.status["windowsDropped"] += dropped
            self._recent.clear()
            self._images.clear()
        return frames

    def _run(self) -> None:
        try:
            self._load()
            self.reader.start()
            self._set(state="running" if not self.reader.ended else "ending")
            dec = threading.Thread(target=self._decode, daemon=True, name="vivo-decode")
            dec.start()
            fp = None
            while True:
                frames = self._next_window()
                if frames is None:
                    break
                if fp is None:
                    h, w = frames[0][2].shape[:2]
                    H = calibration.homography(self.cal, w, h) if self.cal else None
                    fp = analyze.FrameProcessor(self.model, self.pmodel, w, h, self.q["fps"], H, self.q, self._st)
                    self.w, self.h = w, h
                    with self.lock:
                        self._chain_head["video"] = {"width": w, "height": h, "fps": self.q["fps"]}
                self._window(frames, fp)
            if self.reader.error:
                raise VisionError("live_reader", self.reader.error)
            self._set(state="ended", endedAt=now_iso())
        except VisionError as e:
            self._set(state="error", error={"code": e.code, "message": e.message, "hint": e.hint}, endedAt=now_iso())
        except Exception as e:  # noqa: BLE001
            self._set(state="error", error={"code": "internal", "message": f"{type(e).__name__}: {e}", "hint": None}, endedAt=now_iso())
        finally:
            self.reader.close()
            self._emit("status", dict(self.status))
            try:
                write_json(self.vdir / "vivo.json", self.chain())
            except Exception:  # noqa: BLE001
                pass

    def _window(self, frames: list, fp) -> None:
        q, fps = self.q, self.q["fps"]
        t0 = time.perf_counter()
        start_ms, end_ms = frames[0][1], frames[-1][1] + int(round(1000 / fps))
        state = None
        if self.gs is not None:
            t = time.perf_counter()
            xs = np.stack([gs_pre.frame_to_input(frames[j][2]) for j in gs_pre.sample_indices(len(frames))])[None]
            r = self.gs.classify(xs)[0]
            state = r["state"]
            win = {"startMs": start_ms, "endMs": end_ms, **r}
            self.windows.append(win)
            self._timing("gameStateMs", time.perf_counter() - t)
            self._emit("window", win)
        gate = self.gs is None or state in PLAY or self._prev_state in PLAY
        self._prev_state = state
        with self.lock:
            self.status["windows"] += 1
            self.status["gameState"] = state
        if not gate:
            # «Sin juego»: no ball, players or actions — and the ball trajectory starts again with the next rally.
            with self.lock:
                self.status["windowsGated"] += 1
            self._recent.clear()
            self._images.clear()
            self._update_rallies()
            self._finish_window(frames, t0, processed=0)
            return
        n = 0
        for k in range(0, len(frames), q["batch"]):
            batch = frames[k:k + q["batch"]]
            for (i, ms, state_b, prow), (_, _, img) in zip(fp.process(batch), batch):
                self._recent.append({"f": i, "ms": ms, "b": analyze._ball_row(state_b, self.w, self.h), "p": prow})
                self._players_at[i] = prow
                s = DET_WIDTH / img.shape[1]
                self._images[i] = cv2.resize(img, None, fx=s, fy=s, interpolation=cv2.INTER_AREA) if s < 1 else img
                n += 1
        last_ms = frames[-1][1]
        while self._recent and self._recent[0]["ms"] < last_ms - RECENT_S * 1000:
            old = self._recent.popleft()
            self._players_at.pop(old["f"], None)
        while self._images and next(iter(self._images)) < frames[-1][0] - IMAGES_S * fps:
            self._images.popitem(last=False)
        with self.lock:
            self.status["windowsPlayed"] += 1
        self._contacts(last_ms)
        self._read_numbers(frames)
        self._update_rallies()
        self._finish_window(frames, t0, processed=n)

    def _finish_window(self, frames: list, t0: float, processed: int) -> None:
        now = time.time()
        self._rate.append((now, len(frames)))
        span = now - self._rate[0][0] if len(self._rate) > 1 else time.perf_counter() - t0
        fps = round(sum(n for _, n in list(self._rate)[1:]) / span, 1) if len(self._rate) > 1 and span > 0 else None
        started = self.reader.first_bytes_at
        lag = int(max(0.0, (now - started) * 1000 - frames[-1][1])) if started else 0
        with self.lock:
            self.status.update(processedMs=frames[-1][1], lagMs=lag, fps=fps)
            self.status["framesProcessed"] += processed
            self.status["timing"]["windowMs"] = round(1000 * (time.perf_counter() - t0), 1)
            for k in ("infer", "players", "roi", "track"):
                if self.status["framesProcessed"]:
                    self.status["timing"][f"{k}Ms"] = round(1000 * self._st.get(k, 0.0) / self.status["framesProcessed"], 2)
        if self.status["windows"] % 2 == 0:
            self._emit("status", dict(self.status))

    def _timing(self, key: str, seconds: float) -> None:
        with self.lock:
            t = self.status["timing"]
            t[key] = round(1000 * seconds if key not in t else 0.8 * t[key] + 0.2 * 1000 * seconds, 1)

    def _in_play(self, ms: int) -> bool:
        if not self.windows:
            return True
        segs = gs_seg.segments(gs_seg.smooth(self.windows))
        return gs_seg.state_at(segs, ms) in ("service", "play", None)

    def _contacts(self, last_ms: int) -> None:
        recent = list(self._recent)
        if len(recent) < 8:
            return
        horizon = last_ms - self.q["lookaheadMs"]
        fps = self.q["fps"]
        for c in contacts.find(recent, fps, self.w, self.h, self.q["contactThreshold"]):
            if c["ms"] > horizon or c["ms"] <= self._last_contact_ms + contacts.MIN_GAP_S * 1000:
                continue
            self._last_contact_ms = c["ms"]
            c.update(contacts.attribute(c, self._players_at.get(c["frame"], [])))
            c["kind"] = "contacto" if c["track"] is not None else "sin-jugador"
            if self.det is not None and c["kind"] == "contacto":
                t = time.perf_counter()
                before, after, stride = round(0.5 * fps), round(0.25 * fps), max(1, round(fps / 15))
                fis = [fi for fi in range(c["frame"] - before, c["frame"] + after + 1, stride) if fi in self._images]
                by = {}
                if fis:
                    preds = detector._predict(self.det, [self._images[fi] for fi in fis], self.q["detConf"])
                    by = {fi: detector.tie(d, self._players_at.get(fi, [])) for fi, d in zip(fis, preds)}
                key = self.det_keys[0]
                c["dets"] = {key: detector.window_scores(by, fis, c["track"], c["ball"])}
                c["det"] = actions_job.fuse_detectors(c["dets"], self.partial)
                self._timing("actionsMs", time.perf_counter() - t)
            actions_job.finish_candidate(c, f"v{len(self.cands) + 1:04d}", rel=self.rel, fac=self.fac, partial=self.partial, view=self.view,
                                         mode="combined", in_play=self._in_play(c["ms"]), infos=self.infos, det_keys=self.det_keys)
            with self.lock:
                self.cands.append(c)
                self.status["candidates"] = len(self.cands)
            self._emit("candidate", c)

    def _read_numbers(self, frames: list) -> None:
        if self.ocr is None:
            return
        t = time.perf_counter()
        i, _, img = frames[len(frames) // 2]
        rows = sorted(self._players_at.get(i, []), key=lambda r: (len(self._readings[str(r[0])]), -(r[4] - r[2])))
        done = 0
        for row in rows:
            if done >= self.q["ocrPerWindow"]:
                break
            tid = str(row[0])
            if self.numbers.get(tid, {}).get("reads", 0) >= 6:
                continue  # settled
            crop = numbers.torso_crop(img, row[1:5])
            if crop is None:
                continue
            done += 1
            for num, conf in self.ocr.read(crop):
                self._readings[tid].append({"number": num, "conf": conf})
            v = numbers.vote(self._readings[tid])
            old = self.numbers.get(tid)
            if v and (not old or old["number"] != v["number"] or v["reads"] != old["reads"]):
                self.numbers[tid] = v
                self._emit("number", {"track": int(tid), **v})
        if done:
            self._timing("numbersMs", time.perf_counter() - t)

    def _update_rallies(self) -> None:
        in_seq = [c for c in self.cands if c["kind"] not in ("sin-jugador", "sin-contacto") and "fuera de juego" not in c["flags"]]
        if self.windows:
            # Windows dropped for being late leave holes: a rally never spans one (each stretch of consecutive
            # windows is summarised on its own, and a rally cut by a hole says so).
            runs: list[list[dict]] = []
            for w in self.windows:
                if runs and w["startMs"] - runs[-1][-1]["endMs"] <= 100:
                    runs[-1].append(w)
                else:
                    runs.append([w])
            rallies = []
            for n, run in enumerate(runs):
                summ = gs_seg.summarize(run)
                last_run = n == len(runs) - 1
                open_last = last_run and bool(summ["segments"]) and summ["segments"][-1]["state"] != "no-play"
                for k, r in enumerate(summ["rallies"]):
                    ids = [c["id"] for c in in_seq if r["startMs"] - 300 <= c["ms"] <= r["endMs"] + 300]
                    flags = list(r.get("flags") or [])
                    if open_last and k == len(summ["rallies"]) - 1:
                        flags.append("en curso")
                    elif r["endMs"] >= run[-1]["endMs"] and not last_run:
                        flags.append("cortado por retraso")
                    if n > 0 and r["startMs"] <= run[0]["startMs"] and r.get("serviceMs") is None:
                        flags.append("cortado por retraso")
                    rallies.append({"startMs": r["startMs"], "endMs": r["endMs"], "serviceMs": r.get("serviceMs"), "flags": sorted(set(flags)), "ids": ids})
            rallies = [r for r in rallies if r["ids"] or "en curso" in r["flags"]]
        else:
            # Without the game state: touches more than 2.5 s apart start a new rally.
            rallies, cur = [], []
            for c in in_seq:
                if cur and c["ms"] - cur[-1]["ms"] > 2500:
                    rallies.append(cur)
                    cur = []
                cur.append(c)
            if cur:
                rallies.append(cur)
            rallies = [{"startMs": g[0]["ms"], "endMs": g[-1]["ms"], "serviceMs": None, "flags": ["sin estado de juego"], "ids": [c["id"] for c in g]}
                       for g in rallies]
        if rallies != self.rallies:
            with self.lock:
                self.rallies = rallies
                if self._chain_head["engine"]["gameState"]:
                    self._chain_head["engine"]["gameState"]["rallies"] = len(rallies)
            self._emit("rallies", rallies)
