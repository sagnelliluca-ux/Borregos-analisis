"""Model families and registry migration, grouped split, engines, examples, contacts, pose prototypes, per-track
voting and the «acciones» job."""
import http.server
import json
import math
import shutil
import threading
import zipfile
from pathlib import Path

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

from borregos_vision import ACTION_CLASSES, dataset, gpu, live, models, roboflow
from borregos_vision.actions import contacts, detector, engines, examples, job as action_job, split
from borregos_vision.actions.pose import Prototypes, features, flipped
from borregos_vision.app import create_app
from borregos_vision.errors import VisionError
from borregos_vision.store import Paths, read_json, write_json

from conftest import wait_job

CORNERS = [[0.2, 0.3], [0.8, 0.3], [0.95, 0.95], [0.05, 0.95]]


# ───────────── Registry migration and families ─────────────

def _schema1(root: Path) -> Paths:
    """A data folder as the module left it before families existed."""
    p = Paths(root).ensure()
    for vid in ("v001", "v002"):
        d = p.versions / vid
        d.mkdir(parents=True)
        (d / "model.pt").write_bytes(b"weights " + vid.encode())
        write_json(d / "metadata.json", {"id": vid, "createdAt": "2026-11-01T00:00:00+00:00", "classes": ["ball", "player", "net"],
                                         "params": {"imgsz": 960}, "note": "mía"})
    write_json(p.active_file, {"versionId": "v002", "since": "2026-11-02T00:00:00+00:00"})
    return p


def test_registry_migration_backs_up_and_keeps_existing_versions(tmp_path):
    p = _schema1(tmp_path / "vision")
    before = [(v["id"], v["active"], v["note"]) for v in models.list_versions(p)]
    app = create_app(str(p.root), token=None)
    app.state.jobs.stop()
    reg = read_json(p.registry_file)
    assert reg["schemaVersion"] == 2 and reg["from"] == 1 and reg["backup"]
    backup = p.models / reg["backup"]
    assert read_json(backup / "active.json")["versionId"] == "v002"
    assert read_json(backup / "versiones" / "v001" / "metadata.json")["note"] == "mía"
    assert "family" not in read_json(backup / "versiones" / "v001" / "metadata.json")  # the copy is the old file
    # Same versions, same active one, same weights; now tagged with their family.
    assert [(v["id"], v["active"], v["note"]) for v in models.list_versions(p)] == before
    assert read_json(p.versions / "v001" / "metadata.json")["family"] == "deteccion"
    assert (p.versions / "v002" / "model.pt").read_bytes() == b"weights v002"
    from borregos_vision.pipeline import runtime
    assert runtime.resolve(p)[0] == "v002" and runtime.resolve(p)[2] == 960
    # Idempotent: a second start does not back up again.
    app = create_app(str(p.root), token=None)
    app.state.jobs.stop()
    assert len(list(p.backups.iterdir())) == 1
    # A fresh install gets the registry without a backup.
    p2 = Paths(tmp_path / "nuevo")
    create_app(str(p2.root), token=None).state.jobs.stop()
    assert read_json(p2.registry_file)["backup"] is None and not p2.backups.exists()


def test_families_have_their_own_versions_and_active(tmp_path):
    p = _schema1(tmp_path / "vision")
    models.migrate(p)
    w = tmp_path / "w.pt"
    w.write_bytes(b"acciones")
    v = models.register_version(p, w, {"note": ""}, "acciones")
    assert v["id"] == "v001" and v["family"] == "acciones" and v["classes"] == list(ACTION_CLASSES) and v["active"]
    assert models.active_id(p) == "v002" and models.active_id(p, "acciones") == "v001"
    assert [x["id"] for x in models.list_versions(p, "acciones")] == ["v001"]
    assert (p.models / "acciones" / "versiones" / "v001" / "model.pt").exists()
    with pytest.raises(VisionError):
        models.delete_version(p, "v001", "acciones")  # active
    with pytest.raises(VisionError):
        models.list_versions(p, "otra")


