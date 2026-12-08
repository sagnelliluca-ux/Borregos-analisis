"""Training jobs. Ultralytics runs in a separate process (train_worker.py) so that cancelling frees the GPU at
once and a crash never takes the service down. The worker reports through runs/<job>/progress.jsonl."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

from . import dataset, family_of, gpu, live
from .errors import VisionError, friendly
from .jobs import NO_WINDOW, Cancelled, Ctx, kill_tree
from .models import active_id, base_path, get_version, model_path, register_version, update_version
from .store import Paths, now_iso, read_json, write_json

SIZES = ("n", "s", "m")
BASES = ("coco", "tobio-ball", "active", "scratch")
GPU_POLL_S = 15

DEFAULTS = {
    "family": "deteccion",
    "size": "s", "epochs": 100, "imgsz": 960, "batch": -1, "patience": 25, "base": "coco",
    "includeOwn": True, "includeUnreviewed": False, "datasets": [], "valRatio": 0.2,
    # Advanced
    "lr0": 0.01, "optimizer": "auto", "cosLr": False, "closeMosaic": 10, "freeze": 0, "workers": 4, "cache": False,
    "fliplr": 0.5, "scale": 0.5, "mosaic": 1.0, "mixup": 0.0, "copyPaste": 0.0, "seed": 0, "amp": True,
}
#: What changes for the other families when the request does not say otherwise.
FAMILY_DEFAULTS = {"acciones": {"size": "s", "imgsz": 640, "includeOwn": False, "includeUnreviewed": False}}


def _num(v, lo, hi, kind=float, name="valor"):
    try:
        x = kind(v)
    except (TypeError, ValueError):
        raise VisionError("bad_param", f"{name}: no es un número válido.")
    if not lo <= x <= hi:
        raise VisionError("bad_param", f"{name}: debe estar entre {lo} y {hi}.")
    return x


def validate(raw: dict) -> dict:
    fam = str((raw or {}).get("family") or "deteccion")
    family_of(fam)
    q = {**DEFAULTS, **FAMILY_DEFAULTS.get(fam, {}), **{k: v for k, v in (raw or {}).items() if k in DEFAULTS}, "family": fam}
    if fam != "deteccion":
        q["includeOwn"] = False  # own frames carry detection labels; actions come from datasets of their family
        if q["base"] == "tobio-ball":
            raise VisionError("bad_param", "El modelo de balón de Tobio no sirve como punto de partida para acciones.", "Elige COCO.")
    if q["size"] not in SIZES:
        raise VisionError("bad_param", "Tamaño de modelo desconocido (n, s o m).")
    if q["base"] not in BASES:
        raise VisionError("bad_param", "Punto de partida desconocido.")
    q["epochs"] = _num(q["epochs"], 1, 1000, int, "Épocas")
    q["imgsz"] = _num(q["imgsz"], 160, 1920, int, "Tamaño de imagen")
    if q["imgsz"] % 32:
        raise VisionError("bad_param", "El tamaño de imagen debe ser múltiplo de 32 (640, 960, 1280…).")
    q["batch"] = _num(q["batch"], -1, 256, int, "Lote")
    if q["batch"] == 0:
        q["batch"] = -1
    q["patience"] = _num(q["patience"], 0, 1000, int, "Paciencia")
    q["valRatio"] = _num(q["valRatio"], 0.05, 0.5, float, "Validación")
    q["lr0"] = _num(q["lr0"], 1e-6, 1.0, float, "Tasa de aprendizaje")
    q["closeMosaic"] = _num(q["closeMosaic"], 0, 1000, int, "Cerrar mosaico")
    q["freeze"] = _num(q["freeze"], 0, 30, int, "Capas congeladas")
    q["workers"] = _num(q["workers"], 0, 32, int, "Procesos de carga")
    for k in ("fliplr", "scale", "mosaic", "mixup", "copyPaste"):
        q[k] = _num(q[k], 0, 1, float, k)
    q["seed"] = _num(q["seed"], 0, 2**31 - 1, int, "Semilla")
    if q["optimizer"] not in ("auto", "SGD", "Adam", "AdamW"):
        raise VisionError("bad_param", "Optimizador desconocido.")
    if q["cache"] not in (False, "ram", "disk"):
        raise VisionError("bad_param", "Caché desconocida (no, ram o disk).")
    if q["base"] == "tobio-ball" and q["size"] != "n":
        raise VisionError("bad_param", "El modelo de balón de Tobio solo existe en tamaño n.", "Elige tamaño n o parte de COCO.")
    for k in ("includeOwn", "includeUnreviewed", "cosLr", "amp"):
        q[k] = bool(q[k])
    q["datasets"] = [str(d) for d in q["datasets"] or []]
    return q


def resolve_base(p: Paths, q: dict) -> str:
    if q["base"] == "coco":
        return f"yolo11{q['size']}.pt"  # Ultralytics downloads it (5–40 MB) the first time
    if q["base"] == "scratch":
        return f"yolo11{q['size']}.yaml"
    if q["base"] == "tobio-ball":
        path = base_path(p, "ball")
        if not path.exists():
            raise VisionError("no_model", "Falta el modelo de balón de Tobio.", "Descárgalo en «Módulo» → «Modelos base».")
        return str(path)
    fam = q.get("family", "deteccion")
    vid = active_id(p, fam)
    if not vid:
        raise VisionError("no_model", "Todavía no hay una versión activa.", "Elige «COCO» como punto de partida para la primera versión.")
    return str(model_path(p, vid, fam))


def precheck(p: Paths, q: dict) -> dict | None:
    """Before starting (and again when the job leaves the queue): never while «En vivo» is active; for actions,
    nvidia-smi must see the GPU and PyTorch must use it."""
    live.refuse_if_live(p)
    if q.get("family", "deteccion") != "deteccion":
        return gpu.training_check()
    return None


def _read_progress(path: Path, offset: int) -> tuple[list[dict], int]:
    try:
        with open(path, encoding="utf-8") as f:
            f.seek(offset)
            data = f.read()
    except FileNotFoundError:
        return [], offset
    if not data.endswith("\n"):  # half-written line: read it next time
        data = data[: data.rfind("\n") + 1]
    out = []
    for line in data.splitlines():
        try:
            out.append(json.loads(line))
        except json.JSONDecodeError:
            pass
    return out, offset + len(data.encode("utf-8"))


def series(p: Paths, jid: str) -> list[dict]:
    """Per-epoch metrics of a training job (for the charts)."""
    events, _ = _read_progress(p.runs / jid / "progress.jsonl", 0)
    by_epoch: dict[int, dict] = {}
    for e in events:
        if e.get("t") == "epoch":
            by_epoch[e["epoch"]] = e  # a resumed run may repeat the epoch it stopped in
    return [by_epoch[k] for k in sorted(by_epoch)]


def log_tail(p: Paths, jid: str, lines: int = 200) -> str:
    try:
        text = (p.runs / jid / "log.txt").read_text(encoding="utf-8", errors="replace")
    except FileNotFoundError:
        return ""
    return "\n".join(text.replace("\r", "\n").splitlines()[-lines:])


def run(ctx: Ctx, p: Paths) -> dict:
    job = ctx.job
    run_dir = p.runs / job["id"]
    resume = bool(ctx.params.get("resume"))
    if resume:
        cfg = read_json(run_dir / "config.json")
        if not cfg:
            raise VisionError("not_resumable", "Falta la configuración de este entrenamiento.")
        check = precheck(p, cfg["params"])
        cfg["resume"] = True
    else:
        q = validate(ctx.params)
        check = precheck(p, q)
        fam = q["family"]
        ctx.progress(0.0, "Preparando el conjunto de datos", gpuCheck=check)
        stats = dataset.build(p, job["id"], include_own=q["includeOwn"], include_unreviewed=q["includeUnreviewed"],
                              datasets=q["datasets"], val_ratio=q["valRatio"], seed=q["seed"], family=fam)
        run_dir.mkdir(parents=True, exist_ok=True)
        cfg = {"jobId": job["id"], "family": fam, "classes": list(family_of(fam)["classes"]), "params": q, "base": resolve_base(p, q),
               "baseFrom": active_id(p, fam) if q["base"] == "active" else q["base"],
               "data": (p.builds / job["id"] / "data.yaml").as_posix(), "dataset": stats, "runDir": run_dir.as_posix(),
               "device": gpu.device(), "resume": False, "createdAt": now_iso(), "gpuCheck": check}
        ctx.job["dataset"] = stats
    if check:
        ctx.progress(None, None, gpuCheck=check)
    write_json(run_dir / "config.json", cfg)
    (run_dir / "error.json").unlink(missing_ok=True)
    gpu.free_memory()

    env = {**os.environ, "PYTHONUNBUFFERED": "1", "YOLO_VERBOSE": "True"}
    env["PYTHONPATH"] = os.pathsep.join([str(Path(__file__).resolve().parent.parent), env.get("PYTHONPATH", "")])
    log = open(run_dir / "log.txt", "a", encoding="utf-8")
    log.write(f"\n===== {'Reanudado' if resume else 'Inicio'} {now_iso()} =====\n")
    log.flush()
    p.base_models.mkdir(parents=True, exist_ok=True)
    proc = subprocess.Popen([sys.executable, "-m", "borregos_vision.train_worker", str(run_dir)], cwd=str(p.base_models),
                            stdout=log, stderr=subprocess.STDOUT, env=env, creationflags=NO_WINDOW,
                            start_new_session=os.name != "nt")
    ctx.set_killer(lambda: kill_tree(proc))
    offset = 0
    # On resume keep reading from the end of the previous session's events.
    if resume and (run_dir / "progress.jsonl").exists():
        offset = (run_dir / "progress.jsonl").stat().st_size
    session = {"first": None}
    last_poll = 0.0
    try:
        while True:
            if ctx.cancelled():  # also a cancel that arrived while the dataset was being built
                kill_tree(proc)
            events, offset = _read_progress(run_dir / "progress.jsonl", offset)
            for e in events:
                _apply(ctx, e, session)
            if time.time() - last_poll > GPU_POLL_S:
                # What nvidia-smi sees while training: proof that the GPU (not the CPU) is doing the work.
                last_poll = time.time()
                smi = gpu.nvidia_smi()
                if smi:
                    ctx.progress(None, None, gpu=smi)
            if proc.poll() is not None:
                events, offset = _read_progress(run_dir / "progress.jsonl", offset)
                for e in events:
                    _apply(ctx, e, session)
                break
            time.sleep(0.5)
    finally:
        kill_tree(proc)
        log.close()
    if ctx.cancelled():
        raise Cancelled()
    if proc.returncode != 0:
        err = read_json(run_dir / "error.json")
        raise VisionError(**(err or friendly(log_tail(p, job["id"], 60))))
    final = read_json(run_dir / "final.json")
    best = run_dir / "train" / "weights" / "best.pt"
    if not final or not best.exists():
        raise VisionError("no_result", "El entrenamiento terminó sin guardar un modelo.", "Revisa el registro.")
    fam = cfg.get("family", "deteccion")
    version = register_version(p, best, {
        "jobId": job["id"], "params": cfg["params"], "baseFrom": cfg["baseFrom"], "dataset": cfg["dataset"],
        "metrics": final["metrics"], "perClass": final["perClass"], "epochs": final["epochs"],
        "bestEpoch": final.get("bestEpoch"), "durationS": final.get("durationS"), "device": final.get("device"),
        "ultralytics": final.get("ultralytics"), "torch": final.get("torch"), "note": "",
        "gpuCheck": cfg.get("gpuCheck"), "firstEpochS": (ctx.job.get("progress") or {}).get("firstEpochS"),
    }, fam)
    out = {"versionId": version["id"], "family": fam, "metrics": final["metrics"], "perClass": final["perClass"]}
    if fam == "acciones":
        # The metric that counts: the hand-labelled frames of your own validation videos (if there are any yet).
        from .actions import validation
        ctx.progress(0.995, "Evaluando en tus videos de validación")
        try:
            out["misVideos"] = validation.evaluate_detector(p, f"acciones:{version['id']}")
        except VisionError as e:
            out["misVideos"] = {"skipped": e.message}
    return out


def _apply(ctx: Ctx, e: dict, session: dict | None = None) -> None:
    t = e.get("t")
    if t == "start":
        ctx.progress(None, f"Entrenando en {e.get('device', '')}", epochs=e.get("epochs"), device=e.get("device"))
    elif t == "batch":
        E = max(1, e.get("epochs") or 1)
        pct = ((e["epoch"] - 1) + e["batch"] / max(1, e["nb"])) / E
        ctx.progress(pct, f"Época {e['epoch']} de {E} · lote {e['batch']}/{e['nb']}", epoch=e["epoch"], eta=e.get("eta"))
    elif t == "epoch":
        E = max(1, e.get("epochs") or 1)
        extra = {}
        if session is not None and session.get("first") is None and e.get("epochTime"):
            # The first epoch measured in this session: the real time per epoch and what the whole run will take.
            session["first"] = e["epoch"]
            extra = {"firstEpochS": e["epochTime"], "firstEpoch": e["epoch"], "estimatedTotalS": round(e["epochTime"] * E)}
        ctx.progress(e["epoch"] / E, f"Época {e['epoch']} de {E} · mAP50 {e.get('map50', 0):.3f}", epoch=e["epoch"], eta=e.get("eta"), **extra)
    elif t == "final_eval":
        ctx.progress(0.99, "Evaluando el mejor modelo")


def retrain_params(p: Paths) -> dict:
    """«Reentrenar con mis correcciones»: same settings as the active version, starting from its weights and
    with all the data available now (including frames added from the analysis tab)."""
    vid = active_id(p)
    if not vid:
        raise VisionError("no_model", "No hay una versión activa para reentrenar.", "Entrena primero una versión.")
    prev = get_version(p, vid).get("params") or {}
    return {**DEFAULTS, **prev, "base": "active", "epochs": min(int(prev.get("epochs", 50)), 50), "resume": False}


def evaluate(ctx: Ctx, p: Paths) -> dict:
    """Validates several versions on the same validation set, so their numbers can be compared fairly."""
    from ultralytics import YOLO

    ids = ctx.params.get("versions") or []
    fam = ctx.params.get("family") or "deteccion"
    classes = family_of(fam)["classes"]
    if len(ids) < 1:
        raise VisionError("bad_request", "Elige al menos una versión.")
    data = ctx.params.get("buildId")
    if not data:
        q = validate({"family": fam, "includeOwn": True, "datasets": ctx.params.get("datasets") or []})
        ctx.progress(0.05, "Preparando el conjunto de validación")
        stats = dataset.build(p, ctx.job["id"], include_own=q["includeOwn"], datasets=q["datasets"], val_ratio=q["valRatio"], family=fam)
        data = ctx.job["id"]
        ctx.job["dataset"] = stats
    yaml_path = p.builds / data / "data.yaml"
    if not yaml_path.exists():
        raise VisionError("not_found", "Ese conjunto de validación ya no existe.")
    results = {}
    for i, vid in enumerate(ids):
        if ctx.cancelled():
            raise Cancelled()
        meta = get_version(p, vid, fam)
        ctx.progress(0.1 + 0.85 * i / len(ids), f"Evaluando {vid}")
        m = YOLO(str(model_path(p, vid, fam))).val(data=str(yaml_path), imgsz=int(meta.get("params", {}).get("imgsz", 960)), batch=8,
                                                    device=gpu.device(), plots=False, verbose=False, project=str(p.runs / ctx.job["id"]), name=vid)
        from .train_worker import metrics_of
        res = metrics_of(m, classes)
        results[vid] = res
        evals = {**(meta.get("evals") or {}), data: {**res, "at": now_iso()}}
        update_version(p, vid, {"evals": evals}, fam)
        gpu.free_memory()
    return {"buildId": data, "results": results}
