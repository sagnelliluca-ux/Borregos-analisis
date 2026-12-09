"""volleyball_analytics as one more engine: only the useful file leaves the ZIP (HTTP ranges, Drive's warning page,
quota refusal), manual import, a version of the family «Acciones» that is not activated by itself, class translation
(receive → defense, ball never an action), evaluation in the model's own classes, and the extended combined engine
(several detectors, disagreement, digs nobody can tell, strong actions without a ball contact)."""
from __future__ import annotations

import http.server
import io
import random
import re
import shutil
import threading
import zipfile
import zlib
from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient

from borregos_vision import ACTION_CLASSES, models
from borregos_vision.actions import detector, engines, examples, validation
from borregos_vision.actions import job as action_job
from borregos_vision.app import create_app
from borregos_vision.errors import VisionError
from borregos_vision.remote_zip import extract_member, fetch_member
from borregos_vision.store import Paths

from conftest import wait_job
from test_actions import CORNERS, _ball_frames, _fake_analysis

MEMBER = "action_detection/6_class/1/weights/best.pt"


class RangeServer:
    """A tiny web server for one ZIP: honours Range, can answer like Google Drive (warning page) or refuse (quota)."""

    def __init__(self, data: bytes):
        self.data = data
        self.mode = "file"      # file | warning | quota | no-range
        self.requests: list[str | None] = []
        srv = self

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                rng = self.headers.get("Range")
                srv.requests.append(rng)
                if srv.mode == "quota" or (srv.mode == "warning" and "confirm=t" not in self.path):
                    page = ("<html><title>Google Drive - Virus scan warning</title><form id=\"download-form\" action=\"/download\" method=\"get\">"
                            "<input type=\"hidden\" name=\"id\" value=\"abc\"><input type=\"hidden\" name=\"confirm\" value=\"t\"></form></html>")
                    if srv.mode == "quota":
                        page = "<html><title>Google Drive</title>Too many users have viewed or downloaded this file recently.</html>"
                    body = page.encode()
                    self.send_response(200)
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                d = srv.data
                if rng and srv.mode != "no-range":
                    a, _, b = rng.split("=", 1)[1].partition("-")
                    start, end = (len(d) - int(b), len(d) - 1) if a == "" else (int(a), int(b) if b else len(d) - 1)
                    part = d[start:end + 1]
                    self.send_response(206)
                    self.send_header("Content-Range", f"bytes {start}-{end}/{len(d)}")
                else:
                    part = d
                    self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(len(part)))
                self.end_headers()
                self.wfile.write(part)

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}/download?id=abc"

    def close(self):
        self.httpd.shutdown()


def _zip_with(member_bytes: bytes, other: int = 300_000) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("action_detection/6_class/1/events.out.tfevents", random.Random(1).randbytes(other))  # big, must not travel
        z.writestr(MEMBER, member_bytes)
        z.writestr("action_detection/6_class/1/results.csv", b"epoch,map\n1,0.5\n")
    return buf.getvalue()


@pytest.fixture()
def va_model(tmp_path) -> Path:
    """A real (untrained) YOLOv8n with volleyball_analytics' 6 classes, saved like an Ultralytics checkpoint."""
    from ultralytics import YOLO
    m = YOLO("yolov8n.yaml")
    m.model.names = {i: n for i, n in enumerate(engines.VA_NAMES)}
    m.model.nc = 6
    f = tmp_path / "va.pt"
    m.save(str(f))
    return f


def _pin(monkeypatch, f: Path, url: str):
    data = f.read_bytes()
    z = {**engines.ENGINES["va-actions"]["zip"], "size": len(data), "crc32": f"{zlib.crc32(data) & 0xFFFFFFFF:08x}"}
    monkeypatch.setitem(engines.ENGINES["va-actions"], "zip", z)
    monkeypatch.setitem(engines.ENGINES["va-actions"], "url", url)
    monkeypatch.setitem(engines.ENGINES["va-actions"], "sha256", models.sha256(f))


# ───────────── Remote ZIP ─────────────

