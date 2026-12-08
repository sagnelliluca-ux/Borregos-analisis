"""Grouped train/val split for images that come from video (never at random).

Two frames a second apart from the same camera are almost the same picture: if one lands in train and the other in
val, the validation numbers measure memory, not skill. So images are grouped and whole groups go to one side:

1. By origin, when the file names tell it (Roboflow keeps the original name before «_jpg.rf.<hash>»; a trailing
   frame number is dropped: «partido3_frame_0123» → «partido3»). Used only if the names are informative (several
   origins, none holding most of the images).
2. By similarity, always: a 64-bit difference hash (dHash) of each image; images closer than a threshold are joined
   (through their nearest neighbours), so near-duplicates end up in the same group. The threshold starts at 10 bits
   and tightens until no group holds more than 40 % of the images.

The result (group and side of every image) is stored with the dataset, so changing the class mapping later keeps
the same split.
"""
from __future__ import annotations

import hashlib
import re
from pathlib import Path

import cv2
import numpy as np

THRESHOLDS = (10, 8, 6, 4, 3, 2)
MAX_GROUP = 0.40
MAX_VAL = 0.35
K_NEIGHBOURS = 8
_POP = np.array([bin(i).count("1") for i in range(256)], np.uint8)


def origin_key(name: str) -> str:
    stem = Path(name.split("__", 1)[-1]).stem  # drop the «train__» / «valid__» prefix of imported images
    stem = re.sub(r"\.rf\.[0-9a-fA-F]{8,}$", "", stem)  # Roboflow suffix
    stem = re.sub(r"[_.](jpe?g|png|bmp|webp)$", "", stem, flags=re.I)
    base = re.sub(r"[-_ .]*(?:frame|img|image|f|fr)?[-_ .]*\d+$", "", stem, flags=re.I)
    return base or stem


def dhash(path: Path) -> int | None:
    img = cv2.imread(str(path), cv2.IMREAD_REDUCED_GRAYSCALE_4)
    if img is None:
        img = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
    if img is None:
        return None
    small = cv2.resize(img, (9, 8), interpolation=cv2.INTER_AREA).astype(np.int16)
    bits = (small[:, 1:] > small[:, :-1]).flatten()
    return int("".join("1" if b else "0" for b in bits), 2)


class _UF:
    def __init__(self, n: int):
        self.parent = list(range(n))

    def find(self, x: int) -> int:
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def union(self, a: int, b: int) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[max(ra, rb)] = min(ra, rb)


def _neighbours(hashes: np.ndarray) -> list[tuple[int, int, int]]:
    """For every image, its K nearest images by Hamming distance (edges i, j, distance)."""
    n = len(hashes)
    as_bytes = hashes.view(np.uint8).reshape(n, 8)
    edges = []
    k = min(K_NEIGHBOURS, n - 1)
    for i in range(n):
        d = _POP[np.bitwise_xor(as_bytes, as_bytes[i])].sum(axis=1).astype(np.int16)
        d[i] = 999
        idx = np.argpartition(d, k - 1)[:k] if k > 0 else []
        for j in idx:
            if d[j] <= THRESHOLDS[0]:
                edges.append((i, int(j), int(d[j])))
    return edges


def _components(n: int, unions: list[tuple[int, int]]) -> list[int]:
    uf = _UF(n)
    for a, b in unions:
        uf.union(a, b)
    return [uf.find(i) for i in range(n)]


