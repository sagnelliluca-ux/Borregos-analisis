# Fase 0 · Auditoría para la integración de visión por computadora (Tobio)

> **Histórico.** Describe una fase anterior al cambio al stack de volleyball_analytics (diciembre de 2026). Tobio, la familia «Detección», VolleyVision, los prototipos de pose y el entrenamiento dentro de la app ya no existen; lo vigente está en [`VISION.md`](VISION.md).

Fecha: 7 dic 2026. Solo lectura: no se cambió nada del proyecto. Tobio se clonó en una carpeta temporal fuera del
repositorio y no se ejecutó (los pesos `.pt` tampoco se cargaron; solo se leyeron sus metadatos como texto).

---

## a) Tu proyecto

| Pieza | Qué es | Dónde |
|---|---|---|
| Lógica (dominio) | TypeScript puro, sin I/O: diccionario de acciones, reductor del partido, rotaciones, estadísticas, reporte, índice de video | `packages/domain` |
| Interfaz | React 18 + Vite, React Router, TanStack Query, SVG propio (sin librería de componentes) | `apps/web` |
| Servidor web | Node + Fastify + PostgreSQL | `apps/api` |
| App de Windows | Rust (axum) + SQLite + Tauri 2/WebView2 → `Release/BorregosPerformance.exe` (FFmpeg 9 embebido) | `apps/desktop` |
| Gestor de paquetes | pnpm (JS) y cargo (Rust). **No hay Python ni `requirements.txt`** | raíz |

**Navegación (barra lateral izquierda)**: Inicio · Partidos · *Plantel* (Equipos, Jugadores) · *Video* (Análisis de
video, Videoteca) · *Administración* (Centro de control, Ajustes). Definida en `apps/web/src/pages/Layout.tsx`.

**Cómo entra el video hoy**

1. **Subida** de un archivo (`video/*`) en Videoteca → se guarda en el servidor local y se reproduce por HTTP Range.
2. **Grabación dentro de la app** durante el partido: cámara del computador (webcam/capturadora) o celular como cámara
   por Wi-Fi. Se graba en **WebM (VP9/VP8, 3 Mb/s)** con `MediaRecorder`; FFmpeg la remuxea para poder saltar.
3. **Transmisión** RTMP opcional (FFmpeg) con marcador superpuesto.

El video **no genera datos**: solo se *vincula* a los eventos por tiempo (ver b).

---

## b) Inventario: todo lo que reporta la app y de dónde sale

### Origen de los datos

> **Hoy el 100 % de los datos viene de etiquetado manual.** No hay visión por computadora en ninguna parte del código
> (busqué OpenCV, ONNX, TensorFlow, YOLO, MediaPipe: cero resultados).

Un scout, en el **Controlador** (celular, iPad o PC), registra cada contacto con 2–4 toques. Cada toque es una
**operación** que se guarda en un registro de solo-anexar (`MatchOp`, JSON) en PostgreSQL o SQLite. **Todo lo demás
se recalcula** a partir de ese registro con funciones puras (`replay` → `computeStats` → `buildMatchReport` /
`buildActionIndex`). Esto es importante para la Fase 3: si la visión produce **las mismas operaciones**, todos los
reportes salen solos y con el mismo formato.

**Operaciones** (`packages/domain/src/match.ts`):

| Operación | Campos |
|---|---|
| `set.start` | primer saque, alineaciones (P1–P6, líbero, roles 5-1), qué direcciones se registran, fuente de video |
| `action` | equipo, jugador (o equipo), **fundamento**, **evaluación**, extras: tipo, zona inicio, zona fin, nº de bloqueadores, flecha de saque, flecha de ataque |
| `point` | punto manual (sin acción) |
| `substitution` / `libero` | cambio / entrada-salida de líbero |
| `void` / `amend` | anular / corregir una operación anterior |

**Fundamentos y evaluaciones** (`dictionary.ts`, configurable):

