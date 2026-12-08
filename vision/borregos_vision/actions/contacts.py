"""Ball-contact candidates from the ball trajectory of a stored analysis.

A contact changes the ball's velocity abruptly; flight under gravity changes it smoothly. For every frame with a
seen ball (detected, recovered or interpolated — never «predicted only») the velocity is fitted on the ball
positions of the previous ~0.13 s and of the next ~0.13 s (frames with no ball are skipped, up to 0.4 s, so a
contact hidden behind a player is still found). The change |v_after − v_before|, in pixels per second relative to
the picture height, scores the frame; local maxima above the threshold, at least 0.25 s apart, are candidates.

Each candidate is tied to the nearest player (the ball inside the player's box enlarged sideways and upwards: sets,
attacks and blocks happen above the head) and to a side of the court (the player's feet, through the court
calibration). Candidates with nobody near are kept as «sin jugador» (a bounce, the net, the antenna…): they are
not actions, but phase 3 uses them to find where the ball landed.

Single camera: the image velocity of a far ball is smaller than that of a near ball, so far contacts are found
less reliably; a contact while the ball is hidden for longer than 0.4 s is not found.
"""
from __future__ import annotations

import math

import numpy as np

SEEN = ("det", "roi", "interp")
THRESHOLD = 0.09      # velocity change, in picture heights per second
MIN_GAP_S = 0.25
FIT_S = 0.13
REACH_S = 0.4


def _fit(t: np.ndarray, xy: np.ndarray) -> np.ndarray | None:
    if len(t) < 2:
        return None
    tc = t - t.mean()
    den = float((tc ** 2).sum())
    if den <= 0:
        return None
    return (tc[:, None] * (xy - xy.mean(axis=0))).sum(axis=0) / den