# ───────────── Grouped split ─────────────

def _frames_of_sources(folder: Path, names_for) -> list[Path]:
    """Three «videos» (different backgrounds), six near-identical frames each (a small dot moves)."""
    folder.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(3)
    out = []
    for s in range(3):
        base = rng.integers(0, 255, (24, 32, 3), dtype=np.uint8)
        base = cv2.resize(base, (320, 240), interpolation=cv2.INTER_NEAREST)
        for k in range(6):
            img = base.copy()
            cv2.circle(img, (40 + 30 * k, 120), 4, (255, 255, 255), -1)
            f = folder / names_for(s, k)
            cv2.imwrite(str(f), img)
            out.append(f)
    return out


def test_grouped_split_keeps_each_source_on_one_side(tmp_path):
    # Names that say nothing (hashes): grouped by similarity.
    files = _frames_of_sources(tmp_path / "a", lambda s, k: f"{(s * 7 + k * 13) % 97:03d}x{s}{k}_jpg.rf.{'ab' * 10}.jpg")
    names = [f"train__{f.name}" for f in files]
    gid, info = split.group(names, files)
    assert info["by"] == "similitud" and info["groups"] == 3
    for s in range(3):
        assert len({gid[s * 6 + k] for k in range(6)}) == 1
    sides = split.assign(names, gid, [{0}] * len(files), val_ratio=0.34)
    for s in range(3):
        assert len({sides[s * 6 + k] for k in range(6)}) == 1  # a source never straddles train and val
    assert "val" in sides and "train" in sides
    assert split.leakage([split.dhash(f) for f in files], sides) == 0
    # Informative names (video + frame number) group by origin too.
    files = _frames_of_sources(tmp_path / "b", lambda s, k: f"partido{s}_frame_{k:04d}_jpg.rf.{'cd' * 10}.jpg")
    gid, info = split.group([f"valid__{f.name}" for f in files], files)
    assert info["by"] == "origen + similitud" and info["groups"] == 3
    assert split.origin_key("train__partido3_frame_0123_jpg.rf.0123456789abcdef.jpg") == "partido3"


def _action_zip(path: Path, tmp: Path) -> Path:
    files = _frames_of_sources(tmp / "src", lambda s, k: f"s{s}_{k}.jpg")
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("data.yaml", "names: [block, defense, serve, set, spike]\nnc: 5\n")
        z.writestr("README.roboflow.txt", "Volleyball Actions\nLicense: CC BY 4.0\n")
        for i, f in enumerate(files):
            sp = "train" if i % 3 else "valid"  # the author's split mixes the sources: what must not be used
            z.write(f, f"{sp}/images/{f.name}")
            z.writestr(f"{sp}/labels/{f.stem}.txt", f"{i % 5} 0.5 0.5 0.2 0.4\n")
    return path


def test_action_dataset_is_its_own_family_split_by_groups(tmp_path):
    p = Paths(tmp_path / "vision").ensure()
    meta = roboflow.import_zip(p, _action_zip(tmp_path / "acc.zip", tmp_path), name="acciones", source={"kind": "zip"})
    assert meta["family"] == "acciones" and meta["license"] == "CC BY 4.0"
    assert meta["mapping"] == {"0": "block", "1": "defense", "2": "serve", "3": "set", "4": "spike"}
    assert meta["splitMode"] == "agrupada" and meta["split"]["groups"] == 3 and meta["split"]["leakage"] == 0
    assert meta["counts"]["train"] == 12 and meta["counts"]["val"] == 6  # one source of three, never more than 35 %
    assert sum(meta["counts"]["boxes"].values()) == 18
    st = dataset.build(p, "acc", include_own=True, datasets=[meta["id"]], family="acciones")
    assert st["family"] == "acciones" and st["sources"]["own"] == 0 and st["train"] + st["val"] == 18
    assert "spike" in (p.builds / "acc" / "data.yaml").read_text()
    with pytest.raises(VisionError):
        dataset.build(p, "mix", include_own=False, datasets=[meta["id"]])  # an action dataset in a detection training
    # Re-mapping keeps the same grouped split (cached), changing the family re-guesses the classes.
    again = roboflow.apply_mapping(p, meta["id"], meta["mapping"])
    assert again["counts"] == meta["counts"]
    det = roboflow.apply_mapping(p, meta["id"], {}, family="deteccion")
    assert det["family"] == "deteccion" and all(v is None for v in det["mapping"].values())


