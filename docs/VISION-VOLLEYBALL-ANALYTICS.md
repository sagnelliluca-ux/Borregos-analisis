# Visión → VolleyballAnalytics como motor de acciones (fase 1)

> **Histórico.** Describe una fase anterior al cambio al stack de volleyball_analytics (diciembre de 2026). Tobio, la familia «Detección», VolleyVision, los prototipos de pose y el entrenamiento dentro de la app ya no existen; lo vigente está en [`VISION.md`](VISION.md).

Origen: [VOLLEYBALL-ANALYTICS-AUDIT.md](VOLLEYBALL-ANALYTICS-AUDIT.md), la auditoría de la fase 0.

Lo que tú decidiste para esta fase:
- **Pesos:** solo el de acciones (13 MB en Drive, de los que viajan 5,4 MB). El de estado de juego se baja en la fase 2, con tu confirmación. Balón y cancha no se bajan.
- **`transformers`:** componente opcional, que solo se instala al activarlo.
- **«Medir rendimiento»:** agrega VideoMAE y el detector de acciones de VolleyballAnalytics. Cuentan las mediciones en tu GPU.
- **Sin entrenamientos** hasta tener tu medición anterior.
- **Equipos y jugadores:** en una fase aparte, antes de la fase 4.

## Dónde está en la app

| Qué | Dónde |
|---|---|
| Ficha del motor (licencia, fuente, clases, SHA-256, «Importar ZIP descargado») | Visión → Entrenamiento → **Acciones** → Motores |
| La versión que crea en la familia «Acciones» (no activa; «Activar» / «Eliminar») | Acciones → tabla de versiones |
| Componente opcional «Estado de juego» (`transformers`) | Entrenamiento → **Módulo** → Componentes opcionales |
| VideoMAE y los detectores de acciones en «Medir rendimiento» | Módulo → Medir rendimiento |
| Elegir uno o varios detectores en el combinado | Videoteca → reproductor → **Acciones** |

## El motor

**Qué es:** YOLOv8n de volleyball_analytics, entrenado el 15-11-2023 con Ultralytics 8.0.209, a 1000 px. Ultralytics lo redondea a 1024.

**Clases:**

| Suya | En tu sistema |
|---|---|
| `serve` | saque |
| `receive` | defensa / recepción |
| `set` | colocación |
| `spike` | ataque |
| `block` | bloqueo |
| `ball` | **nunca es una acción** |

- `receive` es solo recepción: **no tiene defensa**. Las reglas del rally la convierten en recepción tras el saque contrario.
- Una defensa que solo vio este motor va a pendientes («Defensa vista solo por un motor que no detecta defensas»).
- Si ninguno de los motores elegidos detecta defensas, la app lo avisa antes de detectar y en la cadena («Defensa sin cubrir»).
- `ball` es una fuente adicional de balón: sus cajas se guardan aparte (`stats.auxBallFrames`).
  - Marcan «balón visto por VolleyballAnalytics» en las acciones sin contacto.
  - La fusión con tu balón no se activa. Llega con la comparación de la fase 3, y solo si mejora.

**Descarga:** la app lee el índice del ZIP en Drive con rangos de bytes y baja **solo** `action_detection/6_class/1/weights/best.pt`: 5,4 MB de un ZIP de 13 MB. Comprueba lo siguiente:
- tamaño: 6 290 265 bytes;
- CRC-32: `562f4d2e`;
- SHA-256: `bfd7f2354ff15c91839cbe987a069d5f04b2311d296989487c87fb04bddef109`, el encontrado en la primera descarga, ahora fijo;
- que sea un detector de Ultralytics con exactamente sus 6 clases.

Si Drive cambia el archivo, se rechaza. El aviso «no se pudo analizar en busca de virus» se confirma solo.

**Si Drive no deja descargarlo** (cuota de un archivo popular) aparece el error «Google Drive no entregó el archivo» con los pasos:
1. En la ficha, abre «el archivo en Google Drive» en tu navegador.
2. Pulsa «Descargar» y, si avisa, «Descargar de todos modos». Es `action_detection.zip`, de 13 MB.
3. Usa **«Importar ZIP descargado»**. La app saca solo el modelo, con las mismas comprobaciones, y lo registra igual.
   - También acepta el `best.pt` suelto.

**Versión en la familia «Acciones»:** al bajarlo o importarlo se registra como `vNNN`, con lo siguiente:
- su origen, licencia y fuente;
- su mapa de clases;
- las métricas del autor, marcadas «con fuga, no cuenta».

No se activa sola: la activas tú, igual que tus versiones, y es reversible. Si ya tienes un conjunto de validación, se evalúa sola al llegar.

**Evaluación en tus videos:** se hace en sus propias clases (`receive` ↔ defensa/recepción). Las defensas que marcaste en tus videos cuentan como fallos suyos. Es lo correcto: no las ve.