| Fundamento | Evaluaciones | Extras que pide |
|---|---|---|
| Saque | Ace · Positivo · Permite organizar · Error | tipo (flotante / suspensión / flotante en salto), zona inicio, zona fin, flecha |
| Recepción | Perfecta · Positiva · Negativa · Error | zona fin |
| Colocación | Perfecta · Positiva · Imperfecta · Error | tipo (alta / rápida / atrás / zaguero) |
| Ataque | Punto · Positivo · Defendido · Bloqueado · Error | tipo (remate / finta / colocada / rápido), zonas, bloqueadores, flecha |
| Bloqueo | Punto · Toque · Permite defender · Error | zona |
| Defensa | Perfecta · Positiva · Negativa · Error | zona |
| Free ball | Buena · Mala · Error | — |
| Error | Red · Invasión · Doble · Rotación · Otro (puede ser «de equipo») | — |

**Tiempos**: `registeredAt` = reloj del servidor cuando el scout tocó; `eventAt` = `registeredAt` − retraso típico
del scout por fundamento (1,5–2,5 s); posición en el video = origen del video + puntos de sincronización manuales.
O sea, **el momento en el video es una estimación** que se corrige a mano.

### Lo que la app muestra o exporta (todo derivado de lo anterior)

| # | Reporte | Pantalla | Formato | Datos que necesita |
|---|---|---|---|---|
| 1 | Marcador, sets, parciales, duración | Centro de partido, Inicio, Partidos, marcador de transmisión | pantalla / PNG superpuesto | ganador de cada rally |
| 2 | Sacador, rotaciones P1–P6, líbero en cancha | Centro de partido, Controlador | pantalla | alineación inicial + ganador de cada rally + cambios |
| 3 | Estadísticas por jugador (18 columnas): Pts · Saque Tot/Ace/Err · Recepción Tot/Pos%/Perf%/Err · Ataque Tot/Pto/Err/Blq/Pto%/Efic · Bloqueo Pto · Defensa · Errores regalados | Centro de partido | tabla | jugador + fundamento + evaluación de cada acción |
| 4 | Comparativa de equipo: Side-out %, Break-point %, Recepción positiva, Eficacia de ataque, Puntos directos, Errores | Centro de partido | barras | ídem + quién sacaba |
| 5 | Evolución del marcador rally a rally | Centro de partido | gráfico | ganador de cada rally |
| 6 | Hoja oficial P-2/P-3: alineación por set, puntos por set, ganados/intentos por fundamento, break points, mejores anotadores, errores del rival, duraciones, box score, **tendencias de saque y remate** (flechas + zonas 1–6/fuera/red) | Reporte | página A4 imprimible / PDF | todo lo anterior + flechas y zonas |
| 7 | Índice de acciones con filtros (partido, equipo, jugador, fundamento, evaluación, set, rotación, posición, side-out/break-point, K1/transición, zonas, tipo, resultado del rally, rival, fechas) | Análisis de video → Resultados | lista + video | todo + momento en el video |
| 8 | Mapas de tendencia (% por zona) | Análisis de video → Tendencias | SVG | flechas / zonas |
| 9 | Clips, listas, comparación de jugadores | Análisis de video | lista / video | índice de acciones |
| 10 | Compilación de video | Listas → Exportar | **MP4** (FFmpeg) | segmentos de video |
| 11 | Balance de la temporada (sets, puntos, % victorias) | Inicio | cifras | resultados |

No existe exportación CSV ni DataVolley (`.dvw`): el documento de arquitectura la menciona, pero no está
implementada.

---

## c) Tobio, leído completo

**Repositorio**: 18 commits de un solo autor (Daniel Lu), proyecto final de un curso universitario (COMP3106),
último cambio el 20 abr 2026. 5 estrellas en GitHub.

### Licencia

| Componente | Licencia | Consecuencia |
|---|---|---|
| Código de Tobio | El README dice «MIT», pero **no hay archivo `LICENSE`** (ni texto completo ni aviso de copyright). GitHub no muestra licencia. | Uso probablemente aceptable, pero conviene pedirle al autor que agregue el archivo, o al menos citarlo en `THIRD-PARTY-NOTICES.md`. |
| Ultralytics (YOLO11, el motor que usa) | **AGPL-3.0**. Los propios pesos lo dicen dentro (`license: AGPL-3.0`). Según Ultralytics, la AGPL cubre también **los modelos que entrenes**, aunque uses tus datos. | Para uso interno del club sin distribuir la app, no hay problema práctico. **Si la app se va a vender o entregar a terceros**, hay que publicar el código bajo AGPL o comprar la licencia Enterprise de Ultralytics. |
| Dataset «volleyball-tracking-iyfk4» (RallyClips) | **CC BY 4.0**, versión 3 con 592 imágenes | Se puede usar citando la fuente. Necesita cuenta y API key gratuita de Roboflow para descargarlo. |

