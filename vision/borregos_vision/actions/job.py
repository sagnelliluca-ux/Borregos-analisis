"""The «acciones» job (GPU lane): runs the chosen engine on an analysed Videoteca video and writes chain.json.

The only action model is volleyball_analytics' detector (stack «acciones»). Two ways to run it:
    combined   ball-contact candidates trigger and the detector names the action around each contact; the rally
               rules decide the sequence (in the app, packages/domain/src/vision.ts) and what stays ambiguous goes to
               the pending queue. A light sweep of the rest of the rallies looks for strong actions without a contact:
               those are only shown as pending («posible acción sin contacto»), never counted by themselves.
    detector   the detector over the whole video (sampled), votes per player track; no ball needed

The game state (gamestate.json, from the analysis) is the gate: rallies are its service → no-play stretches, and a
contact during «sin juego» (warm-up, a ball bouncing after the point) is not an action («fuera de juego»).

Every score is lowered where the engine is known to be weak: by action (measured on your validation videos when
they exist, «defensa» by default) and on a side camera. The raw scores are kept next to the adjusted ones, and
every detector's own opinion is kept on the candidate (`dets`).
"""
from __future__ import annotations

import time
from pathlib import Path

from .. import ACTION_CLASSES
from ..errors import VisionError
from ..jobs import Ctx
from ..pipeline import calibration, results
from ..store import Paths, now_iso
from . import chain as chain_mod
from .. import gamestate
from . import contacts, detector, engines

ENGINES = ("detector", "combined")
DEFAULTS = {"engine": "combined", "detector": None, "detectors": None, "sampleFps": 10.0, "detConf": 0.25,
            "contactThreshold": contacts.THRESHOLD, "scanFps": 4.0, "noContactMin": 0.6}
MAX_DETECTORS = 4
WEAK_BY_DEFAULT = {"defense": 0.8}
VIEW_FACTOR = {"fondo": 1.0, "lateral": 0.85, "desconocida": 0.95}
SINGLE = 1.0             # one action model: its own reliability (×0.8 until validated) is applied separately
OPINION_MIN = 0.3        # an engine «has an opinion» on a contact when its best action scores at least this
NO_CONTACT_GAP_MS = 400  # a detector event this close to a contact of the same player is that contact, not a new one


def options(body: dict) -> dict:
    q = {**DEFAULTS, **{k: v for k, v in (body or {}).items() if k in DEFAULTS}}
    if q["engine"] not in ENGINES:
        raise VisionError("bad_param", "Modo desconocido (combinado o detector).")
    for k, lo, hi in (("sampleFps", 1, 30), ("detConf", 0.01, 0.95), ("contactThreshold", 0.02, 0.5), ("scanFps", 0, 10), ("noContactMin", 0.3, 0.95)):
        try:
            q[k] = float(q[k])
        except (TypeError, ValueError):
            raise VisionError("bad_param", f"{k}: no es un número válido.")
        if not lo <= q[k] <= hi:
            raise VisionError("bad_param", f"{k}: debe estar entre {lo} y {hi}.")
    d = q["detectors"]
    if d is not None:
        if not isinstance(d, list) or not all(isinstance(x, str) and x for x in d):
            raise VisionError("bad_param", "detectors: debe ser una lista de motores.")
        q["detectors"] = list(dict.fromkeys(d))
        if len(q["detectors"]) > MAX_DETECTORS:
            raise VisionError("bad_param", f"Elige como máximo {MAX_DETECTORS} detectores.")
    return q


def detector_keys_of(p: Paths, q: dict) -> list[str]:
    """The detector of the run: the stack's action model (the only one)."""
    k = default_detector(p)
    return [k] if k else []


def default_detector(p: Paths) -> str | None:
    """The stack's action model, if downloaded."""
    return engines.KEY if engines.available(p) else None


