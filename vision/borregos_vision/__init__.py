"""Borregos Performance · módulo de visión (servicio local).

Runs next to the main app (Rust .exe or Node server), which installs it, starts it on 127.0.0.1 and proxies
/api/vision/* to it. Everything it stores lives under one data directory:

    datasets/   own frames (propio/), imported datasets (roboflow/), per-training builds (builds/)
    models/     registry.json (schema), base/ (Tobio weights), versiones/vNNN/ + active.json (family «Detección»),
                acciones/versiones/vNNN/ + acciones/active.json (family «Acciones»), motores/ (downloaded engines),
                respaldos/ (copies of the registry taken before a migration)
    acciones/   action examples (pose prototypes and the hand-labelled validation set of your own videos)
    runs/       one folder per training job (Ultralytics output, progress.jsonl, log.txt)
    videos/     uploaded videos (videos linked from the Videoteca are only referenced)
"""

VERSION = "1.1.0"

#: Detector classes, in YOLO index order. The order is part of every label file and model: never reorder.
CLASSES = ("ball", "player", "net")
CLASS_LABELS = {"ball": "Balón", "player": "Jugador", "net": "Red"}

#: Action classes, in the index order of the VolleyVision action model (so its weights and ours share labels).
ACTION_CLASSES = ("block", "defense", "serve", "set", "spike")
ACTION_LABELS = {"block": "Bloqueo", "defense": "Defensa / recepción", "serve": "Saque", "set": "Colocación", "spike": "Ataque"}

#: Model families: each has its own classes, versions and active version.
FAMILIES = {
    "deteccion": {"label": "Detección (balón, jugador, red)", "classes": CLASSES, "labels": CLASS_LABELS},
    "acciones": {"label": "Acciones", "classes": ACTION_CLASSES, "labels": ACTION_LABELS},
}


def family_of(key: str | None) -> dict:
    from .errors import VisionError
    f = FAMILIES.get(key or "deteccion")
    if f is None:
        raise VisionError("bad_param", f"Familia de modelos desconocida: {key}")
    return f
