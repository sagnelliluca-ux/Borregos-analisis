"""The models of the app: the volleyball_analytics stack (https://github.com/masouduut94/volleyball_analytics).

    balon       YOLOv8n-seg, the ball (1024 px)                         Google Drive · ball_segment.zip
    jugadores   yolo11l-pose of Ultralytics, the players (the one        GitHub · ultralytics/assets v8.3.0
                volleyball_analytics uses by default)
    cancha      YOLOv8m-seg, the court → automatic calibration          Google Drive · court_segment.zip
    estado      VideoMAE-base, SERVICE / PLAY / NO-PLAY per 1 s window  Google Drive · game-state.zip
    acciones    YOLOv8n, serve / receive / set / spike / block (+ ball)  Google Drive · action_detection.zip
    numeros     EasyOCR (CRAFT + english_g2), jersey numbers             GitHub · JaidedAI/EasyOCR releases — NOT from
                volleyball_analytics: the text reader you chose to propose jersey numbers

Only the useful file(s) leave each ZIP (HTTP ranges, see remote_zip.py); size and CRC-32 come from the ZIP's own
index and are pinned here, and the SHA-256 found on the first download is pinned too: a different file is refused.
If Google Drive refuses, «Importar ZIP descargado» runs the same checks on the ZIP downloaded in the browser.

Files live in models/stack/<key>/, with a record (models/stack/<key>.json: SHA-256, when, how, evaluations).

Before this stack the app had its own models (Tobio base weights, the family «Detección» trained here, VolleyVision,
the pose prototypes and the action versions). `migrate` moves all of that, untouched, to
models/respaldos/<fecha>-antes-del-stack/ (with the training datasets, frames and runs) and the app no longer uses
it; «Borrar respaldo» deletes it for good.
"""
from __future__ import annotations

import hashlib
import os
import shutil
import urllib.request
from pathlib import Path
from typing import Callable

from .errors import VisionError
from .remote_zip import drive_page, drive_url, extract_member, fetch_member
from .store import LOCK, Paths, now_iso, read_json, write_json

SCHEMA = 3
VA_REPO = "https://github.com/masouduut94/volleyball_analytics"
VA_COMMIT = "05195cf35d8944541cca16439bccc86d9efc551e"
VA_AUTHOR = "Masoud Masoumi Moghadam"
VA_DATA = "Fotogramas de transmisiones de TV (canal de YouTube «Volleyball Watchdog»)"
VA_LICENSE = {
    "name": "GPL-2.0 (repositorio) · AGPL-3.0 (base YOLOv8 de Ultralytics)",
    "text": "Los pesos no traen licencia propia: se registran con la del repositorio volleyball_analytics (GPL-2.0) y la de su punto de "
            "partida, YOLOv8 de Ultralytics (AGPL-3.0). Las imágenes de entrenamiento son de transmisiones de TV, con derechos de "
            "terceros. Uso personal no comercial. La app no copia código del repositorio: descarga los pesos y usa su propio adaptador.",
    "urls": ["https://www.gnu.org/licenses/old-licenses/gpl-2.0.html", "https://www.gnu.org/licenses/agpl-3.0.html"],
}
ACTION_NAMES = ["ball", "block", "receive", "set", "spike", "serve"]


def _va_source(drive_id: str, zip_name: str, members: list[str], trained: str) -> dict:
    return {"repo": VA_REPO, "commit": VA_COMMIT, "author": VA_AUTHOR, "trainedAt": trained, "data": VA_DATA,
            "drive": {"id": drive_id, "file": zip_name, "member": members[0], "members": members}}


