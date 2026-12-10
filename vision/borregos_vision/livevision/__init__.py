"""«Visión en vivo»: suggestions for the scouter from the camera that is recording the match.

One session at a time (the GPU is shared): the server of the app starts it when a camera starts recording a match
whose live vision is on, and ends it when that recording ends. While a session runs, the module is «en vivo»
(live.set_active heartbeat): no training starts and the GPU queue waits.
"""
from __future__ import annotations

import threading
import time
from pathlib import Path

from .. import live
from ..errors import VisionError
from ..store import Paths
from .session import Session, warm

KEEP_ENDED = 4
HEARTBEAT_S = 4.0


class Manager:
    def __init__(self, p: Paths, videos_dir: Path | None):
        self.p, self.videos_dir = p, videos_dir
        self.sessions: dict[str, Session] = {}
        self.lock = threading.Lock()
        self._stop = threading.Event()
        self._beat = threading.Thread(target=self._heartbeat, daemon=True, name="vivo-heartbeat")
        self._beat.start()
        self.warm_state: dict = {"state": "idle"}

    def warm(self) -> dict:
        """Load the models now, in the background (live vision was switched on: the recording will start soon)."""
        with self.lock:
            if self.warm_state.get("state") == "loading":
                return dict(self.warm_state)
            self.warm_state = {"state": "loading"}

        def run():
            try:
                r = warm(self.p)
                self.warm_state = {"state": "ready", **r}
            except VisionError as e:
                self.warm_state = {"state": "error", "error": {"code": e.code, "message": e.message, "hint": e.hint}}
            except Exception as e:  # noqa: BLE001
                self.warm_state = {"state": "error", "error": {"code": "internal", "message": f"{type(e).__name__}: {e}", "hint": None}}
        threading.Thread(target=run, daemon=True, name="vivo-warm").start()
        return dict(self.warm_state)

    def _heartbeat(self) -> None:
        while not self._stop.wait(HEARTBEAT_S):
            on = self.active() is not None
            if on or live.active(self.p):  # keep it fresh while running; switch it off once when it ends
                live.set_active(self.p, on, "visión en vivo")

    def active(self) -> Session | None:
        with self.lock:
            return next((s for s in self.sessions.values() if s.running()), None)

    def start(self, video_id: str, match_id: str | None, params: dict | None, camera_profile: str | None) -> Session:
        if not self.videos_dir:
            raise VisionError("no_library", "El módulo no conoce la carpeta de la Videoteca.", status=503)
        with self.lock:
            cur = self.sessions.get(video_id)
            if cur and cur.running():
                return cur
            other = next((s for s in self.sessions.values() if s.running()), None)
            if other:
                raise VisionError("live_busy", "Ya hay una sesión de visión en vivo (una cámara a la vez).",
                                  "Termina la otra grabación o apaga su visión en vivo.", status=409)
            s = Session(self.p, self.videos_dir, video_id, match_id, params, camera_profile)
            self.sessions[video_id] = s
            ended = [k for k, v in self.sessions.items() if not v.running() and k != video_id]
            for k in ended[:-KEEP_ENDED] if len(ended) > KEEP_ENDED else []:
                del self.sessions[k]
        live.set_active(self.p, True, "visión en vivo")
        s.start()
        return s

    def get(self, video_id: str) -> Session:
        with self.lock:
            s = self.sessions.get(video_id)
        if not s:
            raise VisionError("not_found", "No hay visión en vivo para esa grabación.", status=404)
        return s

    def end(self, video_id: str) -> Session:
        s = self.get(video_id)
        s.end()
        return s

    def list(self) -> list[dict]:
        with self.lock:
            return [dict(s.status) for s in self.sessions.values()]

    def stop(self) -> None:
        self._stop.set()
        with self.lock:
            sessions = list(self.sessions.values())
        for s in sessions:
            s.end()
        t0 = time.time()
        for s in sessions:
            s.join(max(0.1, 5 - (time.time() - t0)))
        if not any(s.running() for s in sessions):
            live.set_active(self.p, False, "")
