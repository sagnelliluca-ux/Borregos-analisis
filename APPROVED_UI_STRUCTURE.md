# Estructura de interfaz aprobada

Registro de lo que el usuario aprobó pantalla por pantalla y de cómo quedó implementado. Cada pantalla se
compara con su prototipo aprobado antes de darla por terminada. Imágenes en [`design-previews/`](design-previews/INDEX.md).

| Pantalla | Opción elegida | Prototipos aprobados | Implementado | Comparación | Estado |
|---|---|---|---|---|---|
| Centro de partido | **C** · espacio de trabajo + panel lateral plegable | P03, P04, P05, P06, P07 | I03–I11 | V03–V07 | ✅ Terminada (3 dic 2026) |
| Controlador de scouting | — | — | — | — | Pendiente (siguiente) |
| Análisis de video | — | — | — | — | Pendiente |
| Navegación + Inicio | — | — | — | — | Pendiente |
| Partidos, Equipos, Jugadores | — | — | — | — | Pendiente |
| Videoteca, Ajustes, Centro de control, Reporte | — | — | — | — | Pendiente |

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
