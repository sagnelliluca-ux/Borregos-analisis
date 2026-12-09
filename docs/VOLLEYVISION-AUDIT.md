# Fase 0 — Auditoría VolleyVision + cadena completa del rally

> **Histórico.** Describe una fase anterior al cambio al stack de volleyball_analytics (diciembre de 2026). Tobio, la familia «Detección», VolleyVision, los prototipos de pose y el entrenamiento dentro de la app ya no existen; lo vigente está en [`VISION.md`](VISION.md).

No se cambió nada del proyecto. La rama `vision` sigue en `03ace15`.
VolleyVision se clonó y probó aparte, en la carpeta de trabajo:
- commit `b284ac848dc1d00b2a7a58ea84ef768db9bd3065`, del 20-06-2025;
- autor Shakhansho Sabzaliev, tesis de 2023 en la University of Central Asia.

## Resumen en 6 puntos

1. **El único peso útil de VolleyVision es el detector de acciones.** Es un YOLOv8m con 5 clases (block, defense, serve, set, spike).
   - Carga sin reentrenar con tu Ultralytics 8.4.230. Lo verifiqué en un entorno de prueba.
   - El de jugadores también carga, pero tu modelo ya detecta jugadores.
   - El de balón es YOLOv7-tiny: necesita el código del repo YOLOv7, no corre en Ultralytics y es más débil (recall 66 %).
   - La cancha de la etapa III solo existe como modelo alojado en Roboflow (en línea, con clave). No hay pesos.
2. **Lo probé en tu tipo de cámara** (clip de validación Italia–Japón, transmisión desde el fondo):
   - de 10 eventos detectados, ~7 son correctos, 1 es claramente falso y 2 son dudosos;
   - además se escapan contactos;
   - no existe la clase «recepción»: «defense» mezcla recepción y defensa;
   - el «serve» se dispara durante la preparación del saque, antes del golpe.
   - Esto sirve como segunda opinión. No sirve como fuente única.
3. **Su «filtrado temporal» es muy simple:**
   - es una ventana de 5 detecciones (≥3 iguales = evento) sobre **todas** las cajas del cuadro;
   - no es por jugador, no dice quién hizo la acción y no marca inicio ni fin.
   - Ese filtrado no lo voy a copiar. Lo hace mejor tu máquina de estados del rally, con votación por track.
4. **Licencias:** el README de VolleyVision dice **CC BY-NC-ND 4.0**, pero su archivo LICENSE.md es **AGPL-3.0**. Se contradicen.
   - Para uso personal no comercial, ambas lo permiten.
   - Propongo no copiar código suyo (no hace falta) y que la app **descargue** los pesos con SHA-256 fijo, sin meterlos en el exe.
   - Las licencias de los datasets de Roboflow no las pude leer desde aquí, porque roboflow.com está bloqueado en este entorno. Se registrarán al importarlos.
5. **Varias piezas que diste por existentes no existen todavía:**
   - la cola de pendientes de visión;
   - el motor de «prototipos de pose»;
   - los candidatos de contacto con el balón;
   - el pipeline del vivo, que era la fase 2 anterior y no se hizo.
   - Sí existen, y se reutilizan: la versión activa del modelo, la homografía, el tracking, la máquina de estados del rally, el formato de reportes y clips, y las plantillas con números.
6. **Con una sola cámara hay datos que no serán confiables** (sección 5). Para esos mostraré la confianza y los mandaré a pendientes en lugar de inventarlos.

---

## a) Tu sistema hoy

### Cómo se representa un evento

Todo es un registro de operaciones (`MatchOp`). El marcador, los rallies, las rotaciones y las estadísticas **nunca se guardan**: se recalculan con `replay()` (`packages/domain/src/match.ts`).

