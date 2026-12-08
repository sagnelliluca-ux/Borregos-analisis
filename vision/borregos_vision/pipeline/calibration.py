"""Court calibration: image ↔ court homography from the 4 court corners, plus the top of the net.

Coordinates are stored normalised to the image (0..1) so a calibration made on one video works on another
video from the same camera at a different resolution. Corners are clicked in this order, as seen from the
camera: far-left, far-right, near-right, near-left. Court metres: x 0..9 across, y 0..18 from the far end line
(the net is y = 9).

A video's calibration lives in <video>.vision/calibration.json; reusable camera profiles in vision/cameras/<id>.json.
"""
from __future__ import annotations

import sys
from pathlib import Path

import cv2
import numpy as np

from ..errors import VisionError
from ..store import Paths, new_id, now_iso, read_json, write_json

SCHEMA_VERSION = 1
COURT = np.float32([[0, 0], [9, 0], [9, 18], [0, 18]])


def validate(cal: dict) -> dict:
    try:
        corners = [[float(x), float(y)] for x, y in cal["corners"]]
        net = [[float(x), float(y)] for x, y in cal.get("net") or []]
    except (KeyError, TypeError, ValueError):
        raise VisionError("bad_calibration", "La calibración no tiene 4 esquinas válidas.")
    if len(corners) != 4 or any(not (-0.2 <= v <= 1.2) for pt in corners for v in pt):
        raise VisionError("bad_calibration", "Marca las 4 esquinas de la cancha dentro de la imagen.")
    if net and len(net) != 2:
        raise VisionError("bad_calibration", "La red se marca con 2 puntos (sus extremos superiores).")
    poly = np.float32(corners)
    if not cv2.isContourConvex(poly.reshape(-1, 1, 2)) or abs(cv2.contourArea(poly)) < 0.01:
        raise VisionError("bad_calibration", "Las esquinas no forman una cancha válida.",
                          "Márcalas en orden: fondo izquierda, fondo derecha, cerca derecha, cerca izquierda.")
    return {"schemaVersion": SCHEMA_VERSION, "corners": corners, "net": net, "source": cal.get("source") or "manual",
            "profileId": cal.get("profileId"), "profileName": cal.get("profileName"), "updatedAt": now_iso()}


def homography(cal: dict, width: int, height: int) -> np.ndarray:
    """Image pixels → court metres."""
    img = np.float32([[x * width, y * height] for x, y in cal["corners"]])
    return cv2.getPerspectiveTransform(img, COURT)


def to_court(h: np.ndarray, pts: np.ndarray) -> np.ndarray:
    if not len(pts):
        return np.zeros((0, 2), np.float32)
    return cv2.perspectiveTransform(np.asarray(pts, np.float32).reshape(1, -1, 2), h).reshape(-1, 2)


# ───────────── Storage ─────────────

def video_calibration(vdir: Path) -> dict | None:
    return read_json(vdir / "calibration.json")


def save_video_calibration(vdir: Path, cal: dict) -> dict:
    c = validate(cal)
    vdir.mkdir(parents=True, exist_ok=True)
    write_json(vdir / "calibration.json", c)
    return c


def profiles(p: Paths) -> list[dict]:
    d = p.root / "cameras"
    out = [read_json(f) for f in sorted(d.glob("*.json"))] if d.exists() else []
    return sorted([x for x in out if x], key=lambda x: x["name"].lower())


def save_profile(p: Paths, name: str, cal: dict) -> dict:
    c = validate(cal)
    pid = new_id("cam")
    prof = {**c, "id": pid, "name": (name or "Cámara").strip()[:60], "source": "profile", "profileId": pid}
    write_json(p.root / "cameras" / f"{pid}.json", prof)
    return prof


def get_profile(p: Paths, pid: str) -> dict:
    prof = read_json(p.root / "cameras" / f"{pid}.json")
    if not prof:
        raise VisionError("not_found", "Ese perfil de cámara ya no existe.", status=404)
    return prof


def delete_profile(p: Paths, pid: str) -> None:
    (p.root / "cameras" / f"{pid}.json").unlink(missing_ok=True)


# ───────────── Automatic proposal (Tobio's court model) ─────────────

def _tobio_backend() -> Path:
    # Same relative layout in the repository and in the app's runtime folder: <root>/borregos_vision, <root>/third_party.
    return Path(__file__).resolve().parents[2] / "third_party" / "tobio" / "app" / "backend"


def order_corners(pts: np.ndarray) -> list[list[float]]:
    """Far-left, far-right, near-right, near-left (far = smaller y)."""
    by_y = pts[np.argsort(pts[:, 1])]
    far = by_y[:2][np.argsort(by_y[:2, 0])]
    near = by_y[2:][np.argsort(by_y[2:, 0])]
    return [far[0].tolist(), far[1].tolist(), near[1].tolist(), near[0].tolist()]


def auto_corners(p: Paths, frame: np.ndarray) -> dict:
    """A proposal to be checked by hand: Tobio's court model works with the camera behind an end line."""
    from ..models import base_path
    from ultralytics import YOLO

    weights = base_path(p, "court")
    if not weights.exists():
        raise VisionError("no_model", "Falta el modelo de cancha de Tobio.", "Descárgalo en Visión → Entrenamiento → Módulo → «Descargar todos».")
    backend = str(_tobio_backend())
    if backend not in sys.path:
        sys.path.insert(0, backend)
    from services.court_estimator import CourtEstimator  # Tobio's code, unmodified

    h, w = frame.shape[:2]
    res = YOLO(str(weights))(frame, verbose=False)[0]
    est = CourtEstimator(court_class_id=1).predict(res)  # class 1 = court lines (the hull of the lines = court outline)
    if est["status"] != "success" or len(est["corners"]) != 4:
        raise VisionError("auto_failed", "No se encontraron las esquinas de la cancha.", "Márcalas a mano.")
    corners = order_corners(np.float32(est["corners"]))
    return {"corners": [[x / w, y / h] for x, y in corners], "net": [], "source": "auto", "confidence": est["confidence"]}
