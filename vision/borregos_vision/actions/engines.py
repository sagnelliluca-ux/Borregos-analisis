"""Engines that can name an action, and the pose model.

    vv-original    VolleyVision's action detector (YOLOv8m, 5 classes), downloaded on your computer with a pinned
                   SHA-256 (never shipped inside the app: its licence forbids redistributing modified material)
    va-actions     volleyball_analytics' action detector (YOLOv8n, 6 classes, no «defense»): only the weights file
                   travels out of the ZIP on Google Drive (size and CRC-32 pinned); once here it is also registered
                   as a version of the family «Acciones» (not activated: you choose)
    acciones:vNNN  the action versions of the family «Acciones» (yours, and imported engines)
    pose           YOLO11s-pose from Ultralytics, used by the pose-prototype engine

Every engine card carries its source, licence and SHA-256. Downloaded files keep a small record next to them
(motores/<key>.json) with the SHA-256 actually found, when, and the evaluations on your validation videos.

Class names: each detector says which of its classes are which of ours (`classMap`). A class that is not an
action («ball» in volleyball_analytics) is an auxiliary ball source, never an action. `partial` lists the actions
an engine only half covers (volleyball_analytics' «receive» is a reception, it has no dig): the app marks the
digs it would need another engine for.
"""
from __future__ import annotations

import os
import shutil
from pathlib import Path
from typing import Callable

from .. import ACTION_CLASSES
from ..errors import VisionError
from ..models import fetch_file, get_version, list_versions, model_path, register_version, sha256, update_version
from ..pipeline import runtime
from ..remote_zip import drive_page, drive_url, extract_member, fetch_member
from ..store import LOCK, Paths, now_iso, read_json, write_json

