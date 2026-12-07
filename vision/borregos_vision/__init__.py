"""Borregos Performance · módulo de visión (servicio local).

Runs next to the main app (Rust .exe or Node server), which installs it, starts it on 127.0.0.1 and proxies
/api/vision/* to it. Everything it stores lives under one data directory:

    datasets/   own frames (propio/), imported datasets (roboflow/), per-training builds (builds/)
    models/     base/ (Tobio weights), versiones/vNNN/ (model.pt + metadata.json), active.json
    runs/       one folder per training job (Ultralytics output, progress.jsonl, log.txt)
    videos/     uploaded videos (videos linked from the Videoteca are only referenced)
"""

VERSION = "1.0.0"

#: Detector classes, in YOLO index order. The order is part of every label file and model: never reorder.
CLASSES = ("ball", "player", "net")
CLASS_LABELS = {"ball": "Balón", "player": "Jugador", "net": "Red"}
