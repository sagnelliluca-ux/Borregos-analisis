# Motor de rotación (FIVB 2025-2028)

Toda la lógica de posiciones, diagonales, rotación, sacador, líbero y orden de recepción vive en
**`packages/domain/src/rotation.ts`** (y el arco del saque en `serve.ts`). El reductor del partido
(`match.ts`) y todas las pantallas llaman a esas funciones; ningún componente React calcula rotaciones.

## Numeración (nunca se invierte)

Vista desde el propio campo, red arriba:

```
   RED
P4  P3  P2     ← zona de ataque
P5  P6  P1     ← zaguera (P1 = zaguero derecho = sacador)
```

Diagonales: **P1↔P4, P2↔P5, P3↔P6** (`diagonalOf`).

## Rotacional ≠ táctico

- **Alineación rotacional** (`SideLineup.slots`): quién tiene P1..P6 = orden de saque. Solo cambia al rotar
  (side-out) y con sustituciones oficiales. El rol (`roles`: S, OPP, OH1, OH2, MB1, MB2) sigue al jugador, no a
  la posición; un sustituto hereda posición y rol.
- **Posición táctica** (`TacticalLayout`): dónde está realmente cada jugador. Libre tras el saque; solo se
  comprueba en el instante del saque para el equipo **receptor** (`checkServiceOrder`: delante/detrás por
  columna, izquierda/derecha por fila, regla 7.4.3). El equipo que saca no se comprueba.

## Sistema 5-1

En la pantalla de alineación:
1. ¿Quién es el colocador? 2. ¿En qué posición rotacional empieza? → el **opuesto se coloca automáticamente en
la diagonal** (P1→P4, P5→P2, P3→P6…). 3. ¿En qué diagonal van los receptores? (los centrales ocupan la otra).
4. Jugadores para opuesto, receptores, centrales y líberos.

Validación (`validateRotational`, también en el servidor al guardar la alineación del equipo): 6 titulares,
sin duplicados ni huecos, cada rol una vez, colocador–opuesto, receptores y centrales en diagonal.
Modo **Avanzado (libre)** para otros sistemas: solo comprobaciones estructurales. **Sin alineación**: el
marcador funciona; la rotación se cuenta por side-outs y no hay sacador identificado.

## Rotación y saque

- Gana el equipo que saca → punto, **no rota**, mismo sacador.
- Gana el receptor → punto + saque, **rota una vez** en sentido horario (P2→P1, P1→P6, P6→P5, P5→P4,
  P4→P3, P3→P2) y saca el nuevo P1 (antes P2). Nunca dos rotaciones por rally (la mitad «espejo» de un rally,
  p. ej. el error de recepción de un ace, se adjunta al rally ya cerrado).
- Sacador = jugador en P1 (`currentServer`). El controlador lo selecciona solo; el SAQUE de otro jugador está
  bloqueado. Si llega un saque de otro jugador (otro dispositivo), queda marcado como aviso.
- «Rotación N» = posición del colocador (convención habitual del scouting).
- Deshacer = evento `void` + repetición del log: marcador, sacador y rotación vuelven exactamente al estado
  anterior. Las estadísticas históricas nunca se reescriben.

## Líbero

Evento `libero` (`in`/`out`), solo con el balón fuera de juego. El líbero **no es una 7.ª posición**: ocupa el
lugar físico del zaguero reemplazado, que conserva su posición rotacional (`SideLineup.libero`). Reglas:
solo reemplaza a zagueros; solo vuelve el jugador al que reemplazó; cambio líbero↔líbero permitido; sale solo
cuando su jugador pasa a la red o le tocaría sacar. No saca (salvo `MatchRules.liberoCanServe`) ni bloquea:
si se registra, aparece como aviso. Las acciones del líbero guardan la posición rotacional heredada
(`ActionRecord.slot`).

## Dirección del saque

Orden: jugador (automático: el sacador) → acción → **valoración** → **flecha**. Tras tocar la valoración, la
pista ocupa la columna; se dibuja con ratón, dedo o Apple Pencil (pointer events) arrastrando del punto de saque
al de caída y **al soltar se guarda** (mientras se arrastra se corrige; un toque marca solo la caída). «Cambiar»
vuelve a las valoraciones; «Guardar sin dirección» guarda sin flecha. Se guarda en `extras.serve`
`{x1,y1,x2,y2}` normalizado a la pista completa con zonas libres (12 × 24 m, receptor arriba, sacador abajo) junto
con sacador, rotación, set, rally y hora (sincronizada con el video). La zona de caída (vista del receptor)
rellena `endZone`. En **Análisis → Mapa de saques** se ven todas las flechas filtradas por jugador, partido,
rotación, valoración o zona; tocar una flecha reproduce ese saque.

## Pruebas

`packages/domain/src/rotation.test.ts` cubre los casos exigidos: colocador P1→opuesto P4, P5→P2, P3→P6; tres
rallies ganados al saque sin rotar; side-out rota una vez; el antiguo P2 pasa a P1 y saca; seis rotaciones
vuelven al inicio; el líbero hereda la posición del central; deshacer restaura todo; orden de recepción
correcto aceptado y solapamientos detectados. `e2e/rotation.mjs` recorre lo mismo en la interfaz.
