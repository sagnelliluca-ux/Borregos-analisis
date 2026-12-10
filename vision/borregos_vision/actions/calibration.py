"""Your reviews → when an action can be automatic (target: right 9 times out of 10 on YOUR videos).

Every review you make keeps what the app had predicted before you looked (`pred`: the action and its confidence).
Over all your videos, per action, the reviewed predictions are sorted by confidence; the threshold is the lowest
confidence from which at least TARGET of them were right, counting at least MIN_SAMPLES reviews above it. In the app
(packages/domain/src/vision.ts) an action at or above its threshold is automatic and one below it goes to review;
an action without enough reviews keeps the default rule and is shown as «sin medir».

The quick review («Revisión rápida») also asks about a few automatic actions of each kind, so that the precision of
what is automatic is measured too — not only the doubtful ones.
"""
from __future__ import annotations

from pathlib import Path

from .. import ACTION_CLASSES
from ..store import read_json

TARGET = 0.90
MIN_SAMPLES = 10


def samples(videos_dir: Path | None) -> list[dict]:
    """(predicted action, its confidence, right or wrong) of every review that kept its prediction."""
    out = []
    if not videos_dir or not videos_dir.is_dir():
        return out
    for f in videos_dir.glob("*.vision/chain.json"):
        ch = read_json(f) or {}
        for cid, r in (ch.get("reviews") or {}).items():
            pred = r.get("pred") or {}
            cls, conf = pred.get("cls"), pred.get("conf")
            if cls not in ACTION_CLASSES or not isinstance(conf, (int, float)):
                continue
            d = r.get("decision")
            out.append({"cls": cls, "conf": float(conf), "ok": d == "confirm" or d == cls, "video": f.parent.name[:-7], "id": cid})
    return out


def compute(items: list[dict], target: float = TARGET, min_samples: int = MIN_SAMPLES) -> dict:
    per: dict[str, dict] = {}
    for cls in ACTION_CLASSES:
        xs = sorted((s for s in items if s["cls"] == cls), key=lambda s: -s["conf"])
        n, ok = len(xs), sum(1 for s in xs if s["ok"])
        best = None
        right = 0
        for k, s in enumerate(xs, start=1):
            right += 1 if s["ok"] else 0
            # Only a threshold between two different confidences (all the ties above it count).
            if k < len(xs) and xs[k]["conf"] == s["conf"]:
                continue
            if k >= min_samples and right / k >= target:
                best = {"threshold": round(s["conf"], 3), "precision": round(right / k, 3), "above": k}
        per[cls] = {"reviews": n, "right": ok, "precision": round(ok / n, 3) if n else None,
                    "threshold": best["threshold"] if best else None,
                    "precisionAbove": best["precision"] if best else None, "above": best["above"] if best else 0,
                    "missing": max(0, min_samples - n) if not best else 0}
    return {"target": target, "minSamples": min_samples, "perClass": per, "reviews": len(items),
            "thresholds": {c: v["threshold"] for c, v in per.items() if v["threshold"] is not None}}


def current(videos_dir: Path | None) -> dict:
    return compute(samples(videos_dir))
