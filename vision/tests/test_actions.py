"""The action model (volleyball_analytics' detector, stack «acciones»): ball contacts, per-track voting, the
reliability of each action, your validation labels, and the «acciones» job with the game state as the gate."""
import shutil
from pathlib import Path

import cv2
import pytest
from fastapi.testclient import TestClient

from borregos_vision import ACTION_CLASSES
from borregos_vision.actions import contacts, detector, engines, job as action_job
from borregos_vision.app import create_app
from borregos_vision.store import Paths, write_json

from conftest import CORNERS, fake_stack, wait_job


# ───────────── Contacts ─────────────

def _ball_frames(fps=30, seconds=2.0, hit_at=1.0, player=True):
    """A ball falling on a parabola that is hit upwards at `hit_at` (image coordinates, 1280×720)."""
    out = []
    n = int(fps * seconds)
    for i in range(n):
        t = i / fps
        if t < hit_at:
            x, y = 300 + 250 * t, 200 + 80 * t + 0.5 * 240 * t * t
        else:
            t0 = hit_at
            x0, y0 = 300 + 250 * t0, 200 + 80 * t0 + 0.5 * 240 * t0 * t0
            dt = t - t0
            x, y = x0 + 150 * dt, y0 - 420 * dt + 0.5 * 240 * dt * dt
        b = [x / 1280, y / 720, 0.01, 0.018, 0.9, "det"]
        prow = [[7, (x - 40) / 1280, (y + 10) / 720, (x + 40) / 1280, (y + 190) / 720, 0.9, 4.5, 13.0]] if player else []
        out.append({"f": i, "ms": round(1000 * t), "b": b, "p": prow})
    return out


def test_contacts_find_the_hit_not_the_gravity():
    frames = _ball_frames()
    found = contacts.find(frames, 30, 1280, 720)
    assert len(found) == 1 and abs(found[0]["ms"] - 1000) <= 70
    a = contacts.attribute(found[0], frames[found[0]["frame"]]["p"])
    assert a["track"] == 7 and a["trackConf"] > 0.5 and a["side"] == "near"
    # A ball flying freely (no hit) gives nothing.
    assert contacts.find(_ball_frames(hit_at=9.0), 30, 1280, 720) == []
    # A hit with nobody near is kept as «sin jugador» by the job (no track).
    f2 = _ball_frames(player=False)
    c2 = contacts.find(f2, 30, 1280, 720)
    assert len(c2) == 1 and contacts.attribute(c2[0], f2[c2[0]["frame"]]["p"])["track"] is None
    # Rallies: a long stretch without the ball starts a new one.
    cs = [{"id": "a", "ms": 1000}, {"id": "b", "ms": 2500}, {"id": "c", "ms": 9000}]
    fr = [{"ms": m, "b": [0, 0, 0, 0, 1, "det"]} for m in range(0, 3000, 33)] + [{"ms": m, "b": [0, 0, 0, 0, 1, "det"]} for m in range(8500, 9500, 33)]
    assert [r["ids"] for r in contacts.rallies(fr, cs)] == [["a", "b"], ["c"]]


# ───────────── Per-track voting ─────────────

def test_detector_votes_per_track_not_per_picture():
    by_frame, ms = {}, {}
    for k in range(10):
        fi = k * 3
        ms[fi] = fi * 33
        dets = [{"cls": "spike", "conf": 0.6 + 0.02 * k, "box": [0.4, 0.2, 0.5, 0.6], "track": 1, "courtY": 12.0}] if k < 4 else []
        if k == 5:
            dets.append({"cls": "block", "conf": 0.9, "box": [0.4, 0.1, 0.5, 0.5], "track": 2, "courtY": 6.0})
        dets.append({"cls": "set", "conf": 0.95, "box": [0.1, 0.1, 0.2, 0.4], "track": None, "courtY": None})
        by_frame[fi] = dets
    ev = detector.vote_tracks(by_frame, ms, sample_fps=10)
    assert len(ev) == 1 and ev[0]["track"] == 1 and ev[0]["det"]["spike"] > 0.6 and ev[0]["frame"] == 9  # its best box
    s = detector.window_scores(by_frame, [0, 3, 6], 1, None)
    assert s["spike"] > 0.6 and s["set"] == 0.0
    assert detector.window_scores(by_frame, [0], 9, [0.15, 0.2])["set"] == pytest.approx(0.95 * 0.8, abs=1e-3)  # contains the ball