def view_of(cal: dict | None) -> str:
    """«fondo» (camera behind an end line: the court runs up the picture) or «lateral», from the calibration."""
    if not cal or not cal.get("corners") or len(cal["corners"]) != 4:
        return "desconocida"
    c = cal["corners"]
    fx, fy = (c[0][0] + c[1][0]) / 2, (c[0][1] + c[1][1]) / 2
    nx, ny = (c[2][0] + c[3][0]) / 2, (c[2][1] + c[3][1]) / 2
    return "fondo" if abs(ny - fy) >= abs(nx - fx) else "lateral"


def _engine_factors(p: Paths, key: str) -> tuple[dict, bool, float]:
    """Per-action factors of the action model: from its evaluation on your validation videos (F1 → 0.5..1), else the
    known weak spots times its `unvalidated` factor (trained on TV broadcasts: ×0.8 until your validation exists).
    Returns (factors, measured, unvalidated factor applied)."""
    per = {c: WEAK_BY_DEFAULT.get(c, 1.0) for c in ACTION_CLASSES}
    ev = engines.evals(p).get("mis-videos")
    if not (ev and ev.get("perClass")):
        f = engines.stack.MODELS[engines.KEY].get("unvalidated", 1.0)
        return {c: round(v * f, 3) for c, v in per.items()}, False, f
    for c in ACTION_CLASSES:
        m = ev["perClass"].get(c)
        if m is None:
            continue
        if "f1" in m:
            f1 = m["f1"]
        else:
            pr, rc = m.get("precision") or 0.0, m.get("recall") or 0.0
            f1 = 2 * pr * rc / (pr + rc) if pr + rc else 0.0
        per[c] = round(min(1.0, max(0.5, 0.5 + 0.5 * f1)), 3)
    return per, True, 1.0


def reliability(p: Paths, mode: str, det_keys: list[str] | str | None, view: str) -> dict:
    """Per-action factors of the run (the mean over the detectors, today only the stack's action model)."""
    if isinstance(det_keys, str) or det_keys is None:
        det_keys = [det_keys] if det_keys else []
    keys = list(det_keys) or [engines.KEY]
    found = [_engine_factors(p, k) for k in keys] or [({c: WEAK_BY_DEFAULT.get(c, 1.0) for c in ACTION_CLASSES}, False, 1.0)]
    per = {c: round(sum(f[c] for f, _, _ in found) / len(found), 3) for c in ACTION_CLASSES}
    measured = sum(1 for _, m, _ in found if m)
    source = "mis-videos" if measured == len(found) else ("en parte mis-videos" if measured else "conocido")
    unval = round(sum(u for _, _, u in found) / len(found), 3)
    return {"perClass": per, "view": VIEW_FACTOR[view], "viewName": view, "source": source, "unvalidated": unval,
            "unvalidatedEngines": [k for k, (_, _, u) in zip(keys, found) if u < 1.0]}


def fuse_detectors(dets: dict[str, dict | None], partial: dict[str, dict]) -> dict | None:
    """One detector opinion from several. Only engines that saw an action around the contact give an opinion (one
    that saw nothing abstains: the contact already says something happened, the engines say what). Per action, the
    mean of those engines — an engine that only half covers an action (volleyball_analytics has no dig) abstains on
    it unless it saw it. The result keeps the strongest engine's confidence that there was an action, so two engines
    that disagree give two close scores (pending), never a weak contact that is silently dropped."""
    seen = {k: d for k, d in dets.items() if d is not None}
    if not seen:
        return None
    have = {k: d for k, d in seen.items() if max(d.values(), default=0.0) > 0.0}
    if not have:
        return {c: 0.0 for c in ACTION_CLASSES}
    out = {}
    for c in ACTION_CLASSES:
        vals = [d.get(c, 0.0) for k, d in have.items() if not (c in partial.get(k, {}) and d.get(c, 0.0) == 0.0)]
        out[c] = sum(vals) / len(vals) if vals else 0.0
    top = max(out.values())
    strongest = max(max(d.values()) for d in have.values())
    k = strongest / top if top > 0 else 1.0
    return {c: round(min(1.0, v * k), 4) for c, v in out.items()}


