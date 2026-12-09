# Fase 0 — Auditoría de volleyball_analytics como motor adicional

> **Histórico.** Describe una fase anterior al cambio al stack de volleyball_analytics (diciembre de 2026). Tobio, la familia «Detección», VolleyVision, los prototipos de pose y el entrenamiento dentro de la app ya no existen; lo vigente está en [`VISION.md`](VISION.md).

**No se cambió el código del proyecto.** Este documento es lo único nuevo en el repo.
- La rama `vision` sigue en `c3a8d87`.
- volleyball_analytics se clonó con sus submódulos en una carpeta aparte (`/home/user/terceros/volleyball_analytics`):
  - repo principal: commit `05195cf`, del 08-10-2026;
  - `src/ml_manager`: `18f7bc9`;
  - `src/vb_backend`: `204f55e`;
  - `src/vb_gui/vb_annotator`: `12d5b7a`.
- Autor: Masoud Masoumi Moghadam.

**No se descargó ningún peso completo.** De Google Drive solo se leyó lo siguiente:
- el índice de cada ZIP (sus últimos KB);
- los archivos pequeños de configuración y métricas (`config.json`, `args.yaml`, `results.csv`);
- el encabezado de `model.safetensors` (147 KB de 345 MB), con los nombres y formas de los tensores;
- el inicio del `.pt` de acciones (500 KB de 6,3 MB), con la lista de clases de Python que necesita. Esa lista se leyó sin ejecutar nada.

## Resumen en 8 puntos

1. **Lo realmente nuevo es el estado de juego (SERVICE / PLAY / NO-PLAY).**
   - Es un VideoMAE-base de 86 M de parámetros, afinado desde `MCG-NJU/videomae-base-finetuned-kinetics`. Usa 16 cuadros de 224×224 y 3 clases.
   - No tienes nada equivalente hoy: tus límites de rally salen de las acciones detectadas, no de un clasificador visual.
2. **El detector de acciones es pequeño:**
   - Arquitectura: YOLOv8n, 3 M de parámetros.
   - Clases (6): ball, block, receive, set, spike, serve. **No tiene defensa.**
   - Lo entrenaron a 1000 px; Ultralytics lo redondea a 1024.
   - Carga en tu Ultralytics 8.4.230: las 12 clases de Python que referencia el `.pt` existen en tu versión.
3. **Sus métricas publicadas están infladas.**
   - En el dataset de acciones de Drive, la validación son fotogramas vecinos de los mismos 4 videos del entrenamiento (val `12-frame_1511` y train `12-frame_1500…1513`). Su mAP50 = 0,96 no vale para tu cámara.
   - El estado de juego (exactitud 0,991) se dividió al azar por clip dentro de los mismos partidos. Tiene el mismo problema.
4. **Todo viene de transmisiones de TV** (canal de YouTube «Volleyball Watchdog»). Espero una caída clara en tu cámara fija.
   - En TV, las repeticiones, los primeros planos y los gráficos del marcador marcan los NO-PLAY. En tu cámara no existen esas pistas.
   - Lo mediremos en la fase 3 contra tus videos etiquetados.
5. **Los 4 pesos se pueden descargar hoy de Drive**, aunque solo una parte de cada ZIP sirve (tabla en c):
   - acciones: 13 MB, descarga directa;
   - balón: 41 MB;
   - cancha: 101 MB;
   - estado de juego: 913 MB, de los que solo sirven 345 MB (el resto es el estado del optimizador del entrenamiento).
   - La app puede bajar **solo los archivos útiles: ≈383 MB en lugar de 1,07 GB**.
   - El modelo de estado de juego «más rápido y preciso» del último commit (VideoMAE V2, 4 clases) **no está publicado**. Usaremos el de diciembre de 2023.
6. **Dependencias: no hay conflicto.**
   - Solo falta `transformers` y sus dependencias pequeñas.
   - Lo resolví en seco con tus versiones fijadas para Windows (torch 2.9.1, Ultralytics 8.4.230, numpy < 3): **ninguna versión tuya cambia**, solo se agregan 19 paquetes en Windows (unos 111 MB).
   - No hacen falta ni un entorno ni un proceso aparte.
7. **Licencias:**
   - repo GPL-2.0, `ml_manager` MIT;
   - base VideoMAE CC BY-NC 4.0;
   - bases YOLOv8 de Ultralytics AGPL-3.0;
   - imágenes de transmisiones de TV, con derechos de terceros.
   - Todo es compatible con uso personal no comercial. Propongo no copiar código suyo y escribir un adaptador propio.