def test_view_and_reliability(tmp_path):
    assert action_job.view_of({"corners": CORNERS}) == "fondo"
    assert action_job.view_of({"corners": [[0.1, 0.4], [0.1, 0.7], [0.9, 0.75], [0.9, 0.35]]}) == "lateral"
    assert action_job.view_of(None) == "desconocida"
    p = Paths(tmp_path / "v").ensure()
    # Not validated on your videos yet: ×0.8 on every action, and defence (only «receive») is weak on top.
    rel = action_job.reliability(p, "combined", ["acciones"], "lateral")
    assert rel["perClass"]["defense"] == pytest.approx(0.64) and rel["perClass"]["set"] == pytest.approx(0.8)
    assert rel["view"] == 0.85 and rel["source"] == "conocido" and rel["unvalidated"] == 0.8 and rel["unvalidatedEngines"] == ["acciones"]
    # Once measured on your validation videos, your numbers replace the defaults (F1 → 0.5..1).
    engines.save_eval(p, "acciones", "mis-videos", {"perClass": {"defense": {"precision": 0.9, "recall": 0.9}, "set": {"precision": 0.2, "recall": 0.2}}})
    rel = action_job.reliability(p, "combined", ["acciones"], "fondo")
    assert rel["source"] == "mis-videos" and rel["perClass"]["defense"] == 0.95 and rel["perClass"]["set"] == 0.6 and rel["unvalidated"] == 1.0


# ───────────── Your validation labels and the «acciones» job (with a fake model) ─────────────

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


def _fake_analysis(videos: Path, vid: str, frames: list[dict], w=320, h=192):
    from borregos_vision.pipeline import results
    vdir = results.vision_dir(videos, vid)
    wr = results.Writer(vdir)
    for f in frames:
        wr.add(f["f"], f["ms"], f["b"], f["p"])
    wr.finish({"schemaVersion": 1, "videoId": vid, "status": "done", "model": {"version": "volleyball_analytics", "sha256": "0" * 64, "imgsz": 1024},
               "video": {"width": w, "height": h, "fps": 25.0, "frames": len(frames)}, "finishedAt": "2026-12-08T00:00:00+00:00",
               "stats": {"ballDetectedPct": 100}, "timing": {"fps": 1}}, {7: [0, len(frames) - 1, len(frames)]})
    return vdir


def _game_state(vdir: Path, states: list[str], conf: float = 0.95):
    """gamestate.json with one 1 s window per state."""
    write_json(vdir / "gamestate.json", {"schemaVersion": 1, "model": {"sha256": "e" * 64}, "windowS": 1.0, "framesPerWindow": 16,
                                          "windows": [{"startMs": i * 1000, "endMs": (i + 1) * 1000, "state": s, "conf": conf}
                                                      for i, s in enumerate(states)], "corrections": []})


