# Borregos Performance — sistema de diseño

Identidad: plataforma interna de alto rendimiento del voleibol de Borregos Monterrey.
Principios: claridad, contención, precisión. El azul se reserva para lo que importa.

## Logo oficial
- Se coloca en `apps/web/public/brand/` (`logo.svg`/`logo.png`, opcional `logo-on-dark.*`) y se recompila.
- El servidor indica qué archivos existen (`GET /api/brand`); la app lo muestra sin redibujarlo,
  sin recolorearlo y con espacio de protección (15 % de su altura).
- Aparece en: acceso, pantallas de carga, balance del inicio, marcador del centro de partido,
  unión por código y controlador móvil. En marcadores y tarjetas, si no hay logo oficial, no se
  muestra nada (no se repite el nombre). En navegación se usa una tesela «B» hasta tener el logo.
- `--brand-600` (#0f47c9) es el azul de trabajo: igualarlo al azul exacto del logo cuando se reciba.

## Tokens (`apps/web/src/styles.css`)
| Grupo | Valores |
|---|---|
| Color | `--brand-50…900`, superficies `--bg / --bg-elev / --bg-elev-2`, texto `--text / --text-dim / --text-faint`, acento `--accent`, estado `--success / --warning / --danger` |
| Temas | Claro y oscuro con valores propios (no inversión automática). Preferencia: Claro / Oscuro / Automático; se aplica antes del primer pintado |
| Tipografía | Fuente del sistema (SF en Apple) con Inter Variable local de respaldo (sin internet). Escala 34/28/22/18/15/14/13/12; cifras tabulares |
| Espaciado | Rejilla de 4 pt: 4, 8, 12, 16, 24, 32, 48 |
| Radios | 6, 10, 14, 20, 28 |
| Sombras | 3 niveles; en oscuro la profundidad la dan bordes y superficie |
| Movimiento | 120 / 220 / 380 ms, curva `ease` y `ease-spring`; respeta «reducir movimiento» |

## Datos
- Pareja categórica validada (script del método dataviz, claro y oscuro, incl. daltonismo):
  **propio `--series-own`** (azul) y **rival `--series-rival`** (cobre). El color sigue al equipo
  (Borregos / rival), no al lado local/visitante.
- Razones → medidores de barra; eficacias → barra divergente con cero centrado (nunca como %);
  conteos → escala compartida. Valores siempre impresos.
- Evolución del marcador: ventaja rally a rally con base cero, leyenda y lectura exacta al pasar el ratón.

## Componentes
Botones (primario, tintado, neutro, fantasma, destructivo; píldora), control segmentado, interruptor,
campos rellenos con foco azul, tarjetas de 20 px, tablas limpias, insignias, modal tipo hoja,
esqueletos de carga, pantalla de carga, cifras animadas, pista de voleibol (azul institucional),
indicador de sincronización, teclado numérico, botones táctiles grandes con estado seleccionado.

## Idioma
Toda la interfaz, los mensajes del servidor y las validaciones están en español (es-MX).
