"""<video>.vision/jugadores.json — who each player track is, as you confirmed it.

    analysis    the analysis the track ids belong to (finishedAt)
    groupTeams  colour group → team ('H' | 'A'), as you said it
    identities  track → {playerId, number, team, how (manual | lectura | continuación), at, anchor {ms, box}}
    rejected    track → numbers you said it is not

A track id only means something for one analysis: after a re-analysis, each identity moves to the new track that has
a box at its anchor moment overlapping the old one (IoU ≥ 0.5), or is dropped (and counted) if none does.

`suggestions` proposes, never assigns: a track that starts shortly after an identified one ends, near where it
ended, in the same colour (the tracker lost the player and picked them up again); and a track whose reading is the
number of an identified player of the same colour.
"""
from __future__ import annotations

import re
from pathlib import Path

from ..errors import VisionError
from ..pipeline import results
from ..store import LOCK, now_iso, read_json, write_json
from . import numbers

ID = re.compile(r"^[A-Za-z0-9-]{1,64}$")
HOWS = ("manual", "lectura", "continuación")
GAP_MS = 3000          # a continuation starts at most this long after the identified track ends
NEAR = 0.12            # …and this close (normalised image distance) to where it ended
IOU_CARRY = 0.5


def file(vdir: Path) -> Path:
    return vdir / "jugadores.json"


def _empty(finished: str | None) -> dict:
    return {"schemaVersion": 1, "analysis": finished, "groupTeams": {}, "identities": {}, "rejected": {}, "notLike": {}}


def _iou(a: list[float], b: list[float]) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def _compute_spans(frames: list[dict]) -> dict[str, dict]:
    """Per track: first / last moment and box, and its middle observation (the anchor)."""
    out: dict[str, dict] = {}
    for f in frames:
        for p in f["p"]:
            k = str(int(p[0]))
            box = [round(v, 5) for v in p[1:5]]
            if k not in out:
                out[k] = {"startMs": f["ms"], "first": box, "endMs": f["ms"], "last": box, "n": 0}
            else:
                out[k]["endMs"], out[k]["last"] = f["ms"], box
            out[k]["n"] += 1
    seen: dict[str, int] = {}
    for f in frames:
        for p in f["p"]:
            k = str(int(p[0]))
            seen[k] = seen.get(k, 0) + 1
            if seen[k] == out[k]["n"] // 2 + 1:
                out[k]["anchor"] = {"ms": f["ms"], "box": [round(v, 5) for v in p[1:5]]}
    return out


def spans(vdir: Path) -> dict[str, dict]:
    """The tracks of the current analysis, cached next to it (reading every frame of a whole match takes a while)."""
    finished = (results.summary(vdir) or {}).get("finishedAt")
    cache = read_json(vdir / "seguimientos.json")
    if cache and cache.get("analysis") == finished:
        return cache["spans"]
    sp = _compute_spans(results.all_frames(vdir))
    write_json(vdir / "seguimientos.json", {"analysis": finished, "spans": sp})
    return sp



def _carry(rec: dict, frames: list[dict], finished: str | None) -> dict:
    """Moves identities to the tracks of a new analysis by their anchor box."""
    by_ms = {f["ms"]: f["p"] for f in frames}
    moved, lost = {}, 0
    for old, ident in rec["identities"].items():
        anchor = ident.get("anchor")
        cands = by_ms.get(anchor["ms"]) if anchor else None
        best = max(((str(int(p[0])), _iou(anchor["box"], p[1:5])) for p in cands or []), key=lambda x: x[1], default=(None, 0.0))
        if best[0] and best[1] >= IOU_CARRY and best[0] not in moved:
            moved[best[0]] = ident
        else:
            lost += 1
    return {**rec, "analysis": finished, "identities": moved, "rejected": {}, "notLike": {}, "carried": {"at": now_iso(), "kept": len(moved), "lost": lost}}


def read(vdir: Path) -> dict:
    a = results.summary(vdir)
    finished = (a or {}).get("finishedAt")
    rec = read_json(file(vdir)) or _empty(finished)
    if rec.get("analysis") != finished and rec["identities"]:
        with LOCK:
            rec = _carry(rec, results.all_frames(vdir), finished)
            write_json(file(vdir), rec)
    elif rec.get("analysis") != finished:
        rec["analysis"] = finished
    return rec


def _anchor(vdir: Path, tid: str) -> dict | None:
    """The middle observation of a track (to find it again after a re-analysis)."""
    return (spans(vdir).get(tid) or {}).get("anchor")


