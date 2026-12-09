"""HTTP routes of the action engines. Routes under /library/<video>/… are checked by the main app (the video must
belong to the user's organisation) before they reach this service."""
from __future__ import annotations

import shutil
import tempfile
from pathlib import Path

from fastapi import APIRouter, Body, File, UploadFile
from fastapi.responses import FileResponse

from .. import ACTION_CLASSES, ACTION_LABELS
from ..errors import VisionError
from ..jobs import Jobs
from ..pipeline import results
from ..store import Paths
from . import chain as chain_mod
from . import engines, examples, job


IMPORT_LIMIT = 64 << 20


def eval_after(p: Paths, submit, version_id: str | None) -> dict | None:
    """A newly imported engine is evaluated on your validation videos right away, if you have any."""
    if not version_id or not submit or not examples.counts(p).get("validationFrames"):
        return None
    return submit("actions-eval", {"engines": [f"acciones:{version_id}"]}, "Evaluar el motor importado en mis videos de validación")


def router(p: Paths, jobs: Jobs, videos_dir: Path | None) -> APIRouter:
    r = APIRouter()

    def vdir_of(vid: str) -> Path:
        if not videos_dir:
            raise VisionError("no_library", "El módulo no conoce la carpeta de la Videoteca.", "Reinicia el módulo desde la app.", status=503)
        return results.vision_dir(videos_dir, vid)

    def live_job(kind: str, match=lambda j: True) -> dict | None:
        return next((j for j in jobs.list() if j["kind"] == kind and j["status"] in ("queued", "running") and match(j)), None)

    def poses_job() -> dict | None:
        """Queues the keypoints of new examples (GPU lane: it waits behind a training instead of competing with it)."""
        if not engines.pose_available(p):
            return None
        return live_job("poses") or jobs.submit("poses", {}, "Pose de los ejemplos de acciones")

    # ───────────── Engines and examples ─────────────
    @r.get("/actions/status")
    def status():
        examples.prune_deleted_videos(p, videos_dir)
        return {"classes": [{"key": c, "label": ACTION_LABELS[c]} for c in ACTION_CLASSES],
                "engines": [engines.card(p, k) for k in engines.ENGINES], "own": engines.own_cards(p),
                "detectors": engines.detector_keys(p), "defaultDetector": job.default_detector(p), "counts": examples.counts(p),
                "jobs": {k: live_job(k) for k in ("poses", "actions-eval", "engine-download")}}

    @r.post("/actions/engines/{key}/download")
    def download(key: str):
        if key not in engines.ENGINES:
            raise VisionError("bad_param", f"Motor desconocido: {key}")
        running = live_job("engine-download", lambda j: j["params"].get("key") == key)
        return {"job": running or jobs.submit("engine-download", {"key": key}, f"Descargar «{engines.ENGINES[key]['label']}»")}

    @r.post("/actions/engines/{key}/import")
    def import_engine(key: str, file: UploadFile = File(...)):
        """«Importar ZIP descargado» (when Google Drive refuses the automatic download)."""
        if key not in engines.ENGINES:
            raise VisionError("bad_param", f"Motor desconocido: {key}")
        p.engines.mkdir(parents=True, exist_ok=True)
        name = Path(file.filename or "archivo").name
        fd, tmp = tempfile.mkstemp(suffix=Path(name).suffix, dir=p.engines)
        try:
            size = 0
            with open(fd, "wb") as f:
                while chunk := file.file.read(1 << 20):
                    size += len(chunk)
                    if size > IMPORT_LIMIT:
                        raise VisionError("too_big", "El archivo es demasiado grande para ser ese ZIP.", "Revisa que sea el ZIP de la ficha del motor.")
                    f.write(chunk)
            res = engines.import_file(p, key, Path(tmp), name)
        finally:
            Path(tmp).unlink(missing_ok=True)
        return {"result": {**res, "evalJob": eval_after(p, jobs.submit, res.get("version"))}, "engine": engines.card(p, key)}

    # Examples are addressed through their video (/library/<video>/…), so the main app checks the organisation.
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

    @r.post("/actions/poses")
    def compute_poses():
        j = poses_job()
        if not j:
            raise VisionError("no_model", "Falta descargar el modelo de pose.", "Descárgalo arriba, en «Motores».")
        return {"job": j}

    @r.post("/actions/evaluate")
    def evaluate(body: dict = Body(default={})):
        keys = [str(k) for k in body.get("engines") or []]
        return {"job": live_job("actions-eval") or jobs.submit("actions-eval", {"engines": keys}, "Evaluar motores en mis videos de validación")}

    # ───────────── Per video ─────────────
    @r.post("/library/{vid}/examples")
    def new_example(vid: str, body: dict = Body(...)):
        if not videos_dir:
            raise VisionError("no_library", "El módulo no conoce la carpeta de la Videoteca.", status=503)
        tr = body.get("track")
        ex = examples.create(p, videos_dir, vid, int(body.get("ms") or 0), list(body.get("box") or []), str(body.get("action") or ""),
                             int(tr) if isinstance(tr, (int, float)) else None)
        return {"example": ex, "counts": examples.counts(p), "posesJob": poses_job()}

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
        return {"chain": chain_mod.read(vdir), "job": running, "lastError": last_err.get("error") if last_err else None,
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
        if q["engine"] in ("detector", "combined"):
            keys = job.detector_keys_of(p, q)
            if not keys:
                raise VisionError("no_model", "No hay ningún detector de acciones.",
                                  "Descarga «VolleyVision original» o «VolleyballAnalytics», o entrena una versión en Visión → Entrenamiento → Acciones.")
            for k in keys:
                engines.resolve_detector(p, k)
            q["detector"] = keys[0]
            q["detectors"] = keys if q["engine"] == "combined" else None
        names = {"pose": "prototipos de pose", "detector": "detector", "combined": "combinado"}
        label = str(body.get("label") or "video")[:120]
        return {"job": jobs.submit("actions", {"videoId": vid, "label": label, **q}, f"Acciones · {label} ({names[q['engine']]})")}

    @r.put("/library/{vid}/actions/review")
    def put_review(vid: str, body: dict = Body(...)):
        d = body.get("decision")
        return {"reviews": chain_mod.review(vdir_of(vid), str(body.get("id") or ""), None if d is None else str(d))}

    @r.delete("/library/{vid}/actions")
    def delete_actions(vid: str):
        chain_mod.path(vdir_of(vid)).unlink(missing_ok=True)
        return {"ok": True}

    return r


def handlers(p: Paths, videos_dir: Path | None, submit=None) -> dict:
    """`submit(kind, params, title)` queues a follow-up job (the evaluation of a downloaded engine)."""
    from . import validation

    def download(c):
        res = engines.download(p, c.params["key"], progress=c.progress, cancelled=c.cancelled)
        return {**res, "evalJob": eval_after(p, submit, res.get("version"))}

    def need() -> Path:
        if not videos_dir:
            raise VisionError("no_library", "El módulo no conoce la carpeta de la Videoteca.", status=503)
        return videos_dir

    return {
        "actions": lambda c: job.run(c, p, need()),
        "poses": lambda c: job.compute_poses(c, p),
        "actions-eval": lambda c: validation.run(c, p),
        "engine-download": download,
    }
