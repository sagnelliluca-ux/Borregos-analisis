"""Engines that can name an action, and the pose model.

    vv-original    VolleyVision's action detector (YOLOv8m, 5 classes), downloaded on your computer with a pinned
                   SHA-256 (never shipped inside the app: its licence forbids redistributing modified material)
    acciones:vNNN  the action versions you train (family «acciones», see models.py)
    pose           YOLO11s-pose from Ultralytics, used by the pose-prototype engine

Every engine card carries its source, licence and SHA-256. Downloaded files keep a small record next to them
(motores/<key>.json) with the SHA-256 actually found, when, and the evaluations on your validation videos.
"""
from __future__ import annotations

import os
from pathlib import Path
from typing import Callable

from .. import ACTION_CLASSES
from ..errors import VisionError
from ..models import fetch_file, get_version, list_versions, model_path, sha256, update_version
from ..pipeline import runtime
from ..store import LOCK, Paths, now_iso, read_json, write_json

VV_COMMIT = "b284ac848dc1d00b2a7a58ea84ef768db9bd3065"
VV_PATH = "Stage II - Players & Actions/actions/yV8_medium/weights/best.pt"
VV_URL = os.environ.get("VV_WEIGHTS_URL", f"https://raw.githubusercontent.com/shukkkur/VolleyVision/{VV_COMMIT}/"
                        "Stage%20II%20-%20Players%20%26%20Actions/actions/yV8_medium/weights/best.pt")
POSE_URL = os.environ.get("POSE_WEIGHTS_URL", "https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11s-pose.pt")

ENGINES: dict[str, dict] = {
    "vv-original": {
        "kind": "detector", "label": "VolleyVision original", "model": "YOLOv8m (Ultralytics 8.0.91), 5 clases",
        "file": "volleyvision/acciones_yolov8m.pt", "url": VV_URL, "mb": 52, "imgsz": 640,
        "sha256": "e536cc630d6595bc88cd96a5451d656858ddf0f302773e2457d5f9f6b8db035a",
        "classes": list(ACTION_CLASSES),
        "source": {"repo": "https://github.com/shukkkur/VolleyVision", "commit": VV_COMMIT, "path": VV_PATH,
                   "author": "Shakhansho Sabzaliev (University of Central Asia, 2023)"},
        "license": {
            "name": "CC BY-NC-ND 4.0 (README) · AGPL-3.0 (LICENSE.md)",
            "text": "El repositorio se contradice: el README declara CC BY-NC-ND 4.0 y el archivo LICENSE.md es AGPL-3.0. "
                    "Ambas permiten el uso personal no comercial. «ND» prohíbe distribuir material modificado: por eso la app "
                    "no incluye estos pesos, los descarga en tu equipo desde el repositorio original (commit fijo, SHA-256 fijo). "
                    "Atribución: VolleyVision, Shakhansho Sabzaliev.",
            "urls": ["https://creativecommons.org/licenses/by-nc-nd/4.0/", "https://www.gnu.org/licenses/agpl-3.0.html"],
        },
        "authorMetrics": {"map50": 0.924, "precision": 0.924, "recall": 0.894,
                          "note": "Del autor, sobre su propia validación. Roboflow dividió esas imágenes al azar y hay fotogramas casi "
                                  "iguales a ambos lados: es optimista. La métrica que cuenta es la de tus videos de validación."},
        "limits": ["No distingue recepción de defensa: las dos son «defense» (la secuencia del rally decide).",
                   "El «saque» suele dispararse en la preparación, antes del golpe: el instante lo da el balón.",
                   "Cerca de la red confunde bloqueo y ataque.",
                   "Entrenado a 640 px: en tomas abiertas los jugadores lejanos son pequeños."],
    },
    "pose": {
        "kind": "pose", "label": "YOLO11s-pose", "model": "YOLO11s-pose (Ultralytics), 17 puntos del cuerpo",
        "file": "pose/yolo11s-pose.pt", "url": POSE_URL, "mb": 20, "imgsz": 320, "sha256": None,
        "source": {"repo": "https://github.com/ultralytics/assets", "release": "v8.3.0", "asset": "yolo11s-pose.pt", "author": "Ultralytics"},
        "license": {
            "name": "AGPL-3.0 (Ultralytics)",
            "text": "Los pesos de Ultralytics se distribuyen bajo AGPL-3.0, la misma licencia de la librería que ya usa el módulo. "
                    "Ultralytics no publica un SHA-256 del archivo: se guarda el SHA-256 que tenía al descargarlo y se comprueba "
                    "que sea un modelo de pose de 17 puntos.",
            "urls": ["https://www.gnu.org/licenses/agpl-3.0.html", "https://www.ultralytics.com/license"],
        },
        "limits": ["Con jugadores pequeños o tapados los puntos fallan: la pose se calcula sobre un recorte ampliado del jugador."],
    },
}


def path(p: Paths, key: str) -> Path:
    if key not in ENGINES:
        raise VisionError("bad_param", f"Motor desconocido: {key}")
    return p.engines / ENGINES[key]["file"]


def _record_path(p: Paths, key: str) -> Path:
    return p.engines / f"{key}.json"


def record(p: Paths, key: str) -> dict:
    return read_json(_record_path(p, key), {}) or {}


def update_record(p: Paths, key: str, changes: dict) -> dict:
    with LOCK:
        r = {**record(p, key), **changes}
        write_json(_record_path(p, key), r)
        return r