def test_only_the_member_travels_and_its_size_and_crc_are_checked(tmp_path):
    payload = random.Random(0).randbytes(100_000)
    srv = RangeServer(_zip_with(payload))
    try:
        got = fetch_member(srv.url, MEMBER, tmp_path / "out.pt", expected_size=len(payload), expected_crc=f"{zlib.crc32(payload) & 0xFFFFFFFF:08x}")
        assert (tmp_path / "out.pt").read_bytes() == payload and got["bytes"] == len(payload) and len(got["sha256"]) == 64
        assert got["transferred"] < len(srv.data) / 2 and all(r for r in srv.requests)  # only ranges, never the whole ZIP
        with pytest.raises(VisionError) as e:
            fetch_member(srv.url, MEMBER, tmp_path / "x.pt", expected_size=len(payload) + 1)
        assert e.value.code == "checksum" and not (tmp_path / "x.pt").exists()
        with pytest.raises(VisionError) as e:
            fetch_member(srv.url, "otro/best.pt", tmp_path / "x.pt")
        assert e.value.code == "bad_zip"
        # Google Drive's «could not scan for viruses» page: its form gives the real address.
        srv.mode = "warning"
        assert fetch_member(srv.url, MEMBER, tmp_path / "w.pt")["bytes"] == len(payload)
        # Drive refuses (quota): a clear error that points to the manual import, and nothing half-written.
        srv.mode = "quota"
        with pytest.raises(VisionError) as e:
            fetch_member(srv.url, MEMBER, tmp_path / "q.pt")
        assert e.value.code == "drive_blocked" and "Importar ZIP descargado" in e.value.hint and not (tmp_path / "q.pt").exists()
        # A server that ignores Range: a small ZIP is still read, from memory.
        srv.mode = "no-range"
        assert fetch_member(srv.url, MEMBER, tmp_path / "n.pt")["bytes"] == len(payload)
    finally:
        srv.close()
    # The same checks on a ZIP downloaded by hand.
    zf = tmp_path / "manual.zip"
    zf.write_bytes(_zip_with(payload))
    assert extract_member(zf, MEMBER, tmp_path / "m.pt", expected_size=len(payload))["bytes"] == len(payload)
    with pytest.raises(VisionError) as e:
        extract_member(zf, MEMBER, tmp_path / "m2.pt", expected_crc="00000000")
    assert e.value.code == "checksum"


# ───────────── The engine ─────────────

def test_engine_download_registers_an_inactive_version_with_licence_and_class_map(tmp_path, va_model, monkeypatch):
    srv = RangeServer(_zip_with(va_model.read_bytes()))
    try:
        p = Paths(tmp_path / "vision").ensure()
        _pin(monkeypatch, va_model, srv.url)
        r = engines.download(p, "va-actions")
        assert r["version"] == "v001" and r["transferred"] < len(srv.data)
        card = engines.card(p, "va-actions")
        assert card["present"] and card["how"] == "descarga" and card["sha256Found"] == models.sha256(va_model)
        assert card["version"] == {"id": "v001", "key": "acciones:v001", "active": False}  # never activated by itself
        assert "GPL-2.0" in card["license"]["name"] and "AGPL-3.0" in card["license"]["name"]
        assert card["source"]["commit"] == engines.VA_COMMIT and card["authorMetrics"]["leaked"]
        assert "defense" in card["partial"] and card["zip"]["member"] == MEMBER
        assert models.active_id(p, "acciones") is None
        meta = models.get_version(p, "v001", "acciones")
        assert meta["origin"] == "va-actions" and meta["classes"] == engines.VA_NAMES and meta["params"]["imgsz"] == 1024
        assert meta["license"]["name"] == card["license"]["name"] and meta["source"]["drive"]["id"] == engines.VA_DRIVE_ID
        # The selector offers it through its version (not twice).
        assert engines.detector_keys(p) == ["acciones:v001"]
        own = engines.own_cards(p)[0]
        assert own["label"] == "VolleyballAnalytics · v001" and own["model"] == "YOLOv8n" and own["partial"]
        # Class translation: receive → defense, ball is not an action.
        loaded = engines.load_detector(p, "acciones:v001")
        names = loaded.model.names
        ours = {names[k]: ACTION_CLASSES[v] for k, v in loaded.class_map.items()}
        assert ours == {"block": "block", "receive": "defense", "set": "set", "spike": "spike", "serve": "serve"}
        # Activable and reversible like any version.
        models.activate(p, "v001", "acciones")
        assert action_job.default_detector(p) == "acciones:v001"
        # Downloading again changes nothing.
        assert engines.download(p, "va-actions")["already"] and len(models.list_versions(p, "acciones")) == 1
    finally:
        srv.close()