8. **Costo:** una ventana de VideoMAE equivale a **7,4 cuadros** de tu modelo principal (180 frente a 24 GFLOPs).
   - Una ventana por segundo suma un 25 % al modelo principal; una cada 0,5 s, un 49 %.
   - **No pude medir en GPU:** este entorno no tiene GPU y tu laptop no está conectada.

---

## a) Qué hay en el repo

| Parte | Qué hace | ¿Lo usamos? |
|---|---|---|
| `src/ml_manager` (MIT) | Envuelve 5 modelos: acciones, balón (segmentación), cancha (segmentación), jugadores (yolo11l-pose de Ultralytics, no es suyo) y estado de juego (VideoMAE) | Solo como referencia: escribo un adaptador propio |
| `src/demo.py` | Cada 30 cuadros clasifica el estado y dibuja cajas | No. Es un demo que escribe un video |
| `notebooks/setup.ipynb` | Descarga el ZIP de pesos y prueba los modelos | No. Tú no usarás notebooks |
| `src/vb_gui/vb_annotator` (MIT) | Anotador PyQt. Su versión nueva del clasificador espera un `.pt` de VideoMAE V2 | No. Su modelo V2 no está publicado |
| `src/vb_backend` (sin licencia) | FastAPI + Postgres para guardar resultados | No. Tu sistema ya guarda todo |
| `main.py` | «coming soon» | No existe |
| Estadísticas | «planeadas» | No existen: las calcula tu sistema |

### Cómo aplica el estado de juego (lo que hay que respetar para no degradarlo)

**Entrenamiento:**
- clips de **1 s** (unos 30 cuadros a 30 fps);
- de cada clip toma **16 cuadros**, uno por segmento (el centro del segmento al evaluar);
- normaliza con la media y la desviación de ImageNet.

**Inferencia en `ml_manager`:**
- **aplasta el cuadro completo a 224×224, sin recortar**;
- ventanas de 30 cuadros sin solaparse;
- usa FP16 siempre, también en CPU.
- Lo importante es no recortar: el preprocesador estándar de Hugging Face sí recortaría el centro (224 de 398 px de ancho) y **cortaría las zonas de saque de una cámara lateral**.

**Etiquetas (dataset de Drive):**
- 7 videos con XML de CVAT, con las marcas `serving-start`, `serving-end` e `in-game-end`;
- service = de `serving-start` a `serving-end`;
- play = de `serving-end` a `in-game-end`;
- no-play = de `in-game-end` al siguiente saque.
- Reparto del entrenamiento: 7136 no-play (49 %), 4886 play (34 %), 2447 service (17 %).

**Consecuencia para tu fase 2:**
- la ventana se define en **segundos** (1 s), no en cuadros, para que funcione igual a 30 o a 60 fps;
- el paso puede ser de 0,5 a 1 s;
- SERVICE dura poco, unos 1–2 s por rally, así que necesita suavizado temporal.

## b) Dependencias

| Paquete | Ellos (`pyproject.toml`) | Tu entorno (laptop) | Para inferir hace falta |
|---|---|---|---|
| torch | ≥ 2.12 (CUDA 13.2) | 2.9.1 (índice según el driver) | El tuyo. El checkpoint es un `state_dict` y carga igual |
| torchvision | ≥ 0.27 | 0.24.1 | El tuyo |
| ultralytics | ≥ 8.4.67 (conda: 8.4.66) | 8.4.230 | El tuyo |
| numpy | ≥ 2.5.1 (conda: 1.26.4, se contradice) | ≥ 1.26, < 3 | El tuyo |
| opencv | opencv-python ≥ 4.11 | opencv-python-headless | El tuyo |
| transformers | ≥ 5.12 | — | **5.27.0 (nuevo)** |
| huggingface-hub, tokenizers, safetensors, … | (vía transformers) | — | **Nuevos**: 19 paquetes en total, ~111 MB |
| timm | solo para VideoMAE V2 | — | **No**: el modelo publicado es V1 |
| PySide6, PyQt6, jupyterlab, psycopg2, sqlalchemy, pytorchvideo, supervision, … | GUI, backend y notebooks | — | **No** |

**Cómo lo verifiqué:**
- Resolución en seco con `uv pip compile` para Windows / Python 3.12 con tus `requirements.txt` + torch 2.9.1: agregar `transformers` **no cambia ninguna versión existente**, solo agrega paquetes.
- En una carpeta aislada (fuera de tu entorno), `transformers` 5.27 importa junto a Ultralytics 8.4.230.
- Con esa carpeta probé la carga del checkpoint:
  - El `config.json` y el `preprocessor_config.json` del modelo publicado cargan.
  - El checkpoint se guardó con transformers 4.36.2 y usa nombres viejos (`q_bias`, `v_bias`). Construí un checkpoint de prueba con **los 186 nombres y formas exactos leídos del archivo real**: transformers 5.27 los convierte solo, sin claves faltantes.

