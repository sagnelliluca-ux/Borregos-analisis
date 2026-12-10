"""«Jugadores»: the jersey number voted per track (never from one reading), shirt colours split by hue, your
confirmations per track (conflicts, colour → team, rejections), continuation suggestions, and identities that follow
the players to a new analysis."""
import shutil

import numpy as np
import pytest
from fastapi.testclient import TestClient

from borregos_vision import components
from borregos_vision.app import create_app
from borregos_vision.pipeline import results
from borregos_vision.players import numbers

from conftest import fake_stack, wait_job


def test_the_number_is_a_vote_never_one_reading():
    r = lambda n, c: {"number": n, "conf": c}
    assert numbers.vote([r("1", 0.99)]) is None                        # a «14» far away reads «1», sure of itself
    assert numbers.vote([r("12", 0.8), r("72", 0.8)]) is None          # split: no proposal
    v = numbers.vote([r("16", 0.9), r("16", 0.8), r("46", 0.3)])
    assert v["number"] == "16" and v["reads"] == 2 and v["of"] == 3 and v["others"] == [{"number": "46", "reads": 1, "weight": 0.3}]
    assert 0.6 < v["share"] < 1 and v["conf"] == pytest.approx(v["share"] * 0.85, abs=1e-3)
    assert numbers.vote([]) is None


def test_shirt_colours_split_by_hue_and_an_odd_shirt_cannot_take_a_group():
    rng = np.random.default_rng(0)
    blue = np.array([80, 135, 113]) + rng.normal(0, 2, (10, 3))
    red = np.array([66, 157, 142]) + rng.normal(0, 2, (10, 3))
    grey = np.array([[165, 127, 136]])                                 # a referee
    pts = np.vstack([blue, red, grey])
    lab, centres = numbers.kmeans2(pts, np.ones(len(pts)))
    assert len(set(lab[:10])) == 1 and len(set(lab[10:20])) == 1 and lab[0] != lab[10]
    assert numbers._dist(pts[20], centres[lab[20]]) > 3 * np.median(numbers._dist(pts[:10], centres[lab[0]]))
    img = np.zeros((192, 320, 3), np.uint8)
    crop = numbers.torso_crop(img, [0.1, 0.2, 0.3, 0.9])
    assert crop is not None and crop.shape[0] >= numbers.CROP_H and numbers.torso_crop(img, [0.1, 0.1, 0.11, 0.12]) is None


@pytest.fixture()
def lib(tmp_path, video):
    videos = tmp_path / "videos"
    videos.mkdir()
    shutil.copy(video, videos / "vid-1.bin")
    app = create_app(str(tmp_path / "vision"), token="t", videos_dir=str(videos))
    with TestClient(app, headers={"x-vision-token": "t"}) as c:
        yield c, videos
    app.state.jobs.stop()


def _analysis(videos, finished="2026-12-10T00:00:00+00:00", shift=0):
    """Three tracks on the synthetic video: 7 (0–1.6 s) and 9 (2.0–3.9 s, where 7 ended: the same player picked up
    again), and 8 elsewhere the whole time. `shift` renumbers them (a new analysis)."""
    vdir = results.vision_dir(videos, "vid-1")
    wr = results.Writer(vdir)
    n = 0
    for i in range(100):
        ms = i * 40
        p = [[8 + shift, 0.66, 0.5, 0.78, 0.88, 0.9, None, None]]
        if ms <= 1600:
            p.append([7 + shift, 0.18, 0.55, 0.26, 0.9, 0.9, None, None])
        elif ms >= 2000:
            p.append([9 + shift, 0.19, 0.55, 0.27, 0.9, 0.9, None, None])
        wr.add(i, ms, None, p)
        n += 1
    wr.finish({"schemaVersion": 1, "videoId": "vid-1", "status": "done", "model": {"version": "volleyball_analytics", "sha256": "0" * 64, "imgsz": 1024},
               "video": {"width": 320, "height": 192, "fps": 25.0, "frames": n}, "finishedAt": finished,
               "stats": {"ballDetectedPct": 0}, "timing": {"fps": 1}}, {7 + shift: [0, 40, 41], 8 + shift: [0, 99, 100], 9 + shift: [50, 99, 50]})
    return vdir


class FakeReader:
    sha = "f" * 64

    def read(self, crop):
        return [("7", 0.9)] if crop.mean() < 120 else []   # the dark «players» of the synthetic video


