"""Videoteca endpoints of the vision service: analysis status, analysis jobs, overlay data, court calibration,
camera profiles and «Medir rendimiento». Videos are addressed by their Videoteca id; the file is
<videos>/<id>.bin and its results live next to it in <videos>/<id>.vision/ (the main app checks that the id
belongs to the user's organisation before forwarding)."""
from __future__ import annotations

import shutil
from pathlib import Path

import cv2
from fastapi import APIRouter, Body

from . import gamestate, stack
from .errors import VisionError
from .jobs import Jobs
from .pipeline import analyze, bench, calibration, results
from .store import Paths


def router(p: Paths, jobs: Jobs, videos_dir: Path | None) -> APIRouter:
    r = APIRouter()

    def vdir_of(vid: str) -> Path:
        if not videos_dir:
            raise VisionError("no_library", "El módulo no conoce la carpeta de la Videoteca.", "Reinicia el módulo desde la app.", status=503)
        return results.vision_dir(videos_dir, vid)

    def jobs_for(vid: str) -> list[dict]:
        return [j for j in jobs.list() if j["kind"] == "analyze" and j["params"].get("videoId") == vid]

    def status_of(vid: str) -> dict:
        vdir = vdir_of(vid)
        a = results.summary(vdir)
        sig = stack.signature(p)
        js = jobs_for(vid)  # newest first
        live = next((j for j in js if j["status"] in ("queued", "running")), None)
        last_err = next((j for j in js if j["status"] == "error"), None)
        out = {"videoId": vid, "calibrated": (vdir / "calibration.json").exists(), "gameState": gamestate.file(vdir).exists(),
               "version": "volleyball_analytics" if a and a.get("stack") else (a["model"]["version"] if a else None),
               "analyzedAt": a.get("finishedAt") if a else None,
               "ballDetectedPct": a["stats"]["ballDetectedPct"] if a else None, "fps": a["timing"]["fps"] if a else None}
        if live:
            out.update(state=live["status"], jobId=live["id"], progress=live.get("progress"))
        elif a:
            # Out of date when it was made with other models (before the stack, or other ball / players / game-state files).
            out["state"] = "done" if a.get("stack") == sig else "stale"
        elif last_err:
            out.update(state="error", error=last_err.get("error"), jobId=last_err["id"])
        else:
            out["state"] = "none"
        if last_err and a and last_err.get("endedAt", "") > (a.get("finishedAt") or ""):
            out["lastError"] = last_err.get("error")
        return out

    @r.get("/library/analyses")
    def analyses(ids: str = ""):
        wanted = [i for i in ids.split(",") if i][:500]
        return {"analyses": {i: status_of(results.check_id(i)) for i in wanted}, "stackReady": stack.ready(p),
                "missing": [stack.MODELS[k]["label"] for k in stack.REQUIRED_FOR_ANALYSIS if not stack.present(p, k)]}

    @r.post("/library/{vid}/analyze")
    def start(vid: str, body: dict = Body(default={})):
        results.video_file(videos_dir or Path("/nonexistent"), vid)
        live = next((j for j in jobs_for(vid) if j["status"] in ("queued", "running")), None)
        if live:
            return {"job": live, "existing": True}
        for k in stack.REQUIRED_FOR_ANALYSIS:  # fails clearly without the ball and player models
            stack.require(p, k)
        label = str(body.get("label") or "video")[:120]
        params = {"videoId": vid, "label": label, **_options(body)}
        return {"job": jobs.submit("analyze", params, f"Analizar · {label}")}

    @r.get("/library/{vid}/analysis")
    def analysis(vid: str):
        vdir = vdir_of(vid)
        return {"analysis": results.summary(vdir), "status": status_of(vid), "calibration": calibration.video_calibration(vdir),
                "gameState": gamestate.read(vdir)}

    @r.get("/library/{vid}/gamestate")
    def get_gamestate(vid: str):
        return {"gameState": gamestate.read(vdir_of(vid)), "labels": gamestate.LABELS}

    @r.put("/library/{vid}/gamestate/correction")
    def put_gamestate(vid: str, body: dict = Body(...)):
        st = body.get("state")
        try:
            a, b = int(body.get("startMs")), int(body.get("endMs"))
        except (TypeError, ValueError):
            raise VisionError("bad_param", "startMs y endMs deben ser números.")
        return {"gameState": gamestate.correct(vdir_of(vid), a, b, None if st is None else str(st))}

    @r.delete("/library/{vid}/analysis")
    def delete_analysis(vid: str):
        vdir = vdir_of(vid)
        for f in ("analysis.json", "detections.sqlite", "gamestate.json", "numeros.json", "seguimientos.json"):
            (vdir / f).unlink(missing_ok=True)
        shutil.rmtree(vdir / "numeros", ignore_errors=True)  # crops of tracks that no longer exist
        return {"ok": True}

    @r.get("/library/{vid}/frames")
    def frames_window(vid: str, start: int = 0, end: int = 10_000):
        if end - start > 120_000:
            end = start + 120_000
        return {"frames": results.window(vdir_of(vid), start, end)}

    # ── Calibration ──
    @r.get("/library/{vid}/calibration")
    def get_cal(vid: str):
        return {"calibration": calibration.video_calibration(vdir_of(vid))}

    @r.put("/library/{vid}/calibration")
    def put_cal(vid: str, body: dict = Body(...)):
        results.video_file(videos_dir or Path("/nonexistent"), vid)
        return {"calibration": calibration.save_video_calibration(vdir_of(vid), body)}

    @r.delete("/library/{vid}/calibration")
    def del_cal(vid: str):
        (vdir_of(vid) / "calibration.json").unlink(missing_ok=True)
        return {"ok": True}

    @r.post("/library/{vid}/calibration/auto")
    def auto_cal(vid: str, body: dict = Body(default={})):
        path = results.video_file(videos_dir or Path("/nonexistent"), vid)
        cap = cv2.VideoCapture(str(path))
        cap.set(cv2.CAP_PROP_POS_MSEC, max(0, int(body.get("ms") or 0)))
        ok, img = cap.read()
        cap.release()
        if not ok:
            raise VisionError("bad_position", "No hay fotograma en esa posición del video.")
        return {"proposal": calibration.auto_corners(p, img)}

    @r.post("/library/{vid}/calibration/profile")
    def apply_profile(vid: str, body: dict = Body(...)):
        prof = calibration.get_profile(p, str(body.get("profileId") or ""))
        cal = {**prof, "source": "profile", "profileId": prof["id"], "profileName": prof["name"]}
        return {"calibration": calibration.save_video_calibration(vdir_of(vid), cal)}

    @r.get("/cameras")
    def cameras():
        return {"cameras": calibration.profiles(p)}

    @r.post("/cameras")
    def new_camera(body: dict = Body(...)):
        vid = str(body.get("videoId") or "")
        cal = calibration.video_calibration(vdir_of(vid)) if vid else body.get("calibration")
        if not cal:
            raise VisionError("bad_calibration", "Calibra el video antes de guardar la cámara.")
        prof = calibration.save_profile(p, str(body.get("name") or ""), cal)
        if vid:  # the video now uses the profile it was saved as
            calibration.save_video_calibration(vdir_of(vid), {**cal, "source": "profile", "profileId": prof["id"], "profileName": prof["name"]})
        return {"camera": prof}

    @r.delete("/cameras/{pid}")
    def delete_camera(pid: str):
        calibration.delete_profile(p, pid)
        return {"ok": True}

    # ── Medir rendimiento ──
    @r.post("/bench")
    def start_bench(body: dict = Body(default={})):
        vid = body.get("videoId")
        if vid:
            results.video_file(videos_dir or Path("/nonexistent"), str(vid))
        stack.require(p, "balon")
        return {"job": jobs.submit("bench", {"videoId": vid, "iterations": body.get("iterations")}, "Medir rendimiento")}

    @r.get("/bench")
    def bench_history():
        return {"history": bench.history(p)}

    return r


