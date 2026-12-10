"""HTTP routes of the action engines. Routes under /library/<video>/… are checked by the main app (the video must
belong to the user's organisation) before they reach this service."""
from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, Body
from fastapi.responses import FileResponse

from .. import ACTION_CLASSES, ACTION_LABELS, stack
from ..errors import VisionError
from ..jobs import Jobs
from ..pipeline import results
from ..store import Paths
from . import acceptance, calibration
from . import chain as chain_mod
from . import engines, examples, job


def router(p: Paths, jobs: Jobs, videos_dir: Path | None) -> APIRouter:
    r = APIRouter()

    def vdir_of(vid: str) -> Path:
        if not videos_dir:
            raise VisionError("no_library", "El módulo no conoce la carpeta de la Videoteca.", "Reinicia el módulo desde la app.", status=503)
        return results.vision_dir(videos_dir, vid)

    def live_job(kind: str, match=lambda j: True) -> dict | None:
        return next((j for j in jobs.list() if j["kind"] == kind and j["status"] in ("queued", "running") and match(j)), None)

    # ───────────── The action model and your validation set ─────────────
    @r.get("/actions/status")
    def status():
        examples.prune_deleted_videos(p, videos_dir)
        return {"classes": [{"key": c, "label": ACTION_LABELS[c]} for c in ACTION_CLASSES], "model": stack.card(p, engines.KEY),
                "available": engines.available(p), "counts": examples.counts(p), "jobs": {"actions-eval": live_job("actions-eval")}}

    # Labels are addressed through their video (/library/<video>/…), so the main app checks the organisation.
    @r.get("/library/examples")
    def list_examples(ids: str = ""):
        wanted = {results.check_id(i) for i in ids.split(",") if i}
        examples.prune_deleted_videos(p, videos_dir)
        return {"examples": [e for e in examples.list_examples(p) if e["videoId"] in wanted], "counts": examples.counts(p)}

    def own_example(vid: str, eid: str) -> dict:
        e = examples.get(p, eid)
        if e["videoId"] != vid:
            raise VisionError("not_found", "Ese ejemplo ya no existe.", status=404)
        return e

    @r.get("/library/{vid}/examples/{eid}/image")
    def example_image(vid: str, eid: str):
        own_example(vid, eid)
        return FileResponse(p.examples_dir / f"{eid}.jpg", media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"})

    @r.patch("/library/{vid}/examples/{eid}")
    def patch_example(vid: str, eid: str, body: dict = Body(...)):
        own_example(vid, eid)
        return {"example": examples.update(p, eid, str(body.get("action") or "")), "counts": examples.counts(p)}

    @r.delete("/library/{vid}/examples/{eid}")
    def delete_example(vid: str, eid: str):
        own_example(vid, eid)
        examples.delete(p, eid)
        return {"ok": True, "counts": examples.counts(p)}

    @r.post("/actions/evaluate")
    def evaluate():
        engines.info(p)
        return {"job": live_job("actions-eval") or jobs.submit("actions-eval", {}, "Evaluar el modelo de acciones en mis videos de validación")}

    # ───────────── Per video ─────────────
    @r.post("/library/{vid}/examples")
    def new_example(vid: str, body: dict = Body(...)):
        if not videos_dir:
            raise VisionError("no_library", "El módulo no conoce la carpeta de la Videoteca.", status=503)
        tr = body.get("track")
        ex = examples.create(p, videos_dir, vid, int(body.get("ms") or 0), list(body.get("box") or []), str(body.get("action") or ""),
                             int(tr) if isinstance(tr, (int, float)) else None)
        return {"example": ex, "counts": examples.counts(p)}

    @r.put("/library/{vid}/validation")
    def put_validation(vid: str, body: dict = Body(...)):
        results.check_id(vid)
        return {"validationVideos": examples.set_validation(p, vid, bool(body.get("reserved"))), "counts": examples.counts(p)}

    @r.get("/library/{vid}/actions")
    def get_actions(vid: str):
        vdir = vdir_of(vid)
        js = [j for j in jobs.list() if j["kind"] == "actions" and j["params"].get("videoId") == vid]
        running = next((j for j in js if j["status"] in ("queued", "running")), None)
        last_err = next((j for j in js if j["status"] == "error"), None)
        ch = chain_mod.read(vdir)
        if ch:
            ch["calibration"] = calibration.current(videos_dir)  # the app decodes with your measured thresholds
        return {"chain": ch, "job": running, "lastError": last_err.get("error") if last_err else None,
                "reserved": vid in examples.validation_videos(p), "examples": examples.list_examples(p, vid)}

    @r.post("/library/{vid}/actions")
    def start(vid: str, body: dict = Body(default={})):
        results.video_file(videos_dir or Path("/nonexistent"), vid)
        if not results.summary(vdir_of(vid)):
            raise VisionError("not_analyzed", "Este video todavía no está analizado.", "Analiza primero el video (balón y jugadores).", status=409)
        running = next((j for j in jobs.list() if j["kind"] == "actions" and j["params"].get("videoId") == vid and j["status"] in ("queued", "running")), None)
        if running:
            return {"job": running, "existing": True}
        q = job.options(body)
        engines.info(p)  # fails clearly if the action model is not downloaded
        q["detector"], q["detectors"] = engines.KEY, None
        names = {"detector": "detector", "combined": "combinado"}
        label = str(body.get("label") or "video")[:120]
        return {"job": jobs.submit("actions", {"videoId": vid, "label": label, **q}, f"Acciones · {label} ({names[q['engine']]})")}

    @r.put("/library/{vid}/actions/review")
    def put_review(vid: str, body: dict = Body(...)):
        d = body.get("decision")
        pred = body.get("pred") if isinstance(body.get("pred"), dict) else None
        return {"reviews": chain_mod.review(vdir_of(vid), str(body.get("id") or ""), None if d is None else str(d), pred)}

    @r.get("/actions/calibration")
    def get_calibration():
        """Per action: your reviews, how many were right, and from what confidence it is right 9 times out of 10."""
        return {"calibration": calibration.current(videos_dir)}

    @r.delete("/library/{vid}/actions")
    def delete_actions(vid: str):
        chain_mod.path(vdir_of(vid)).unlink(missing_ok=True)
        return {"ok": True}

    # ───────────── Phase C: acceptance into the match (the record and backups; the ops go through the match log) ─────────────
    @r.get("/library/{vid}/acceptance")
    def get_acceptance(vid: str):
        return {"acceptance": acceptance.read(vdir_of(vid))}

    @r.put("/library/{vid}/acceptance/setup")
    def put_acceptance_setup(vid: str, body: dict = Body(...)):
        return {"acceptance": acceptance.setup(vdir_of(vid), body)}

    @r.post("/library/{vid}/acceptance/batches")
    def post_batch(vid: str, body: dict = Body(...)):
        return {"acceptance": acceptance.start_batch(vdir_of(vid), body)}

    @r.patch("/library/{vid}/acceptance/batches/{bid}")
    def patch_batch(vid: str, bid: str, body: dict = Body(...)):
        return {"acceptance": acceptance.finish_batch(vdir_of(vid), bid, body)}

    @r.get("/library/{vid}/acceptance/batches/{bid}/backup")
    def get_backup(vid: str, bid: str):
        return FileResponse(acceptance.backup_path(vdir_of(vid), bid), media_type="application/json",
                            filename=f"respaldo-antes-del-lote-{bid[:8]}.json")

    @r.put("/library/{vid}/acceptance/skips")
    def put_skip(vid: str, body: dict = Body(...)):
        return {"acceptance": acceptance.skip(vdir_of(vid), body, bool(body.get("skipped", True)))}

    return r


def handlers(p: Paths, videos_dir: Path | None, submit=None) -> dict:
    from . import validation

    def need() -> Path:
        if not videos_dir:
            raise VisionError("no_library", "El módulo no conoce la carpeta de la Videoteca.", status=503)
        return videos_dir

    return {
        "actions": lambda c: job.run(c, p, need()),
        "actions-eval": lambda c: validation.run(c, p),
    }