def test_examples_only_on_reserved_videos_with_counts_and_crops(lib):
    c, videos = lib
    p = c.app.state.paths
    r = c.post("/library/vid-1/examples", json={"ms": 400, "box": [0.18, 0.55, 0.26, 0.9], "action": "set", "track": 3})
    assert r.status_code == 400 and r.json()["error"]["code"] == "not_validation"  # your labels are the validation: reserve first
    c.put("/library/vid-1/validation", json={"reserved": True})
    r = c.post("/library/vid-1/examples", json={"ms": 400, "box": [0.18, 0.55, 0.26, 0.9], "action": "set", "track": 3})
    assert r.status_code == 200, r.json()
    ex = r.json()["example"]
    assert ex["action"] == "set" and ex["track"] == 3 and ex["validation"]
    crop = cv2.imread(str(p.examples_dir / f"{ex['id']}.jpg"))
    assert crop is not None and crop.shape[0] >= 64 and (p.examples_frames / ex["frameImage"]).exists()
    assert c.post("/library/vid-1/examples", json={"ms": 400, "box": [0.1, 0.1, 0.2, 0.2], "action": "volley"}).status_code == 400
    c.put("/library/vid-2/validation", json={"reserved": True})
    c.post("/library/vid-2/examples", json={"ms": 800, "box": [0.6, 0.5, 0.7, 0.85], "action": "set"})
    lst = c.get("/library/examples?ids=vid-1,vid-2").json()
    assert {e["videoId"] for e in lst["examples"]} == {"vid-1", "vid-2"}
    assert [e["videoId"] for e in c.get("/library/examples?ids=vid-2").json()["examples"]] == ["vid-2"]
    cnt = lst["counts"]
    assert cnt["perAction"]["set"] == {"label": "Colocación", "validation": 2}
    assert cnt["validationVideos"] == ["vid-1", "vid-2"] and cnt["validationFrames"] == 2
    c.put("/library/vid-2/validation", json={"reserved": False})  # labels on a video no longer reserved don't count
    assert c.get("/library/examples?ids=vid-1").json()["counts"]["perAction"]["set"]["validation"] == 1
    assert c.patch(f"/library/vid-1/examples/{ex['id']}", json={"action": "spike"}).json()["example"]["label"] == "Ataque"
    assert c.get(f"/library/vid-1/examples/{ex['id']}/image").status_code == 200
    assert c.get(f"/library/vid-2/examples/{ex['id']}/image").status_code == 404  # not that video's example
    assert c.delete(f"/library/vid-2/examples/{ex['id']}").status_code == 404
    assert c.delete(f"/library/vid-1/examples/{ex['id']}").status_code == 200
    assert not (p.examples_dir / f"{ex['id']}.jpg").exists()
    st = c.get("/actions/status").json()
    assert st["model"]["key"] == "acciones" and not st["available"] and [x["key"] for x in st["classes"]] == list(ACTION_CLASSES)
    assert c.post("/actions/evaluate").json()["error"]["code"] == "no_model"