**Confianza ×0,8 hasta tu validación:**
- Se entrenó con 4 transmisiones de TV y anticipaste la caída en tu cámara. Por eso, hasta que lo evalúes en tus videos, sus opiniones cuentan ×0,8: más pendientes, menos automáticas.
- La cadena lo dice: «VolleyballAnalytics · v001: sin validar en tus videos (cuenta ×0,8)».
- Con tu evaluación, el factor pasa a ser el medido (0,5–1 según F1 por acción).

## El combinado, ampliado

- **El contacto con el balón dispara.** Cada detector elegido opina en una ventana de −0,5 s a +0,25 s del contacto.
  - Todos comparten la misma decodificación del video: cada cuadro se lee una vez.
- **Fusión por acción:** media de los motores que vieron algo. Un motor que no vio nada en la ventana se abstiene.
  - Cada motor aporta con **su** confianza (lo medido en tus videos o los débiles conocidos, y el ×0,8 de arriba).
  - El resultado conserva la confianza del motor más seguro, así que dos motores que discrepan dan dos puntuaciones parecidas (→ pendiente) y no un contacto débil que se descarta.
- **Desacuerdo** («motores en desacuerdo»): cada motor muestra su opinión en la acción.
  - Si la secuencia del rally solo permite una de las respuestas, decide la secuencia y queda una nota.
  - Si también permite la otra, va a pendientes: «la secuencia también permite …».
- **Sin contacto:** un barrido ligero (4 cuadros/s) del resto del video busca acciones fuertes (≥ 0,6, ≥ 2 cajas del mismo jugador en 0,6 s) que ningún contacto explique.
  - Aparecen como **pendientes** («Posible acción sin contacto con el balón»), con su confianza.
  - No entran en la secuencia, nunca son automáticas y no cuentan solas.

**`chain.json` sigue en esquema 1.** Solo se agregaron campos opcionales, que los lectores viejos ignoran:
- `engine.detectors`, `engine.digCovered`;
- en cada candidato: `dets` (la opinión de cada detector), `opinions` y `digBy`;
- `reliability.unvalidated` / `unvalidatedEngines`;
- el tipo de candidato `sin-contacto`;
- `stats.noContact`, `scanFrames`, `windowFrames`, `auxBallFrames`.

Nada se escribe al partido.

## Componente opcional «Estado de juego» (`transformers` 5.27.0)

«Activar Estado de juego» en el Módulo hace esto:
1. Guarda la lista de paquetes instalados en `vision/componentes/respaldos/<fecha>-antes-de-estado-de-juego.txt`.
2. Simula con `uv pip install --dry-run`. Si fuera a subir, bajar, reinstalar o quitar **cualquier** paquete tuyo, no instala nada y lo dice.
3. Instala.
4. Vuelve a comparar. Si algo distinto de lo nuevo cambió, lo deshace al instante.
5. Guarda y muestra el **comando de reversión** exacto. «Quitar» lo ejecuta y comprueba que la lista vuelva a ser idéntica a la copia.

Resultado en mi entorno de desarrollo:
- 17 paquetes nuevos (99,5 MB) y **ninguna de las 76 versiones existentes cambió**;
- comprobado también con `uv pip freeze` antes y después: 0 líneas cambiadas.

En tu Windows serán 19 paquetes (~111 MB, según la resolución en seco de la fase 0): allí faltan `pygments`, que aquí ya estaba, y `colorama`, solo de Windows.

## «Medir rendimiento»

**Etapas nuevas**, en FP16 en la GPU:
- cada detector de acciones que tengas (VolleyballAnalytics, VolleyVision y tu versión activa);
- **Estado de juego · VideoMAE-base**: ventana de 1 s → 16 × 224². Mide también su preparación.

Para cada una: ms por inferencia, memoria de los pesos y pico de memoria de GPU de una inferencia.

**VideoMAE se mide sin sus pesos:** con la arquitectura exacta del modelo publicado (`gamestate.MODEL_CONFIG`, leída de su `config.json`) y pesos aleatorios. El costo no depende de los pesos; los 345 MB se bajan en la fase 2.

**Política de GPU compartida:** antes de cargar cualquier modelo se comprueba la memoria libre de la GPU (unas 3× el archivo + 300 MB). Si no alcanza, se dice cuánto hay y cuánto falta.

**Medido aquí en CPU (no cuenta):**

| Etapa | ms |
|---|---|
| VolleyballAnalytics (1024 px) | 41 |
| VolleyVision (640 px) | 127 |
| VideoMAE (ventana de 1 s) | 855, más 50 de preparación |
| Tu detector principal (960 px) | 45 |

Los números que cuentan son los de tu GPU.

## Preprocesado del estado de juego (`gamestate/preprocess.py`)