def card(p: Paths, key: str) -> dict:
    e = ENGINES[key]
    rec = record(p, key)
    present = path(p, key).exists()
    return {"key": key, **{k: v for k, v in e.items() if k not in ("file", "url")}, "present": present,
            "downloadedAt": rec.get("downloadedAt") if present else None, "sha256Found": rec.get("sha256") if present else None,
            "evals": rec.get("evals") or {}}


def own_cards(p: Paths) -> list[dict]:
    """The action versions you trained, as detector engines."""
    out = []
    for v in list_versions(p, "acciones"):
        out.append({"key": f"acciones:{v['id']}", "kind": "detector", "label": f"Acciones {v['id']}", "present": True,
                    "model": f"YOLO11{(v.get('params') or {}).get('size', '')}", "active": v["active"], "createdAt": v["createdAt"],
                    "imgsz": int((v.get("params") or {}).get("imgsz", 640)), "classes": v.get("classes"),
                    "metrics": v.get("metrics"), "perClass": v.get("perClass"), "evals": v.get("evals") or {},
                    "license": {"name": "Tuyo", "text": "Entrenado en tu equipo con los datasets que elegiste (ver su licencia en Datasets)."}})
    return out


def detector_keys(p: Paths) -> list[str]:
    keys = ["vv-original"] if path(p, "vv-original").exists() else []
    return keys + [c["key"] for c in own_cards(p)]


def download(p: Paths, key: str, progress: Callable[[float, str], None] = lambda *_: None,
             cancelled: Callable[[], bool] = lambda: False) -> dict:
    e = ENGINES.get(key)
    if not e:
        raise VisionError("bad_param", f"Motor desconocido: {key}")
    dst = path(p, key)
    if dst.exists() and (not e["sha256"] or sha256(dst) == e["sha256"]):
        return {"key": key, "already": True}
    got = fetch_file(e["url"], dst, e["sha256"], f"el modelo «{e['label']}»", progress, cancelled)
    if got is None:
        return {"key": key, "cancelled": True}
    if e["kind"] == "pose":
        try:
            _check_pose_file(dst)
        except VisionError:
            dst.unlink(missing_ok=True)
            raise
    update_record(p, key, {"sha256": got, "downloadedAt": now_iso(), "url": e["url"], "bytes": dst.stat().st_size})
    return {"key": key, "sha256": got}


def _check_pose_file(f: Path) -> None:
    from ultralytics import YOLO
    try:
        m = YOLO(str(f))
        kpt = list(getattr(m.model, "kpt_shape", None) or (m.model.yaml or {}).get("kpt_shape") or [])
    except Exception as ex:  # noqa: BLE001
        raise VisionError("bad_model", "El archivo descargado no es un modelo de Ultralytics válido.", str(ex)[:200])
    if m.task != "pose" or kpt[:1] != [17]:
        raise VisionError("bad_model", "El archivo descargado no es un modelo de pose de 17 puntos.", "No se usó.")


# ───────────── Loading ─────────────

def _action_map(label: str):
    def class_map(names: dict[int, str]) -> dict[int, int]:
        m = {k: ACTION_CLASSES.index(v) for k, v in names.items() if v in ACTION_CLASSES}
        if not m:
            raise VisionError("bad_model", f"{label} no tiene clases de acción (block, defense, serve, set, spike).")
        return m
    return class_map


def resolve_detector(p: Paths, key: str) -> dict:
    """Path, SHA-256 and image size of a detector engine; fails clearly if it is not available."""
    if key == "vv-original":
        f = path(p, key)
        if not f.exists():
            raise VisionError("no_model", "Falta descargar el motor «VolleyVision original».", "Descárgalo en Visión → Entrenamiento → Acciones.")
        return {"key": key, "label": ENGINES[key]["label"], "path": f, "sha256": record(p, key).get("sha256") or ENGINES[key]["sha256"],
                "imgsz": ENGINES[key]["imgsz"]}
    if key.startswith("acciones:"):
        vid = key.split(":", 1)[1]
        meta = get_version(p, vid, "acciones")
        sha = meta.get("sha256")
        if not sha:
            sha = sha256(model_path(p, vid, "acciones"))
            update_version(p, vid, {"sha256": sha}, "acciones")
        return {"key": key, "label": f"Acciones {vid}", "path": model_path(p, vid, "acciones"), "sha256": sha,
                "imgsz": int((meta.get("params") or {}).get("imgsz", 640))}
    raise VisionError("bad_param", f"Motor de acciones desconocido: {key}")


def load_detector(p: Paths, key: str) -> runtime.Loaded:
    r = resolve_detector(p, key)
    return runtime.load_weights(key, r["path"], r["sha256"], r["imgsz"], _action_map(r["label"]))


def pose_available(p: Paths) -> bool:
    return path(p, "pose").exists()


def load_pose(p: Paths) -> runtime.Loaded:
    f = path(p, "pose")
    if not f.exists():
        raise VisionError("no_model", "Falta descargar el modelo de pose.", "Descárgalo en Visión → Entrenamiento → Acciones.")
    sha = record(p, "pose").get("sha256") or sha256(f)
    return runtime.load_weights("pose", f, sha, ENGINES["pose"]["imgsz"], lambda names: {0: 0}, task="pose")


def save_eval(p: Paths, key: str, name: str, result: dict) -> None:
    """Stores an evaluation (e.g. «mis-videos») on the engine card or on the trained version."""
    if key.startswith("acciones:"):
        vid = key.split(":", 1)[1]
        meta = get_version(p, vid, "acciones")
        update_version(p, vid, {"evals": {**(meta.get("evals") or {}), name: {**result, "at": now_iso()}}}, "acciones")
    else:
        update_record(p, key, {"evals": {**(record(p, key).get("evals") or {}), name: {**result, "at": now_iso()}}})
