# Inventario de componentes de interfaz

Todos en `apps/web/src`. «Reutilizar» = se mantiene tal cual; «Rediseñar» = cambia su aspecto o disposición;
«Consolidar» = hay otro componente que hace lo mismo y conviene unificarlos.

## Base (`components/ui.tsx`)

| Componente | Uso | Propósito | ¿Reutilizar? | Rediseño | Consolidar |
|---|---|---|---|---|---|
| `Icon` | toda la app | iconos de línea | Sí | No | — |
| `BrandLogo`, `Wordmark`, `AppMark` | barra lateral, acceso, marcador, cámara | identidad Borregos | Sí | No | — |
| `Modal`, `Field` | formularios (partidos, equipos, jugadores, videos, ajustes) | diálogos y campos | Sí | No | — |
| `Segmented` | centro de partido, centro de control, videoteca, filtros, timeline | selector de 2–4 opciones | Sí | No | Unificar con los grupos de `chip` usados como selector (estudio, reporte) |
| `Switch` | controlador, análisis, set, estudio, filtros | interruptor | Sí | No | — |
| `StatTile`, `AnimatedNumber` | detalle de jugador, video del jugador | cifra destacada | Sí | Posible | Unificar con las cifras de Inicio y Centro de control (hoy maquetadas a mano) |
| `Jersey`, `PositionBadge` | jugadores, plantilla | número y posición | Sí | No | — |
| `ErrorAlert`, `Splash` | casi todas las pantallas | errores y carga | Sí | No | — |

## Partido en vivo

| Componente | Archivo | Uso | Propósito | Rediseño | Consolidar |
|---|---|---|---|---|---|
| `SetStartPanel` | `components/live.tsx` | centro de partido, controlador | preparación del set (alineación, video, direcciones, saque) | Sí (muy largo) | — |
| `LineupBuilder` | `components/LineupBuilder.tsx` | preparación de set, equipo → Alineación | constructor 5-1 con pista | Posible | — |
| `SyncBadge` | `components/live.tsx` | centro de partido, controlador, cámara | estado de conexión | No | — |
| `ScoreSide` (interno) | `pages/LiveMatchPage.tsx` | centro de partido | marcador grande | Sí | Unificar con el marcador del controlador y el de la cámara (3 versiones) |
| `CurrentServerCard`, `RotationPanel` | `components/RotationPanel.tsx` | centro de partido, controlador | sacador, rotación, líbero | Sí (se trunca en columna estrecha) | — |
| `SubstitutionPanel`, `IssuesPanel`, `FeedPanel`, `StatsPanel`, `TeamStats`, `ConnectPanel` (internos) | `pages/LiveMatchPage.tsx` | centro de partido | cambio, avisos, rallies, estadísticas, dispositivos | Sí | `TeamStats` ≈ `BoxScore` del reporte (dos tablas por jugador) |
| `LeadChart`, `ComparisonMeters` | `components/charts.tsx` | centro de partido | evolución y comparativa | Posible | — |
| `StudioPanel` (+ `AddCamera`, `CameraTile`, `StreamControls`, `ObsLink`) | `components/video/StudioPanel.tsx` | centro de partido | cámaras y transmisión | Sí | QR de cámara ≈ QR de `ConnectPanel` (dos QR); `ScorePreview` ≈ `OverlayPreview` |
| `LiveRecorder` | `components/video/LiveRecorder.tsx` | estudio | cámara del computador | Posible | — |
| `ServeDraw`, `TendencyCourt`, `ServeCourtSvg` | `components/ServeCourt.tsx` | controlador, análisis, reporte | flechas y tendencias | No | — |
| `HalfCourt` | `components/HalfCourt.tsx` | constructor de alineación | media pista | No | — |
| `PlayerGrid`, `Extras`, `SettingsSheet` (internos) | `pages/ScoutController.tsx` | controlador | registro rápido | Sí (celular) | — |

## Video y análisis

| Componente | Archivo | Uso | Propósito | Rediseño | Consolidar |
|---|---|---|---|---|---|
| `VideoPlayer` | `components/video/VideoPlayer.tsx` | análisis, grabadora | reproductor | No | — |
| `FilterPanel` | `components/video/Filters.tsx` | análisis | búsqueda | Sí (muy alto) | — |
| `ResultsList` (interno), `Timeline`, `Thumbnail` | `pages/AnalysisPage.tsx`, `components/video/*` | análisis | resultados | Posible | — |
| `ClipsPanel`, `PlaylistsPanel`, `SyncPanel`, `ComparePanel`, modales | `components/video/panels.tsx` | análisis | clips, listas, sincronización | No | — |
| `ServeMapPanel` | `components/video/ServeMap.tsx` | análisis → Tendencias | tendencias de saque/remate | No | Comparte `TendencyCourt` con el reporte (bien) |
| `PlayerVideoSection` | `components/video/PlayerVideo.tsx` | detalle de jugador | video del jugador | No | — |

## Gestión

| Componente | Archivo | Uso | Rediseño | Consolidar |
|---|---|---|---|---|
| `TeamForm`, `PlayerForm` | `components/forms.tsx` | equipos, jugadores | No | — |
| `LineupEditor` | `pages/LineupEditor.tsx` | equipo → Alineación inicial | No | Usa `LineupBuilder` (bien) |
| Encabezados de página (`page-head`) | cada página | título + acciones | Sí | Crear un único `PageHeader` |
| Tablas (`table`) con acciones por fila | partidos, plantilla, jugadores, videoteca, ajustes | listas | Sí | Acciones agrupadas en un menú «⋯» común |

## Duplicados a resolver durante la reorganización
1. **Marcador**: `ScoreSide` (centro de partido), cabecera del controlador, cabecera de la cámara → un componente `Scoreboard` con tamaños.
2. **QR de sesión**: `ConnectPanel` y `AddCamera` hacen la misma consulta y el mismo QR → un `SessionQr` con modo «controlador» / «cámara».
3. **Tabla por jugador**: `TeamStats` (centro de partido) y `BoxScore` (reporte).
4. **Vista previa del marcador**: `ScorePreview` y `OverlayPreview` (estudio).
5. **Cifras grandes**: Inicio, Centro de control y `StatTile`.