def ball_track(frames: list[dict], w: int, h: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """(times in s, positions in px with NaN where unseen, quality 1 = detected / 0.6 = interpolated)."""
    n = len(frames)
    t = np.array([f["ms"] / 1000 for f in frames], dtype=np.float64)
    pos = np.full((n, 2), np.nan)
    q = np.zeros(n)
    for i, f in enumerate(frames):
        b = f.get("b")
        if b and b[5] in SEEN:
            pos[i] = (b[0] * w, b[1] * h)
            q[i] = 0.6 if b[5] == "interp" else 1.0
    return t, pos, q


def find(frames: list[dict], fps: float, w: int, h: int, threshold: float = THRESHOLD) -> list[dict]:
    t, pos, q = ball_track(frames, w, h)
    n = len(frames)
    seen = ~np.isnan(pos[:, 0])
    fit_n = max(2, round(FIT_S * fps))
    reach = max(fit_n, round(REACH_S * fps))
    score = np.zeros(n)
    dv_px = np.zeros(n)
    idx = np.where(seen)[0]
    for k, i in enumerate(idx):
        before = idx[max(0, k - fit_n):k + 1]
        after = idx[k:k + fit_n + 1]
        before = before[before >= i - reach]
        after = after[after <= i + reach]
        if len(before) < 3 or len(after) < 3:
            continue
        v_in = _fit(t[before], pos[before])
        v_out = _fit(t[after], pos[after])
        if v_in is None or v_out is None:
            continue
        dv = float(np.linalg.norm(v_out - v_in))
        dv_px[i] = dv
        score[i] = dv / (threshold * h)
    gap = max(1, round(MIN_GAP_S * fps))
    out = []
    for i in np.where(score >= 1.0)[0]:
        lo, hi = max(0, i - gap), min(n, i + gap + 1)
        if score[i] < score[lo:hi].max():
            continue
        if out and frames[i]["ms"] - out[-1]["ms"] < MIN_GAP_S * 1000:
            if score[i] > out[-1]["_score"]:
                out.pop()
            else:
                continue
        win = slice(max(0, i - fit_n), min(n, i + fit_n + 1))
        quality = float(q[win][seen[win]].mean()) if seen[win].any() else 0.0
        conf = (1 - math.exp(-(score[i] - 0.6))) * (0.5 + 0.5 * quality)
        out.append({"frame": int(frames[i]["f"]), "ms": int(frames[i]["ms"]), "i": int(i), "ball": [round(pos[i][0] / w, 4), round(pos[i][1] / h, 4)],
                    "contactConf": round(max(0.05, min(1.0, conf)), 3), "dv": round(dv_px[i] / h, 3), "_score": float(score[i])})
    for c in out:
        c.pop("_score", None)
    return out


def attribute(c: dict, players: list[list]) -> dict:
    """The player who most likely touched the ball (box enlarged sideways and above the head), the runner-up, and
    the side of the court of that player ("near" / "far" by the feet on the calibrated court, else None)."""
    bx, by = c["ball"]
    scored = []
    for row in players:
        tid, x1, y1, x2, y2 = row[:5]
        bw, bh = x2 - x1, y2 - y1
        if bw <= 0 or bh <= 0:
            continue
        # Distance from the ball to the region where hands can be: the box, 35 % wider, up to 60 % of its height above.
        rx1, rx2, ry1, ry2 = x1 - 0.35 * bw, x2 + 0.35 * bw, y1 - 0.6 * bh, y2
        dx = max(rx1 - bx, 0.0, bx - rx2)
        dy = max(ry1 - by, 0.0, by - ry2)
        d = math.hypot(dx, dy) / bh
        core = math.hypot(max(x1 - bx, 0.0, bx - x2) / bw, max(y1 - 0.25 * bh - by, 0.0, by - y2) / bh)
        s = max(0.0, 1.0 - d / 0.5) * (1.0 / (1.0 + 0.6 * core))
        if s > 0:
            court_y = row[7] if len(row) > 7 else None
            scored.append((s, int(tid), court_y, [x1, y1, x2, y2]))
    scored.sort(key=lambda x: -x[0])
    best = scored[0] if scored else None
    second = scored[1] if len(scored) > 1 else None
    side = side_of(best[2]) if best else None
    # At the net the attacker and the blocker overlap on the picture: if the runner-up is almost as close and stands
    # on the other side, the side is not known (the rally rules then do not rely on it).
    doubt = bool(best and second and second[0] >= 0.8 * best[0] and side is not None and side_of(second[2]) not in (None, side))
    return {"track": best[1] if best else None, "trackConf": round(best[0], 3) if best else 0.0, "box": best[3] if best else None,
            "runnerUp": {"track": second[1], "conf": round(second[0], 3)} if second else None,
            "side": None if doubt else side, "sideDoubt": doubt}


def side_of(court_y) -> str | None:
    """Court y: 0 = far end line, 18 = near end line, net at 9."""
    if court_y is None:
        return None
    return "far" if court_y < 9 else "near"


def rallies(frames: list[dict], cands: list[dict], gap_s: float = 2.5, max_pause_s: float = 4.0) -> list[dict]:
    """Rally windows: candidates separated by a long stretch without the ball (or a long pause) start a new rally."""
    seen_ms = np.array(sorted(f["ms"] for f in frames if f.get("b") and f["b"][5] in SEEN), dtype=np.int64)
    out: list[dict] = []
    cur: list[dict] = []
    for c in cands:
        if cur:
            prev = cur[-1]["ms"]
            lo, hi = np.searchsorted(seen_ms, prev, "right"), np.searchsorted(seen_ms, c["ms"], "left")
            pts = np.concatenate([[prev], seen_ms[lo:hi], [c["ms"]]])
            hole = int(np.diff(pts).max()) if len(pts) > 1 else 0
            if c["ms"] - prev > max_pause_s * 1000 or hole > gap_s * 1000:
                out.append({"startMs": cur[0]["ms"], "endMs": cur[-1]["ms"], "ids": [x["id"] for x in cur]})
                cur = []
        cur.append(c)
    if cur:
        out.append({"startMs": cur[0]["ms"], "endMs": cur[-1]["ms"], "ids": [x["id"] for x in cur]})
    return out
