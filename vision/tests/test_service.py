"""The HTTP service end to end: token, videos, extraction job, labels, queue, and a real (tiny, CPU) training
that registers a version, makes it active, pre-labels with it and compares versions."""
import json
import time

import pytest
from fastapi.testclient import TestClient

from borregos_vision.app import create_app
from borregos_vision.jobs import Jobs
from borregos_vision.store import Paths, write_json

from conftest import wait_job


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


def test_status_settings_and_errors(client):
    s = client.get("/status").json()
    assert [c["key"] for c in s["classes"]] == ["ball", "player", "net"]
    assert s["active"] is None and s["roboflowKey"] is None and s["defaults"]["size"] == "s"
    client.put("/settings", json={"roboflowKey": "abcdefgh1234"})
    assert client.get("/status").json()["roboflowKey"] == "••••1234"
    r = client.post("/train", json={"imgsz": 1000})
    assert r.status_code == 400 and "múltiplo de 32" in r.json()["error"]["message"]
    r = client.post("/train", json={"base": "active"})
    assert r.json()["error"]["code"] == "no_model"
    r = client.post("/prelabel", json={})
    assert r.status_code == 200  # nothing to label: the job finishes with 0
    assert wait_job(client, r.json()["job"]["id"])["result"] == {"labelled": 0, "model": None}


def test_upload_extract_label(client, video):
    with open(video, "rb") as f:
        v = client.post("/videos", files={"file": ("partido.mp4", f, "video/mp4")}, data={"label": "Partido"}).json()["video"]
    job = client.post(f"/videos/{v['id']}/extract", json={"every": 20, "maxFrames": 3}).json()["job"]
    assert wait_job(client, job["id"])["status"] == "done"
    fr = client.get("/frames").json()
    assert len(fr["frames"]) == 3 and fr["summary"]["new"] == 3
    fid = fr["frames"][0]["id"]
    assert client.get(f"/frames/{fid}/image").headers["content-type"] == "image/jpeg"
    assert client.get(f"/frames/{fid}/thumb").status_code == 200
    r = client.put(f"/frames/{fid}/labels", json={"boxes": [{"c": 1, "x": 0.2, "y": 0.5, "w": 0.1, "h": 0.3}], "status": "reviewed"})
    assert r.json()["frame"]["status"] == "reviewed"
    assert client.get(f"/frames/{fid}").json()["boxes"][0]["c"] == 1
    g = client.post(f"/videos/{v['id']}/grab", json={"ms": 2000}).json()["frame"]
    assert g["source"] == "correction" and abs(g["ms"] - 2000) <= 80
    assert client.post("/frames/delete", json={"ids": [g["id"]]}).json()["deleted"] == 1
    assert client.get("/frames/nope").status_code == 404


def test_queue_cancel_and_interrupted(data_dir):
    p = Paths(data_dir).ensure()
    gate = {"go": False}

    def slow(ctx):
        while not ctx.cancelled():
            time.sleep(0.05)
        return {"stopped": True}

    jobs = Jobs(p, {"train": slow, "extract": lambda c: {"ok": True}, "evaluate": slow, "prelabel": slow, "import": slow, "download": slow})
    a = jobs.submit("train", {}, "A")
    b = jobs.submit("train", {}, "B")  # same lane: waits for A
    e = jobs.submit("extract", {}, "E")  # other lane: runs meanwhile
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
    j2 = Jobs(p, {"train": slow})
    assert j2.get(a["id"])["status"] == "interrupted"
    with pytest.raises(Exception):
        j2.resume(a["id"])  # never saved an epoch: not resumable
    j2.stop()