MODELS: dict[str, dict] = {
    "balon": {
        "label": "Balón", "role": "Encuentra el balón en cada fotograma (y en un recorte alrededor de donde debería estar)",
        "model": "YOLOv8n-seg (Ultralytics), 1 clase, 1024 px", "task": "segment", "imgsz": 1024,
        "url": drive_url("1KXDunsC1ALOObb303n9j6HHO7Bxz1HR_"),
        "zip": {"name": "ball_segment.zip", "zipBytes": 42562171, "page": drive_page("1KXDunsC1ALOObb303n9j6HHO7Bxz1HR_"),
                "files": [{"member": "ball_segment/model1/weights/best.pt", "file": "best.pt", "size": 6836131, "crc32": "85eb22a5",
                           "compressed": 6159015}]},
        "sha256": "3dffdc1dfe5e652cb3a217c0dde4b68f76b8f96e5897e7ab926c563df68a40ec",
        "source": _va_source("1KXDunsC1ALOObb303n9j6HHO7Bxz1HR_", "ball_segment.zip", ["ball_segment/model1/weights/best.pt"], "2023-11"),
        "license": VA_LICENSE,
        "authorMetrics": {"map50": 0.953, "precision": 0.921, "recall": 0.931, "leaked": True,
                          "note": "Del autor, caja del balón en su validación (mismas transmisiones). No cuenta: mide en tus videos."},
        "limits": ["Entrenado con transmisiones de TV: en tu cámara el balón lejano y pequeño puede perderse.",
                   "El recorte alrededor de la predicción (ROI) recupera parte de los fallos."],
    },
    "jugadores": {
        "label": "Jugadores", "role": "Detecta a cada jugador (y sus 17 puntos del cuerpo) para seguirlo y saber quién tocó el balón",
        "model": "yolo11l-pose (Ultralytics), personas + 17 puntos, 640 px", "task": "pose", "imgsz": 640,
        "url": os.environ.get("PLAYERS_WEIGHTS_URL", "https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11l-pose.pt"),
        "bytes": 53164402,
        "sha256": "61921abe1f2ed930bf28328a16b3162278cdb239a1e8280b6ac827119f13cee0",
        "source": {"repo": "https://github.com/ultralytics/assets", "release": "v8.3.0", "asset": "yolo11l-pose.pt", "author": "Ultralytics",
                   "note": "Es el modelo de jugadores que volleyball_analytics usa por defecto (ml_manager)."},
        "license": {"name": "AGPL-3.0 (Ultralytics)",
                    "text": "Pesos de Ultralytics bajo AGPL-3.0, la misma licencia de la librería que ya usa el módulo.",
                    "urls": ["https://www.gnu.org/licenses/agpl-3.0.html", "https://www.ultralytics.com/license"]},
        "limits": ["Modelo genérico de personas: también detecta árbitros, banca y público. Solo se siguen las personas sobre la cancha "
                   "cuando el video está calibrado."],
    },
    "cancha": {
        "label": "Cancha", "role": "Propone las 4 esquinas de la cancha (calibración automática que tú confirmas)",
        "model": "YOLOv8m-seg (Ultralytics), 640 px", "task": "segment", "imgsz": 640,
        "url": drive_url("1bShZ7hxNw_AESEgKf_EyoBXdFqCuL7V-"),
        "zip": {"name": "court_segment.zip", "zipBytes": 105842076, "page": drive_page("1bShZ7hxNw_AESEgKf_EyoBXdFqCuL7V-"),
                "files": [{"member": "court_segment/weights/best.pt", "file": "best.pt", "size": 54827467, "crc32": "0511e634",
                           "compressed": 50576478}]},
        "sha256": "593d8c0af5db81ca2f513c294071319afac7902e7757b645bdef893e81a58d87", "component": "cancha",
        "source": _va_source("1bShZ7hxNw_AESEgKf_EyoBXdFqCuL7V-", "court_segment.zip", ["court_segment/weights/best.pt"], "2024-03"),
        "license": {**VA_LICENSE, "text": VA_LICENSE["text"] + " Dataset de cancha: Roboflow Universe «thesis-r4nbe/volleyball-court-seg» "
                    "(licencia no verificada desde aquí)."},
        "authorMetrics": {"map50": 0.995, "leaked": True,
                          "note": "Del autor: 0,995 en todo, señal de imágenes casi iguales en entrenamiento y validación. No cuenta."},
        "limits": ["Propone esquinas: siempre las confirmas o corriges tú antes de usarlas."],
    },
    "estado": {
        "label": "Estado de juego", "role": "Clasifica cada segundo en saque / juego / sin juego: segmenta los rallies",
        "model": "VideoMAE-base (86 M), 16 cuadros de 224×224 por ventana de 1 s, 3 clases", "task": "videomae", "imgsz": 224,
        "url": drive_url("18vtJSLIpaRHOlvXNmwvSd9stYYAEsMcK"),
        "zip": {"name": "game-state.zip", "zipBytes": 956873398, "page": drive_page("18vtJSLIpaRHOlvXNmwvSd9stYYAEsMcK"),
                "files": [{"member": "game-state/3-states/checkpoint/model.safetensors", "file": "model.safetensors", "size": 344940412,
                           "crc32": "2ba1f086", "compressed": 319918859},
                          {"member": "game-state/3-states/checkpoint/config.json", "file": "config.json", "size": 988, "crc32": "2e7787c4",
                           "compressed": 465},
                          {"member": "game-state/3-states/checkpoint/preprocessor_config.json", "file": "preprocessor_config.json",
                           "size": 471, "crc32": "1615c3d1", "compressed": 240}]},
        "sha256": "801b8d1fba0f139c2f2c2e64732831b8b642b4e382c496502142bef1fec8f7dc", "component": "estado-de-juego",
        "source": _va_source("18vtJSLIpaRHOlvXNmwvSd9stYYAEsMcK", "game-state.zip",
                             ["game-state/3-states/checkpoint/model.safetensors", "game-state/3-states/checkpoint/config.json",
                              "game-state/3-states/checkpoint/preprocessor_config.json"], "2023-12-28 (transformers 4.36.2)"),
        "license": {"name": "GPL-2.0 (repositorio) · CC BY-NC 4.0 (base VideoMAE de MCG-NJU)",
                    "text": "Afinado por volleyball_analytics (GPL-2.0) desde MCG-NJU/videomae-base-finetuned-kinetics (CC BY-NC 4.0: solo uso no "
                            "comercial). Necesita el componente opcional «Estado de juego» (transformers), que se instala al descargarlo.",
                    "urls": ["https://www.gnu.org/licenses/old-licenses/gpl-2.0.html", "https://creativecommons.org/licenses/by-nc/4.0/"]},
        "authorMetrics": {"accuracy": 0.991, "f1": 0.99, "leaked": True,
                          "note": "Del autor: clips divididos al azar dentro de los mismos partidos. No cuenta: mide en tus videos."},
        "limits": ["Entrenado con transmisiones de TV, donde las repeticiones y gráficos marcan el «sin juego»; en una cámara fija esas "
                   "pistas no existen.", "Ve el cuadro completo aplastado a 224×224 (nunca recortado)."],
    },
    "acciones": {
        "label": "Acciones", "role": "Nombra la acción de cada toque: saque, recepción, colocación, ataque, bloqueo",
        "model": "YOLOv8n (Ultralytics 8.0.209), 6 clases, 1024 px", "task": "detect", "imgsz": 1024,
        "url": os.environ.get("VA_ACTIONS_URL", drive_url("1o-KpRVBbjrGbqlT8tOjFv91YS8LIJZw2")),
        "zip": {"name": "action_detection.zip", "zipBytes": 13098861, "page": drive_page("1o-KpRVBbjrGbqlT8tOjFv91YS8LIJZw2"),
                "files": [{"member": "action_detection/6_class/1/weights/best.pt", "file": "best.pt", "size": 6290265, "crc32": "562f4d2e",
                           "compressed": 5672668}]},
        "sha256": "bfd7f2354ff15c91839cbe987a069d5f04b2311d296989487c87fb04bddef109",
        "names": ACTION_NAMES,
        "classMap": {"serve": "serve", "receive": "defense", "set": "set", "spike": "spike", "block": "block"},
        "aux": {"ball": "Fuente adicional de balón (nunca una acción)"},
        "partial": {"defense": "Solo recepción («receive»): no tiene clase de defensa; cada defensa va a pendientes."},
        "unvalidated": 0.8,
        "source": _va_source("1o-KpRVBbjrGbqlT8tOjFv91YS8LIJZw2", "action_detection.zip", ["action_detection/6_class/1/weights/best.pt"],
                             "2023-11-15 (Ultralytics 8.0.209)"),
        "license": VA_LICENSE,
        "authorMetrics": {"map50": 0.96, "map50_95": 0.81, "precision": 0.915, "recall": 0.92, "leaked": True,
                          "note": "Del autor. Su validación son fotogramas vecinos de los mismos 4 videos del entrenamiento (fuga): no cuenta."},
        "limits": ["No tiene clase de defensa: «receive» es recepción; cada defensa va a pendientes para que la confirmes.",
                   "En transmisiones casi no detecta acciones por sí solo: el contacto con el balón dispara y él nombra la acción.",
                   "Hasta que lo evalúes en tus videos, sus puntuaciones cuentan ×0,8 (más pendientes)."],
    },
    "numeros": {
        "label": "Números de camiseta", "role": "Lee el número de la camiseta de cada jugador seguido para proponer quién es (siempre lo confirmas tú)",
        "model": "EasyOCR 1.7.2: detector de texto CRAFT + reconocedor english_g2, solo dígitos", "task": "ocr", "imgsz": 0,
        "url": "https://github.com/JaidedAI/EasyOCR/releases/download/pre-v1.1.6/craft_mlt_25k.zip",
        "zip": {"name": "craft_mlt_25k.zip y english_g2.zip", "host": "GitHub", "zipBytes": 77251756 + 14040947,
                "page": "https://github.com/JaidedAI/EasyOCR/releases",
                "files": [{"member": "craft_mlt_25k.pth", "file": "craft_mlt_25k.pth", "size": 83152330, "crc32": "6fe6348f", "compressed": 77251544,
                           "sha256": "4a5efbfb48b4081100544e75e1e2b57f8de3d84f213004b14b85fd4b3748db17",
                           "url": "https://github.com/JaidedAI/EasyOCR/releases/download/pre-v1.1.6/craft_mlt_25k.zip", "zipBytes": 77251756},
                          {"member": "english_g2.pth", "file": "english_g2.pth", "size": 15143997, "crc32": "f6d6577c", "compressed": 14040741,
                           "sha256": "e2272681d9d67a04e2dff396b6e95077bc19001f8f6d3593c307b9852e1c29e8",
                           "url": "https://github.com/JaidedAI/EasyOCR/releases/download/v1.3/english_g2.zip", "zipBytes": 14040947}]},
        "sha256": "4a5efbfb48b4081100544e75e1e2b57f8de3d84f213004b14b85fd4b3748db17", "component": "numeros",
        "source": {"repo": "https://github.com/JaidedAI/EasyOCR", "release": "pre-v1.1.6 y v1.3", "asset": "craft_mlt_25k.zip, english_g2.zip",
                   "author": "JaidedAI (detector CRAFT de Clova AI)",
                   "note": "No es de volleyball_analytics: es el lector de texto que elegiste para proponer números de camiseta. "
                           "Las huellas MD5 publicadas por EasyOCR coinciden (2f8227d2…, 5864788e…)."},
        "license": {"name": "Apache-2.0 (EasyOCR) · MIT (CRAFT, Clova AI)",
                    "text": "Pesos publicados por JaidedAI en las versiones de EasyOCR. El detector parte de CRAFT (Clova AI, MIT). Entrenados con texto "
                            "general, no con camisetas: lo que lean se mide en tus videos y siempre lo confirmas.",
                    "urls": ["https://github.com/JaidedAI/EasyOCR/blob/master/LICENSE", "https://github.com/clovaai/CRAFT-pytorch/blob/master/LICENSE"]},
        "limits": ["Solo lee el número cuando se ve: espalda o pecho hacia la cámara, buena resolución y sin desenfoque.",
                   "Lee dígitos sueltos de 1 o 2 cifras; un 1 y un 7 o un 6 y un 8 pueden confundirse a distancia.",
                   "Propone; no asigna: cada número lo confirmas o corriges tú."],
    },
}
ORDER = ["balon", "jugadores", "cancha", "estado", "acciones", "numeros"]
REQUIRED_FOR_ANALYSIS = ("balon", "jugadores")


