"""The HTTP service: token, status (what the stack has), the job queue (lanes, cancel, interrupted)."""
import time

import pytest
from fastapi.testclient import TestClient

from borregos_vision.app import create_app
from borregos_vision.jobs import Jobs
from borregos_vision.store import Paths, write_json


@pytest.fixture()
def client(data_dir):
    app = create_app(str(data_dir), token="secreto")
    with TestClient(app, headers={"x-vision-token": "secreto"}) as c:
        yield c
    app.state.jobs.stop()


def test_token_required(data_dir):
    app = create_app(str(data_dir), token="secreto")
    with TestClient(app) as c:
        assert c.get("/health").status_code == 200
        r = c.get("/status")
        assert r.status_code == 403 and r.json()["error"]["code"] == "forbidden"
    app.state.jobs.stop()


def test_status_says_what_the_stack_has(client):
    s = client.get("/status").json()
    assert s["version"] == "2.0.0" and s["stack"]["ready"] is False
    assert s["stack"]["missing"] == ["balon", "jugadores", "cancha", "estado", "acciones", "numeros"]
    # The routes of what was removed are gone.
    for path in ("/frames", "/datasets", "/models", "/videos"):
        assert client.get(path).status_code == 404
    assert client.post("/train", json={}).status_code in (404, 405)
    st = client.get("/stack").json()
    assert [m["key"] for m in st["models"]] == ["balon", "jugadores", "cancha", "estado", "acciones", "numeros"]
    assert st["ready"] is False and st["backups"] == [] and {c["key"] for c in st["components"]} == {"estado-de-juego", "cancha", "numeros"}


def test_queue_cancel_and_interrupted(data_dir):
    p = Paths(data_dir).ensure()

    def slow(ctx):
        while not ctx.cancelled():
            time.sleep(0.05)
        return {"stopped": True}

    jobs = Jobs(p, {"analyze": slow, "stack-download": lambda c: {"ok": True}, "bench": slow})
    a = jobs.submit("analyze", {}, "A")
    b = jobs.submit("analyze", {}, "B")  # same lane (GPU): waits for A
    e = jobs.submit("stack-download", {}, "E")  # other lane: runs meanwhile
    time.sleep(0.5)
    assert jobs.get(a["id"])["status"] == "running" and jobs.get(b["id"])["status"] == "queued"
    assert jobs.get(e["id"])["status"] == "done"
    jobs.cancel(b["id"])
    assert jobs.get(b["id"])["status"] == "canceled"
    jobs.cancel(a["id"])
    time.sleep(0.3)
    assert jobs.get(a["id"])["status"] == "canceled"
    jobs.stop()
    # A job left «running» by a crash comes back as «interrupted».
    write_json(p.jobs_file, [{**a, "status": "running"}])
    j2 = Jobs(p, {"analyze": slow})
    assert j2.get(a["id"])["status"] == "interrupted"
    j2.stop()