@pytest.mark.slow
def test_train_version_prelabel_evaluate(client, video):
    with open(video, "rb") as f:
        v = client.post("/videos", files={"file": ("p.mp4", f, "video/mp4")}).json()["video"]
    wait_job(client, client.post(f"/videos/{v['id']}/extract", json={"every": 8, "maxFrames": 12}).json()["job"]["id"])
    ids = [f["id"] for f in client.get("/frames").json()["frames"]]
    for fid in ids[:10]:
        client.put(f"/frames/{fid}/labels", json={"status": "reviewed", "boxes": [
            {"c": 0, "x": 0.3, "y": 0.15, "w": 0.04, "h": 0.07}, {"c": 1, "x": 0.18, "y": 0.57, "w": 0.07, "h": 0.32}]})
    r = client.post("/train", json={"size": "n", "base": "scratch", "epochs": 2, "imgsz": 160, "batch": 4, "workers": 0, "patience": 0})
    assert r.status_code == 200, r.text
    jid = r.json()["job"]["id"]
    j = wait_job(client, jid)
    log = client.get(f"/jobs/{jid}/log").text
    assert j["status"] == "done", (j, log[-2000:])
    series = client.get(f"/jobs/{jid}").json()["series"]
    assert [s["epoch"] for s in series] == [1, 2]
    assert {"precision", "recall", "map50", "map", "loss", "eta", "ball"} <= set(series[0])
    vid = j["result"]["versionId"]
    ms = client.get("/models").json()
    assert ms["active"] == vid and ms["versions"][0]["dataset"]["train"] + ms["versions"][0]["dataset"]["val"] == 10
    assert set(ms["versions"][0]["perClass"]) == {"ball", "player", "net"}
    # Pre-label the two frames nobody reviewed, with the active version.
    p = client.post("/prelabel", json={}).json()["job"]
    assert wait_job(client, p["id"])["result"] == {"labelled": 2, "model": vid}
    # Retrain in one click from the active version, then compare both on the same validation set.
    r2 = client.post("/retrain").json()["job"]
    assert r2["params"]["base"] == "active"
    client.post(f"/jobs/{r2['id']}/cancel")
    j2 = wait_job(client, r2["id"])
    assert j2["status"] == "canceled"
    ev = client.post("/models/evaluate", json={"versions": [vid]}).json()["job"]
    evj = wait_job(client, ev["id"])
    assert evj["status"] == "done", evj
    assert set(evj["result"]["results"][vid]["metrics"]) == {"precision", "recall", "map50", "map"}
    assert client.delete(f"/models/{vid}").json()["error"]["code"] == "active_version"


@pytest.mark.slow
def test_cancel_then_resume_training(client, video):
    with open(video, "rb") as f:
        v = client.post("/videos", files={"file": ("p.mp4", f, "video/mp4")}).json()["video"]
    wait_job(client, client.post(f"/videos/{v['id']}/extract", json={"every": 10}).json()["job"]["id"])
    for fr in client.get("/frames").json()["frames"]:
        client.put(f"/frames/{fr['id']}/labels", json={"status": "reviewed", "boxes": [{"c": 0, "x": 0.3, "y": 0.15, "w": 0.04, "h": 0.07}]})
    jid = client.post("/train", json={"size": "n", "base": "scratch", "epochs": 12, "imgsz": 160, "batch": 4, "workers": 0, "patience": 0}).json()["job"]["id"]
    t0 = time.time()
    while not client.get(f"/jobs/{jid}").json()["series"] and time.time() - t0 < 120:
        time.sleep(0.1)
    client.post(f"/jobs/{jid}/cancel")
    j = wait_job(client, jid)
    assert j["status"] == "canceled"
    done_before = len(client.get(f"/jobs/{jid}").json()["series"])
    assert 1 <= done_before < 12
    r = client.post(f"/jobs/{jid}/resume")
    assert r.status_code == 200, r.text
    j = wait_job(client, jid)
    assert j["status"] == "done", client.get(f"/jobs/{jid}/log").text[-1500:]
    assert [s["epoch"] for s in client.get(f"/jobs/{jid}").json()["series"]] == list(range(1, 13))
    assert client.get("/models").json()["versions"][0]["epochs"] == 12
