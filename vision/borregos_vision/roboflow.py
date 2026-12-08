"""Imported datasets (Roboflow Universe or any YOLO-format zip) and their class mapping to ours.

Layout of one imported dataset under datasets/roboflow/<id>/:
    raw/        the zip as extracted (never modified)
    yolo/train|val/images + labels    hard links (or copies) of raw images + labels rewritten with the mapping
    dataset.json                       source, original class names, mapping, counts
"""
from __future__ import annotations

import json
import os
import re
import shutil
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path
from typing import Callable

import yaml

from . import family_of
from .errors import VisionError
from .store import Paths, new_id, now_iso, read_json, write_json

API = os.environ.get("ROBOFLOW_API_URL", "https://api.roboflow.com").rstrip("/")
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}
DEFAULT_REF = "rallyclips/volleyball-tracking-iyfk4/3"


def parse_ref(text: str) -> tuple[str, str, int]:
    """Accepts 'workspace/project/version' or a Roboflow Universe URL (…/workspace/project/dataset/3)."""
    t = (text or "").strip()
    t = re.sub(r"^https?://[^/]+/", "", t)
    parts = [x for x in t.split("/") if x and x not in ("dataset", "model", "browse")]
    if len(parts) >= 3 and parts[2].isdigit():
        return parts[0], parts[1], int(parts[2])
    raise VisionError("bad_ref", "No entiendo esa referencia de Roboflow.",
                      "Escríbela como espacio/proyecto/versión, por ejemplo rallyclips/volleyball-tracking-iyfk4/3, o pega el enlace del dataset con su versión.")


def _get_json(url: str) -> dict:
    try:
        with urllib.request.urlopen(url, timeout=60) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")[:300]
        if e.code in (401, 403):
            raise VisionError("roboflow_auth", "Roboflow rechazó la clave de API.", "Copia de nuevo la clave en roboflow.com → Settings → API Keys.")
        if e.code == 404:
            raise VisionError("roboflow_not_found", "Roboflow no encuentra ese dataset o esa versión.", "Revisa el espacio, el proyecto y el número de versión.")
        raise VisionError("roboflow", f"Roboflow respondió {e.code}: {body}")
    except urllib.error.URLError as e:
        raise VisionError("network", "No hay conexión con Roboflow.", f"Revisa la conexión a internet ({e.reason}).")


def download(ref: str, api_key: str, dest_zip: Path, *, fmt: str = "yolov11",
             progress: Callable[[float, str], None] = lambda *_: None,
             cancelled: Callable[[], bool] = lambda: False) -> dict:
    if not api_key:
        raise VisionError("roboflow_key", "Falta la clave de API de Roboflow.", "Pégala en «Datasets» → «Clave de Roboflow».")
    ws, project, version = parse_ref(ref)
    url = f"{API}/{urllib.parse.quote(ws)}/{urllib.parse.quote(project)}/{version}/{fmt}?api_key={urllib.parse.quote(api_key)}"
    deadline = time.time() + 600
    while True:
        j = _get_json(url)
        link = (j.get("export") or {}).get("link")
        if link:
            break
        # Roboflow generates the export on first request and reports its progress meanwhile.
        if time.time() > deadline:
            raise VisionError("roboflow_timeout", "Roboflow tardó demasiado en preparar la descarga.", "Inténtalo de nuevo en unos minutos.")
        if cancelled():
            return {"cancelled": True}
        pct = float(j.get("progress") or 0)
        progress(min(0.2, pct * 0.2), "Roboflow está preparando el dataset…")
        time.sleep(3)
    dest_zip.parent.mkdir(parents=True, exist_ok=True)
    with urllib.request.urlopen(link, timeout=120) as r, open(dest_zip, "wb") as f:
        total = int(r.headers.get("Content-Length") or 0)
        done = 0
        while chunk := r.read(1 << 20):
            if cancelled():
                f.close()
                dest_zip.unlink(missing_ok=True)
                return {"cancelled": True}
            f.write(chunk)
            done += len(chunk)
            if total:
                progress(0.2 + 0.6 * done / total, f"Descargando {done >> 20} de {total >> 20} MB")
    return {"workspace": ws, "project": project, "version": version, "format": fmt}


def _names(data_yaml: Path) -> list[str]:
    y = yaml.safe_load(data_yaml.read_text(encoding="utf-8")) or {}
    names = y.get("names") or []
    if isinstance(names, dict):
        names = [names[k] for k in sorted(names, key=lambda k: int(k))]
    return [str(n) for n in names]


_ACTION_WORDS = [
    ("block", r"block|bloqueo"), ("defense", r"defen[cs]e|defensa|\bdig\b|recep|receiv|\bpass\b|bump"),
    ("serve", r"serve|service|saque|servicio"), ("set", r"^set$|\bsetting\b|colocaci|\bset\b"), ("spike", r"spike|attack|ataque|remate|hit"),
]


