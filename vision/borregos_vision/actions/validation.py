"""Evaluation on your own validation videos — the metric that counts (not the one each dataset author reports).

The validation set = the frames of the videos you reserved for validation, with every action you labelled on them
(acciones/validacion_set/: images, YOLO labels with the action classes, data.yaml). It is rebuilt before each
evaluation, so new examples count immediately.

- Detector engines (VolleyVision original, your action versions): precision, recall and mAP50 per action, with
  Ultralytics' own validation (a box counts if it overlaps the labelled player and names the right action).
- Pose prototypes: for each labelled player (box given), the action of the nearest prototype — accuracy per action
  and a confusion table. Prototypes never come from validation videos, so this is a fair test.
"""
from __future__ import annotations

import shutil

import yaml

from .. import ACTION_CLASSES, gpu
from ..errors import VisionError
from ..jobs import Cancelled, Ctx
from ..store import Paths
from . import engines, examples
from .pose import Prototypes, features


def build_set(p: Paths, names: list[str] | None = None, class_map: dict[str, str] | None = None) -> dict:
    """The validation set in the class space of the model to evaluate: `names` are the model's classes in index order
    and `class_map` translates them to ours (volleyball_analytics: «receive» → defense). Without them, ours."""
    names = list(names or ACTION_CLASSES)
    ours_to_model = {v: k for k, v in (class_map or {}).items()}
    index = {c: names.index(ours_to_model.get(c, c)) for c in ACTION_CLASSES if ours_to_model.get(c, c) in names}
    exs = [e for e in examples.validation_examples(p) if (p.examples_frames / e["frameImage"]).exists()]
    if not exs:
        raise VisionError("no_validation", "Todavía no hay fotogramas de validación.",
                          "Reserva uno o más videos para validación y etiqueta en ellos las acciones visibles (Videoteca → Detecciones → Acciones).")
    root = p.actions / ("validacion_set" if names == list(ACTION_CLASSES) else "validacion_set_" + "-".join(names))
    shutil.rmtree(root, ignore_errors=True)
    (root / "images").mkdir(parents=True)
    (root / "labels").mkdir(parents=True)
    by_frame: dict[str, list[dict]] = {}
    for e in exs:
        by_frame.setdefault(e["frameImage"], []).append(e)
    boxes = {c: 0 for c in ACTION_CLASSES}
    for name, es in by_frame.items():
        shutil.copy2(p.examples_frames / name, root / "images" / name)
        lines = []
        for e in es:
            boxes[e["action"]] += 1
            if e["action"] not in index:  # an action the model has no class for: it can only be missed
                continue
            x1, y1, x2, y2 = e["box"]
            lines.append(f"{index[e['action']]} {(x1 + x2) / 2:.6f} {(y1 + y2) / 2:.6f} {x2 - x1:.6f} {y2 - y1:.6f}")
        (root / "labels" / f"{name.rsplit('.', 1)[0]}.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    data = {"path": root.as_posix(), "train": "images", "val": "images", "names": {i: c for i, c in enumerate(names)}}
    (root / "data.yaml").write_text(yaml.safe_dump(data, allow_unicode=True, sort_keys=False), encoding="utf-8")
    return {"yaml": (root / "data.yaml").as_posix(), "frames": len(by_frame), "boxes": boxes, "videos": len({e["videoId"] for e in exs})}


def evaluate_detector(p: Paths, key: str, built: dict | None = None) -> dict:
    from ultralytics import YOLO

    from ..train_worker import metrics_of

    info = engines.resolve_detector(p, key)
    names = info.get("names") or (engines.ENGINES.get(key) or {}).get("names")
    cmap = info.get("classMap") or {}
    if names and list(names) != list(ACTION_CLASSES):
        built = build_set(p, list(names), cmap)
    else:
        built = built or build_set(p)
    m = YOLO(str(info["path"])).val(data=built["yaml"], imgsz=info["imgsz"], batch=8, conf=0.001, iou=0.6, device=gpu.device(),
                                    plots=False, verbose=False, project=str(p.runs / "validacion-acciones"), name=key.replace(":", "_"), exist_ok=True)
    mnames = {int(k): str(v).lower() for k, v in m.names.items()} if hasattr(m, "names") else {}
    res = metrics_of(m, tuple(mnames[i] for i in sorted(mnames)) if mnames else ACTION_CLASSES)
    per = {c: res["perClass"].get(next((k for k, v in cmap.items() if v == c), c)) for c in ACTION_CLASSES}
    for c, v in per.items():
        if v:
            pr, rc = v["precision"], v["recall"]
            v["f1"] = round(2 * pr * rc / (pr + rc), 4) if pr + rc else 0.0
    out = {"kind": "detector", "metrics": res["metrics"], "perClass": per, "frames": built["frames"], "boxes": built["boxes"], "videos": built["videos"],
           "partial": info.get("partial") or {}}
    engines.save_eval(p, key, "mis-videos", out)
    gpu.free_memory()
    return out


def evaluate_pose(p: Paths) -> dict:
    loaded = engines.load_pose(p)
    protos = Prototypes(examples.prototypes(p, loaded.sha256))
    if protos.empty:
        raise VisionError("few_examples", "No hay ejemplos con pose fuera de los videos de validación.",
                          f"Etiqueta al menos {examples.MIN_EXAMPLES} ejemplos por acción en otros videos.")
    val = [e for e in examples.validation_examples(p) if e.get("poseSha") == loaded.sha256]
    if not val:
        raise VisionError("no_validation", "Los ejemplos de validación todavía no tienen pose.", "Calcula las poses de los ejemplos primero.")
    conf = {c: {d: 0 for d in [*ACTION_CLASSES, "ilegible"]} for c in ACTION_CLASSES}
    for e in val:
        cw, ch = e["crop"][2] - e["crop"][0], e["crop"][3] - e["crop"][1]
        r = protos.classify(features(e["keypoints"], cw, ch)) if e.get("keypoints") else None
        guess = max(r["probs"], key=r["probs"].get) if r else "ilegible"
        conf[e["action"]][guess] += 1
    per = {}
    for c in ACTION_CLASSES:
        n = sum(conf[c].values())
        got = sum(conf[x][c] for x in ACTION_CLASSES)
        tp = conf[c][c]
        pr = tp / got if got else None
        rc = tp / n if n else None
        per[c] = None if not n else {"n": n, "precision": round(pr, 4) if pr is not None else None, "recall": round(rc, 4),
                                     "f1": round(2 * pr * rc / (pr + rc), 4) if pr and rc else 0.0}
    total = sum(sum(v.values()) for v in conf.values())
    acc = sum(conf[c][c] for c in ACTION_CLASSES) / total if total else None
    out = {"kind": "pose", "accuracy": round(acc, 4) if acc is not None else None, "perClass": per, "confusion": conf, "examples": total,
           "prototypes": protos.counts}
    engines.save_eval(p, "pose", "mis-videos", out)
    return out


def run(ctx: Ctx, p: Paths) -> dict:
    """The «evaluar acciones» job: every available engine (or the ones asked) on your validation set."""
    keys = ctx.params.get("engines") or (engines.detector_keys(p) + (["pose"] if engines.pose_available(p) else []))
    ctx.progress(0.02, "Preparando el conjunto de validación")
    built = build_set(p)
    out = {"set": {k: v for k, v in built.items() if k != "yaml"}, "results": {}}
    for i, key in enumerate(keys):
        if ctx.cancelled():
            raise Cancelled()
        ctx.progress(0.05 + 0.9 * i / max(1, len(keys)), f"Evaluando {key}")
        try:
            out["results"][key] = evaluate_pose(p) if key == "pose" else evaluate_detector(p, key, built)
        except VisionError as e:
            out["results"][key] = {"error": e.to_dict()}
    return out