def test_manual_import_route_and_wrong_files(tmp_path, va_model, monkeypatch):
    p_root = tmp_path / "vision"
    app = create_app(str(p_root), token="t")
    with TestClient(app, headers={"x-vision-token": "t"}) as c:
        p = app.state.paths
        _pin(monkeypatch, va_model, "http://127.0.0.1:9/nada")
        zbytes = _zip_with(va_model.read_bytes())
        r = c.post("/actions/engines/va-actions/import", files={"file": ("action_detection.zip", zbytes, "application/zip")})
        assert r.status_code == 200, r.json()
        res = r.json()
        assert res["result"]["version"] == "v001" and res["engine"]["how"] == "importación manual" and res["result"]["evalJob"] is None
        # A ZIP whose file was altered is refused (size/CRC from the pinned index).
        bad = _zip_with(va_model.read_bytes()[:-10] + b"0123456789")
        r = c.post("/actions/engines/va-actions/import", files={"file": ("action_detection.zip", bad, "application/zip")})
        assert r.status_code == 400 and r.json()["error"]["code"] == "checksum"
        assert c.post("/actions/engines/va-actions/import", files={"file": ("x.txt", b"hola", "text/plain")}).status_code == 400
        assert c.post("/actions/engines/vv-original/import", files={"file": ("a.zip", zbytes, "application/zip")}).status_code == 400
        st = c.get("/actions/status").json()
        va = next(e for e in st["engines"] if e["key"] == "va-actions")
        assert va["present"] and va["version"]["id"] == "v001" and st["detectors"] == ["acciones:v001"]
        assert len(models.list_versions(p, "acciones")) == 1
    app.state.jobs.stop()


def test_a_model_with_other_classes_is_refused(tmp_path, monkeypatch):
    from ultralytics import YOLO
    f = tmp_path / "otro.pt"
    YOLO("yolov8n.yaml").save(str(f))  # 80 COCO classes
    srv = RangeServer(_zip_with(f.read_bytes()))
    try:
        p = Paths(tmp_path / "vision").ensure()
        _pin(monkeypatch, f, srv.url)
        with pytest.raises(VisionError) as e:
            engines.download(p, "va-actions")
        assert e.value.code == "bad_model" and not engines.path(p, "va-actions").exists()
        assert models.list_versions(p, "acciones") == []
    finally:
        srv.close()


def test_validation_set_in_the_models_own_classes(tmp_path, monkeypatch):
    p = Paths(tmp_path / "vision").ensure()
    p.examples_frames.mkdir(parents=True, exist_ok=True)
    (p.examples_frames / "f1.jpg").write_bytes(b"jpg")
    exs = [{"frameImage": "f1.jpg", "action": "defense", "box": [0.1, 0.1, 0.2, 0.3], "videoId": "v"},
           {"frameImage": "f1.jpg", "action": "spike", "box": [0.5, 0.1, 0.6, 0.3], "videoId": "v"}]
    monkeypatch.setattr(examples, "validation_examples", lambda p_: exs)
    built = validation.build_set(p, engines.VA_NAMES, engines.ENGINES["va-actions"]["classMap"])
    root = Path(built["yaml"]).parent
    data = yaml.safe_load(Path(built["yaml"]).read_text())
    assert data["names"] == dict(enumerate(engines.VA_NAMES))
    lines = (root / "labels" / "f1.txt").read_text().split()
    assert lines[0] == str(engines.VA_NAMES.index("receive")) and lines[5] == str(engines.VA_NAMES.index("spike"))
    assert built["boxes"]["defense"] == 1 and built["boxes"]["spike"] == 1
    own = validation.build_set(p)
    assert yaml.safe_load(Path(own["yaml"]).read_text())["names"] == dict(enumerate(ACTION_CLASSES))