def root(p: Paths) -> Path:
    return p.models / "stack"


def folder(p: Paths, key: str) -> Path:
    if key not in MODELS:
        raise VisionError("bad_param", f"Modelo desconocido: {key}")
    return root(p) / key


def files(key: str) -> list[str]:
    m = MODELS[key]
    return [f["file"] for f in m["zip"]["files"]] if m.get("zip") else [Path(m["url"]).name]


def path(p: Paths, key: str) -> Path:
    """The main file (the .pt, or model.safetensors for the game state)."""
    return folder(p, key) / files(key)[0]


def present(p: Paths, key: str) -> bool:
    return all((folder(p, key) / f).exists() for f in files(key))


def record(p: Paths, key: str) -> dict:
    return read_json(root(p) / f"{key}.json", {}) or {}


def update_record(p: Paths, key: str, changes: dict) -> dict:
    with LOCK:
        r = {**record(p, key), **changes}
        write_json(root(p) / f"{key}.json", r)
        return r


def sha256(f: Path) -> str:
    h = hashlib.sha256()
    with open(f, "rb") as fh:
        while chunk := fh.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def sha_of(p: Paths, key: str) -> str | None:
    """SHA-256 of the main file (recorded at download; computed and recorded once otherwise)."""
    if not present(p, key):
        return None
    rec = record(p, key)
    if rec.get("sha256"):
        return rec["sha256"]
    s = sha256(path(p, key))
    update_record(p, key, {"sha256": s})
    return s


