# Cámaras inalámbricas (celulares) y transmisión en vivo

Con **una computadora y dos celulares** se puede grabar, analizar y transmitir el partido:

| Dispositivo | Qué hace | Cómo se conecta |
|---|---|---|
| Computadora (app Borregos Performance) | Centro de partido: vista previa de las cámaras, grabación, transmisión con marcador | — |
| Celular 1 · **cámara** | Graba la cancha (en tripié, horizontal) | QR de cámara (https) |
| Celular 2 · **controlador** | Scouting en vivo, como siempre | QR de controlador (http) |

No hay que instalar nada en los celulares: son páginas web. Todos deben estar en la **misma red Wi-Fi**
que la computadora (sirve el hotspot del celular, un router portátil o la Wi-Fi del gimnasio).

## Todo es opcional: se elige al preparar cada set

Al preparar cada set, en el panel lateral **Preparar set** del Centro de partido, paso 2 **Video del partido (opcional)**:

- **Sin video**: solo scouting (opción por defecto).
- **Celular**: cámara inalámbrica por Wi-Fi (QR), descrita abajo.
- **Cámara del computador**: webcam, cámara USB o cámara profesional con una **capturadora HDMI → USB**
  conectada al computador. Se activa en el panel *Cámara*, se elige el dispositivo y la
  calidad (720p/1080p) y graba para el análisis igual que el celular.
- **Transmitir en vivo**: interruptor aparte (necesita una de las dos cámaras). Apagado, el video solo se graba.

Al elegir **Celular**, el QR de cámara aparece de inmediato debajo, así se conecta el celular antes de confirmar el set.
La elección viaja con el inicio del set a todos los dispositivos y el siguiente set la propone igual. Si
durante el set falla una cámara, en el panel *Cámara* se puede cambiar de fuente (Celular · Computador · Sin video) o
pulsar **Transmitir…** desde ese computador sin esperar al próximo set. Sin video, el panel queda reducido a una
línea con **+ Agregar cámara**.

## Paso a paso (celular)

1. En la computadora abre el partido → **Centro de partido** → panel lateral **Dispositivos** →
   **Cámara (video)**. Aparece el QR de cámara (entre sets también aparece en *Preparar set → Video del partido →
   Celular*). En pantalla hay un solo QR a la vez: arriba eliges si el dispositivo será controlador o cámara.
2. Con el celular que va a grabar, escanea ese QR con la cámara del teléfono.
3. La primera vez el navegador avisa **«La conexión no es privada»**. Es el certificado propio de tu
   computadora (los celulares solo permiten usar la cámara en páginas seguras y una red local no tiene
   certificado público). Acepta una sola vez:
   - iPhone (Safari): *Mostrar detalles* → *visitar este sitio web* → *Visitar sitio web*.
   - Android (Chrome): *Configuración avanzada* → *Continuar a … (no seguro)*.
4. Toca **Activar cámara** y permite cámara y micrófono. En menos de un segundo la computadora muestra la
   vista previa en vivo.
5. **Grabar**: desde el celular (botón rojo) o desde la computadora (**● Grabar** bajo la vista previa). La
   grabación se sube mientras se graba y queda **sincronizada automáticamente con el scouting** (cada acción
   abre el video en su momento), igual que con la cámara de la computadora.
6. El celular controlador se conecta con **Dispositivos → Controlador (scouting)**.

Se pueden conectar varias cámaras (por ejemplo, una detrás de la cancha y otra lateral). Al transmitir se
elige cuál va **al aire** (un celular o la cámara del computador); todas pueden grabar a la vez.

## Retraso (delay)

- **Vista previa en la computadora**: WebRTC directo celular → computadora por la Wi-Fi, sin pasar por
  internet. Típicamente **0,1–0,3 s**. El panel muestra el retraso estimado y los fps.
- **Grabación**: no importa el retraso; el inicio de cada grabación se fija con el reloj del servidor, así
  que las acciones quedan en su segundo exacto.
- **Transmisión**: el celular envía bloques de 0,5 s y la computadora codifica con `zerolatency`; nuestra
  parte añade ~1–2 s. El resto lo pone la plataforma (YouTube 2–20 s según el modo de latencia elegido en
  YouTube Studio; Facebook ~5–10 s). Para lo mínimo, en YouTube elige «Latencia ultrabaja».

## Transmitir a Facebook, YouTube, Instagram, TikTok, Twitch…

Con **Transmitir en vivo** activado al preparar el set (o el botón **Transmitir…** bajo el video):