def fuse(det: dict | None) -> dict | None:
    """The action scores of a candidate, over every action class (None when the detector gave no opinion)."""
    if not det:
        return None
    return {c: round(det.get(c, 0.0) * SINGLE, 4) for c in ACTION_CLASSES}


def opinions(c: dict, infos: dict[str, dict]) -> list[dict]:
    """Each engine's best action on this candidate (when it has an opinion), for the disagreement check."""
    out = []
    for k, d in (c.get("dets") or {}).items():
        if d and max(d.values()) >= OPINION_MIN:
            top = max(d, key=d.get)
            out.append({"engine": k, "label": infos[k]["label"], "class": top, "score": round(d[top], 4)})
    return out


def dig_by(c: dict, infos: dict[str, dict]) -> list[str]:
    """The engines that saw «defense» on this candidate and can tell a dig (not only a reception)."""
    return [infos[k]["label"] for k, d in (c.get("dets") or {}).items()
            if d and d.get("defense", 0.0) >= OPINION_MIN and "defense" not in (infos[k].get("partial") or {})]


def finish_candidate(c: dict, cid: str, *, rel: dict, fac: dict, partial: dict, view: str, mode: str, in_play: bool,
                     infos: dict, det_keys: list[str]) -> dict:
    """A contact or detector event → a candidate of chain.json: its id, raw and adjusted scores, and the flags that
    send it to pending. Shared by the job (a whole video) and the live mode (one contact at a time).

    Each engine's opinion is lowered by its own factors before fusing: an action only one engine saw carries that
    engine's reliability (e.g. ×0.8 for an imported engine not yet validated on your videos), not the average."""
    c["id"] = cid
    c.setdefault("det", None)
    flags = list(c.pop("preFlags", []))
    raw = fuse(c.get("det")) if c["kind"] != "sin-jugador" else None
    c["raw"] = raw
    if raw:
        dets = c.get("dets") or ({det_keys[0]: c["det"]} if c.get("det") and det_keys else {})
        det_adj = fuse_detectors({k_: ({a_: v * fac[k_][a_] for a_, v in d.items()} if d else d) for k_, d in dets.items()}, partial) if dets else None
        adj = fuse(det_adj) or {}
        c["scores"] = {a_: round(adj.get(a_, 0.0) * rel["view"], 4) for a_ in raw}
        top = max(raw, key=raw.get)
        if rel["perClass"][top] / rel.get("unvalidated", 1.0) < 0.85:  # weak by itself, not only «not validated yet»
            flags.append("clase débil")
    else:
        c["scores"] = None
    if view == "lateral":
        flags.append("vista lateral")
    if mode == "combined" and c["kind"] == "contacto" and c.get("det") is None:
        flags.append("sin detector")
    if not in_play:
        flags.append("fuera de juego")
    if c.get("sideDoubt"):
        flags.append("lado dudoso")
    elif c.get("side") is None and c["kind"] != "sin-jugador":
        flags.append("lado desconocido")
    if c.get("runnerUp") and c["runnerUp"]["conf"] >= 0.8 * (c.get("trackConf") or 0):
        flags.append("dos jugadores cerca")
    if c["kind"] != "sin-jugador":
        c["opinions"] = opinions(c, infos)
        if len({o["class"] for o in c["opinions"]}) > 1:
            flags.append("motores en desacuerdo")
        c["digBy"] = dig_by(c, infos)
    c["flags"] = flags
    c.pop("i", None)
    return c


def _ball_missing(f: dict | None) -> bool:
    b = (f or {}).get("b")
    return not b or (len(b) > 5 and b[5] == "pred")


