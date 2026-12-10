"""Routes of «Visión en vivo» (the main app checks that the video is the organisation's and starts / ends sessions
with the recordings)."""
from __future__ import annotations

from fastapi import APIRouter, Body

from ..errors import VisionError
from ..pipeline import results
from . import Manager


def router(m: Manager) -> APIRouter:
    r = APIRouter()

    @r.get("/live/sessions")
    def sessions():
        return {"sessions": m.list()}

    @r.post("/live/warm")
    def warm():
        return {"warm": m.warm()}

    @r.get("/live/warm")
    def warm_state():
        return {"warm": dict(m.warm_state)}

    @r.post("/live/sessions")
    def start(body: dict = Body(...)):
        vid = str(body.get("videoId") or "")
        results.check_id(vid)
        match = body.get("matchId")
        cam = body.get("cameraProfileId")
        if cam is not None and not isinstance(cam, str):
            raise VisionError("bad_param", "cameraProfileId no válido.")
        s = m.start(vid, str(match) if match else None, body.get("params") or {}, cam or None)
        return {"session": s.status}

    @r.post("/live/sessions/{vid}/end")
    def end(vid: str):
        return {"session": m.end(vid).status}

    @r.get("/live/sessions/{vid}")
    def events(vid: str, after: int = 0):
        return m.get(vid).events_after(max(0, int(after)))

    @r.get("/live/sessions/{vid}/chain")
    def chain(vid: str):
        return {"chain": m.get(vid).chain()}

    return r
