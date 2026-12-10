"""<video>.vision/chain.json — the action candidates of a video and your reviews of them (schema 1).

    schemaVersion, videoId, createdAt, engine {mode, detector, detectors, digCovered, gameState}, analysis {modelVersion, finishedAt},
    view (fondo / lateral / desconocida), reliability {perClass, view, source}, params, stats,
    candidates [{id, kind (contacto / detector / sin-jugador / sin-contacto), ms, frame, ball, contactConf, track, trackConf,
                 box, runnerUp, side, det {action: score}, dets {engine: {action: score}}, raw {action: score},
                 scores {action: score after reliability}, opinions, digBy, flags [...]}],
    rallies [{startMs, endMs, serviceMs, flags, ids}]   (from the game state when the analysis has it)
    outOfPlay [candidateId]   contacts during «sin juego»: shown, never part of a rally
    reviews {candidateId: {decision: confirm | discard | <action>, at}}

Nothing here is written to a match: the app decodes the chain with the rally rules of the domain package
(packages/domain/src/vision.ts), shows what is sure and what is pending, and only what you accept becomes match
operations (phase 3). Re-running the engine keeps your reviews: each one moves to the new candidate at the same
moment (±200 ms) and on the same player.
"""
from __future__ import annotations

from pathlib import Path

from .. import ACTION_CLASSES
from ..errors import VisionError
from ..store import LOCK, now_iso, read_json, write_json

SCHEMA = 1
DECISIONS = ("confirm", "discard", *ACTION_CLASSES)


def path(vdir: Path) -> Path:
    return vdir / "chain.json"


def read(vdir: Path) -> dict | None:
    return read_json(path(vdir))


def carry_reviews(old: dict | None, cands: list[dict]) -> dict:
    if not old or not old.get("reviews"):
        return {}
    prev = {c["id"]: c for c in old.get("candidates") or []}
    out = {}
    for cid, r in old["reviews"].items():
        o = prev.get(cid)
        if not o:
            continue
        match = min((c for c in cands if abs(c["ms"] - o["ms"]) <= 200 and (c.get("track") is None or o.get("track") is None or c["track"] == o["track"])),
                    key=lambda c: abs(c["ms"] - o["ms"]), default=None)
        if match and match["id"] not in out:
            out[match["id"]] = {**r, "carried": True}
    return out


def write(vdir: Path, chain: dict) -> dict:
    with LOCK:
        chain["reviews"] = carry_reviews(read(vdir), chain["candidates"])
        write_json(path(vdir), chain)
    return chain


def review(vdir: Path, cid: str, decision: str | None, pred: dict | None = None) -> dict:
    """Your decision on a candidate. `pred`: what the app had predicted before you looked (action and confidence),
    kept for the calibration of your reviews (actions/calibration.py)."""
    with LOCK:
        ch = read(vdir)
        if not ch:
            raise VisionError("not_found", "Este video no tiene acciones detectadas.", status=404)
        if not any(c["id"] == cid for c in ch["candidates"]):
            raise VisionError("not_found", "Esa acción ya no existe (¿se volvió a detectar?).", status=404)
        reviews = ch.setdefault("reviews", {})
        if decision is None:
            reviews.pop(cid, None)
        elif decision in DECISIONS:
            def valid(x) -> bool:
                return isinstance(x, dict) and x.get("cls") in ACTION_CLASSES and isinstance(x.get("conf"), (int, float)) and 0 <= x["conf"] <= 1
            old = (reviews.get(cid) or {}).get("pred")
            p = pred if valid(pred) else old  # a second review keeps the first prediction (what you saw before any review)
            ok = valid(p)
            reviews[cid] = {"decision": decision, "at": now_iso(), **({"pred": {"cls": p["cls"], "conf": round(float(p["conf"]), 4)}} if ok else {})}
        else:
            raise VisionError("bad_param", "Decisión desconocida.")
        write_json(path(vdir), ch)
        return reviews