# ───────────── Training guards ─────────────

def test_action_training_needs_the_gpu_and_never_runs_during_live(tmp_path):
    app = create_app(str(tmp_path / "vision"), token=None)
    with TestClient(app) as c:
        p = app.state.paths
        meta = roboflow.import_zip(p, _action_zip(tmp_path / "acc.zip", tmp_path), name="acciones", source={"kind": "zip"})
        r = c.post("/train", json={"family": "acciones", "datasets": [meta["id"]], "epochs": 1})
        assert r.status_code == 400 and r.json()["error"]["code"] in ("no_gpu", "no_cuda")  # this machine has no NVIDIA GPU
        live.set_active(p, True, "prueba")
        r = c.post("/train", json={"size": "n", "epochs": 1})
        assert r.status_code == 409 and r.json()["error"]["code"] == "live_active"
        live.set_active(p, False)
        st = c.get("/status").json()
        fam = {f["key"]: f for f in st["families"]}
        assert fam["acciones"]["defaults"]["imgsz"] == 640 and fam["acciones"]["defaults"]["size"] == "s"
        assert st["registry"]["schemaVersion"] == 2 and st["live"] is False
    app.state.jobs.stop()


def test_gpu_check_reports_what_nvidia_smi_sees(monkeypatch):
    monkeypatch.setattr(gpu, "nvidia_smi", lambda: {"name": "NVIDIA GeForce RTX 4060 Laptop GPU", "driver": "581.57", "memUsedMb": 900,
                                                    "memTotalMb": 8188, "utilPct": 3})
    monkeypatch.setattr(gpu, "info", lambda: {"cuda": True, "device": "NVIDIA GeForce RTX 4060 Laptop GPU"})
    r = gpu.training_check()
    assert r["nvidiaSmi"]["memTotalMb"] == 8188 and r["torchCuda"] and r["device"] == "0"
    monkeypatch.setattr(gpu, "info", lambda: {"cuda": False})
    with pytest.raises(VisionError) as e:
        gpu.training_check()
    assert e.value.code == "no_cuda"


# ───────────── Engines ─────────────

