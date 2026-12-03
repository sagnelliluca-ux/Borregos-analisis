# Estructura actual de la interfaz (auditoría, sin cambios de código)

Fecha: 3 dic 2026 · Versión auditada: `main` @ `88ce036` (= rama `version-final-v1.0`).
Capturas reales en [`design-previews/current/`](design-previews/current/) (índice numerado en
[`design-previews/INDEX.md`](design-previews/INDEX.md)). Escritorio 1440×900, iPad 1180×820, celular 390×844.

## 1. Navegación general

| Elemento | Ubicación | Contenido |
|---|---|---|
| Barra lateral (248 px) | izquierda, fija | Logo + «Borregos Performance · Voleibol»; 8 entradas: Inicio, Partidos, Equipos, Jugadores, Análisis de video, Videoteca, Centro de control, Ajustes; tarjeta de usuario abajo |
| Barra superior | arriba | Selector de **Temporada** (izq.), tema claro/oscuro/auto y «Salir» (der.) |
| Pantallas sin barra lateral | — | Controlador de scouting `/scout/:id`, Video del dispositivo, Unirse `/join`, Cámara `/camera`, Marcador OBS `/overlay`, Reporte imprimible `/matches/:id/report`, Acceso |

En celular la barra lateral se convierte en menú superior (no hay barra inferior de pestañas).

## 2. Inventario de pantallas

| # | Pantalla | Ruta | Contenido actual (de arriba abajo) | Captura |
|---|---|---|---|---|
| 1 | Acceso | `/` sin sesión | Panel azul de marca (izq.) + formulario (der.); «Configurar un nuevo espacio» | C26 |
| 2 | **Inicio** | `/` | Saludo + botón «Partidos»; tarjetas «En vivo» por partido abierto; «Balance de temporada» (grande) + 4 cifras (Equipos, Jugadores, Partidos, Analizados); «Resultados recientes» + «Próximos partidos»; «Equipos» | C01, C24, C25 |
| 3 | **Partidos** | `/matches` | Título + «Unirse con código» + «Nuevo partido»; tabla: Fecha, Partido, Competición, Estado, Eventos, [Reporte] [Abrir] | C02 |
| 4 | **Centro de partido · en vivo** | `/matches/:id/live` | Encabezado (título, competición; Reporte del partido, Abrir controlador; Conectado, Video) → **marcador grande** → **Cámaras y transmisión** (fuente, QR de cámara, vista previa, transmisión) → 3 columnas: [Dispositivos (QR) · Rotación y saque (sacador + 2 rotaciones) · Cambio · Avisos] [Estadísticas: pestañas Partido/Set n · Evolución del marcador · Comparativa · tabla por jugador MTY · tabla AGU · Fórmulas] [Rallies] | C03, C21, C22 |
| 5 | Centro de partido · preparación de set | ídem, entre sets | Igual que 4 pero con el panel **Alineación inicial** (constructor 5-1, video del partido, direcciones, quién saca, confirmar) entre el marcador y las cámaras | C04 |
| 6 | Centro de partido · terminado | ídem | Aviso «Partido terminado» + Reporte; resto igual | C05 |
| 7 | Reporte P-2/P-3 | `/matches/:id/report` | Barra: volver, Partido/Set n/Todo, Imprimir; hoja A4 P-2 (resultado) + hoja P-3 (estadísticas por jugador, tendencias) | C06 |
| 8 | **Controlador de scouting** | `/scout/:id` | Barra: estado, marcador, MTY/AGU, video, ajustes → banner «Ahora: …» → sacador + rotación → 3 columnas (iPad) o 1 paso por pantalla (celular): Jugador → Acción → Resultado (→ flecha) → barra inferior Deshacer / +Punto MTY / +Punto AGU | C19, C20 |
| 9 | Controlador · preparación de set | ídem | Mismo constructor de alineación + video + direcciones + quién saca | C23 |
| 10 | **Equipos** | `/teams` | Lista de equipos + «Nuevo equipo» | C07 |
| 11 | Detalle de equipo | `/teams/:id` | Encabezado (escudo, nombre, Editar, Archivar) → pestañas Plantilla · Alineación inicial → tabla de plantilla con Editar/Desactivar/Quitar por fila | C08, C09 |
| 12 | **Jugadores** | `/players` | Buscador + tabla + «Nuevo jugador» | C10 |
| 13 | Detalle de jugador | `/players/:id` | Datos, cifras, Trayectoria (equipos), Notas, sección de video del jugador | C11 |
| 14 | **Análisis de video** | `/analysis` | Col. izq.: **Búsqueda** (colecciones rápidas, partidos, equipo, jugadores, fundamento, evaluación, set, rotación, zonas…) · Col. der.: selector de video, Videoteca, Presentación → **reproductor** → controles de lista (Anterior, Reproducir todo, Siguiente, Pausa, Velocidad, Repetir, Márgenes) → pestañas Resultados · Tendencias · Clips · Listas · Sincronización · Comparar | C12, C13, C27 |
| 15 | Videoteca | `/videos` | Tabla de videos + «Añadir video» + Exportaciones | C14 |
| 16 | Ajustes | `/settings` | Organización/logo, Temporadas, Miembros | C15 |
| 17 | Centro de control | `/system` | 4 cifras (CPU, RAM, dispositivos, errores) → gráficas CPU/RAM → Servicios · Base de datos · Red y video → Dispositivos conectados → Errores · Registro de actividad | C16 |
| 18 | Unirse con código | `/join` (celular) | Teclado numérico de 6 cifras | C17 |
| 19 | Cámara del celular | `/camera` (https) | Pantalla completa: estado, marcador, REC/EN VIVO; abajo lente, botón de grabar, subida | C18 |
| 20 | Marcador para OBS | `/overlay` | Lienzo transparente con el marcador | — |