def signature(p: Paths) -> dict:
    """Which model files an analysis was made with (to know when it is out of date)."""
    return {k: (sha_of(p, k) or "")[:16] or None for k in ("balon", "jugadores", "estado")}


def card(p: Paths, key: str) -> dict:
    m = MODELS[key]
    rec = record(p, key)
    ok = present(p, key)
    mb = (sum(f["size"] for f in m["zip"]["files"]) if m.get("zip") else m.get("bytes", 0)) / 1e6
    transfer = (sum(f["compressed"] for f in m["zip"]["files"]) if m.get("zip") else m.get("bytes", 0)) / 1e6
    return {"key": key, **{k: v for k, v in m.items() if k not in ("url",)}, "present": ok, "mb": round(mb, 1),
            "transferMb": round(transfer, 1), "sha256Found": rec.get("sha256") if ok else None,
            "downloadedAt": rec.get("downloadedAt") if ok else None, "importedAt": rec.get("importedAt") if ok else None,
            "how": rec.get("how") if ok else None, "evals": rec.get("evals") or {}, "required": key in REQUIRED_FOR_ANALYSIS}


def cards(p: Paths) -> list[dict]:
    return [card(p, k) for k in ORDER]


def ready(p: Paths, keys=REQUIRED_FOR_ANALYSIS) -> bool:
    return all(present(p, k) for k in keys)


