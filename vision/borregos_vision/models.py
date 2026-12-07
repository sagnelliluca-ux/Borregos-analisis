"""Model versions (models/versiones/vNNN/model.pt + metadata.json), the active version and the base weights."""
from __future__ import annotations

import hashlib
import os
import shutil
import urllib.request
from pathlib import Path
from typing import Callable

from . import CLASSES
from .errors import VisionError
from .store import LOCK, Paths, now_iso, read_json, write_json

# Tobio weights, pinned to the imported commit (see vision/third_party/tobio/UPSTREAM.md).
TOBIO_COMMIT = "46fa777f4138f01351e3d80a57f75e2eb06ecec2"
TOBIO_URL = os.environ.get("TOBIO_WEIGHTS_URL", f"https://raw.githubusercontent.com/FinityFly/tobio/{TOBIO_COMMIT}/app/backend/models")
BASE_MODELS = {
    "ball": {"file": "best_balltracker.pt", "sha256": "aab027fc5cf80760a9cf8ea34c3385e4d66c6af011078c67523c45e380573d0f",
             "mb": 16, "label": "Balón (Tobio, YOLO11n)", "classes": {"volleyball": "ball"}},
    "player": {"file": "best_playertracker.pt", "sha256": "eb1d09f71008e8bc505054d771f0c680d7cdebbe1f2a0b08c72ce07457684104",
               "mb": 5.5, "label": "Jugadores (Tobio, YOLO11n)", "classes": {"player": "player"}},
    "court": {"file": "best_courttracker.pt", "sha256": "bc659d3508bfa3968d33d9bcc3a648f7825c6e84c6cd1e218c17f448b4a02d2b",
              "mb": 6, "label": "Cancha (Tobio, YOLO11n-seg)", "classes": {}},
    "serve": {"file": "best_serverecognizer.pt", "sha256": "520e13d771af545f7940e37f8b0264e6887de37cdb8e59dc28ad16896ccb4eae",
              "mb": 5.5, "label": "Saque (Tobio, YOLO11n)", "classes": {}},
    "actions": {"file": "best_actionclassifier.pt", "sha256": "40077e6ac8aad3df664a65a8b40851837fcb4aa3cbff5d1e36a4f60a0bdc0172",
                "mb": 52, "label": "Acciones (Tobio, YOLOv8m)", "classes": {}},
}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def base_path(p: Paths, key: str) -> Path:
    return p.base_models / "tobio" / BASE_MODELS[key]["file"]


def base_status(p: Paths) -> list[dict]:
    return [{"key": k, "label": m["label"], "mb": m["mb"], "present": base_path(p, k).exists()} for k, m in BASE_MODELS.items()]


def download_base(p: Paths, keys: list[str], progress: Callable[[float, str], None] = lambda *_: None,
                  cancelled: Callable[[], bool] = lambda: False) -> dict:
    done = []
    for i, k in enumerate(keys):
        if k not in BASE_MODELS:
            raise VisionError("bad_request", f"Modelo base desconocido: {k}")
        m = BASE_MODELS[k]
        dst = base_path(p, k)
        if dst.exists() and sha256(dst) == m["sha256"]:
            done.append(k)
            continue
        if cancelled():
            break
        progress(i / len(keys), f"Descargando {m['label']}")
        dst.parent.mkdir(parents=True, exist_ok=True)
        tmp = dst.with_suffix(".part")
        try:
            with urllib.request.urlopen(f"{TOBIO_URL}/{m['file']}", timeout=120) as r, open(tmp, "wb") as f:
                shutil.copyfileobj(r, f, 1 << 20)
        except OSError as e:
            tmp.unlink(missing_ok=True)
            raise VisionError("network", "No se pudo descargar el modelo base de Tobio.", f"Revisa la conexión a internet ({e}).")
        if sha256(tmp) != m["sha256"]:
            tmp.unlink(missing_ok=True)
            raise VisionError("checksum", "El modelo descargado no coincide con el esperado (SHA-256).", "No se usó. Inténtalo de nuevo.")
        os.replace(tmp, dst)
        done.append(k)
    return {"downloaded": done}


# ───────────── Versions ─────────────

def list_versions(p: Paths) -> list[dict]:
    active = active_id(p)
    out = []
    for d in sorted(p.versions.iterdir()) if p.versions.exists() else []:
        m = read_json(d / "metadata.json")
        if m and (d / "model.pt").exists():
            out.append({**m, "active": m["id"] == active})
    return sorted(out, key=lambda m: m["id"], reverse=True)


def get_version(p: Paths, vid: str) -> dict:
    m = read_json(p.versions / vid / "metadata.json")
    if not m:
        raise VisionError("not_found", "Esa versión ya no existe.", status=404)
    return {**m, "active": m["id"] == active_id(p)}


def model_path(p: Paths, vid: str) -> Path:
    return p.versions / vid / "model.pt"


def next_version_id(p: Paths) -> str:
    nums = [int(d.name[1:]) for d in p.versions.iterdir() if d.name[:1] == "v" and d.name[1:].isdigit()] if p.versions.exists() else []
    return f"v{(max(nums) + 1) if nums else 1:03d}"


def register_version(p: Paths, weights: Path, metadata: dict) -> dict:
    with LOCK:
        vid = next_version_id(p)
        d = p.versions / vid
        d.mkdir(parents=True)
        shutil.copy2(weights, d / "model.pt")
        meta = {"id": vid, "createdAt": now_iso(), "classes": list(CLASSES), **metadata}
        write_json(d / "metadata.json", meta)
        if not active_id(p):  # the first version becomes active by itself; later ones only when chosen
            activate(p, vid)
    return get_version(p, vid)


def update_version(p: Paths, vid: str, changes: dict) -> dict:
    with LOCK:
        m = get_version(p, vid)
        m.pop("active", None)
        m.update(changes)
        write_json(p.versions / vid / "metadata.json", m)
    return get_version(p, vid)


def active_id(p: Paths) -> str | None:
    a = read_json(p.active_file, {}) or {}
    vid = a.get("versionId")
    return vid if vid and model_path(p, vid).exists() else None


def activate(p: Paths, vid: str) -> dict:
    if not model_path(p, vid).exists():
        raise VisionError("not_found", "Esa versión ya no existe.", status=404)
    write_json(p.active_file, {"versionId": vid, "since": now_iso()})
    return {"versionId": vid}


def delete_version(p: Paths, vid: str) -> None:
    if active_id(p) == vid:
        raise VisionError("active_version", "No se puede borrar la versión activa.", "Activa otra versión primero.")
    d = p.versions / vid
    if not d.exists():
        raise VisionError("not_found", "Esa versión ya no existe.", status=404)
    shutil.rmtree(d)
