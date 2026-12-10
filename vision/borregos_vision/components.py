"""Optional components of the vision module: Python packages installed only when you turn a feature on.

    estado-de-juego   transformers 5.27.0 and its small dependencies, for the game-state classifier (VideoMAE)
    cancha            dill 0.4.1: volleyball_analytics' court model was pickled with it
    numeros           easyocr 1.7.2 (+ scipy, scikit-image…): reads jersey numbers

Installing a component never changes a package you already have:
1. the list of installed packages is saved first (componentes/respaldos/<fecha>-antes-de-<componente>.txt);
2. uv simulates the install (--dry-run) and it is refused if it would upgrade, downgrade, reinstall or remove
   anything — only new packages are allowed;
3. after the install the list is compared again; if anything else changed, the install is undone at once;
4. the exact command that undoes it is stored and shown («Quitar» runs it).

The packages come from PyPI through uv, the same tool that installed the module.
"""
from __future__ import annotations

import importlib
import importlib.metadata
import importlib.util
import os
import re
import shlex
import shutil
import subprocess
import sys
from pathlib import Path

from .errors import VisionError
from .jobs import NO_WINDOW, Ctx
from .store import LOCK, Paths, now_iso, read_json, write_json

COMPONENTS = {
    "estado-de-juego": {
        "label": "Estado de juego (VideoMAE)",
        "packages": ["transformers==5.27.0"],
        "module": "transformers",
        "expected": {"count": 19, "mb": 111},
        "license": "Apache-2.0 (transformers, Hugging Face) · dependencias con licencias MIT, Apache-2.0 y BSD",
        "why": "Clasifica el video en saque / juego / sin juego para segmentar los rallies. Se instala al descargar el modelo «Estado de juego».",
    },
    "cancha": {
        "label": "Cancha (dill)",
        "packages": ["dill==0.4.1"],
        "module": "dill",
        "expected": {"count": 1, "mb": 0.5},
        "license": "BSD-3-Clause (dill)",
        "why": "El modelo de cancha de volleyball_analytics se guardó con dill: hace falta para abrirlo. Se instala al descargar el modelo «Cancha».",
    },
    "numeros": {
        "label": "Números de camiseta (EasyOCR)",
        "packages": ["easyocr==1.7.2"],
        "module": "easyocr",
        "expected": {"count": 10, "mb": 170},
        "license": "Apache-2.0 (EasyOCR) · BSD-3-Clause (scipy, scikit-image, shapely, tifffile, lazy-loader), BSD-2-Clause (imageio), "
                   "MIT (pyclipper), Apache-2.0 (ninja), LGPL-3.0 (python-bidi)",
        "why": "Lee el número de la camiseta en el recorte del torso de cada jugador seguido, para proponer quién es. Es el único modelo de fuera de "
               "volleyball_analytics. Se instala al descargar el modelo «Números de camiseta».",
    },
}
_LINE = re.compile(r"^\s*([+\-~])\s+([A-Za-z0-9_.\-]+)(?:==|\s@\s)(\S+)")


def _norm(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def uv_path() -> str:
    u = os.environ.get("VISION_UV") or os.environ.get("UV") or shutil.which("uv")
    if not u:
        raise VisionError("no_uv", "No se encontró la herramienta de instalación (uv).", "Reinicia el módulo desde la app.")
    return u


def _run(cmd: list[str], timeout: int = 1800) -> tuple[int, str]:
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, creationflags=NO_WINDOW,
                           env={**os.environ, "UV_NO_PROGRESS": "1"})
    except (OSError, subprocess.TimeoutExpired) as e:
        return 1, str(e)
    return r.returncode, (r.stdout or "") + (r.stderr or "")


def command_text(cmd: list[str]) -> str:
    return subprocess.list2cmdline(cmd) if os.name == "nt" else shlex.join(cmd)


def freeze(uv: str, py: str) -> dict[str, str]:
    code, out = _run([uv, "pip", "freeze", "--python", py], 300)
    if code:
        raise VisionError("install_failed", "No se pudo leer la lista de paquetes instalados.", out[-400:])
    pkgs = {}
    for line in out.splitlines():
        line = line.strip()
        if not line or line.startswith(("#", "-", "warning")):
            continue
        if "==" in line:
            n, v = line.split("==", 1)
        elif " @ " in line:
            n, v = line.split(" @ ", 1)
        else:
            continue
        pkgs[_norm(n)] = v.strip()
    return pkgs


def plan(out: str) -> dict[str, dict[str, str]]:
    """uv --dry-run output → {"add": {...}, "remove": {...}, "reinstall": {...}}."""
    res: dict[str, dict[str, str]] = {"add": {}, "remove": {}, "reinstall": {}}
    for line in out.splitlines():
        m = _LINE.match(line)
        if m:
            res[{"+": "add", "-": "remove", "~": "reinstall"}[m.group(1)]][_norm(m.group(2))] = m.group(3)
    return res


def _record_file(p: Paths, key: str) -> Path:
    return p.components / f"{key}.json"


def _check_key(key: str) -> dict:
    c = COMPONENTS.get(key)
    if not c:
        raise VisionError("bad_param", f"Componente desconocido: {key}")
    return c


