"""Your reviews → the confidence from which an action is right 9 times out of 10 (actions/calibration.py)."""
import json

from borregos_vision.actions import calibration, chain


def test_threshold_is_the_lowest_confidence_with_90_percent_right():
    # Serve: from 0.6 up all right (12 of 12), below 0.6 half wrong.
    items = [{"cls": "serve", "conf": c, "ok": True} for c in (0.95, 0.9, 0.88, 0.85, 0.8, 0.78, 0.75, 0.72, 0.7, 0.66, 0.63, 0.6)]
    items += [{"cls": "serve", "conf": 0.55, "ok": False}, {"cls": "serve", "conf": 0.5, "ok": True}, {"cls": "serve", "conf": 0.45, "ok": False},
              {"cls": "serve", "conf": 0.4, "ok": False}]
    # Set: only 4 reviews — not enough to measure.
    items += [{"cls": "set", "conf": 0.9, "ok": True}] * 4
    # Spike: often wrong even when confident — never reaches 90 %.
    items += [{"cls": "spike", "conf": 0.9 - i * 0.02, "ok": i % 3 != 0} for i in range(15)]
    r = calibration.compute(items)
    s = r["perClass"]["serve"]
    # 0.5 still gives 13 of 14 right (93 %); 0.45 would be 13 of 15 (87 %).
    assert s["threshold"] == 0.5 and s["above"] == 14 and s["precisionAbove"] >= 0.9 and s["reviews"] == 16
    assert r["perClass"]["set"]["threshold"] is None and r["perClass"]["set"]["missing"] == 6
    assert r["perClass"]["spike"]["threshold"] is None and r["perClass"]["spike"]["precision"] < 0.9
    assert r["thresholds"] == {"serve": 0.5} and r["target"] == 0.9


def test_reviews_keep_the_prediction_and_feed_the_calibration(tmp_path):
    videos = tmp_path / "videos"
    vdir = videos / "v1.vision"
    vdir.mkdir(parents=True)
    cands = [{"id": f"c{i}", "ms": i * 1000, "track": i} for i in range(12)]
    (vdir / "chain.json").write_text(json.dumps({"schemaVersion": 1, "candidates": cands, "reviews": {}}), encoding="utf-8")
    for i in range(11):
        chain.review(vdir, f"c{i}", "confirm", {"cls": "set", "conf": 0.7 + i * 0.01})
    chain.review(vdir, "c11", "spike", {"cls": "set", "conf": 0.65})          # corrected: the prediction was wrong
    rv = chain.read(vdir)["reviews"]
    assert rv["c0"]["pred"] == {"cls": "set", "conf": 0.7} and rv["c11"]["decision"] == "spike"
    chain.review(vdir, "c0", "confirm")                                        # a second review keeps the first prediction
    assert chain.read(vdir)["reviews"]["c0"]["pred"]["conf"] == 0.7
    chain.review(vdir, "c1", "confirm", {"cls": "nope", "conf": 2})            # a bad prediction is not kept
    assert "pred" in chain.read(vdir)["reviews"]["c1"]                         # (the earlier good one stays)
    r = calibration.current(videos)
    s = r["perClass"]["set"]
    # 11 of 12 right (92 %): the threshold goes down to the wrong one at 0.65 and still keeps 90 %.
    assert s["reviews"] == 12 and s["right"] == 11 and s["threshold"] == 0.65 and s["above"] == 12
