"""Shared detection pipeline: ball tracking, calibration, results storage, Videoteca analysis, benchmark."""
import json
import shutil
import sqlite3

import numpy as np
import pytest
from fastapi.testclient import TestClient

from borregos_vision.app import create_app
from borregos_vision.errors import VisionError
from borregos_vision.pipeline import calibration, results
from borregos_vision.pipeline.ball import BallTracker, interpolate_gaps
from borregos_vision.store import Paths

from conftest import fake_stack, wait_job


# ───────────── Ball ─────────────

def test_ball_tracker_follows_gates_and_recovers():
    bt = BallTracker(1280, 720)
    path = [(100 + 12 * i, 300 + 3 * i) for i in range(40)]
    states = []
    for i, (x, y) in enumerate(path):
        bt.predicted()
        cands = [] if i in (10, 11, 12, 20) else [(x, y, 14, 14, 0.8, "det")]
        if i == 15:
            cands.append((1200, 80, 14, 14, 0.9, "det"))  # a sure false positive far away: rejected by the gate
        states.append(bt.update(cands))
    assert states[0][5] == "det"
    assert [s[5] for s in states[10:13]] == ["pred", "pred", "pred"]
    assert abs(states[11][0] - path[11][0]) < 25  # the prediction keeps up with the ball
    assert states[15][0] < 400  # the far detection was not taken
    filled, n = interpolate_gaps(states, 12)
    assert n == 4 and filled[11][5] == "interp" and abs(filled[11][0] - path[11][0]) < 1


def test_ball_tracker_drops_and_reacquires():
    bt = BallTracker(1280, 720)
    bt.predicted()
    bt.update([(200, 200, 14, 14, 0.9, "det")])
    for _ in range(20):
        bt.predicted()
        s = bt.update([])
    assert s is None and not bt.active  # lost after MAX_PRED frames
    bt.predicted()
    assert bt.update([(900, 500, 14, 14, 0.2, "det")]) is None  # too unsure to start a new track
    assert bt.update([(900, 500, 14, 14, 0.6, "det")])[5] == "det"


def test_roi_box_stays_inside_the_frame():
    bt = BallTracker(1280, 720)
    bt.predicted()
    bt.update([(5, 5, 10, 10, 0.9, "det")])
    bt.predicted()
    assert bt.roi_box(384) == (0, 0, 384, 384)


# ───────────── Calibration ─────────────

CORNERS = [[0.27, 0.45], [0.77, 0.45], [0.93, 0.9], [0.11, 0.9]]


def test_calibration_homography_and_validation():
    cal = calibration.validate({"corners": CORNERS, "net": [[0.25, 0.4], [0.79, 0.4]]})
    H = calibration.homography(cal, 1920, 1080)
    court = calibration.to_court(H, np.array([[c[0] * 1920, c[1] * 1080] for c in CORNERS]))
    assert np.allclose(court, [[0, 0], [9, 0], [9, 18], [0, 18]], atol=1e-3)
    with pytest.raises(VisionError):
        calibration.validate({"corners": [CORNERS[0], CORNERS[2], CORNERS[1], CORNERS[3]]})  # crossed: not convex
    with pytest.raises(VisionError):
        calibration.validate({"corners": CORNERS[:3]})
    assert calibration.order_corners(np.float32([[1530, 580], [230, 1140], [530, 580], [1850, 1140]])) == [[530, 580], [1530, 580], [1850, 1140], [230, 1140]]


# ───────────── Results storage ─────────────

def test_results_writer_window_and_abort(tmp_path):
    vdir = tmp_path / "abc.vision"
    a = {"model": {"version": "v001", "sha256": "x"}, "schemaVersion": results.SCHEMA_VERSION}
    w = results.Writer(vdir)
    for i in range(100):
        w.add(i, i * 33, [0.5, 0.5, 0.01, 0.01, 0.9, "det"] if i % 2 else None, [[1, 0.1, 0.2, 0.15, 0.5, 0.9, 4.5, 12.0]])
    w.set_balls([(2, [0.4, 0.4, 0.01, 0.01, 0.0, "interp"])])
    w.finish(a, {1: [0, 99, 100]})
    win = results.window(vdir, 33, 132)
    assert [f["f"] for f in win] == [1, 2, 3, 4] and win[1]["b"][5] == "interp" and win[0]["p"][0][0] == 1
    con = sqlite3.connect(vdir / "detections.sqlite")
    idx = {r[1] for r in con.execute("PRAGMA index_list('frames')")}
    meta = dict(con.execute("SELECT key, value FROM meta"))
    con.close()
    assert "frames_ms" in idx and meta["schema_version"] == "1" and meta["model_version"] == "v001"
    # A second run that is cancelled leaves the first results untouched.
    w2 = results.Writer(vdir)
    w2.add(0, 0, None, [])
    w2.abort()
    assert len(results.window(vdir, 0, 10_000)) == 100 and not (vdir / "detections.sqlite.part").exists()
    with pytest.raises(VisionError):
        results.check_id("../etc")


