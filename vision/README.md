# Módulo de visión

Servicio local en Python (FastAPI + Ultralytics YOLO11) que usa la app para entrenar y ejecutar los modelos de
visión. **No se usa a mano**: la app lo instala, lo arranca en `127.0.0.1` y le reenvía `/api/vision/*`.
Todo se maneja desde **Visión → Entrenamiento**. Ver [`docs/VISION.md`](../docs/VISION.md).

| Carpeta | Qué es | De quién |
|---|---|---|
| `borregos_vision/` | Servicio: videos, fotogramas, etiquetas, datasets, cola de trabajos, entrenamiento, versiones | Borregos Performance |
| `borregos_vision/pipeline/` | Motor de detección común (Videoteca y en vivo): modelo activo, balón (Kalman + ROI), ByteTrack, calibración, resultados, análisis, «Medir rendimiento» | Borregos Performance |
| `tests/` | Pruebas (`pytest`; `-m "not slow"` salta los entrenamientos de prueba en CPU) | Borregos Performance |
| `third_party/tobio/` | Tobio sin modificar (ver `UPSTREAM.md`) | Daniel Lu |
| `requirements.txt`, `install-torch.txt` | Dependencias; PyTorch va aparte porque depende del controlador NVIDIA | — |

Para desarrollo (sin la app):

```bash
uv venv .venv && uv pip install --python .venv torch torchvision -r requirements.txt pytest httpx
.venv/bin/python -m pytest -q
.venv/bin/python -m borregos_vision --data-dir /tmp/vision-data --port 4319
```