**Propuesta:**
- Mismo entorno y mismo proceso, con `transformers` como **componente opcional**.
- La app lo instala (con tu confirmación) solo cuando actives «Estado de juego».
- Versiones fijadas y sin acceso a Hugging Face al ejecutar (`HF_HUB_OFFLINE=1`; la configuración viene con el peso).
- Nunca `trust_remote_code`.
- Un proceso aparte duplicaría el contexto CUDA en tu GPU compartida, sin ganar nada.

## c) Pesos en Google Drive

| Peso | Archivo en Drive | Tamaño del ZIP | Lo útil dentro | Arquitectura | Entrenado | Métricas del autor (validación con fuga) |
|---|---|---|---|---|---|---|
| Acciones | `action_detection.zip` (`1o-KpRVB…`) | 13,1 MB, **descarga directa** | `best.pt` 6,3 MB | YOLOv8n, 6 clases, 1000 px | 15-11-2023, Ultralytics 8.0.209 | mAP50 0,96 · mAP50-95 0,81 · P 0,915 · R 0,92 |
| Balón (segmentación) | `ball_segment.zip` (`1KXDunsC…`) | 41 MB (aviso de Drive) | `best.pt` 6,8 MB. El ZIP trae también `.engine`, `.onnx` y `.torchscript` | YOLOv8n-seg, 1 clase, 1024 px | 11-2023 | caja mAP50 0,953 · máscara 0,922 |
| Cancha (segmentación) | `court_segment.zip` (`1bShZ7hx…`) | 101 MB (aviso) | `best.pt` 54,8 MB | YOLOv8m-seg, 640 px, 40 épocas | 03-2024 | 0,995 en todo (sospechoso de duplicados) |
| Estado de juego | `game-state.zip` (`18vtJSLI…`) | 913 MB (aviso) | `model.safetensors` 345 MB + 2 JSON. `optimizer.pt` (690 MB) no sirve | VideoMAE-base, 3 clases | 28-12-2023, transformers 4.36.2 | exactitud 0,991 · F1 0,990 |
| Todo junto | `weights.zip` (`1AVc5DrM…`, el que usa su código) | 989 MB | lo mismo de arriba | — | — | — |
| Todo junto (README) | `1__zkTmG…` | **404: el enlace del README está roto** | — | — | — | — |

**Descarga automática:** funciona hoy.
- Los archivos grandes muestran el aviso «no se pudo analizar en busca de virus»; la app lo confirma sola.
- Drive acepta pedir rangos de bytes. Así la app baja **solo** `best.pt` y `model.safetensors`: unos 383 MB de transferencia en lugar de 1,07 GB.
- Drive no publica SHA-256. Guardaré el de la primera descarga y avisaré si el archivo cambia.

**Si Drive bloquea la descarga** (pasa con archivos populares: «Demasiados usuarios han descargado este archivo»):
1. Abre el enlace del peso en tu navegador (están en la ficha del motor) y pulsa «Descargar de todos modos».
2. En la app: Entrenamiento → Acciones → motor «VolleyballAnalytics» → «Importar ZIP descargado».
   - La app extrae solo los archivos útiles, calcula el SHA-256 y registra fuente y licencia igual que en la descarga automática.
   - Ese botón se hace en la fase 1.

**Datasets en Drive** (no se necesitan ahora; solo para afinar en la fase 3 y solo si lo decides):

| Dataset | Archivo | Tamaño | Contenido |
|---|---|---|---|
| Acciones | `actions.zip` | 3,2 GB | 2455 train / 274 val (PNG de cuadro completo) de solo 4 videos (2, 3, 9, 12). El nombre (`<video>-frame_<n>`) permite agrupar por origen |
| Balón (segmentación) | `ball.zip` | 3,2 GB | 2729 imágenes + `coco_dataset.json` |
| Estado de juego | `game_status_dataset.zip` | 2,9 GB | 7 videos MP4 + 1 WEBM con XML de CVAT |

La wiki tiene intercambiados los enlaces de los datasets de balón y de acciones. El README los tiene bien.

## d) Carga en tu Ultralytics 8.4.230