# ───────────── The extended combined engine ─────────────

@pytest.fixture()
def lib(tmp_path, video):
    videos = tmp_path / "videos"
    videos.mkdir()
    shutil.copy(video, videos / "vid-1.bin")
    app = create_app(str(tmp_path / "vision"), token="t", videos_dir=str(videos))
    with TestClient(app, headers={"x-vision-token": "t"}) as c:
        yield c, videos
    app.state.jobs.stop()


def test_combined_with_two_detectors_disagreement_digs_and_no_contact(lib, monkeypatch):
    c, videos = lib
    p = c.app.state.paths
    frames = _ball_frames(fps=25, seconds=4.0, hit_at=1.0)
    for f in frames:
        f["p"] = [[7, 0.15, 0.4, 0.3, 0.95, 0.9, 4.5, 13.0], [9, 0.6, 0.4, 0.75, 0.95, 0.9, 4.5, 4.0]]
    _fake_analysis(videos, "vid-1", frames)
    c.put("/library/vid-1/calibration", json={"corners": CORNERS})
    infos = {"vv": {"key": "vv", "label": "VolleyVision original", "path": Path("x"), "sha256": "a" * 64, "imgsz": 640, "partial": {}},
             "va": {"key": "va", "label": "VolleyballAnalytics · v001", "path": Path("y"), "sha256": "b" * 64, "imgsz": 1024,
                    "partial": {"defense": "solo recepción"}, "origin": "va-actions"}}
    monkeypatch.setattr(engines, "resolve_detector", lambda p_, key: infos[key])
    monkeypatch.setattr(engines, "load_detector", lambda p_, key: object())
    fms = {f["f"]: f["ms"] for f in frames}

    def fake(loadeds, path, wanted, players_of, conf=0.25, aux=None, **kw):
        out = {k: {} for k in loadeds}
        for fi in wanted:
            ms = fms.get(fi, 0)
            vv, va = [], []
            if 800 <= ms <= 1200:   # the contact at 1.0 s: VolleyVision says attack, VolleyballAnalytics says set
                vv = [(ACTION_CLASSES.index("spike"), 0.8, [0.16, 0.41, 0.29, 0.94])]
                va = [(ACTION_CLASSES.index("set"), 0.7, [0.16, 0.41, 0.29, 0.94])]
            if 2800 <= ms <= 3300:  # no ball contact there: VolleyballAnalytics sees a strong serve on player 9, and the ball
                va = [(ACTION_CLASSES.index("serve"), 0.9, [0.61, 0.41, 0.74, 0.94])]
                if aux is not None:
                    aux.setdefault("va", {})[fi] = [(0.6, [0.68, 0.5])]
            for k, dets in (("vv", vv), ("va", va)):
                if k in out:
                    out[k][fi] = detector.tie(dets, players_of(fi))
        return out
    monkeypatch.setattr(detector, "run_frames_multi", fake)
    r = c.post("/library/vid-1/actions", json={"engine": "combined", "detectors": ["vv", "va"]})
    assert r.status_code == 200, r.json()
    j = wait_job(c, r.json()["job"]["id"])
    assert j["status"] == "done", (j["error"], (p.logs / f"{j['id']}.error.txt").read_text()[-2000:] if j["error"] else "")
    ch = c.get("/library/vid-1/actions").json()["chain"]
    assert [d["key"] for d in ch["engine"]["detectors"]] == ["vv", "va"] and ch["engine"]["digCovered"] is True
    assert ch["engine"]["detectors"][1]["partial"] == {"defense": "solo recepción"}
    hit = next(x for x in ch["candidates"] if x["kind"] == "contacto")
    assert hit["dets"]["vv"]["spike"] == pytest.approx(0.8) and hit["dets"]["va"]["set"] == pytest.approx(0.7)
    # Mean of the two, scaled back to the strongest engine's confidence: close scores (pending), not a weak contact.
    assert hit["det"]["spike"] == pytest.approx(0.8) and hit["det"]["set"] == pytest.approx(0.7)
    assert any("VolleyballAnalytics · v001: sin validar en tus videos" in f for f in ch["flags"])
    assert ch["reliability"]["unvalidated"] == pytest.approx(0.9) and ch["reliability"]["unvalidatedEngines"] == ["va"]
    assert "motores en desacuerdo" in hit["flags"] and {o["class"] for o in hit["opinions"]} == {"spike", "set"}
    ghost = [x for x in ch["candidates"] if x["kind"] == "sin-contacto"]
    assert len(ghost) == 1 and ghost[0]["track"] == 9 and 2800 <= ghost[0]["ms"] <= 3300
    assert "sin contacto" in ghost[0]["flags"] and "balón visto por VolleyballAnalytics · v001" in ghost[0]["flags"]
    assert ghost[0]["dets"] == {"va": ghost[0]["det"]} and ghost[0]["id"] in {i for r_ in ch["rallies"] for i in r_["ids"]}
    st = ch["stats"]
    assert st["noContact"] == 1 and st["scanFrames"] > 0 and st["auxBallFrames"] > 0 and st["windowFrames"] > 0
    # Without VolleyVision (only VolleyballAnalytics, no pose): nobody can tell a dig.
    r = c.post("/library/vid-1/actions", json={"engine": "combined", "detectors": ["va"], "scanFps": 0})
    j = wait_job(c, r.json()["job"]["id"])
    assert j["status"] == "done", (j["error"], (p.logs / f"{j['id']}.error.txt").read_text()[-2000:] if j["error"] else "")
    ch = c.get("/library/vid-1/actions").json()["chain"]
    assert ch["engine"]["digCovered"] is False and "defensa sin cubrir" in ch["flags"]
    assert not [x for x in ch["candidates"] if x["kind"] == "sin-contacto"] and ch["stats"]["scanFrames"] == 0
    # Bad requests.
    assert c.post("/library/vid-1/actions", json={"engine": "combined", "detectors": "va"}).status_code == 400
    assert c.post("/library/vid-1/actions", json={"engine": "combined", "detectors": ["a", "b", "c", "d", "e"]}).status_code == 400


