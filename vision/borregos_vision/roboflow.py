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

from . import CLASSES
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


def guess_mapping(names: list[str]) -> dict[str, str | None]:
    out: dict[str, str | None] = {}
    for i, n in enumerate(names):
        k = n.lower()
        if re.search(r"ball|bal[oó]n|volley(?!.*player)", k) and "player" not in k:
            out[str(i)] = "ball"
        elif re.search(r"player|person|jugador|people|athlete", k):
            out[str(i)] = "player"
        elif re.search(r"\bnet\b|\bred\b", k):
            out[str(i)] = "net"
        else:
            out[str(i)] = None
    return out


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
    meta = {"id": did, "name": name, "source": source, "createdAt": now_iso(), "base": str(base.relative_to(root)),
            "names": names, "mapping": guess_mapping(names)}
    write_json(root / "dataset.json", meta)
    progress(0.9, "Aplicando clases")
    return apply_mapping(p, did, meta["mapping"])


def _split_dirs(base: Path) -> dict[str, list[Path]]:
    """Roboflow splits: train / valid / test. valid and test both become our val."""
    out: dict[str, list[Path]] = {"train": [], "val": []}
    for d in base.iterdir() if base.exists() else []:
        if not (d / "images").is_dir():
            continue
        out["train" if d.name.lower() == "train" else "val"].append(d)
    return out


def apply_mapping(p: Paths, did: str, mapping: dict[str, str | None]) -> dict:
    root = p.imported / did
    meta = read_json(root / "dataset.json")
    if not meta:
        raise VisionError("not_found", "Ese dataset ya no existe.", status=404)
    clean = {str(k): (v if v in CLASSES else None) for k, v in mapping.items()}
    target = {k: CLASSES.index(v) for k, v in clean.items() if v}
    out = root / "yolo"
    shutil.rmtree(out, ignore_errors=True)
    counts = {"train": 0, "val": 0, "boxes": {c: 0 for c in CLASSES}, "dropped": 0}
    for split, dirs in _split_dirs(root / meta["base"]).items():
        img_out, lbl_out = out / split / "images", out / split / "labels"
        img_out.mkdir(parents=True, exist_ok=True)
        lbl_out.mkdir(parents=True, exist_ok=True)
        for d in dirs:
            for img in (d / "images").iterdir():
                if img.suffix.lower() not in IMAGE_EXT:
                    continue
                name = f"{d.name}__{img.name}"
                dst = img_out / name
                try:
                    os.link(img, dst)
                except OSError:
                    shutil.copy2(img, dst)
                lines = []
                lbl = d / "labels" / f"{img.stem}.txt"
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
                        counts["boxes"][CLASSES[cls]] += 1
                (lbl_out / f"{Path(name).stem}.txt").write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
                counts[split] += 1
    meta.update({"mapping": clean, "counts": counts, "updatedAt": now_iso()})
    write_json(root / "dataset.json", meta)
    return meta


def list_datasets(p: Paths) -> list[dict]:
    out = []
    for d in sorted(p.imported.iterdir()) if p.imported.exists() else []:
        m = read_json(d / "dataset.json")
        if m:
            out.append(m)
    return sorted(out, key=lambda m: m["createdAt"], reverse=True)


def delete_dataset(p: Paths, did: str) -> None:
    root = p.imported / did
    if not (root / "dataset.json").exists():
        raise VisionError("not_found", "Ese dataset ya no existe.", status=404)
    shutil.rmtree(root)
