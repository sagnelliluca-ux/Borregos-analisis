# Estructura de interfaz aprobada

Registro de lo que el usuario aprobó pantalla por pantalla y de cómo quedó implementado. Cada pantalla se
compara con su prototipo aprobado antes de darla por terminada. Imágenes en [`design-previews/`](design-previews/INDEX.md).

| Pantalla | Opción elegida | Prototipos aprobados | Implementado | Comparación | Estado |
|---|---|---|---|---|---|
| Centro de partido | **C** · espacio de trabajo + panel lateral plegable | P03, P04, P05, P06, P07 | I03–I11 | V03–V07 | ✅ Terminada (3 dic 2026) |
| Controlador de scouting | Mejoras de la auditoría (aprobadas en bloque, 4 dic 2026) | — | I12, I13 | V12, V13 | ✅ Terminada |
| Análisis de video | Mejoras de la auditoría (aprobadas en bloque) | — | I14, I15 | V14, V15 | ✅ Terminada |
| Navegación + Inicio | Mejoras de la auditoría (aprobadas en bloque) | — | I16, I17 | V16, V17 | ✅ Terminada |
| Partidos, Equipos, Jugadores | Mejoras de la auditoría (aprobadas en bloque) | — | I18–I21 | V18–V21 | ✅ Terminada |
| Videoteca, Ajustes, Centro de control | Encabezado común y menú «⋯» (aprobados en bloque) | — | I22–I24 | V22–V24 | ✅ Terminada |
| Reporte P-2/P-3 | Sin cambios (formato oficial ya aprobado) | — | — | — | Sin cambios |

El 4 dic 2026 el usuario pidió aplicar el resto de las mejoras de la auditoría
([`CURRENT_UI_STRUCTURE.md`](CURRENT_UI_STRUCTURE.md), problemas 8–17) **sin prototipos previos**. Cada pantalla
se comparó igualmente con su captura anterior (antes / después en `design-previews/compare/`).
---

## 1. Centro de partido (`/matches/:id/live`)

Aprobado: opción **C** (P03) para computadora, más P04 (iPad), P05 (celular), P06 (entre sets) y P07 (sin video y
un solo QR). Código: `apps/web/src/pages/LiveMatchPage.tsx`, estilos `.mc-*` en `apps/web/src/styles.css`.

### Orden de los elementos (de arriba abajo)

1. **Encabezado**: migas, título del partido, competición · sede · fecha.
2. **Acciones en una sola fila**: Conectado · Video · Reporte · Abrir controlador (· Cerrar partido al final).
3. **Marcador**: equipos y puntos, set y sets ganados con los parciales.
   - **Durante el set**, debajo: el **sacador** y las **dos rotaciones** lado a lado, con «Líbero» en cada una.
4. **Área principal**:
   - **Durante el set**: panel **Cámara** (Celular · Computador · Sin video, vista previa, Grabar, «Transmitir…»).
   - **Sin video**: una línea «Sin video en este set · + Agregar cámara» y debajo el **Resumen del set**
     (Comparativa + Evolución).
   - **Entre sets**: el **constructor de alineación** (el mismo de siempre). Debajo, la cámara si se eligió una.
5. **Panel lateral** (derecha, 380 px, plegable con «›»): pestañas
   **Rallies** (o **Preparar set N** entre sets) · **Dispositivos** · **Cambio** (solo durante el set) · **Avisos** (con contador).
6. **Estadísticas** a todo el ancho:
   - **Estadísticas**: Comparativa + Evolución, con el periodo Partido / Set n (cuando hay cámara o entre sets).
   - **Estadísticas por jugador**: tabla completa de 18 columnas, con selector MTY / AGU y «Fórmulas».

### Distribución por dispositivo

| | Computadora (≥ 1401 px) | iPad / laptop pequeña (761–1400 px) | Celular (≤ 760 px) |
|---|---|---|---|
| Columnas | Trabajo + panel lateral fijo al desplazarse | Marcador a todo el ancho; Cámara \| panel lateral | Una columna |
| Panel lateral | A la altura de todo el trabajo, plegable (queda una franja con las pestañas en vertical) | Al lado de la cámara; sin video, debajo y a todo el ancho | Barra fija **Rallies · Video · Estadísticas · Más** (Más = Dispositivos, Cambio, Avisos); entre sets «Preparar» |
| Marcador | Nombres completos | Nombres completos | Siglas (MTY – AGU), rotaciones compactas |

Las secciones se ocultan con CSS, sin desmontarse: la cámara del computador y la grabación siguen activas al
cambiar de pestaña o de sección.

### Jerarquía de información

1. Marcador, sacador y rotaciones: siempre arriba y juntos.
2. Video, o el resumen del set si no hay video.
3. Rallies, a la derecha (en celular, la primera sección).
4. Estadísticas completas, abajo.
5. Dispositivos, Cambio y Avisos: a un toque, sin ocupar columna.

### Cambios de organización respecto a la versión anterior (C03)

- **Un solo QR a la vez**: «Dispositivos» con selector *Controlador (scouting)* / *Cámara (video)*. Antes había
  dos QR en pantalla.
- La **preparación del set** pasa de ocupar pantalla y media a dos partes:
  - el constructor en el área principal;
  - pasos y botón **Confirmar** en el panel lateral, con Confirmar siempre visible.
- **Avisos** repetidos se agrupan («×4») y quedan en su pestaña con contador.
- **Estadísticas** a todo el ancho: la tabla por jugador ya no se corta.
- Entre sets, el marcador muestra **0–0** y «SET N · por empezar». Al terminar el partido muestra «FINAL» con el
  último parcial.

### Diferencias con los prototipos (y por qué)

