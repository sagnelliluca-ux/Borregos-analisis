# Visión → Acciones (fase 1 de VolleyVision)

> **Histórico.** Describe una fase anterior al cambio al stack de volleyball_analytics (diciembre de 2026). Tobio, la familia «Detección», VolleyVision, los prototipos de pose y el entrenamiento dentro de la app ya no existen; lo vigente está en [`VISION.md`](VISION.md).

La auditoría previa está en `docs/VOLLEYVISION-AUDIT.md`. Esta fase agrega:
- los motores que nombran acciones;
- los ejemplos por acción y la validación en tus propios videos;
- la familia de modelos «Acciones» y su entrenamiento;
- la cadena de acciones de cada video, con su cola de pendientes.

**Nada de esto escribe en el partido.** Aceptar la cadena como operaciones del partido llegará con equipos y jugadores
(fase 2) y con resultados (fase 3), con las condiciones que pediste:
- aceptar una por una, o por lote con un umbral apagado por defecto;
- deshacer el lote entero;
- copia del estado del partido antes de aceptar.

## Dónde está cada cosa en la app

| Pantalla | Qué hay |
|---|---|
| Visión → Entrenamiento → **Acciones** | Fichas de los motores (licencia, fuente, SHA-256, métricas del autor y en tus videos) · tus versiones de Acciones · conteo de ejemplos por acción · lista de ejemplos · «Evaluar motores en mis videos» |
| Visión → Entrenamiento → **Datasets** | Cada dataset dice su familia (Detección / Acciones), cómo se dividió (agrupada o del autor), cuántos grupos, si quedaron imágenes casi iguales a ambos lados y la licencia |
| Visión → Entrenamiento → **Entrenar** | «Qué entrenar: Detección / Acciones». En Acciones: YOLO11s, 640 px, comprobación de GPU, tiempo real de la primera época |
| Videoteca → video → **Detecciones** → panel **Acciones** | Motor (Combinado / Detector / Prototipos de pose), «Detectar acciones», resumen, pendientes, corrección en un clic, «Añadir ejemplo», «Reservado para validación». Las acciones se dibujan sobre el video en su momento |

## Familias de modelos y registro (esquema 2)

- **«Detección»** (balón, jugador, red) sigue exactamente donde estaba:
  - `models/versiones/vNNN`
  - `models/active.json`
- **«Acciones»** tiene lo suyo:
  - `models/acciones/versiones/vNNN`
  - `models/acciones/active.json`
- `models/registry.json` guarda la versión del esquema.
- **Antes de migrar** se copian `active.json` y cada `metadata.json` a `models/respaldos/<fecha>-esquema-1/`, junto con un `LEEME.json` que explica cómo volver atrás. Los pesos no se tocan.
- La migración solo agrega `"family": "deteccion"` a cada versión. Las pruebas comprueban:
  - que antes y después hay las mismas versiones, la misma activa y los mismos pesos;
  - que es idempotente.

## Motores

| Motor | Qué hace | Necesita |
|---|---|---|
| **Detector** | Corre el detector de acciones sobre todo el video (10 veces por segundo). Ata cada caja al jugador que cubre (IoU ≥ 0,3) y vota por jugador: un evento necesita ≥ 3 cajas iguales del mismo jugador en 0,5 s. No usa el balón | VolleyVision original o una versión tuya |
| **Prototipos de pose** | En cada contacto con el balón, lee la pose del jugador (YOLO11s-pose sobre un recorte ampliado, 3 fotogramas) y la compara con tus ejemplos | El modelo de pose y ≥ 5 ejemplos con pose por acción |
| **Combinado** | Los contactos con el balón disparan. Uno o varios detectores (VolleyVision, VolleyballAnalytics, tus versiones), corridos solo alrededor de cada contacto, y la pose dan su opinión: 55 % detectores / 45 % pose, y una sola opinión vale ×0,85. Si no coinciden, deciden las reglas del rally y lo dudoso va a pendientes. Un barrido ligero (4 cuadros/s) del resto del video lista las acciones fuertes sin contacto como pendientes («posible acción sin contacto»), nunca como automáticas | Lo de arriba; sin pose funciona solo con los detectores y lo avisa |

VolleyballAnalytics (motor importado, sin clase de defensa) y lo que cambió en el combinado: ver [VISION-VOLLEYBALL-ANALYTICS.md](VISION-VOLLEYBALL-ANALYTICS.md).

