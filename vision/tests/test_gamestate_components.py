"""Game state: what VideoMAE sees (the whole frame, never the central crop; 1 s whatever the fps), how its windows
become segments and rallies (with your corrections), and the optional components that install transformers / dill
without touching any package you already have."""
from __future__ import annotations

import json
import os
import stat
import sys
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient

from borregos_vision import components
from borregos_vision.app import create_app
from borregos_vision.errors import VisionError
from borregos_vision.gamestate import preprocess, segments
from borregos_vision.store import Paths

from conftest import wait_job


# ───────────── What the model sees ─────────────

def _side_camera_frame(w=1280, h=720) -> np.ndarray:
    """A side camera: the serving zone of the left team is a bright strip at the left edge of the picture."""
    img = np.full((h, w, 3), 40, np.uint8)
    img[300:420, 0:38] = 255  # the server, 3 % of the width from the edge
    return img


def test_the_whole_frame_reaches_the_model_serve_zone_at_the_edge_included():
    img = _side_camera_frame()
    x = preprocess.prepare([img] * 30)
    assert x.shape == (16, 3, 224, 224) and x.dtype == np.float32
    white = (1.0 - preprocess.MEAN[0]) / preprocess.STD[0]
    left = x[0, 0, 90:150, 0:5]  # first frame, red channel, the leftmost columns at the server's height
    assert left.max() == pytest.approx(white, abs=0.05)
    # The standard Hugging Face preprocessing (shortest side → 224, central 224×224) would have cut it off.
    x0, _, x1, _ = preprocess.hf_center_crop_box(1280, 720)
    assert x0 > 38 and x1 < 1280 - 38
    cropped = img[:, x0:x1]
    assert cropped.max() < 255
    # Nothing else is lost either: the right edge is there too.
    img2 = np.full((720, 1280, 3), 40, np.uint8)
    img2[300:420, -38:] = 255
    assert preprocess.prepare([img2])[0, 0, 90:150, -5:].max() == pytest.approx(white, abs=0.05)


def test_the_window_is_one_second_at_any_frame_rate():
    for fps in (25, 30, 50, 60):
        n = preprocess.window_frames(fps)
        idx = preprocess.sample_indices(n)
        assert n == round(fps) and len(idx) == 16 and idx == sorted(idx)
        assert idx[0] / fps == pytest.approx(0.03, abs=0.03) and idx[-1] / fps == pytest.approx(0.97, abs=0.03)
    assert preprocess.sample_indices(8) == [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7]  # short window: repeats
    with pytest.raises(ValueError):
        preprocess.prepare([])


# ───────────── Windows → segments → rallies ─────────────

def _w(states, confs=None):
    confs = confs or [0.95] * len(states)
    return [{"startMs": i * 1000, "endMs": (i + 1) * 1000, "state": s, "conf": c} for i, (s, c) in enumerate(zip(states, confs))]


def test_segments_and_rallies_from_windows():
    ws = _w(["no-play", "service", "play", "play", "play", "no-play", "no-play", "service", "play", "no-play"])
    g = segments.summarize(ws)
    assert [(x["state"], x["startMs"], x["endMs"]) for x in g["segments"]] == [
        ("no-play", 0, 1000), ("service", 1000, 2000), ("play", 2000, 5000), ("no-play", 5000, 7000),
        ("service", 7000, 8000), ("play", 8000, 9000), ("no-play", 9000, 10000)]
    assert [(r["startMs"], r["endMs"], r["serviceMs"]) for r in g["rallies"]] == [(1000, 5000, 1000), (7000, 9000, 7000)]
    assert g["share"] == {"service": 20.0, "play": 40.0, "no-play": 40.0}
    assert segments.state_at(g["segments"], 4999) == "play" and segments.state_at(g["segments"], 5000) == "no-play"
    assert segments.state_at(g["segments"], 99_000) is None


def test_smoothing_keeps_sure_windows_and_short_serves():
    # One unsure «no-play» inside play is noise; a sure one is not; a «service» of 0.6 between no-play stays.
    g = segments.summarize(_w(["play", "no-play", "play"], [0.9, 0.6, 0.9]))
    assert [x["state"] for x in g["segments"]] == ["play"] and g["smoothed"] == 1
    g = segments.summarize(_w(["play", "no-play", "play"], [0.9, 0.9, 0.9]))
    assert [x["state"] for x in g["segments"]] == ["play", "no-play", "play"]
    g = segments.summarize(_w(["no-play", "service", "no-play"], [0.9, 0.6, 0.9]))
    assert [x["state"] for x in g["segments"]] == ["no-play", "service", "no-play"]
    # Play after no-play without a serve seen: a rally all the same, flagged.
    g = segments.summarize(_w(["no-play", "play", "play", "no-play"]))
    assert g["rallies"][0]["serviceMs"] is None and g["rallies"][0]["flags"] == ["sin saque visto"]


