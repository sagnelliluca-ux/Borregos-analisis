"""Builds the training set of one training job: own reviewed frames + imported datasets, split train/val.

Own frames are split by blocks of 30 s of the same video, not frame by frame: two frames a second apart from a
fixed camera are almost the same picture, and putting one in train and the other in val would inflate the
validation metrics. Imported datasets keep the split chosen by their authors (train → train, valid/test → val).
"""
from __future__ import annotations

import hashlib
from pathlib import Path

import yaml

from . import family_of
from .errors import VisionError
from .labels import read_label_file
from .store import Paths, read_json, write_json

BLOCK_MS = 30_000


def _val_bucket(key: str, seed: int) -> float:
    h = hashlib.sha1(f"{seed}:{key}".encode()).hexdigest()
    return int(h[:8], 16) / 0xFFFFFFFF


def build(p: Paths, build_id: str, *, include_own: bool = True, include_unreviewed: bool = False,
          datasets: list[str] | None = None, val_ratio: float = 0.2, seed: int = 0, family: str = "deteccion") -> dict:
    val_ratio = min(0.5, max(0.05, float(val_ratio)))
    classes = family_of(family)["classes"]
    train: list[str] = []
    val: list[str] = []
    boxes = {c: 0 for c in classes}
    sources = {"own": 0, "imported": {}}

    def count(label: Path):
        for b in read_label_file(label):
            if 0 <= b["c"] < len(classes):
                boxes[classes[b["c"]]] += 1

    # Own frames are labelled with the detection classes; actions are labelled as examples (see actions/examples.py).
    if include_own and family == "deteccion":
        frames = (read_json(p.frames_index, {}) or {}).values()
        ok = {"reviewed"} | ({"prelabeled"} if include_unreviewed else set())
        groups: dict[str, list[str]] = {}
        for f in frames:
            img = p.own_images / f"{f['id']}.jpg"
            if f["status"] not in ok or not img.exists():
                continue
            groups.setdefault(f"{f['videoId']}:{f['ms'] // BLOCK_MS}", []).append(img.as_posix())
            count(p.own_labels / f"{f['id']}.txt")
        keys = sorted(groups)
        if len(keys) == 1:
            # One block only (a short clip): hold out its last frames, never the whole block.
            block = sorted(groups[keys[0]])
            cut = max(1, round(len(block) * val_ratio)) if len(block) > 1 else 0
            train.extend(block[:len(block) - cut])
            val.extend(block[len(block) - cut:])
        else:
            val_keys = {k for k in keys if _val_bucket(k, seed) < val_ratio}
            # Never leave one side empty.
            if not val_keys:
                val_keys = {min(keys, key=lambda k: _val_bucket(k, seed))}
            if val_keys == set(keys):
                val_keys.discard(max(keys, key=lambda k: _val_bucket(k, seed)))
            for k in keys:
                (val if k in val_keys else train).extend(groups[k])
        sources["own"] = sum(len(g) for g in groups.values())

    for did in datasets or []:
        root = p.imported / did / "yolo"
        meta = read_json(p.imported / did / "dataset.json")
        if not meta or not root.exists():
            raise VisionError("not_found", "Uno de los datasets elegidos ya no existe.")
        if (meta.get("family") or "deteccion") != family:
            raise VisionError("bad_param", f"El dataset «{meta.get('name')}» es de otra familia de modelos.",
                              "Elige datasets de la misma familia que el modelo que vas a entrenar.")
        n = 0
        for split, out in (("train", train), ("val", val)):
            for img in sorted((root / split / "images").glob("*")):
                out.append(img.as_posix())
                count(root / split / "labels" / f"{img.stem}.txt")
                n += 1
        sources["imported"][did] = n

    if not train:
        raise VisionError("dataset_empty", "No hay imágenes para entrenar.",
                          "Revisa fotogramas en «Etiquetado» (Enter = revisado) o importa un dataset con sus clases asignadas.")
    if not val:
        raise VisionError("dataset_small", "Hacen falta imágenes de validación.",
                          "Agrega fotogramas de otro momento del video u otro video, o importa un dataset.")
    out = p.builds / build_id
    out.mkdir(parents=True, exist_ok=True)
    (out / "train.txt").write_text("\n".join(train) + "\n", encoding="utf-8")
    (out / "val.txt").write_text("\n".join(val) + "\n", encoding="utf-8")
    data = {"path": out.as_posix(), "train": "train.txt", "val": "val.txt", "names": {i: c for i, c in enumerate(classes)}}
    (out / "data.yaml").write_text(yaml.safe_dump(data, allow_unicode=True, sort_keys=False), encoding="utf-8")
    stats = {"id": build_id, "family": family, "train": len(train), "val": len(val), "boxes": boxes, "sources": sources,
             "valRatio": val_ratio, "includeUnreviewed": include_unreviewed}
    write_json(out / "build.json", stats)
    return stats