def require(p: Paths, key: str) -> None:
    if not present(p, key):
        raise VisionError("no_model", f"Falta descargar el modelo «{MODELS[key]['label']}».", "Descárgalo en Visión → Modelos.")


# ───────────── Download / import ─────────────

def _fetch(url: str, dst: Path, size: int | None, what: str, progress, cancelled) -> dict | None:
    """A plain file (the Ultralytics pose model): size checked, SHA-256 computed."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(dst.suffix + ".part")
    h = hashlib.sha256()
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (borregos-vision)"})
        with urllib.request.urlopen(req, timeout=120) as r, open(tmp, "wb") as f:
            total = int(r.headers.get("Content-Length") or size or 0)
            done = 0
            while chunk := r.read(1 << 20):
                if cancelled():
                    f.close()
                    tmp.unlink(missing_ok=True)
                    return None
                f.write(chunk)
                h.update(chunk)
                done += len(chunk)
                if total:
                    progress(min(0.99, done / total), f"Descargando {what}: {done >> 20} de {total >> 20} MB")
    except OSError as e:
        tmp.unlink(missing_ok=True)
        raise VisionError("network", f"No se pudo descargar {what}.", f"Revisa la conexión a internet ({e}).")
    if size and tmp.stat().st_size != size:
        tmp.unlink(missing_ok=True)
        raise VisionError("checksum", f"{what[:1].upper()}{what[1:]} no tiene el tamaño esperado.", "No se usó. Inténtalo de nuevo.")
    os.replace(tmp, dst)
    return {"sha256": h.hexdigest(), "bytes": dst.stat().st_size, "transferred": dst.stat().st_size}


def download(p: Paths, key: str, progress: Callable[[float, str], None] = lambda *_: None,
             cancelled: Callable[[], bool] = lambda: False) -> dict:
    m = MODELS.get(key)
    if not m:
        raise VisionError("bad_param", f"Modelo desconocido: {key}")
    what = f"el modelo «{m['label']}»"
    if present(p, key) and (not m["sha256"] or sha_of(p, key) == m["sha256"]):
        return {"key": key, "already": True}
    d = folder(p, key)
    if m.get("zip"):
        got_main, transferred = None, 0
        fs = m["zip"]["files"]
        total = sum(f["compressed"] for f in fs)
        zip_bytes = 0
        for f in fs:
            base = transferred
            got = fetch_member(f.get("url", m["url"]), f["member"], d / f["file"], expected_size=f["size"], expected_crc=f["crc32"], what=what,
                               progress=lambda x, msg, b=base, c=f["compressed"]: progress((b + x * c) / total, msg), cancelled=cancelled)
            if got is None:
                return {"key": key, "cancelled": True}
            _check_file_sha(p, key, f, got["sha256"])
            transferred += got["transferred"]
            zip_bytes += got["zipBytes"] if f.get("url") else 0
            got_main = got_main or got
        rec = {"sha256": got_main["sha256"], "bytes": sum(f["size"] for f in fs), "transferred": transferred,
               "zipBytes": zip_bytes or got_main["zipBytes"]}
    else:
        got = _fetch(m["url"], path(p, key), m.get("bytes"), what, progress, cancelled)
        if got is None:
            return {"key": key, "cancelled": True}
        rec = got
    _verify(p, key, rec["sha256"])
    update_record(p, key, {**rec, "downloadedAt": now_iso(), "how": "descarga", "importedAt": None})
    return {"key": key, **rec}


def import_file(p: Paths, key: str, upload: Path, filename: str) -> dict:
    """«Importar ZIP descargado»: the ZIP of a Google Drive model downloaded in the browser (or its single file)."""
    m = MODELS.get(key)
    if not m or not m.get("zip"):
        raise VisionError("bad_param", "Ese modelo no se importa a mano.")
    what = f"el modelo «{m['label']}»"
    d = folder(p, key)
    fs = m["zip"]["files"]
    if filename.lower().endswith(".zip") and any(f.get("url") for f in fs):
        # A model made of several ZIPs: each upload brings the files it contains; it is ready when all are there.
        found = 0
        for f in fs:
            try:
                got = extract_member(upload, f["member"], d / f["file"], expected_size=f["size"], expected_crc=f["crc32"], what=what)
            except VisionError as e:
                if e.code == "bad_zip" and "no contiene" in e.message:
                    continue
                raise
            _check_file_sha(p, key, f, got["sha256"])
            found += 1
        if not found:
            raise VisionError("bad_param", f"Ese ZIP no es ninguno de los del modelo ({m['zip']['name']}).")
        missing = [f["file"] for f in fs if not (d / f["file"]).exists()]
        if missing:
            return {"key": key, "partial": True, "missing": missing}
        main = {"sha256": sha256(d / fs[0]["file"])}
    elif filename.lower().endswith(".zip"):
        got = [extract_member(upload, f["member"], d / f["file"], expected_size=f["size"], expected_crc=f["crc32"], what=what) for f in fs]
        main = got[0]
    elif len(fs) == 1 and upload.stat().st_size == fs[0]["size"]:
        d.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(upload, d / fs[0]["file"])
        main = {"sha256": sha256(d / fs[0]["file"])}
    else:
        raise VisionError("bad_param", f"Sube el ZIP que descargaste de Google Drive ({m['zip']['name']}).")
    _verify(p, key, main["sha256"])
    update_record(p, key, {"sha256": main["sha256"], "bytes": sum(f["size"] for f in fs), "importedAt": now_iso(),
                           "how": "importación manual", "filename": filename, "downloadedAt": None})
    return {"key": key, "sha256": main["sha256"]}


def _check_file_sha(p: Paths, key: str, f: dict, got: str) -> None:
    """A file with its own pinned SHA-256 (models made of several files): a different one is removed."""
    if f.get("sha256") and got != f["sha256"]:
        (folder(p, key) / f["file"]).unlink(missing_ok=True)
        raise VisionError("checksum", f"El archivo {f['file']} no es el esperado (SHA-256).", "El archivo publicado cambió o está dañado. No se usó.")


def import_limit(key: str) -> int:
    m = MODELS.get(key) or {}
    return int(((m.get("zip") or {}).get("zipBytes") or 64 << 20) * 1.05) + (1 << 20)


def _remove(p: Paths, key: str) -> None:
    for f in files(key):
        (folder(p, key) / f).unlink(missing_ok=True)


def _verify(p: Paths, key: str, got_sha: str) -> None:
    """Pinned SHA-256 and the model's kind (classes, task). A file that does not pass is removed."""
    m = MODELS[key]
    try:
        if m["sha256"] and got_sha != m["sha256"]:
            raise VisionError("checksum", f"El modelo «{m['label']}» no es el esperado (SHA-256).",
                              "El archivo publicado cambió o está dañado. No se usó.")
        if m["task"] == "ocr":
            for f in m["zip"]["files"]:
                if not (folder(p, key) / f["file"]).exists() or (f.get("sha256") and sha256(folder(p, key) / f["file"]) != f["sha256"]):
                    raise VisionError("checksum", f"El archivo {f['file']} falta o no es el esperado.")
            return
        if m["task"] == "videomae":
            cfg = read_json(folder(p, key) / "config.json", {}) or {}
            if cfg.get("model_type") != "videomae" or sorted((cfg.get("label2id") or {})) != ["no-play", "play", "service"]:
                raise VisionError("bad_model", "El archivo no es el clasificador de estado de juego esperado.")
            return
        from ultralytics import YOLO
        y = YOLO(str(path(p, key)), task=m["task"])
        names = [str(v) for _, v in sorted(y.names.items())]
        if y.task != m["task"]:
            raise VisionError("bad_model", f"El archivo no es un modelo de tipo «{m['task']}».", f"Es «{y.task}».")
        if m.get("names") and names != m["names"]:
            raise VisionError("bad_model", "El archivo no es el modelo esperado.", f"Clases encontradas: {', '.join(names)}.")
        if key == "jugadores" and (list(getattr(y.model, "kpt_shape", None) or [])[:1] != [17] or "person" not in names):
            raise VisionError("bad_model", "El archivo no es un modelo de pose de personas con 17 puntos.")
    except VisionError:
        _remove(p, key)
        raise
    except Exception as ex:  # noqa: BLE001
        _remove(p, key)
        raise VisionError("bad_model", "El archivo no es un modelo válido.", str(ex)[:200])