**Contactos.** Un toque cambia la velocidad del balón de golpe; la gravedad, poco a poco.
- Se ajusta la velocidad antes y después de cada posición del balón (±0,13 s).
- Hay contacto si el cambio supera 0,09 alturas de imagen por segundo, con al menos 0,25 s entre contactos.
- Cada contacto se asigna al jugador cuyas manos pueden estar ahí: su caja, más ancha y hasta 60 % de su altura por encima.
- El lado de la cancha sale de los pies del jugador, gracias a la calibración.
- Sin jugador cerca, el contacto queda como «sin jugador» (bote, red, recogepelotas…) y no cuenta como acción.

**Las reglas del rally deciden** (`packages/domain/src/vision.ts`). Usan la misma gramática que el controlador en vivo (`continuation` en `flow.ts`), no una copia:
- el rally empieza con saque;
- la recepción es el primer toque del otro lado;
- colocación y ataque, del mismo lado;
- bloqueo o defensa, del otro…

Un decodificador por programación dinámica elige la secuencia con más evidencia que rompe menos reglas. Además:
- «defense» pasa a ser **recepción** justo después del saque contrario y **defensa** en el resto;
- un candidato puede quedar como «no es acción».

**Pendientes** (con su motivo):
- Confianza < 0,5.
- Las dos acciones más probables a menos de 0,15.
- Un paso que las reglas no permiten.
- «El motor decía X; la secuencia dice Y».
- Dos jugadores cerca del balón.
- Una acción fuerte que la secuencia tuvo que descartar no se esconde: también va a pendientes.

**Corrección en un clic:** Correcto · otra acción · No es acción · Deshacer. Tus revisiones siempre ganan y se conservan si vuelves a detectar: se mueven al candidato del mismo momento (±200 ms) y del mismo jugador.

**Confianza más baja donde el motor es débil:**
- Por acción: con lo medido en tus videos de validación (factor 0,5–1 según F1). Sin evaluación, se usa lo conocido: defensa ×0,8.
- Cámara lateral (sale de la calibración): ×0,85.
- Cada acción muestra su nivel: alta ≥ 0,75, media ≥ 0,5, baja.

**En la red el lado puede ser dudoso.** Atacante y bloqueador se superponen en la imagen. Si el segundo jugador más cercano está casi igual de cerca y del otro lado, el lado queda «dudoso» y las reglas no se apoyan en él.

## `<video>.vision/chain.json` (esquema 1)

Contiene:
- el motor usado: detector con su SHA-256, pose con sus prototipos;
- la vista (fondo, lateral o desconocida) y los factores de confianza;
- los candidatos, cada uno con la evidencia de cada motor (en bruto y ajustada), sus avisos, jugador, lado y la posición del balón;
- los rallies;
- tus revisiones.

Cada candidato tiene su milisegundo: el clip es exacto.

## Ejemplos y validación en tus videos

- **Un ejemplo** = un jugador, una acción, un momento. Se guardan el fotograma completo (`acciones/fotogramas/`) y un recorte ampliado del jugador (`acciones/ejemplos/`).
- **La pose** se calcula en la cola de GPU: si hay un entrenamiento, espera a que termine.
- **Videos «Reservado para validación»:** sus ejemplos nunca son prototipos; son tu conjunto de validación. Etiqueta en ellos **todas** las acciones visibles del fotograma.
- **«Evaluar motores en mis videos»:**
  - detectores: precisión, recall y mAP50 por acción, con la validación de Ultralytics;
  - pose: acierto por acción, con la caja dada, y una tabla de confusión.
  - **Esa es la métrica que cuenta**, no la del autor de cada dataset.
- **Al borrar un video de la Videoteca** se borran sus ejemplos, igual que su carpeta `.vision`.
- **Privacidad:** la lista de ejemplos y sus imágenes pasan por la comprobación de organización del servidor (rutas `/library/<video>/…`).

## Datasets: división agrupada, nunca al azar

Los datos que vienen de video se dividen por grupos:
1. **Por origen**, si los nombres lo dicen. Roboflow conserva el nombre original antes de `_jpg.rf.<hash>` y se quita el número de fotograma: `partido3_frame_0123` → `partido3`.
2. **Por similitud, siempre:** hash perceptual (dHash de 64 bits). Las imágenes a ≤ 10 bits se unen, a través de sus 8 vecinas más cercanas. El umbral se endurece hasta que ningún grupo pasa del 40 %.