def test_your_corrections_win_and_are_never_smoothed():
    ws = _w(["service", "play", "play", "play"])
    g = segments.summarize(ws, [{"startMs": 1000, "endMs": 2000, "state": "no-play"}])
    assert [x["state"] for x in g["segments"]] == ["service", "no-play", "play"] and g["corrected"] == 1 and g["smoothed"] == 0
    assert g["segments"][1]["byYou"] and len(g["rallies"]) == 2
    # A correction covers a window only if it overlaps at least half of it.
    g = segments.summarize(ws, [{"startMs": 1600, "endMs": 2000, "state": "no-play"}])
    assert g["corrected"] == 0


# ───────────── The optional component ─────────────

FAKE_UV = r'''
import json, os, sys
state_file = os.environ["FAKE_UV_STATE"]
st = json.load(open(state_file))
args = sys.argv[1:]
assert args[0] == "pip", args
cmd, rest = args[1], args[2:]
pkgs = [a for a in rest if not a.startswith("--") and a != rest[rest.index("--python") + 1]]
def save():
    json.dump(st, open(state_file, "w"))
if cmd == "freeze":
    print("\n".join(f"{n}=={v}" for n, v in sorted(st["installed"].items())))
elif cmd == "install" and "--dry-run" in rest:
    print("Resolved 30 packages in 0.1s", file=sys.stderr)
    print("\n".join(st["plan"]), file=sys.stderr)
elif cmd == "install":
    if any("==" in p and not p.startswith("transformers") for p in pkgs):  # a rollback: exact versions
        for p in pkgs:
            n, v = p.split("==")
            st["installed"][n] = v
    else:
        for line in st["plan"]:
            sign, spec = line.split()
            n, v = spec.split("==")
            if sign == "+":
                st["installed"][n] = v
        st["installed"].update(st.get("surprise", {}))
    save()
elif cmd == "uninstall":
    for n in pkgs:
        st["installed"].pop(n, None)
    save()
'''


class Ctx:
    params: dict = {}

    def progress(self, f, m=""):
        pass

    def cancelled(self):
        return False


@pytest.fixture()
def fake_uv(tmp_path, monkeypatch):
    script = tmp_path / "fake_uv.py"
    script.write_text(FAKE_UV)
    exe = tmp_path / "uv"
    exe.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{script}" "$@"\n')
    exe.chmod(exe.stat().st_mode | stat.S_IEXEC)
    state = tmp_path / "state.json"
    monkeypatch.setenv("VISION_UV", str(exe))
    monkeypatch.setenv("FAKE_UV_STATE", str(state))

    def set_state(**kw):
        state.write_text(json.dumps({"installed": {"numpy": "2.5.5", "torch": "2.9.1", "ultralytics": "8.4.230"}, "plan": [], **kw}))
        return lambda: json.loads(state.read_text())
    return set_state


NEW = [" + transformers==5.27.0", " + tokenizers==0.23.3", " + huggingface-hub==2.6.0"]


def test_component_installs_only_new_packages_backs_up_and_can_be_removed(tmp_path, fake_uv):
    read = fake_uv(plan=NEW)
    p = Paths(tmp_path / "vision").ensure()
    r = components.install(Ctx(), p, "estado-de-juego")
    assert r["count"] == 3 and set(r["added"]) == {"transformers", "tokenizers", "huggingface-hub"} and r["unchanged"] == 3
    assert read()["installed"]["torch"] == "2.9.1" and read()["installed"]["transformers"] == "5.27.0"
    backup = Path(r["backup"])
    assert backup.read_text().split() == ["numpy==2.5.5", "torch==2.9.1", "ultralytics==8.4.230"]
    assert "pip uninstall" in r["revertCommand"] and "transformers" in r["revertCommand"] and "torch" not in r["revertCommand"]
    rec = components.status(p)[0]["record"]
    assert rec["revertCommand"] == r["revertCommand"]
    out = components.remove(Ctx(), p, "estado-de-juego")
    assert out["removed"] == 3 and out["sameAsBackup"] is True
    assert read()["installed"] == {"numpy": "2.5.5", "torch": "2.9.1", "ultralytics": "8.4.230"}
    with pytest.raises(VisionError) as e:
        components.remove(Ctx(), p, "estado-de-juego")
    assert e.value.code == "not_installed"


