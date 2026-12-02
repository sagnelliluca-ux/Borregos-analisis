# Scouting en vivo multidispositivo

## Cómo se usa en el partido

1. **Ordenador** → *Matches* → *New match* → se abre la pantalla en vivo.
2. Pulsa **Conectar dispositivos**: aparece un **QR** y un **código de 6 cifras** (válido 24 h).
3. **Móvil / iPad**: escanea el QR con la cámara (entra directamente) o abre `http://<IP-del-ordenador>:4000/join`
   y teclea el código en el teclado numérico grande. No hace falta cuenta.
4. Antes de cada set, cualquier dispositivo abre **Alineación inicial** (ver `docs/ROTATION.md`): colocador →
   posición rotacional inicial del colocador → el opuesto se coloca solo en su diagonal → diagonal de receptores
   → receptores, centrales y líberos, con la pista y las tres diagonales a la vista. Después «¿Quién saca
   primero?» y **Confirmar e iniciar set**. Se parte de la alineación guardada del equipo, si existe.
5. Registro: **Jugador → Acción → Valoración**. **Tocar la valoración guarda la acción** (no hay botón
   «Registrar»): actualiza marcador, rally, rotación y estadísticas y se sincroniza con los demás dispositivos.
   En el saque el **sacador lo identifica el sistema** (P1 del equipo que saca): se valora y después se
   **dibuja la flecha**, que se guarda al soltar el dedo («Guardar sin dirección» para omitirla). En iPad y en
   iPhone jugador, acción y valoraciones caben en pantalla sin hacer scroll. «Deshacer» (abajo, siempre visible) anula la última acción del dispositivo.
6. El ordenador muestra marcador, sacador actual, rotación de ambos equipos, líbero, estadísticas por jugador y
   equipo y el feed de rallies, con **Corregir** y **Anular** por acción. *Cerrar sesión compartida* desconecta
   todos los móviles.

Ajustes del controlador (⚙): cambio automático de equipo; dibujar la dirección del saque; qué detalles pedir
(zona de origen, zona de destino, tipo, bloqueadores), que aparecen encima de las valoraciones. La rotación y
el sacador los calcula el motor de reglas a partir de la alineación y de los rallies.

## Cambio automático de equipo (un solo dispositivo para ambos equipos)
Activado por defecto (Ajustes del controlador → «Cambio automático de equipo»). El controlador deduce la siguiente
acción de los eventos ya registrados (`expectedNext` en `packages/domain/src/flow.ts`), así que todos los
dispositivos coinciden y «Deshacer» devuelve el flujo al paso anterior:
- Saque del equipo que tiene el saque (solo SAQUE disponible).
- Saque normal → el otro equipo, solo RECEPCIÓN: tras saque positivo solo Positiva/Negativa; tras saque
  «permite organizar» Perfecta/Positiva/Negativa (nunca Error).
- **Ace** → el otro equipo, RECEPCIÓN con «Error» fijo: solo se elige el jugador; el punto se cuenta una vez.
- **Error de saque** → punto al rival y queda listo el saque del rival.
- Rally: recepción/defensa → colocación/ataque del mismo equipo → ataque → bloqueo/defensa del otro; ataque
  bloqueado → «Bloqueo punto» del otro equipo (espejo). Al terminar el rally saca quien ganó el punto.
- Tocar el otro equipo en la barra superior sale de la secuencia (todas las acciones); «Volver a …» la recupera.
  «Omitir» salta el complemento del ace/bloqueo. Si cada dispositivo registra un solo equipo, desactiva la opción.

## Arquitectura

```
Móvil/iPad/PC ── record() ──► IndexedDB (outbox) ──► POST /api/live/:id/ops ──► match_ops (PostgreSQL)
      ▲                                              ◄── acks {id, serverSeq}          │ trigger NOTIFY
      └──────────── WebSocket /api/live/:id/ws ◄──────── LiveHub (LISTEN match_ops) ◄──┘
```

- **Evento**: id UUID (del dispositivo), matchId, deviceId, deviceSeq, createdAt, serverSeq, payload
  (`set.start`, `action` {side, playerId, skill, evaluation, extras}, `point`, `substitution`, `void`, `amend`).
  El rally al que pertenece una acción se deriva al reproducir el log (`rallyId` en el estado).
- **Sin duplicados**: inserción idempotente (`ON CONFLICT DO NOTHING` sobre id y sobre deviceId+deviceSeq).
  Reenviar un evento devuelve el mismo `serverSeq`.
- **Confirmación de recepción**: cada lote devuelve `acks`; hasta entonces el evento queda «pendiente» en
  IndexedDB y se reintenta con backoff exponencial.
