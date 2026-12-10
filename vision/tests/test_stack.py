"""The volleyball_analytics stack: only the useful file leaves each ZIP (HTTP ranges, Google Drive's warning page,
quota refusal), pinned size / CRC-32 / SHA-256 and model kind, manual import, the migration that moves the models
from before the stack to a backup, and the optional components the stack needs."""
from __future__ import annotations

import http.server
import io
import random
import threading
import zipfile
import zlib
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from borregos_vision import components, stack
from borregos_vision.app import create_app
from borregos_vision.errors import VisionError
from borregos_vision.remote_zip import extract_member, fetch_member
from borregos_vision.store import Paths, read_json, write_json

MEMBER = "ball_segment/model1/weights/best.pt"


class RangeServer:
    """A tiny web server for one ZIP: honours Range, can answer like Google Drive (warning page) or refuse (quota)."""

    def __init__(self, data: bytes):
        self.data = data
        self.mode = "file"      # file | warning | quota | no-range | no-suffix (GitHub release assets)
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
                if rng and srv.mode == "no-suffix" and rng.startswith("bytes=-"):
                    self.send_error(501, "Unsupported client range")
                    return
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


def _zip_with(member_bytes: bytes, member: str = MEMBER, other: int = 300_000) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("ball_segment/model1/events.out.tfevents", random.Random(1).randbytes(other))  # big, must not travel
        z.writestr(member, member_bytes)
        z.writestr("ball_segment/model1/results.csv", b"epoch,map\n1,0.5\n")
    return buf.getvalue()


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
        srv.mode = "warning"  # Google Drive's «could not scan for viruses» page: its form gives the real address
        assert fetch_member(srv.url, MEMBER, tmp_path / "w.pt")["bytes"] == len(payload)
        srv.mode = "quota"  # Drive refuses: a clear error that points to the manual import, nothing half-written
        with pytest.raises(VisionError) as e:
            fetch_member(srv.url, MEMBER, tmp_path / "q.pt")
        assert e.value.code == "drive_blocked" and "Importar ZIP descargado" in e.value.hint and not (tmp_path / "q.pt").exists()
        srv.mode = "no-suffix"  # GitHub's release assets refuse «bytes=-N»: the size first, then an absolute range
        assert fetch_member(srv.url, MEMBER, tmp_path / "s.pt")["bytes"] == len(payload) and "bytes=0-0" in srv.requests
        srv.mode = "no-range"  # a server that ignores Range: a small ZIP is still read, from memory
        assert fetch_member(srv.url, MEMBER, tmp_path / "n.pt")["bytes"] == len(payload)
    finally:
        srv.close()
    zf = tmp_path / "manual.zip"
    zf.write_bytes(_zip_with(payload))
    assert extract_member(zf, MEMBER, tmp_path / "m.pt", expected_size=len(payload))["bytes"] == len(payload)
    with pytest.raises(VisionError) as e:
        extract_member(zf, MEMBER, tmp_path / "m2.pt", expected_crc="00000000")
    assert e.value.code == "checksum"


# ───────────── The stack ─────────────

@pytest.fixture()
def tiny_ball(tmp_path) -> Path:
    """A real (untrained) YOLOv8n-seg with the ball model's single class."""
    from ultralytics import YOLO
    m = YOLO("yolov8n-seg.yaml")
    m.model.names = {**{i: str(i) for i in range(len(m.model.names))}, 0: "ball"}
    f = tmp_path / "ball.pt"
    m.save(str(f))
    return f


def _pin(monkeypatch, key: str, f: Path, url: str):
    data = f.read_bytes()
    z = {**stack.MODELS[key]["zip"], "files": [{**stack.MODELS[key]["zip"]["files"][0], "size": len(data),
                                                 "crc32": f"{zlib.crc32(data) & 0xFFFFFFFF:08x}", "compressed": len(data)}]}
    monkeypatch.setitem(stack.MODELS[key], "zip", z)
    monkeypatch.setitem(stack.MODELS[key], "url", url)
    monkeypatch.setitem(stack.MODELS[key], "sha256", stack.sha256(f))


def test_download_checks_everything_and_records_licence(tmp_path, tiny_ball, monkeypatch):
    srv = RangeServer(_zip_with(tiny_ball.read_bytes()))
    try:
        p = Paths(tmp_path / "vision").ensure()
        _pin(monkeypatch, "balon", tiny_ball, srv.url)
        r = stack.download(p, "balon")
        assert r["sha256"] == stack.MODELS["balon"]["sha256"] and r["transferred"] < len(srv.data)
        card = stack.card(p, "balon")
        assert card["present"] and card["how"] == "descarga" and card["required"] and "GPL-2.0" in card["license"]["name"]
        assert card["source"]["commit"] == stack.VA_COMMIT and card["authorMetrics"]["leaked"]
        assert stack.download(p, "balon")["already"]
        # A file that changed on the server is refused (pinned SHA-256), and nothing is left behind.
        monkeypatch.setitem(stack.MODELS["balon"], "sha256", "0" * 64)
        stack.path(p, "balon").unlink()
        with pytest.raises(VisionError) as e:
            stack.download(p, "balon")
        assert e.value.code == "checksum" and not stack.present(p, "balon")
    finally:
        srv.close()