| Operación | Campos |
|---|---|
| `action` | `side` (H/A), `playerId` (o null), `skill`, `evaluation`, `extras` |
| `point` | `side`, `reason` (punto manual sin acción) |
| `set.start` | primer saque, alineaciones (slots P1–P6, líberos, colocador, roles, sistema), dirección a registrar, medio |
| `substitution` / `libero` | sale / entra |
| `void` / `amend` | anula o corrige otra operación (jugador, resultado, extras) |

Detalle de los `extras` de `action`:
- `startZone`, `endZone`, `type`, `blockers`, `note`;
- `serve` y `attack`: flechas normalizadas sobre una cancha de 12 × 24 m con zona libre.

Cada operación lleva `id`, `deviceId`, `deviceSeq` y `createdAt`, más el `serverSeq` que asigna el servidor.

**Habilidades del diccionario y sus resultados** (`dictionary.ts`, configurable):

| Habilidad | Resultados |
|---|---|
| Saque | ace / positivo / neutro / error |
| Recepción | perfecta / positiva / negativa / error |
| Colocación | perfecta / positiva / imperfecta / error |
| Ataque | punto / positivo / defendido / bloqueado / error |
| Bloqueo | punto / toque / permite defender / error |
| Defensa | perfecta / positiva / negativa / error |
| Free ball | buena / mala / error |
| Error | red / invasión / doble / rotación / otro |

- Cada resultado dice si sigue el rally, si da punto o si es error.
- Los «espejos» unen las dos mitades de un mismo final, por ejemplo ace ↔ error de recepción.

**`ActionRecord`** (lo que sale del `replay`):
- rally, set, rotación y posición P1–P6 del jugador;
- equipo al saque y marcador previo;
- marcas `mirror`, `amended` y `pending`. `pending` significa que la operación aún no se ha sincronizado con el servidor; no indica una duda de la IA.

### Máquina de estados del rally

- **`replay()`** hace lo siguiente:
  - abre un rally con la primera acción y lo cierra con la acción que da punto o error, o con un `point`;
  - suma el punto y aplica el side-out con rotación horaria;
  - controla que el líbero salga al pasar a la red;
  - detecta el fin de set (25/15 con diferencia de 2) y el fin del partido.
- Emite **avisos**:
  - posible duplicado entre dispositivos;
  - saque de quien no está en P1;
  - líbero que saca o bloquea.
- Emite **rechazos**: acciones fuera de set y sustituciones ilegales.
- **`expectedNext()`** (`flow.ts`) es la gramática del rally:

  | Tras… | Puede seguir |
  |---|---|
  | saque | recepción del rival |
  | recepción | colocación / ataque / free ball / error, del mismo equipo |
  | colocación | ataque / free ball / error |
  | ataque | bloqueo / defensa / error, del rival |
  | bloqueo | defensa / colocación / ataque… |
  | defensa | colocación / ataque / free ball… |

  - También limita los resultados: tras un saque «positivo», la recepción solo puede ser positiva o negativa.
  - Con esta gramática ya se cumple de hecho «máximo 3 toques» (recepción → colocación → ataque) y «el balón cruza entre equipos».
  - No cuenta toques explícitamente, y no sabe nada del lado de la cancha. Eso lo añadirá la visión.

### Cola de pendientes

**No existe una cola de pendientes de visión.** Lo que hay:
- `pending`: operaciones sin sincronizar con el servidor (modo sin conexión);
- la pestaña **«Avisos»** del partido en vivo: lista las jugadas dudosas que emite `replay` (duplicados, saque fuera de rotación…).

La cola de revisión de la IA hay que crearla, en las fases 1 a 3.

### Reportes y clips