def set_identity(vdir: Path, tid: str, body: dict) -> dict:
    if not str(tid).isdigit():
        raise VisionError("bad_param", "Seguimiento no válido.")
    pid = body.get("playerId")
    if pid is not None and (not isinstance(pid, str) or not ID.match(pid)):
        raise VisionError("bad_param", "playerId no válido.")
    num = body.get("number")
    if num is not None and (not isinstance(num, str) or not re.fullmatch(r"\d{1,2}", num)):
        raise VisionError("bad_param", "El número es de 1 o 2 cifras.")
    team = body.get("team")
    if team not in ("H", "A"):
        raise VisionError("bad_param", "team debe ser H o A.")
    how = body.get("how", "manual")
    if how not in HOWS:
        raise VisionError("bad_param", "how no válido.")
    anchor = _anchor(vdir, str(tid))
    if not anchor:
        raise VisionError("not_found", "Ese seguimiento no está en el análisis.", status=404)
    with LOCK:
        rec = read(vdir)
        # One player is one person at a time: the same player on another track overlapping in time is a conflict.
        sp = spans(vdir)
        me = sp[str(tid)]
        for other, ident in rec["identities"].items():
            o = sp.get(other)
            if other != str(tid) and pid and ident.get("playerId") == pid and o and o["startMs"] <= me["endMs"] and me["startMs"] <= o["endMs"]:
                raise VisionError("conflict", "Ese jugador ya está asignado a otro seguimiento al mismo tiempo.",
                                  f"Seguimiento #{other}: quita esa asignación primero si era un error.", status=409)
        rec["identities"][str(tid)] = {"playerId": pid, "number": num, "team": team, "how": how, "at": now_iso(), "anchor": anchor}
        write_json(file(vdir), rec)
        return rec


def clear_identity(vdir: Path, tid: str, reject: str | None = None, not_like: str | None = None) -> dict:
    """Removes the track's identity; `reject`: «it is not number N»; `not_like`: «it is not the player of track K» (a suggestion said no)."""
    with LOCK:
        rec = read(vdir)
        rec["identities"].pop(str(tid), None)
        if reject:
            if not re.fullmatch(r"\d{1,2}", reject):
                raise VisionError("bad_param", "El número es de 1 o 2 cifras.")
            rec["rejected"].setdefault(str(tid), [])
            if reject not in rec["rejected"][str(tid)]:
                rec["rejected"][str(tid)].append(reject)
        if not_like:
            if not re.fullmatch(r"\d{1,9}", not_like):
                raise VisionError("bad_param", "Seguimiento no válido.")
            links = rec.setdefault("notLike", {}).setdefault(str(tid), [])
            if not_like not in links:
                links.append(not_like)
        write_json(file(vdir), rec)
        return rec


def set_group_team(vdir: Path, group: int, team: str | None) -> dict:
    if group not in (0, 1):
        raise VisionError("bad_param", "Grupo de color no válido.")
    if team not in ("H", "A", None):
        raise VisionError("bad_param", "team debe ser H, A o null.")
    with LOCK:
        rec = read(vdir)
        gt = {k: v for k, v in rec["groupTeams"].items() if k != str(group)}
        if team:
            gt[str(group)] = team
            other = str(1 - group)
            if gt.get(other) == team:  # two colours, two teams
                gt[other] = "A" if team == "H" else "H"
        rec["groupTeams"] = gt
        write_json(file(vdir), rec)
        return rec


def team_of(rec: dict, nums: dict | None, tid: str) -> str | None:
    """A track's team: confirmed identity first, else its colour group (unless its colour is odd)."""
    ident = rec["identities"].get(tid)
    if ident:
        return ident["team"]
    t = (nums or {}).get("tracks", {}).get(tid)
    if not t or t.get("odd"):
        return None
    return rec["groupTeams"].get(str(t["group"]))


def suggestions(vdir: Path, rec: dict, nums: dict | None) -> list[dict]:
    sp_all = spans(vdir)
    tracks = (nums or {}).get("tracks", {})
    out = []
    ident = rec["identities"]
    for tid, sp in sp_all.items():
        if tid in ident or sp["endMs"] - sp["startMs"] < numbers.MIN_TRACK_MS:
            continue
        rejected = set(rec["rejected"].get(tid, []))
        not_like = set(rec.get("notLike", {}).get(tid, []))
        mine = tracks.get(tid, {})
        prop = mine.get("proposal")
        for other, who in ident.items():
            o = sp_all.get(other)
            if not o or other in not_like or (who.get("number") and who["number"] in rejected):
                continue
            same_color = mine.get("group") is not None and tracks.get(other, {}).get("group") == mine.get("group")
            contradicts = prop and who.get("number") and prop["number"] != who["number"] and prop["conf"] >= 0.6
            gap = sp["startMs"] - o["endMs"]
            dx = ((sp["first"][0] + sp["first"][2]) - (o["last"][0] + o["last"][2])) / 2
            dy = (sp["first"][3] - o["last"][3])
            dist = (dx * dx + dy * dy) ** 0.5
            if 0 <= gap <= GAP_MS and dist <= NEAR and not contradicts and (same_color or mine.get("group") is None):
                out.append({"track": tid, "like": other, "playerId": who.get("playerId"), "number": who.get("number"), "team": who["team"],
                            "reason": "continuación", "gapMs": gap, "distance": round(dist, 3),
                            "score": round((1 - gap / GAP_MS) * 0.5 + (1 - dist / NEAR) * 0.5, 3)})
            elif prop and who.get("number") == prop["number"] and same_color and prop["number"] not in rejected \
                    and not (o["startMs"] <= sp["endMs"] and sp["startMs"] <= o["endMs"]):
                out.append({"track": tid, "like": other, "playerId": who.get("playerId"), "number": who.get("number"), "team": who["team"],
                            "reason": "mismo número", "score": round(prop["conf"], 3)})
    best: dict[str, dict] = {}
    for s in sorted(out, key=lambda s: -s["score"]):
        best.setdefault(s["track"], s)
    return sorted(best.values(), key=lambda s: (-s["score"], int(s["track"])))