def test_component_refuses_to_change_a_version_you_have(tmp_path, fake_uv):
    read = fake_uv(plan=[*NEW, " - numpy==2.5.5", " + numpy==2.6.0"])
    p = Paths(tmp_path / "vision").ensure()
    with pytest.raises(VisionError) as e:
        components.install(Ctx(), p, "estado-de-juego")
    assert e.value.code == "would_change" and "numpy 2.5.5 → 2.6.0" in e.value.message and "No se instaló nada" in e.value.hint
    assert read()["installed"] == {"numpy": "2.5.5", "torch": "2.9.1", "ultralytics": "8.4.230"}
    assert list((p.components / "respaldos").glob("*antes-de-estado-de-juego.txt"))  # the copy was taken first


def test_an_unexpected_change_during_the_install_is_undone(tmp_path, fake_uv):
    read = fake_uv(plan=NEW, surprise={"numpy": "1.26.4"})
    p = Paths(tmp_path / "vision").ensure()
    with pytest.raises(VisionError) as e:
        components.install(Ctx(), p, "estado-de-juego")
    assert e.value.code == "install_failed" and "numpy" in e.value.message
    assert read()["installed"] == {"numpy": "2.5.5", "torch": "2.9.1", "ultralytics": "8.4.230"}
    assert components.status(p)[0]["record"] is None


def test_plan_parser_reads_uv_output():
    out = "Resolved 33 packages\nWould install 2 packages\n + transformers==5.27.0\n - tqdm==4.66.0\n + tqdm==4.70.1\n ~ regex==2026.12.8\n"
    pl = components.plan(out)
    assert pl["add"] == {"transformers": "5.27.0", "tqdm": "4.70.1"} and pl["remove"] == {"tqdm": "4.66.0"} and pl["reinstall"] == {"regex": "2026.12.8"}


def test_component_routes(tmp_path, fake_uv):
    fake_uv(plan=NEW)
    app = create_app(str(tmp_path / "vision"), token="t")
    with TestClient(app, headers={"x-vision-token": "t"}) as c:
        st = c.get("/components").json()
        comp = st["components"][0]
        assert comp["key"] == "estado-de-juego" and comp["packages"] == ["transformers==5.27.0"] and comp["expected"]["count"] == 19
        assert c.post("/components/nada/install").status_code == 400
        assert c.post("/components/estado-de-juego/romper").status_code == 400
        j = wait_job(c, c.post("/components/estado-de-juego/install").json()["job"]["id"])
        assert j["status"] == "done", j["error"]
        assert c.get("/components").json()["components"][0]["record"]["count"] == 3
        j = wait_job(c, c.post("/components/estado-de-juego/remove").json()["job"]["id"])
        assert j["status"] == "done" and j["result"]["sameAsBackup"] is True
    app.state.jobs.stop()


def test_videomae_goes_to_the_gpu_with_a_torch_device_name(tmp_path, monkeypatch):
    """On a PC with an NVIDIA GPU, YOLO takes the GPU as "0" but PyTorch needs "cuda:0" («Invalid device string: '0'»
    broke every analysis with the game-state model on such PCs)."""
    import transformers
    from conftest import fake_stack
    from borregos_vision import gamestate, gpu
    from borregos_vision.store import Paths

    monkeypatch.setattr(gpu, "info", lambda: {"cuda": True})
    monkeypatch.setattr(gpu, "ensure_free", lambda *a, **k: None)
    assert gpu.device() == "0" and gpu.torch_device() == "cuda:0"
    p = Paths(tmp_path / "vision")
    fake_stack(p, ("estado",))
    moved = []

    class Net:
        config = type("C", (), {"id2label": {0: "service", 1: "play", 2: "no-play"}})()
        def eval(self): return self
        def to(self, dev): moved.append(dev); return self

    monkeypatch.setattr(gamestate, "available", lambda: True)
    monkeypatch.setattr(transformers.VideoMAEForVideoClassification, "from_pretrained", classmethod(lambda cls, *a, **k: Net()))
    gamestate._CACHE.clear()
    m = gamestate.load(p)
    assert moved == ["cuda:0"] and m.device == "cuda:0" and m.half
    gamestate._CACHE.clear()
