"""Background jobs: a persistent queue with two lanes, one job at a time per lane.

    gpu lane: train, evaluate, prelabel, analyze, bench, actions, poses, actions-eval   (never two GPU jobs at once:
              8 GB is not enough)
    io lane:  extract, import, download, engine-download, remap   (can run while a model trains)

Jobs survive restarts in jobs.json: a job that was running when the service stopped is marked «interrupted»;
an interrupted or cancelled training can be resumed from its last checkpoint.
"""
from __future__ import annotations

import os
import signal
import subprocess
import threading
import time
import traceback
from typing import Callable

from .errors import VisionError, friendly
from .store import LOCK, Paths, new_id, now_iso, read_json, write_json

LANES = {"train": "gpu", "evaluate": "gpu", "prelabel": "gpu", "analyze": "gpu", "bench": "gpu",
         "actions": "gpu", "poses": "gpu", "actions-eval": "gpu",
         "extract": "io", "import": "io", "download": "io", "engine-download": "io", "remap": "io", "component": "io"}
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
FINISHED = ("done", "error", "canceled", "interrupted")


class Cancelled(Exception):
    pass


class Ctx:
    """What a handler sees: its job, progress reporting and cancellation."""

    def __init__(self, jobs: "Jobs", job: dict):
        self.jobs, self.job = jobs, job
        self._last_save = 0.0

    @property
    def params(self) -> dict:
        return self.job["params"]

    def progress(self, pct: float | None, message: str | None = None, **extra) -> None:
        prog = dict(self.job.get("progress") or {})
        if pct is not None:
            prog["pct"] = round(max(0.0, min(1.0, float(pct))), 4)
        if message is not None:
            prog["message"] = message
        prog.update(extra)
        self.job["progress"] = prog
        now = time.time()
        if now - self._last_save > 2:  # persist at most every 2 s; the API reads the in-memory copy
            self._last_save = now
            self.jobs.save()

    def cancelled(self) -> bool:
        return self.jobs.cancel_requested(self.job["id"])

    def set_killer(self, fn: Callable[[], None] | None) -> None:
        self.jobs.killers[self.job["id"]] = fn


def kill_tree(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], capture_output=True, creationflags=NO_WINDOW)
    else:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            return
        try:
            proc.wait(10)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)