def guess_family(names: list[str]) -> str:
    """«acciones» when most class names are volleyball actions (block, defense, serve, set, spike…)."""
    hits = sum(1 for n in names if any(re.search(rx, n.lower()) for _, rx in _ACTION_WORDS))
    return "acciones" if names and hits >= max(3, len(names) // 2) else "deteccion"


def guess_mapping(names: list[str], family: str = "deteccion") -> dict[str, str | None]:
    out: dict[str, str | None] = {}
    for i, n in enumerate(names):
        k = n.lower()
        if family == "acciones":
            out[str(i)] = next((c for c, rx in _ACTION_WORDS if re.search(rx, k)), None)
            continue
        if re.search(r"ball|bal[oó]n|volley(?!.*player)", k) and "player" not in k:
            out[str(i)] = "ball"
        elif re.search(r"player|person|jugador|people|athlete", k):
            out[str(i)] = "player"
        elif re.search(r"\bnet\b|\bred\b", k):
            out[str(i)] = "net"
        else:
            out[str(i)] = None
    return out


def read_license(raw: Path) -> str | None:
    """Roboflow exports carry README.roboflow.txt / README.dataset.txt with a «License: …» line."""
    for f in sorted(raw.rglob("README*.txt"), key=lambda q: len(q.parts)):
        try:
            for line in f.read_text(encoding="utf-8", errors="replace").splitlines():
                m = re.match(r"\s*licen[cs]e\s*[:=]\s*(.+)$", line, re.I)
                if m and m.group(1).strip():
                    return m.group(1).strip()[:200]
        except OSError:
            continue
    return None


def import_zip(p: Paths, zip_path: Path, *, name: str, source: dict, progress: Callable[[float, str], None] = lambda *_: None) -> dict:
    did = new_id("d")
    root = p.imported / did
    raw = root / "raw"
    raw.mkdir(parents=True)
    try:
        with zipfile.ZipFile(zip_path) as z:
            for m in z.infolist():
                target = (raw / m.filename).resolve()
                if not str(target).startswith(str(raw.resolve())):  # zip-slip guard
                    raise VisionError("bad_zip", "El zip contiene rutas inválidas.")
            z.extractall(raw)
    except zipfile.BadZipFile:
        shutil.rmtree(root, ignore_errors=True)
        raise VisionError("bad_zip", "El archivo no es un zip válido.")
    yamls = sorted(raw.rglob("data.yaml"), key=lambda q: len(q.parts))
    if not yamls:
        shutil.rmtree(root, ignore_errors=True)
        raise VisionError("bad_zip", "El zip no tiene data.yaml (formato YOLO).", "En Roboflow exporta como «YOLOv11» o «YOLOv8».")
    base = yamls[0].parent
    names = _names(yamls[0])
    family = guess_family(names)
    meta = {"id": did, "name": name, "source": source, "createdAt": now_iso(), "base": str(base.relative_to(root)),
            "names": names, "family": family, "mapping": guess_mapping(names, family),
            # Data that comes from video is split by groups (split.py), never at random.
            "splitMode": "agrupada", "license": read_license(raw)}
    write_json(root / "dataset.json", meta)
    progress(0.5, "Dividiendo por origen y similitud")
    out = apply_mapping(p, did, meta["mapping"], progress=lambda f, m: progress(0.5 + 0.45 * f, m))
    c = out["counts"]
    progress(1.0, f"Importado: {c['train']} imágenes de entrenamiento y {c['val']} de validación")
    return out


def _split_dirs(base: Path) -> dict[str, list[Path]]:
    """Roboflow splits: train / valid / test. valid and test both become our val."""
    out: dict[str, list[Path]] = {"train": [], "val": []}
    for d in base.iterdir() if base.exists() else []:
        if not (d / "images").is_dir():
            continue
        out["train" if d.name.lower() == "train" else "val"].append(d)
    return out


def _images(base: Path) -> list[tuple[str, Path, Path]]:
    """Every image of the export (any split folder): (unique name, image, label file)."""
    out = []
    for split, dirs in _split_dirs(base).items():
        for d in dirs:
            for img in sorted((d / "images").iterdir()):
                if img.suffix.lower() in IMAGE_EXT:
                    out.append((f"{d.name}__{img.name}", img, d / "labels" / f"{img.stem}.txt"))
    return out


def _label_classes(lbl: Path) -> set[int]:
    out = set()
    if lbl.exists():
        for line in lbl.read_text(encoding="utf-8").splitlines():
            parts = line.split()
            if len(parts) >= 5:
                try:
                    out.add(int(float(parts[0])))
                except ValueError:
                    pass
    return out


def _grouped_split(root: Path, meta: dict, items: list[tuple[str, Path, Path]], progress) -> dict[str, str]:
    """Side of every image under the grouped split, computed once and kept in split.json."""
    from .actions import split

    cached = read_json(root / "split.json")
    if cached and cached.get("n") == len(items):
        return cached["sides"]
    names = [n for n, _, _ in items]
    gid, info = split.group(names, [img for _, img, _ in items], progress)
    sides = split.assign(names, gid, [_label_classes(lbl) for _, _, lbl in items], val_ratio=0.15)
    hashes = [split.dhash(img) or 0 for _, img, _ in items] if len(items) <= 30_000 else []
    info["leakage"] = split.leakage(hashes, sides) if hashes else None
    info.update(train=sides.count("train"), val=sides.count("val"), singleGroup=info.get("groups") == 1)
    write_json(root / "split.json", {"n": len(items), "info": info, "sides": dict(zip(names, sides)), "groups": dict(zip(names, gid))})
    return dict(zip(names, sides))


def apply_mapping(p: Paths, did: str, mapping: dict[str, str | None], *, family: str | None = None, split_mode: str | None = None,
                  progress: Callable[[float, str], None] = lambda *_: None) -> dict:
    root = p.imported / did
    meta = read_json(root / "dataset.json")
    if not meta:
        raise VisionError("not_found", "Ese dataset ya no existe.", status=404)
    fam = family or meta.get("family") or "deteccion"
    classes = family_of(fam)["classes"]
    mode = split_mode or meta.get("splitMode") or "autor"
    if mode not in ("agrupada", "autor"):
        raise VisionError("bad_param", "División desconocida (agrupada o del autor).")
    if family and family != meta.get("family"):
        mapping = guess_mapping(meta["names"], fam)  # another family: start again from a fresh guess
    clean = {str(k): (v if v in classes else None) for k, v in mapping.items()}
    target = {k: classes.index(v) for k, v in clean.items() if v}
    out = root / "yolo"
    shutil.rmtree(out, ignore_errors=True)
    counts = {"train": 0, "val": 0, "boxes": {c: 0 for c in classes}, "dropped": 0}
    items = _images(root / meta["base"])
    if mode == "agrupada":
        sides = _grouped_split(root, meta, items, progress)
    else:
        sides = {n: ("train" if n.split("__", 1)[0].lower() == "train" else "val") for n, _, _ in items}
    for split in ("train", "val"):
        (out / split / "images").mkdir(parents=True, exist_ok=True)
        (out / split / "labels").mkdir(parents=True, exist_ok=True)
    for name, img, lbl in items:
        side = sides.get(name, "train")
        dst = out / side / "images" / name
        try:
            os.link(img, dst)
        except OSError:
            shutil.copy2(img, dst)
        lines = []
        if lbl.exists():
            for line in lbl.read_text(encoding="utf-8").splitlines():
                parts = line.split()
                if len(parts) < 5:
                    continue
                cls = target.get(str(int(float(parts[0]))))
                if cls is None:
                    counts["dropped"] += 1
                    continue
                if len(parts) > 5:  # polygon (segmentation export): use its bounding box
                    xs, ys = list(map(float, parts[1::2])), list(map(float, parts[2::2]))
                    x1, x2, y1, y2 = min(xs), max(xs), min(ys), max(ys)
                    parts = [parts[0], f"{(x1 + x2) / 2:.6f}", f"{(y1 + y2) / 2:.6f}", f"{x2 - x1:.6f}", f"{y2 - y1:.6f}"]
                lines.append(f"{cls} {' '.join(parts[1:5])}")
                counts["boxes"][classes[cls]] += 1
        (out / side / "labels" / f"{Path(name).stem}.txt").write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
        counts[side] += 1
    split_info = (read_json(root / "split.json") or {}).get("info") if mode == "agrupada" else None
    meta.update({"mapping": clean, "family": fam, "splitMode": mode, "split": split_info, "counts": counts, "updatedAt": now_iso()})
    write_json(root / "dataset.json", meta)
    return meta


def needs_split(p: Paths, did: str, split_mode: str | None) -> bool:
    """True when applying a mapping would first have to compute the grouped split (can take a minute)."""
    root = p.imported / did
    meta = read_json(root / "dataset.json") or {}
    mode = split_mode or meta.get("splitMode") or "autor"
    return mode == "agrupada" and not (root / "split.json").exists()


def list_datasets(p: Paths) -> list[dict]:
    out = []
    for d in sorted(p.imported.iterdir()) if p.imported.exists() else []:
        m = read_json(d / "dataset.json")
        if m:
            # Datasets imported before families existed: detection, with the author's split.
            out.append({"family": "deteccion", "splitMode": "autor", "license": None, **m})
    return sorted(out, key=lambda m: m["createdAt"], reverse=True)


def delete_dataset(p: Paths, did: str) -> None:
    root = p.imported / did
    if not (root / "dataset.json").exists():
        raise VisionError("not_found", "Ese dataset ya no existe.", status=404)
    shutil.rmtree(root)
