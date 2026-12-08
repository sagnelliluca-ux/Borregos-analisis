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