### Pesos

**Están accesibles y no hace falta AWS.** Los 5 modelos están dentro del repositorio (`app/backend/models/`,
85 MB en total; los agregó el autor para Docker). `config.py` todavía menciona un bucket S3, pero ningún código lo usa.

| Modelo | Base | Imagen | Clases | Mejor resultado (validación de su dataset) |
|---|---|---|---|---|
| Balón | YOLO11n | 640 | `volleyball` | mAP50 **0,72**, precisión 0,87, **recall 0,63**. El entrenamiento se rompió al final (pérdida NaN desde la época 92). |
| Jugadores | YOLO11n | 640 | `player` | mAP50 0,97 |
| Saque | YOLO11n | 640 | `serve` | mAP50 0,99 |
| Acciones | **YOLOv8m** (no 11) | 640 | `block`, `defense`, `serve`, `set`, `spike` | mAP50 **0,77**, recall 0,67 |
| Cancha | YOLO11n-seg | 640 | `court`, `line` | mAP50 (máscara) 0,97 |

Ojo: los notebooks se actualizaron en abril (YOLO11s-seg, balón a 1280 px, YOLO11m para acciones), pero los pesos
que hay en el repositorio son de la versión anterior. Esas métricas son sobre **sus** datasets; con tu cámara
pueden ser peores.

### Qué hace realmente cada parte

| Parte | Qué hace | Límites reales |
|---|---|---|
| **Cancha** | Segmenta la cancha en **solo 5 fotogramas** (los primeros 4 s), une las líneas y reduce a 4 esquinas. | Descarta la detección si la cancha se ve en perspectiva lateral: **solo sirve con la cámara centrada detrás de la línea de fondo**. No detecta la red. Si falla, la API acepta 4 esquinas a mano, pero no hay interfaz para marcarlas. |
| **Cámara 3D** | `solvePnP` con distancia focal **supuesta**, altura de cámara fija (7 m) y 3 factores de «calibración» que hay que ajustar a ojo. | No es una homografía al suelo propiamente dicha. La altura del balón sale del **tamaño en píxeles del balón**: con una sola cámara es muy ruidosa. |
| **Balón** | YOLO por fotograma + filtro de Kalman de velocidad constante; si se pierde, **predice hacia adelante** hasta 30 fotogramas. | No interpola entre detecciones (solo extrapola) y no descarta falsos positivos aislados. Detecta uno de cada ~1,6 balones visibles en su propio dataset. |
| **Jugadores** | YOLO + seguimiento **BoT-SORT** + re-identificación con ResNet18 de ImageNet. | **Solo sigue al equipo del lado cercano** (descarta todo lo que esté en el 35 % superior de la imagen o sea pequeño). Máximo 12 IDs. Los IDs son anónimos (1, 2, 3…): **no hay nombres ni números de camiseta** y no se pueden corregir. La re-identificación no está entrenada para personas ni uniformes iguales. |
| **Saque** | Un detector marca los fotogramas «en postura de saque» y agrupa ventanas de ≥ 120 fotogramas. Equipo que saca = arriba o abajo de la mitad de la cancha. | **No dice quién saca, a qué zona va ni cómo terminó.** Necesita las esquinas de la cancha para saber el equipo. |
| **Acciones** | Un detector por fotograma (`block`, `defense`, `serve`, `set`, `spike`) con ventana deslizante y «enfriamiento» por tipo (45 fotogramas para ataque, 120 para saque…). En el pipeline basta **un solo fotograma** para disparar un evento. | **Recepción y defensa son la misma clase** («defense»). No hay free ball ni errores. El enfriamiento puede tragarse acciones seguidas (colocación → ataque rápido). Falsos positivos frecuentes con umbral 0,2. |
| **Eventos** | Une cada acción al jugador cuyo recuadro más se solapa, y agrega altura del balón, «posición de colocación» (fórmula fija) y altura del bloqueo. | **No hay resultado del punto, ni ganador del rally, ni separación en rallies, ni marcador, ni calidad de ninguna acción.** |
| **Estadísticas (frontend)** | Cuenta toques por jugador y CSV propio. | Cuenta **cada ataque, bloqueo y saque como punto** (dato inventado): no se puede reutilizar. |
| **API** | FastAPI síncrona: `/process-video` procesa todo el video en la misma petición y **lo decodifica 5 veces** (una por modelo). | Sin cola, progreso ni cancelación. La caché usa **solo el nombre del archivo** (dos videos con el mismo nombre se confunden). Usuario/contraseña por defecto `tobio/tobio`. |
| **Entrenamiento** | 6 notebooks de Jupyter (Roboflow → `model.train` → ONNX), con Weights & Biases. | Nada desde una interfaz; sin versiones de modelo, sin métricas guardadas para comparar, sin editor de etiquetas. |
| **Otros** | Chat con Gemini (clave de API en el navegador), video de demostración, frontend React. | Se descarta todo. |

