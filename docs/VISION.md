# Visión por computadora — el stack de volleyball_analytics

La app analiza **solo** con los modelos del proyecto [volleyball_analytics](https://github.com/masouduut94/volleyball_analytics)
(Masoud Masoumi Moghadam, commit `05195cf`) y el modelo de personas de Ultralytics que ese proyecto usa. Aparte, y
opcional, **EasyOCR** lee el número de la camiseta para proponer quién es cada jugador (fase D): es el único modelo
de fuera de volleyball_analytics y solo propone. No hay modelos propios ni entrenamiento dentro de la app: lo de antes
(Tobio, la familia «Detección» y sus versiones, VolleyVision, los prototipos de pose) se movió sin tocar a un respaldo
la primera vez que arranca esta versión.

Todo se maneja desde la app (sin comandos ni cuadernos). Uso personal, no comercial: licencias y fuentes en
[`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).

| Modelo | Qué hace en la app | Necesario para analizar |
|---|---|---|
| **Balón** (YOLOv8n-seg, 1024 px) | El balón en cada fotograma, y en un recorte alrededor de donde debería estar cuando se pierde | Sí |
| **Jugadores** (yolo11l-pose, 640 px) | Las personas (y sus 17 puntos), seguidas con ByteTrack; con calibración, solo las que pisan la cancha | Sí |
| **Cancha** (YOLOv8m-seg) | Propone las 4 esquinas de la cancha (calibración automática que tú confirmas) | No |
| **Estado de juego** (VideoMAE-base) | Cada segundo: saque / juego / sin juego → segmentos y rallies | No (sin él, los rallies salen de los contactos) |
| **Acciones** (YOLOv8n, 6 clases) | Nombra la acción de cada toque: saque, recepción, colocación, ataque, bloqueo | Para «Acciones» |
| **Números de camiseta** (EasyOCR 1.7.2: CRAFT + english_g2) — no es de volleyball_analytics | Lee el número en el torso de cada jugador seguido y propone quién es; tú confirmas | No (sin él, asignas desde la plantilla) |

## Dónde está cada cosa

- **Visión → Modelos** (antes «Entrenamiento»; la dirección vieja redirige):
  - **Modelos**: una ficha por modelo con qué hace, origen (repositorio, commit, datos), licencia, cifras del autor
    marcadas «no cuenta», límites conocidos, componente que necesita, huella del archivo. «Descargar» y, para los de
    Google Drive, «Importar ZIP descargado». Debajo, el respaldo de los modelos anteriores con «Borrar respaldo».
  - **Validación**: tus etiquetas a mano por acción, «Evaluar en mis videos» y el resultado por acción.
  - **Rendimiento**: «Medir rendimiento» de cada etapa en esta computadora.
  - **Módulo**: instalar / reiniciar el entorno de Python y los componentes opcionales.
- **Videoteca**: columna «Detección» (Sin analizar / En cola / Analizando / Analizado / Desactualizado), análisis por
  lotes; si faltan Balón o Jugadores lo dice y no deja analizar.
- **Reproductor con detecciones** (`/videos/:id/vision`): capas sobre el video, barra de estado de juego bajo el
  video, Acciones (pendientes, fuera de juego, revisión), calibración, Balón / Jugadores / Dónde falla; debajo,
  estadística provisional, aceptar en el partido y «Jugadores» (quién es cada seguimiento).

## Los modelos: descarga, comprobaciones, respaldo

- De cada ZIP de Google Drive solo viaja el archivo útil (rangos HTTP sobre el índice del ZIP: `remote_zip.py`).
  Tamaño y CRC-32 salen del propio ZIP y están fijados, igual que la huella SHA-256 (`stack.py`); después se abre el
  modelo y se comprueba su tipo (segmentación, pose de 17 puntos, detector con las 6 clases, VideoMAE con 3 estados).
  Lo que no pasa se borra y no se usa.
- Si Google Drive no entrega el archivo (aviso de virus, cuota), el error lo dice y la ficha ofrece «Importar ZIP
  descargado»: el ZIP bajado en el navegador pasa por las mismas comprobaciones.
- **Componentes opcionales**: el estado de juego necesita `transformers` 5.27.0, la cancha `dill` 0.4.1 (el modelo se
  guardó con dill) y los números de camiseta `easyocr` 1.7.2 (agrega 10 paquetes, ~172 MB; python-bidi es LGPL-3.0). Se instalan al descargar esos modelos: antes se guarda la lista de paquetes, uv simula la
  instalación y se rechaza si fuera a cambiar una sola versión tuya; después se compara otra vez y se guarda el
  comando para deshacerlo («Quitar» en Módulo).
- **Migración** (esquema 3, `models/stack/registry.json`): al arrancar, `models/versiones`, `models/active.json`,
  `models/base`, `models/acciones`, `models/motores`, `models/registry.json`, `datasets`, `runs`, `videos` y
  `acciones/validacion_set` se mueven a `models/respaldos/<fecha>-antes-del-stack/` con un `LEEME.json` (qué se movió,
  por qué y cómo volver atrás). Los pesos de acciones de volleyball_analytics que ya tenías se conservan (misma
  huella). Tus etiquetas de validación de acciones se quedan.
- **Política de GPU compartida**: antes de cargar cualquier modelo se comprueba la memoria libre de la GPU
  (`gpu.ensure_free`); no se entrena nada.

## Análisis de un video guardado

`pipeline/analyze.py`, en la cola de GPU, sobre el archivo de la Videoteca (sin copiarlo):

1. **Balón**: el modelo de balón por lotes sobre el fotograma completo; si el Kalman predice el balón y no hay
   detección cerca, se busca en un recorte de 384 px alrededor. Un falso positivo estático (una cabeza en la grada)
   se descarta; los huecos cortos (≤ 12 fotogramas) se interpolan al final.
2. **Jugadores**: yolo11l-pose (clase persona) y ByteTrack. Con calibración, solo se siguen las personas con los pies
   dentro de la cancha más 1,5 m a los lados y 3 m detrás de las líneas (`offCourtDropped` cuenta las demás:
   árbitros, banca, público); sus pies se proyectan en metros.
3. **Estado de juego**: cada segundo de video, 16 cuadros del **cuadro completo** aplastado a 224×224 (nunca el
   recorte central de Hugging Face, que cortaría la zona de saque en una cámara lateral) → VideoMAE en FP16 en la
   GPU. El último segundo parcial cuenta si tiene al menos 8 cuadros.

Resultado en `<datos>\videos\<id>.vision\`: `analysis.json` (modelos usados con su huella, parámetros, estadísticas,
tiempos), `detections.sqlite` (balón y jugadores por fotograma), `gamestate.json` (ventanas y tus correcciones),
`calibration.json`, y luego `chain.json` (acciones). El análisis queda **Desactualizado** cuando cambia la huella del
balón, los jugadores o el estado de juego (o si es de antes del cambio). Reanalizar conserva tus correcciones del
estado de juego; sin el modelo de estado, el `gamestate.json` anterior se queda.

## Estado de juego

`gamestate/segments.py`, funciones puras:

1. tus correcciones sustituyen al modelo en las ventanas que cubren (al menos media ventana);
2. suavizado: una ventana aislada que no coincide con sus dos vecinas (que coinciden) y no es segura (< 0,85) toma su
   estado — salvo «saque», que es corto por naturaleza y se conserva con 0,5 o más;
3. ventanas seguidas con el mismo estado forman un segmento.

Un **rally** empieza en un segmento de saque (o, si no se vio saque, en «juego» después de «sin juego», marcado «sin
saque visto») y termina donde empieza el siguiente «sin juego».

En el reproductor, la barra bajo el video muestra los segmentos (saque azul, juego verde, sin juego gris), el
porcentaje de cada estado y los rallies. Tocas un tramo para ir allí y corregirlo entero, o corriges «este segundo»;
«Quitar mi corrección» devuelve la respuesta del modelo. Las correcciones se guardan (servirán para reentrenar más
adelante) y mueven al instante los rallies; la compuerta de acciones se aplica al volver a detectar.

## Acciones

Un solo modelo de acciones (el del stack). Dos formas de usarlo (`actions/job.py`):

- **Combinado** (por defecto): cada contacto con el balón (cambio brusco de trayectoria, `contacts.py`) dispara y se
  asigna al jugador más cercano; el modelo mira 0,5 s antes y 0,25 s después y dice qué acción fue. Un barrido ligero
  del resto busca acciones fuertes sin contacto: solo salen como pendientes («posible acción sin contacto»).
- **Detector**: el modelo recorre todo el video (10 fps) y vota por jugador, sin mirar el balón.

**El estado de juego es la compuerta**: los rallies son los suyos (saque → siguiente «sin juego», ±0,3 s); un contacto
durante «sin juego» (calentamiento, el balón después del punto) se marca «fuera de juego», queda en `outOfPlay` y
nunca forma parte de un rally; el barrido sin contacto solo mira tramos de juego. Sin estado de juego, los rallies
salen de los contactos y la cadena lo dice («sin estado de juego»).

Confianza: «receive» cuenta como defensa/recepción, pero el modelo **no tiene clase de defensa** (`digCovered: false`):
cada defensa va a pendientes. Hasta que el modelo se evalúe en tus videos, sus puntuaciones cuentan **×0,8**; después,
cada acción se ajusta con su F1 medido en tus videos (0,5–1). La cámara lateral baja todo ×0,85. Se guardan las
puntuaciones crudas y las ajustadas.

La app decodifica `chain.json` con las mismas reglas del rally que el controlador en vivo
(`packages/domain/src/vision.ts`): saque, recepción del otro lado, colocación y ataque, bloqueo o defensa… Lo dudoso
va a **pendientes** con su motivo (confianza baja, dos acciones parecidas, no encaja en la secuencia, dos jugadores
cerca, defensa sin cubrir). Tus revisiones (Correcto / otra acción / No es acción) siempre ganan y se conservan al
volver a detectar. **Nada se escribe al partido**: primero vendrá la estadística provisional por video y después la
aceptación en el partido, con tu revisión.

## Estadística provisional (fase B)

Bajo el video, en el reproductor de la Videoteca, en cuanto hay acciones detectadas (`packages/domain/src/visionStats.ts`):

- **Tabla acción × lado** (saque, recepción, colocación, ataque, bloqueo, defensa × lado cercano, lado lejano, sin lado,
  total). Cada cifra cuenta solo las acciones **automáticas** y las que **revisaste** (confirmadas o corregidas); al
  lado, en naranja, «+N» pendientes que aún no cuentan. Los toques fuera de juego y los descartados nunca cuentan.
  Una revisión en el panel Acciones mueve la cifra al instante.
- **Cada cifra es trazable**: al tocarla salen sus momentos (hora, rally, jugador seguido, confianza, estado).
  «Reproducir los N clips» los pone uno tras otro en el reproductor (de 2 s antes a 1,5 s después de cada toque).
  «Guardar como lista de reproducción» crea esos clips sobre el video (etiquetas «visión», «provisional» y su estado;
  en la nota, la confianza y los motivos) y una lista con ellos, que se usa en **Análisis de video** como cualquier
  otra (reproducir, exportar). Es lo único que se guarda, y solo cuando lo pulsas.
- **Rallies** del estado de juego: cuántos, duración media y el más largo, y qué lado sacó en cada uno (el lado del
  primer saque que cuenta).
- **Descargar CSV**: una fila por acción (tiempo, rally, acción, lado, estado, si cuenta, confianza, jugador seguido,
  inicio y fin de su clip, motivos), separado por «;» para Excel.
- Debajo, lo que estas cifras **no** pueden decir: que no están en el partido, que la defensa no cuenta sin tu
  confirmación, el ×0,8 mientras el modelo no esté validado en tus videos, lados sin calibración, y que los lados son
  los de la cámara (qué equipo está en cada lado, set por set, y los jugadores llegan al aceptar en el partido).

No se inventa nada: no hay puntos ganados, marcador ni jugadores con nombre, porque el video no los da todavía.

En el clip de 25 s de la validación: **2 cuentan** (saque del lado lejano, colocación del lado cercano, ambas
automáticas y correctas a ojo) y **4 pendientes** (saque lejano y saque sin lado — este era un ataque —, recepción
cercana, bloqueo lejano); 8 toques fuera de juego no cuentan. 2 rallies, duración media 7 s, el más largo 8 s; en uno
se sabe que sacó el lado lejano. Con revisar las 4 pendientes (unos segundos cada una) las cifras quedan completas.

## Aceptar en el partido (fase C)

Bajo la estadística provisional, en el reproductor de la Videoteca (`packages/domain/src/visionAccept.ts`,
`components/vision/AcceptPanel.tsx`). **Nada entra al partido sin que lo aceptes.**

- **Rally por rally, en el orden del video.** El registro del partido solo admite añadir al final y se recalcula en
  orden, así que se acepta el siguiente rally (o se salta). En cada rally:
  - las acciones que cuentan vienen marcadas; las **pendientes no se pueden marcar** hasta que las revises; una acción
    sin lado se puede marcar indicando su lado;
  - el **equipo** sale del lado de la cámara: eliges qué equipo es el lado cercano en el set (al empezar el set
    siguiente, la app propone el cambio de lado);
  - el **jugador** sale de «Jugadores» (fase D) si identificaste ese seguimiento y su equipo es el del lado de la
    acción; si no, queda «sin identificar». Una acción sin lado toma el lado del equipo de su jugador (marcada solo
    si confirmaste quién es; el color de la camiseta solo lo propone);
  - la **calificación** es «Sin calificar» salvo que elijas una del diccionario del partido. Solo la última acción del
    rally puede llevar una que lo termine (punto o error);
  - **quién ganó el punto** se deduce de la regla (quien gana el rally saca el siguiente) y lo confirmas; si no se
    puede deducir (último rally, saque sin lado o pendiente) lo eliges tú o saltas el rally;
  - si no hay set en juego, la aceptación empieza el set, con el equipo que saca primero (deducido del saque).
- **Cada operación lleva `extras.auto`**: origen «vision», motor, confianza, video, momento, si la revisaste y su lote.
  Con eso Análisis de video la pone en su momento exacto del video, y el servidor (Node y Rust) la valida estricta.
- **«Sin calificar»** es una calificación válida en cualquier diccionario: sigue el rally, no tiene etiquetas de
  estadística y **no cuenta como intento ni entra en porcentajes** (se cuenta aparte; el informe del partido y el
  centro del partido lo dicen). El marcador sí se mueve, con el punto que confirmaste.
- **Lote**: apagado de inicio. Encendido, con un umbral de confianza (80 % por defecto), acepta de una vez rallies
  seguidos en los que todas las acciones cuentan, tienen lado y llegan al umbral, y se sabe quién ganó; para en el
  primero que no (y dice por qué) y al terminar un set. Los jugadores identificados también van en el lote.
- **Respaldo y deshacer**: antes de cada aceptación (un rally o un lote) se guarda el registro completo del partido tal
  como estaba (`<video>.vision/respaldos-aceptacion/<lote>.json`, descargable desde el historial). «Deshacer» anula
  todas las operaciones de la última aceptación que sigue en el partido (operaciones `void`) y el partido vuelve a como
  estaba; los lotes se deshacen del último al primero. El historial queda en `<video>.vision/aceptacion.json`.
- Si el partido ya tiene acciones registradas a mano, lo dice y pide confirmación: lo aceptado se añade después.

## Jugadores: quién es cada seguimiento (fase D)

Debajo de «Aceptar en el partido» (`vision/borregos_vision/players/`, `components/vision/PlayersPanel.tsx`).
**Nadie queda identificado sin que lo confirmes**: el número leído y el color de la camiseta solo proponen.

- **«Leer números y colores»** (necesita el modelo opcional «Números de camiseta»). Por cada seguimiento de 1 s o más,
  hasta 10 fotogramas repartidos; de cada uno, el recorte del torso (10–90 % del ancho y 12–60 % del alto de la caja
  del jugador) ampliado a 128 px, leído por EasyOCR solo con dígitos (1 o 2 cifras). Una lectura con confianza menor
  a 0,3 no cuenta. Se propone un número solo si salió al menos 2 veces y es el 60 % o más de las lecturas; si no, no
  se propone nada (y se ven las lecturas con sus recortes). Si el seguimiento saltó de un jugador a otro, gana la
  mayoría y la ficha dice «también leyó …».
- **Color de la camiseta**: el color mediano (Lab) del centro del torso. Los seguimientos se reparten en dos colores
  (k-medias con más peso al tono que a la luz) solo si los dos colores están bastante separados; uno lejos de ambos
  (líbero, árbitro) queda como «color distinto». Tú dices qué equipo es cada color: eso da el equipo a los seguimientos
  sin identificar (y propone el lado de sus acciones en la aceptación).
- **Confirmar o corregir**: «Es 16 Rossi» (la lectura más la plantilla del equipo de ese color), «No es el 16» (se
  descarta ese número para ese seguimiento) o «Es…» eligiendo de la plantilla de cualquiera de los dos equipos.
  «Elegir tocando en el video»: tocas al jugador en el video pausado y su seguimiento sube al principio de la lista.
- **Se propaga dentro del seguimiento**: la identidad es del seguimiento entero (todas sus acciones). Cuando el
  seguimiento se corta, el mismo jugador vuelve con otro número de seguimiento: la app sugiere unirlos («¿Es el mismo
  jugador?») si el nuevo empieza hasta 3 s después y cerca (12 % de la imagen) de donde se perdió el identificado, o si
  lee el mismo número con el mismo color. «Sí, es él» / «No».
- **Reglas**: el mismo jugador no puede estar en dos seguimientos al mismo tiempo (se rechaza). Al reanalizar el video,
  cada identidad pasa al seguimiento nuevo que empieza en el mismo lugar (caja con IoU ≥ 0,5) y la app dice cuántas no
  encontró; los números leídos quedan desactualizados hasta volver a leerlos.
- **Dónde se ve**: etiqueta verde sobre el jugador en el video, su nombre en la lista de acciones, en el detalle de la
  estadística provisional y en la columna «Jugador» de la aceptación. Si el jugador identificado es del equipo
  contrario al del lado de la acción, la aceptación lo avisa y la acción queda sin jugador (nada se adivina).
- **Archivos** en `<video>.vision/`: `numeros.json` (lecturas, votos, colores), `numeros/` (recortes), `jugadores.json`
  (seguimiento → jugador, número, equipo, cómo y cuándo; colores → equipo; números descartados) y `seguimientos.json`
  (tramo de cada seguimiento). Borrar el análisis los borra.
- La lectura va en la cola de GPU (con `gpu.ensure_free`) y en CPU si no hay GPU.

## Visión en vivo (fase E)

Mientras se juega, la cámara que **ya graba** el partido (el celular o la cámara del computador) propone al scouter
las acciones que ve. **Nada se guarda sin el scouter.** (`vision/borregos_vision/livevision/`,
`apps/api/src/lib/livevision.ts` y `apps/desktop/src/server/livevision.rs`, `packages/domain/src/visionLive.ts`,
`components/VisionSuggestions.tsx`, `components/VisionLiveCard.tsx`.)

- **Encenderla**: Centro de partido → tarjeta **«Visión en vivo»** (organizador), con la **cámara guardada** que da la
  calibración (lado de cada equipo, filtro de la cancha; se guarda al calibrar un video en la Videoteca). Sin cámara
  guardada las sugerencias salen sin equipo. Al encenderla, el módulo **carga los modelos en ese momento**, no
  cuando empieza la grabación.
- **De dónde sale el video**: la grabación de la cámara, mientras se sube en bloques de 0,5 s. El servicio la sigue con
  FFmpeg (el del .exe) a 30 fotogramas por segundo; el reloj es el de la grabación, el mismo que el del video en la
  Videoteca. Una cámara a la vez: la primera que graba. Al terminar la grabación, la sesión toma lo que falta del
  archivo **antes** de que el servidor lo reacomode (en Windows un archivo abierto no se puede reemplazar).
- **La compuerta es el estado de juego**: cada segundo, VideoMAE dice saque / juego / sin juego. Solo los segundos de
  saque o juego (y el siguiente, para no cortar el final del rally) pasan por balón, jugadores y acciones; «sin juego»
  se salta. Son las mismas piezas que el análisis de la Videoteca (`FrameProcessor`, `finish_candidate`): los toques se
  buscan en la trayectoria de los últimos segundos y se dan por buenos 0,4 s después (el ajuste necesita lo que viene
  tras el toque), se atan al jugador y a su lado, y el modelo de acciones los nombra. Con «Números de camiseta»
  instalado, también se leen números (unos pocos recortes por segundo) y se votan por seguimiento.
- **Si la computadora no alcanza el ritmo** (más de 4 s de retraso), se descartan los segundos más viejos en espera y
  se cuentan («saltados por retraso»): una sugerencia tarde ya no sirve. Un rally nunca une dos tramos separados por un
  salto (sale «cortado por retraso»). Después se puede analizar el video completo en la Videoteca.
  `VISION_LIVE_MAX_LAG_MS` cambia ese límite (computadoras lentas, pruebas).
- **En el controlador** (celular o computador): una tira «Cámara» con el estado (juego / sin juego, fps, retraso) y
  hasta 3 sugerencias del rally en juego, p. ej. «Saque · BOR · 16 Rossi?». El **equipo** sale del lado de la cancha y
  de desde qué lado sacó el equipo que saca (el partido sabe quién saca); el **jugador**, del número leído si está en la
  plantilla de ese equipo. Las dudosas (pendientes en la Videoteca) salen con borde punteado. **Un toque** llena equipo,
  jugador y acción; el scouter **elige el resultado** y eso guarda la acción, con `extras.auto` «confirmada»
  («corregida» si cambió la acción). Si la sugerencia **no sabe el equipo** («¿equipo?»: sin cámara calibrada, o aún no
  se vio un saque en el set), no se adivina: el controlador pide elegir equipo y jugador antes del resultado. Lo que el
  scouter ya registró a mano (misma acción y equipo a ±4 s) no se sugiere; × descarta una sugerencia.
- **Mientras hay una sesión**, el módulo está «en vivo»: no empieza ningún entrenamiento y la cola de GPU (análisis,
  «Medir rendimiento», números) espera a que termine.
- Al terminar, `<video>.vision/vivo.json` guarda lo que vio la sesión y la calibración queda en el video.

## Revisión rápida y umbral al 90 % (tus revisiones)

**Revisión rápida** (reproductor → Acciones → «Revisión rápida · N»): una acción a la vez bajo el video, con su clip
en bucle (1,5 s antes del toque a 0,8 s después). Teclas: **Enter** correcto · **1–5** es otra acción (Bloqueo,
Defensa / recepción, Saque, Colocación, Ataque) · **X** no es acción · **←** anterior · **→** saltar · **Espacio**
pausa · **Esc** cerrar. Al decidir pasa sola a la siguiente. La cola es cada acción pendiente y unas pocas
automáticas como **control**: hasta 3 por acción que aún no está medida (así llega antes a sus 10 revisiones) y 1 por
acción medida con 5 o más automáticas en el video (para que el acierto de lo automático se siga comprobando); como
mucho 6 de control por video. «Correcto» guarda la acción que viste aunque las reglas del rally la hayan cambiado
respecto al modelo.

**Umbral medido.** Cada revisión guarda lo que la app había dicho antes de que miraras (`reviews[id].pred`: acción y
confianza; una segunda revisión conserva la primera predicción). Sobre todos tus videos
(`vision/borregos_vision/actions/calibration.py`), por acción, se ordenan las predicciones revisadas por confianza y
el umbral es la confianza más baja desde la que acertó **al menos el 90 %**, con **al menos 10** revisiones por
encima. En el decodificador (`decodeChain`) ese umbral sustituye a la regla por defecto (confianza 0,5 y margen
0,15): arriba queda automática, abajo va a revisión con «Por debajo de tu umbral medido (N %)». Sin 10 revisiones,
rige la regla por defecto y la acción figura «sin medir». Con 10 o más pero sin ninguna confianza que llegue al
90 %, **toda** esa acción va a revisión («aún no acierta el 90 %»). Las reglas del rally (secuencia, dos jugadores
cerca, motores en desacuerdo, defensa sin cubrir) siguen enviando a revisión aparte del umbral. El umbral también se
aplica a las sugerencias en vivo. La tabla está en Visión → Modelos → Validación → «Umbral al 90 % por acción».

Lo que esto garantiza y lo que no: el 90 % se mide en lo que tú revisaste, así que es tan bueno como esa muestra
(por eso la revisión rápida incluye controles de lo automático). No hace que el modelo acierte más: decide qué se
acepta solo y qué te pregunta. Para que acierte más hay que reentrenar con tus correcciones (requiere tus cifras de
GPU de «Medir rendimiento»; no se ha empezado).

**Revisión rápida de jugadores** (panel Jugadores → «Revisión rápida de jugadores · N»): primero las sugerencias
«¿es el mismo jugador?», después las lecturas de número que coinciden con un jugador de la plantilla del color.
**Enter** sí · **N** no · **→** saltar · **Esc** cerrar, con los recortes leídos a la vista. «Aceptarlas todas»
acepta de una vez las lecturas claras (90 % o más de los votos y 3 o más lecturas; es el voto de la lectura, no un
acierto medido) solo cuando pulsas el botón. Mientras la revisión de acciones está abierta, ella tiene las teclas.

## Validación en tus videos

En el reproductor → Acciones activa «Reservado para validación» y etiqueta acciones (pausa en el toque y toca al
jugador; en cada fotograma marca todas las acciones visibles). Solo se etiqueta en videos reservados: esas etiquetas
son la medida que cuenta. En Visión → Modelos → Validación, «Evaluar en mis videos» mide el modelo de acciones en
ellas (precisión, recall, F1 por acción y mAP50). Las cifras del autor no cuentan (fuga entre entrenamiento y
validación).

## Calibración

Cuatro esquinas (fondo izquierda, fondo derecha, cerca derecha, cerca izquierda) y los dos extremos de la red. A mano
(arrastrando sobre el video pausado), con una **cámara guardada** (un clic en otro video de la misma cámara) o
**«Proponer automáticamente»**: el modelo de cancha segmenta la cancha, del contorno se ajusta una recta por lado y
las esquinas son sus cruces (las de la máscara están redondeadas). Es una propuesta con su confianza: siempre la
revisas antes de guardar.

## Medir rendimiento

En esta computadora y con los modelos descargados: decodificar, balón (FP32 y FP16, uno a uno y por lotes, recorte),
jugadores (yolo11l-pose), seguimiento, Kalman, homografía, vista previa, acciones y estado de juego (VideoMAE: pesos
en memoria y pico de GPU). Estima los FPS en vivo y del análisis de video, y el costo del estado de juego por segundo
de video. Las cifras que cuentan son las de tu GPU.

## Validación de esta fase (en este entorno: CPU, sin GPU)

Clip de transmisión de 25 s (1280×720, 29 fps), calibración automática revisada:

| Medida | Resultado |
|---|---|
| Balón | detectado en 63,2 % de los fotogramas (68,7 % con interpolación); 5 huecos ≥ 0,5 s; 0 saltos imposibles |
| Jugadores | 100 % de los fotogramas con jugadores, 10,0 por fotograma, 63 seguimientos; 615 detecciones fuera de la cancha descartadas |
| Estado de juego | 25 ventanas: sin juego 0–2 s, saque 2–5, juego 5–10, sin juego 10–19, saque 19–20, juego 20–25 (16 % / 40 % / 44 %). A ojo coincide con el video; 2 rallies (2–10 s y 19–25 s) |
| Acciones (combinado) | 22 candidatos, 21 contactos, **8 fuera de juego** (10,6–17,9 s, entre rallies). 6 acciones: 2 automáticas (saque 20,27 s ✓, colocación 22,55 s ✓) y 4 pendientes (saque 5,17 s ✓, recepción 21,17 s ✓, bloqueo 8,65 s sin verificar, «saque» 22,96 s ✗ era un ataque) — 33 % automáticas, 67 % pendientes; 7 descartadas como «probablemente no es un toque» |
| Tiempos en CPU | balón 65 ms/fotograma, jugadores 162 ms/fotograma, VideoMAE 946 ms/ventana; análisis completo 3,8 fps. Acciones: 25 s para el clip |

**Jugadores (fase D), mismo clip** (Italia de azul, Japón de rojo), «Leer números y colores» en CPU:

| Medida | Resultado |
|---|---|
| Lectura | 36 seguimientos de 1 s o más, 360 recortes del torso, 77 lecturas; 17 s en total (33–35 ms por recorte, sin otra carga en la CPU) |
| Propuestas | **15 de 36** seguimientos con número propuesto (16, 8, 5, 31 de Italia; 21, 2 de Japón). Revisadas a ojo con sus recortes: las 15 coinciden con el número que se ve en la mayoría de los recortes |
| Seguimientos que cambian de jugador | 2 de las 15 (#29: empieza en el 14 y sigue en el 21; #69: empieza en el 16 y sigue en el 8). Gana la mayoría y la ficha dice «también leyó …»: confírmalo viendo los recortes |
| Sin propuesta | 21 seguimientos: espalda no visible, lejos o desenfocados; uno con lecturas 12 / 72 empatadas (no se propone nada) |
| Colores | 2 grupos de 18; el árbitro (gris) y dos más quedan como «color distinto»; **1 jugador rojo (#21) cayó en el grupo azul** (recorte con mucho fondo gris): el color solo propone el equipo |
| Dobles | Dos veces el mismo número en dos seguimientos que se solapan 1–1,5 s (16: #54 y #94; 21: #60 y #71). Como el mismo jugador no puede estar en dos seguimientos a la vez, el segundo se rechaza con un mensaje: revisa cuál es |

**Visión en vivo (fase E), mismo clip «grabado» en tiempo real** (convertido a WebM como lo graba el navegador y
escrito en bloques de 0,5 s mientras la sesión lo lee), en CPU:

| Medida | Resultado |
|---|---|
| Carga de modelos | 14 s si se cargan al empezar a grabar (esos primeros segundos se perdían) → **6 s al encender, antes de grabar** (precarga) |
| Costo por segundo en juego | 7,7 s en CPU (VideoMAE 0,96 s + balón 64 ms y jugadores 167 ms por fotograma + acciones 0,6 s por toque): **4,6 fps** de proceso; el vivo necesita 30. En esta CPU no alcanza: con el límite de 4 s se saltaron 15 de 25 s |
| Compuerta | 8 de 25 s fueron «sin juego» y no pasaron por los modelos pesados (cuesta solo VideoMAE) |
| Estado de juego en vivo | Los mismos tramos que el análisis guardado (sin juego 0–2 s, saque 2–5, juego 5–10, sin juego 10–19, saque 19–20, juego 20–25) |
| Toques y acciones (procesando todo) | 20 candidatos; los de siempre salen igual que en la Videoteca: saque 5,17 s, bloqueo 8,73 s, saque 20,27 s, recepción 21,17 s, colocación 22,57 s |
| Retraso | De la cámara al servicio, 0,5–1,5 s (bloques de 0,5 s y FFmpeg) más ~1 s de la ventana de estado de juego más el proceso |

**Los 25+ FPS no se pueden medir aquí**: hacen falta las cifras de tu GPU («Medir rendimiento» en Visión → Modelos).

Esto **no** es la precisión por acción ni la del estado de juego: falta tu conjunto de validación etiquetado a mano.
Faltan también las cifras de tu GPU («Medir rendimiento»), el porcentaje de balón en tus videos y «Dónde falla».

## Pruebas

| Prueba | Resultado |
|---|---|
| Servicio Python (`pytest`), con la visión en vivo (grabación que crece leída con FFmpeg, compuerta del estado de juego, toque → candidato, eventos, una cámara a la vez, cola de GPU en espera, precarga, rallies partidos por saltos), «Jugadores» (lectura y voto por seguimiento, recortes, colores, confirmar / descartar / «no es el mismo», conflicto del mismo jugador a la vez, sugerencia de continuación, traslado al reanalizar, borrado) y el registro de aceptación (respaldo obligatorio, un lote a la vez, deshacer solo el último, saltos): descarga parcial del ZIP (rangos, aviso de Drive, cuota), huellas y tipo de modelo, importación manual, migración con respaldo, componentes, análisis con modelos falsos (filtro de cancha, ventanas de estado de juego, correcciones que sobreviven al reanálisis), calibración automática, segmentos y rallies, acciones con la compuerta, validación; y el análisis completo con modelos diminutos reales en CPU; GPU con nombre de PyTorch; umbral al 90 % por acción desde tus revisiones (predicción guardada, empates, mínimo de 10) | 46 ✔ |
| Dominio (`vitest`): decodificador con las reglas del rally, contactos fuera de juego apartados, defensa sin cubrir; estadística provisional (qué cuenta, revisiones, rallies, avisos, clip y CSV); aceptación (ganador deducido, operaciones de un rally, calificación que termina el rally, pendientes y lados, lote con umbral y fin de set, rally siguiente, posición exacta en el video, «sin calificar» fuera de intentos; jugador solo si su equipo es el del lado, también en el lote; en vivo: cadena por eventos con huecos detectados, sugerencias con equipo por el lado del saque y jugador por número, sin duplicar lo registrado; umbral medido por acción en lugar de la regla por defecto, «sin medir» y «no llega»; cola de la revisión rápida con controles, predicción guardada y «correcto» que conserva la acción vista) | 113 ✔ |
| Contrato de la API contra **Node y Rust**, con `extras.auto` (válido, clave extra, confianza, revisión, origen, lote, ms) y la visión en vivo (apagada de inicio, encender / apagar, campos y cámara no válidos) | 90 ✔ en ambos |
| API Node (`vitest`), incluido el reenvío al servicio Python real (estado del stack, importación multipart, propiedad por organización, errores con su forma) y la visión en vivo del servidor (precarga, sesión con la grabación, una cámara, eventos en orden, fin antes del remux) | 37 ✔ |
| Servidor Rust (`cargo test`): código embebido completo (con `players/`, `livevision/`, la aceptación y la calibración de revisiones) y sin los archivos eliminados; estado de la visión en vivo | 5 ✔ |
| E2E en el navegador (`e2e/vision-stack.mjs`, servidor Node, 7 s de un partido real): fichas y licencias, ZIP inválido rechazado, análisis por lotes, barra de estado de juego y corrección, calibración, acciones con estado de juego, etiqueta de validación tocando al jugador, «Evaluar en mis videos», estadística provisional (una revisión mueve la cifra, cifra → momentos → clips reproducidos uno tras otro, lista de reproducción guardada y visible en Análisis de video, CSV), aceptación en el partido (lados indicados a mano, inicio de set, punto, `extras.auto`, informe con «sin calificar», deshacer con anulaciones, lote apagado de inicio y su motivo de parada, saltar y recuperar), **jugadores** (ficha de EasyOCR con licencia y origen, «Leer números y colores» sin identificar a nadie, color → equipo, confirmar una lectura con la plantilla, «Elegir tocando en el video» y asignar desde la plantilla, mismo jugador a la vez rechazado, la aceptación escribe al jugador con su lado, nombre en la lista de acciones), **revisión rápida** (Enter guarda la revisión con la predicción, ← muestra «Ya revisada», Esc cierra; la de jugadores salta con → y no asigna a nadie; tabla «Umbral al 90 %» con «sin medir»), «Medir rendimiento» (11 etapas), borrado, teléfono | ✔ |
| E2E en vivo (`e2e/vision-live.mjs`, servidor Node, cámara del computador simulada con un partido real): encender en el centro de partido con una cámara guardada, precarga de modelos, la tira «Cámara» del controlador, grabar, la sesión sigue la grabación y termina antes del remux, sugerencia en el controlador, sugerencia sin equipo que pide equipo y jugador, un toque + resultado guarda la acción con `extras.auto` «confirmada», no se vuelve a sugerir, fin de la sesión, apagar | ✔ |

La e2e encontró un error anterior a esta fase: con el zoom de la interfaz (tipografía ampliada), tocar a un jugador
o arrastrar una esquina de la calibración caía hasta un 10 % desplazado hacia abajo y a la derecha. Corregido
(las posiciones del puntero se convierten a los píxeles del lienzo).

## Para desarrollo (sin el .exe)

```
cd vision && uv venv && uv pip install -r requirements.txt   # más torch de install-torch.txt
.venv/bin/python -m pytest -q                               # pruebas del servicio (las «slow» usan modelos diminutos reales)
```

La API de Node arranca el servicio con `VISION_PYTHON=<python de ese entorno>`. La e2e del navegador es
`node e2e/vision-stack.mjs <url>` con los modelos del stack (menos «Cancha», más «Números de camiseta» con `easyocr`
1.7.2 instalado en ese entorno) ya puestos en `<DATA_DIR>/vision/models/stack/` (la prueba nunca descarga ~550 MB).
