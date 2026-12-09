"""Evaluation on your own validation videos — the metric that counts (not the one each dataset author reports).

The validation set = the frames of the videos you reserved for validation, with every action you labelled on them
(acciones/validacion_set/: images, YOLO labels with the action classes, data.yaml). It is rebuilt before each
evaluation, so new examples count immediately.

- The action model of the stack (volleyball_analytics): precision, recall and mAP50 per action, with Ultralytics' own
  validation in the model's classes (a box counts if it overlaps the labelled player and names the right action;
  «receive» is our defense/reception, so your digs count as misses: the model cannot see them).
"""
from __future__ import annotations

import shutil

import yaml

from .. import ACTION_CLASSES, gpu
from ..errors import VisionError
from ..jobs import Cancelled, Ctx
from ..store import Paths
from . import engines, examples


def metrics_of(m, classes) -> dict:
    """Overall and per-class metrics from Ultralytics' DetMetrics."""
    p, r, map50, mapx = (float(v) for v in m.box.mean_results())
    per = {}
    idx = [int(i) for i in getattr(m, "ap_class_index", [])]
    for c, name in enumerate(classes):
        if c in idx:
            cp, cr, c50, cx = (float(v) for v in m.class_result(idx.index(c))[:4])
            per[name] = {"precision": cp, "recall": cr, "map50": c50, "map": cx}
        else:
            per[name] = None  # no instances of this class in the validation set
    return {"metrics": {"precision": p, "recall": r, "map50": map50, "map": mapx}, "perClass": per}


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


def evaluate_detector(p: Paths, key: str = engines.KEY, built: dict | None = None) -> dict:
    from ultralytics import YOLO

    info = engines.info(p, key)
    names = info.get("names")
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


def run(ctx: Ctx, p: Paths) -> dict:
    """The «evaluar acciones» job: the stack's action model on your validation set."""
    keys = [engines.KEY]
    ctx.progress(0.02, "Preparando el conjunto de validación")
    built = build_set(p)
    out = {"set": {k: v for k, v in built.items() if k != "yaml"}, "results": {}}
    for i, key in enumerate(keys):
        if ctx.cancelled():
            raise Cancelled()
        ctx.progress(0.05 + 0.9 * i / max(1, len(keys)), f"Evaluando {key}")
        try:
            out["results"][key] = evaluate_detector(p, key, built)
        except VisionError as e:
            out["results"][key] = {"error": e.to_dict()}
    return out