def test_numbers_job_identities_suggestions_and_carry_over(lib, monkeypatch):
    c, videos = lib
    p = c.app.state.paths
    r = c.post("/library/vid-1/numbers")
    assert r.status_code == 409 and r.json()["error"]["code"] == "not_analyzed"
    vdir = _analysis(videos)
    assert c.post("/library/vid-1/numbers").json()["error"]["code"] == "no_model"
    fake_stack(p, ("numeros",))
    monkeypatch.setattr(components, "installed", lambda k: None)
    assert c.post("/library/vid-1/numbers").json()["error"]["code"] == "needs_component"
    monkeypatch.setattr(components, "installed", lambda k: "1.7.2")
    monkeypatch.setattr(numbers, "Reader", lambda p_: FakeReader())
    j = wait_job(c, c.post("/library/vid-1/numbers").json()["job"]["id"])
    assert j["status"] == "done", j["error"]
    pl = c.get("/library/vid-1/players").json()
    t = pl["numbers"]["tracks"]
    assert set(t) == {"7", "8", "9"} and t["7"]["proposal"]["number"] == "7" and t["7"]["samples"] <= numbers.SAMPLES
    assert t["7"]["readings"][0]["crop"] and c.get(f"/library/vid-1/players/crops/{t['7']['readings'][0]['crop']}").status_code == 200
    assert c.get("/library/vid-1/players/crops/..%2Fx.jpg").status_code in (400, 404)
    assert pl["reader"] == {"model": True, "component": True} and not pl["stale"] and pl["spans"]["9"]["startMs"] == 2000
    # Your confirmation: track 7 is player p-7 (#7) of the home team.
    rec = c.put("/library/vid-1/players/tracks/7", json={"playerId": "p-7", "number": "7", "team": "H", "how": "lectura"}).json()["identities"]
    assert rec["identities"]["7"]["how"] == "lectura" and rec["identities"]["7"]["anchor"]["ms"] == 800
    # The same player on another track at the same time is a conflict.
    r = c.put("/library/vid-1/players/tracks/8", json={"playerId": "p-7", "number": "7", "team": "H"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "conflict"
    assert c.put("/library/vid-1/players/tracks/8", json={"playerId": "p-8", "number": "123", "team": "H"}).status_code == 400
    # Track 9 starts 0.4 s after 7 ended, where it ended: suggested as the same player (never assigned).
    sug = c.get("/library/vid-1/players").json()["suggestions"]
    assert sug[0]["track"] == "9" and sug[0]["like"] == "7" and sug[0]["playerId"] == "p-7" and sug[0]["reason"] == "continuación"
    assert "9" not in c.get("/library/vid-1/players").json()["identities"]["identities"]
    # «No» on the suggestion: track 9 is not the player of track 7 — the suggestion goes, no number is rejected.
    rec = c.delete("/library/vid-1/players/tracks/9?notLike=7").json()["identities"]
    assert rec["notLike"] == {"9": ["7"]} and rec["rejected"] == {}
    assert c.get("/library/vid-1/players").json()["suggestions"] == []
    # «No es el 7» on a reading is kept per track.
    assert c.delete("/library/vid-1/players/tracks/9?reject=7").json()["identities"]["rejected"] == {"9": ["7"]}
    assert c.delete("/library/vid-1/players/tracks/9?notLike=x").status_code == 400
    # A colour is a team; the other colour is the other team.
    g = c.put("/library/vid-1/players/groups/0", json={"team": "A"}).json()["identities"]["groupTeams"]
    assert g == {"0": "A"}
    g = c.put("/library/vid-1/players/groups/1", json={"team": "A"}).json()["identities"]["groupTeams"]
    assert g == {"1": "A", "0": "H"}
    # A new analysis renumbers the tracks: the identity follows the player by its anchor box.
    _analysis(videos, finished="2026-12-10T01:00:00+00:00", shift=100)
    pl = c.get("/library/vid-1/players").json()
    assert pl["stale"] and pl["identities"]["identities"]["107"]["playerId"] == "p-7" and pl["identities"]["carried"] == {**pl["identities"]["carried"], "kept": 1, "lost": 0}
    assert c.delete("/library/vid-1/analysis").status_code == 200 and not (vdir / "numeros.json").exists() and not (vdir / "numeros").exists()
