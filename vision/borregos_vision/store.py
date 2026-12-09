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
    """Every folder and index file of the vision data directory (the models live in models/stack, see stack.py)."""

    def __init__(self, root: str | Path):
        self.root = Path(root).resolve()

    @property
    def models(self) -> Path: return self.root / "models"
    @property
    def runs(self) -> Path: return self.root / "runs"
    @property
    def logs(self) -> Path: return self.root / "logs"
    @property
    def jobs_file(self) -> Path: return self.root / "jobs.json"
    @property
    def live_file(self) -> Path: return self.root / "envivo.json"
    @property
    def components(self) -> Path: return self.root / "componentes"

    # Actions: the examples you label on your validation videos.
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

    def ensure(self) -> "Paths":
        for p in (self.models, self.logs, self.examples_dir, self.examples_frames):
            p.mkdir(parents=True, exist_ok=True)
        return self
