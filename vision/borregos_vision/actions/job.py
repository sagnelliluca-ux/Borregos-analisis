"""The «acciones» job (GPU lane): runs the chosen engine on an analysed Videoteca video and writes chain.json.

Engines («Motor de acciones»):
    pose       ball-contact candidates; the action of each one = pose of its player vs your labelled prototypes
    detector   the action detector over the whole video (sampled), votes per player track; no ball needed
    combined   ball-contact candidates trigger; the detector (only around each contact) and the pose give their
               opinion; the rally rules decide (in the app, packages/domain/src/vision.ts) and doubtful ones go to
               the pending queue

Every score is lowered where the engine is known to be weak: by action (measured on your validation videos when
they exist, «defensa» by default) and on a side camera. The raw scores are kept next to the adjusted ones.
"""
from __future__ import annotations

import time
from pathlib import Path

from .. import ACTION_CLASSES
from ..errors import VisionError
from ..jobs import Ctx
from ..models import active_id
from ..pipeline import calibration, results
from ..store import Paths, now_iso
from . import chain as chain_mod
from . import contacts, detector, engines, examples
from .pose import Prototypes, features, keypoints

ENGINES = ("pose", "detector", "combined")
DEFAULTS = {"engine": "combined", "detector": None, "sampleFps": 10.0, "detConf": 0.25, "contactThreshold": contacts.THRESHOLD}
WEAK_BY_DEFAULT = {"defense": 0.8}
VIEW_FACTOR = {"fondo": 1.0, "lateral": 0.85, "desconocida": 0.95}
W_DET, W_POSE, SINGLE = 0.55, 0.45, 0.85


def options(body: dict) -> dict:
    q = {**DEFAULTS, **{k: v for k, v in (body or {}).items() if k in DEFAULTS}}
    if q["engine"] not in ENGINES:
        raise VisionError("bad_param", "Motor de acciones desconocido (pose, detector o combinado).")
    for k, lo, hi in (("sampleFps", 1, 30), ("detConf", 0.01, 0.95), ("contactThreshold", 0.02, 0.5)):
        try:
            q[k] = float(q[k])
        except (TypeError, ValueError):
            raise VisionError("bad_param", f"{k}: no es un número válido.")
        if not lo <= q[k] <= hi:
            raise VisionError("bad_param", f"{k}: debe estar entre {lo} y {hi}.")
    return q


def default_detector(p: Paths) -> str | None:
    """Your active action version if there is one, else VolleyVision's original if downloaded."""
    vid = active_id(p, "acciones")
    if vid:
        return f"acciones:{vid}"
    return "vv-original" if engines.path(p, "vv-original").exists() else None


def view_of(cal: dict | None) -> str:
    """«fondo» (camera behind an end line: the court runs up the picture) or «lateral», from the calibration."""
    if not cal or not cal.get("corners") or len(cal["corners"]) != 4:
        return "desconocida"
    c = cal["corners"]
    fx, fy = (c[0][0] + c[1][0]) / 2, (c[0][1] + c[1][1]) / 2
    nx, ny = (c[2][0] + c[3][0]) / 2, (c[2][1] + c[3][1]) / 2
    return "fondo" if abs(ny - fy) >= abs(nx - fx) else "lateral"


def reliability(p: Paths, mode: str, det_key: str | None, view: str) -> dict:
    """Per-action factors: from the evaluation on your validation videos (F1 → 0.5..1), else the known weak spots."""
    per = {c: WEAK_BY_DEFAULT.get(c, 1.0) for c in ACTION_CLASSES}
    source = "conocido"
    key = det_key if mode != "pose" else "pose"
    ev = None
    if key:
        if key.startswith("acciones:"):
            ev = next((c.get("evals", {}).get("mis-videos") for c in engines.own_cards(p) if c["key"] == key), None)
        else:
            ev = (engines.record(p, key).get("evals") or {}).get("mis-videos")
    if ev and ev.get("perClass"):
        source = "mis-videos"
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
    return {"perClass": per, "view": VIEW_FACTOR[view], "viewName": view, "source": source}


