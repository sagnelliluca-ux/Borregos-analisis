# Tobio (código de terceros)

Copia **sin modificar** de una parte de [FinityFly/tobio](https://github.com/FinityFly/tobio).

- Commit de origen: `46fa777f4138f01351e3d80a57f75e2eb06ecec2` (20 abr 2026)
- Autor: Daniel Lu
- Licencia: el README del proyecto dice «MIT». El repositorio no incluye archivo `LICENSE` ni aviso de copyright.
- Tobio usa Ultralytics YOLO, con licencia **AGPL-3.0**. Esa licencia también cubre los pesos entrenados con ella.

Todo el código propio de Borregos Performance está fuera de esta carpeta, en `vision/borregos_vision/`, y en
commits separados. Esta carpeta solo cambia al actualizar Tobio desde su repositorio.

## Qué se copió

- `app/backend/`: el código del servidor (FastAPI, servicios de seguimiento, cámara, eventos, utilidades).
- `training/`: los notebooks de entrenamiento y `utils.py`. Sirven solo de referencia para portar la lógica a la
  sección Entrenamiento de la app.
- `results/*/results.csv` y `args.yaml`: métricas y parámetros de los modelos publicados.
- `README.md` y `pyproject.toml`.

## Qué no se copió

- `app/frontend/`: interfaz React. La reemplaza la interfaz de Borregos Performance.
- `app/backend/models/*.pt`: los pesos (85 MB). El módulo de visión los descarga al instalarse desde el commit de
  arriba y comprueba su SHA-256:

  | Archivo | SHA-256 |
  |---|---|
  | `best_balltracker.pt` | `aab027fc5cf80760a9cf8ea34c3385e4d66c6af011078c67523c45e380573d0f` |
  | `best_playertracker.pt` | `eb1d09f71008e8bc505054d771f0c680d7cdebbe1f2a0b08c72ce07457684104` |
  | `best_courttracker.pt` | `bc659d3508bfa3968d33d9bcc3a648f7825c6e84c6cd1e218c17f448b4a02d2b` |
  | `best_serverecognizer.pt` | `520e13d771af545f7940e37f8b0264e6887de37cdb8e59dc28ad16896ccb4eae` |
  | `best_actionclassifier.pt` | `40077e6ac8aad3df664a65a8b40851837fcb4aa3cbff5d1e36a4f60a0bdc0172` |

- Videos de demostración, cachés JSON, imágenes de resultados y registros de Weights & Biases.