**Formato del video**: Tobio lee el número de fotogramas y los FPS de la cabecera. Las grabaciones de tu app son
**WebM de velocidad variable**, donde esos valores pueden ser falsos: habrá que decodificar por marca de tiempo.

---

## d) Tabla de requisitos: Tobio frente a tu inventario

✅ cubre · 🟡 a medias · ❌ falta

### Lo que necesita la visión para alimentar tus reportes

| Necesidad (de b) | Tobio | Qué falta |
|---|---|---|
| Leer video grabado de cámara fija | 🟡 | Decodificar por marca de tiempo (WebM), una sola pasada para todos los modelos, cola y progreso |
| Esquinas de la cancha + red, homografía a metros | 🟡 | Clics manuales en la interfaz, línea de red, homografía real al suelo, otras posiciones de cámara |
| Balón en cada fotograma | 🟡 | Interpolación entre detecciones, descarte de falsos positivos, reentrenar con tu cámara (recall 0,63) |
| Jugadores con seguimiento | 🟡 | ByteTrack (pediste ByteTrack, Tobio usa BoT-SORT), **ambos lados de la red**, cruces |
| Identidad (nombre/número) | ❌ | Asignación manual al inicio, corrección en cruces y salidas de cuadro |
| Separar el video en rallies | ❌ | Todo |
| **Ganador del rally / marcador** | ❌ | Todo (balón en el suelo + lado + último toque + reglas) |
| Saque: momento | ✅ | — |
| Saque: jugador | 🟡 | Solo si es del lado cercano y el recuadro coincide |
| Saque: zona destino / flecha | ❌ | Punto de bote del balón en la homografía |
| Saque: calidad (ace, error, rec. +/−) | ❌ | Reglas de contexto (siguiente toque, resultado) |
| Saque: tipo (flotante / suspensión) | ❌ | Pose (salto o no) |
| Recepción (distinta de defensa) | 🟡 | Se deduce por contexto: primer toque tras el saque |
| Colocación | 🟡 | Clase `set` existe; faltan calidad y tipo |
| Ataque | 🟡 | Clase `spike`; faltan tipo (finta/colocada), zona, resultado |
| Bloqueo | 🟡 | Clase `block`; faltan nº de bloqueadores, toque/punto |
| Defensa | 🟡 | Clase `defense`; falta calidad |
| Free ball | ❌ | Todo |
| Errores de reglamento (red, invasión, doble, rotación) | ❌ | Ver «no confiable» abajo |
| Pose (YOLO11-pose) | ❌ | Todo |
| Sustituciones / líbero | ❌ | Seguir manual (o desde la alineación) |
| Salida en tus operaciones `MatchOp` (mismo formato y reportes) | ❌ | Traductor eventos → operaciones, como borrador revisable |
| Momento exacto en el video | 🟡 | Tobio da el fotograma exacto: **mejora** sobre el retraso estimado de hoy |
| Video anotado (trayectoria + etiquetas) | ❌ | Tobio solo dibuja en el navegador; hace falta renderizar el MP4 |
| Validación con un video etiquetado a mano | ❌ | Todo |

### Lo que pediste para entrenar y operar

