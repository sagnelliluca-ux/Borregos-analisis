"""Frames, labels, imported datasets and the train/val build (no model involved)."""
import http.server
import json
import threading
import zipfile
from pathlib import Path

import cv2
import numpy as np
import pytest

from borregos_vision import dataset, frames, labels, roboflow
from borregos_vision.errors import VisionError, friendly
from borregos_vision.store import Paths


def test_extract_every_and_scene(data_dir, video):
    p = Paths(data_dir).ensure()
    v = frames.add_video(p, video, "Partido", link=True)
    assert v["width"] == 320 and v["height"] == 192 and v["durationMs"] == 4000
    r = frames.extract(p, v["id"], mode="every", every=25, max_frames=100)
    assert r["added"] == 4  # 100 frames, one every 25
    fs = frames.list_frames(p, video_id=v["id"])
    assert [f["ms"] for f in fs] == sorted(f["ms"] for f in fs)
    assert all((p.own_images / f"{f['id']}.jpg").exists() and (p.own_thumbs / f"{f['id']}.jpg").exists() for f in fs)
    # Same positions again: nothing duplicated.
    assert frames.extract(p, v["id"], mode="every", every=25)["added"] == 0
    # Scene mode keeps the first frame and the colour cut halfway through, not the near-identical frames.
    frames.delete_frames(p, [f["id"] for f in fs])
    r = frames.extract(p, v["id"], mode="scene", threshold=10, min_gap_ms=200)  # the cut changes the grey level by ~15
    assert r["added"] == 2


def test_extract_cancel(data_dir, video):
    p = Paths(data_dir).ensure()
    v = frames.add_video(p, video, "Partido", link=True)
    r = frames.extract(p, v["id"], every=1, cancelled=lambda: True)
    assert r["added"] == 0 and r["cancelled"]


def test_upload_moves_and_delete(data_dir, video, tmp_path):
    p = Paths(data_dir).ensure()
    copy = tmp_path / "subido.mp4"
    copy.write_bytes(video.read_bytes())
    v = frames.add_video(p, copy, "Subido", link=False)
    assert not copy.exists() and Path(v["path"]).parent == p.videos
    frames.extract(p, v["id"], every=50)
    frames.delete_video(p, v["id"], delete_frames=True)
    assert not Path(v["path"]).exists() and frames.list_frames(p) == []


def test_unreadable_video(data_dir, tmp_path):
    p = Paths(data_dir).ensure()
    bad = tmp_path / "x.mp4"
    bad.write_bytes(b"not a video")
    with pytest.raises(VisionError):
        frames.add_video(p, bad, "x", link=True)


def test_labels_roundtrip_and_status(data_dir, video):
    p = Paths(data_dir).ensure()
    v = frames.add_video(p, video, "P", link=True)
    frames.extract(p, v["id"], every=50)
    fid = frames.list_frames(p)[0]["id"]
    boxes = [{"c": 0, "x": 0.1, "y": 0.2, "w": 0.05, "h": 0.08}, {"c": 1, "x": 0.9, "y": 0.5, "w": 0.3, "h": 0.6},
             {"c": 2, "x": 0.5, "y": 0.5, "w": 0.0, "h": 0.1}]  # zero width: dropped
    f = labels.set_labels(p, fid, boxes, status="reviewed")
    assert f["status"] == "reviewed" and f["boxes"] == 2
    got = labels.get_labels(p, fid)
    assert got[0] == pytest.approx({"c": 0, "x": 0.1, "y": 0.2, "w": 0.05, "h": 0.08}, abs=1e-5)
    assert got[1]["w"] == pytest.approx(0.1, abs=1e-5)  # clipped at the right edge
    line = (p.own_labels / f"{fid}.txt").read_text().splitlines()[0].split()
    assert line[0] == "0" and float(line[1]) == pytest.approx(0.125)
    with pytest.raises(VisionError):
        labels.set_labels(p, fid, [{"c": 7, "x": 0, "y": 0, "w": 1, "h": 1}], status="reviewed")
    labels.set_labels(p, fid, [], status="reviewed")
    assert (p.own_labels / f"{fid}.txt").read_text() == ""  # reviewed, nothing in it: a background image
    assert labels.summary(p)["reviewed"] == 1


def _make_rf_zip(path: Path, names=("volleyball", "person", "referee")):
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("data.yaml", "names: " + json.dumps(list(names)) + "\nnc: 3\n")
        img = cv2.imencode(".jpg", np.zeros((64, 64, 3), np.uint8))[1].tobytes()
        for split, n in (("train", 3), ("valid", 1), ("test", 1)):
            for i in range(n):
                z.writestr(f"{split}/images/{split}{i}.jpg", img)
                z.writestr(f"{split}/labels/{split}{i}.txt", "0 0.5 0.5 0.1 0.1\n1 0.3 0.3 0.2 0.4\n2 0.7 0.7 0.1 0.3\n")
        # A polygon line (segmentation export) becomes its bounding box.
        z.writestr("train/labels/train0.txt", "0 0.4 0.4 0.6 0.4 0.6 0.6 0.4 0.6\n")
    return path


def test_roboflow_ref_parsing():
    assert roboflow.parse_ref("rallyclips/volleyball-tracking-iyfk4/3") == ("rallyclips", "volleyball-tracking-iyfk4", 3)
    assert roboflow.parse_ref("https://universe.roboflow.com/rallyclips/volleyball-tracking-iyfk4/dataset/3") == ("rallyclips", "volleyball-tracking-iyfk4", 3)
    with pytest.raises(VisionError):
        roboflow.parse_ref("https://universe.roboflow.com/rallyclips/volleyball-tracking-iyfk4")