# ───────────── Service: analysis from the Videoteca ─────────────

@pytest.fixture()
def lib(tmp_path, video):
    videos = tmp_path / "videos"
    videos.mkdir()
    shutil.copy(video, videos / "vid-1.bin")
    shutil.copy(video, videos / "vid-2.bin")
    app = create_app(str(tmp_path / "vision"), token="t", videos_dir=str(videos))
    with TestClient(app, headers={"x-vision-token": "t"}) as c:
        yield c, videos
    app.state.jobs.stop()


@pytest.mark.slow
def test_analyze_status_stale_and_bench(lib):
    """The whole analysis with real (tiny, untrained) Ultralytics models in the stack's places, on CPU."""
    from borregos_vision import stack
    c, videos = lib
    p = c.app.state.paths
    assert c.get("/library/analyses?ids=vid-1").json()["analyses"]["vid-1"]["state"] == "none"
    r = c.post("/library/vid-1/analyze", json={"label": "Partido"})
    assert r.json()["error"]["code"] == "no_model"  # nothing to analyse with yet
    lst = c.get("/library/analyses?ids=vid-1").json()
    assert lst["stackReady"] is False and lst["missing"] == ["Balón", "Jugadores"]
    fake_stack(p, ("balon", "jugadores"), tiny=True)
    # Calibrate first: players then get a court position.
    assert c.put("/library/vid-1/calibration", json={"corners": CORNERS, "net": [[0.25, 0.4], [0.79, 0.4]]}).status_code == 200
    j = c.post("/library/vid-1/analyze", json={"label": "Partido", "batch": 4}).json()["job"]
    again = c.post("/library/vid-1/analyze", json={"label": "Partido"}).json()
    assert again["job"]["id"] == j["id"]  # already queued: not duplicated
    j = wait_job(c, j["id"])
    assert j["status"] == "done", j
    st = c.get("/library/analyses?ids=vid-1,vid-2").json()["analyses"]
    assert st["vid-1"]["state"] == "done" and st["vid-1"]["version"] == "volleyball_analytics" and st["vid-2"]["state"] == "none"
    assert st["vid-1"]["gameState"] is False  # no game-state model downloaded
    a = c.get("/library/vid-1/analysis").json()["analysis"]
    assert a["schemaVersion"] == 1 and a["model"]["version"] == "volleyball_analytics" and a["stack"] == stack.signature(p)
    assert a["models"]["jugadores"]["sha256"] == stack.sha_of(p, "jugadores") and a["models"]["estado"] is None
    assert a["video"]["frames"] == 100 and a["calibration"]["present"] is True
    assert {"ballDetectedPct", "ballRoiRecovered", "gaps", "jumps", "offCourtDropped"} <= set(a["stats"]) and a["timing"]["fps"] > 0
    fr = c.get("/library/vid-1/frames?start=0&end=1000").json()["frames"]
    assert len(fr) >= 20 and fr[0]["f"] == 0 and isinstance(fr[0]["p"], list)
    files = sorted(x.name for x in (videos / "vid-1.vision").iterdir())
    assert files == ["analysis.json", "calibration.json", "detections.sqlite"]
    # Another ball model in the stack makes the analysis «desactualizado».
    stack.update_record(p, "balon", {"sha256": "1" * 64})
    assert c.get("/library/analyses?ids=vid-1").json()["analyses"]["vid-1"]["state"] == "stale"
    # Batch: two videos queued in order, one at a time; cancelling the second keeps nothing half-written.
    j1 = c.post("/library/vid-1/analyze", json={"label": "A"}).json()["job"]
    j2 = c.post("/library/vid-2/analyze", json={"label": "B"}).json()["job"]
    c.post(f"/jobs/{j2['id']}/cancel")
    assert wait_job(c, j1["id"])["status"] == "done" and wait_job(c, j2["id"])["status"] == "canceled"
    st = c.get("/library/analyses?ids=vid-1,vid-2").json()["analyses"]
    assert st["vid-1"]["state"] == "done" and st["vid-2"]["state"] == "none"
    assert not (videos / "vid-2.vision" / "detections.sqlite.part").exists()
    # Medir rendimiento.
    b = wait_job(c, c.post("/bench", json={"videoId": "vid-1", "iterations": 3}).json()["job"]["id"])
    assert b["status"] == "done", b
    keys = [s["key"] for s in b["result"]["stages"]]
    assert {"decode", "detect_fp32", "detect_batch_fp32", "roi_fp32", "players_fp32", "track", "kalman", "homography", "preview"} <= set(keys)
    assert c.get("/bench").json()["history"][0]["estimates"]["videoFps"] > 0


