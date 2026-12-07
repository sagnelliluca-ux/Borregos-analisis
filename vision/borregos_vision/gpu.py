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


def free_memory() -> None:
    try:
        import torch
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:  # noqa: BLE001
        pass