def test_actions_job_with_the_game_state_as_the_gate(lib, monkeypatch):
    c, videos = lib
    p = c.app.state.paths
    r = c.post("/library/vid-1/actions", json={"engine": "detector"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "not_analyzed"
    frames = _ball_frames(fps=25, seconds=4.0, hit_at=1.0)
    for f in frames:  # the synthetic analysis is at 320×192
        f["p"] = [[7, 0.15, 0.4, 0.3, 0.95, 0.9, 4.5, 13.0]]
    vdir = _fake_analysis(videos, "vid-1", frames)
    r = c.post("/library/vid-1/actions", json={"engine": "detector"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "no_model"  # the action model is not downloaded
    assert c.post("/library/vid-1/actions", json={"engine": "pose"}).status_code == 400  # only «combined» and «detector» exist

    # A fake action model: player 7 «spikes» between 0.8 s and 1.2 s.
    fake_stack(p, ("acciones",))
    monkeypatch.setattr(engines, "load_detector", lambda p_, key="acciones": object())
    fms = {f["f"]: f["ms"] for f in frames}
    seen: dict[str, list[int]] = {}

    def fake_run_frames_multi(loadeds, path, wanted, players_of, conf=0.25, **kw):
        seen["wanted"] = list(wanted)
        out = {}
        for fi in wanted:
            dets = []
            if 800 <= fms.get(fi, 0) <= 1200:
                dets = detector.tie([(ACTION_CLASSES.index("spike"), 0.8, [0.16, 0.41, 0.29, 0.94])], players_of(fi))
            out[fi] = dets
        return {k: dict(out) for k in loadeds}
    monkeypatch.setattr(detector, "run_frames_multi", fake_run_frames_multi)
    c.put("/library/vid-1/calibration", json={"corners": CORNERS})

    def run(engine: str) -> dict:
        j = wait_job(c, c.post("/library/vid-1/actions", json={"engine": engine}).json()["job"]["id"])
        assert j["status"] == "done", (j["error"], (p.logs / f"{j['id']}.error.txt").read_text()[-2000:] if j["error"] else "")
        return c.get("/library/vid-1/actions").json()["chain"]

    ch = run("detector")
    assert ch["schemaVersion"] == 1 and ch["engine"]["mode"] == "detector" and ch["view"] == "fondo"
    assert ch["engine"]["detector"]["key"] == "acciones" and ch["engine"]["digCovered"] is False and ch["engine"]["gameState"] is None
    cand = [x for x in ch["candidates"] if x["kind"] == "detector"]
    assert len(cand) == 1 and cand[0]["track"] == 7 and cand[0]["side"] == "near" and 800 <= cand[0]["ms"] <= 1200
    assert cand[0]["scores"]["spike"] == pytest.approx(0.8 * 0.8, abs=1e-3)  # ×0.8 until validated on your videos

    # Combined, no game state yet: the contact at 1.0 s triggers, the model names it; the run says what is missing.
    ch = run("combined")
    hit = [x for x in ch["candidates"] if x["kind"] == "contacto"]
    assert len(hit) == 1 and abs(hit[0]["ms"] - 1000) <= 80 and hit[0]["track"] == 7
    assert hit[0]["det"]["spike"] == pytest.approx(0.8) and hit[0]["scores"]["spike"] == pytest.approx(0.8 * 0.8 * action_job.SINGLE, abs=1e-3)
    assert hit[0]["digBy"] == [] and hit[0]["opinions"][0]["class"] == "spike"
    assert {"defensa sin cubrir", "sin estado de juego", "VolleyballAnalytics: sin validar en tus videos (cuenta ×0.8)"} <= set(ch["flags"])
    assert ch["outOfPlay"] == [] and len(ch["rallies"]) == 1
    # Reviews: one click, kept when the engine runs again.
    assert c.put("/library/vid-1/actions/review", json={"id": hit[0]["id"], "decision": "block"}).json()["reviews"][hit[0]["id"]]["decision"] == "block"
    assert c.put("/library/vid-1/actions/review", json={"id": hit[0]["id"], "decision": "volar"}).status_code == 400
    ch2 = run("combined")
    hit2 = [x for x in ch2["candidates"] if x["kind"] == "contacto"][0]
    assert ch2["reviews"][hit2["id"]]["decision"] == "block" and ch2["reviews"][hit2["id"]]["carried"]

    # The game state says «sin juego» at the contact: it is shown, flagged and kept out of every rally.
    _game_state(vdir, ["no-play", "no-play", "play", "play"])
    ch = run("combined")
    hit = [x for x in ch["candidates"] if x["kind"] == "contacto"][0]
    assert "fuera de juego" in hit["flags"] and ch["outOfPlay"] == [hit["id"]] and ch["stats"]["outOfPlay"] == 1
    assert all(hit["id"] not in r["ids"] for r in ch["rallies"]) and "sin estado de juego" not in ch["flags"]
    assert ch["engine"]["gameState"] == {"sha256": "e" * 64, "rallies": 1}
    assert all(fms[fi] >= 2000 or abs(fms[fi] - 1000) <= 600 for fi in seen["wanted"])  # the sweep only looks at play

    # Saque → juego → sin juego: the rally is the game state's, and the contact belongs to it.
    _game_state(vdir, ["service", "play", "play", "no-play"])
    ch = run("combined")
    hit = [x for x in ch["candidates"] if x["kind"] == "contacto"][0]
    assert ch["outOfPlay"] == [] and "fuera de juego" not in hit["flags"]
    assert [(r["startMs"], r["endMs"], r["serviceMs"]) for r in ch["rallies"]] == [(0, 3000, 0)] and hit["id"] in ch["rallies"][0]["ids"]
    # Your correction of the game state moves the gate too.
    assert c.put("/library/vid-1/gamestate/correction", json={"startMs": 0, "endMs": 2000, "state": "no-play"}).status_code == 200
    ch = run("combined")
    assert ch["outOfPlay"] == [[x for x in ch["candidates"] if x["kind"] == "contacto"][0]["id"]]
    assert c.delete("/library/vid-1/actions").status_code == 200 and c.get("/library/vid-1/actions").json()["chain"] is None


def test_acceptance_record_batches_backups_and_undo_order(lib):
    """Phase C: the record of what was accepted into the match — the backup of the match log before each batch,
    the operation ids written, rallies skipped, and «Deshacer lote» only for the latest batch still in the match."""
    c, videos = lib
    assert c.get("/library/vid-1/acceptance").json()["acceptance"] is None
    rec = c.put("/library/vid-1/acceptance/setup", json={"matchId": "m-1", "nearTeam": "H"}).json()["acceptance"]
    assert rec["lot"] == {"enabled": False, "threshold": 0.8} and rec["nearTeam"] == "H"  # batches are off by default
    assert c.put("/library/vid-1/acceptance/setup", json={"nearTeam": "X"}).status_code == 400
    assert c.put("/library/vid-1/acceptance/setup", json={"lot": {"enabled": True, "threshold": 0.1}}).status_code == 400
    assert c.put("/library/vid-1/acceptance/setup", json={"lot": {"enabled": True, "threshold": 0.85}}).json()["acceptance"]["lot"] == {"enabled": True, "threshold": 0.85}
    ops_before = [{"id": "o1", "payload": {"type": "set.start"}}, {"id": "o2", "payload": {"type": "point", "side": "H"}}]
    b1 = {"id": "b-1", "kind": "rally", "matchId": "m-1", "rallies": [{"startMs": 500, "endMs": 6000}], "before": {"score": {"H": 1, "A": 0}}, "backup": {"ops": ops_before}}
    rec = c.post("/library/vid-1/acceptance/batches", json=b1).json()["acceptance"]
    assert rec["batches"][0]["state"] == "escribiendo" and rec["batches"][0]["backupOps"] == 2
    assert c.post("/library/vid-1/acceptance/batches", json={**b1, "id": "b-2"}).json()["error"]["code"] == "busy"  # one at a time
    assert c.post("/library/vid-1/acceptance/batches", json={**b1, "id": "b-3", "matchId": "m-2"}).status_code == 400  # another match
    assert c.post("/library/vid-1/acceptance/batches", json={**b1, "id": "b-4", "backup": {}}).status_code == 400  # no backup, no batch
    rec = c.patch("/library/vid-1/acceptance/batches/b-1", json={"state": "hecho", "opIds": ["op-a", "op-b"], "after": {"score": {"H": 1, "A": 1}}}).json()["acceptance"]
    assert rec["batches"][0]["opIds"] == ["op-a", "op-b"] and rec["batches"][0]["state"] == "hecho"
    backup = c.get("/library/vid-1/acceptance/batches/b-1/backup")
    assert backup.status_code == 200 and backup.json()["ops"] == ops_before and "respaldo-antes-del-lote" in backup.headers["content-disposition"]
    c.post("/library/vid-1/acceptance/batches", json={**b1, "id": "b-5", "kind": "lote", "threshold": 0.85, "rallies": [{"startMs": 9500, "endMs": 15000}]})
    c.patch("/library/vid-1/acceptance/batches/b-5", json={"state": "hecho", "opIds": ["op-c"]})
    r = c.patch("/library/vid-1/acceptance/batches/b-1", json={"state": "deshecho", "undoOpIds": ["v-1"]})
    assert r.status_code == 409 and r.json()["error"]["code"] == "not_last"  # the log is replayed in order: latest first
    rec = c.patch("/library/vid-1/acceptance/batches/b-5", json={"state": "deshecho", "undoOpIds": ["v-2"]}).json()["acceptance"]
    assert rec["batches"][1]["state"] == "deshecho" and rec["batches"][1]["undoOpIds"] == ["v-2"] and rec["batches"][1]["undoneAt"]
    assert c.patch("/library/vid-1/acceptance/batches/b-1", json={"state": "deshecho", "undoOpIds": ["v-1"]}).status_code == 200
    rec = c.put("/library/vid-1/acceptance/skips", json={"startMs": 19500, "endMs": 25000}).json()["acceptance"]
    assert [s["startMs"] for s in rec["skipped"]] == [19500]
    assert c.put("/library/vid-1/acceptance/skips", json={"startMs": 19500, "endMs": 25000, "skipped": False}).json()["acceptance"]["skipped"] == []
    assert c.get("/library/vid-1/acceptance/batches/zz/backup").status_code == 404
    assert c.get("/library/..%2Fx/acceptance").status_code in (400, 404)
