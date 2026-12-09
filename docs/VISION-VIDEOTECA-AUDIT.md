# Fase 0 · Auditoría: modelo propio en la Videoteca y en vivo

> **Histórico.** Describe una fase anterior al cambio al stack de volleyball_analytics (diciembre de 2026). Tobio, la familia «Detección», VolleyVision, los prototipos de pose y el entrenamiento dentro de la app ya no existen; lo vigente está en [`VISION.md`](VISION.md).

Fecha: 8 dic 2026. Solo lectura: no se cambió nada del proyecto. Rama revisada: `vision` (commit `88068ba`).

---

## 1. Cómo está hecha la Videoteca hoy

| Pieza | Cómo es | Dónde |
|---|---|---|
| **Archivo** | Un archivo por video: `<datos>\videos\<id>.bin` (`%LOCALAPPDATA%\BorregosPerformance\videos\` en el .exe). Sin extensión: el formato real va en `mime` | `apps/desktop/src/server/video.rs` (`file_of`), `apps/api/src/routes/video.ts` |
| **Datos del video** | Tabla `videos` (SQLite en el .exe, PostgreSQL en el servidor): `id`, `match_id` (**obligatorio**: todo video pertenece a un partido), `label`, `source` (`upload` / `recording` / `url`), `mime`, `size_bytes`, `status` (`uploading`, `processing`, `ready`, `error`), `duration_ms`, `origin_ms` (reloj del servidor en el segundo 0), `offset_ms`. Además: puntos de sincronización, clips, listas y exportaciones | `apps/desktop/assets/schema_v2.sql`, `apps/api/migrations/003_video_analysis.sql` |
| **Cómo entra** | Subida por trozos (`PUT /videos/:id/content`) y `finalize`. Grabación en vivo desde el navegador (WebM VP9 de celular o computador, remuxeada con FFmpeg). Enlaces (`url`), que no tienen archivo local | `lib/video/api.ts`, `lib/video/recorder.ts` |
| **Listado** | `GET /api/videos` (por organización, opcionalmente por partido). La pantalla agrupa por temporada y partido, con filtros por fuente y búsqueda; miniatura generada en el navegador | `pages/VideoLibraryPage.tsx`, `components/video/Thumbnail.tsx` |
| **Reproductor** | `VideoPlayer`: HTML5 con lectura por rangos HTTP (no carga el partido entero), velocidades, paso de fotograma (supone 30 fps). Ya tiene una **capa encima** (`overlay`) y un aviso del tiempo en cada fotograma de pantalla (`onTime`) | `components/video/VideoPlayer.tsx` |
| **FFmpeg** | Va dentro del .exe (9.0.2, GPL). Se usa para remuxear grabaciones y exportar MP4 | `apps/desktop/src/server/media.rs` |

**Consecuencias para el diseño**
- **Análisis**: los archivos `<id>.bin` se leen con OpenCV sin problema (probado en la Fase 1 al enlazar videos de la Videoteca). Los videos de tipo **enlace** no tienen archivo local: no se podrán analizar.
- **Grabación en vivo**: lo grabado en el modo «En vivo» debe ir a **un partido**, porque la base de datos lo exige.
- **Sincronía**: `onTime` va con la animación de pantalla, no con el fotograma real. Para que las cajas no «tiemblen», el overlay debe usar `requestVideoFrameCallback`, que da el tiempo exacto del fotograma mostrado. WebView2 (Chromium) lo soporta.

## 2. Cómo carga hoy el pipeline la versión activa

| Qué | Hoy |
|---|---|
| **Versión activa** | `models/active.json` → `models/versiones/vNNN/model.pt` (+ `metadata.json` con el `imgsz` de entrenamiento) | 
| **Quién la usa** | Solo **pre-etiquetar** y **comparar versiones**: cada trabajo hace `YOLO(model.pt)` desde cero, en FP32, y lo libera al terminar. El entrenamiento corre en un proceso aparte |
| **Caché del modelo** | No hay. Tampoco FP16, TensorRT ni ROI |
| **Análisis de video** | **No existe**: hoy solo se procesan fotogramas sueltos (entrenamiento) |
| **Seguimiento (tracking)** | **No existe en la app.** Solo está el código de Tobio **sin integrar**: BoT-SORT con re-identificación, solo lado cercano, y Kalman del balón que solo predice hacia adelante |
| **Homografía / calibración** | **No existe en la app.** Tobio tiene un `solvePnP` con focal adivinada y un detector de cancha que solo funciona detrás de la línea de fondo, como tu cámara |
| **Cola** | Sí: dos carriles (GPU: entrenar, evaluar, pre-etiquetar; E/S: extraer, importar, descargar), cancelar, reanudar y persistencia. **Se reutiliza tal cual** |

> Importante: pediste reutilizar «homografía y tracking ya existentes». **No existen todavía en la app.** La fase
> anterior que los iba a construir (Fase 2 del plan de visión) no se hizo. Se construirán aquí, una sola vez, y los
> usarán el análisis de la Videoteca y el modo en vivo.

## 3. FPS por etapa

**No puedo medir tu GPU desde aquí**: este entorno no tiene GPU y tu laptop no está conectada a esta sesión.
Lo que sí medí, en la CPU de este entorno (4 núcleos Xeon), sirve para ver **qué etapa pesa**:

| Etapa | Medido aquí (CPU) | Peso |
|---|---|---|
| Decodificar 1080p H.264 (OpenCV/FFmpeg) | 1,3 ms/fotograma (720p: 0,7 ms) | Bajo |
| Copia de un fotograma 1080p | 0,5 ms | Bajo, pero se evita |
| **Detección YOLO11s a 960 px** | **104 ms** (≈10 FPS) | **Domina** |
| Detección YOLO11s a 640 px | 59 ms | |
| Detección YOLO11n a 640 px | 29 ms | |
| Detección en un **recorte 320×320** (ROI del balón) | 30 ms | ~3,5× menos que el fotograma entero a 960 |
| Seguimiento ByteTrack (14 jugadores) | 0,6 ms | Despreciable |
| Kalman del balón | 0,004 ms | Despreciable |
| Homografía de 15 puntos a metros | 0,001 ms | Despreciable |
| JPEG de vista previa 960×540 (para la interfaz) | 1,3 ms | Bajo, en su propio hilo |

**En tu RTX 4060 (estimación, NO medida).** Ultralytics publica unos 2,5 ms por fotograma para YOLO11s a 640 px con
TensorRT FP16 en una T4. A 960 px hay 2,25× más píxeles. Con eso estimo, por fotograma:
- **4–8 ms con TensorRT FP16** y **10–15 ms con PyTorch FP16**;
- más 2–4 ms de preparar la imagen y filtrar cajas en Python.

En ambos casos debería sobrar margen para 25 FPS en vivo, pero son estimaciones. Una laptop con el cargador
desconectado o caliente rinde menos.

**Cómo obtener los números reales**, a elegir:
- **A, ahora mismo**: conectas tu laptop a esta sesión (app de escritorio de Claude → Ajustes → Claude Code →
  Remote Control) y corro una medición de solo lectura con tu versión activa, sin cambiar nada de la app.
- **B, primer paso de la Fase 1**: un botón **«Medir rendimiento»** en la app mide cada etapa en tu GPU, con tu
  modelo, en PyTorch FP32/FP16 y en TensorRT si está instalado. Me pasas el resultado. Ese panel queda en la app.

## 4. Diseño de integración propuesto

### Principio: un solo motor
Un módulo nuevo `vision/borregos_vision/pipeline/` con **una** implementación de cada pieza, usada por la
Videoteca y por el modo en vivo:

| Pieza | Qué hace | Reutiliza |
|---|---|---|
| `runtime.py` | Carga la versión activa **una vez** y la mantiene en memoria por versión y motor (`.pt` FP16 o `.engine` TensorRT). Si cambia la versión activa, recarga sola | `models.active_id`, `model_path`, `metadata.json` |
| `ball.py` | Kalman del balón + **ROI**: detecta en un recorte alrededor de la posición predicha; fotograma completo solo si se pierde. En video guardado también rellena huecos hacia atrás (interpolación), cosa que en vivo no se puede | Idea del Kalman de Tobio, corregida |
| `players.py` | Seguimiento **ByteTrack**, como pediste, con el tracker de Ultralytics. Necesita el paquete `lap` (pequeño, ~1 MB) | Ultralytics |
| `calibration.py` | Homografía imagen ↔ cancha en metros (9 × 18) con 4 esquinas + línea de la red. Propuesta automática con el modelo de cancha de Tobio y ajuste con clics | Pesos de cancha de Tobio |
| `analyze.py` | Análisis de un video guardado: decodificación en su hilo, inferencia por **lotes** en FP16, seguimiento, balón y escritura de resultados | Cola de trabajos (carril GPU) |
| `live.py` | Sesión en vivo con hilos y colas de 1–2 elementos | Las mismas piezas |
| `bench.py` | «Medir rendimiento» por etapa | Las mismas piezas |

### Resultados por video: formato propuesto (**pide tu confirmación**)
Junto al video, en `<datos>\videos\<id>.vision\`:
- `analysis.json`: versión del modelo y **SHA-256 de su `model.pt`**, tamaño de imagen, parámetros, calibración
  usada, estado, fecha, fotogramas analizados, **% de fotogramas con balón detectado**, FPS y tiempos por etapa;
- `detections.sqlite`: una fila por fotograma (tiempo en ms, cajas, track de cada jugador, balón detectado,
  predicho o interpolado).

SQLite va incluido en Python, sin instalar nada. Permite pedir «la ventana de 10 s alrededor del minuto 23» sin
leer todo: una hora a 30 fps son ~108.000 fotogramas, unos 40–60 MB. Un JSON único sería demasiado grande para el
reproductor.

**Desactualizado**: si la versión activa ya no es la usada, el video se marca «desactualizado» y ofrece «Reanalizar».
Los resultados viejos se ven hasta que termina el nuevo análisis. Al borrar un video de la Videoteca se borra
también su carpeta `.vision`. Esto requiere un cambio pequeño en los dos servidores.

### Videoteca (Fase 1)
- **En cada video**: estado (sin analizar · en cola · analizando 43 % · analizado vNNN · desactualizado),
  «Analizar» / «Reanalizar» y «Ver con detecciones». Los de tipo enlace no se analizan.
- **Por lotes**: casillas y «Analizar seleccionados», en orden y uno a la vez en el carril GPU que ya existe, con
  cancelar.
- **Reproductor con overlay**:
  - lienzo encima del `VideoPlayer` actual, sincronizado con `requestVideoFrameCallback`;
  - pide las detecciones por ventanas de tiempo;
  - casillas para jugadores, balón, trayectoria (últimos ~1,5 s) y cancha calibrada;
  - lista de huecos sin balón para revisar.

  Se dibuja en la interfaz, nunca en la inferencia.
- **Calibración por video**:
  - clics en las 4 esquinas y en los extremos de la red, con propuesta automática;
  - se guarda como **perfil de cámara** (`vision\cameras\<id>.json`), reutilizable en otros videos de la misma
    cámara;
  - cada video recuerda su perfil.

### En vivo (Fase 2)

```
captura ──(cola 1, descarta viejo)──▶ detección GPU ──(cola 2)──▶ seguimiento ──▶ interfaz (preview + datos)
   └──────────▶ grabación FFmpeg (todos los fotogramas, NVENC si existe, si no x264)
```

- **Entrada**: webcam (lista de nombres desde DirectShow con el FFmpeg incluido) o RTSP, con **vista previa** antes
  de iniciar. Ojo: en Windows una webcam no suele poder usarse a la vez en dos programas. Mientras la use el modo
  En vivo, no estará disponible para la cámara del Centro de partido.
- **Sin retraso acumulado**: si la detección se atrasa, se procesa siempre el fotograma más nuevo y los viejos se
  descartan. La grabación sí guarda todos.
- **Hacia la interfaz**: un solo flujo HTTP con fotograma JPEG (960×540) + detecciones con el mismo número de
  fotograma. El navegador dibuja las cajas sobre ese mismo fotograma: sincronía exacta y **retraso medido** (hora
  de captura → hora en pantalla).
- **Panel**: FPS de captura, de detección y mostrados; retraso; ms por etapa; fotogramas descartados; versión del
  modelo.
- **Reconexión automática** con espera creciente si se cae el stream.
- **Grabación**: al iniciar se crea el video en la Videoteca, en el partido que elijas, con el mismo `finalize` que
  las grabaciones actuales. Se guardan sus detecciones en vivo para reanalizarlo después.
- **Cambio de versión activa durante el vivo**: se carga la nueva en segundo plano y se cambia sin cortar.

### Eficiencia
- **TensorRT FP16**: necesita instalar `tensorrt` (**~1,5–2 GB, pide tu confirmación**). El motor se construye en tu
  laptop (2–5 min) y se guarda por versión: `versiones\vNNN\engines\<gpu>-<tamaño>-fp16.engine`. Hacen falta
  **dos motores** por versión (fotograma completo y recorte del balón), porque TensorRT funciona mejor con tamaños
  fijos. Sin TensorRT funciona igual con PyTorch FP16, más lento.
- **ROI del balón**: recorte de ~320–416 px alrededor del Kalman a resolución nativa. El balón se ve más grande
  para el modelo y cuesta menos que el fotograma entero a 960–1280.
- **Salto adaptativo**: si no hay balón en 3 s y hay poco movimiento (pausas, tiempos muertos), se detecta 1 de
  cada 3 fotogramas; se vuelve al ritmo completo al primer movimiento o balón.
- **Sin copias innecesarias**: el fotograma se decodifica una vez y lo comparten detección, grabación y vista
  previa. No se dibuja en la GPU ni en el hilo de inferencia.
- **Si no se llega a 25 FPS**, te pregunto antes de aplicar alguna de estas opciones, en orden de lo que menos
  calidad cuesta:

  | Opción | Qué se pierde |
  |---|---|
  | TensorRT FP16 | Nada visible, salvo variaciones de ±0,5 % de mAP |
  | Jugadores 1 de cada 2 fotogramas (el balón sigue en todos con ROI) | Cajas de jugadores algo menos precisas en movimientos rápidos |
  | Fotograma completo a 640 en vez de 960 | Jugadores del fondo y balón lejano peor detectados |
  | YOLO11n en vez de s | Menos precisión en todo |

### Validación (al final de cada fase)
- **FPS por modo** (Videoteca y en vivo) y **% de fotogramas con balón detectado**. Ojo: ese porcentaje **no es
  precisión**, porque un falso positivo también cuenta como «detectado».
- **Precisión real**: si el video tiene fotogramas revisados en Entrenamiento, se comparan con lo que detecta el
  análisis y se da precisión y recall del balón.
- **Casos donde falla**: lista de los huecos sin balón más largos y de los saltos imposibles de la trayectoria.
- **Cambio de versión activa**: Videoteca marca «desactualizado»; en vivo cambia el número de versión en el panel.

### Qué NO hará esta etapa
- No genera acciones de scouting (saque, ataque…) ni reportes P-2: eso es la clasificación de eventos, pendiente.
  Aquí se producen detecciones, seguimiento y trayectoria.
- No identifica jugadores por nombre: los tracks son números. La asignación manual era otra fase pendiente.

---

## 5. Decisiones que necesito antes de la Fase 1

1. **Medición de FPS en tu GPU**: ¿opción A (conectas la laptop ahora) u opción B (botón «Medir rendimiento» al
   empezar la Fase 1)?
2. **Formato de resultados**: ¿apruebas `<id>.vision\analysis.json` + `detections.sqlite` junto al video?
3. **Grabación en vivo**: la base de datos exige que cada video sea de un partido. ¿Eliges el partido al empezar,
   que es lo que propongo, o quieres permitir videos «sin partido»? Eso cambia la base de datos de las dos versiones.
4. **GPU compartida**: propongo que mientras «En vivo» esté activo la cola GPU espere, y que no se pueda iniciar
   el vivo durante un entrenamiento (la app ofrecerá pausarlo; se reanuda después). ¿De acuerdo?
5. **Paquete `lap`** (pequeño, para ByteTrack): ¿lo agrego?
6. **TensorRT** (~1,5–2 GB): lo pediré en la etapa de eficiencia. Antes, todo funciona con PyTorch FP16.