def test_fuse_detectors_lets_a_partial_engine_abstain():
    vv = {"block": 0.0, "defense": 0.8, "serve": 0.0, "set": 0.0, "spike": 0.1}
    va = {"block": 0.0, "defense": 0.0, "serve": 0.0, "set": 0.0, "spike": 0.1}
    f = action_job.fuse_detectors({"vv": vv, "va": va}, {"va": {"defense": "solo recepción"}})
    assert f["defense"] == pytest.approx(0.8)  # VolleyballAnalytics has no dig: its 0 does not pull the dig down
    assert f["spike"] == pytest.approx(0.1)
    va2 = {**va, "defense": 0.6}  # when it does see a reception it counts
    two = action_job.fuse_detectors({"vv": vv, "va": va2}, {"va": {"defense": "x"}})
    assert two["defense"] == pytest.approx(0.8) and two["spike"] == pytest.approx(0.1 * 0.8 / 0.7, abs=1e-3)
    assert action_job.fuse_detectors({"vv": None}, {}) is None
    # An engine that saw nothing around the contact abstains (it does not halve the other one).
    silent = {c: 0.0 for c in ACTION_CLASSES}
    assert action_job.fuse_detectors({"vv": vv, "va": silent}, {})["defense"] == pytest.approx(0.8)
    assert action_job.fuse_detectors({"va": silent}, {}) == silent
    # Two confident engines that disagree: two close scores at the strongest confidence (→ pending), not 0.38 each.
    a = action_job.fuse_detectors({"vv": {**silent, "set": 0.76}, "va": {**silent, "defense": 0.76}}, {"va": {"defense": "x"}})
    assert a["set"] == pytest.approx(0.76) and a["defense"] == pytest.approx(0.76)
    assert re.match(r"^\d", str(action_job.MAX_DETECTORS))