Además:
- Grupos enteros van a validación (~15 %).
- Si hace falta, se agrega un grupo para que cada clase aparezca, sin pasar nunca del 35 %.
- Se mide la fuga: cuántas imágenes de validación tienen una casi idéntica (≤ 4 bits) en entrenamiento.
- Si todo parece una sola fuente, se separan las últimas imágenes y la tarjeta avisa que esa validación no es fiable.
- La división se guarda (`split.json`): cambiar las clases no la rehace.
- La línea «License:» del README de la exportación de Roboflow queda anotada en la tarjeta.

Los datasets importados antes de esta fase conservan la división del autor. Se pueden pasar a agrupada desde el menú de su tarjeta.

## Entrenar Acciones

- **YOLO11s a 640 px** (decidido). Pasar a m solo si s falla en defensa o en vista lateral.
- **Antes de empezar**, y otra vez al salir de la cola:
  - **nvidia-smi** debe ver la GPU y **PyTorch** debe usarla; sin eso no se entrena Acciones;
  - **nunca mientras «En vivo» esté activo**. El vivo, fase 5, mantendrá `envivo.json` al día; hoy nada lo activa, así que esta comprobación no bloquea nunca.
- **Durante el entrenamiento**, nvidia-smi cada 15 s: uso de la GPU y memoria.
- **Tras la primera época**: su tiempo real y el total estimado.
- **Al terminar**, la versión se evalúa sola en tus videos de validación, si hay alguno.
- **Recordatorio**: acordamos no iniciar este entrenamiento hasta tener tus números de «Medir rendimiento».

## Validación de esta fase (aquí: CPU, sin GPU, sin modelo de pose)

**Clip**: el mismo de 25 s de un partido profesional (Italia–Japón, transmisión desde el fondo, 1280×720, 29 fps).
- Balón y jugadores: con los modelos de Tobio, como en la fase anterior.
- Calibración automática revisada.
- **Detector**: VolleyVision original, pesos reales.
- **Sin pose**: el modelo de pose no se puede descargar en este entorno.

| Motor | Acciones mostradas | Tipo correcto (revisado a ojo) | Automáticas | Automáticas correctas | Tiempo (CPU) |
|---|---|---|---|---|---|
| Detector | 9 | 7 | 3 | 3 | 30,6 s (242 fotogramas) |
| Combinado (sin pose) | 7 | 5 | 2 | 2 | 22,6 s (169 fotogramas) |

- **Errores**: las acciones con tipo equivocado quedaron **todas en pendientes**. Fueron una recepción que VolleyVision llama «colocación» y un ataque junto a la red.
- **Contactos**: 22 candidatos; unos 10 son toques reales. El resto ocurre fuera del juego: balón en la grada, recogepelotas, botes. Cinco quedaron «sin jugador».
- **Por qué el combinado encuentra menos que el detector en este video**: depende de ver el balón en el contacto, y la cámara de transmisión lo pierde al moverse. El saque de Italia, por ejemplo, ocurrió con la cámara mirando a la grada.
- **El recall no se puede medir aquí** sin un video etiquetado a mano. Se mide en la fase 4, con tus videos.
- **Pose**:
  - Probado su funcionamiento: descarga y comprobación de 17 puntos, con un modelo sin entrenar.
  - Probado el clasificador con poses sintéticas, incluidas espejo y piernas tapadas.
  - **Su precisión real solo se puede medir en tu laptop** con tus ejemplos («Evaluar motores en mis videos»).

## Pruebas

| | Resultado |
|---|---|
| Servicio Python | 40 pruebas: las 25 anteriores, más migración con respaldo, familias, división agrupada (fuga 0), dataset de acciones, comprobaciones de GPU y vivo, descarga con SHA-256 y ficha de licencia, modelo de pose de 17 puntos, contactos, prototipos de pose, votación por jugador, vista y confianza, ejemplos, trabajo «acciones» con revisiones conservadas, y entrenamiento real de Acciones (CPU) con evaluación en el video de validación |
| Dominio (TypeScript) | 91 pruebas; 10 nuevas del decodificador |
| API Node | 35 pruebas; propiedad por organización de ejemplos y acciones |
| Rust | 4 pruebas; el código de acciones va embebido |
| Navegador (`e2e/vision-actions.mjs`) | Contra el servidor Node **y** contra el servidor Rust del .exe. Fichas de motor, detección combinada, pendientes y «Correcto», «Añadir ejemplo» tocando al jugador, video de validación, evaluación, dataset de acciones agrupado y bloqueo del entrenamiento sin GPU, teléfono |
| Regresión | `vision.mjs`, `vision-library.mjs`, `video.mjs`, `phase1.mjs`, `flow.mjs` |