def fuse(det: dict | None, pose: dict | None, mode: str) -> dict | None:
    pose_s = None
    if pose:
        k = 0.5 + 0.5 * pose["similarity"]
        pose_s = {c: pose["probs"].get(c, 0.0) * k for c in ACTION_CLASSES}
    if det and pose_s:
        return {c: round(W_DET * det.get(c, 0.0) + W_POSE * pose_s[c], 4) for c in ACTION_CLASSES}
    src = det or pose_s
    if not src:
        return None
    f = SINGLE if mode == "combined" else 1.0  # in the combined engine a single opinion is worth less
    return {c: round(src.get(c, 0.0) * f, 4) for c in ACTION_CLASSES}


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
    cal = calibration.video_calibration(vdir)
    view = view_of(cal)
    flags_all: list[str] = []
    timing: dict[str, float] = {}

    det_key, det_loaded, det_info = None, None, None
    if mode in ("detector", "combined"):
        det_key = q["detector"] or default_detector(p)
        if not det_key:
            raise VisionError("no_model", "No hay ningún detector de acciones.",
                              "Descarga «VolleyVision original» o entrena una versión en Visión → Entrenamiento → Acciones.")
        det_info = engines.resolve_detector(p, det_key)
        ctx.progress(0.03, f"Cargando {det_info['label']}")
        det_loaded = engines.load_detector(p, det_key)

    pose_loaded, protos = None, None
    if mode in ("pose", "combined"):
        if engines.pose_available(p):
            pose_loaded = engines.load_pose(p)
            protos = Prototypes(examples.prototypes(p, pose_loaded.sha256))
            missing = [c for c, n in protos.counts.items() if n == 0]
            if protos.empty:
                pose_loaded = None
            elif missing:
                flags_all.append("sin ejemplos de " + ", ".join(missing))
        if pose_loaded is None:
            if mode == "pose":
                raise VisionError("few_examples", "El motor de pose necesita el modelo de pose y ejemplos con pose.",
                                  f"Descarga el modelo de pose y etiqueta al menos {examples.MIN_EXAMPLES} ejemplos por acción.")
            flags_all.append("sin pose")

    cands: list[dict] = []
    if mode in ("pose", "combined"):
        ctx.progress(0.06, "Buscando contactos con el balón")
        t1 = time.time()
        for c in contacts.find(frames, fps, w, h, q["contactThreshold"]):
            c.update(contacts.attribute(c, players.get(c["frame"], [])))
            c["kind"] = "contacto" if c["track"] is not None else "sin-jugador"
            cands.append(c)
        timing["contactsS"] = round(time.time() - t1, 2)

    if mode == "detector":
        step = max(1, round(fps / q["sampleFps"]))
        wanted = [f["f"] for f in frames[::step]]
        t1 = time.time()
        by_frame = detector.run_frames(det_loaded, str(vpath), wanted, lambda fi: players.get(fi, []), q["detConf"],
                                       progress=lambda f, m: ctx.progress(0.08 + 0.85 * f, m), cancelled=ctx.cancelled)
        timing["detectorS"] = round(time.time() - t1, 2)
        timing["detectorFrames"] = len(by_frame)
        for e in detector.vote_tracks(by_frame, frame_ms, fps / step):
            side = None if e["sideDoubt"] else contacts.side_of(e["courtY"])
            cands.append({"kind": "detector", "frame": e["frame"], "ms": e["ms"], "ball": None, "contactConf": None, "track": e["track"],
                          "trackConf": 1.0, "box": e["box"], "runnerUp": None, "side": side, "sideDoubt": e["sideDoubt"], "det": e["det"], "hits": e["hits"]})

    if mode == "combined" and det_loaded is not None:
        before, after, stride = round(0.5 * fps), round(0.25 * fps), max(1, round(fps / 15))
        windows = {}
        for c in cands:
            if c["kind"] == "contacto":
                windows[c["frame"]] = [fi for fi in range(c["frame"] - before, c["frame"] + after + 1, stride) if fi in frame_ms]
        wanted = sorted({fi for ws in windows.values() for fi in ws})
        t1 = time.time()
        by_frame = detector.run_frames(det_loaded, str(vpath), wanted, lambda fi: players.get(fi, []), q["detConf"],
                                       progress=lambda f, m: ctx.progress(0.1 + 0.5 * f, m), cancelled=ctx.cancelled)
        timing["detectorS"] = round(time.time() - t1, 2)
        timing["detectorFrames"] = len(by_frame)
        for c in cands:
            if c["kind"] == "contacto":
                c["det"] = detector.window_scores(by_frame, windows[c["frame"]], c["track"], c["ball"])

    if pose_loaded is not None:
        t1 = time.time()
        _poses(ctx, p, vpath, cands, players, protos, pose_loaded, w, h, fps)
        timing["poseS"] = round(time.time() - t1, 2)

    rel = reliability(p, mode, det_key, view)
    for k, c in enumerate(cands):
        c["id"] = f"c{k + 1:04d}"
        c.setdefault("det", None)
        c.setdefault("pose", None)
        flags = []
        raw = fuse(c.get("det"), c.get("pose"), mode) if c["kind"] != "sin-jugador" else None
        c["raw"] = raw
        if raw:
            c["scores"] = {a_: round(v * rel["perClass"][a_] * rel["view"], 4) for a_, v in raw.items()}
            top = max(raw, key=raw.get)
            if rel["perClass"][top] < 0.85:
                flags.append("clase débil")
        else:
            c["scores"] = None
        if view == "lateral":
            flags.append("vista lateral")
        if mode == "combined" and c["kind"] == "contacto":
            if c.get("det") is None:
                flags.append("sin detector")
            if c.get("pose") is None:
                flags.append("sin pose")
        if c.get("sideDoubt"):
            flags.append("lado dudoso")
        elif c.get("side") is None and c["kind"] != "sin-jugador":
            flags.append("lado desconocido")
        if c.get("runnerUp") and c["runnerUp"]["conf"] >= 0.8 * (c.get("trackConf") or 0):
            flags.append("dos jugadores cerca")
        c["flags"] = flags
        c.pop("i", None)
    cands.sort(key=lambda c: c["ms"])
    rallies = contacts.rallies(frames, [c for c in cands if c["kind"] != "sin-jugador"])
    ch = {
        "schemaVersion": chain_mod.SCHEMA, "videoId": vid, "createdAt": now_iso(),
        "engine": {"mode": mode, "detector": {"key": det_key, "label": det_info["label"], "sha256": det_info["sha256"], "imgsz": det_info["imgsz"]} if det_info else None,
                   "pose": {"sha256": pose_loaded.sha256, "prototypes": protos.counts} if pose_loaded is not None else None},
        "analysis": {"modelVersion": a["model"]["version"], "finishedAt": a.get("finishedAt")},
        "video": {"width": w, "height": h, "fps": fps}, "view": view, "calibrated": bool(cal), "reliability": rel, "params": q,
        "flags": flags_all, "candidates": cands, "rallies": rallies,
        "stats": {"candidates": len(cands), "contacts": sum(1 for c in cands if c["kind"] == "contacto"),
                  "withoutPlayer": sum(1 for c in cands if c["kind"] == "sin-jugador"), "detectorEvents": sum(1 for c in cands if c["kind"] == "detector"),
                  "rallies": len(rallies), "seconds": round(time.time() - t0, 1), **timing},
    }
    chain_mod.write(vdir, ch)
    return {"videoId": vid, "engine": mode, "candidates": len(cands), "rallies": len(rallies), "seconds": ch["stats"]["seconds"]}


