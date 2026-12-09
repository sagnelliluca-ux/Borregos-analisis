"""Model versions per family (model.pt + metadata.json), the active version of each family, the registry schema
(with its backups) and the Tobio base weights."""
from __future__ import annotations

import hashlib
import os
import shutil
import urllib.request
from pathlib import Path
from typing import Callable

from . import FAMILIES, family_of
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


def fetch_file(url: str, dst: Path, expected_sha256: str | None, what: str,
               progress: Callable[[float, str], None] = lambda *_: None, cancelled: Callable[[], bool] = lambda: False) -> str | None:
    """Downloads to dst.part, checks the SHA-256 (when one is pinned) and only then moves it into place.
    Returns the SHA-256 of the file, or None if cancelled."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(dst.suffix + ".part")
    try:
        with urllib.request.urlopen(url, timeout=120) as r, open(tmp, "wb") as f:
            total = int(r.headers.get("Content-Length") or 0)
            done = 0
            while chunk := r.read(1 << 20):
                if cancelled():
                    f.close()
                    tmp.unlink(missing_ok=True)
                    return None
                f.write(chunk)
                done += len(chunk)
                if total:
                    progress(done / total, f"Descargando {what}: {done >> 20} de {total >> 20} MB")
    except OSError as e:
        tmp.unlink(missing_ok=True)
        raise VisionError("network", f"No se pudo descargar {what}.", f"Revisa la conexión a internet ({e}).")
    got = sha256(tmp)
    if expected_sha256 and got != expected_sha256:
        tmp.unlink(missing_ok=True)
        raise VisionError("checksum", f"{what[:1].upper()}{what[1:]} descargado no coincide con el esperado (SHA-256).", "No se usó. Inténtalo de nuevo.")
    os.replace(tmp, dst)
    return got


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
        if fetch_file(f"{TOBIO_URL}/{m['file']}", dst, m["sha256"], "el modelo base de Tobio", cancelled=cancelled) is None:
            break
        done.append(k)
    return {"downloaded": done}


# ───────────── Registry (schema) ─────────────
#
# Schema 1 (before families): models/versiones/vNNN + models/active.json, no registry.json.
# Schema 2: the same files for the family «deteccion» (nothing moves) plus models/registry.json, a `family` field in
# every metadata.json, and models/<family>/versiones + models/<family>/active.json for the other families.

REGISTRY_SCHEMA = 2


def registry(p: Paths) -> dict:
    return read_json(p.registry_file, {}) or {}


def migrate(p: Paths) -> dict:
    """Brings the model registry to the current schema. Before changing anything it copies the registry (active.json
    and every metadata.json; the weights are never touched) to models/respaldos/<date>-esquema-<n>/. Idempotent."""
    with LOCK:
        reg = registry(p)
        old = int(reg.get("schemaVersion") or 1)
        if old >= REGISTRY_SCHEMA:
            return reg
        metas = sorted(p.versions.glob("*/metadata.json")) if p.versions.exists() else []
        backup = None
        if metas or p.active_file.exists():
            stamp = now_iso().replace(":", "").replace("+0000", "Z").replace("+00:00", "Z")
            backup = p.backups / f"{stamp}-esquema-{old}"
            backup.mkdir(parents=True, exist_ok=True)
            if p.active_file.exists():
                shutil.copy2(p.active_file, backup / "active.json")
            for m in metas:
                (backup / "versiones" / m.parent.name).mkdir(parents=True, exist_ok=True)
                shutil.copy2(m, backup / "versiones" / m.parent.name / "metadata.json")
            write_json(backup / "LEEME.json", {"from": old, "to": REGISTRY_SCHEMA, "at": now_iso(), "versions": [m.parent.name for m in metas],
                                               "restore": "Copia active.json y versiones/*/metadata.json de vuelta a models/ y borra models/registry.json."})
        for m in metas:
            meta = read_json(m)
            if meta and "family" not in meta:
                write_json(m, {**meta, "family": "deteccion"})
        reg = {"schemaVersion": REGISTRY_SCHEMA, "migratedAt": now_iso(), "from": old,
               "backup": str(backup.relative_to(p.models)) if backup else None, "families": list(FAMILIES)}
        write_json(p.registry_file, reg)
        return reg


# ───────────── Versions (per family; «deteccion» is the default everywhere) ─────────────

def _check_family(family: str) -> str:
    family_of(family)
    return family


def list_versions(p: Paths, family: str = "deteccion") -> list[dict]:
    root = p.family_versions(_check_family(family))
    active = active_id(p, family)
    out = []
    for d in sorted(root.iterdir()) if root.exists() else []:
        m = read_json(d / "metadata.json")
        if m and (d / "model.pt").exists():
            out.append({"family": family, **m, "active": m["id"] == active})
    return sorted(out, key=lambda m: m["id"], reverse=True)


def get_version(p: Paths, vid: str, family: str = "deteccion") -> dict:
    m = read_json(p.family_versions(_check_family(family)) / vid / "metadata.json")
    if not m:
        raise VisionError("not_found", "Esa versión ya no existe.", status=404)
    return {"family": family, **m, "active": m["id"] == active_id(p, family)}


def model_path(p: Paths, vid: str, family: str = "deteccion") -> Path:
    return p.family_versions(family) / vid / "model.pt"


def next_version_id(p: Paths, family: str = "deteccion") -> str:
    root = p.family_versions(family)
    nums = [int(d.name[1:]) for d in root.iterdir() if d.name[:1] == "v" and d.name[1:].isdigit()] if root.exists() else []
    return f"v{(max(nums) + 1) if nums else 1:03d}"


def register_version(p: Paths, weights: Path, metadata: dict, family: str = "deteccion", activate_first: bool = True) -> dict:
    """Copies the weights into a new version. The first version of a family becomes active by itself (unless
    `activate_first` is False: an imported engine never changes what is active); later ones only when chosen."""
    fam = family_of(family)
    with LOCK:
        vid = next_version_id(p, family)
        d = p.family_versions(family) / vid
        d.mkdir(parents=True)
        shutil.copy2(weights, d / "model.pt")
        meta = {"id": vid, "family": family, "createdAt": now_iso(), "classes": list(fam["classes"]), **metadata}
        write_json(d / "metadata.json", meta)
        if activate_first and not active_id(p, family):
            activate(p, vid, family)
    return get_version(p, vid, family)


def update_version(p: Paths, vid: str, changes: dict, family: str = "deteccion") -> dict:
    with LOCK:
        m = get_version(p, vid, family)
        m.pop("active", None)
        m.update(changes)
        write_json(p.family_versions(family) / vid / "metadata.json", m)
    return get_version(p, vid, family)


def active_id(p: Paths, family: str = "deteccion") -> str | None:
    a = read_json(p.family_active(family), {}) or {}
    vid = a.get("versionId")
    return vid if vid and model_path(p, vid, family).exists() else None


def activate(p: Paths, vid: str, family: str = "deteccion") -> dict:
    if not model_path(p, vid, _check_family(family)).exists():
        raise VisionError("not_found", "Esa versión ya no existe.", status=404)
    write_json(p.family_active(family), {"versionId": vid, "since": now_iso()})
    return {"versionId": vid, "family": family}


def delete_version(p: Paths, vid: str, family: str = "deteccion") -> None:
    if active_id(p, family) == vid:
        raise VisionError("active_version", "No se puede borrar la versión activa.", "Activa otra versión primero.")
    d = p.family_versions(_check_family(family)) / vid
    if not d.exists():
        raise VisionError("not_found", "Esa versión ya no existe.", status=404)
    shutil.rmtree(d)