- **Acciones (`.pt` detect):** referencia `DetectionModel`, `C2f`, `SPPF`, `Detect`, `DFL`, `Conv`, `Concat`, `Bottleneck`, `v8DetectionLoss`, `BboxLoss`, `TaskAlignedAssigner` e `IterableSimpleNamespace`.
  - **Las 12 existen en 8.4.230.**
  - Lo leí del `data.pkl` sin ejecutarlo.
  - Es el mismo caso que el YOLOv8m de VolleyVision (guardado con 8.0.x), que ya carga en tu `runtime.load_weights`.
- **Balón y cancha (`.pt` segment):** tu `runtime.load_weights` ya acepta `task`. Hay que pasar `task="segment"`.
- **Tamaño de imagen:**
  - `ml_manager` infiere a 640 aunque el modelo se entrenó a 1000/1024. Ese desajuste les quita precisión.
  - Yo usaré el tamaño de entrenamiento, leído del propio `.pt`, igual que hago con tus versiones.
- **Confirmación final:** la carga real con el peso descargado es lo primero de la fase 1. Si fallara, te lo digo antes de seguir.

## e) Qué aporta, qué ya tienes y qué falta

| Pieza | volleyball_analytics aporta | Ya tienes | Falta / propuesta |
|---|---|---|---|
| **Estado de juego** | VideoMAE-base, SERVICE / PLAY / NO-PLAY por ventana de 1 s | Nada visual. Los rallies salen de las operaciones (en vivo) o de `decodeChain` (video) | Módulo nuevo + barra de estado + familia «Estado de juego» (fases 2–3) |
| **Acciones** | YOLOv8n: serve, receive, set, spike, block | VolleyVision original (YOLOv8m: block, defense, serve, set, spike), prototipos de pose, tu familia «Acciones» (YOLO11s) | Adaptador + versión en la familia «Acciones» (fase 1) |
| **Defensa** | **No existe** | VolleyVision («defense») y prototipos de pose | Cubierta por tus motores y marcada en la interfaz. Su «receive» a mitad de rally puede ser una defensa: la gramática lo manda a pendientes y pide la opinión de tus motores |
| **Balón** | Clase «ball» dentro del detector de acciones + segmentación de balón (YOLOv8n-seg) | Tu detector (Tobio + tuyo) con Kalman y ROI | Segunda fuente opcional, apagada por defecto. Se activa solo si la fase 3 muestra mejora |
| **Cancha** | Segmentación (YOLOv8m-seg) → 4 esquinas | Calibración manual (homografía) en la Videoteca | Opcional, más adelante: proponer las esquinas para que solo las confirmes |
| **Jugadores** | yolo11l-pose genérico de Ultralytics | Tu detector + ByteTrack + YOLO11s-pose | Nada |
| **Equipos / números** | Nada | Plantilla y alineaciones. Lo de camisetas y números es la fase 2 de VolleyVision, **aún no hecha** | Tu fase 4 depende de ella: propongo hacerla antes o junto |
| **Estadística** | Nada («planeada») | Toda | Nada |

### Costo medido (CPU de este entorno, 4 hilos; misma arquitectura, pesos aleatorios)

| Modelo | Parámetros | GFLOPs | ms en CPU | Cuándo corre |
|---|---|---|---|---|
| **VideoMAE-base** (ventana 16×224²) | 86,2 M | **180,3** | 695 (lote 4: 755 por ventana, no gana) | 1–2 veces por segundo |
| Acciones VA (YOLOv8n) a 1024 | 3,0 M | 10,4 | 69 | En ventanas de contacto |
| Acciones VA (YOLOv8n) a 640 | 3,0 M | 4,0 | 37 | (referencia) |
| Balón VA (YOLOv8n-seg) a 1024 | 3,3 M | 14,5 | 96 | Solo si activas la fusión |
| Cancha VA (YOLOv8m-seg) a 640 | 27,2 M | 52,1 | 235 | Una vez por video |
| **Tu modelo principal** (YOLO11s, balón + jugadores) a 960 | 9,4 M | **24,3** | 157 | Cada cuadro |
| Tu familia Acciones (YOLO11s) a 640 | 9,4 M | 10,7 | 68 | En ventanas de contacto |
| VolleyVision original (YOLOv8m) a 640 | 25,8 M | 39,3 | 175 | En ventanas de contacto |

**Memoria de VideoMAE:**
- pesos: 345 MB en FP32 y **172 MB en FP16** (GPU);
- una ventana añade un pico de +125 MB (FP32, lote 1; en FP16 debería ser menos).

