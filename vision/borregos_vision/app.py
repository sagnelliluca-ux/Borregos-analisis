"""HTTP API of the vision module. Only the main app talks to it (on 127.0.0.1, with a shared token); the main app
checks the user's session and forwards /api/vision/* here."""
from __future__ import annotations

import tempfile
from pathlib import Path

from fastapi import Body, FastAPI, File, Request, UploadFile
from fastapi.responses import JSONResponse, PlainTextResponse

from . import VERSION, components, gpu, library_api, live, stack
from .actions import api as actions_api
from .players import api as players_api
from . import livevision
from .livevision import api as live_api
from .errors import VisionError
from .jobs import Ctx, Jobs
from .store import Paths


def create_app(data_dir: str, token: str | None = None, videos_dir: str | None = None) -> FastAPI:
    p = Paths(data_dir).ensure()
    stack.migrate(p)  # the models from before the stack go, untouched, to a backup
    library = Path(videos_dir).resolve() if videos_dir else None
    app = FastAPI(title="Borregos Performance · visión", version=VERSION, docs_url=None, redoc_url=None)

    # ───────────── Job handlers ─────────────
    def h_stack_download(c: Ctx):
        """A model of the stack; first the optional component it needs (transformers, dill), installed safely."""
        key = c.params["key"]
        comp = stack.MODELS[key].get("component")
        installed = None
        if comp and not components.installed(comp):
            c.progress(0.01, f"Instalando el componente «{components.COMPONENTS[comp]['label']}»")
            installed = components.install(c, p, comp)
        return {**stack.download(p, key, progress=c.progress, cancelled=c.cancelled), "component": installed}

    def h_component(c: Ctx):
        fn = components.install if c.params.get("action") == "install" else components.remove
        return fn(c, p, c.params["key"])

    jobs = Jobs(p, {
        "stack-download": h_stack_download, "component": h_component,
        **library_api.handlers(p, library), **actions_api.handlers(p, library), **players_api.handlers(p, library),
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

    def live_job(kind: str, match=lambda j: True) -> dict | None:
        return next((j for j in jobs.list() if j["kind"] == kind and j["status"] in ("queued", "running") and match(j)), None)

    # ───────────── Status ─────────────
    @app.get("/health")
    def health():
        return {"ok": True, "version": VERSION}

    @app.get("/status")
    def status():
        return {"version": VERSION, "dataDir": str(p.root), "gpu": gpu.info(), "queue": jobs.busy(), "live": bool(live.active(p)),
                "library": bool(library), "stack": {"ready": stack.ready(p), "present": [k for k in stack.ORDER if stack.present(p, k)],
                                                    "missing": [k for k in stack.ORDER if not stack.present(p, k)]}}

    # ───────────── The models: the volleyball_analytics stack ─────────────
    @app.get("/stack")
    def get_stack():
        return {"models": stack.cards(p), "ready": stack.ready(p), "backups": stack.backups(p), "migration": stack.migrate(p),
                "components": components.status(p), "job": live_job("stack-download") or live_job("component")}

    @app.post("/stack/{key}/download")
    def download_model(key: str):
        if key not in stack.MODELS:
            raise VisionError("bad_param", f"Modelo desconocido: {key}")
        running = live_job("stack-download", lambda j: j["params"].get("key") == key)
        return {"job": running or jobs.submit("stack-download", {"key": key}, f"Descargar el modelo «{stack.MODELS[key]['label']}»")}

    @app.post("/stack/{key}/import")
    def import_model(key: str, file: UploadFile = File(...)):
        """«Importar ZIP descargado» (when Google Drive refuses the automatic download)."""
        if key not in stack.MODELS:
            raise VisionError("bad_param", f"Modelo desconocido: {key}")
        comp = stack.MODELS[key].get("component")
        if comp and not components.installed(comp):
            raise VisionError("needs_component", f"Primero instala el componente «{components.COMPONENTS[comp]['label']}».",
                              "Visión → Modelos → Módulo → Componentes opcionales.")
        stack.root(p).mkdir(parents=True, exist_ok=True)
        name = Path(file.filename or "archivo").name
        limit = stack.import_limit(key)
        fd, tmp = tempfile.mkstemp(suffix=Path(name).suffix, dir=stack.root(p))
        try:
            size = 0
            with open(fd, "wb") as f:
                while chunk := file.file.read(1 << 20):
                    size += len(chunk)
                    if size > limit:
                        raise VisionError("too_big", "El archivo es demasiado grande para ser ese ZIP.", "Revisa que sea el ZIP de la ficha del modelo.")
                    f.write(chunk)
            res = stack.import_file(p, key, Path(tmp), name)
        finally:
            Path(tmp).unlink(missing_ok=True)
        return {"result": res, "model": stack.card(p, key)}

    @app.delete("/stack/backups/{name}")
    def delete_backup(name: str):
        stack.delete_backup(p, name)
        return {"backups": stack.backups(p)}

    # ───────────── Optional components (transformers for the game state, dill for the court) ─────────────
    @app.get("/components")
    def get_components():
        return {"components": components.status(p), "job": live_job("component")}

    @app.post("/components/{key}/{action}")
    def component_action(key: str, action: str):
        c = components.COMPONENTS.get(key)
        if not c or action not in ("install", "remove"):
            raise VisionError("bad_param", "Componente o acción desconocidos.")
        running = live_job("component")
        if running:
            return {"job": running, "existing": True}
        verb = "Instalar" if action == "install" else "Quitar"
        return {"job": jobs.submit("component", {"key": key, "action": action}, f"{verb} el componente «{c['label']}»")}

    # ───────────── Jobs ─────────────
    @app.get("/jobs")
    def get_jobs():
        return {"jobs": jobs.list()}

    @app.get("/jobs/{jid}")
    def get_job(jid: str):
        return {"job": jobs.get(jid), "series": []}

    @app.get("/jobs/{jid}/log", response_class=PlainTextResponse)
    def get_log(jid: str, lines: int = 200):
        jobs.get(jid)
        err = p.logs / f"{jid}.error.txt"
        return "\n".join(err.read_text(encoding="utf-8").splitlines()[-lines:]) if err.exists() else ""

    @app.post("/jobs/{jid}/cancel")
    def cancel_job(jid: str):
        return {"job": jobs.cancel(jid)}

    @app.delete("/jobs/{jid}")
    def delete_job(jid: str):
        jobs.delete(jid)
        return {"ok": True}

    app.include_router(library_api.router(p, jobs, library))
    app.include_router(actions_api.router(p, jobs, library))
    app.include_router(players_api.router(p, jobs, library))
    vivo = livevision.Manager(p, library)
    app.state.vivo = vivo
    app.include_router(live_api.router(vivo))

    @app.on_event("shutdown")
    def _stop():
        vivo.stop()
        jobs.stop()

    return app