def run(ctx: Ctx, p: Paths, videos_dir: Path) -> dict:
    t0 = time.time()
    q = options(ctx.params)
    vid = ctx.params["videoId"]
    vpath = results.video_file(videos_dir, vid)
    vdir = results.vision_dir(videos_dir, vid)
    a = results.summary(vdir)
    if not a:
        raise VisionError("not_analyzed", "Este video todavía no está analizado.", "Analiza primero el video (balón y jugadores).", status=409)
    mode = q["engine"]
    ctx.progress(0.01, "Leyendo el análisis")
    frames = results.all_frames(vdir)
    if not frames:
        raise VisionError("empty_video", "El análisis no tiene fotogramas.")
    w, h = a["video"]["width"], a["video"]["height"]
    fps = float(a["video"].get("fps") or 30.0)
    players = {f["f"]: f["p"] for f in frames}
    frame_ms = {f["f"]: f["ms"] for f in frames}
    by_f = {f["f"]: f for f in frames}
    cal = calibration.video_calibration(vdir)
    view = view_of(cal)
    flags_all: list[str] = []
    timing: dict[str, float] = {}

    det_keys = detector_keys_of(p, q) if mode in ("detector", "combined") else []
    infos: dict[str, dict] = {}
    loadeds: dict = {}
    if mode in ("detector", "combined"):
        if not det_keys:
            raise VisionError("no_model", "Falta el modelo de acciones.", "Descarga «Acciones» en Visión → Modelos.")
        for k in det_keys:
            infos[k] = engines.info(p, k)
        for k in det_keys:
            ctx.progress(0.03, f"Cargando {infos[k]['label']}")
            loadeds[k] = engines.load_detector(p, k)
    partial = {k: infos[k].get("partial") or {} for k in det_keys}
    dig_covered = any("defense" not in partial[k] for k in det_keys)

    if mode != "detector" and not dig_covered:
        flags_all.append("defensa sin cubrir")
    for k in det_keys:
        if infos[k].get("unvalidated", 1.0) < 1.0 and not _engine_factors(p, k)[1]:
            flags_all.append(f"{infos[k]['label']}: sin validar en tus videos (cuenta ×{infos[k]['unvalidated']})")
    # The game state (from the analysis) gates: only service / play count, rallies are its stretches.
    gs = gamestate.read(vdir)
    gs_segs = (gs or {}).get("segments") or []
    if not gs:
        flags_all.append("sin estado de juego")

    def in_play(ms: int) -> bool:
        return not gs_segs or gamestate.segments.state_at(gs_segs, ms) in ("service", "play", None)

    cands: list[dict] = []
    if mode == "combined":
        ctx.progress(0.06, "Buscando contactos con el balón")
        t1 = time.time()
        for c in contacts.find(frames, fps, w, h, q["contactThreshold"]):
            c.update(contacts.attribute(c, players.get(c["frame"], [])))
            c["kind"] = "contacto" if c["track"] is not None else "sin-jugador"
            cands.append(c)
        timing["contactsS"] = round(time.time() - t1, 2)

    aux: dict = {}
    if mode == "detector":
        key = det_keys[0]
        step = max(1, round(fps / q["sampleFps"]))
        wanted = [f["f"] for f in frames[::step]]
        t1 = time.time()
        by_frame = detector.run_frames_multi({key: loadeds[key]}, str(vpath), wanted, lambda fi: players.get(fi, []), q["detConf"],
                                             progress=lambda f, m: ctx.progress(0.08 + 0.85 * f, m), cancelled=ctx.cancelled, aux=aux)[key]
        timing["detectorS"] = round(time.time() - t1, 2)
        timing["detectorFrames"] = len(by_frame)
        for e in detector.vote_tracks(by_frame, frame_ms, fps / step):
            side = None if e["sideDoubt"] else contacts.side_of(e["courtY"])
            cands.append({"kind": "detector", "frame": e["frame"], "ms": e["ms"], "ball": None, "contactConf": None, "track": e["track"],
                          "trackConf": 1.0, "box": e["box"], "runnerUp": None, "side": side, "sideDoubt": e["sideDoubt"], "det": e["det"],
                          "dets": {key: e["det"]}, "hits": e["hits"]})

    scan: list[int] = []
    if mode == "combined" and loadeds:
        before, after, stride = round(0.5 * fps), round(0.25 * fps), max(1, round(fps / 15))
        windows = {}
        for c in cands:
            if c["kind"] == "contacto":
                windows[c["frame"]] = [fi for fi in range(c["frame"] - before, c["frame"] + after + 1, stride) if fi in frame_ms]
        in_window = {fi for ws in windows.values() for fi in ws}
        if q["scanFps"] > 0:
            sstep = max(1, round(fps / q["scanFps"]))
            scan = [f["f"] for f in frames[::sstep] if f["f"] not in in_window and in_play(f["ms"])]
        wanted = sorted(in_window | set(scan))
        t1 = time.time()
        by = detector.run_frames_multi(loadeds, str(vpath), wanted, lambda fi: players.get(fi, []), q["detConf"],
                                       progress=lambda f, m: ctx.progress(0.1 + 0.5 * f, m), cancelled=ctx.cancelled, aux=aux,
                                       label=" + ".join(infos[k]["label"] for k in det_keys))
        timing["detectorS"] = round(time.time() - t1, 2)
        timing["detectorFrames"] = len(wanted)
        timing["windowFrames"] = len(in_window)
        timing["scanFrames"] = len(scan)
        for c in cands:
            if c["kind"] == "contacto":
                c["dets"] = {k: detector.window_scores(by[k], windows[c["frame"]], c["track"], c["ball"]) for k in det_keys}
                c["det"] = fuse_detectors(c["dets"], partial)
        if scan:
            cands += _no_contact(by, aux, scan, frame_ms, fps / max(1, round(fps / q["scanFps"])), q["noContactMin"], cands, infos)

    rel = reliability(p, mode, det_keys, view)
    fac = {k: _engine_factors(p, k)[0] for k in det_keys}
    out_of_play: list[str] = []
    for k, c in enumerate(cands):
        finish_candidate(c, f"c{k + 1:04d}", rel=rel, fac=fac, partial=partial, view=view, mode=mode, in_play=in_play(c["ms"]),
                         infos=infos, det_keys=det_keys)
        if "fuera de juego" in c["flags"]:
            out_of_play.append(c["id"])
    cands.sort(key=lambda c: c["ms"])
    in_seq = [c for c in cands if c["kind"] not in ("sin-jugador", "sin-contacto") and c["id"] not in out_of_play]
    if gs and gs.get("rallies"):
        # Rallies from the game state: service → the next «sin juego» (±0.3 s for contacts on the edges).
        rallies = [{"startMs": r["startMs"], "endMs": r["endMs"], "serviceMs": r.get("serviceMs"), "flags": r.get("flags") or [],
                    "ids": [c["id"] for c in in_seq if r["startMs"] - 300 <= c["ms"] <= r["endMs"] + 300]} for r in gs["rallies"]]
        rallies = [r for r in rallies if r["ids"]]
    else:
        rallies = contacts.rallies(frames, in_seq)
    _attach_no_contact(rallies, [c for c in cands if c["id"] not in out_of_play])
    aux_frames = sorted({fi for d in aux.values() for fi in d})
    dinfo = [{"key": k, "label": infos[k]["label"], "sha256": infos[k]["sha256"], "imgsz": infos[k]["imgsz"], "origin": infos[k].get("origin"),
              "partial": infos[k].get("partial") or {}} for k in det_keys]
    ch = {
        "schemaVersion": chain_mod.SCHEMA, "videoId": vid, "createdAt": now_iso(),
        "engine": {"mode": mode, "detector": ({k_: v for k_, v in dinfo[0].items() if k_ in ("key", "label", "sha256", "imgsz")} if dinfo else None),
                   "detectors": dinfo, "digCovered": dig_covered,
                   "gameState": {"sha256": ((gs or {}).get("model") or {}).get("sha256"), "rallies": len((gs or {}).get("rallies") or [])} if gs else None},
        "analysis": {"modelVersion": a["model"]["version"], "finishedAt": a.get("finishedAt")},
        "video": {"width": w, "height": h, "fps": fps}, "view": view, "calibrated": bool(cal), "reliability": rel, "params": q,
        "flags": flags_all, "candidates": cands, "rallies": rallies, "outOfPlay": out_of_play,
        "stats": {"candidates": len(cands), "contacts": sum(1 for c in cands if c["kind"] == "contacto"),
                  "withoutPlayer": sum(1 for c in cands if c["kind"] == "sin-jugador"), "detectorEvents": sum(1 for c in cands if c["kind"] == "detector"),
                  "noContact": sum(1 for c in cands if c["kind"] == "sin-contacto"), "outOfPlay": len(out_of_play),
                  "auxBallFrames": len(aux_frames), "auxBallWhereMineMissing": sum(1 for fi in aux_frames if _ball_missing(by_f.get(fi))),
                  "rallies": len(rallies), "seconds": round(time.time() - t0, 1), **timing},
    }
    chain_mod.write(vdir, ch)
    return {"videoId": vid, "engine": mode, "candidates": len(cands), "rallies": len(rallies), "seconds": ch["stats"]["seconds"]}