## 3. Problemas de organización detectados

**Centro de partido (pantalla más cargada)**
1. **Dos QR a la vez**: «Dispositivos» (controladores) y «Cámaras y transmisión» (cámara). Confunde cuál escanear.
2. Las **estadísticas quedan en la columna central estrecha**: las tablas por jugador se cortan (solo se ven
   las columnas de Saque) y la Comparativa corta los valores («100», «86» recortados).
3. **«Rotación y saque»** en la columna izquierda angosta: el nombre del sacador se trunca («17 Luc…»).
4. Las acciones del partido están **repartidas en dos filas** (Reporte/Controlador a la izquierda; Conectado/Video a la
   derecha) y lejos del marcador.
5. **Avisos** repetidos ocupan mucho alto (el mismo aviso 4 veces).
6. Durante el set, lo más consultado (marcador, sacador, rotación, último rally) no está junto; hay que desplazarse.
7. La **preparación del set** (alineación + video + direcciones + saque) empuja todo hacia abajo (≈ 1 pantalla y media).

**Controlador de scouting**
8. En **celular** el selector MTY/AGU se sale de la pantalla (AGU cortado).
9. En celular el sacador y la rotación ocupan ~25 % del alto antes de los botones.

**Análisis de video**
10. El reproductor ocupa la mitad superior **aunque no haya video**; los resultados quedan bajo el pliegue.
11. Las pestañas no caben («Comparar» cortado) y la columna de búsqueda es muy larga.

**Inicio**
12. Partidos que nunca se «cerraron» aparecen como **En vivo** (aunque terminaron 3-1); el balance de temporada queda vacío y grande.
13. Botón «Partidos» duplica la barra lateral.

**Navegación**
14. 8 entradas al mismo nivel: **Análisis de video** y **Videoteca** son la misma área; **Centro de control** y **Ajustes** son de administración.
15. Desde «Partidos» no se ve el marcador ni el estado de cada partido de un vistazo.

**General**
16. Encabezados de página construidos distinto en cada pantalla (títulos grandes, «eyebrow», botones en posiciones distintas).
17. Tablas con acciones de texto repetidas por fila (Editar · Desactivar · Quitar) que ocupan ancho.

## 4. Orden recomendado para reorganizar

1. **Centro de partido** (problemas 1–7): es donde se trabaja durante el partido y concentra la mayoría de los problemas.
2. **Controlador de scouting** en iPad y celular (8–9): velocidad de registro.
3. **Análisis de video** (10–11).
4. **Navegación general + Inicio** (12–14).
5. Partidos, Equipos y Jugadores (15–17).
6. Videoteca, Ajustes, Centro de control, Reporte (bajo impacto).
