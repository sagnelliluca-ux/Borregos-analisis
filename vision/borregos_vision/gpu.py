"""What the module can run on (read once, in the background: importing torch takes a few seconds)."""
from __future__ import annotations

import threading

_info: dict | None = None
_lock = threading.Lock()


def info() -> dict:
    global _info
    with _lock:
        if _info is not None:
            return _info
        try:
            import torch
        except Exception as e:  # noqa: BLE001
            _info = {"torch": None, "cuda": False, "error": str(e)[:200]}
            return _info
        d = {"torch": torch.__version__, "cuda": bool(torch.cuda.is_available()), "cudaVersion": torch.version.cuda}
        if d["cuda"]:
            props = torch.cuda.get_device_properties(0)
            d.update(device=props.name, vramMb=int(props.total_memory / 2**20), capability=f"{props.major}.{props.minor}")
        try:
            import ultralytics
            d["ultralytics"] = ultralytics.__version__
        except Exception:  # noqa: BLE001
            d["ultralytics"] = None
        _info = d
        return d


def warm() -> None:
    threading.Thread(target=info, daemon=True).start()


def device() -> str:
    return "0" if info().get("cuda") else "cpu"


def _smi_path() -> str | None:
    import os
    import shutil
    found = shutil.which("nvidia-smi")
    if found:
        return found
    for c in (r"C:\Windows\System32\nvidia-smi.exe", r"C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe"):
        if os.path.exists(c):
            return c
    return None


def nvidia_smi() -> dict | None:
    """What nvidia-smi reports right now (name, driver, memory used / total in MB, utilisation %), or None."""
    import subprocess

    exe = _smi_path()
    if not exe:
        return None
    try:
        out = subprocess.run([exe, "--query-gpu=name,driver_version,memory.used,memory.total,utilization.gpu", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=8, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except (OSError, subprocess.SubprocessError):
        return None
    line = (out.stdout or "").strip().splitlines()[:1]
    if out.returncode != 0 or not line:
        return None
    parts = [x.strip() for x in line[0].split(",")]
    if len(parts) < 5:
        return None
    num = lambda s: int(float(s)) if s.replace(".", "", 1).isdigit() else None  # noqa: E731
    return {"name": parts[0], "driver": parts[1], "memUsedMb": num(parts[2]), "memTotalMb": num(parts[3]), "utilPct": num(parts[4])}


def training_check() -> dict:
    """Before an action training: does nvidia-smi see the GPU and does PyTorch use it? Raises if not."""
    from .errors import VisionError

    smi = nvidia_smi()
    i = info()
    out = {"nvidiaSmi": smi, "torchCuda": bool(i.get("cuda")), "torchDevice": i.get("device"), "device": device()}
    if not smi:
        raise VisionError("no_gpu", "nvidia-smi no encuentra la GPU NVIDIA.",
                          "Revisa que el controlador NVIDIA esté instalado (nvidia-smi debe funcionar) y vuelve a lanzar el entrenamiento.")
    if not i.get("cuda"):
        raise VisionError("no_cuda", "nvidia-smi ve la GPU, pero PyTorch no puede usarla.",
                          "Reinstala el módulo en «Módulo» para que instale PyTorch con CUDA.")
    return out


def free_memory() -> None:
    try:
        import torch
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:  # noqa: BLE001
        pass


def free_mb() -> int | None:
    """Free memory on the GPU right now (MB), or None without CUDA. Other programs count: the GPU is shared."""
    try:
        import torch
        if not torch.cuda.is_available():
            return None
        free, _ = torch.cuda.mem_get_info()
        return int(free / 2**20)
    except Exception:  # noqa: BLE001
        return None


def ensure_free(need_mb: int, what: str) -> None:
    """Shared-GPU policy: before loading a model, check there is room for it (plus a margin for its work)."""
    free = free_mb()
    if free is not None and free < need_mb:
        raise VisionError("gpu_busy", f"No hay memoria libre suficiente en la GPU para {what}.",
                          f"Libres {free} MB, hacen falta unos {need_mb} MB. Cierra programas que usen la GPU o espera a que termine "
                          "el entrenamiento o el análisis en curso.")
