# Vistas previas de diseño — índice

Cada imagen tiene un número único para referirse a ella («quiero la #P02 pero con…»).

- **Cxx** = captura de la interfaz **actual** (sin cambios).
- **Pxx** = **propuesta** (prototipo separado de la app; no modifica el código hasta que la apruebes).
- **Ixx** = captura de la app **implementada** tras la aprobación; **Vxx** = comparación lado a lado (aprobado vs implementado).

## Interfaz actual

| # | Pantalla | Archivo |
|---|---|---|
| **C01** | Inicio | [`current/C01-dashboard-current.png`](current/C01-dashboard-current.png) |
| **C02** | Partidos | [`current/C02-matches-current.png`](current/C02-matches-current.png) |
| **C03** | Centro de partido · en vivo | [`current/C03-match-centre-live-current.png`](current/C03-match-centre-live-current.png) |
| **C04** | Centro de partido · preparación de set | [`current/C04-match-centre-set-preparation-current.png`](current/C04-match-centre-set-preparation-current.png) |
| **C05** | Centro de partido · terminado | [`current/C05-match-centre-finished-current.png`](current/C05-match-centre-finished-current.png) |
| **C06** | Reporte P-2/P-3 | [`current/C06-report-current.png`](current/C06-report-current.png) |
| **C07** | Equipos | [`current/C07-teams-current.png`](current/C07-teams-current.png) |
| **C08** | Detalle de equipo · Plantilla | [`current/C08-team-detail-roster-current.png`](current/C08-team-detail-roster-current.png) |
| **C09** | Detalle de equipo · Alineación inicial | [`current/C09-team-detail-lineup-current.png`](current/C09-team-detail-lineup-current.png) |
| **C10** | Jugadores | [`current/C10-players-current.png`](current/C10-players-current.png) |
| **C11** | Detalle de jugador | [`current/C11-player-detail-current.png`](current/C11-player-detail-current.png) |
| **C12** | Análisis de video · Resultados | [`current/C12-analysis-results-current.png`](current/C12-analysis-results-current.png) |
| **C13** | Análisis de video · Tendencias | [`current/C13-analysis-tendencies-current.png`](current/C13-analysis-tendencies-current.png) |
| **C14** | Videoteca | [`current/C14-video-library-current.png`](current/C14-video-library-current.png) |
| **C15** | Ajustes | [`current/C15-settings-current.png`](current/C15-settings-current.png) |
| **C16** | Centro de control | [`current/C16-system-current.png`](current/C16-system-current.png) |
| **C17** | Unirse con código (celular) | [`current/C17-join-current-phone.png`](current/C17-join-current-phone.png) |
| **C18** | Cámara del celular | [`current/C18-camera-current-phone.png`](current/C18-camera-current-phone.png) |
| **C19** | Controlador de scouting (iPad) | [`current/C19-scout-controller-current-ipad.png`](current/C19-scout-controller-current-ipad.png) |
| **C20** | Controlador de scouting (celular) | [`current/C20-scout-controller-current-phone.png`](current/C20-scout-controller-current-phone.png) |
| **C21** | Centro de partido (iPad) | [`current/C21-match-centre-live-current-ipad.png`](current/C21-match-centre-live-current-ipad.png) |
| **C22** | Centro de partido (celular) | [`current/C22-match-centre-live-current-phone.png`](current/C22-match-centre-live-current-phone.png) |
| **C23** | Controlador · preparación de set (celular) | [`current/C23-scout-set-preparation-current-phone.png`](current/C23-scout-set-preparation-current-phone.png) |
| **C24** | Inicio (iPad) | [`current/C24-dashboard-current-ipad.png`](current/C24-dashboard-current-ipad.png) |
| **C25** | Inicio (celular) | [`current/C25-dashboard-current-phone.png`](current/C25-dashboard-current-phone.png) |
| **C26** | Acceso | [`current/C26-login-current.png`](current/C26-login-current.png) |
| **C27** | Análisis de video (iPad) | [`current/C27-analysis-results-current-ipad.png`](current/C27-analysis-results-current-ipad.png) |

## Propuestas

| # | Pantalla | Opción | Archivo | Estado |
|---|---|---|---|---|
| **P01** | Centro de partido | A · «Cabina»: video + rotación/rallies arriba, estadísticas a todo el ancho | [`proposals/P01-match-centre-layout-a.png`](proposals/P01-match-centre-layout-a.png) | Descartada |
| **P02** | Centro de partido | B · «Pestañas»: En vivo · Estadísticas · Video y transmisión · Dispositivos · Avisos | [`proposals/P02-match-centre-layout-b.png`](proposals/P02-match-centre-layout-b.png) | Descartada |
| **P03** | Centro de partido | C · Espacio de trabajo + panel lateral plegable | [`proposals/P03-match-centre-layout-c.png`](proposals/P03-match-centre-layout-c.png) | **Aprobada e implementada** |
| **P04** | Centro de partido | C en iPad (1180 px): panel al lado de la cámara | [`proposals/P04-match-centre-c-ipad.png`](proposals/P04-match-centre-c-ipad.png) | **Aprobada e implementada** |
| **P05** | Centro de partido | C en celular (390 px): barra fija Rallies · Video · Estadísticas · Más | [`proposals/P05-match-centre-c-phone.png`](proposals/P05-match-centre-c-phone.png) | **Aprobada e implementada** |
| **P06** | Centro de partido | C entre sets: constructor en el área principal, «Preparar set» en el panel | [`proposals/P06-match-centre-c-set-preparation.png`](proposals/P06-match-centre-c-set-preparation.png) | **Aprobada e implementada** |
| **P07** | Centro de partido | C sin video + un solo QR en «Dispositivos» | [`proposals/P07-match-centre-c-no-video-devices.png`](proposals/P07-match-centre-c-no-video-devices.png) | **Aprobada e implementada** |

Fuente de los prototipos: [`prototypes/match-centre.html`](prototypes/match-centre.html) (`?opt=A|B|C|D|E|F|G`). Son páginas
aparte con el CSS de la app copiado; no tocan el código de producción.

## Implementado (capturas de la app real)

| # | Pantalla | Archivo | Compara con |
|---|---|---|---|
| **I03** | Centro de partido · computadora, en vivo | [`implemented/I03-match-centre-desktop-live.png`](implemented/I03-match-centre-desktop-live.png) | P03 |
| **I04** | Centro de partido · iPad, en vivo | [`implemented/I04-match-centre-ipad-live.png`](implemented/I04-match-centre-ipad-live.png) | P04 |
| **I05** | Centro de partido · celular (Rallies, Video, Estadísticas, Más) | [`implemented/I05-match-centre-phone-live.png`](implemented/I05-match-centre-phone-live.png) y `I05-…-video/stats/more` | P05 |
| **I06** | Centro de partido · entre sets | [`implemented/I06-match-centre-desktop-set-preparation.png`](implemented/I06-match-centre-desktop-set-preparation.png) | P06 |
| **I07** | Centro de partido · sin video + Dispositivos | [`implemented/I07-match-centre-desktop-no-video-devices.png`](implemented/I07-match-centre-desktop-no-video-devices.png) | P07 |
| **I08** | Centro de partido · partido terminado | [`implemented/I08-match-centre-desktop-finished.png`](implemented/I08-match-centre-desktop-finished.png) | — |
| **I09** | Centro de partido · panel lateral plegado | [`implemented/I09-match-centre-desktop-folded.png`](implemented/I09-match-centre-desktop-folded.png) | — |
| **I10** | Centro de partido · iPad entre sets | [`implemented/I10-match-centre-ipad-set-preparation.png`](implemented/I10-match-centre-ipad-set-preparation.png) | P06 |
| **I11** | Centro de partido · celular entre sets | [`implemented/I11-match-centre-phone-set-preparation.png`](implemented/I11-match-centre-phone-set-preparation.png) | P06 |
| **I12** | Controlador · iPad | [`implemented/I12-controller-ipad.png`](implemented/I12-controller-ipad.png) | C19 (antes) |
| **I13** | Controlador · celular | [`implemented/I13-controller-phone.png`](implemented/I13-controller-phone.png) | C20 (antes) |
| **I14** | Análisis de video | [`implemented/I14-analysis.png`](implemented/I14-analysis.png) | C12 (antes) |
| **I15** | Análisis de video · iPad | [`implemented/I15-analysis-ipad.png`](implemented/I15-analysis-ipad.png) | C27 (antes) |
| **I16** | Inicio | [`implemented/I16-dashboard.png`](implemented/I16-dashboard.png) | C01 (antes) |
| **I17** | Inicio · celular | [`implemented/I17-dashboard-phone.png`](implemented/I17-dashboard-phone.png) | C25 (antes) |
| **I18** | Partidos | [`implemented/I18-matches.png`](implemented/I18-matches.png) | C02 (antes) |
| **I19** | Equipos | [`implemented/I19-teams.png`](implemented/I19-teams.png) | C07 (antes) |
| **I20** | Detalle de equipo · plantilla | [`implemented/I20-team-detail-roster.png`](implemented/I20-team-detail-roster.png) | C08 (antes) |
| **I21** | Jugadores | [`implemented/I21-players.png`](implemented/I21-players.png) | C10 (antes) |
| **I22** | Videoteca | [`implemented/I22-video-library.png`](implemented/I22-video-library.png) | C14 (antes) |
| **I23** | Ajustes | [`implemented/I23-settings.png`](implemented/I23-settings.png) | C15 (antes) |
| **I24** | Centro de control | [`implemented/I24-system.png`](implemented/I24-system.png) | C16 (antes) |

## Comparaciones (izquierda: aprobado o antes · derecha: implementado)

| # | Archivo |
|---|---|
| **V03** | [`compare/V03-match-centre-desktop.png`](compare/V03-match-centre-desktop.png) |
| **V04** | [`compare/V04-match-centre-ipad.png`](compare/V04-match-centre-ipad.png) |
| **V05** | [`compare/V05-match-centre-phone.png`](compare/V05-match-centre-phone.png) |
| **V06** | [`compare/V06-match-centre-set-preparation.png`](compare/V06-match-centre-set-preparation.png) |
| **V07** | [`compare/V07-match-centre-no-video.png`](compare/V07-match-centre-no-video.png) |
| **V12** | [`compare/V12-controller-ipad.png`](compare/V12-controller-ipad.png) (antes C19 → después I12) |
| **V13** | [`compare/V13-controller-phone.png`](compare/V13-controller-phone.png) (antes C20 → después I13) |
| **V14** | [`compare/V14-analysis.png`](compare/V14-analysis.png) (antes C12 → después I14) |
| **V15** | [`compare/V15-analysis-ipad.png`](compare/V15-analysis-ipad.png) (antes C27 → después I15) |
| **V16** | [`compare/V16-dashboard.png`](compare/V16-dashboard.png) (antes C01 → después I16) |
| **V17** | [`compare/V17-dashboard-phone.png`](compare/V17-dashboard-phone.png) (antes C25 → después I17) |
| **V18** | [`compare/V18-matches.png`](compare/V18-matches.png) (antes C02 → después I18) |
| **V19** | [`compare/V19-teams.png`](compare/V19-teams.png) (antes C07 → después I19) |
| **V20** | [`compare/V20-team-detail-roster.png`](compare/V20-team-detail-roster.png) (antes C08 → después I20) |
| **V21** | [`compare/V21-players.png`](compare/V21-players.png) (antes C10 → después I21) |
| **V22** | [`compare/V22-video-library.png`](compare/V22-video-library.png) (antes C14 → después I22) |
| **V23** | [`compare/V23-settings.png`](compare/V23-settings.png) (antes C15 → después I23) |
| **V24** | [`compare/V24-system.png`](compare/V24-system.png) (antes C16 → después I24) |