def _poses(ctx: Ctx, p: Paths, vpath: Path, cands: list[dict], players: dict, protos: Prototypes, loaded, w: int, h: int, fps: float) -> None:
    """Pose of the contact's player on 3 frames around the contact; the probabilities are averaged."""
    need: dict[int, list[tuple[int, list[float]]]] = {}
    offs = (-max(1, round(fps / 15)), 0, max(1, round(fps / 15)))
    for k, c in enumerate(cands):
        if c["kind"] not in ("contacto", "detector") or c.get("track") is None:
            continue
        for o in offs:
            fi = c["frame"] + o
            row = next((r for r in players.get(fi, []) if int(r[0]) == c["track"]), None)
            box = row[1:5] if row else c.get("box")
            if box:
                need.setdefault(fi, []).append((k, box))
    per: dict[int, list[dict]] = {}
    batch_crops, batch_meta = [], []

    def flush():
        if not batch_crops:
            return
        kps = keypoints(loaded, batch_crops, [m[2] for m in batch_meta])
        for (k, crop_wh, _), kp in zip(batch_meta, kps):
            r = protos.classify(features(kp, *crop_wh)) if kp else None
            if r:
                per.setdefault(k, []).append(r)
        batch_crops.clear()
        batch_meta.clear()

    total = len(need)
    for n, (fi, img) in enumerate(detector.iter_frames(str(vpath), list(need), ctx.cancelled)):
        for k, box in need[fi]:
            cx1, cy1, cx2, cy2 = examples.crop_box(box, w, h)
            crop = img[cy1:cy2, cx1:cx2]
            if crop.size == 0:
                continue
            target = (box[0] * w - cx1, box[1] * h - cy1, box[2] * w - cx1, box[3] * h - cy1)
            batch_crops.append(crop)
            batch_meta.append((k, (cx2 - cx1, cy2 - cy1), target))
        if len(batch_crops) >= 16:
            flush()
        if n % 20 == 0:
            ctx.progress(0.62 + 0.33 * n / max(1, total), f"Pose de los jugadores · {n} de {total} fotogramas")
    flush()
    for k, rs in per.items():
        probs = {c: round(sum(r["probs"][c] for r in rs) / len(rs), 4) for c in ACTION_CLASSES}
        cands[k]["pose"] = {"probs": probs, "similarity": round(sum(r["similarity"] for r in rs) / len(rs), 4), "frames": len(rs)}


def compute_poses(ctx: Ctx, p: Paths) -> dict:
    """The «poses» job: keypoints of every example not yet read by the current pose model."""
    import cv2

    loaded = engines.load_pose(p)
    todo = examples.missing_pose(p, loaded.sha256)
    done = {}
    for i in range(0, len(todo), 16):
        chunk = todo[i:i + 16]
        crops, targets, keep = [], [], []
        for e in chunk:
            img = cv2.imread(str(p.examples_dir / f"{e['id']}.jpg"))
            if img is None:
                continue
            cx1, cy1 = e["crop"][0], e["crop"][1]
            targets.append((e["box"][0] * e["w"] - cx1, e["box"][1] * e["h"] - cy1, e["box"][2] * e["w"] - cx1, e["box"][3] * e["h"] - cy1))
            crops.append(img)
            keep.append(e)
        for e, kp in zip(keep, keypoints(loaded, crops, targets)):
            done[e["id"]] = (kp, loaded.sha256)
        ctx.progress(min(0.99, (i + len(chunk)) / max(1, len(todo))), f"Pose de los ejemplos · {i + len(chunk)} de {len(todo)}")
    examples.set_keypoints(p, done)
    return {"examples": len(done), "withPose": sum(1 for kp, _ in done.values() if kp)}
