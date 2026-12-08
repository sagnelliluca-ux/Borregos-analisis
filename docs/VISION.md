# Visión por computadora — Fase 1: entrenamiento dentro de la app

Todo se hace desde **Visión → Entrenamiento**, en la barra lateral. No hace falta abrir Jupyter ni escribir
comandos. La auditoría previa, que explica qué hace Tobio y qué falta, está en [`VISION-AUDIT.md`](VISION-AUDIT.md).

## Cómo funciona

```
Navegador ──/api/vision/*──▶ BorregosPerformance.exe (o servidor Node)
                               │ comprueba la sesión, reenvía con una clave interna
                               ▼
                        servicio Python local (127.0.0.1, puerto libre)
                        vision/borregos_vision · FastAPI + Ultralytics YOLO11
                               │ entrenamiento en un proceso aparte (GPU)
                               ▼
              %LOCALAPPDATA%\BorregosPerformance\vision\
```

- **Un solo ejecutable.** El código del módulo va dentro de `BorregosPerformance.exe`. Python, PyTorch y
  Ultralytics no caben ahí (son ~3 GB), así que el botón **Módulo → Instalar** los descarga una sola vez en
  `vision\runtime\`:
  1. **uv**: se baja de PyPI y se comprueba su SHA-256. Usa el `curl.exe` y el `tar.exe` de Windows 10/11.
  2. **Python 3.12**.
  3. **PyTorch 2.9.1** con CUDA. La versión de CUDA se elige según el controlador NVIDIA:
     - 580 o más: CUDA 13.0;
     - 570 o más: 12.8;
     - 560 o más: 12.6;
     - controladores más viejos: CPU, y la app avisa.
  4. **Ultralytics 8.4.230**, OpenCV y FastAPI.

  No se instala nada fuera de esa carpeta, y no hay instalador aparte.
- **Cuándo corre.** El servicio arranca la primera vez que se necesita y se cierra con la app. Si se detiene
  por un error, vuelve a arrancar solo en la siguiente petición; también hay un botón «Reiniciar».
- **Datos**, en `%LOCALAPPDATA%\BorregosPerformance\vision\`:

  | Carpeta | Contenido |
  |---|---|
  | `datasets\propio\` | Fotogramas (`images\`), etiquetas YOLO (`labels\`), miniaturas y `frames.json` |
  | `datasets\roboflow\<id>\` | Cada dataset importado: el zip original (`raw\`), la versión con tus clases (`yolo\`) y `dataset.json` |
  | `datasets\builds\<trabajo>\` | Lo que usó cada entrenamiento: `train.txt`, `val.txt`, `data.yaml` y `build.json` |
  | `models\base\tobio\` | Pesos de Tobio (opcionales, para pre-etiquetar) |
  | `models\versiones\vNNN\` | `model.pt` y `metadata.json` de cada versión: parámetros, datos, métricas y nota |
  | `models\active.json` | La versión activa, la que usa el análisis |
  | `runs\<trabajo>\` | Salida de Ultralytics, `progress.jsonl` (progreso), `log.txt` y `config.json` |
  | `videos\` | Videos subidos solo para entrenar. Los de la Videoteca no se copian |
  | `jobs.json`, `settings.json` | Cola de trabajos y clave de Roboflow |

  Copia de seguridad: copiar la carpeta con la app cerrada.

## Pestañas

### Fotogramas
- **Subir video** o elegirlo **Desde la Videoteca**. Los de la Videoteca no se duplican.
- **Extraer fotogramas** de dos formas:
  - *cada N fotogramas*: muestra la estimación de cuántos saldrán;
  - *por cambio de escena*: con una sensibilidad y una separación mínima.

  Se puede limitar a un tramo (desde / hasta) y a un máximo de fotogramas. Las posiciones salen de las marcas
  de tiempo del video, porque las grabaciones de la app son WebM de velocidad variable.
- **Pre-etiquetar**: propone cajas con la versión activa, o con los modelos de Tobio si todavía no hay una o
  si lo eliges. Un fotograma revisado nunca se toca. «Rehacer las propuestas» reemplaza las que nadie revisó.
- La cuadrícula filtra por video y por estado (sin etiquetar, pre-etiquetado, revisado). **Etiquetar** abre el
  editor en el primer fotograma sin revisar.

### Editor (pantalla completa)

| Tecla | Acción |
|---|---|
| 1 · 2 · 3 | Clase de la próxima caja: balón, jugador o red. Si elegiste una caja con clic o Tab, cambia la suya |
| Arrastrar | En vacío dibuja una caja; sobre una caja la mueve; en una esquina la ajusta |
| Enter | Guarda como **revisado** y pasa al siguiente. Sin cajas, el fotograma queda «revisado y vacío», que también sirve para entrenar |
| → / D · ← / A | Siguiente / anterior. Guarda los cambios sin marcarlos revisados |
| Supr · X | Borra la caja elegida |
| Tab | Elige la siguiente caja |
| Alt + flechas | Mueve la caja 1 px; con Mayús, 10 px |
| Ctrl + Z | Deshacer |
| Ctrl + S | Guardar como revisado sin avanzar |
| Rueda · + / − · 0 | Zoom (sirve para el balón, que es pequeño) · restablecer |
| Espacio + arrastrar | Desplaza la imagen con zoom |
| H | Oculta o muestra las cajas |
| Esc | Suelta la caja elegida |

Cada caja lleva el nombre de su clase escrito, así que no se depende solo del color.

### Datasets
- Hay que guardar la **clave de API de Roboflow** (cuenta gratuita: roboflow.com → Settings → API Keys). Queda
  solo en esta computadora.
- **Importar**: el dataset propuesto viene escrito, `rallyclips/volleyball-tracking-iyfk4/3`. También se acepta el
  enlace del dataset con su versión.
- **Subir zip**: si se prefiere descargarlo a mano desde Roboflow (formato YOLOv11 o YOLOv8).
- Cada clase del dataset se asigna a *Balón*, *Jugador*, *Red* o *Ignorar*. La app propone una asignación según
  el nombre. Los polígonos de segmentación se convierten en cajas.
- El dataset de RallyClips tiene licencia **CC BY 4.0**: se puede usar citando la fuente.

### Entrenar
- **Datos**:
  - fotogramas revisados (los pre-etiquetados sin revisar se pueden incluir, con aviso);
  - los datasets elegidos;
  - un % para validación.

  Los fotogramas propios se reparten por **tramos de 30 s** de cada video. Así un fotograma y su vecino casi
  idéntico no quedan uno en entrenamiento y otro en validación, lo que inflaría las métricas. Los datasets
  importados conservan la división de sus autores.
- **Básico**:
  - modelo YOLO11 **n / s / m**;
  - punto de partida: COCO, versión activa, balón de Tobio o desde cero;
  - épocas, tamaño de imagen, lote (automático: ~60 % de la memoria de la GPU) y paciencia.
- **Modo avanzado**: tasa de aprendizaje, optimizador, capas congeladas, cerrar mosaico, procesos de carga,
  caché, aumentos (volteo, escala, mosaico, mixup, copiar y pegar), semilla, AMP y LR coseno.
- **Valores por defecto para la RTX 4060 de 8 GB**: YOLO11s, 960 px (el balón es pequeño), 100 épocas,
  paciencia 25, lote automático.
- **En vivo**: época, mAP50, precisión y recall del **balón**, tiempo restante y memoria de GPU. Tres gráficas:
  pérdida, mAP y balón, más la tabla por época y el registro.
- **Cancelar** detiene el proceso y libera la GPU. **Reanudar** sigue desde la última época guardada.
- **Errores claros**:
  - falta de memoria de GPU: sugiere bajar el lote, la imagen o el modelo, y cerrar otros programas;
  - sin CUDA;
  - disco lleno;
  - dataset vacío.
- **Reentrenar con mis correcciones** (un clic): parte de la versión activa, con sus mismos ajustes y como máximo
  50 épocas, y usa todo lo revisado hasta ahora. En la Fase 4, la pestaña Análisis enviará ahí los fotogramas mal
  detectados; el servicio ya lo permite (`POST /videos/{id}/grab`).

### Modelos
- Cada entrenamiento terminado guarda una **versión** (`v001`, `v002`…) con sus métricas, sus datos y la diferencia
  de mAP50 con la anterior.
- La primera versión se activa sola. Las siguientes, solo cuando tú lo decides. **Activar** una anterior es
  regresar a ella.
- **Comparar en el mismo conjunto**: evalúa las versiones elegidas sobre el mismo conjunto de validación. Las
  métricas guardadas de cada versión vienen de su propio conjunto y no se deben comparar directamente.

## Cola de trabajos
- **Dos carriles**:
  - **GPU**: entrenar, evaluar y pre-etiquetar, uno a la vez;
  - **E/S**: extraer, importar y descargar, que pueden correr mientras se entrena.
- Los trabajos sobreviven a un reinicio. Uno que corría al cerrar la app queda «interrumpido», y un
  entrenamiento interrumpido se puede reanudar.

## Para desarrollo (sin el .exe)

```bash
cd vision
uv venv .venv
uv pip install --python .venv torch torchvision -r requirements.txt pytest httpx
.venv/bin/python -m pytest -q        # 16 pruebas; -m "not slow" salta los entrenamientos de prueba
```

Para usar ese entorno sin instalar nada desde la app, arranca el servidor Node con `VISION_PYTHON` apuntando al
Python del entorno; el servidor Rust headless acepta lo mismo. Otras variables:
- `UV`: qué uv usar;
- `VISION_TORCH_INDEX`: índice de PyTorch, o `pypi`;
- `VISION_APP_DIR`: el código del módulo desde una carpeta.

Prueba completa: `node e2e/vision.mjs http://localhost:4000 [carpeta-capturas]`. Opcionalmente `VIDEO=<archivo>`.