1. **+ YouTube / Facebook / Instagram / TikTok / Twitch / Otro (RTMP)** y pega la **clave de
   transmisión** (y la URL del servidor cuando la plataforma la da):
   - **YouTube**: YouTube Studio → *Crear* → *Emitir en directo* → «Clave de transmisión». La URL ya viene
     puesta. La primera vez YouTube puede tardar hasta 24 h en habilitar los directos del canal.
   - **Facebook**: *Video en vivo* (Live Producer) → *Software de transmisión* → «Clave». URL ya puesta (RTMPS).
   - **Instagram**: desde instagram.com en la computadora → *Crear* → *En vivo* → copia «URL de
     transmisión» y «Clave». Usa formato **vertical**.
   - **TikTok**: *LIVE Studio / Centro LIVE* → «URL del servidor» y «Clave» (solo cuentas que TikTok
     habilita para transmitir con software). Formato **vertical**.
   - **Twitch**: Panel de creador → Configuración → Transmisión → «Clave de transmisión principal».
   - **Otro**: cualquier servicio RTMP/RTMPS (Kick, Vimeo, Restream, un servidor propio…).
2. Formato **Horizontal 16:9** (YouTube, Facebook, Twitch) o **Vertical 9:16** (Instagram, TikTok; recorta
   el centro de la imagen). Calidad **720p** (3,5 Mb/s, recomendado) o **1080p** (6 Mb/s).
3. **Marcador en la transmisión**: mostrar u ocultar, esquina, sets ganados, quién saca y un título
   (p. ej. «Conferencia Nacional · Jornada 4»). La vista previa muestra exactamente cómo se verá; se puede
   cambiar durante la transmisión y se actualiza en menos de medio segundo con cada punto.
4. **Iniciar transmisión**. La cámara empieza una parte nueva de grabación que además sale en vivo
   (la grabación sigue guardándose para el análisis). **Terminar transmisión** la corta sin dejar de grabar.

Se puede transmitir a **varias plataformas a la vez** (hasta 4): si una falla, las demás siguen y el panel
la marca. Cada destino necesita ~4 Mb/s de **subida** a 720p (el internet de la computadora; el del celular
cámara no se usa para la transmisión). Si la subida no alcanza, aparece «Conexión lenta»: baja a 720p o
quita un destino.

Las claves de transmisión se guardan solo en esa computadora y solo viajan a su propio servidor local
para enviar el video; los demás dispositivos nunca las ven.

## Cómo funciona por dentro

```
Celular cámara ──WebRTC (Wi-Fi, ~0,2 s)──────────────────────────▶ vista previa en la computadora
      │
      └─ MediaRecorder, bloques de 0,5 s ──HTTPS──▶ servidor local ─┬─▶ archivo del partido (análisis)
                                                                     └─▶ FFmpeg ─ marcador (PNG en vivo)
                                                                              └─ H.264/AAC ─RTMP(S)─▶ YouTube, Facebook…
```

- El servidor de la app (el mismo `.exe`) escucha también en **HTTPS** (puerto 4318 en la app de Windows,
  4443 en el servidor Node) con un certificado propio creado al primer inicio en `<datos>/tls`.
- La señalización WebRTC (oferta/respuesta/ICE) viaja por el WebSocket del partido; el video va directo.
- El marcador lo dibuja el navegador (mismo diseño que la app) y se envía a FFmpeg dos veces por segundo.
- FFmpeg viene incluido en el `.exe` de Windows (libx264, RTMP/RTMPS).

## OBS Studio (opcional)

Quien ya use OBS (escenas, repeticiones, varios ángulos) puede usar **solo el marcador**: en el panel,
*¿Prefieres OBS Studio?* → copia el enlace → en OBS *Fuentes → + → Navegador*, ancho 1920 y alto 1080. Fondo
transparente y actualización al instante, con las mismas opciones de marcador.

## Problemas frecuentes

- **El celular no abre el QR de cámara**: no está en la misma Wi-Fi, o el Firewall de Windows bloqueó la app.
  La primera vez que se abre Borregos Performance, Windows pregunta si permite el acceso a redes: marca
  *Redes privadas* (y públicas si la Wi-Fi del gimnasio es pública).
- **«Permiso de cámara denegado»**: en el celular, Ajustes del navegador → la dirección de la computadora →
  Cámara: Permitir.
- **Sin vista previa pero sí graba**: algunas redes de invitados aíslan los dispositivos entre sí (bloquean
  la conexión directa). La grabación y la transmisión siguen funcionando; para la vista previa usa un hotspot
  o un router propio.
- **El celular se apaga la pantalla**: la página mantiene la pantalla encendida mientras la cámara está
  activa; conéctalo al cargador en partidos largos.
- **«Ningún destino aceptó la transmisión»**: clave o URL incorrecta, o el directo no está habilitado en la
  cuenta (YouTube la primera vez, TikTok según requisitos).
