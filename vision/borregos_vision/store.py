"""Data directory layout and small JSON helpers (atomic writes, one process-wide lock)."""
from __future__ import annotations

import json
import os
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

LOCK = threading.RLock()


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def new_id(prefix: str = "") -> str:
    return prefix + uuid.uuid4().hex[:12]


def read_json(path: Path, default: Any = None) -> Any:
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default
    except json.JSONDecodeError:
        # A half-written file can only come from a crash before os.replace; keep the app usable.
        return default


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex[:6]}.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


class Paths:
    """Every folder and index file of the vision data directory."""

    def __init__(self, root: str | Path):
        self.root = Path(root).resolve()

    # Folders
    @property
    def videos(self) -> Path: return self.root / "videos"
    @property
    def datasets(self) -> Path: return self.root / "datasets"
    @property
    def own(self) -> Path: return self.datasets / "propio"
    @property
    def own_images(self) -> Path: return self.own / "images"
    @property
    def own_labels(self) -> Path: return self.own / "labels"
    @property
    def own_thumbs(self) -> Path: return self.own / "thumbs"
    @property
    def imported(self) -> Path: return self.datasets / "roboflow"
    @property
    def builds(self) -> Path: return self.datasets / "builds"
    @property
    def models(self) -> Path: return self.root / "models"
    @property
    def base_models(self) -> Path: return self.models / "base"
    @property
    def versions(self) -> Path: return self.models / "versiones"
    @property
    def runs(self) -> Path: return self.root / "runs"
    @property
    def logs(self) -> Path: return self.root / "logs"

    # Index files
    @property
    def videos_index(self) -> Path: return self.videos / "videos.json"
    @property
    def frames_index(self) -> Path: return self.own / "frames.json"
    @property
    def jobs_file(self) -> Path: return self.root / "jobs.json"
    @property
    def settings_file(self) -> Path: return self.root / "settings.json"
    @property
    def active_file(self) -> Path: return self.models / "active.json"
    @property
    def registry_file(self) -> Path: return self.models / "registry.json"
    @property
    def backups(self) -> Path: return self.models / "respaldos"
    @property
    def engines(self) -> Path: return self.models / "motores"

    # Model families: «deteccion» keeps the original layout (models/versiones, models/active.json) so that the
    # versions trained before families existed keep working exactly as they did.
    def family_root(self, family: str = "deteccion") -> Path:
        return self.models if family == "deteccion" else self.models / family

    def family_versions(self, family: str = "deteccion") -> Path:
        return self.family_root(family) / "versiones"

    def family_active(self, family: str = "deteccion") -> Path:
        return self.family_root(family) / "active.json"

    # Actions: examples (pose prototypes + validation set) and the evaluation set built from them.
    @property
    def actions(self) -> Path: return self.root / "acciones"
    @property
    def examples_index(self) -> Path: return self.actions / "ejemplos.json"
    @property
    def examples_dir(self) -> Path: return self.actions / "ejemplos"
    @property
    def examples_frames(self) -> Path: return self.actions / "fotogramas"
    @property
    def validation_file(self) -> Path: return self.actions / "validacion.json"
    @property
    def live_file(self) -> Path: return self.root / "envivo.json"
    @property
    def components(self) -> Path: return self.root / "componentes"

    def ensure(self) -> "Paths":
        for p in (self.videos, self.own_images, self.own_labels, self.own_thumbs, self.imported, self.builds,
                  self.base_models, self.versions, self.runs, self.logs, self.engines, self.examples_dir, self.examples_frames):
            p.mkdir(parents=True, exist_ok=True)
        return self