## Qué se probó y qué no

| | Dónde | Resultado |
|---|---|---|
| Servicio Python (16 pruebas: extracción, etiquetas, Roboflow con API simulada, reparto, cola, entrenamiento real en CPU, cancelar/reanudar, versiones, pre-etiquetado, comparación) | Linux, CPU | ✔ |
| API Node: índice según el controlador, instalación con uv simulado, permisos, reenvío real | Linux | ✔ |
| Flujo completo en el navegador (`e2e/vision.mjs`) contra el servidor Node **y** contra el servidor Rust del .exe | Linux, CPU | ✔ |
| Instalación con uv real, Python 3.12, PyTorch 2.9.1 y requisitos fijados, por el servidor Rust; después, el flujo completo con ese entorno | Linux | ✔ |
| Descarga de los pesos de Tobio desde la interfaz (SHA-256) y pre-etiquetado con ellos sobre video real | Linux | ✔ |
| **Entrenamiento en GPU NVIDIA y velocidad real** | — | **No probado aquí: este entorno no tiene GPU.** Hay que probarlo en la laptop |
| Descarga de uv con `curl.exe`/`tar.exe` y CUDA en Windows | — | No probado aquí (sin Windows real). Se probó el mismo flujo en Linux |
| Importar desde Roboflow con una clave real | — | No probado aquí: este entorno no puede conectarse a Roboflow. Se probó con una API simulada y con un zip |