def installed(key: str) -> str | None:
    """The installed version of the component's module, or None."""
    c = _check_key(key)
    importlib.invalidate_caches()
    if importlib.util.find_spec(c["module"]) is None:
        return None
    try:
        return importlib.metadata.version(c["module"])
    except importlib.metadata.PackageNotFoundError:
        return "?"


def status(p: Paths) -> list[dict]:
    out = []
    for key, c in COMPONENTS.items():
        rec = read_json(_record_file(p, key), {}) or {}
        out.append({"key": key, **c, "installed": installed(key), "record": rec or None})
    return out


def _size_mb(names: list[str]) -> float:
    total = 0
    for n in names:
        try:
            for f in importlib.metadata.distribution(n).files or []:
                try:
                    total += Path(f.locate()).stat().st_size
                except OSError:
                    pass
        except importlib.metadata.PackageNotFoundError:
            pass
    return round(total / 1e6, 1)


def install(ctx: Ctx, p: Paths, key: str) -> dict:
    c = _check_key(key)
    uv, py = uv_path(), sys.executable
    ctx.progress(0.03, "Guardando la lista de paquetes instalados")
    before = freeze(uv, py)
    backup_dir = p.components / "respaldos"
    backup_dir.mkdir(parents=True, exist_ok=True)
    backup = backup_dir / f"{now_iso().replace(':', '-')}-antes-de-{key}.txt"
    backup.write_text("\n".join(f"{n}=={v}" for n, v in sorted(before.items())) + "\n", encoding="utf-8")

    ctx.progress(0.1, "Simulando la instalación (no cambia nada)")
    code, out = _run([uv, "pip", "install", "--dry-run", "--python", py, *c["packages"]])
    if code:
        raise VisionError("install_failed", "uv no pudo preparar la instalación.", out.strip()[-600:])
    pl = plan(out)
    changes = [f"{n} {before.get(n, '?')} → {v}" for n, v in pl["add"].items() if n in before]
    changes += [f"{n} {v} (se quitaría)" for n, v in pl["remove"].items() if n not in pl["add"]]
    changes += [f"{n} {v} (se reinstalaría)" for n, v in pl["reinstall"].items()]
    if changes:
        raise VisionError("would_change", "La instalación cambiaría paquetes que ya tienes: " + "; ".join(changes) + ".",
                          f"No se instaló nada. Copia de tu lista de paquetes: {backup}")
    new = {n: v for n, v in pl["add"].items()}
    if ctx.cancelled():
        return {"key": key, "cancelled": True}

    ctx.progress(0.25, f"Instalando {len(new)} paquetes nuevos")
    code, out = _run([uv, "pip", "install", "--python", py, *c["packages"]])
    after = freeze(uv, py)
    changed = sorted(n for n in before if after.get(n) != before[n])
    added = sorted(n for n in after if n not in before)
    undo = [uv, "pip", "uninstall", "--python", py, *added]
    if code or changed:
        if added:
            _run(undo)
        if changed:
            _run([uv, "pip", "install", "--python", py, *[f"{n}=={before[n]}" for n in changed if n in before]])
        raise VisionError("install_failed", "La instalación no terminó bien y se deshizo." if code else
                          "La instalación cambió paquetes que ya tenías (" + ", ".join(changed) + "); se deshizo.",
                          out.strip()[-600:])
    importlib.invalidate_caches()
    ctx.progress(0.9, "Comprobando")
    ver = installed(key)
    rec = {"installedAt": now_iso(), "packages": c["packages"], "added": {n: after[n] for n in added}, "count": len(added),
           "sizeMb": _size_mb(added), "unchanged": len(before), "backup": str(backup), "version": ver,
           "revertCommand": command_text(undo), "revert": undo}
    with LOCK:
        write_json(_record_file(p, key), rec)
    return {"key": key, **{k: v for k, v in rec.items() if k != "revert"}}


def remove(ctx: Ctx, p: Paths, key: str) -> dict:
    _check_key(key)
    rec = read_json(_record_file(p, key), {}) or {}
    if not rec.get("revert"):
        raise VisionError("not_installed", "Este componente no lo instaló la app.", "No hay nada que quitar.")
    uv, py = uv_path(), sys.executable
    ctx.progress(0.2, "Quitando los paquetes que agregó el componente")
    code, out = _run(rec["revert"])
    after = freeze(uv, py)
    left = sorted(n for n in rec.get("added") or {} if n in after)
    if code or left:
        raise VisionError("remove_failed", "No se pudieron quitar todos los paquetes del componente.",
                          "Detén el módulo (Visión → Módulo), vuelve a iniciarlo y repite «Quitar». Si sigue, ejecuta con la app cerrada: "
                          + rec.get("revertCommand", ""))
    backup = Path(rec.get("backup") or "")
    expected = {}
    if backup.exists():
        for line in backup.read_text(encoding="utf-8").splitlines():
            if "==" in line:
                n, v = line.split("==", 1)
                expected[n] = v
    same = expected == after if expected else None
    importlib.invalidate_caches()
    with LOCK:
        write_json(_record_file(p, key), {**{k: v for k, v in rec.items() if k not in ("revert",)}, "removedAt": now_iso(),
                                          "sameAsBackup": same, "revert": None})
    return {"key": key, "removed": len(rec.get("added") or {}), "sameAsBackup": same,
            "note": "El módulo sigue usando lo que ya cargó hasta que lo reinicies." if same else None}