def test_import_zip_mapping_and_build(data_dir, tmp_path, video):
    p = Paths(data_dir).ensure()
    meta = roboflow.import_zip(p, _make_rf_zip(tmp_path / "rf.zip"), name="rf", source={"kind": "zip"})
    assert meta["names"] == ["volleyball", "person", "referee"]
    assert meta["mapping"] == {"0": "ball", "1": "player", "2": None} and meta["family"] == "deteccion"
    # New imports are split by groups (never at random). Five identical pictures are one group: the last one is held
    # out and the card says the validation is not reliable.
    assert meta["splitMode"] == "agrupada" and meta["split"]["groups"] == 1 and meta["split"]["singleGroup"] is True
    assert meta["counts"]["train"] == 4 and meta["counts"]["val"] == 1
    # The author's split is still available.
    meta = roboflow.apply_mapping(p, meta["id"], meta["mapping"], split_mode="autor")
    assert meta["counts"]["train"] == 3 and meta["counts"]["val"] == 2 and meta["split"] is None
    assert meta["counts"]["boxes"] == {"ball": 5, "player": 4, "net": 0} and meta["counts"]["dropped"] == 4
    poly = (p.imported / meta["id"] / "yolo" / "train" / "labels" / "train__train0.txt").read_text().split()
    assert poly == ["0", "0.500000", "0.500000", "0.200000", "0.200000"]
    # Re-map: referee → player.
    meta = roboflow.apply_mapping(p, meta["id"], {"0": "ball", "1": "player", "2": "player"})
    assert meta["counts"]["boxes"]["player"] == 8 and meta["counts"]["dropped"] == 0
    # Build: imported only.
    st = dataset.build(p, "b1", include_own=False, datasets=[meta["id"]])
    assert st["train"] == 3 and st["val"] == 2
    data = (p.builds / "b1" / "data.yaml").read_text()
    assert "train.txt" in data and "ball" in data
    # Own frames: two videos' worth of reviewed frames, split by 30 s blocks.
    v = frames.add_video(p, video, "P", link=True)
    frames.extract(p, v["id"], every=10)
    for f in frames.list_frames(p):
        labels.set_labels(p, f["id"], [{"c": 0, "x": 0.4, "y": 0.2, "w": 0.04, "h": 0.06}], status="reviewed")
    st = dataset.build(p, "b2", include_own=True, datasets=[])
    assert st["train"] >= 1 and st["val"] >= 1 and st["train"] + st["val"] == 10
    with pytest.raises(VisionError):
        dataset.build(p, "b3", include_own=False, datasets=[])


def test_split_never_empties_train(data_dir, video):
    """A short clip is one 30 s block: whatever the video id or seed, both sides get frames."""
    p = Paths(data_dir).ensure()
    for _ in range(6):  # new video ids → different hash buckets
        v = frames.add_video(p, video, "P", link=True)
        frames.extract(p, v["id"], every=10)
        for f in frames.list_frames(p, video_id=v["id"]):
            labels.set_labels(p, f["id"], [], status="reviewed")
        for seed in range(5):
            st = dataset.build(p, f"s{v['id']}{seed}", seed=seed)
            assert st["train"] >= 1 and st["val"] >= 1
        frames.delete_video(p, v["id"], delete_frames=True)
    # Many blocks (two long videos): split by block, both sides filled.
    p2 = Paths(data_dir / "b").ensure()
    import json
    idx = {}
    for vid in ("va", "vb"):
        for k in range(12):
            fid = f"{vid}_{k * 31000:09d}"
            (p2.own_images / f"{fid}.jpg").write_bytes(b"x")
            idx[fid] = {"id": fid, "videoId": vid, "ms": k * 31000, "status": "reviewed"}
    (p2.frames_index).write_text(json.dumps(idx))
    st = dataset.build(p2, "many", seed=1)
    assert st["train"] + st["val"] == 24 and 2 <= st["val"] <= 12


def test_roboflow_download_against_fake_api(data_dir, tmp_path, monkeypatch):
    p = Paths(data_dir).ensure()
    z = _make_rf_zip(tmp_path / "served.zip")
    calls = {"n": 0}

    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            if self.path.startswith("/file.zip"):
                body = z.read_bytes()
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if "api_key=bad" in self.path:
                self.send_response(401)
                self.end_headers()
                return
            calls["n"] += 1
            body = {"progress": 0.5} if calls["n"] == 1 else {"export": {"link": f"http://127.0.0.1:{srv.server_port}/file.zip"}}
            data = json.dumps(body).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(data)

    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    monkeypatch.setattr(roboflow, "API", f"http://127.0.0.1:{srv.server_port}")
    monkeypatch.setattr(roboflow.time, "sleep", lambda s: None)
    out = tmp_path / "dl.zip"
    src = roboflow.download("rallyclips/volleyball-tracking-iyfk4/3", "good", out)
    assert out.exists() and src["project"] == "volleyball-tracking-iyfk4" and calls["n"] == 2
    with pytest.raises(VisionError) as e:
        roboflow.download("a/b/1", "bad", tmp_path / "x.zip")
    assert e.value.code == "roboflow_auth"
    with pytest.raises(VisionError):
        roboflow.download("a/b/1", "", tmp_path / "x.zip")
    srv.shutdown()


def test_friendly_errors():
    assert friendly("RuntimeError: CUDA out of memory. Tried to allocate 2.00 GiB")["code"] == "gpu_oom"
    assert "lote" in friendly("torch.OutOfMemoryError: CUDA out of memory")["hint"]
    assert friendly("AssertionError: Torch not compiled with CUDA enabled")["code"] == "no_cuda"
    assert friendly("something\nValueError: bad thing")["message"] == "ValueError: bad thing"