def test_calibration_profiles_api(lib):
    c, videos = lib
    assert c.get("/library/vid-1/calibration").json()["calibration"] is None
    r = c.put("/library/vid-1/calibration", json={"corners": CORNERS[:3]})
    assert r.status_code == 400
    c.put("/library/vid-1/calibration", json={"corners": CORNERS, "net": [[0.25, 0.4], [0.79, 0.4]]})
    cam = c.post("/cameras", json={"name": "Gimnasio, detrás del fondo", "videoId": "vid-1"}).json()["camera"]
    assert c.get("/cameras").json()["cameras"][0]["name"] == "Gimnasio, detrás del fondo"
    # Same camera, another video: one click.
    cal2 = c.post("/library/vid-2/calibration/profile", json={"profileId": cam["id"]}).json()["calibration"]
    assert cal2["corners"] == CORNERS and cal2["profileName"] == "Gimnasio, detrás del fondo"
    assert json.loads((videos / "vid-2.vision" / "calibration.json").read_text())["source"] == "profile"
    r = c.post("/library/vid-1/calibration/auto", json={"ms": 0})
    assert r.json()["error"]["code"] == "no_model"  # the court model of the stack is not downloaded
    assert c.get("/library/..%2Fx/analysis").status_code in (400, 404)
    assert c.post("/library/nope/analyze", json={}).status_code == 404


def test_court_outline_to_four_corners():
    """The court mask's outline (many points, rounded corners, noise) gives the 4 corners in order."""
    rng = np.random.default_rng(0)
    corners = np.float32([[400, 300], [880, 300], [1180, 680], [100, 680]])  # far-left, far-right, near-right, near-left
    pts = []
    for k in range(4):
        a, b = corners[k], corners[(k + 1) % 4]
        for t in np.linspace(0.03, 0.97, 60):  # corners slightly cut, like a mask outline
            pts.append(a + (b - a) * t + rng.normal(0, 1.5, 2))
    quad, fit = calibration.quad_from_polygon(np.float32(pts))
    got = np.float32(calibration.order_corners(quad))
    assert np.abs(got - corners).max() < 5 and fit > 0.97  # the lines of the sides meet at the real corners
    assert calibration.quad_from_polygon(np.float32([[0, 0], [1, 1]])) is None


def test_auto_calibration_is_a_proposal_from_the_court_model(lib, monkeypatch):
    """The court model's mask → 4 corners proposed with a confidence; nothing is saved until you confirm."""
    import torch
    from borregos_vision.pipeline import runtime
    from borregos_vision.pipeline.runtime import Loaded

    c, videos = lib
    outline = np.float32([[64, 58], [256, 58], [304, 182], [16, 182]])  # 320×192 frame

    class FakeYOLO:
        def __init__(self, found=True):
            self.found = found

        def predict(self, imgs, **kw):
            class R:
                pass
            r = R()
            r.masks = type("M", (), {"xy": [outline], "__len__": lambda s: 1})() if self.found else None
            r.boxes = type("B", (), {"conf": torch.tensor([0.9])})()
            return [r]
    fake = {"found": True}
    monkeypatch.setattr(runtime, "load", lambda p, key, half=None: Loaded(key, "c" * 64, 640, False, "cpu", FakeYOLO(fake["found"])))
    r = c.post("/library/vid-1/calibration/auto", json={"ms": 1000})
    assert r.status_code == 200, r.json()
    prop = r.json()["proposal"]
    assert prop["source"] == "auto" and 0.85 <= prop["confidence"] <= 0.9 and prop["net"] == []
    assert np.abs(np.float32(prop["corners"]) - np.float32([[0.2, 0.3], [0.8, 0.3], [0.95, 0.95], [0.05, 0.95]])).max() < 0.01
    assert c.get("/library/vid-1/calibration").json()["calibration"] is None  # only a proposal
    fake["found"] = False
    assert c.post("/library/vid-1/calibration/auto", json={"ms": 1000}).json()["error"]["code"] == "auto_failed"


