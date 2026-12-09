"""HTTP API of the vision module. Only the main app talks to it (on 127.0.0.1, with a shared token); the main app
checks the user's session and forwards /api/vision/* here."""
from __future__ import annotations

import shutil
import tempfile
from pathlib import Path

from fastapi import Body, FastAPI, File, Form, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse

from . import CLASS_LABELS, CLASSES, FAMILIES, VERSION, components, family_of, frames, gpu, labels, library_api, live, models, prelabel, roboflow, train
from .actions import api as actions_api
from .errors import VisionError
from .jobs import Ctx, Jobs
from .store import Paths, read_json, write_json


def create_app(data_dir: str, token: str | None = None, videos_dir: str | None = None) -> FastAPI:
    p = Paths(data_dir).ensure()
    models.migrate(p)  # backs the registry up first; the versions you already have keep working as before
    library = Path(videos_dir).resolve() if videos_dir else None
    app = FastAPI(title="Borregos Performance · visión", version=VERSION, docs_url=None, redoc_url=None)

    def settings() -> dict:
        return read_json(p.settings_file, {}) or {}

    # ───────────── Job handlers ─────────────
    def h_extract(c: Ctx):
        q = c.params
        return frames.extract(p, q["videoId"], mode=q.get("mode", "every"), every=q.get("every", 30), threshold=q.get("threshold", 12),
                              min_gap_ms=q.get("minGapMs", 1000), max_frames=q.get("maxFrames", 300), start_ms=q.get("startMs", 0),
                              end_ms=q.get("endMs"), progress=c.progress, cancelled=c.cancelled)

    def h_prelabel(c: Ctx):
        return prelabel.run(p, c.params.get("ids"), overwrite=bool(c.params.get("overwrite")), progress=c.progress, cancelled=c.cancelled,
                            source=str(c.params.get("source") or "auto"))

    def h_import(c: Ctx):
        q = c.params
        if q.get("zip"):  # uploaded zip
            z = Path(q["zip"])
            try:
                return roboflow.import_zip(p, z, name=q.get("name") or z.stem, source={"kind": "zip"}, progress=c.progress)
            finally:
                z.unlink(missing_ok=True)
        tmp = p.imported / f".{c.job['id']}.zip"
        try:
            src = roboflow.download(q["ref"], settings().get("roboflowKey", ""), tmp, progress=c.progress, cancelled=c.cancelled)
            if src.get("cancelled"):
                return {"cancelled": True}
            c.progress(0.85, "Descomprimiendo")
            ws, proj, ver = roboflow.parse_ref(q["ref"])
            return roboflow.import_zip(p, tmp, name=f"{proj} v{ver}", source={"kind": "roboflow", **src,
                                       "url": f"https://universe.roboflow.com/{ws}/{proj}/dataset/{ver}"}, progress=c.progress)
        finally:
            tmp.unlink(missing_ok=True)

    def h_download(c: Ctx):
        return models.download_base(p, c.params.get("keys") or ["ball", "player"], progress=c.progress, cancelled=c.cancelled)

    def h_remap(c: Ctx):
        q = c.params
        return roboflow.apply_mapping(p, q["datasetId"], q.get("mapping") or {}, family=q.get("family"), split_mode=q.get("splitMode"),
                                      progress=c.progress)

    jobs = Jobs(p, {
        "extract": h_extract, "prelabel": h_prelabel, "import": h_import, "download": h_download, "remap": h_remap,
        "train": lambda c: train.run(c, p), "evaluate": lambda c: train.evaluate(c, p),
        "component": lambda c: (components.install if c.params.get("action") == "install" else components.remove)(c, p, c.params["key"]),
        **library_api.handlers(p, library),
        **actions_api.handlers(p, library, lambda kind, params, title: app.state.jobs.submit(kind, params, title)),
    })
    app.state.jobs = jobs
    app.state.paths = p
    gpu.warm()

    @app.middleware("http")
    async def auth(request: Request, call_next):
        if token and request.url.path != "/health" and request.headers.get("x-vision-token") != token:
            return JSONResponse({"error": {"code": "forbidden", "message": "Acceso no autorizado al módulo de visión."}}, status_code=403)
        return await call_next(request)

    @app.exception_handler(VisionError)
    async def vision_error(_: Request, e: VisionError):
        return JSONResponse({"error": e.to_dict()}, status_code=e.status)

    # ───────────── Status ─────────────
    @app.get("/health")
    def health():
        return {"ok": True, "version": VERSION}

    # ───────────── Optional components (e.g. transformers for «Estado de juego») ─────────────
    def component_job() -> dict | None:
        return next((j for j in jobs.list() if j["kind"] == "component" and j["status"] in ("queued", "running")), None)

    @app.get("/components")
    def get_components():
        return {"components": components.status(p), "job": component_job()}

    @app.post("/components/{key}/{action}")
    def component_action(key: str, action: str):
        c = components.COMPONENTS.get(key)
        if not c or action not in ("install", "remove"):
            raise VisionError("bad_param", "Componente o acción desconocidos.")
        running = component_job()
        if running:
            return {"job": running, "existing": True}
        verb = "Instalar" if action == "install" else "Quitar"
        return {"job": jobs.submit("component", {"key": key, "action": action}, f"{verb} el componente «{c['label']}»")}

    @app.get("/status")
    def status():
        key = settings().get("roboflowKey") or ""
        active = models.active_id(p)
        return {
            "version": VERSION, "dataDir": str(p.root), "gpu": gpu.info(), "base": models.base_status(p),
            "active": models.get_version(p, active) if active else None, "labels": labels.summary(p),
            "queue": jobs.busy(), "classes": [{"index": i, "key": c, "label": CLASS_LABELS[c]} for i, c in enumerate(CLASSES)],
            "families": [{"key": k, "label": f["label"], "classes": [{"index": i, "key": c, "label": f["labels"][c]} for i, c in enumerate(f["classes"])],
                          "active": models.active_id(p, k), "defaults": {**train.DEFAULTS, **train.FAMILY_DEFAULTS.get(k, {}), "family": k}}
                         for k, f in FAMILIES.items()],
            "registry": models.registry(p), "live": bool(live.active(p)),
            "roboflowKey": (f"••••{key[-4:]}" if len(key) > 4 else "••••") if key else None,
            "defaults": train.DEFAULTS, "library": bool(library),
        }

    @app.put("/settings")
    def put_settings(body: dict = Body(...)):
        s = settings()
        if "roboflowKey" in body:
            k = str(body["roboflowKey"] or "").strip()
            if k:
                s["roboflowKey"] = k
            else:
                s.pop("roboflowKey", None)
        write_json(p.settings_file, s)
        return {"ok": True}

    # ───────────── Videos and frames ─────────────
    @app.get("/videos")
    def get_videos():
        return {"videos": frames.list_videos(p)}

    @app.post("/videos")
    def upload_video(file: UploadFile = File(...), label: str = Form("")):
        suffix = Path(file.filename or "video.mp4").suffix.lower() or ".mp4"
        fd, tmp = tempfile.mkstemp(suffix=suffix, dir=p.videos)
        with open(fd, "wb") as f:
            shutil.copyfileobj(file.file, f, 1 << 20)
        try:
            return {"video": frames.add_video(p, Path(tmp), label or Path(file.filename or "video").stem, link=False)}
        except Exception:
            Path(tmp).unlink(missing_ok=True)
            raise

    @app.post("/videos/link")
    def link_video(body: dict = Body(...)):
        src = Path(str(body.get("path") or ""))
        if not src.is_file():
            raise VisionError("not_found", "No se encuentra el archivo del video.", status=404)
        return {"video": frames.add_video(p, src, str(body.get("label") or src.stem), link=True, library_id=body.get("libraryId"))}

    @app.delete("/videos/{vid}")
    def del_video(vid: str, frames_too: bool = False):
        frames.delete_video(p, vid, delete_frames=frames_too)
        return {"ok": True}

    @app.post("/videos/{vid}/extract")
    def extract(vid: str, body: dict = Body(default={})):
        v = frames.get_video(p, vid)
        mode = body.get("mode", "every")
        return {"job": jobs.submit("extract", {**body, "videoId": vid, "mode": mode},
                                   f"Extraer fotogramas · {v['label']}")}

    @app.post("/videos/{vid}/grab")
    def grab(vid: str, body: dict = Body(...)):
        return {"frame": frames.grab_at(p, vid, int(body.get("ms", 0)), source=str(body.get("source") or "correction"))}

    @app.get("/frames")
    def get_frames(video: str | None = None, status: str | None = None):
        return {"frames": frames.list_frames(p, video_id=video, status=status), "summary": labels.summary(p)}

    @app.get("/frames/{fid}")
    def get_frame(fid: str):
        return {"frame": frames.get_frame(p, fid), "boxes": labels.get_labels(p, fid)}

    @app.get("/frames/{fid}/image")
    def frame_image(fid: str):
        frames.get_frame(p, fid)
        return FileResponse(p.own_images / f"{fid}.jpg", media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"})

    @app.get("/frames/{fid}/thumb")
    def frame_thumb(fid: str):
        frames.get_frame(p, fid)
        return FileResponse(p.own_thumbs / f"{fid}.jpg", media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"})

    @app.put("/frames/{fid}/labels")
    def put_labels(fid: str, body: dict = Body(...)):
        return {"frame": labels.set_labels(p, fid, body.get("boxes") or [], status=str(body.get("status") or "reviewed"))}

    @app.post("/frames/delete")
    def del_frames(body: dict = Body(...)):
        return {"deleted": frames.delete_frames(p, [str(x) for x in body.get("ids") or []])}

    @app.post("/prelabel")
    def post_prelabel(body: dict = Body(default={})):
        source = str(body.get("source") or "auto")
        if source not in ("auto", "active", "tobio"):
            raise VisionError("bad_request", "Modelo de pre-etiquetado desconocido.")
        return {"job": jobs.submit("prelabel", {"ids": body.get("ids"), "overwrite": bool(body.get("overwrite")), "source": source},
                                   "Pre-etiquetar fotogramas" + (" con Tobio" if source == "tobio" else ""))}

    # ───────────── Datasets ─────────────
    @app.get("/datasets")
    def get_datasets():
        return {"datasets": roboflow.list_datasets(p), "defaultRef": roboflow.DEFAULT_REF, "classes": list(CLASSES),
                "familyClasses": {k: list(f["classes"]) for k, f in FAMILIES.items()}}

    @app.post("/datasets/roboflow")
    def import_roboflow(body: dict = Body(...)):
        ref = str(body.get("ref") or roboflow.DEFAULT_REF)
        roboflow.parse_ref(ref)
        if not settings().get("roboflowKey"):
            raise VisionError("roboflow_key", "Falta la clave de API de Roboflow.", "Pégala arriba, en «Clave de Roboflow».")
        return {"job": jobs.submit("import", {"ref": ref}, f"Importar {ref}")}

    @app.post("/datasets/upload")
    def upload_dataset(file: UploadFile = File(...), name: str = Form("")):
        fd, tmp = tempfile.mkstemp(suffix=".zip", dir=p.imported)
        with open(fd, "wb") as f:
            shutil.copyfileobj(file.file, f, 1 << 20)
        return {"job": jobs.submit("import", {"zip": tmp, "name": name or Path(file.filename or "dataset").stem}, f"Importar {file.filename}")}

    @app.put("/datasets/{did}/mapping")
    def put_mapping(did: str, body: dict = Body(...)):
        fam = body.get("family")
        if fam is not None:
            family_of(str(fam))
        mode = body.get("splitMode")
        if mode is not None and mode not in ("agrupada", "autor"):
            raise VisionError("bad_param", "División desconocida (agrupada o del autor).")
        if roboflow.needs_split(p, did, mode):
            # The grouped split has to be computed first (a minute for ~15 000 images): in the background.
            q = {"datasetId": did, "mapping": body.get("mapping") or {}, "family": fam, "splitMode": mode}
            return {"job": jobs.submit("remap", q, "Dividir el dataset por origen y similitud")}
        return {"dataset": roboflow.apply_mapping(p, did, body.get("mapping") or {}, family=fam, split_mode=mode)}

    @app.delete("/datasets/{did}")
    def del_dataset(did: str):
        roboflow.delete_dataset(p, did)
        return {"ok": True}

    # ───────────── Training and models ─────────────
    @app.post("/train")
    def post_train(body: dict = Body(default={})):
        q = train.validate(body)
        train.resolve_base(p, q)  # fail now, not in the queue
        check = train.precheck(p, q)  # never while «En vivo» is active; for actions, nvidia-smi must see the GPU
        fam = "" if q["family"] == "deteccion" else f" · {family_of(q['family'])['label']}"
        job = jobs.submit("train", q, f"Entrenar YOLO11{q['size']}{fam} · {q['epochs']} épocas")
        return {"job": job, "gpuCheck": check}

    @app.post("/retrain")
    def post_retrain():
        q = train.retrain_params(p)
        return {"job": jobs.submit("train", q, f"Reentrenar desde {models.active_id(p)} con las correcciones")}

    @app.get("/jobs")
    def get_jobs():
        return {"jobs": jobs.list()}

    @app.get("/jobs/{jid}")
    def get_job(jid: str):
        j = jobs.get(jid)
        return {"job": j, "series": train.series(p, jid) if j["kind"] == "train" else []}

    @app.get("/jobs/{jid}/log", response_class=PlainTextResponse)
    def get_log(jid: str, lines: int = 200):
        jobs.get(jid)
        err = p.logs / f"{jid}.error.txt"
        return train.log_tail(p, jid, lines) or (err.read_text(encoding="utf-8") if err.exists() else "")

    @app.post("/jobs/{jid}/cancel")
    def cancel_job(jid: str):
        return {"job": jobs.cancel(jid)}

    @app.post("/jobs/{jid}/resume")
    def resume_job(jid: str):
        return {"job": jobs.resume(jid)}

    @app.delete("/jobs/{jid}")
    def delete_job(jid: str):
        jobs.delete(jid)
        return {"ok": True}

    @app.get("/models")
    def get_models(family: str = "deteccion"):
        family_of(family)
        return {"versions": models.list_versions(p, family), "active": models.active_id(p, family), "base": models.base_status(p), "family": family}

    @app.post("/models/{vid}/activate")
    def activate(vid: str, family: str = "deteccion"):
        return models.activate(p, vid, family)

    @app.patch("/models/{vid}")
    def patch_model(vid: str, body: dict = Body(...), family: str = "deteccion"):
        return {"version": models.update_version(p, vid, {"note": str(body.get("note") or "")[:500]}, family)}

    @app.delete("/models/{vid}")
    def delete_model(vid: str, family: str = "deteccion"):
        models.delete_version(p, vid, family)
        return {"ok": True}

    @app.post("/models/evaluate")
    def evaluate(body: dict = Body(...)):
        fam = str(body.get("family") or "deteccion")
        ids = [str(v) for v in body.get("versions") or []]
        for v in ids:
            models.get_version(p, v, fam)
        return {"job": jobs.submit("evaluate", {"versions": ids, "buildId": body.get("buildId"), "family": fam}, f"Comparar {' · '.join(ids)}")}

    @app.post("/base-models/download")
    def download_base(body: dict = Body(default={})):
        keys = body.get("keys") or ["ball", "player"]
        return {"job": jobs.submit("download", {"keys": keys}, "Descargar modelos base de Tobio")}

    app.include_router(library_api.router(p, jobs, library))
    app.include_router(actions_api.router(p, jobs, library))

    @app.on_event("shutdown")
    def _stop():
        jobs.stop()

    return app