- `computeStats` genera la línea por jugador y por equipo (saque, recepción, ataque, bloqueo, defensa, colocación, errores, side-out y break-point). Las fórmulas son transparentes: `null` si no hay intentos, nunca un 0 % falso.
- `buildMatchReport` genera el box score por set, las tablas por habilidad y las tendencias de saque y ataque.
- `buildActionIndex` genera el índice de Análisis: cada acción con equipo, jugador, resultado, fase (side-out/break-point), K1 o transición y su posición en el video.
- Los clips salen de `eventAt` y del pre/post-roll por habilidad.
- Los **puntos de sincronía** (`video_sync_points`: operación ↔ ms del video) fijan una acción a un instante exacto.
  - Esto es clave para la trazabilidad: cada acción generada por la IA llevará su punto de sincronía, así que su clip será exacto **sin cambiar el esquema**.
- Los videos ya tienen `match_id`, `origin_ms` y `offset_ms`.
- Las plantillas con número de camiseta existen por equipo y temporada (`team_roster`), y las alineaciones existen por set.
  - No hay una plantilla «por partido» como tabla.
  - Se obtiene de la temporada del partido más las alineaciones de cada set. Te pregunto en la sección 6 si te basta.

### Visión hoy (lo que hicimos en las fases anteriores)

- Un modelo YOLO11 propio con las clases `ball`, `player` y `net`, con versiones y una versión activa.
- **Balón:** filtro de Kalman, búsqueda en una ventana (ROI) alrededor de la última posición, supresión de falsos positivos estáticos e interpolación de huecos.
- **Jugadores:** ByteTrack.
- **Calibración:** homografía de la cancha (esquinas, 9 × 18 m, red).
- **Resultados** en `<id>.vision/` (`analysis.json` v1 + `detections.sqlite`).
- **«Medir rendimiento»** y una cola de trabajos con carril para la GPU.
- **Límites ya medidos** en CPU, con modelos de Tobio como sustitutos:
  - balón detectado en el 79 % de los fotogramas (86 % con interpolación);
  - 53 tracks para ~12 personas en 25 s: las identidades se fragmentan;
  - los árbitros salen como jugadores.
- **No hay:** detector de acciones, pose, detección de contactos ni lectura de números.

---

## b) VolleyVision

### Etapa I — Balón

- `yV7-tiny/weights/best.pt`: **YOLOv7-tiny**, 1 clase `volleyball`, 48,6 MB.
  - mAP50 74,1 %, precisión 86,4 %, recall 65,8 %.
  - Se entrenó con el código de WongKinYiu/yolov7 (`models.yolo.IDetect`, `models.common.*`). **Ultralytics no puede cargarlo**: necesitaría incluir ese código (GPL-3.0).
- El modelo «RoboFlow» (mAP50 92 %) **solo se usa en línea** con la API de Roboflow y tu clave. No hay pesos locales.
- Seguimiento con DaSiamRPN (3 ONNX, 162 MB, OpenCV): sigue un solo objeto y no se recupera bien si lo pierde.
- **Conclusión:** no aporta nada a tu balón actual. Lo único útil es el **dataset de 19k** para reentrenar tu modelo, si tus números de GPU muestran que el balón falla.

### Etapa II — Jugadores y acciones

**`actions/yV8_medium/weights/best.pt`**
- YOLOv8m guardado con Ultralytics 8.0.91, 52,0 MB.
- Clases `{0: block, 1: defense, 2: serve, 3: set, 4: spike}`.
- Entrenado 100 épocas a 640 px, desde cero (`pretrained: false`).
- Métricas finales: mAP50 0,924, mAP50-95 0,701, P 0,924, R 0,894.

**`players/yV8_medium/weights/best.pt`**
- YOLOv8m, 1 clase `player`.
- El entrenamiento **se cortó en la época 43 de 100**: el `results.csv` tiene 43 filas, mAP50 0,963.
- El README admite que confunde entrenadores con jugadores.

**Seguridad de los pesos:** antes de cargarlos listé, sin ejecutarlos, todo lo que su pickle puede invocar. Solo aparecen clases de torch, de Ultralytics, `OrderedDict` y `set`. No hay `os`, `eval` ni nada parecido.