- Ventana de **1 segundo**, sea cual sea el fps: 16 cuadros, uno del centro de cada segmento.
- Normalización de ImageNet.
- **El cuadro completo, aplastado a 224×224, sin recorte.** El recorte estándar de Hugging Face (lado corto a 224 y centro de 224×224) se queda con el 56 % central de un cuadro 16:9 y cortaría las dos zonas de saque de una cámara lateral.
  - La prueba `test_the_whole_frame_reaches_the_model_serve_zone_at_the_edge_included` lo verifica con un sacador en el 3 % izquierdo del cuadro.

## Validación de esta fase

**Lo que no pude medir aquí:**
- la precisión en **tus** videos: hace falta tu conjunto de validación etiquetado a mano, y la evaluación corre sola en la app;
- la GPU.

Lo que sí: el clip Italia–Japón de la fase anterior (transmisión de TV, 24 s, CPU), revisado **cuadro por cuadro**, con cuadros completos.

**Eventos reales:**

| Tiempo | Acción |
|---|---|
| 5,2 s | saque |
| 7,4 s | colocación |
| 8,5 s | bloqueo |
| 8,6 s | ataque |
| 9,65 s | defensa |
| 20,2 s | saque (el sacador lejano no está seguido) |
| 21,2 s | recepción |
| 22,5 s | colocación |
| 22,9 s | ataque |
| 23,9 s | posible defensa, dudosa |

| Configuración | Acciones mostradas | Tipo correcto | Automáticas (correctas) | Pendientes | Eventos reales hallados (de 9) | Tiempo CPU |
|---|---|---|---|---|---|---|
| Detector · VolleyballAnalytics | 1 | 1 | 0 | 1 | 1 | 14 s |
| Detector · VolleyVision | 9 | 4, más 1 saque adelantado 2 s | 2 (1 + el saque adelantado) | 7 | 4 | 32 s |
| Combinado · VolleyVision | 7 + 3 sin contacto | 6 de 7 | 2 (2) | 8 | 6 | 32 s |
| **Combinado · VolleyVision + VolleyballAnalytics** | 8 + 3 sin contacto | **8 de 8** | 3 (2, más 1 saque con tipo correcto y jugador dudoso) | 8 | **8** | 43 s |
| Combinado · VolleyballAnalytics | 4 | 4 de 4 | 0 | 4 | 4 | 14 s |

**Lectura:**
- En este clip VolleyballAnalytics **casi no detecta acciones por sí solo**: 15 cajas de acción en 242 cuadros, frente a 105 de VolleyVision. El resto de sus cajas son balones: 154 de 169.
  - Probé a 640, 1024 y 1280 px, y con umbrales de 0,25 y 0,1: siempre es así. Es el modelo, no la integración.
- Como **segunda opinión** sí aporta:
  - en 5,2 s dijo saque donde VolleyVision dijo ataque (era un saque en salto);
  - en 21,2 s dijo recepción donde VolleyVision dijo colocación (era recepción).
- Las 3 «sin contacto» fueron las siguientes. Las tres quedaron como pendientes, nunca automáticas:
  - una no-acción;
  - la preparación del saque;
  - una defensa dudosa.
- El bloqueo de 8,5 s no lo encuentra ningún combinado: no hay contacto del balón propio en ese instante (lo ve el detector).

**Dos ajustes que salieron de esta revisión:**
1. La fusión ya no promedia a la baja dos motores seguros que discrepan. Antes, 21,2 s acababa descartado; ahora va a pendientes con las dos opciones.
2. El ×0,8 del motor sin validar.

## Pruebas

| Suite | Resultado |
|---|---|
| Python | 49 rápidas y 5 lentas |
| Dominio | 94 |
| API | 35 |
| Rust | 4 |
| Navegador nuevo, `e2e/vision-va.mjs` | pasa en Node y en el servidor del .exe |
| Regresiones en navegador: acciones (`vision-actions`, actualizada: el combinado usa casillas), entrenamiento, Videoteca, video, fase 1 y flujo | pasan, cada una con datos limpios |

Una de las pruebas lentas (el entrenamiento de Acciones) falló una vez mientras corría a la vez con las pruebas en navegador, con la CPU saturada. Repetida sola y en grupo, pasa. No guardé la causa de ese fallo.

**Python:**
- `test_volleyball_analytics.py`: descarga por rangos, aviso de Drive, cuota, servidor sin rangos, ZIP manual, clases equivocadas, versión no activa, mapa de clases, validación en sus clases y combinado con dos detectores.
- `test_gamestate_components.py`: zona de saque en el borde, ventana de 1 s a 25–60 fps, y el componente con un `uv` simulado (instalación limpia, rechazo por cambio de versión, deshacer ante un cambio inesperado, quitar).