VA_REPO = "https://github.com/masouduut94/volleyball_analytics"
VA_COMMIT = "05195cf35d8944541cca16439bccc86d9efc551e"
VA_DRIVE_ID = "1o-KpRVBbjrGbqlT8tOjFv91YS8LIJZw2"
VA_MEMBER = "action_detection/6_class/1/weights/best.pt"
VA_URL = os.environ.get("VA_ACTIONS_URL", drive_url(VA_DRIVE_ID))
VA_NAMES = ["ball", "block", "receive", "set", "spike", "serve"]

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
    "va-actions": {
        "kind": "detector", "label": "VolleyballAnalytics", "model": "YOLOv8n (Ultralytics 8.0.209), 6 clases",
        "file": "volleyball_analytics/acciones_yolov8n.pt", "url": VA_URL, "mb": 6, "imgsz": 1024,
        # SHA-256 found on the first download (Phase 1, 2026-12-08); Drive publishes none. A different file is refused.
        "sha256": "bfd7f2354ff15c91839cbe987a069d5f04b2311d296989487c87fb04bddef109",
        # The ZIP on Drive is 13 MB; only this member travels. Size and CRC-32 read from the ZIP's index (Phase 0).
        "zip": {"name": "action_detection.zip", "member": VA_MEMBER, "size": 6290265, "crc32": "562f4d2e", "zipBytes": 13098861,
                "transferMb": 5.4, "page": drive_page(VA_DRIVE_ID)},
        "names": VA_NAMES,
        "classMap": {"serve": "serve", "receive": "defense", "set": "set", "spike": "spike", "block": "block"},
        "aux": {"ball": "Fuente adicional de balón (nunca una acción)"},
        "partial": {"defense": "Solo recepción («receive»): no tiene clase de defensa. Las defensas las cubren VolleyVision o los prototipos de pose."},
        # Trained on TV broadcasts: until it is measured on your validation videos its scores count ×0.8 (more pending).
        "unvalidated": 0.8,
        "classes": ["serve", "defense", "set", "spike", "block"],
        "source": {"repo": VA_REPO, "commit": VA_COMMIT, "drive": {"id": VA_DRIVE_ID, "file": "action_detection.zip", "member": VA_MEMBER},
                   "author": "Masoud Masoumi Moghadam", "trainedAt": "2023-11-15 (Ultralytics 8.0.209)",
                   "data": "Fotogramas de transmisiones de TV (canal de YouTube «Volleyball Watchdog»), 4 videos"},
        "license": {
            "name": "GPL-2.0 (repositorio) · AGPL-3.0 (base YOLOv8n de Ultralytics)",
            "text": "Los pesos no traen licencia propia: se registran con la del repositorio volleyball_analytics (GPL-2.0) y la de "
                    "su punto de partida, YOLOv8n de Ultralytics (AGPL-3.0). Las imágenes de entrenamiento son de transmisiones de TV, "
                    "con derechos de terceros. Uso personal no comercial. La app no copia código del repositorio: solo descarga este "
                    "archivo de pesos y lo usa con su propio adaptador.",
            "urls": ["https://www.gnu.org/licenses/old-licenses/gpl-2.0.html", "https://www.gnu.org/licenses/agpl-3.0.html"],
        },
        "authorMetrics": {"map50": 0.96, "map50_95": 0.81, "precision": 0.915, "recall": 0.92, "leaked": True,
                          "note": "Del autor. Su validación son fotogramas vecinos de los mismos 4 videos del entrenamiento (fuga): "
                                  "no se usa para decidir nada. Solo cuenta tu validación con tus videos."},
        "limits": ["No tiene clase de defensa: «receive» es solo recepción. Las defensas las cubren tus otros motores.",
                   "Un «receive» a mitad de rally va a pendientes: puede ser una defensa.",
                   "Entrenado con transmisiones de TV de 4 partidos: espera menos precisión en tu cámara fija.",
                   "Su clase «ball» no es una acción: se usa solo como fuente adicional de balón."],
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


def registered_version(p: Paths, key: str) -> dict | None:
    """The version of the family «Acciones» created from an imported engine (newest first), if any."""
    return next((v for v in list_versions(p, "acciones") if v.get("origin") == key), None)


def card(p: Paths, key: str) -> dict:
    e = ENGINES[key]
    rec = record(p, key)
    present = path(p, key).exists()
    reg = registered_version(p, key) if e["kind"] == "detector" else None
    return {"key": key, **{k: v for k, v in e.items() if k not in ("file", "url")}, "present": present,
            "downloadedAt": rec.get("downloadedAt") if present else None, "importedAt": rec.get("importedAt") if present else None,
            "how": rec.get("how") if present else None, "sha256Found": rec.get("sha256") if present else None,
            "bytes": rec.get("bytes") if present else None, "transferred": rec.get("transferred") if present else None,
            "version": {"id": reg["id"], "key": f"acciones:{reg['id']}", "active": reg["active"]} if reg else None,
            "evals": (reg.get("evals") if reg else rec.get("evals")) or {}}


def own_cards(p: Paths) -> list[dict]:
    """The versions of the family «Acciones» (yours, and imported engines), as detector engines."""
    out = []
    for v in list_versions(p, "acciones"):
        origin = ENGINES.get(v.get("origin") or "")
        prm = v.get("params") or {}
        out.append({"key": f"acciones:{v['id']}", "kind": "detector", "present": True,
                    "label": f"{origin['label']} · {v['id']}" if origin else f"Acciones {v['id']}", "origin": v.get("origin"),
                    "model": prm.get("arch") or f"YOLO11{prm.get('size', '')}", "active": v["active"], "createdAt": v["createdAt"],
                    "imgsz": int(prm.get("imgsz", 640)), "classes": v.get("classes"), "partial": v.get("partial") or {},
                    "metrics": v.get("metrics"), "perClass": v.get("perClass"), "authorMetrics": v.get("authorMetrics"),
                    "evals": v.get("evals") or {},
                    "license": v.get("license") or {"name": "Tuyo", "text": "Entrenado en tu equipo con los datasets que elegiste (ver su licencia en Datasets)."}})
    return out


def detector_keys(p: Paths) -> list[str]:
    keys = ["vv-original"] if path(p, "vv-original").exists() else []
    # An imported engine is offered through its version of the family; on its own only if that version was deleted.
    keys += [k for k, e in ENGINES.items() if k != "vv-original" and e["kind"] == "detector" and path(p, k).exists() and not registered_version(p, k)]
    return keys + [c["key"] for c in own_cards(p)]


def download(p: Paths, key: str, progress: Callable[[float, str], None] = lambda *_: None,
             cancelled: Callable[[], bool] = lambda: False) -> dict:
    e = ENGINES.get(key)
    if not e:
        raise VisionError("bad_param", f"Motor desconocido: {key}")
    dst = path(p, key)
    what = f"el modelo «{e['label']}»"
    if dst.exists() and (not e["sha256"] or sha256(dst) == e["sha256"]):
        if e.get("zip"):
            _register(p, key)
        return {"key": key, "already": True}
    if e.get("zip"):
        z = e["zip"]
        got = fetch_member(e["url"], z["member"], dst, expected_size=z["size"], expected_crc=z["crc32"], what=what,
                           progress=progress, cancelled=cancelled)
        if got is None:
            return {"key": key, "cancelled": True}
        _check_sha(e, dst, got["sha256"])
        rec = {"sha256": got["sha256"], "bytes": got["bytes"], "crc32": got["crc32"], "transferred": got["transferred"],
               "zipBytes": got["zipBytes"], "member": got["member"]}
    else:
        sha = fetch_file(e["url"], dst, e["sha256"], what, progress, cancelled)
        if sha is None:
            return {"key": key, "cancelled": True}
        rec = {"sha256": sha, "bytes": dst.stat().st_size}
    _check_or_remove(e, dst)
    prev = record(p, key).get("sha256")
    update_record(p, key, {**rec, "downloadedAt": now_iso(), "url": e["url"], "how": "descarga",
                           "changedFromSha256": prev if prev and prev != rec["sha256"] else None})
    reg = _register(p, key) if e.get("zip") else None
    return {"key": key, "sha256": rec["sha256"], "bytes": rec["bytes"], "transferred": rec.get("transferred"),
            "version": reg["id"] if reg else None}


def import_file(p: Paths, key: str, upload: Path, filename: str) -> dict:
    """«Importar ZIP descargado»: the ZIP you downloaded in your browser (or the bare .pt). The same checks as the
    automatic download: size and CRC-32 of the file inside the ZIP, model classes; then the SHA-256 is recorded."""
    e = ENGINES.get(key)
    if not e or e["kind"] != "detector" or not e.get("zip"):
        raise VisionError("bad_param", "Ese motor no se importa a mano.")
    dst = path(p, key)
    z = e["zip"]
    what = f"el modelo «{e['label']}»"
    if filename.lower().endswith(".zip"):
        got = extract_member(upload, z["member"], dst, expected_size=z["size"], expected_crc=z["crc32"], what=what)
    elif filename.lower().endswith(".pt"):
        if upload.stat().st_size != z["size"]:
            raise VisionError("checksum", f"{what[:1].upper()}{what[1:]} no tiene el tamaño esperado.",
                              f"Esperado {z['size']} bytes, el archivo tiene {upload.stat().st_size}. No se usó.")
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(upload, dst)
        got = {"sha256": sha256(dst), "bytes": dst.stat().st_size, "member": filename}
    else:
        raise VisionError("bad_param", "Sube el ZIP que descargaste de Google Drive (o el archivo best.pt que trae).")
    _check_sha(e, dst, got["sha256"])
    _check_or_remove(e, dst)
    prev = record(p, key).get("sha256")
    update_record(p, key, {**got, "importedAt": now_iso(), "how": "importación manual", "filename": filename,
                           "changedFromSha256": prev if prev and prev != got["sha256"] else None})
    reg = _register(p, key)
    return {"key": key, "sha256": got["sha256"], "bytes": got["bytes"], "version": reg["id"]}


def _check_sha(e: dict, dst: Path, got: str) -> None:
    if e["sha256"] and got != e["sha256"]:
        dst.unlink(missing_ok=True)
        raise VisionError("checksum", f"El modelo «{e['label']}» no es el esperado (SHA-256).",
                          "El archivo en Google Drive cambió o está dañado. No se usó.")


def _check_or_remove(e: dict, dst: Path) -> None:
    try:
        if e["kind"] == "pose":
            _check_pose_file(dst)
        elif e.get("names"):
            _check_detector_file(dst, e["names"])
    except VisionError:
        dst.unlink(missing_ok=True)
        raise


def _check_detector_file(f: Path, names: list[str]) -> None:
    from ultralytics import YOLO
    try:
        m = YOLO(str(f))
        got = [str(v) for _, v in sorted(m.names.items())]
    except Exception as ex:  # noqa: BLE001
        raise VisionError("bad_model", "El archivo no es un modelo de Ultralytics válido.", str(ex)[:200])
    if m.task != "detect" or got != names:
        raise VisionError("bad_model", "El archivo no es el detector de acciones esperado.", f"Clases encontradas: {', '.join(got)}.")


def _register(p: Paths, key: str) -> dict:
    """The imported engine as a version of the family «Acciones» (once per SHA-256; never activated by itself)."""
    e = ENGINES[key]
    sha = record(p, key).get("sha256") or sha256(path(p, key))
    same = next((v for v in list_versions(p, "acciones") if v.get("origin") == key and v.get("sha256") == sha), None)
    if same:
        return same
    return register_version(p, path(p, key), {
        "origin": key, "sha256": sha, "classes": list(e["names"]), "classMap": e["classMap"], "aux": e.get("aux") or {},
        "partial": e.get("partial") or {}, "params": {"arch": e["model"].split(" (")[0], "size": "n", "imgsz": e["imgsz"]},
        "authorMetrics": e.get("authorMetrics"), "license": e["license"], "source": e["source"],
        "note": f"Importado de {e['label']}: no entrenado en tu equipo.",
    }, "acciones", activate_first=False)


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

AUX_BALL = "ball"


def _action_map(label: str, class_map: dict[str, str] | None = None):
    """Model class index → index in ACTION_CLASSES (names translated by `class_map`; «ball» and others are left out)."""
    def mapping(names: dict[int, str]) -> dict[int, int]:
        m = {}
        for k, v in names.items():
            ours = (class_map or {}).get(str(v), str(v))
            if ours in ACTION_CLASSES:
                m[k] = ACTION_CLASSES.index(ours)
        if not m:
            raise VisionError("bad_model", f"{label} no tiene clases de acción (block, defense, serve, set, spike).")
        return m
    return mapping


def resolve_detector(p: Paths, key: str) -> dict:
    """Path, SHA-256, image size and class translation of a detector engine; fails clearly if it is not available."""
    e = ENGINES.get(key)
    if e and e["kind"] == "detector":
        f = path(p, key)
        if not f.exists():
            raise VisionError("no_model", f"Falta descargar el motor «{e['label']}».", "Descárgalo en Visión → Entrenamiento → Acciones.")
        return {"key": key, "label": e["label"], "path": f, "sha256": record(p, key).get("sha256") or e["sha256"] or sha256(f),
                "imgsz": e["imgsz"], "classMap": e.get("classMap"), "partial": e.get("partial") or {}, "origin": key}
    if key.startswith("acciones:"):
        vid = key.split(":", 1)[1]
        meta = get_version(p, vid, "acciones")
        sha = meta.get("sha256")
        if not sha:
            sha = sha256(model_path(p, vid, "acciones"))
            update_version(p, vid, {"sha256": sha}, "acciones")
        origin = ENGINES.get(meta.get("origin") or "")
        return {"key": key, "label": f"{origin['label']} · {vid}" if origin else f"Acciones {vid}", "path": model_path(p, vid, "acciones"),
                "sha256": sha, "imgsz": int((meta.get("params") or {}).get("imgsz", 640)), "classMap": meta.get("classMap"),
                "partial": meta.get("partial") or {}, "origin": meta.get("origin"), "names": meta.get("classes")}
    raise VisionError("bad_param", f"Motor de acciones desconocido: {key}")


def load_detector(p: Paths, key: str) -> runtime.Loaded:
    r = resolve_detector(p, key)
    return runtime.load_weights(key, r["path"], r["sha256"], r["imgsz"], _action_map(r["label"], r.get("classMap")))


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
    reg = registered_version(p, key) if key in ENGINES and ENGINES[key].get("zip") else None
    if reg:  # an imported engine keeps its evaluations on its version
        key = f"acciones:{reg['id']}"
    if key.startswith("acciones:"):
        vid = key.split(":", 1)[1]
        meta = get_version(p, vid, "acciones")
        update_version(p, vid, {"evals": {**(meta.get("evals") or {}), name: {**result, "at": now_iso()}}}, "acciones")
    else:
        update_record(p, key, {"evals": {**(record(p, key).get("evals") or {}), name: {**result, "at": now_iso()}}})
