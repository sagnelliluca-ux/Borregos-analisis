"""From game-state windows to segments and rallies (pure functions, no model).

A window is one second of video classified as «service», «play» or «no-play» with a confidence. The raw windows are
kept; what the app uses goes through three steps:
1. your corrections (a stretch you set by hand) replace the model's state of the windows they cover;
2. smoothing: one isolated window that disagrees with both neighbours (which agree) and is not sure (< 0.85) takes
   their state — except «service», which is short by nature (1–2 s) and is kept when it is at least 0.5;
3. consecutive windows with the same state become one segment.

A rally starts with a «service» segment (or, if none was seen, with «play» after «no-play»: flagged «sin saque visto»)
and ends where the next «no-play» starts.
"""
from __future__ import annotations

STATES = ("service", "play", "no-play")
LABELS = {"service": "Saque", "play": "Juego", "no-play": "Sin juego"}
SURE = 0.85
SERVICE_KEEP = 0.5


def apply_corrections(windows: list[dict], corrections: list[dict]) -> list[dict]:
    """Windows with your corrections applied (a correction covers a window when it overlaps half of it or more)."""
    out = []
    for w in windows:
        st, conf, by_you = w["state"], w["conf"], False
        for c in corrections:
            ov = min(w["endMs"], c["endMs"]) - max(w["startMs"], c["startMs"])
            if ov >= 0.5 * (w["endMs"] - w["startMs"]):
                st, conf, by_you = c["state"], 1.0, True
        out.append({**w, "state": st, "conf": conf, **({"byYou": True} if by_you else {})})
    return out


def smooth(windows: list[dict]) -> list[dict]:
    out = [dict(w) for w in windows]
    for i in range(1, len(out) - 1):
        a, b, c = out[i - 1], out[i], out[i + 1]
        if b.get("byYou") or a["state"] != c["state"] or b["state"] == a["state"]:
            continue
        if b["state"] == "service" and b["conf"] >= SERVICE_KEEP:
            continue
        if b["conf"] < SURE:
            out[i] = {**b, "state": a["state"], "smoothed": True}
    return out


def segments(windows: list[dict]) -> list[dict]:
    segs: list[dict] = []
    for w in windows:
        if segs and segs[-1]["state"] == w["state"]:
            s = segs[-1]
            s["endMs"] = w["endMs"]
            s["n"] += 1
            s["confSum"] += w["conf"]
            s["byYou"] = s["byYou"] or bool(w.get("byYou"))
        else:
            segs.append({"state": w["state"], "startMs": w["startMs"], "endMs": w["endMs"], "n": 1, "confSum": w["conf"],
                         "byYou": bool(w.get("byYou"))})
    return [{"state": s["state"], "startMs": s["startMs"], "endMs": s["endMs"], "conf": round(s["confSum"] / s["n"], 3),
             "byYou": s["byYou"]} for s in segs]


def rallies(segs: list[dict]) -> list[dict]:
    out: list[dict] = []
    cur: dict | None = None
    prev_state = "no-play"
    for s in segs:
        if s["state"] == "service" and (cur is None or prev_state != "service"):
            if cur:
                out.append(cur)
            cur = {"startMs": s["startMs"], "endMs": s["endMs"], "serviceMs": s["startMs"], "flags": []}
        elif s["state"] == "play":
            if cur is None:
                cur = {"startMs": s["startMs"], "endMs": s["endMs"], "serviceMs": None, "flags": ["sin saque visto"]}
            else:
                cur["endMs"] = s["endMs"]
        elif s["state"] == "no-play" and cur is not None:
            out.append(cur)
            cur = None
        elif s["state"] == "service" and cur is not None:
            cur["endMs"] = s["endMs"]
        prev_state = s["state"]
    if cur:
        out.append(cur)
    for i, r in enumerate(out):
        r["index"] = i
    return out


def summarize(windows: list[dict], corrections: list[dict] | None = None) -> dict:
    """Everything the app shows and uses, from the raw windows and your corrections."""
    used = smooth(apply_corrections(windows, corrections or []))
    segs = segments(used)
    total = sum(s["endMs"] - s["startMs"] for s in segs) or 1
    share = {st: round(100 * sum(s["endMs"] - s["startMs"] for s in segs if s["state"] == st) / total, 1) for st in STATES}
    return {"segments": segs, "rallies": rallies(segs), "share": share,
            "smoothed": sum(1 for w in used if w.get("smoothed")), "corrected": sum(1 for w in used if w.get("byYou"))}


def state_at(segs: list[dict], ms: int) -> str | None:
    for s in segs:
        if s["startMs"] <= ms < s["endMs"]:
            return s["state"]
    return None
