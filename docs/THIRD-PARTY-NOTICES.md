# Avisos de terceros — Borregos Performance

## FFmpeg (incluido en BorregosPerformance.exe)

La exportación de compilaciones de video y la reparación de grabaciones en vivo usan **FFmpeg 9.0.2**
(compilación estática para Windows x86-64 distribuida por el proyecto *imageio-ffmpeg* 0.8.2).

- Licencia: **GNU General Public License v3** (la compilación incluye libx264 y libvpx).
  Texto completo: https://www.gnu.org/licenses/gpl-3.0.html
- Código fuente de FFmpeg: https://ffmpeg.org/download.html (versión 9.0.2)
- Origen del binario: https://pypi.org/project/imageio-ffmpeg/0.8.2/ (archivo `imageio_ffmpeg-0.8.2-py3-none-win_amd64.whl`)
- FFmpeg se ejecuta como programa independiente (proceso aparte); la aplicación no enlaza su código.
  Se extrae la primera vez que se necesita en `<carpeta de datos>\tools\ffmpeg-9.0.2.exe`.
- Si prefieres usar tu propia copia de FFmpeg, define la variable de entorno `FFMPEG_PATH`
  o elimina la copia extraída y coloca `ffmpeg.exe` en el PATH.

FFmpeg es una marca de Fabrice Bellard, creador del proyecto FFmpeg.

## Módulo de visión (Visión → Modelos)

No va dentro del .exe salvo el código propio del servicio (`vision/borregos_vision`). Python, PyTorch y Ultralytics
se descargan al pulsar **Instalar** y quedan en `<carpeta de datos>\vision\runtime\`. Los modelos se descargan desde
Visión → Modelos y quedan en `<carpeta de datos>\vision\models\stack\`. Ningún peso de terceros va en el .exe.

### Los modelos: el stack de volleyball_analytics

Origen: https://github.com/masouduut94/volleyball_analytics (Masoud Masoumi Moghadam), commit `05195cf`. Los pesos
no traen licencia propia: se registran con la del repositorio, **GPL-2.0**, más la de su punto de partida. Las
imágenes de entrenamiento son de transmisiones de TV (canal «Volleyball Watchdog»), con derechos de terceros.
La app no copia código del repositorio: descarga los pesos y usa su propio adaptador. **Uso personal, no comercial.**
De cada ZIP de Google Drive solo se transfiere el archivo útil (rangos HTTP); tamaño y CRC-32 salen del índice del
ZIP y la huella SHA-256 está fijada en `vision/borregos_vision/stack.py`: un archivo distinto se rechaza.

| Modelo (en la app) | Archivo | Licencia | Fuente y huella |
|---|---|---|---|
| **Balón** — YOLOv8n-seg, 1 clase, 1024 px | `ball_segment/model1/weights/best.pt` (6 836 131 bytes) | GPL-2.0 (repositorio) · AGPL-3.0 (base YOLOv8 de Ultralytics) | Drive `1KXDunsC…` (`ball_segment.zip`), CRC-32 `85eb22a5`, SHA-256 `3dffdc1d…40ec` |
| **Jugadores** — yolo11l-pose (personas + 17 puntos) | `yolo11l-pose.pt` (53 164 402 bytes) | **AGPL-3.0** (Ultralytics) | https://github.com/ultralytics/assets/releases/tag/v8.3.0 — es el modelo de personas que volleyball_analytics usa por defecto. SHA-256 `61921abe…cee0` |
| **Cancha** — YOLOv8m-seg | `court_segment/weights/best.pt` (54 827 467 bytes) | GPL-2.0 · AGPL-3.0; dataset de Roboflow Universe «thesis-r4nbe/volleyball-court-seg» (licencia no verificada desde aquí) | Drive `1bShZ7hx…` (`court_segment.zip`), CRC-32 `0511e634`, SHA-256 `593d8c0a…8d87` |
| **Estado de juego** — VideoMAE-base afinado (saque / juego / sin juego) | `game-state/3-states/checkpoint/model.safetensors` (344 940 412 bytes) + `config.json` + `preprocessor_config.json` | GPL-2.0 · **CC BY-NC 4.0** (base `MCG-NJU/videomae-base-finetuned-kinetics`: solo uso no comercial) | Drive `18vtJSLI…` (`game-state.zip`, 957 MB; se transfieren ~320 MB), CRC-32 `2ba1f086`, SHA-256 `801b8d1f…f7dc` |
| **Acciones** — YOLOv8n, 6 clases (ball, block, receive, set, spike, serve) | `action_detection/6_class/1/weights/best.pt` (6 290 265 bytes) | GPL-2.0 · AGPL-3.0 | Drive `1o-KpRVB…` (`action_detection.zip`), CRC-32 `562f4d2e`, SHA-256 `bfd7f235…ef109` |

Las métricas que publica el autor (mAP50 0,95–0,995, exactitud 0,99) se muestran tachadas como «no cuenta»: su
validación son fotogramas vecinos de los mismos videos del entrenamiento. La medida que cuenta es la de tus videos de
validación (Visión → Modelos → Validación).

### Paquetes de Python

| Componente | Licencia | Notas |
|---|---|---|
| **Ultralytics YOLO** 8.4.230 | **AGPL-3.0** (https://ultralytics.com/license) | Según Ultralytics, la AGPL cubre también los modelos. Uso personal: sin problema práctico. Para distribuir o vender la app haría falta publicar el código bajo AGPL o una licencia Enterprise |
| PyTorch 2.9.1 / torchvision 0.24.1 | BSD-3-Clause | Desde download.pytorch.org (CUDA) |
| uv 0.11.32 (Astral) | MIT / Apache-2.0 | Desde PyPI, SHA-256 fijado |
| Python 3.12 (python-build-standalone) | PSF | Lo descarga uv |
| OpenCV (opencv-python-headless) | Apache-2.0 | |
| lap (asignación lineal para ByteTrack) | BSD-2-Clause | |
| FastAPI / Starlette / Uvicorn | MIT / BSD-3-Clause | |
| **transformers** 5.27.0 y sus dependencias (huggingface-hub, tokenizers, safetensors, …) | Apache-2.0 (y MIT / BSD en las dependencias) | Componente opcional «Estado de juego»: se instala al descargar ese modelo, desde PyPI con uv, sin cambiar ningún paquete que ya tengas (copia previa de la lista y comando para deshacerlo) |
| **dill** 0.4.1 | BSD-3-Clause | Componente opcional «Cancha»: el modelo de cancha se guardó con dill. Mismo procedimiento que el anterior |

### Ya no se usan

Tobio (Daniel Lu), VolleyVision (Shakhansho Sabzaliev), YOLO11s-pose y los datasets de acciones de Roboflow ya no
forman parte de la app ni del .exe. Si los habías descargado o entrenado, la primera vez que arranca esta versión
los mueve sin tocar a `<carpeta de datos>\vision\models\respaldos\<fecha>-antes-del-stack\` (con un `LEEME.json`);
«Borrar respaldo» en Visión → Modelos los elimina.