class Jobs:
    def __init__(self, p: Paths, handlers: dict[str, Callable[[Ctx], dict]]):
        self.p = p
        self.handlers = handlers
        self.killers: dict[str, Callable[[], None] | None] = {}
        self._cancel: set[str] = set()
        self._cv = threading.Condition(LOCK)
        jobs = read_json(p.jobs_file, []) or []
        for j in jobs:
            if j["status"] == "running":
                j["status"] = "interrupted"
                j["endedAt"] = now_iso()
                j["error"] = {"code": "interrupted", "message": "El servicio se cerró mientras este trabajo corría.",
                              "hint": "Puedes reanudarlo." if j["kind"] == "train" else "Vuelve a lanzarlo."}
        self.jobs: list[dict] = jobs
        self.save()
        self._stop = False
        self.threads = [threading.Thread(target=self._loop, args=(lane,), daemon=True, name=f"jobs-{lane}") for lane in ("gpu", "io")]
        for t in self.threads:
            t.start()

    # ───────────── API ─────────────
    def save(self) -> None:
        with LOCK:
            write_json(self.p.jobs_file, self.jobs[-300:])

    def submit(self, kind: str, params: dict, title: str) -> dict:
        if kind not in self.handlers:
            raise VisionError("bad_request", f"Tipo de trabajo desconocido: {kind}")
        job = {"id": new_id("j"), "kind": kind, "lane": LANES[kind], "title": title, "params": params, "status": "queued",
               "createdAt": now_iso(), "startedAt": None, "endedAt": None, "progress": {"pct": 0, "message": "En cola"},
               "result": None, "error": None}
        with self._cv:
            self.jobs.append(job)
            self.save()
            self._cv.notify_all()
        return job

    def list(self) -> list[dict]:
        with LOCK:
            return [dict(j) for j in reversed(self.jobs)]

    def get(self, jid: str) -> dict:
        with LOCK:
            for j in self.jobs:
                if j["id"] == jid:
                    return j
        raise VisionError("not_found", "Ese trabajo ya no existe.", status=404)

    def cancel_requested(self, jid: str) -> bool:
        return jid in self._cancel

    def cancel(self, jid: str) -> dict:
        with self._cv:
            j = self.get(jid)
            if j["status"] == "queued":
                j.update(status="canceled", endedAt=now_iso())
                self.save()
                return j
            if j["status"] != "running":
                raise VisionError("not_running", "Ese trabajo ya terminó.")
            self._cancel.add(jid)
            killer = self.killers.get(jid)
        if killer:
            killer()
        return j

    def resume(self, jid: str) -> dict:
        with self._cv:
            j = self.get(jid)
            if j["kind"] != "train" or j["status"] not in ("canceled", "interrupted", "error"):
                raise VisionError("not_resumable", "Solo se puede reanudar un entrenamiento detenido.")
            if not (self.p.runs / jid / "train" / "weights" / "last.pt").exists():
                raise VisionError("not_resumable", "Este entrenamiento no llegó a guardar ninguna época.", "Lánzalo de nuevo.")
            j.update(status="queued", endedAt=None, error=None, params={**j["params"], "resume": True},
                     progress={**(j.get("progress") or {}), "message": "En cola (reanudar)"})
            self._cancel.discard(jid)
            self.save()
            self._cv.notify_all()
            return j

    def delete(self, jid: str) -> None:
        with self._cv:
            j = self.get(jid)
            if j["status"] in ("queued", "running"):
                raise VisionError("busy", "Cancela el trabajo antes de borrarlo.")
            self.jobs.remove(j)
            self.save()

    def busy(self) -> dict:
        with LOCK:
            return {"running": [j["id"] for j in self.jobs if j["status"] == "running"],
                    "queued": [j["id"] for j in self.jobs if j["status"] == "queued"]}

    # ───────────── Worker ─────────────
    def _next(self, lane: str) -> dict | None:
        for j in self.jobs:
            if j["status"] == "queued" and j["lane"] == lane:
                return j
        return None

    def _loop(self, lane: str) -> None:
        while not self._stop:
            with self._cv:
                job = self._next(lane)
                while job is None and not self._stop:
                    self._cv.wait(1.0)
                    job = self._next(lane)
                if self._stop:
                    return
                job.update(status="running", startedAt=job.get("startedAt") or now_iso())
                self.save()
            ctx = Ctx(self, job)
            try:
                result = self.handlers[job["kind"]](ctx)
                status = "canceled" if ctx.cancelled() else "done"
                with LOCK:
                    job.update(status=status, result=result, endedAt=now_iso())
                    if status == "done":
                        job["progress"] = {**(job.get("progress") or {}), "pct": 1.0}
            except Cancelled:
                with LOCK:
                    job.update(status="canceled", endedAt=now_iso())
            except VisionError as e:
                with LOCK:
                    job.update(status="canceled" if ctx.cancelled() else "error", error=e.to_dict(), endedAt=now_iso())
            except Exception as e:  # noqa: BLE001 — every failure must reach the user, never kill the worker
                tb = traceback.format_exc()
                (self.p.logs / f"{job['id']}.error.txt").write_text(tb, encoding="utf-8")
                with LOCK:
                    job.update(status="canceled" if ctx.cancelled() else "error", error=friendly(f"{tb}\n{e}"), endedAt=now_iso())
            finally:
                with self._cv:
                    self._cancel.discard(job["id"])
                    self.killers.pop(job["id"], None)
                    self.save()

    def stop(self) -> None:
        self._stop = True
        for jid, k in list(self.killers.items()):
            if k:
                k()
