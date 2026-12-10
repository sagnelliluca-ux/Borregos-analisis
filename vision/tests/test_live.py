"""«Visión en vivo»: a recording that grows on disk while a session reads it.

The synthetic «match» (25 fps, 4 s): a white ball flies right, bounces off a dark «player» on the near half and flies
back. Fake models find what is drawn; the fake game state says saque, juego, sin juego, juego. The recording is
written in 0.5 s blocks as a camera would upload it, and the session must:
- follow the growing file (FFmpeg pipe) and give frame times on the recording's clock;
- skip the heavy models in the «sin juego» second (the gate) and process the rest;
- find the bounce as a contact once it is old enough, tie it to the player and the near side (calibrated camera),
  and name it with the action model — a candidate with the same shape as the offline chain;
- publish numbered events and the chain so far, keep the module «en vivo» while it runs (no GPU job starts), and
  write vivo.json at the end.
"""
import shutil
import subprocess
import threading
import time

import cv2
import numpy as np
import pytest

from conftest import CORNERS, fake_stack, wait_job

pytestmark = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="FFmpeg no disponible")

W, H, FPS, SECONDS = 320, 192, 25, 4
BOUNCE = 40  # frame of the contact (1.6 s, in the «juego» second)


def ball_x(i: int) -> int:
    return 40 + 4 * i if i <= BOUNCE else 40 + 4 * BOUNCE - 4 * (i - BOUNCE)


def make_webm(tmp_path):
    raw = tmp_path / "match.avi"
    vw = cv2.VideoWriter(str(raw), cv2.VideoWriter_fourcc(*"MJPG"), FPS, (W, H))
    for i in range(SECONDS * FPS):
        img = np.full((H, W, 3), (40, 140, 60), np.uint8)
        cv2.rectangle(img, (236, 96), (262, 176), (20, 20, 20), -1)          # the player, near half (feet at y=176)
        cv2.circle(img, (ball_x(i), 110), 5, (255, 255, 255), -1)            # the ball, at the player's chest height
        vw.write(img)
    vw.release()
    out = tmp_path / "match.webm"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(raw), "-c:v", "libvpx", "-deadline", "realtime",
                    "-b:v", "1M", "-an", "-f", "webm", str(out)], check=True)
    return out.read_bytes()


class FakeGameState:
    sha256, half, device = "e" * 64, False, "cpu"

    def __init__(self):
        self.n = 0

    def classify(self, xs):
        out = []
        for _ in range(len(xs)):
            st = ["service", "play", "no-play", "play"][min(3, self.n)]
            self.n += 1
            out.append({"state": st, "conf": 0.9, "probs": {"service": 0.05, "play": 0.05, "no-play": 0.05, st: 0.9}})
        return out