def _options(body: dict) -> dict:
    """Analysis options the user may change (thresholds, crop size, batch, image size, game state on/off)."""
    out = {}
    for k, lo, hi in (("conf", 0.01, 0.9), ("ballStartConf", 0.01, 0.95), ("playerConf", 0.01, 0.95), ("roiSize", 160, 1024), ("batch", 1, 32), ("imgsz", 320, 1920)):
        if body.get(k) is not None:
            try:
                v = float(body[k])
            except (TypeError, ValueError):
                raise VisionError("bad_param", f"{k}: no es un número válido.")
            if not lo <= v <= hi:
                raise VisionError("bad_param", f"{k}: debe estar entre {lo} y {hi}.")
            out[k] = int(v) if k in ("roiSize", "batch", "imgsz") else v
    if out.get("imgsz") and out["imgsz"] % 32:
        raise VisionError("bad_param", "El tamaño de imagen debe ser múltiplo de 32.")
    if "roi" in body:
        out["roi"] = bool(body["roi"])
    if "gameState" in body:
        out["gameState"] = bool(body["gameState"])
    return out


def handlers(p: Paths, videos_dir: Path | None) -> dict:
    def need() -> Path:
        if not videos_dir:
            raise VisionError("no_library", "El módulo no conoce la carpeta de la Videoteca.", status=503)
        return videos_dir
    return {
        "analyze": lambda c: analyze.run(c, p, need()),
        "bench": lambda c: bench.run(c, p, videos_dir or Path("/nonexistent")),
    }
