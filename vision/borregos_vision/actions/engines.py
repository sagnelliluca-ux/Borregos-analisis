"""The action detector, as the actions job sees it: volleyball_analytics' YOLOv8n (stack key «acciones»).

Its class names are translated to ours (`classMap`): serve → serve, receive → defense (a reception: the model has no
dig), set → set, spike → spike, block → block. Its «ball» class is never an action: an additional ball source.
`partial` says which action it only half covers (defense: receptions only), so the app marks the digs it cannot see.
Its evaluations on your validation videos are kept in its record (models/stack/acciones.json).
"""
from __future__ import annotations

from .. import ACTION_CLASSES, stack
from ..errors import VisionError
from ..pipeline import runtime
from ..store import Paths

KEY = "acciones"


def action_map(label: str, class_map: dict[str, str] | None = None):
    """Model class index → index in ACTION_CLASSES (names translated by `class_map`; «ball» and others are left out)."""
    def mapping(names: dict[int, str]) -> dict[int, int]:
        m = {}
        for k, v in names.items():
            ours = (class_map or {}).get(str(v), str(v))
            if ours in ACTION_CLASSES:
                m[k] = ACTION_CLASSES.index(ours)
        if not m:
            raise VisionError("bad_model", f"{label} no tiene clases de acción.")
        return m
    return mapping


def info(p: Paths, key: str = KEY) -> dict:
    """Path, SHA-256, image size and class translation of the action detector; fails clearly if it is missing."""
    if key not in (KEY, "va-actions") and not key.startswith("acciones"):
        raise VisionError("bad_param", f"Motor de acciones desconocido: {key}")
    stack.require(p, KEY)
    m = stack.MODELS[KEY]
    return {"key": KEY, "label": "VolleyballAnalytics", "path": stack.path(p, KEY), "sha256": stack.sha_of(p, KEY), "imgsz": m["imgsz"],
            "classMap": m["classMap"], "partial": m["partial"], "origin": KEY, "names": m["names"], "unvalidated": m["unvalidated"]}



def load_detector(p: Paths, key: str = KEY) -> runtime.Loaded:
    r = info(p, key)
    return runtime.load_weights(KEY, r["path"], r["sha256"], r["imgsz"], action_map(r["label"], r["classMap"]), task="detect")


def evals(p: Paths) -> dict:
    return stack.record(p, KEY).get("evals") or {}


def save_eval(p: Paths, key: str, name: str, result: dict) -> None:
    stack.save_eval(p, KEY, name, result)


def available(p: Paths) -> bool:
    return stack.present(p, KEY)
