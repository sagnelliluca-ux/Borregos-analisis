# Borregos Performance para Windows — `Release/BorregosPerformance.exe`

Un único archivo (≈13 MB). Doble clic y se abre la aplicación: sin instalador, sin servicios que iniciar,
sin terminal, sin dependencias que instalar.

## Qué hay dentro del ejecutable

| Pieza | Tecnología | Nota |
|---|---|---|
| Ventana nativa | Tauri 2 + Microsoft Edge WebView2 | El cargador de WebView2 va enlazado dentro del .exe (no hay `WebView2Loader.dll` aparte) |
| Interfaz | La app React existente, incrustada | Misma interfaz que la versión web |
| Servidor local | Rust (axum): HTTP + WebSocket | Mismo contrato de API que el servidor Node; es lo que usan los móviles/iPad por la Wi-Fi |
| Base de datos | SQLite integrado (modo WAL) | Sin instalar nada |
| Centro de control | CPU/RAM vía Win32, estado de BD, servicios, red, dispositivos, errores y registro | Solo mide cuando la página está abierta |

Solo depende de DLL que trae Windows 10/11 (kernel32, user32, ws2_32, ole32, iphlpapi…).

## Al abrirlo
1. Crea/abre `%LOCALAPPDATA%\BorregosPerformance\` (base de datos `borregos.db`, `logs\`, `brand\`, clave de sesión).
2. Migra la base de datos si hace falta.
3. Arranca el servidor local (puerto 4317; si está ocupado, otro libre) y comprueba que responde. También abre
   HTTPS en el puerto 4318 (certificado propio en `<datos>/tls`) para las cámaras de celular; ver
   [`CAMERAS-STREAMING.md`](CAMERAS-STREAMING.md).
4. Abre la ventana. En el primer arranque, **Windows Firewall** preguntará si permite la conexión:
   acepta en **redes privadas** para que el móvil y el iPad puedan conectarse.

Una segunda doble-clic no abre otra copia: enfoca la ventana existente.
Al cerrar la ventana principal se desconectan los dispositivos, se detiene el servidor y se consolida la base de datos.

## Datos
- Todo en `%LOCALAPPDATA%\BorregosPerformance\`, nunca dentro del .exe: actualizar el .exe no toca los datos.
- Copia de seguridad: copiar esa carpeta con la aplicación cerrada.
- Logo oficial sin recompilar: poner `logo.svg`/`logo.png` (y opcional `logo-on-dark.*`) en `...\BorregosPerformance\brand\`.

## Requisitos
- Windows 10 u 11 de 64 bits con **Microsoft Edge WebView2 Runtime** (incluido en Windows 11 y en Windows 10
  actualizado). Si falta, la app lo dice en español y se cierra sin tocar los datos.
- El .exe no está firmado digitalmente: la primera vez **SmartScreen** puede mostrar «Windows protegió su PC»
  → «Más información» → «Ejecutar de todas formas». Para evitarlo hay que firmarlo con un certificado de firma de código.

## Cómo se compiló
`scripts/build-windows.sh` (Linux): compila la web, exporta el diccionario de codificación y compila
`apps/desktop` para `x86_64-pc-windows-gnu` con MinGW-w64. Detalle técnico: Microsoft solo publica el cargador
estático de WebView2 para MSVC; `apps/desktop/vendor/webview2-com-sys` lo enlaza con MinGW aportando un pequeño
shim con las piezas del runtime de C++ de MSVC que necesita (`msvc_shim.c`).

## Pruebas realizadas
| Prueba | Dónde | Resultado |
|---|---|---|
| Contrato de API (64 comprobaciones: auth, roles, aislamiento, reglas de plantilla, idempotencia, suplantación, límite de intentos, revocación, WebSocket, centro de control) | .exe de Windows bajo Wine · servidor Rust nativo · servidor Node (referencia) | ✔ en los tres |
| E2E gestión (registro, temporada, equipo, 8 jugadores, dorsal duplicado, alineación) | .exe bajo Wine | ✔ |
| E2E en vivo con ordenador + iPhone + iPad (QR, código, sin conexión, deshacer, espejo, duplicados, cierre de sesión) | .exe bajo Wine | ✔ (84 ms móvil → ordenador) |
| Registrar partido → **cierre forzado (kill -9)** → reabrir → datos y sesión intactos | .exe bajo Wine | ✔ |
| Datos en `C:\users\…\AppData\Local\BorregosPerformance` | .exe bajo Wine | ✔ |
| Segunda copia no abre otro servidor | .exe bajo Wine | ✔ |
| Sin WebView2 → aviso en español y salida limpia | .exe bajo Wine (captura) | ✔ |
| Ventana: abre la interfaz, 2.ª instancia enfoca, «Abrir controlador» abre otra ventana de la app, enlaces externos bloqueados, cerrar → apagado ordenado | Mismo código con WebKitGTK (Linux) | ✔ |
| Reposo del motor (servidor + BD) | Linux nativo | 7 MB RAM, 0 % CPU, 3 hilos |
| .exe con FFmpeg embebido: arranca, sirve la interfaz nueva (Análisis de video, Videoteca), contrato de 64 comprobaciones | .exe bajo Wine | ✔ |
| Contrato de video (50 comprobaciones: subida reanudable, Range, permisos, sincronía, clips, listas, exportación MP4) | Servidor Rust nativo · Node | ✔ en ambos |
| E2E de video en navegador (subida, sincronía, búsqueda, salto exacto, reproducir todo, línea de tiempo, clip, lista, exportación, jugador, comparación, iPad) | Servidor Rust nativo · Node | ✔ en ambos |
| E2E de grabación en vivo con cámara (subida durante la grabación, acción ubicada sin sincronizar) | Servidor Rust nativo · Node | ✔ en ambos |
| Descompresión del FFmpeg embebido con el mismo decodificador que usa la app | `cargo test` | ✔ |

**No probado en un Windows real con WebView2**: el entorno de compilación no tiene Windows y Wine no incluye
WebView2. El primer arranque en un PC con Windows es la prueba que falta (ventana WebView2, cortafuegos, SmartScreen,
permiso de cámara de WebView2). El FFmpeg de Windows embebido no se ejecutó en este entorno; la exportación y la
reparación de grabaciones se probaron con el mismo código del servidor usando FFmpeg nativo de Linux.

## FFmpeg
El .exe incluye FFmpeg 9.0.2 (GPLv3, ver `THIRD-PARTY-NOTICES.md`) comprimido (28 MB). Se extrae la primera vez
que se exporta o se termina una grabación, en `%LOCALAPPDATA%\BorregosPerformance\tools`. Si `FFMPEG_PATH` está
definido, se usa ese en su lugar. Sin FFmpeg la app sigue reproduciendo, sincronizando, buscando y creando clips;
solo la exportación a MP4 queda desactivada.

## Módulo de visión
**Visión → Modelos** usa un servicio local en Python (ver [`VISION.md`](VISION.md)). Su código va dentro del
.exe. Python, PyTorch con CUDA y Ultralytics (~3 GB) se instalan con un botón, una sola vez, en
`%LOCALAPPDATA%\BorregosPerformance\vision\runtime\`; los modelos de volleyball_analytics (~460 MB) se descargan
después desde la misma pantalla. No es un programa aparte ni un instalador. Necesita Windows 10 (1803+) u 11, porque
usa su `curl.exe` y `tar.exe`, y para analizar rápido una GPU NVIDIA con controlador 560 o más.

## Lo que no existe todavía
Informes PDF/CSV y análisis avanzado de rotaciones no forman parte de la aplicación todavía.