**Lectura:**
- Una ventana de VideoMAE cuesta lo mismo que 7,4 cuadros de tu modelo principal.
- Con video a 30 fps, una ventana por segundo suma **+25 %** al cómputo del modelo principal; una cada 0,5 s, **+49 %**.
- En su dataset, NO-PLAY es el 49 % del tiempo. Si en NO-PLAY se pausan pose, acciones y números y se baja la frecuencia del resto, el balance puede ser de ahorro. Lo mediré en la fase 2 antes de afirmarlo.
- El detector de acciones de VA es el más barato de los tres motores de acciones.

**GPU:**
- **Sin medir.** Este entorno no tiene GPU y tu laptop no está conectada.
- Propuesta: en la fase 1 agrego VideoMAE y el detector de VA a «Medir rendimiento». Así ves ms y VRAM en tu GPU desde la app, sin comandos.
- Si el costo resulta alto, en la fase 2 te doy opciones antes de aplicarlas:
  - menos ventanas por segundo;
  - 160 px en lugar de 224 (requiere reentrenar);
  - FP16, que ya es el modo previsto en GPU.

## Licencias y fuentes (para las fichas del motor)

| Elemento | Licencia | Fuente |
|---|---|---|
| Código volleyball_analytics | GPL-2.0 (`LICENSE`) | github.com/masouduut94/volleyball_analytics @ `05195cf` |
| `ml_manager` y `vb_annotator` | MIT | Submódulos @ `18f7bc9` / `12d5b7a` |
| Pesos de acciones, balón, cancha y estado de juego | Sin licencia propia: se registran como **GPL-2.0** (la del repo), más las de sus bases | Google Drive, IDs de la tabla c) |
| Base de estado de juego: VideoMAE (MCG-NJU), preentrenado en Kinetics-400 | **CC BY-NC 4.0** | huggingface.co/MCG-NJU/videomae-base-finetuned-kinetics @ `488eb9a` |
| Bases YOLOv8n / YOLOv8n-seg / YOLOv8m-seg | **AGPL-3.0** (Ultralytics) | Ultralytics |
| Imágenes de entrenamiento | Derechos de las transmisiones. **No redistribuir** | Canal de YouTube «Volleyball Watchdog» |
| Dataset de cancha | No lo pude leer: Roboflow está bloqueado aquí. Se registra al importarlo | universe.roboflow.com/thesis-r4nbe/volleyball-court-seg |

**No copio código suyo.** El adaptador es mío y llama a `transformers` y a Ultralytics directamente. El preprocesado (1 s → 16 cuadros, 224×224 sin recorte, normalización de ImageNet) se reimplementa a partir de esta descripción.

## Cambio en este entorno de trabajo

Drive y Hugging Face estaban bloqueados. Creé un entorno personal **«borregos-analisis»** que permite solo:
- `drive.google.com`;
- `drive.usercontent.google.com`;
- `huggingface.co`.

Esta sesión ya usa ese entorno. Tu laptop no se ve afectada.

## Decisiones antes de la fase 1

1. **Pesos:** ¿confirmas la descarga de los 4 pesos? Serían ≈383 MB, solo los archivos útiles.
   - Se descargarían aquí, para desarrollar y probar, y desde la app en tu laptop.
   - El de estado de juego (345 MB) se usa recién en la fase 2. Si prefieres, en la fase 1 bajo solo el de acciones (13 MB).
2. **`transformers` 5.27.0** (+18 paquetes pequeños, ~111 MB):
   - ¿apruebas instalarlo como componente opcional en el mismo entorno?
   - La app lo instalaría al activar «Estado de juego»; aquí, en mi entorno de desarrollo.
3. **Medición en GPU:** ¿agrego VideoMAE y el detector de VA a «Medir rendimiento» en la fase 1?
   - Sigue pendiente también tu medición anterior (FPS, % de balón, «Dónde falla»).
4. **Orden de fases:** tu fase 4 necesita equipos por color y números (la fase 2 de VolleyVision, sin hacer). ¿La hago antes de la fase 4 de este plan?

Tomo tu especificación del modo combinado ampliado («los candidatos de contacto como disparador») como respuesta a mi pregunta anterior: las detecciones fuertes sin contacto **no** entran solas.

## Fuentes

- Repo y submódulos clonados (commits arriba); wiki: `volleyball_analytics.wiki.git` @ `d383ac8`.
- Índices y archivos pequeños de los ZIP de Drive (IDs en la tabla c), leídos por rango de bytes.
- Fichas de Hugging Face: `MCG-NJU/videomae-base-finetuned-kinetics`, `MCG-NJU/videomae-base`, `OpenGVLab/VideoMAEv2-Base` (las tres CC BY-NC 4.0).
- Mediciones: el script `va_cost.py` del scratchpad de la sesión, con torch 2.15 (CPU), Ultralytics 8.4.230 y transformers 5.27.0.
