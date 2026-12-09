# Módulo de visión

Servicio local en Python (FastAPI + Ultralytics) que ejecuta los modelos de
[volleyball_analytics](https://github.com/masouduut94/volleyball_analytics) para la app. **No se usa a mano**: la app
lo instala, lo arranca en `127.0.0.1` y le reenvía `/api/vision/*`. Todo se maneja desde **Visión → Modelos** y la
Videoteca. Ver [`docs/VISION.md`](../docs/VISION.md).

| Carpeta | Qué es | De quién |
|---|---|---|
| `borregos_vision/stack.py`, `remote_zip.py`, `components.py` | Los modelos del stack: descarga parcial desde Google Drive, importación manual, huellas fijadas, migración y respaldo, componentes opcionales (transformers, dill) | Borregos Performance |
| `borregos_vision/pipeline/` | Análisis: balón (Kalman + recorte), jugadores (yolo11l-pose + ByteTrack, filtro de cancha), calibración (también automática), resultados, «Medir rendimiento» | Borregos Performance |
| `borregos_vision/gamestate/` | Estado de juego: preprocesado de cuadro completo, VideoMAE, segmentos, rallies y tus correcciones | Borregos Performance |
| `borregos_vision/actions/` | Acciones: contactos, el modelo de acciones por jugador, cadena con revisiones, validación en tus videos | Borregos Performance |
| `tests/` | Pruebas (`pytest`; `-m "not slow"` salta las que corren modelos diminutos reales en CPU) | Borregos Performance |
| `requirements.txt`, `install-torch.txt` | Dependencias; PyTorch va aparte porque depende del controlador NVIDIA | — |

Los pesos no están en el repositorio: se descargan desde la app (fuentes y licencias en
[`docs/THIRD-PARTY-NOTICES.md`](../docs/THIRD-PARTY-NOTICES.md)).

Para desarrollo (sin la app):

```bash
uv venv .venv && uv pip install --python .venv torch torchvision -r requirements.txt pytest httpx
.venv/bin/python -m pytest -q
.venv/bin/python -m borregos_vision --data-dir /tmp/vision-data --port 4319
```