def save_eval(p: Paths, key: str, name: str, result: dict) -> None:
    rec = record(p, key)
    update_record(p, key, {"evals": {**(rec.get("evals") or {}), name: {**result, "at": now_iso()}}})


# ───────────── Migration: the models from before the stack go to a backup ─────────────

OLD = ["models/versiones", "models/active.json", "models/base", "models/acciones", "models/motores", "models/registry.json",
       "datasets", "runs", "videos", "acciones/validacion_set"]


def migrate(p: Paths) -> dict:
    """Moves the models (and training data) from before the stack to models/respaldos/<fecha>-antes-del-stack/,
    untouched, and keeps the volleyball_analytics action weights if they were already downloaded. Idempotent."""
    reg_file = root(p) / "registry.json"
    with LOCK:
        reg = read_json(reg_file, {}) or {}
        if int(reg.get("schemaVersion") or 0) >= SCHEMA:
            return reg
        old = [rel for rel in OLD if (p.root / rel).exists() and _not_empty(p.root / rel)]
        # The action weights downloaded before (same file, pinned SHA-256): kept, not downloaded again.
        prev = p.models / "motores" / "volleyball_analytics" / "acciones_yolov8n.pt"
        if prev.exists() and not present(p, "acciones") and sha256(prev) == MODELS["acciones"]["sha256"]:
            folder(p, "acciones").mkdir(parents=True, exist_ok=True)
            shutil.copy2(prev, path(p, "acciones"))
            update_record(p, "acciones", {"sha256": MODELS["acciones"]["sha256"], "downloadedAt": now_iso(), "how": "conservado del motor anterior"})
        backup = None
        if old:
            stamp = now_iso().replace(":", "").replace("+00:00", "Z")
            backup = p.models / "respaldos" / f"{stamp}-antes-del-stack"
            for rel in old:
                dst = backup / rel
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(p.root / rel), str(dst))
            write_json(backup / "LEEME.json", {
                "at": now_iso(), "moved": old,
                "why": "La app usa ahora solo el stack de volleyball_analytics. Estos son tus modelos y datos de entrenamiento anteriores, sin tocar.",
                "restore": "Con el módulo detenido, mueve estas carpetas de vuelta a la carpeta de datos de visión y borra models/stack/registry.json "
                           "(solo funcionan con la versión anterior de la app)."})
        reg = {"schemaVersion": SCHEMA, "migratedAt": now_iso(), "backup": str(backup.relative_to(p.root)) if backup else None, "moved": old}
        root(p).mkdir(parents=True, exist_ok=True)
        write_json(reg_file, reg)
        return reg


def _not_empty(f: Path) -> bool:
    return f.is_file() or (f.is_dir() and any(f.rglob("*")))


def backups(p: Paths) -> list[dict]:
    d = p.models / "respaldos"
    out = []
    for b in sorted(d.iterdir()) if d.exists() else []:
        if b.is_dir():
            size = sum(f.stat().st_size for f in b.rglob("*") if f.is_file())
            out.append({"name": b.name, "mb": round(size / 1e6, 1), "readme": read_json(b / "LEEME.json")})
    return out


def delete_backup(p: Paths, name: str) -> None:
    d = (p.models / "respaldos" / name).resolve()
    if d.parent != (p.models / "respaldos").resolve() or not d.is_dir():
        raise VisionError("not_found", "Ese respaldo ya no existe.", status=404)
    shutil.rmtree(d)
