import sys
import time
from pathlib import Path

import cv2
import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def make_video(path: Path, seconds: float = 4.0, fps: int = 25, size=(320, 192)) -> Path:
    """A synthetic 'match': green court, a white ball crossing, two dark 'players'; a cut halfway."""
    w, h = size
    vw = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), fps, (w, h))
    n = int(seconds * fps)
    for i in range(n):
        img = np.full((h, w, 3), (40, 140, 60) if i < n // 2 else (60, 60, 160), np.uint8)
        cv2.line(img, (0, h // 2), (w, h // 2), (255, 255, 255), 2)
        x = int(20 + (w - 40) * i / n)
        cv2.circle(img, (x, 40 + (i % 20)), 6, (255, 255, 255), -1)
        cv2.rectangle(img, (60, 110), (80, 170), (20, 20, 20), -1)
        cv2.rectangle(img, (220, 100), (242, 165), (20, 20, 20), -1)
        vw.write(img)
    vw.release()
    return path


@pytest.fixture()
def data_dir(tmp_path):
    return tmp_path / "vision"


@pytest.fixture()
def video(tmp_path):
    return make_video(tmp_path / "partido.mp4")


def wait_job(client, jid, timeout=600):
    t0 = time.time()
    while time.time() - t0 < timeout:
        j = client.get(f"/jobs/{jid}").json()["job"]
        if j["status"] not in ("queued", "running"):
            return j
        time.sleep(0.3)
    raise AssertionError(f"job {jid} did not finish")


CORNERS = [[0.2, 0.3], [0.8, 0.3], [0.95, 0.95], [0.05, 0.95]]


def fake_stack(p, keys=("balon", "jugadores"), tiny: bool = False):
    """Puts models of the stack in place without downloading. tiny=False: placeholder files (the tests patch the
    loading); tiny=True: real, untrained Ultralytics models with the stack's classes (slow-ish, for real inference)."""
    from borregos_vision import stack

    for key in keys:
        d = stack.folder(p, key)
        d.mkdir(parents=True, exist_ok=True)
        if tiny and key in ("balon", "jugadores", "acciones", "cancha"):
            from ultralytics import YOLO
            yaml = {"balon": "yolov8n-seg.yaml", "jugadores": "yolo11n-pose.yaml", "acciones": "yolov8n.yaml", "cancha": "yolov8n-seg.yaml"}[key]
            m = YOLO(yaml)
            names = {"balon": {0: "ball"}, "jugadores": {0: "person"}, "cancha": {0: "Court"},
                     "acciones": dict(enumerate(stack.ACTION_NAMES))}[key]
            m.model.names = {**{i: str(i) for i in range(len(m.model.names))}, **names}
            m.save(str(d / stack.files(key)[0]))
        else:
            for f in stack.files(key):
                (d / f).write_bytes(f"{key}:{f}".encode())
        stack.update_record(p, key, {"sha256": stack.sha256(stack.path(p, key)), "how": "prueba"})