- **Estados visibles**: Conectado · Sincronizando · Pendiente (n) · Sin conexión (n pendientes) · Acceso cerrado.
- **Tiempo real sin huecos**: el trigger anuncia el `server_seq` exacto de cada fila confirmada; al reconectar,
  el cliente pide lo posterior a su último `serverSeq` más los últimos 30 s.
- **Marcador siempre coherente**: nadie escribe el marcador; todos los dispositivos ejecutan el mismo
  reductor (`packages/domain/src/match.ts`) sobre el mismo log.
- **Dos dispositivos, la misma jugada**: ace + error de recepción o ataque bloqueado + punto de bloqueo
  («espejo») se unen en un solo rally y un solo punto. Si dos dispositivos registran exactamente la misma
  acción en pocos segundos se guardan ambas y se marca un **aviso de posible duplicado** en el ordenador
  (no se borra nada automáticamente).
- **Seguridad**: el token de dispositivo vale solo para ese partido y deja de valer al cerrar la sesión o
  quitar el dispositivo. El QR lleva un secreto largo; el código tecleado tiene límite de intentos por IP.

## Por qué no Supabase / Next.js

Se recomendaban como opción. Se mantuvo la arquitectura ya construida (Fastify + PostgreSQL + React) porque
cubre lo mismo — PostgreSQL `LISTEN/NOTIFY` hace de canal realtime y WebSocket lo distribuye — y además
**funciona sin internet en el pabellón**: un ordenador ejecuta el servidor y los móviles se conectan por la
Wi-Fi local. Con un servicio en la nube, una caída de internet en el pabellón detendría la sincronización.

## Limitaciones conocidas
- Si el móvil está sin conexión, puede seguir registrando y los datos no se pierden, pero **recargar la página
  sin conexión** no funcionará hasta añadir un service worker (fase 6).
- En `http://` por IP local los navegadores no permiten algunas APIs (p. ej. cámara dentro de la web); por eso
  el QR se escanea con la cámara del sistema, que abre el enlace.
- Las pantallas en vivo están en español; el resto de la app sigue en inglés (pendiente: i18n completo).
- Las proyecciones a tablas (`rallies`, `actions`) para análisis históricos llegan en la fase 3; hoy las
  estadísticas se calculan en vivo desde el log.

## Reporte del partido (formato P-2)

Al terminar el partido, el centro de partido muestra **«Ver e imprimir reporte»** (también en *Partidos →
Reporte* y, durante el partido, como reporte provisional). Es una hoja A4 con la estructura del acta oficial:
encabezado con los logos de la Conferencia Nacional y de Borregos MTY (`apps/web/public/report/`), datos y
duración del partido, marcador por set con duración, alineación por set de cada jugador (posición inicial en
negro, sustituto en blanco con el número del jugador al que reemplazó, L = líbero), puntos por set,
rendimiento por fundamento (ataque, bloqueo, saque con intentos y los 3 mejores), errores del rival, total y
mejores anotadores. Se calcula con `buildMatchReport` (`packages/domain/src/report.ts`) a partir del mismo
registro de eventos que el marcador, así que los totales siempre coinciden. Un error de recepción registrado
solo cuenta como ace del sacador y un ataque bloqueado como punto de bloqueo (criterio FIVB).
«Imprimir / Guardar PDF» lo imprime en A4.

El reporte tiene dos hojas: **P-2** (resultado) y **P-3 Estadísticas por jugador**, con S1–S5 (posición
inicial por set, * = entró de cambio o como líbero), Puntos (Tot, BP, Ratio), Saque (Tot, Err, Ace, Ef%),
Recepción (Tot, Err, Pos%, Perf%), Ataque (Tot, Err, Blq, Pto, Pto%, Ef%), Bloqueo (Pts, Toq+) y Otros
(Def, Asist), más la **tendencia de saque y remate** de cada equipo (flechas y % por zona de caída). Arriba se
elige **Partido**, **Set 1…N** o **Todo** (partido y cada set, una hoja tras otra). Fórmulas en la leyenda de
la hoja.

## Direcciones de saque y remate

Antes de cada set, en la pantalla de alineación, se elige si el controlador pide la **dirección del saque**
y/o la **dirección del remate**. La opción viaja en el evento de inicio de set, así que todos los
dispositivos la siguen. Desactivada, la valoración guarda al instante sin pedir flecha. Las tendencias se
ven en **Análisis → Tendencias** (saque o remate, por equipo, con los filtros de jugador, rotación,
valoración…) y en el reporte.