def _no_contact(by: dict, aux: dict, scan: list[int], frame_ms: dict, sweep_fps: float, min_score: float,
                cands: list[dict], infos: dict) -> list[dict]:
    """Strong detector events in the sweep that no ball contact explains: «posible acción sin contacto»."""
    contacts_ = [c for c in cands if c["kind"] == "contacto"]
    events: list[dict] = []
    for key, frames_ in by.items():
        sub = {fi: frames_[fi] for fi in scan if fi in frames_}
        for e in detector.vote_tracks(sub, frame_ms, sweep_fps, min_hits=2, window_s=0.6):
            if max(e["det"].values()) < min_score:
                continue
            if any(abs(c["ms"] - e["ms"]) <= NO_CONTACT_GAP_MS and (c["track"] == e["track"] or c["track"] is None) for c in contacts_):
                continue
            twin = next((x for x in events if x["track"] == e["track"] and abs(x["ms"] - e["ms"]) <= 300), None)
            if twin:
                twin["dets"][key] = e["det"]
                if max(e["det"].values()) > max(twin["det"].values()):
                    twin.update({"frame": e["frame"], "ms": e["ms"], "box": e["box"], "det": e["det"]})
                continue
            events.append({"kind": "sin-contacto", "frame": e["frame"], "ms": e["ms"], "ball": None, "contactConf": None, "track": e["track"],
                           "trackConf": 1.0, "box": e["box"], "runnerUp": None, "sideDoubt": e["sideDoubt"],
                           "side": None if e["sideDoubt"] else contacts.side_of(e["courtY"]), "det": e["det"], "dets": {key: e["det"]},
                           "hits": e["hits"], "preFlags": ["sin contacto"]})
    for ev in events:
        seen = [infos[k]["label"] for k, d in aux.items()
                if any(_inside(b[1], ev["box"]) for fi, bs in d.items() if abs(frame_ms.get(fi, -10**9) - ev["ms"]) <= 300 for b in bs)]
        if seen:
            ev["preFlags"].append("balón visto por " + ", ".join(seen))
    return events


def _inside(pt: list[float], box: list[float], pad: float = 0.05) -> bool:
    return box[0] - pad <= pt[0] <= box[2] + pad and box[1] - pad <= pt[1] <= box[3] + pad


def _attach_no_contact(rallies: list[dict], cands: list[dict]) -> None:
    """A «sin contacto» candidate is listed with the rally it falls in (it never takes part in the sequence)."""
    for c in cands:
        if c["kind"] != "sin-contacto":
            continue
        r = next((r for r in rallies if r["startMs"] - 500 <= c["ms"] <= r["endMs"] + 500), None)
        if r is not None:
            r["ids"].append(c["id"])
        else:
            rallies.append({"startMs": c["ms"], "endMs": c["ms"], "ids": [c["id"]]})
    rallies.sort(key=lambda r: r["startMs"])