def test_a_model_of_another_kind_is_refused(tmp_path, monkeypatch):
    from ultralytics import YOLO
    f = tmp_path / "det.pt"
    YOLO("yolov8n.yaml").save(str(f))  # a detector, not a segmentation model
    srv = RangeServer(_zip_with(f.read_bytes()))
    try:
        p = Paths(tmp_path / "vision").ensure()
        _pin(monkeypatch, "balon", f, srv.url)
        with pytest.raises(VisionError) as e:
            stack.download(p, "balon")
        assert e.value.code == "bad_model" and not stack.present(p, "balon")
    finally:
        srv.close()


def test_manual_import_route(tmp_path, tiny_ball, monkeypatch):
    app = create_app(str(tmp_path / "vision"), token="t")
    with TestClient(app, headers={"x-vision-token": "t"}) as c:
        _pin(monkeypatch, "balon", tiny_ball, "http://127.0.0.1:9/nada")
        zbytes = _zip_with(tiny_ball.read_bytes())
        r = c.post("/stack/balon/import", files={"file": ("ball_segment.zip", zbytes, "application/zip")})
        assert r.status_code == 200, r.json()
        assert r.json()["model"]["how"] == "importación manual" and r.json()["model"]["present"]
        bad = _zip_with(tiny_ball.read_bytes()[:-10] + b"0123456789")
        r = c.post("/stack/balon/import", files={"file": ("ball_segment.zip", bad, "application/zip")})
        assert r.status_code == 400 and r.json()["error"]["code"] == "checksum"
        assert c.post("/stack/jugadores/import", files={"file": ("x.zip", zbytes, "application/zip")}).status_code == 400  # not from Drive
        monkeypatch.setattr(components, "installed", lambda key: None)
        r = c.post("/stack/cancha/import", files={"file": ("court_segment.zip", zbytes, "application/zip")})
        assert r.json()["error"]["code"] == "needs_component"  # dill first
        st = c.get("/stack").json()
        assert next(m for m in st["models"] if m["key"] == "balon")["present"] and not st["ready"]  # players still missing
    app.state.jobs.stop()


def test_migration_moves_the_old_models_to_a_backup(tmp_path):
    root = tmp_path / "vision"
    old = Paths(root)
    (old.models / "versiones" / "v001").mkdir(parents=True)
    (old.models / "versiones" / "v001" / "model.pt").write_bytes(b"det")
    write_json(old.models / "active.json", {"versionId": "v001"})
    (old.models / "base").mkdir(parents=True)
    (old.models / "base" / "ball.pt").write_bytes(b"tobio")
    (old.models / "motores" / "volleyvision").mkdir(parents=True)
    (old.models / "motores" / "volleyvision" / "acciones_yolov8m.pt").write_bytes(b"vv")
    (root / "datasets" / "propio" / "images").mkdir(parents=True)
    (root / "datasets" / "propio" / "images" / "f.jpg").write_bytes(b"jpg")
    write_json(root / "acciones" / "ejemplos.json", {"e1": {"id": "e1"}})  # your validation labels stay
    p = Paths(root).ensure()
    reg = stack.migrate(p)
    assert reg["schemaVersion"] == stack.SCHEMA and set(reg["moved"]) == {"models/versiones", "models/active.json", "models/base", "models/motores", "datasets"}
    b = p.root / reg["backup"]
    assert (b / "models" / "versiones" / "v001" / "model.pt").read_bytes() == b"det"  # untouched
    assert (b / "datasets" / "propio" / "images" / "f.jpg").exists() and read_json(b / "LEEME.json")["moved"]
    assert not (p.models / "versiones").exists() and not (p.root / "datasets").exists()
    assert read_json(p.examples_index) == {"e1": {"id": "e1"}}
    assert stack.migrate(p) == reg  # idempotent
    bk = stack.backups(p)
    assert len(bk) == 1 and bk[0]["mb"] >= 0
    stack.delete_backup(p, bk[0]["name"])
    assert stack.backups(p) == []
    with pytest.raises(VisionError):
        stack.delete_backup(p, "../../etc")


def test_migration_keeps_the_action_weights_already_downloaded(tmp_path, monkeypatch):
    root = tmp_path / "vision"
    prev = root / "models" / "motores" / "volleyball_analytics" / "acciones_yolov8n.pt"
    prev.parent.mkdir(parents=True)
    prev.write_bytes(b"acciones")
    monkeypatch.setitem(stack.MODELS["acciones"], "sha256", stack.sha256(prev))
    p = Paths(root).ensure()
    stack.migrate(p)
    assert stack.present(p, "acciones") and stack.record(p, "acciones")["how"] == "conservado del motor anterior"


def test_the_stack_names_its_components():
    assert stack.MODELS["estado"]["component"] == "estado-de-juego" and stack.MODELS["cancha"]["component"] == "cancha"
    assert components.COMPONENTS["cancha"]["packages"] == ["dill==0.4.1"]
    assert stack.REQUIRED_FOR_ANALYSIS == ("balon", "jugadores")
    assert stack.MODELS["numeros"]["component"] == "numeros" and components.COMPONENTS["numeros"]["packages"] == ["easyocr==1.7.2"]
    assert "No es de volleyball_analytics" in stack.MODELS["numeros"]["source"]["note"]
    for k in stack.ORDER:  # every model has its source and licence on its card
        m = stack.MODELS[k]
        assert m["license"]["name"] and m["source"] and m["label"]
