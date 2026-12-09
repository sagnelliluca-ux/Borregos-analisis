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

## Módulo de visión (Visión → Entrenamiento)

No va dentro del .exe salvo el código propio del servicio (`vision/borregos_vision`). Lo demás se descarga al
pulsar **Instalar** y queda en `<carpeta de datos>\vision\runtime\`.

| Componente | Licencia | Notas |
|---|---|---|
| **Tobio** (Daniel Lu), copia parcial en `vision/third_party/tobio` | El README dice MIT; el repositorio no tiene archivo LICENSE | https://github.com/FinityFly/tobio, commit `46fa777`. Sus pesos se descargan opcionalmente |
| **Ultralytics YOLO** 8.4.230 | **AGPL-3.0** (https://ultralytics.com/license) | Según Ultralytics, la AGPL cubre también los modelos que se entrenan con ella. Uso personal: sin problema práctico. Para distribuir o vender la app haría falta publicar el código bajo AGPL o una licencia Enterprise |
| PyTorch 2.9.1 / torchvision 0.24.1 | BSD-3-Clause | Desde download.pytorch.org (CUDA) |
| uv 0.11.32 (Astral) | MIT / Apache-2.0 | Desde PyPI, SHA-256 fijado |
| Python 3.12 (python-build-standalone) | PSF | Lo descarga uv |
| OpenCV (opencv-python-headless) | Apache-2.0 | |
| lap (asignación lineal para ByteTrack) | BSD-2-Clause | |
| FastAPI / Starlette / Uvicorn | MIT / BSD-3-Clause | |
| Dataset «volleyball-tracking» (RallyClips, Roboflow Universe) | CC BY 4.0 | Solo si se importa; hay que citar la fuente |
| **VolleyVision**, detector de acciones YOLOv8m (Shakhansho Sabzaliev, University of Central Asia) | El repositorio se contradice: el README dice **CC BY-NC-ND 4.0** y LICENSE.md es **AGPL-3.0** | https://github.com/shukkkur/VolleyVision, commit `b284ac8`, SHA-256 fijo `e536cc63…b035a`. **No va en el .exe**: la app lo descarga en tu equipo al pulsar «Descargar» (ND prohíbe redistribuir material modificado). No se copia código de VolleyVision |
| **volleyball_analytics**, detector de acciones YOLOv8n (Masoud Masoumi Moghadam) | Pesos sin licencia propia: se registran con la del repositorio, **GPL-2.0**, más **AGPL-3.0** de su base YOLOv8n (Ultralytics). Imágenes de entrenamiento de transmisiones de TV (canal «Volleyball Watchdog»), con derechos de terceros | https://github.com/masouduut94/volleyball_analytics, commit `05195cf`; Google Drive `1o-KpRVB…` (`action_detection.zip`). La app baja **solo** `action_detection/6_class/1/weights/best.pt` del ZIP (tamaño 6 290 265 bytes y CRC-32 `562f4d2e` fijos; SHA-256 `bfd7f235…ef109` fijo). **No va en el .exe**. No se copia código del repositorio (adaptador propio). Uso personal no comercial |
| **transformers** 5.27.0 y sus dependencias (huggingface-hub, tokenizers, safetensors, …) | Apache-2.0 (y MIT / BSD en las dependencias) | Componente opcional «Estado de juego»: solo se instala cuando lo activas, desde PyPI con uv, sin cambiar ningún paquete que ya tengas |
| **VideoMAE** (MCG-NJU), base del clasificador de estado de juego | **CC BY-NC 4.0** | En la fase 1 solo se usa su arquitectura (sin pesos) para «Medir rendimiento». Los pesos afinados de volleyball_analytics (GPL-2.0, 345 MB) se descargan en la fase 2, con tu confirmación |
| **YOLO11s-pose** (Ultralytics) | AGPL-3.0 | Release `v8.3.0` de ultralytics/assets. Ultralytics no publica SHA-256: se guarda el del archivo descargado y se comprueba que sea un modelo de pose de 17 puntos |
| Datasets de acciones de VolleyVision en Roboflow Universe (`shukur-sabzaliev-42xvj/volleyball-actions`, `shukur-sabzaliev1/volleyball_v2`) | No se pudo leer desde aquí; la app anota la línea «License:» de la exportación en la tarjeta del dataset | Según el informe del autor, incluyen imágenes derivadas del Volleyball Activity Dataset de TU Graz (sin licencia explícita; pide citar a Waltner, Mauthner y Bischof, 2014) |