@pytest.fixture()
def live_lib(tmp_path, monkeypatch, data_dir):
    from fastapi.testclient import TestClient

    from borregos_vision import ACTION_CLASSES, gamestate
    from borregos_vision.actions import detector, engines
    from borregos_vision.app import create_app
    from borregos_vision.pipeline import runtime
    from borregos_vision.pipeline.runtime import Loaded

    videos = tmp_path / "videos"
    videos.mkdir()
    app = create_app(str(data_dir), token="t", videos_dir=str(videos))
    p = app.state.paths
    fake_stack(p, ("balon", "jugadores", "estado", "acciones"))

    def fake_predict(model, images, *, imgsz=None, conf=0.1, classes=None):
        out = []
        for img in images:
            g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
            boxes, confs, cls = [], [], []
            if model.version == "jugadores":
                cnts, _ = cv2.findContours(((g < 35) * 255).astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
                for ct in cnts:
                    x, y, w, h = cv2.boundingRect(ct)
                    if h > 30:
                        boxes.append([x, y, x + w, y + h]); confs.append(0.9); cls.append(1)
            else:
                ys, xs = np.where(g > 220)
                if len(xs):
                    boxes.append([xs.min() - 1, ys.min() - 1, xs.max() + 1, ys.max() + 1]); confs.append(0.8); cls.append(0)
            keep = [i for i, k in enumerate(cls) if classes is None or k in classes]
            out.append((np.array([boxes[i] for i in keep], np.float32).reshape(-1, 4), np.array([confs[i] for i in keep], np.float32),
                        np.array([cls[i] for i in keep], int)))
        return out, {"preprocess": 0.0, "inference": 0.0, "postprocess": 0.0, "wall": 0.0}

    calls = {"actions": 0}

    def fake_actions(loaded, imgs, conf, aux=None):
        calls["actions"] += len(imgs)
        out = []
        for img in imgs:
            h, w = img.shape[:2]
            out.append([(ACTION_CLASSES.index("defense"), 0.9, [236 / W - 0.01, 96 / H - 0.01, 262 / W + 0.01, 176 / H + 0.01])])
        return out

    gs = FakeGameState()
    monkeypatch.setattr(runtime, "load", lambda p_, key, half=None: Loaded(key, "0" * 64, 320, False, "cpu", None, {0: 0}))
    monkeypatch.setattr(runtime, "predict", fake_predict)
    monkeypatch.setattr(gamestate, "available", lambda: True)
    monkeypatch.setattr(gamestate, "load", lambda p_: gs)
    monkeypatch.setattr(engines, "load_detector", lambda p_, key="acciones": object())
    monkeypatch.setattr(detector, "_predict", fake_actions)
    with TestClient(app, headers={"x-vision-token": "t"}) as c:
        yield c, videos, calls


def test_live_session_follows_a_growing_recording(live_lib, tmp_path):
    c, videos, calls = live_lib
    data = make_webm(tmp_path)
    cam = c.post("/cameras", json={"name": "Fondo", "calibration": {"corners": CORNERS}}).json()["camera"]
    vid = "11111111-2222-3333-4444-555555555555"
    rec = videos / f"{vid}.bin"
    rec.write_bytes(b"")
    r = c.post("/live/sessions", json={"videoId": vid, "matchId": "m-1", "cameraProfileId": cam["id"]})
    assert r.status_code == 200, r.json()
    # One camera at a time.
    other = "99999999-2222-3333-4444-555555555555"
    (videos / f"{other}.bin").write_bytes(b"")
    assert c.post("/live/sessions", json={"videoId": other}).json()["error"]["code"] == "live_busy"

    def upload():  # 0.5 s blocks, as the camera uploads them
        step = max(1, len(data) // (SECONDS * 2))
        for i in range(0, len(data), step):
            with open(rec, "ab") as f:
                f.write(data[i:i + step])
            time.sleep(0.12)
    t = threading.Thread(target=upload)
    t.start()
    # While it runs the module is «en vivo»: a GPU job waits in the queue.
    deadline = time.time() + 20
    while time.time() < deadline and not c.get("/status").json()["live"]:
        time.sleep(0.2)
    assert c.get("/status").json()["live"]
    job = c.post(f"/library/{other}/analyze", json={"label": "otra cámara"}).json()["job"]
    time.sleep(1.5)
    assert c.get(f"/jobs/{job['id']}").json()["job"]["status"] == "queued"
    t.join()
    c.post(f"/live/sessions/{vid}/end")
    # The recording file is not open by the session any more (the server remuxes it right after).
    deadline = time.time() + 60
    while time.time() < deadline and c.get(f"/live/sessions/{vid}").json()["status"]["state"] not in ("ended", "error"):
        time.sleep(0.2)
    ev = c.get(f"/live/sessions/{vid}?after=0").json()
    st = ev["status"]
    assert st["state"] == "ended", st
    assert st["windows"] == 4 and st["windowsGated"] == 0 and st["windowsPlayed"] == 4  # the window after play is still processed
    kinds = [e["kind"] for e in ev["events"]]
    assert kinds.count("window") == 4 and "candidate" in kinds and "rallies" in kinds
    assert [e["seq"] for e in ev["events"]] == sorted(e["seq"] for e in ev["events"])
    after = ev["events"][2]["seq"]
    assert all(e["seq"] > after for e in c.get(f"/live/sessions/{vid}?after={after}").json()["events"])
    ch = c.get(f"/live/sessions/{vid}/chain").json()["chain"]
    cands = [x for x in ch["candidates"] if x["kind"] == "contacto"]
    assert cands, ch["candidates"]
    k = cands[0]
    assert abs(k["ms"] - BOUNCE * 1000 / FPS) <= 200  # the bounce (on the recording's clock)
    assert k["side"] == "near" and k["track"] is not None and calls["actions"] > 0
    assert k["scores"]["defense"] > 0.4 and "fuera de juego" not in k["flags"]
    assert ch["live"] and ch["calibrated"] and ch["view"] in ("fondo", "lateral") and ch["video"]["width"] == W
    assert [w["state"] for w in ch["windows"]] == ["service", "play", "no-play", "play"]
    assert ch["rallies"] and k["id"] in ch["rallies"][0]["ids"]
    # The camera's calibration stays on the video, and the session leaves vivo.json next to it.
    assert (videos / f"{vid}.vision" / "calibration.json").is_file() and (videos / f"{vid}.vision" / "vivo.json").is_file()
    deadline = time.time() + 10
    while time.time() < deadline and c.get("/status").json()["live"]:
        time.sleep(0.3)
    assert not c.get("/status").json()["live"]
    assert wait_job(c, job["id"], timeout=30)["status"] in ("done", "error")  # once the live session ended, the GPU queue moves on


def test_live_gate_skips_no_play_and_drops_when_late(live_lib, tmp_path, monkeypatch):
    """The second window is «sin juego» after a «sin juego»: it is skipped. A backlog beyond maxLagMs is dropped."""
    from borregos_vision.livevision import session

    c, videos, calls = live_lib
    data = make_webm(tmp_path)
    vid = "22222222-2222-3333-4444-555555555555"
    (videos / f"{vid}.bin").write_bytes(data)  # all there at once: 4 windows waiting
    from borregos_vision import gamestate
    states = iter(["no-play", "no-play", "play", "play"])
    monkeypatch.setattr(gamestate, "load", lambda p_: type("G", (), {"sha256": "e" * 64, "half": False, "device": "cpu",
                        "classify": lambda self, xs: [{"state": (s := next(states)), "conf": 0.9, "probs": {s: 0.9}}]})())
    # Switched on before the set: the models load ahead, once.
    assert c.post("/live/warm").json()["warm"]["state"] in ("loading", "ready")
    deadline = time.time() + 20
    while time.time() < deadline and c.get("/live/warm").json()["warm"]["state"] == "loading":
        time.sleep(0.1)
    w = c.get("/live/warm").json()["warm"]
    assert w["state"] == "ready" and set(w["loaded"]) >= {"balon", "jugadores", "estado", "acciones"}, w
    assert c.post("/live/sessions", json={"videoId": vid, "params": {"maxLagMs": 600000}}).status_code == 200
    c.post(f"/live/sessions/{vid}/end")
    deadline = time.time() + 60
    while time.time() < deadline and c.get(f"/live/sessions/{vid}").json()["status"]["state"] not in ("ended", "error"):
        time.sleep(0.2)
    st = c.get(f"/live/sessions/{vid}").json()["status"]
    assert st["state"] == "ended", st
    assert st["windowsGated"] == 2 and st["windowsPlayed"] == 2 and st["windowsDropped"] == 0
    assert "Sin cámara calibrada" in " ".join(st["notes"])


def test_live_rallies_never_span_dropped_windows(tmp_path):
    """Windows dropped for being late leave a hole: the play before and after it are two rallies, not one."""
    from borregos_vision.livevision.session import Session

    s = Session.__new__(Session)
    s.lock, s.events, s.seq, s.cands, s.rallies, s.status = __import__("threading").Lock(), [], 0, [], [], {}
    s._chain_head = {"engine": {"gameState": {"rallies": 0}}}
    w = lambda a, st: {"startMs": a * 1000, "endMs": a * 1000 + 1000, "state": st, "conf": 0.9}
    s.windows = [w(0, "service"), w(1, "play"), w(6, "play"), w(7, "no-play")]  # 2..5 dropped
    s.cands = [{"id": "v1", "ms": 500, "kind": "contacto", "flags": []}, {"id": "v2", "ms": 6500, "kind": "contacto", "flags": []}]
    s._update_rallies()
    assert [(r["startMs"], r["endMs"], r["ids"]) for r in s.rallies] == [(0, 2000, ["v1"]), (6000, 7000, ["v2"])]
    assert "cortado por retraso" in s.rallies[0]["flags"] and "cortado por retraso" in s.rallies[1]["flags"]
    with pytest.raises(Exception):
        session.options({"maxLagMs": 10})
