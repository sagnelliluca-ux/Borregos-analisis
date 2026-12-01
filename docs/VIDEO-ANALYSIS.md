# Análisis de video sincronizado — diseño

## 1. Punto de partida (inspección)
- Cada acción es un evento inmutable del registro `match_ops`, con `createdAt` = **reloj del dispositivo** al pulsar
  «Registrar» y `received_at` = hora del servidor al recibirlo. Las estadísticas, el marcador y las rotaciones
  se obtienen reproduciendo el registro (`replay`). El video no existía: había tablas sin usar (`videos`,
  `video_sync_points`, `video_clips`) en PostgreSQL.
- Riesgo encontrado: los relojes de móviles/iPad pueden ir adelantados o atrasados segundos → un evento caería en
  un momento equivocado del video. Se corrige (ver 3).

## 2. Tres tiempos distintos (nunca se asumen iguales)
| Tiempo | Qué es | De dónde sale |
|---|---|---|
| **Registro** `registeredAt` | Cuándo el scout pulsó «Registrar» | `createdAt` del evento, en **reloj del servidor** (corregido) |
| **Evento** `eventAt` | Cuándo ocurrió la acción en la pista | `registeredAt − retraso del scout` (configurable por fundamento: el ataque se suele registrar más tarde que el saque) |
| **Media** `mediaMs` | Posición dentro del archivo de video | Correspondencia por video (ver 4) |

Así se distingue lo que el scout hizo, lo que pasó y dónde está en el video; cambiar el retraso o la sincronización
recalcula todo sin tocar los eventos originales.

## 3. Reloj común entre dispositivos
Cada dispositivo mide su desfase con el servidor (`GET /api/time`, compensando la mitad del tiempo de ida y vuelta,
mejor de 5 muestras, repetido cada 5 min) y sella `createdAt` en reloj del servidor. Un evento registrado desde el
móvil cae así en el mismo eje de tiempo que el video grabado por el ordenador.

## 4. Correspondencia evento → video
Cada video tiene:
- **`originMs`**: instante (reloj del servidor, ms) que corresponde al segundo 0 del video.
  - Grabación en vivo desde la app: se fija automáticamente al empezar a grabar.
  - Archivo subido después: se obtiene sincronizando (abajo).
- **Puntos de sincronización** (`video_sync_points`): «este evento ocurre en el segundo T del video». Cada punto fija
  el origen **desde ese evento en adelante** hasta el siguiente punto, de modo que cortes de cámara entre sets
  (video detenido y reanudado) se corrigen con un punto por set.
- **Ajuste fino** `offsetMs` global (±) para calibrar a mano.

`mediaMs(e) = eventAt(e) − origen vigente + offsetMs`, donde el origen vigente es el del último punto de
sincronización anterior al evento (o `originMs` si no hay puntos). Un evento sincronizado a mano usa
exactamente su punto. Si un evento cae fuera de la duración del video, se considera **sin video** (nunca se inventa).
Con varios videos (cámaras) de un partido, el evento se resuelve con el primero que lo cubre, priorizando el
video elegido por el usuario: arquitectura lista para multicámara.

**El video es opcional:** las estadísticas no dependen de él; borrar o no tener video nunca afecta al scouting.

## 5. Búsqueda
`buildActionIndex` reproduce cada partido y genera una fila por acción con: partido, fecha, competición, rival,
set, rally, marcador previo, equipo (propio/rival), jugador, fundamento, valoración (excelente/positiva/neutral/
negativa/error y «punto»), rotación, zonas de origen/destino (dirección), tipo, resultado del rally, situación
táctica (side-out/break-point, K1/transición) y los tres tiempos + video resuelto. Todos los filtros se combinan
(Y entre filtros, O dentro de un filtro). Se ejecuta en el cliente: una temporada entera (decenas de miles de
acciones) se filtra en milisegundos, también en el iPad y sin conexión.

## 6. Clips, listas y exportación
- **Clip** = referencia `(video, inicio, fin)` + título, jugador, acción, etiquetas. No duplica el video.
- **Lista de reproducción** = secuencia de acciones (límites calculados con pre/post-roll configurables por
  fundamento) o de clips (límites fijos). Reproducción continua con pausa entre clips, bucle, anterior/siguiente
  y velocidad.
- **Exportación** solo cuando se pide: FFmpeg corta y une los tramos en un único MP4 (H.264) en segundo plano.
  En Windows, FFmpeg va dentro del .exe y se extrae a `%LOCALAPPDATA%\BorregosPerformance\tools` la primera vez.

## 7. Almacenamiento y acceso
- Videos en la carpeta de datos (`…\BorregosPerformance\videos` en escritorio). Subida por bloques reanudables
  (sin cargar el archivo en memoria) y reproducción por **HTTP Range** (el navegador solo pide lo que muestra).
- Acceso: sesión del cuerpo técnico (mismo club) o token del dispositivo unido a ese partido (iPad/móvil), nada más.

## 8. Fuentes de video (abstracción)
| Fuente | Reproducción | Grabación | Sincronización |
|---|---|---|---|
| Archivo subido (MP4/WebM/MOV H.264) | ✔ | — | puntos de sincronización |
| Cámara del ordenador / capturadora USB (getUserMedia) | ✔ en vivo | ✔ MediaRecorder → servidor por bloques | automática (origen = inicio de grabación) |
| URL externa (MP4/WebM directo) | ✔ si el navegador la soporta | — | puntos de sincronización |

## 9. Uso (pantallas)
- **Videoteca** (`/videos`): videos por temporada y partido, varias fuentes por partido, subida con progreso,
  enlaces externos, renombrar/eliminar (las acciones nunca se borran) y exportaciones descargables.
- **Análisis de video** (`/analysis`): filtros combinables + colecciones rápidas; resultados con miniatura,
  dorsal, nombre, equipo, fundamento, valoración, set, rotación, marcador y tiempos (video y hora real).
  Clic = salta al pre-roll y reproduce con resaltado del instante. *Reproducir todo* con pausa entre clips
  (o esperar al usuario), bucle, velocidad, anterior/siguiente (P/N). Línea de tiempo con marcadores por
  fundamento (letra + color; punto = anillo, error = atenuado; rival abajo), zoom, rally anterior/siguiente y
  selección múltiple (Mayús/Ctrl). Pestañas: Clips (I/O marcan entrada/salida), Listas (ordenar, quitar,
  reproducir, exportar), Sincronización (anclar, ajuste fino, retrasos y márgenes) y Comparar jugadores.
  Modo presentación con título superpuesto.
- **Centro de partido** → *Video en vivo*: cámara del ordenador, tablet o teléfono; la grabación se sube por
  partes mientras se graba y su origen se fija con el reloj del servidor, así que cada acción registrada queda
  ubicada sin sincronizar a mano.
- **Ficha de jugador**: estadísticas a partir de las acciones, colecciones de video por fundamento y comparación.
- **iPad/móvil unido con código**: botón de video en el controlador → `/scout/:id/video` (solo lectura).

## 10. Pruebas
`e2e/video.mjs` y `e2e/live-video.mjs` (Playwright) ejecutan los flujos reales contra un video generado con FFmpeg
y una cámara simulada; `apps/desktop/tests/video-contract.mjs` valida la API en ambos servidores.