def group(names: list[str], paths: list[Path], progress=lambda *_: None) -> tuple[list[int], dict]:
    """Group id of every image + how the groups were made."""
    n = len(names)
    if n == 0:
        return [], {"by": "nada", "groups": 0}
    origins = [origin_key(x) for x in names]
    counts: dict[str, int] = {}
    for o in origins:
        counts[o] = counts.get(o, 0) + 1
    informative = len(counts) >= 3 and max(counts.values()) <= MAX_GROUP * n and max(counts.values()) >= 2
    origin_edges: list[tuple[int, int]] = []
    if informative:
        first: dict[str, int] = {}
        for i, o in enumerate(origins):
            if o in first:
                origin_edges.append((first[o], i))
            else:
                first[o] = i
    hashes = []
    for i, f in enumerate(paths):
        h = dhash(f)
        hashes.append(h if h is not None else int.from_bytes(hashlib.sha1(str(f).encode()).digest()[:8], "big"))
        if i % 500 == 0:
            progress(0.5 * i / n, f"Comparando imágenes ({i} de {n})")
    arr = np.array(hashes, dtype=np.uint64)
    progress(0.5, "Buscando imágenes casi iguales")
    edges = _neighbours(arr)
    chosen = None
    for t in THRESHOLDS:
        comp = _components(n, origin_edges + [(i, j) for i, j, d in edges if d <= t])
        largest = max(np.bincount(np.unique(comp, return_inverse=True)[1]))
        chosen = (t, comp, largest)
        if largest <= MAX_GROUP * n:
            break
    t, comp, largest = chosen
    if largest > MAX_GROUP * n and origin_edges:
        # The origins themselves make a giant group: rely on similarity only.
        informative = False
        for t in THRESHOLDS:
            comp = _components(n, [(i, j) for i, j, d in edges if d <= t])
            largest = max(np.bincount(np.unique(comp, return_inverse=True)[1]))
            if largest <= MAX_GROUP * n:
                break
    ids = {r: k for k, r in enumerate(sorted(set(comp)))}
    gid = [ids[r] for r in comp]
    info = {"by": "origen + similitud" if informative else "similitud", "threshold": t, "groups": len(ids),
            "largestPct": round(100 * largest / n, 1), "origins": len(counts) if informative else None}
    return gid, info


def assign(names: list[str], gid: list[int], classes_of: list[set[int]], val_ratio: float = 0.15, seed: int = 0) -> list[str]:
    """Side of every image: whole groups go to val by a stable hash of the group; then every class that has
    instances in more than one group gets at least one group in val."""
    groups: dict[int, list[int]] = {}
    for i, g in enumerate(gid):
        groups.setdefault(g, []).append(i)
    key = {g: min(names[i] for i in idx) for g, idx in groups.items()}

    def bucket(g: int) -> float:
        h = hashlib.sha1(f"{seed}:{key[g]}".encode()).hexdigest()
        return int(h[:8], 16) / 0xFFFFFFFF

    if len(groups) == 1:
        # Everything looks like one single source: no split can avoid near-duplicates on both sides. Hold out the
        # last images (by name) so training still runs; the dataset card warns that its validation is not reliable.
        order = sorted(range(len(names)), key=lambda i: names[i])
        cut = max(1, round(len(names) * val_ratio)) if len(names) > 1 else 0
        held = set(order[len(order) - cut:])
        return ["val" if i in held else "train" for i in range(len(names))]
    val = {g for g in groups if bucket(g) < val_ratio}
    if len(groups) > 1:
        if not val:
            val = {min(groups, key=bucket)}
        if val == set(groups):
            val.discard(max(groups, key=bucket))
    classes_in = {g: set().union(*[classes_of[i] for i in idx]) for g, idx in groups.items()}
    all_classes = set().union(*classes_in.values()) if classes_in else set()
    cap = max(val_ratio, MAX_VAL) * len(names)  # covering every class never takes validation past this
    for c in sorted(all_classes):
        if any(c in classes_in[g] for g in val):
            continue
        holders = [g for g in groups if c in classes_in[g] and g not in val]
        if len(holders) > 1:
            g = min(holders, key=lambda g: (len(groups[g]), bucket(g)))
            if sum(len(groups[x]) for x in val) + len(groups[g]) <= cap:
                val.add(g)
    return ["val" if gid[i] in val else "train" for i in range(len(names))]


def leakage(hashes: list[int], sides: list[str], max_bits: int = 4) -> int:
    """How many val images have a near-identical image (≤ max_bits) in train: 0 when the split is sound."""
    arr = np.array(hashes, dtype=np.uint64)
    n = len(arr)
    if not n:
        return 0
    b = arr.view(np.uint8).reshape(n, 8)
    tr = np.array([s == "train" for s in sides])
    if not tr.any():
        return 0
    bt = b[tr]
    out = 0
    for i in np.where(~tr)[0]:
        if (_POP[np.bitwise_xor(bt, b[i])].sum(axis=1) <= max_bits).any():
            out += 1
    return out
