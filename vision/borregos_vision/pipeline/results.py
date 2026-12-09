"""Results of a video, next to it: <videos>/<id>.vision/

    analysis.json      summary: schema version, model version + SHA-256, parameters, statistics, timings
    detections.sqlite  one row per frame (indexed by frame and by time), the player tracks, metadata
    calibration.json   the court calibration used (see calibration.py)

Coordinates are normalised to the image (0..1). Ball per frame: [cx, cy, w, h, conf, src] with src one of
det (full frame), roi (crop around the prediction), interp (filled between two detections), pred (predicted only).
Players per frame: [[track, x1, y1, x2, y2, conf, court_x_m, court_y_m], …] (court position of the feet, or null).

A new analysis is written to *.part files and replaces the old one only when it finishes: cancelling or failing
never loses the previous results.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
from pathlib import Path

from ..errors import VisionError
from ..store import read_json, write_json

SCHEMA_VERSION = 1
_ID = re.compile(r"^[A-Za-z0-9-]{1,64}$")


def check_id(vid: str) -> str:
    if not _ID.match(vid or ""):
        raise VisionError("bad_request", "Identificador de video no válido.")
    return vid


def video_file(videos_dir: Path, vid: str) -> Path:
    f = videos_dir / f"{check_id(vid)}.bin"
    if not f.is_file():
        raise VisionError("not_found", "No se encuentra el archivo de ese video en la Videoteca.", status=404)
    return f


def vision_dir(videos_dir: Path, vid: str) -> Path:
    return videos_dir / f"{check_id(vid)}.vision"


def summary(vdir: Path) -> dict | None:
    return read_json(vdir / "analysis.json")


class Writer:
    def __init__(self, vdir: Path):
        vdir.mkdir(parents=True, exist_ok=True)
        self.vdir = vdir
        self.path = vdir / "detections.sqlite.part"
        self.path.unlink(missing_ok=True)
        self.db = sqlite3.connect(self.path)
        self.db.executescript("""
            PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;
            CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE frames (frame INTEGER PRIMARY KEY, ms INTEGER NOT NULL, ball TEXT, players TEXT NOT NULL);
            CREATE INDEX frames_ms ON frames (ms);
            CREATE TABLE tracks (track INTEGER PRIMARY KEY, first_frame INTEGER NOT NULL, last_frame INTEGER NOT NULL, frames INTEGER NOT NULL);
        """)
        self.rows: list[tuple] = []

    def add(self, frame: int, ms: int, ball: list | None, players: list) -> None:
        self.rows.append((frame, ms, json.dumps(ball, separators=(",", ":")) if ball else None, json.dumps(players, separators=(",", ":"))))
        if len(self.rows) >= 500:
            self.flush()

    def flush(self) -> None:
        if self.rows:
            self.db.executemany("INSERT INTO frames VALUES (?, ?, ?, ?)", self.rows)
            self.rows.clear()

    def set_balls(self, changes: list[tuple[int, list | None]]) -> None:
        self.flush()
        self.db.executemany("UPDATE frames SET ball = ? WHERE frame = ?", [(json.dumps(b, separators=(",", ":")) if b else None, f) for f, b in changes])

    def finish(self, analysis: dict, tracks: dict[int, list[int]]) -> None:
        self.flush()
        self.db.executemany("INSERT INTO tracks VALUES (?, ?, ?, ?)", [(t, a, b, n) for t, (a, b, n) in tracks.items()])
        self.db.executemany("INSERT INTO meta VALUES (?, ?)", [("schema_version", str(SCHEMA_VERSION)), ("model_version", analysis["model"]["version"]),
                                                             ("model_sha256", analysis["model"]["sha256"]), ("analysis", json.dumps(analysis))])
        self.db.commit()
        self.db.close()
        os.replace(self.path, self.vdir / "detections.sqlite")
        write_json(self.vdir / "analysis.json", analysis)

    def abort(self) -> None:
        try:
            self.db.close()
        finally:
            self.path.unlink(missing_ok=True)


def window(vdir: Path, from_ms: int, to_ms: int, limit: int = 4000) -> list[dict]:
    db_path = vdir / "detections.sqlite"
    if not db_path.exists():
        raise VisionError("not_analyzed", "Este video todavía no está analizado.", status=404)
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        rows = con.execute("SELECT frame, ms, ball, players FROM frames WHERE ms BETWEEN ? AND ? ORDER BY frame LIMIT ?",
                           (int(from_ms), int(to_ms), int(limit))).fetchall()
    finally:
        con.close()
    return [{"f": f, "ms": ms, "b": json.loads(b) if b else None, "p": json.loads(pl)} for f, ms, b, pl in rows]


def all_frames(vdir: Path) -> list[dict]:
    """Every analysed frame, in order (same shape as `window`)."""
    db_path = vdir / "detections.sqlite"
    if not db_path.exists():
        raise VisionError("not_analyzed", "Este video todavía no está analizado.", "Analiza primero el video (balón y jugadores).", status=404)
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        rows = con.execute("SELECT frame, ms, ball, players FROM frames ORDER BY frame").fetchall()
    finally:
        con.close()
    return [{"f": f, "ms": ms, "b": json.loads(b) if b else None, "p": json.loads(pl)} for f, ms, b, pl in rows]


def ball_series(vdir: Path) -> list[tuple[int, list | None]]:
    con = sqlite3.connect(f"file:{vdir / 'detections.sqlite'}?mode=ro", uri=True)
    try:
        return [(ms, json.loads(b) if b else None) for ms, b in con.execute("SELECT ms, ball FROM frames ORDER BY frame")]
    finally:
        con.close()


def delete(vdir: Path) -> None:
    shutil.rmtree(vdir, ignore_errors=True)


def probe(path: str | Path) -> dict:
    """Size, frame rate and duration of a video (and that it can be read)."""
    import cv2

    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise VisionError("video_unreadable", "No se pudo abrir el video.", "Prueba con un MP4 (H.264) o un WebM grabado por la app.")
    fps = cap.get(cv2.CAP_PROP_FPS) or 0.0
    frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    info = {
        "width": int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0),
        "height": int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0),
        "fps": round(fps, 3) if 0 < fps < 1000 else None,
        "durationMs": int(frames / fps * 1000) if fps and 0 < fps < 1000 and frames > 0 else None,
    }
    ok, _ = cap.read()
    cap.release()
    if not ok:
        raise VisionError("video_unreadable", "El video no tiene fotogramas legibles.")
    return info