class _Serve(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


@pytest.fixture()
def http_dir(tmp_path):
    root = tmp_path / "www"
    root.mkdir()
    handler = lambda *a, **k: _Serve(*a, directory=str(root), **k)  # noqa: E731
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield root, f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


def test_engine_download_checks_sha256_and_records_licence(tmp_path, http_dir, monkeypatch):
    root, url = http_dir
    (root / "vv.pt").write_bytes(b"not the audited file")
    p = Paths(tmp_path / "vision").ensure()
    monkeypatch.setitem(engines.ENGINES["vv-original"], "url", f"{url}/vv.pt")
    with pytest.raises(VisionError) as e:
        engines.download(p, "vv-original")
    assert e.value.code == "checksum" and not engines.path(p, "vv-original").exists()
    sha = models.sha256(root / "vv.pt")
    monkeypatch.setitem(engines.ENGINES["vv-original"], "sha256", sha)
    assert engines.download(p, "vv-original")["sha256"] == sha
    card = engines.card(p, "vv-original")
    assert card["present"] and card["sha256Found"] == sha and "CC BY-NC-ND 4.0" in card["license"]["name"]
    assert "AGPL-3.0" in card["license"]["name"] and card["source"]["commit"] == engines.VV_COMMIT
    assert engines.detector_keys(p) == ["vv-original"]


@pytest.mark.slow
def test_pose_download_must_be_a_17_point_pose_model(tmp_path, http_dir, monkeypatch):
    from ultralytics import YOLO
    root, url = http_dir
    YOLO("yolo11n-pose.yaml").save(str(root / "pose.pt"))
    YOLO("yolo11n.yaml").save(str(root / "det.pt"))
    p = Paths(tmp_path / "vision").ensure()
    monkeypatch.setitem(engines.ENGINES["pose"], "url", f"{url}/det.pt")
    with pytest.raises(VisionError) as e:
        engines.download(p, "pose")
    assert e.value.code == "bad_model" and not engines.pose_available(p)
    monkeypatch.setitem(engines.ENGINES["pose"], "url", f"{url}/pose.pt")
    r = engines.download(p, "pose")
    assert len(r["sha256"]) == 64 and engines.pose_available(p) and engines.card(p, "pose")["sha256Found"] == r["sha256"]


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


# ───────────── Pose prototypes ─────────────

def _pose(kind: str, mirror=False, noise=0.0, seed=0, legs=True):
    """17 COCO keypoints of a stylised player in a 100×200 crop (x, y normalised, conf)."""
    rng = np.random.default_rng(seed)
    sh_y, hip_y = 0.40, 0.65
    pts = {0: (0.5, 0.32), 1: (0.48, 0.31), 2: (0.52, 0.31), 3: (0.46, 0.32), 4: (0.54, 0.32), 5: (0.42, sh_y), 6: (0.58, sh_y),
           11: (0.44, hip_y), 12: (0.56, hip_y), 13: (0.44, 0.80), 14: (0.56, 0.80), 15: (0.44, 0.95), 16: (0.56, 0.95)}
    if kind == "set":      # both hands above the forehead
        pts.update({7: (0.38, 0.28), 8: (0.62, 0.28), 9: (0.45, 0.18), 10: (0.55, 0.18)})
    elif kind == "defense":  # arms together, low in front
        pts.update({7: (0.45, 0.52), 8: (0.55, 0.52), 9: (0.49, 0.62), 10: (0.51, 0.62)})
    elif kind == "spike":  # right arm high, left arm forward
        pts.update({7: (0.38, 0.42), 8: (0.64, 0.25), 9: (0.33, 0.47), 10: (0.68, 0.08)})
    elif kind == "block":  # both arms straight up
        pts.update({7: (0.42, 0.24), 8: (0.58, 0.24), 9: (0.42, 0.08), 10: (0.58, 0.08)})
    elif kind == "serve":  # left arm tossing up, right arm back
        pts.update({7: (0.38, 0.30), 8: (0.68, 0.36), 9: (0.36, 0.18), 10: (0.76, 0.30)})
    kp = []
    for i in range(17):
        x, y = pts[i]
        if mirror:
            x = 1 - x
        kp.append([x + rng.normal(0, noise), y + rng.normal(0, noise), 0.1 if (not legs and i >= 13) else 0.9])
    if mirror:  # mirroring the picture also swaps which keypoint is «left»
        flip = [0, 2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15]
        kp = [kp[j] for j in flip]
    return kp


def test_pose_prototypes_classify_mirror_and_reject_too_little_body():
    exs = [{"action": a, "keypoints": _pose(a, noise=0.01, seed=s), "crop": [0, 0, 100, 200]} for a in ACTION_CLASSES for s in range(5)]
    pr = Prototypes(exs)
    assert pr.counts == {a: 5 for a in ACTION_CLASSES}
    for a in ACTION_CLASSES:
        r = pr.classify(features(_pose(a, noise=0.015, seed=99), 100, 200))
        assert max(r["probs"], key=r["probs"].get) == a and r["similarity"] > 0.5
        r = pr.classify(features(_pose(a, mirror=True, seed=7), 100, 200))  # a left-handed player
        assert max(r["probs"], key=r["probs"].get) == a
        r = pr.classify(features(_pose(a, legs=False, seed=5), 100, 200))  # legs hidden behind the net
        assert max(r["probs"], key=r["probs"].get) == a
    kp = _pose("set")
    for k in kp[5:]:
        k[2] = 0.0  # only the head visible
    assert features(kp, 100, 200) is None and pr.classify(None) is None
    f = features(_pose("spike"), 100, 200)
    assert np.allclose(flipped(flipped(f))[0], f[0])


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
    rel = action_job.reliability(p, "combined", "vv-original", "lateral")
    assert rel["perClass"]["defense"] == 0.8 and rel["view"] == 0.85 and rel["source"] == "conocido"
    engines.save_eval(p, "vv-original", "mis-videos", {"perClass": {"defense": {"precision": 0.9, "recall": 0.9}, "set": {"precision": 0.2, "recall": 0.2}}})
    rel = action_job.reliability(p, "combined", "vv-original", "fondo")
    assert rel["source"] == "mis-videos" and rel["perClass"]["defense"] == 0.95 and rel["perClass"]["set"] == 0.6


# ───────────── Examples and the «acciones» job (with fake models) ─────────────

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
    wr.finish({"schemaVersion": 1, "videoId": vid, "status": "done", "model": {"version": "v009", "sha256": "0" * 64, "imgsz": 320},
               "video": {"width": w, "height": h, "fps": 25.0, "frames": len(frames)}, "finishedAt": "2026-12-08T00:00:00+00:00",
               "stats": {"ballDetectedPct": 100}, "timing": {"fps": 1}}, {7: [0, len(frames) - 1, len(frames)]})


def test_examples_counts_validation_and_crops(lib):
    c, videos = lib
    p = c.app.state.paths
    r = c.post("/library/vid-1/examples", json={"ms": 400, "box": [0.18, 0.55, 0.26, 0.9], "action": "set", "track": 3})
    assert r.status_code == 200, r.json()
    ex = r.json()["example"]
    assert ex["action"] == "set" and ex["track"] == 3 and not ex["validation"] and not ex["hasPose"]
    assert r.json()["posesJob"] is None  # no pose model yet
    crop = cv2.imread(str(p.examples_dir / f"{ex['id']}.jpg"))
    assert crop is not None and crop.shape[0] >= 64 and (p.examples_frames / ex["frameImage"]).exists()
    assert c.post("/library/vid-1/examples", json={"ms": 400, "box": [0.1, 0.1, 0.2, 0.2], "action": "volley"}).status_code == 400
    c.post("/library/vid-2/examples", json={"ms": 800, "box": [0.6, 0.5, 0.7, 0.85], "action": "set"})
    c.put("/library/vid-2/validation", json={"reserved": True})
    lst = c.get("/library/examples?ids=vid-1,vid-2").json()
    assert {e["videoId"] for e in lst["examples"]} == {"vid-1", "vid-2"}
    assert [e["videoId"] for e in c.get("/library/examples?ids=vid-2").json()["examples"]] == ["vid-2"]
    cnt = lst["counts"]
    assert cnt["perAction"]["set"] == {"label": "Colocación", "prototypes": 1, "withPose": 0, "validation": 1}
    assert cnt["validationVideos"] == ["vid-2"] and cnt["validationFrames"] == 1 and not cnt["readyForPose"]
    assert c.patch(f"/library/vid-1/examples/{ex['id']}", json={"action": "spike"}).json()["example"]["label"] == "Ataque"
    assert c.get(f"/library/vid-1/examples/{ex['id']}/image").status_code == 200
    assert c.get(f"/library/vid-2/examples/{ex['id']}/image").status_code == 404  # not that video's example
    assert c.delete(f"/library/vid-2/examples/{ex['id']}").status_code == 404
    assert c.delete(f"/library/vid-1/examples/{ex['id']}").status_code == 200
    assert not (p.examples_dir / f"{ex['id']}.jpg").exists() and not (p.examples_frames / ex["frameImage"]).exists()
    st = c.get("/actions/status").json()
    assert {e["key"] for e in st["engines"]} == {"vv-original", "va-actions", "pose"} and st["defaultDetector"] is None
    assert [x["key"] for x in st["classes"]] == list(ACTION_CLASSES)


def test_actions_job_needs_an_analysis_and_writes_a_chain_with_reviews(lib, monkeypatch):
    c, videos = lib
    p = c.app.state.paths
    r = c.post("/library/vid-1/actions", json={"engine": "detector"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "not_analyzed"
    frames = _ball_frames(fps=25, seconds=4.0, hit_at=1.0)
    for f in frames:  # the synthetic analysis is at 320×192
        f["p"] = [[7, 0.15, 0.4, 0.3, 0.95, 0.9, 4.5, 13.0]]
    _fake_analysis(videos, "vid-1", frames)
    r = c.post("/library/vid-1/actions", json={"engine": "detector"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "no_model"  # no detector downloaded or trained
    assert c.post("/library/vid-1/actions", json={"engine": "magia"}).status_code == 400

    # A fake detector: player 7 «spikes» between 0.8 s and 1.2 s.
    class FakeLoaded:
        sha256 = "f" * 64
        imgsz = 320
    monkeypatch.setattr(engines, "resolve_detector", lambda p_, key: {"key": key, "label": "Falso", "path": Path("x"), "sha256": "f" * 64, "imgsz": 320})
    monkeypatch.setattr(engines, "load_detector", lambda p_, key: FakeLoaded())
    fms = {f["f"]: f["ms"] for f in frames}

    def fake_run_frames_multi(loadeds, path, wanted, players_of, conf=0.25, **kw):
        out = {}
        for fi in wanted:
            dets = []
            if 800 <= fms.get(fi, 0) <= 1200:
                dets = detector.tie([(ACTION_CLASSES.index("spike"), 0.8, [0.16, 0.41, 0.29, 0.94])], players_of(fi))
            out[fi] = dets
        return {k: dict(out) for k in loadeds}
    monkeypatch.setattr(detector, "run_frames_multi", fake_run_frames_multi)
    c.put("/library/vid-1/calibration", json={"corners": CORNERS})
    j = wait_job(c, c.post("/library/vid-1/actions", json={"engine": "detector", "detector": "vv-original"}).json()["job"]["id"])
    assert j["status"] == "done", (j["error"], (p.logs / f"{j['id']}.error.txt").read_text()[-2000:] if j["error"] else "")
    ch = c.get("/library/vid-1/actions").json()["chain"]
    assert ch["schemaVersion"] == 1 and ch["engine"]["mode"] == "detector" and ch["view"] == "fondo"
    cand = [x for x in ch["candidates"] if x["kind"] == "detector"]
    assert len(cand) == 1 and cand[0]["track"] == 7 and cand[0]["side"] == "near" and 800 <= cand[0]["ms"] <= 1200
    assert cand[0]["scores"]["spike"] == pytest.approx(cand[0]["raw"]["spike"], abs=1e-3)  # back camera, no weak class
    # Combined: the contact at 1.0 s triggers, the detector confirms, there is no pose model.
    j = wait_job(c, c.post("/library/vid-1/actions", json={"engine": "combined", "detector": "vv-original"}).json()["job"]["id"])
    assert j["status"] == "done", j["error"]
    ch = c.get("/library/vid-1/actions").json()["chain"]
    hit = [x for x in ch["candidates"] if x["kind"] == "contacto"]
    assert len(hit) == 1 and abs(hit[0]["ms"] - 1000) <= 80 and hit[0]["track"] == 7
    assert hit[0]["det"]["spike"] == pytest.approx(0.8) and "sin pose" in hit[0]["flags"] and "sin pose" in ch["flags"]
    assert hit[0]["scores"]["spike"] == pytest.approx(0.8 * action_job.SINGLE, abs=1e-3)
    # Reviews: one click, kept when the engine runs again.
    assert c.put("/library/vid-1/actions/review", json={"id": hit[0]["id"], "decision": "block"}).json()["reviews"][hit[0]["id"]]["decision"] == "block"
    assert c.put("/library/vid-1/actions/review", json={"id": hit[0]["id"], "decision": "volar"}).status_code == 400
    wait_job(c, c.post("/library/vid-1/actions", json={"engine": "combined", "detector": "vv-original"}).json()["job"]["id"])
    ch2 = c.get("/library/vid-1/actions").json()["chain"]
    hit2 = [x for x in ch2["candidates"] if x["kind"] == "contacto"][0]
    assert ch2["reviews"][hit2["id"]]["decision"] == "block" and ch2["reviews"][hit2["id"]]["carried"]
    # The pose engine refuses without a pose model and examples.
    j = wait_job(c, c.post("/library/vid-1/actions", json={"engine": "pose"}).json()["job"]["id"])
    assert j["status"] == "error" and j["error"]["code"] == "few_examples"
    assert c.delete("/library/vid-1/actions").status_code == 200 and c.get("/library/vid-1/actions").json()["chain"] is None


@pytest.mark.slow
def test_action_training_registers_its_own_family_and_scores_on_your_videos(lib, monkeypatch, tmp_path):
    """A real (tiny, CPU) training of the family «acciones»: the GPU check is faked because this machine has none.
    The version lands in models/acciones, the detection active version is untouched, and the result carries the
    evaluation on the validation video you reserved — the metric that counts."""
    from borregos_vision import train
    c, videos = lib
    p = c.app.state.paths
    fake = {"nvidiaSmi": {"name": "GPU de prueba", "driver": "0", "memUsedMb": 1, "memTotalMb": 8188, "utilPct": 0}, "torchCuda": True, "device": "cpu"}
    monkeypatch.setattr(gpu, "training_check", lambda: fake)
    meta = roboflow.import_zip(p, _action_zip(tmp_path / "acc.zip", tmp_path), name="acciones", source={"kind": "zip"})
    # Your validation video: two players labelled in one frame.
    c.post("/library/vid-2/examples", json={"ms": 800, "box": [0.18, 0.55, 0.26, 0.9], "action": "set"})
    c.post("/library/vid-2/examples", json={"ms": 800, "box": [0.68, 0.52, 0.76, 0.86], "action": "block"})
    c.put("/library/vid-2/validation", json={"reserved": True})
    r = c.post("/train", json={"family": "acciones", "datasets": [meta["id"]], "size": "n", "base": "scratch", "epochs": 1, "imgsz": 160,
                               "batch": 4, "workers": 0, "patience": 0})
    assert r.status_code == 200 and r.json()["gpuCheck"]["nvidiaSmi"]["memTotalMb"] == 8188
    j = wait_job(c, r.json()["job"]["id"])
    assert j["status"] == "done", (j["error"], train.log_tail(p, j["id"], 40))
    assert j["result"]["family"] == "acciones" and j["progress"]["gpuCheck"]["torchCuda"] is True
    assert j["progress"]["firstEpochS"] > 0 and j["progress"]["estimatedTotalS"] >= j["progress"]["firstEpochS"] * 0.99
    mv = j["result"]["misVideos"]
    assert mv["frames"] == 1 and mv["boxes"]["set"] == 1 and mv["boxes"]["block"] == 1 and set(mv["perClass"]) == set(ACTION_CLASSES)
    v = models.list_versions(p, "acciones")[0]
    assert v["id"] == "v001" and v["active"] and v["evals"]["mis-videos"]["frames"] == 1 and v["firstEpochS"] > 0
    assert models.list_versions(p) == []  # nothing in the detection family
    st = c.get("/actions/status").json()
    assert st["defaultDetector"] == "acciones:v001" and st["own"][0]["evals"]["mis-videos"]["frames"] == 1
    # «Evaluar en mis videos» runs it again as a job.
    e = wait_job(c, c.post("/actions/evaluate", json={"engines": ["acciones:v001"]}).json()["job"]["id"])
    assert e["status"] == "done" and e["result"]["set"]["frames"] == 1 and "acciones:v001" in e["result"]["results"]
