"""Whether «En vivo» is using the GPU. The live mode keeps <data>/envivo.json fresh (a heartbeat every few seconds)
while it runs; a heartbeat older than 15 s means it ended or crashed. No training starts while it is active.

«Visión en vivo» (livevision/) writes the heartbeat while a session runs: no training starts and the GPU queue
waits until it ends.
"""
from __future__ import annotations

import time

from .errors import VisionError
from .store import Paths, read_json, write_json

STALE_S = 15


def active(p: Paths) -> dict | None:
    r = read_json(p.live_file) or {}
    if r.get("active") and time.time() - float(r.get("heartbeat") or 0) < STALE_S:
        return r
    return None


def set_active(p: Paths, on: bool, who: str = "") -> dict:
    r = {"active": bool(on), "heartbeat": time.time(), "by": who[:60]}
    write_json(p.live_file, r)
    return r


def refuse_if_live(p: Paths) -> None:
    if active(p):
        raise VisionError("live_active", "«En vivo» está activo: no se puede iniciar un entrenamiento.",
                          "Termina el vivo y vuelve a lanzar el entrenamiento.", status=409)
