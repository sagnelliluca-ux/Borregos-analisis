"""Routes of «Jugadores» (per Videoteca video; the main app checks that the video is the organisation's)."""
from __future__ import annotations

import re
from pathlib import Path

from fastapi import APIRouter, Body
from fastapi.responses import FileResponse

from .. import components, stack
from ..errors import VisionError
from ..jobs import Jobs
from ..pipeline import results
from ..store import Paths, read_json
from . import identities, numbers

CROP = re.compile(r"^\d{1,6}(_\d{1,9})?\.jpg$")


def router(p: Paths, jobs: Jobs, videos_dir: Path | None) -> APIRouter:
    r = APIRouter()

    def vdir_of(vid: str) -> Path:
        if not videos_dir:
            raise VisionError("no_library", "El módulo no conoce la carpeta de la Videoteca.", status=503)
        results.video_file(videos_dir, vid)
        return results.vision_dir(videos_dir, vid)

    def jobs_for(vid: str) -> list[dict]:
        return [j for j in jobs.list() if j["kind"] == "numbers" and j["params"].get("videoId") == vid]

    @r.get("/library/{vid}/players")
    def get_players(vid: str):
        vdir = vdir_of(vid)
        a = results.summary(vdir)
        nums = read_json(numbers.file(vdir))
        rec = identities.read(vdir) if a else None
        js = jobs_for(vid)
        running = next((j for j in js if j["status"] in ("queued", "running")), None)
        last_err = next((j for j in js if j["status"] == "error"), None)
        return {
            "analyzed": bool(a), "numbers": nums, "stale": bool(nums and a and nums.get("analysis", {}).get("finishedAt") != a.get("finishedAt")),
            "identities": rec, "suggestions": identities.suggestions(vdir, rec, nums) if a and rec and rec["identities"] else [],
            "spans": identities.spans(vdir) if a else {},
            "reader": {"model": stack.present(p, "numeros"), "component": bool(components.installed("numeros"))},
            "job": running, "lastError": last_err.get("error") if last_err and not running else None,
        }

    @r.post("/library/{vid}/numbers")
    def start_numbers(vid: str):
        vdir = vdir_of(vid)
        if not results.summary(vdir):
            raise VisionError("not_analyzed", "Este video todavía no está analizado.", "Analiza primero el video (balón y jugadores).", status=409)
        stack.require(p, "numeros")
        if not components.installed("numeros"):
            raise VisionError("needs_component", "Falta el componente opcional «Números de camiseta» (EasyOCR).",
                              "Se instala al descargar el modelo en Visión → Modelos.")
        running = next((j for j in jobs_for(vid) if j["status"] in ("queued", "running")), None)
        return {"job": running or jobs.submit("numbers", {"videoId": vid}, "Leer números y colores")}

    @r.put("/library/{vid}/players/tracks/{tid}")
    def put_identity(vid: str, tid: str, body: dict = Body(...)):
        return {"identities": identities.set_identity(vdir_of(vid), tid, body)}

    @r.delete("/library/{vid}/players/tracks/{tid}")
    def delete_identity(vid: str, tid: str, reject: str | None = None, notLike: str | None = None):  # noqa: N803 (query name)
        return {"identities": identities.clear_identity(vdir_of(vid), tid, reject, notLike)}

    @r.put("/library/{vid}/players/groups/{group}")
    def put_group(vid: str, group: int, body: dict = Body(...)):
        return {"identities": identities.set_group_team(vdir_of(vid), group, body.get("team"))}

    @r.get("/library/{vid}/players/crops/{name}")
    def crop(vid: str, name: str):
        if not CROP.match(name):
            raise VisionError("bad_param", "Nombre de recorte no válido.")
        f = numbers.crops_dir(vdir_of(vid)) / name
        if not f.exists():
            raise VisionError("not_found", "Ese recorte no existe.", status=404)
        return FileResponse(f, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"})

    return r


def handlers(p: Paths, videos_dir: Path | None) -> dict:
    def need() -> Path:
        if not videos_dir:
            raise VisionError("no_library", "El módulo no conoce la carpeta de la Videoteca.", status=503)
        return videos_dir
    return {"numbers": lambda c: numbers.run(c, p, need())}