| Requisito | Tobio | Qué falta |
|---|---|---|
| Subir videos y extraer fotogramas (cada N / cambio de escena) | ❌ | Todo |
| Pre-etiquetar + editor de cajas con atajos | ❌ | Todo |
| Importar dataset Roboflow + mezclar + dividir train/val | 🟡 | Código de descarga en notebooks; falta mezcla, división y la interfaz |
| Entrenar YOLO11 en GPU en segundo plano, cola, cancelar/reanudar | 🟡 | Llamadas `model.train` en notebooks; falta todo lo demás |
| Progreso en vivo con gráficas | ❌ | Todo |
| Versiones de modelo, comparar, activar, revertir | ❌ | Todo |
| Reentrenar con correcciones | ❌ | Todo |
| Errores claros (falta de memoria de GPU…) | ❌ | Todo |
| En vivo (webcam/RTSP, TensorRT, 25+ FPS) | ❌ | Todo (Fase 5) |

**Resumen honesto**: de Tobio sirven directamente los **pesos como punto de partida**, el **filtro de Kalman** del
balón, la **segmentación de cancha** (solo para cámara detrás del fondo), la **plantilla de entrenamiento** de los
notebooks y la idea de unir acción ↔ jugador. Lo que más pesa en tus reportes (rallies, ganador del punto,
evaluaciones, zonas, identidad) **no existe** en Tobio y hay que escribirlo.

---

## Qué se puede y qué no se puede confiar a una sola cámara

| Confiable (con validación) | Aproximado (hay que medirlo en tu video) | No confiable: dejarlo manual o marcarlo como «sugerencia» |
|---|---|---|
| Inicio de cada rally (saque) | Ganador del rally (bote + lado + último toque) | Toques de bloqueo finos (¿rozó o no?) |
| Secuencia de toques y de qué lado de la red está el balón | Zona de destino del saque y del ataque | Balón dentro/fuera **cerca de la línea** |
| Posición de los jugadores en el suelo (pies → homografía) | Calidad de recepción (dónde quedó el balón respecto a la zona de colocación) | Altura real del balón |
| Momento exacto de cada acción en el video | Tipo de saque (con pose) | Faltas de red, invasión, dobles, rotación |
| | Jugador que toca, si la identidad se asignó a mano | Números de camiseta por OCR |
| | | Jugadores del lado lejano tapados por la red o por el lado cercano |
| | | Calidad de la colocación y tipo de ataque (finta vs colocada) |

Todo depende mucho de **dónde va la cámara**: elevada y centrada detrás de una línea de fondo es lo que mejor
funciona (y lo único que soporta la cancha de Tobio).

---

## Puntos que hay que decidir antes de la Fase 1

1. **Cómo vive Python dentro de la app.** Entrenar necesita Python + PyTorch con CUDA (~3–4 GB). No cabe dentro
   del `.exe` (hoy 44 MB). Propuesta: un **módulo de visión** que la propia app instala con un botón en
   `%LOCALAPPDATA%\BorregosPerformance\vision\` (Python portátil + dependencias), y que el `.exe` arranca y detiene
   como servicio local. Sigue habiendo **un solo `BorregosPerformance.exe`**, sin instalador aparte, pero en esa
   carpeta habrá un `python.exe`. Tu proyecto no es Python: «agregar a requirements» sería crear
   `vision/requirements.txt` nuevo.
2. **Licencia AGPL de Ultralytics**: ¿la app es solo para uso interno de Borregos, o se va a distribuir o vender?
3. **Posición de tu cámara fija** y un video corto de ejemplo.
4. **Tu laptop**: modelo de GPU, memoria de video (VRAM) y versión del controlador NVIDIA. Este entorno de
   trabajo **no tiene GPU y no llega a Roboflow**: puedo escribir y probar el código sin GPU con modelos pequeños, pero
   el entrenamiento real y la medición de velocidad tienen que correr en tu laptop.
5. **Nombres en la barra lateral**: ya existe «Análisis de video» (el de scouting manual).
6. **Cuenta de Roboflow** (gratuita) para la API key del dataset.
7. **Dónde dejar Tobio**: propuesta `vision/third_party/tobio/` copiado tal cual en un commit propio («Import Tobio
   @46fa777»), y todo lo nuestro en commits separados.
