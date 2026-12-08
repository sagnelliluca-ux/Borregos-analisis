"""Errors shown to the user: a code, a message in Spanish and, when there is one, what to do about it."""
from __future__ import annotations

import re


class VisionError(Exception):
    def __init__(self, code: str, message: str, hint: str | None = None, status: int = 400):
        super().__init__(message)
        self.code = code
        self.message = message
        self.hint = hint
        self.status = status

    def to_dict(self) -> dict:
        return {"code": self.code, "message": self.message, "hint": self.hint}


_OOM = re.compile(r"(CUDA out of memory|OutOfMemoryError|CUBLAS_STATUS_ALLOC_FAILED|cudaErrorMemoryAllocation)", re.I)


def friendly(text: str) -> dict:
    """Turns an exception or the tail of a training log into a clear error."""
    t = text or ""
    if _OOM.search(t):
        return {
            "code": "gpu_oom",
            "message": "La GPU se quedó sin memoria.",
            "hint": "Baja el tamaño de lote (batch) a la mitad, usa un tamaño de imagen menor o un modelo más pequeño (n en vez de s). "
                    "Cierra también otros programas que usen la GPU (juegos, OBS, navegador con video).",
        }
    if re.search(r"Torch not compiled with CUDA|no CUDA GPUs are available|CUDA driver version is insufficient", t, re.I):
        return {
            "code": "no_cuda",
            "message": "PyTorch no puede usar la GPU NVIDIA.",
            "hint": "Actualiza el controlador NVIDIA y reinstala el módulo de visión desde «Módulo».",
        }
    if re.search(r"No module named '?(lap|ultralytics|cv2|torch)", t):
        return {"code": "missing_package", "message": "Al módulo de visión le falta un paquete.",
                "hint": "Reinicia el módulo en Visión → Entrenamiento → Módulo (instala lo que falte) o pulsa «Reinstalar»."}
    if re.search(r"No space left on device|There is not enough space on the disk", t, re.I):
        return {"code": "disk_full", "message": "No queda espacio en el disco.",
                "hint": "Libera espacio o borra versiones y ejecuciones viejas."}
    if re.search(r"(images not found|No labels found|Dataset .* not found)", t, re.I):
        return {"code": "dataset", "message": "El conjunto de datos no tiene imágenes o etiquetas válidas.",
                "hint": "Revisa que haya fotogramas marcados como revisados o un dataset importado con clases asignadas."}
    last = [ln for ln in t.strip().splitlines() if ln.strip()]
    return {"code": "error", "message": (last[-1] if last else "Error desconocido")[:400], "hint": None}
