"""Court calibration: image ↔ court homography from the 4 court corners, plus the top of the net.

Coordinates are stored normalised to the image (0..1) so a calibration made on one video works on another
video from the same camera at a different resolution. Corners are clicked in this order, as seen from the
camera: far-left, far-right, near-right, near-left. Court metres: x 0..9 across, y 0..18 from the far end line
(the net is y = 9).

A video's calibration lives in <video>.vision/calibration.json; reusable camera profiles in vision/cameras/<id>.json.
"""
from __future__ import annotations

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


# ───────────── Automatic proposal (volleyball_analytics' court segmentation) ─────────────

def order_corners(pts: np.ndarray) -> list[list[float]]:
    """Far-left, far-right, near-right, near-left (far = smaller y)."""
    by_y = pts[np.argsort(pts[:, 1])]
    far = by_y[:2][np.argsort(by_y[:2, 0])]
    near = by_y[2:][np.argsort(by_y[2:, 0])]
    return [far[0].tolist(), far[1].tolist(), near[1].tolist(), near[0].tolist()]


def quad_from_polygon(poly: np.ndarray) -> tuple[np.ndarray, float] | None:
    """The 4 corners of a court outline (its convex hull simplified until 4 points remain) and how well the
    quadrilateral covers the hull (area ratio, 0..1)."""
    import cv2

    if poly is None or len(poly) < 4:
        return None
    hull = cv2.convexHull(np.float32(poly))
    peri = cv2.arcLength(hull, True)
    quad = None
    for f in np.linspace(0.01, 0.12, 23):
        approx = cv2.approxPolyDP(hull, f * peri, True)
        if len(approx) == 4:
            quad = approx.reshape(4, 2)
            break
        if len(approx) < 4:
            break
    if quad is None:
        quad = cv2.boxPoints(cv2.minAreaRect(hull))
    quad = _refine(np.float32(quad), np.float32(poly).reshape(-1, 2))
    a_hull = cv2.contourArea(hull)
    a_quad = cv2.contourArea(np.float32(quad))
    fit = float(min(a_hull, a_quad) / max(a_hull, a_quad)) if a_hull > 0 and a_quad > 0 else 0.0
    return np.float32(quad), fit


def _refine(quad: np.ndarray, pts: np.ndarray) -> np.ndarray:
    """A mask's corners are rounded or cut, so the simplified outline's vertices sit a little inside them. Each side
    gets a straight line fitted to the outline points along its middle part; the corners are where the lines meet."""
    import cv2

    lines = []
    for k in range(4):
        a, b = quad[k], quad[(k + 1) % 4]
        ab = b - a
        n2 = float(ab @ ab)
        if n2 < 1:
            return quad
        t = ((pts - a) @ ab) / n2
        rel = pts - a
        dist = np.abs(ab[0] * rel[:, 1] - ab[1] * rel[:, 0]) / np.sqrt(n2)
        near = pts[(t > 0.15) & (t < 0.85) & (dist < max(3.0, 0.05 * np.sqrt(n2)))]
        if len(near) < 5:
            return quad
        vx, vy, x0, y0 = cv2.fitLine(np.float32(near), cv2.DIST_HUBER, 0, 0.01, 0.01).ravel()
        lines.append((np.float32([x0, y0]), np.float32([vx, vy])))
    out = []
    for k in range(4):  # corner k is where side k-1 ends and side k starts
        (p1, d1), (p2, d2) = lines[k - 1], lines[k]
        m = np.array([d1, -d2]).T
        if abs(np.linalg.det(m)) < 1e-6:
            return quad
        s = np.linalg.solve(m, p2 - p1)
        out.append(p1 + s[0] * d1)
    out = np.float32(out)
    # A refinement that moves a corner far (a bad fit) is not used.
    return out if np.abs(out - quad).max() < 0.1 * np.sqrt(cv2.contourArea(quad) + 1) else quad


def auto_corners(p: Paths, frame: np.ndarray) -> dict:
    """A proposal you confirm or correct: the court mask of volleyball_analytics' segmentation → 4 corners."""
    from . import runtime

    h, w = frame.shape[:2]
    loaded = runtime.load(p, "cancha")
    with loaded.lock:
        res = loaded.model.predict([frame], imgsz=loaded.imgsz, conf=0.25, device=loaded.device, verbose=False, **runtime.precision(loaded.half))[0]
    if res.masks is None or not len(res.masks):
        raise VisionError("auto_failed", "El modelo no encontró la cancha en este fotograma.", "Prueba otro momento del video o márcalas a mano.")
    k = int(np.argmax(res.boxes.conf.cpu().numpy()))
    polys = res.masks.xy  # outline of each mask, in image pixels
    got = quad_from_polygon(polys[k])
    if got is None:
        raise VisionError("auto_failed", "No se pudieron sacar las esquinas de la cancha.", "Márcalas a mano.")
    quad, fit = got
    corners = order_corners(quad)
    conf = round(float(res.boxes.conf[k]) * fit, 3)
    return {"corners": [[round(x / w, 4), round(y / h, 4)] for x, y in corners], "net": [], "source": "auto",
            "confidence": conf, "model": "volleyball_analytics · cancha"}