| Prototipo | Implementado | Motivo |
|---|---|---|
| P03 sin botón «Video» en el encabezado | Se mantiene «Video» (abre Análisis de video del partido) | No quitar funciones existentes |
| P03 sin «Líbero» en las rotaciones | Botón «Líbero» en cada rotación | Es el control de entrada y salida del líbero |
| P03: selector de cámara Celular · Computador | Celular · Computador · **Sin video** | Ya se podía apagar la cámara durante el set |
| P03: una sola tarjeta de estadísticas | «Estadísticas» + «Estadísticas por jugador» | Permite el caso sin video (P07), donde el resumen sube al área principal |
| P06: panel lateral sin pestañas | Pestañas «Preparar set N · Dispositivos · Avisos» | Hay que poder conectar celulares e iPads antes de iniciar el set |
| P06: constructor sin la lista «Colocador · P1» | Constructor completo | Es el mismo componente del controlador, sin cambios |
| P05: acciones en una fila | En dos filas (Conectado · Video · Reporte / Controlador) | Se mantiene «Video»; no cabe en 390 px |

### Verificación

- **Capturas reales**: [`design-previews/implemented/`](design-previews/implemented/), con I03 a I11.
- **Comparación lado a lado** con los prototipos: [`design-previews/compare/`](design-previews/compare/), con V03 a V07.
- **Pruebas**:
  - `pnpm -r typecheck`;
  - `pnpm -r test`: 81 de dominio y 30 de API;
  - e2e (actualizadas a las pestañas nuevas): `live`, `camera` (cámara, grabación y transmisión RTMP), `live-video`,
    `report`, `rotation`, `flow`, `phase1` y `video`. Todas pasan.
- **Sin cambios** en servidores, base de datos ni reglas.
- **El controlador** usa la misma preparación de set: se separó en piezas reutilizables (`useSetStart`,
  `SetStartLineups`, `SetStartMedia`, `SetStartTrack`, `SetStartFirstServe`, `SetStartConfirm`) sin cambiar su
  aspecto.

---

## 2. Controlador de scouting (`/scout/:id`) — problemas 8 y 9

- **Celular**:
  - el encabezado pasa a dos filas: marcador + Video/Ajustes arriba; conexión + selector **MTY / AGU** a todo el
    ancho abajo. Ya nada se sale de la pantalla (antes se cortaban AGU y los iconos);
  - el sacador y la rotación quedan en **una franja de 66 px** (antes ~100 px). El botón «Líbero» va al lado de la
    rotación.
- **iPad**: sin cambios de distribución (ya cabía todo: jugador → acción → resultado en tres columnas).
- La preparación del set en el controlador es la misma de siempre (componentes compartidos con el Centro de partido).

## 3. Análisis de video (`/analysis`) — problemas 10 y 11

- **Sin video seleccionado**, el reproductor se reduce a una franja de 84 px y los resultados suben. La barra de
  reproducción solo aparece si hay videos.
- **Pestañas** (Resultados · Tendencias · Clips · Listas · Sincronización · Comparar): pasan a una segunda línea
  si no caben, sin cortarse. Las acciones de los resultados (Guardar como lista, Exportar…) van en su propia fila.
- **Columna de búsqueda más corta**: los filtros poco usados (zonas, situación táctica, resultado del rally,
  rival, fechas) quedan en «Más filtros», que se abre solo si alguno está activo.

## 4. Navegación e Inicio — problemas 12, 13 y 14

- **Barra lateral agrupada**:
  - Inicio y Partidos (sin título de grupo);
  - **Plantel**: Equipos, Jugadores;
  - **Video**: Análisis de video, Videoteca;
  - **Visión**: Entrenamiento (añadido el 8 dic 2026 con la Fase 1 de visión; ver [`docs/VISION.md`](docs/VISION.md));
  - **Administración**: Centro de control, Ajustes.
  
  En celular sigue siendo la fila superior.
- **Inicio**:
  - «En vivo» solo para partidos en juego;
  - los que llegaron al final sin cerrarse aparecen en **«Terminados sin cerrar»**, con «Cerrar partido»;
  - si aún no hay partidos terminados, el balance vacío desaparece y las cuatro cifras quedan en una fila;
  - el botón «Partidos» (duplicaba la barra lateral) se cambia por **«Nuevo partido»**, que abre el formulario.

## 5. Listas y encabezados — problemas 15, 16 y 17

- **Partidos**:
  - nueva columna **Resultado** (sets y parciales, calculados con el mismo motor que el resto de la app);
  - estado **«Sin cerrar»** para los partidos terminados no cerrados;
  - la competición y la sede van debajo del nombre del partido.
- **Encabezado común** (`PageHeader`) en Inicio, Partidos, Equipos, Jugadores, Videoteca, Ajustes y Centro de
  control: antetítulo = grupo de la barra lateral, título, subtítulo y acciones a la derecha.
- **Menú «⋯» por fila**: plantilla del equipo (Editar · Desactivar · Quitar de la plantilla), Videoteca
  (Renombrar · Eliminar) y temporadas (Editar · Eliminar). Ver/Analizar siguen visibles.

### Verificación (pantallas 2–5)

- Antes y después: `design-previews/compare/`, de V12 a V24.
- Typecheck y pruebas unitarias: 81 de dominio y 30 de API.
- Pruebas completas (las 8 pasan): `phase1`, `video` (ahora abre «Más filtros» antes del filtro de rally), `flow`,
  `rotation`, `report`, `live`, `live-video` y `camera`.
- Sin cambios en servidores, base de datos ni reglas. Los resultados de «Partidos» usan los datos que ya entregaba el
  servidor para Inicio.