class _FakeGameState:
    """VideoMAE stand-in: saque, juego, juego, sin juego — one per 1 s window, in order."""
    sha256, half, device = "e" * 64, False, "cpu"

    def __init__(self):
        self.calls, self.n = [], 0

    def classify(self, xs):
        self.calls.append(xs.shape)
        out = []
        for _ in range(len(xs)):
            st = ["service", "play", "play", "no-play"][min(3, self.n)]
            self.n += 1
            out.append({"state": st, "conf": 0.9, "probs": {"service": 0.05, "play": 0.05, "no-play": 0.05, st: 0.9}})
        return out


def test_analysis_with_models_that_find_things(lib, monkeypatch):
    """The synthetic video has a white ball crossing the top and two dark «players». Fake models find them with
    thresholds; on odd frames the full frame «misses» the ball so the ROI search has to recover it, and between
    40 % and 50 % of the clip nothing finds it (a gap the interpolation must not fill: it is longer than 12 frames).
    The person model also «sees» someone off the court (a referee): with the calibration, nobody follows them.
    The game state is classified per 1 s window, written next to the analysis, and your corrections survive a re-run."""
    import cv2
    from borregos_vision import gamestate
    from borregos_vision.pipeline import runtime
    from borregos_vision.pipeline.runtime import Loaded

    c, videos = lib
    p = c.app.state.paths
    fake_stack(p, ("balon", "jugadores", "estado"))
    calls = {"n": 0}

    def fake_load(p_, key, half=None):
        return Loaded(key, "0" * 64, 320, False, "cpu", None, {0: 0})

    def fake_predict(model, images, *, imgsz=None, conf=0.1, classes=None):
        out = []
        for img in images:
            boxes, confs, cls = [], [], []
            g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
            if model.version == "jugadores":
                cnts, _ = cv2.findContours(((g < 35) * 255).astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
                for ct in cnts:
                    x, y, w, h = cv2.boundingRect(ct)
                    if h > 30:
                        boxes.append([x, y, x + w, y + h]); confs.append(0.9); cls.append(1)
                boxes.append([0, 0, 10, 16]); confs.append(0.9); cls.append(1)  # off the court
            else:
                full = img.shape[1] >= 320
                idx = calls["n"] if full else calls["n"] - 1
                if full:
                    calls["n"] += 1
                top = g[: min(90, g.shape[0])]
                ys, xs = np.where(top > 230)
                if len(xs) and not 40 <= idx < 50 and not (full and idx % 2):
                    boxes.append([xs.min() - 1, ys.min() - 1, xs.max() + 1, ys.max() + 1]); confs.append(0.8); cls.append(0)
            keep = [i for i, k in enumerate(cls) if classes is None or k in classes]
            out.append((np.array([boxes[i] for i in keep], np.float32).reshape(-1, 4), np.array([confs[i] for i in keep], np.float32),
                        np.array([cls[i] for i in keep], int)))
        return out, {"preprocess": 0.0, "inference": 0.0, "postprocess": 0.0, "wall": 0.0}

    gs = _FakeGameState()
    monkeypatch.setattr(runtime, "load", fake_load)
    monkeypatch.setattr(runtime, "predict", fake_predict)
    monkeypatch.setattr(gamestate, "available", lambda: True)
    monkeypatch.setattr(gamestate, "load", lambda p_: gs)
    c.put("/library/vid-1/calibration", json={"corners": CORNERS})

    def analyze():
        j = wait_job(c, c.post("/library/vid-1/analyze", json={"label": "Sintético", "batch": 4}).json()["job"]["id"])
        assert j["status"] == "done", (j["error"], (p.logs / f"{j['id']}.error.txt").read_text()[-1500:] if j["error"] else "")
        return c.get("/library/vid-1/analysis").json()

    res = analyze()
    a = res["analysis"]
    s = a["stats"]
    assert s["frames"] == 100
    assert 75 <= s["ballDetectedPct"] <= 92  # everything except the hidden stretch (and the frames right after it)
    assert s["ballRoiRecovered"] >= 30 and a["timing"]["roiHits"] >= 30  # the odd frames, recovered in the crop
    assert s["gapCount"] == 0 or all(g["frames"] < 14 for g in s["gaps"]) or s["gaps"][0]["fromMs"] >= 1500
    assert s["avgPlayers"] == 2 and s["tracks"] == 2  # two players, two stable track ids: the referee is not followed
    assert s["offCourtDropped"] == 100
    fr = c.get("/library/vid-1/frames?start=0&end=4000").json()["frames"]
    b0 = next(f["b"] for f in fr if f["b"] and f["b"][5] == "det")
    assert 0 < b0[0] < 1 and 0 < b0[1] < 0.5
    pl = fr[0]["p"][0]
    assert len(pl) == 8 and pl[6] is not None  # court position from the calibration
    assert {f["b"][5] for f in fr if f["b"]} >= {"det", "roi"}
    # Game state: 4 windows of 1 s (25 frames each), 16 frames of 224×224 per window, the whole frame.
    assert [tuple(x) for x in gs.calls] == [(4, 16, 3, 224, 224)] and s["gameStateWindows"] == 4 and a["timing"]["gameStateMsPerWindow"] >= 0
    g = res["gameState"]
    assert [w["state"] for w in g["windows"]] == ["service", "play", "play", "no-play"] and g["model"]["sha256"] == "e" * 64
    assert [(x["state"], x["startMs"]) for x in g["segments"]] == [("service", 0), ("play", 1000), ("no-play", 3000)]
    assert [(r["startMs"], r["serviceMs"], r["flags"]) for r in g["rallies"]] == [(0, 0, [])] and 2900 <= g["rallies"][0]["endMs"] <= 3000
    assert a["models"]["estado"]["sha256"] == "e" * 64 and c.get("/library/analyses?ids=vid-1").json()["analyses"]["vid-1"]["gameState"]
    # Your correction: the third second was not play. Kept for retraining, applied at once, and kept on a re-run.
    r = c.put("/library/vid-1/gamestate/correction", json={"startMs": 2000, "endMs": 3000, "state": "no-play"})
    assert r.status_code == 200 and r.json()["gameState"]["corrected"] == 1
    assert c.put("/library/vid-1/gamestate/correction", json={"startMs": 2000, "endMs": 3000, "state": "volar"}).status_code == 400
    assert c.put("/library/vid-1/gamestate/correction", json={"startMs": 3000, "endMs": 2000, "state": "play"}).status_code == 400
    gs.calls.clear()
    gs.n = 0
    g = analyze()["gameState"]
    assert g["corrections"][0]["state"] == "no-play" and [x["state"] for x in g["segments"]] == ["service", "play", "no-play"]
    assert g["segments"][2]["startMs"] == 2000 and g["segments"][2]["byYou"]
    # Removing the correction (state null) gives the model's answer back.
    g = c.put("/library/vid-1/gamestate/correction", json={"startMs": 2000, "endMs": 3000, "state": None}).json()["gameState"]
    assert g["corrections"] == [] and g["segments"][2]["startMs"] == 3000
    assert c.get("/library/vid-1/gamestate").json()["labels"]["no-play"] == "Sin juego"
    assert c.delete("/library/vid-1/analysis").status_code == 200 and c.get("/library/vid-1/gamestate").json()["gameState"] is None


def test_ball_tracker_drops_a_static_false_positive():
    """A bright head in the stands at the same spot for over a second is not a ball in play."""
    bt = BallTracker(1280, 720, fps=30)
    states = []
    for i in range(60):
        bt.predicted()
        cands = [(1250, 300, 12, 12, 0.9, "det")]
        if i >= 40:
            cands.append((300 + 15 * (i - 40), 250, 12, 12, 0.6, "det"))  # the real ball appears, moving
        states.append(bt.update(cands))
    assert bt.static_drops >= 1
    assert all(s is None or s[0] < 1200 for s in states[35:])  # never back on the static spot
    assert states[-1] is not None and states[-1][0] < 700  # following the moving ball