**Ojo con las métricas:** el dataset viene de fotogramas de video y Roboflow lo partió al azar. Fotogramas casi iguales caen en train y en valid, así que el 92 % es optimista. El propio autor lo advierte para el dataset de Graz.

**`sliding_wndow.py`**, el «filtrado temporal»:
- guarda en un `deque(maxlen=5)` las clases de **todas** las cajas de cada cuadro con conf ≥ 0,5;
- si una clase aparece ≥ 3 veces, declara el evento y lo pinta 15 cuadros;
- la versión `verbose` usa una ventana de 10 y un umbral de 5.

Problemas:
1. No es por jugador: no dice quién hizo la acción.
2. Un cuadro con 3 cajas «block» (un bloqueo triple) dispara el evento en un solo cuadro.
3. No marca inicio, fin ni contacto.
4. No usa el balón.

Es una idea útil (votar en el tiempo), pero la implementaré por track y anclada al contacto con el balón, dentro de tu máquina de estados.

**Prueba real en CPU** (este contenedor; la velocidad no representa tu GPU):

| Clip | Detecciones (umbral 0,25) | Eventos (ventana 5/≥3) | ms/cuadro acciones |
|---|---|---|---|
| VV `single_rally.mp4` (fondo) | block 25, set 13, spike 12, defense 12, serve 1 | set, block, defense, set, block | 144 |
| VV `rally_men.mp4` (lateral) | spike 21, block 19 | 6 alternando spike/block | 131 |
| VV `rally.mp4` | block 62, spike 41, set 20, serve 5, defense 1 | 8 | 129 |
| **Tu clip** (Ita–Jpn, 25 s, 720p) | serve 73, set 36, spike 23, defense 16, block 11 | 10 | 127 |

Revisión a ojo, sobre sus fotogramas, de los 10 eventos de tu clip:

| t | Detectado | Mi lectura |
|---|---|---|
| 0,45 s | set (#17 ITA) | ❌ falso: está en formación de recepción |
| 0,66 s | serve (#5) | ✅ sacador, pero **en la preparación**, antes del golpe |
| 5,28 s | spike (#5 en la red) | ⚠️ dudoso: parece bloqueo |
| 5,83 s | set (JPN) | ✅ |
| 7,28 s | set (JPN) | ✅ |
| 8,66 s | spike (JPN) | ✅ |
| 9,07 s | block (#31 ITA) | ✅ |
| 19,76 s | serve (JPN, lado lejano) | ✅ |
| 22,52 s | set (ITA) | ⚠️ probable, aunque puede ser un bloqueo |
| 23,41 s | defense (JPN) | ✅ |

- **Faltan contactos:** la recepción del primer saque, y el ataque entre 22,5 s y 23,4 s.
- No tengo tu clip etiquetado a mano, así que **no es una medida de precisión ni de recall**. Eso es la fase 4.

### Etapa III — Cancha

- `court_detect.py` llama a `rf.model.predict(...)` en Roboflow, en línea (`api_key="INSERT YOUR OWN API_KEY"`), y luego aplica `findContours` + `approxPolyDP`.
- **No hay pesos locales.** Tu calibración por homografía ya cubre esto y funciona sin conexión.
- Aporta solo el dataset `court-segmented`, si algún día quieres segmentar la cancha automáticamente.

### Pesos: cuáles puedes usar sin reentrenar

| Peso | Framework | Clases | Tamaño | SHA-256 | ¿Sin reentrenar? |
|---|---|---|---|---|---|
| actions/yV8_medium | Ultralytics YOLOv8m (8.0.91) | block, defense, serve, set, spike | 52,0 MB | `e536cc63…b035a` | **Sí**: carga y predice con 8.4.230 |
| players/yV8_medium | Ultralytics YOLOv8m | player | 52,0 MB | `b9b77646…69d46` | Sí, pero no lo necesitas |
| yV7-tiny | YOLOv7 (repo WongKinYiu) | volleyball | 48,6 MB | `b5e51641…a049c` | No con Ultralytics; además es peor que tu modelo |
| DaSiamRPN (3 ONNX) | OpenCV | seguimiento de 1 objeto | 162 MB | — | No aporta: ya tienes Kalman + ROI |
| Balón y cancha «RoboFlow» | Alojados en Roboflow | — | — | — | Solo en línea con tu clave; no |

El SHA-256 completo del peso de acciones está fijado en `vision/borregos_vision/actions/engines.py`.

### Datasets y licencias

| Dataset | Contenido | Licencia registrada |
|---|---|---|
| Volleyball_v2 (Roboflow `shukur-sabzaliev1/volleyball_v2`) | 19k imágenes, 1 clase (balón) | No legible desde aquí. El README del repo declara el proyecto CC BY-NC-ND 4.0. Al importar leeré la licencia del README que trae la exportación de Roboflow; si no viene, te la pido. |
| Volleyball Actions (`shukur-sabzaliev-42xvj/volleyball-actions`, v3 = 640 px, v5 original, v4 1024) | ~14k imágenes, 5 clases | Igual que arriba. Según el informe del autor, incluye imágenes derivadas del dataset de Graz. |
| Players (`shukur-sabzaliev-42xvj/players-dataset`) | 1 clase | Igual que arriba |
| Volleyball Activity 2014 (TU Graz, ICG) | Video: 6 partidos de la liga austríaca, 25 fps, 7 clases **con «reception»** | No encontré una licencia explícita. La página pide citar a Waltner, Mauthner & Bischof (2014). |
| MultiSports, parte de voleibol (HF `MCG-NJU/MultiSports`) | Video con anotación espacio-temporal; 12 clases (saque, bloqueo, primer pase, segundo pase, remate…) | CC BY-NC 4.0; hay que aceptar las condiciones en Hugging Face |

**Licencia del repo VolleyVision:** el README dice CC BY-NC-ND 4.0 y el LICENSE.md dice AGPL-3.0.
- Uso personal sin redistribución: ambas lo permiten.
- «ND» prohíbe **distribuir** material modificado. Por eso no meteré sus pesos en el exe; los descarga tu app.
- Quedará registrado en `THIRD-PARTY-NOTICES.md`.

---

## c) La cadena completa: qué aporta VolleyVision, qué tienes y qué falta

| Eslabón | VolleyVision aporta | Ya tienes | Falta |
|---|---|---|---|
| Balón | Dataset 19k (su peso v7 no sirve) | Tu YOLO11 + Kalman/ROI/supresión/interpolación | Tus números de GPU; reentrenar con 19k solo si hace falta |
| Jugadores | Peso v8m (innecesario) | Tu YOLO11 + ByteTrack | Excluir árbitros, banca y público (polígono de cancha por homografía); unir tracks fragmentados |
| Cancha | Nada local | Homografía con calibración | — |
| **Contacto con el balón** (cuándo) | Nada | Trayectoria del balón | **Detector de contactos**: cambio brusco de dirección o velocidad + cercanía a un jugador |
| **Tipo de acción** | **Detector de 5 clases utilizable ya** + dataset 14k | Nada | Motor seleccionable (pose / detector / combinado); asociar caja de acción ↔ track ↔ contacto; recepción vs defensa por secuencia |
| Prototipos de pose | Nada | **No existe** | Modelo de pose (YOLO11-pose, descarga) + prototipos etiquetados por ti |
| Filtrado temporal | Ventana de 5 sobre todo el cuadro | Gramática del rally (`expectedNext`) | Votación por track en torno al contacto |
| Equipo A/B | Nada | Lados H/A, alineaciones | Color de camiseta k=2 (k=3 con líbero) + lado de cancha; corrección en un clic |
| Número / jugador | Nada | Plantilla con números, alineaciones, **rotación (quién saca en P1)** | Lector de números (solo en implicados), votación, asignación manual que se propaga |
| Saque → destino | Nada | `serveLanding` (zonas 1–6) + homografía | Punto de bote o pies del receptor como aproximación |
| Calidad de recepción | Nada | Resultados del diccionario | Criterios medibles **que tú confirmes** |
| Calidad de colocación | Nada | Resultados del diccionario | Criterios medibles **que tú confirmes** |
| Ataque / bloqueo / defensa / punto / marcador | Nada | `replay()`: puntos, side-out, rotación, sets | Decidir cuándo muere el balón y a favor de quién |
| Coherencia | Nada | Gramática y avisos | Lado de cancha ↔ equipo; empieza con saque; 3 toques (explícito) |
| Cola de pendientes | Nada | Solo «Avisos» y operaciones sin sincronizar | **Cola de revisión de la IA** |
| Reportes y clips | Nada | Completo (estadísticas, reporte, Análisis, clips, puntos de sincronía) | Marca «origen IA» + nivel de confianza; filtrar «solo confirmadas» |
| Vivo | Scripts sin hilos, cuadro a cuadro | Decodificador en hilo (Videoteca) | Toda la fase 5 (era la fase 2 anterior) |
| Comparación de motores | Nada | Nada | Pantalla de la fase 4 + un video etiquetado a mano por ti |

---

## 5. Lo que no será confiable con una sola cámara (y cómo lo mostraré)

Cada dato automático llevará una confianza 0–1 y un nivel alto, medio o bajo. Por debajo de tu umbral irá a **Pendientes**, sin inventarse.

1. **Altura y posición 3D del balón.** La homografía solo vale para el **suelo**. El balón en el aire no se puede ubicar en la cancha.
   - Ubico el **bote** (cuando se ve) o los **pies** del jugador que toca.
2. **Dentro o fuera cerca de las líneas:** error esperado de decenas de centímetros, peor en el lado lejano. Los balones dudosos irán a pendientes.
3. **Números del lado lejano:** en 720p miden ~10–15 px de alto y casi nunca se leerán. Los de espalda del lado cercano sí se leen.
   - Para el sacador hay una ayuda fuerte: la **rotación** dice quién está en P1.
4. **Toques de bloqueo y acciones pegadas a la red:** las oclusiones hacen que bloqueo y remate se confundan. Ya se vio en tu clip a los 5,28 s.
5. **Recepción vs defensa:** el detector no las distingue. Se infiere por secuencia (primer contacto tras el saque), y es fiable solo si el saque se detectó.
6. **Momento del saque:** el detector se adelanta 1–2 s, en la preparación. El instante real lo da la trayectoria del balón.
7. **Líbero:** viste otro color, así que el k=2 lo asignaría mal. Usaré k=3 y el lado de cancha.
8. **Identidades:** los tracks se fragmentan (53 para ~12 personas). Una corrección se propaga a todo el track y, en la fase 2, a los tracks compatibles.
9. **Calidad de colocación:** la altura no se puede medir. Sí se puede medir el **tempo** (tiempo entre colocación y ataque), dónde estaba el colocador (sus pies) y la zona del ataque.
10. **Ganador del rally:** depende de ver morir el balón.
    - En videos de **transmisión**, leer el marcador sobreimpreso daría el ganador con seguridad. Es opcional y requeriría OCR; lo propondría en la fase 3.

---

## 6. Decisiones que necesito antes de la fase 1

1. **Pesos originales de VolleyVision (acciones).** ¿Los descargo como motor «VolleyVision original», usable desde el día 1 sin entrenar?
   - La app los baja de GitHub en tu laptop: 52 MB, SHA-256 fijo, sin meterlos en el exe.
   - Recomiendo **sí** para acciones y **no** para jugadores.
2. **Motor de prototipos de pose.** No existe. Construirlo exige descargar YOLO11-pose de Ultralytics (~6 MB la n, ~20 MB la s) y que etiquetes unos ejemplos por acción.
   - Opciones: hacerlo en la fase 1, o empezar con «detector» y «combinado» y añadir pose después.
   - Recomiendo **hacerlo en la fase 1**, porque el modo combinado necesita los candidatos de contacto de todos modos.
3. **Datasets a importar con tu clave de Roboflow:**
   - **Actions v3 (640 px, ~14k)**: sí.
   - **Volleyball_v2 (19k)**: solo si tus números de GPU muestran que el balón falla. Si no, alarga el entrenamiento sin necesidad.
   - **Players**: no; tu modelo ya los detecta.
   - ¿De acuerdo?
4. **División train/val de los datos importados que vienen de video.** Hoy se respeta la división del autor, y la de Roboflow es aleatoria.
   - Propongo ignorarla y **agrupar**: por video o fotograma si el nombre de archivo lo trae, o si no por similitud de imagen (hash perceptual). Así fotogramas casi iguales no quedan en ambos lados.
   - Cambia el comportamiento actual solo para datasets marcados «de video». ¿Apruebas?
5. **Familia de modelos «Acciones».** Tendría versiones y versión activa propias, separada del modelo balón/jugador/red.
   - Cambia el formato del registro de modelos (se añade `family`; las versiones actuales quedan como «Detección»).
   - ¿Apruebas? ¿Y qué tamaño de YOLO11 quieres?
     - **s** (recomendado para 8 GB y para el vivo): estimo 3–5 h para 100 épocas;
     - **m** (más cerca del v8m original): estimo 7–10 h.
   - Son estimaciones; mido la primera época y te doy el tiempo real.
6. **Formato de salida de la IA** (cambio de formato, necesito tu sí):
   - La cadena propuesta se guarda en `<id>.vision/chain.json`, con confianza por dato, motor y clips.
   - Lo que **aceptas**, o lo que supera tu umbral si activas «aceptar automáticamente», se convierte en operaciones normales del partido. Eso añade un campo opcional `extras.auto = {motor, confianza, …}` y un punto de sincronía por acción.
   - Así las estadísticas, el reporte, Análisis y los clips funcionan sin tocar nada más.
   - Alternativa: nunca escribir operaciones automáticamente, solo desde la revisión.
7. **Plantilla por partido.** ¿Te basta la plantilla de la temporada del partido más las alineaciones de cada set (ya existen)? ¿O quieres una lista específica por partido?
   - Esto último cambiaría el esquema de la base de datos.

## 7. Pendiente de la fase anterior (Videoteca)

La fase 1 de la Videoteca sigue **sin cerrar**. Faltan tus números en la GPU:
- «Medir rendimiento»;
- FPS al analizar;
- % de balón detectado;
- «Dónde falla».

Los necesito además para decidir el punto 3 de la sección 6 (el dataset de balón de 19k). La fase 2 anterior (vivo) no se ha hecho; aquí corresponde a la fase 5.

## Fuentes

- [VolleyVision (GitHub)](https://www.github.com/shukkkur/VolleyVision) — README, LICENSE.md, scripts, pesos e informe `reports/FINAL_REPORT.pdf`
- [Volleyball_v2 (Roboflow)](https://universe.roboflow.com/shukur-sabzaliev1/volleyball_v2)
- [Volleyball Actions v3 (Roboflow)](https://universe.roboflow.com/shukur-sabzaliev-42xvj/volleyball-actions/dataset/3)
- [Volleyball Activity Dataset 2014 — TU Graz ICG](https://www.tugraz.at/index.php?id=17751) y [Waltner et al. 2014](https://www.tugraz.at/fileadmin/user_upload/Institute/ICG/Documents/lrs/pubs/waltner_dvs_14.pdf)
- [MultiSports (Hugging Face)](https://huggingface.co/datasets/MCG-NJU/MultiSports) y [página del proyecto](https://deeperaction.github.io/iccv21/multisports/index.html)
