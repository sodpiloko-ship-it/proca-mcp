# PROCA MCP — hub v0.2.1

El módulo de fija incluye planes de varias unidades por OD, corona, carilla, incrustación, cofia y provisional con muñón virtual. [Guía del visor, compilación y herramientas MCP](fija/README.md)

Un proceso MCP (stdio, Node ESM, **sin dependencias**: JSON-RPC a mano como `editor/harness/mcp.mjs`) con namespaces.

| Namespace | Qué es | Backend |
|---|---|---|
| `r_*` | PROCA R: estado, acciones, versiones, jobs, capas | **reexpone** `proca-r/mcp/proca-r-mcp.mjs` (modos observar/proponer/actuar, validadores de R, versiones `ia:*`); no lo reimplementa |
| `trazo_*` | Blender como superficie de diseño de R, con el LLM conectado en vivo | add-on `blender-trazo/proca_trazo.py` → puente TCP `127.0.0.1` dentro de Blender |
| `proceso_*` | Blender como **motor de procesos** de R, sin interfaz: trabajos de geometría con nombre, cola, tiempo límite, métricas y criterios | `blender -b` + `blender-procesos/ejecutor.py`, que importa el motor Blender de R (`proca-r/fuente/engine/worker.py`) |
| `hub_estado` | salud por namespace + cómo arrancar el que falte | — |

Si R o Blender no están, la llamada devuelve `service_unavailable` con la instrucción de arranque; el hub no muere.

**Dónde busca a R (2026-11-12).** Sin `PROCA_R_URL`, el hub prueba el 8830 histórico, luego el 8831 del lanzador instalado y por último las sesiones que R registra en `%LOCALAPPDATA%\PROCA\R\sessions`; sólo acepta `127.0.0.1` cuyo `/api/health` diga «PPR Studio», y `hub_estado` dice cuál encontró. Con `PROCA_R_URL` puesta, esa URL queda fija y no busca en otro sitio (así las pruebas contra un R temporal nunca alcanzan el del usuario).

## Procesos de geometría (Blender sin interfaz)

`proceso_listar` → `proceso_lanzar` (un `.stl` en el marco de R) → `proceso_estado` (`esperar_s`) → `proceso_resultado`
(salidas con sha256, métricas, desviación en mm, criterios) → `proceso_proponer_a_r`. También `proceso_cancelar`.
Catálogo v2 (juego cerrado, funciones del motor Blender de R): `censo`, `cerrar`, `remallar`, `corte` y, por orden de la persona responsable
(2026-11-12), `bloqueo`, `alivio` y `union`. Cadena del modelo: `cerrar` → `bloqueo` → `alivio` (que además pide el Original en
`entradas.original` y las zonas en `parametros.zones`). Un Blender a la vez, la entrada no se escribe y nada se borra. El agente sólo PROPONE: la malla resultante la importa el humano en R.
Contrato completo, catálogo y límites: `blender-procesos/README.md`.

## Flujo de diseño desde el LLM

`hub_estado` → `trazo_cargar_modelo` (capa del caso abierto en R, o `.stl` local) → `trazo_vista` / `trazo_sondear`
(mirar y medir la anatomía) → `trazo_crear` (placa, gancho, descanso, conector, barra, curva, terminación; se pegan a la
superficie) → `trazo_vista` (revisar) → `trazo_proponer_a_r`.

`trazo_proponer_a_r` fusiona los `trazo-*` con el diseño del caso y lo entrega a `r_design_set`: en modo **proponer** R guarda
una versión `ia:*` sin cambiar el diseño activo; en **observar** lo rechaza. **El humano aplica** (botón «Enviar a PROCA R» o
restaurar la versión); `finalize`, cueles y `finish.export` siguen siendo solo del humano. R valida todo: si rechaza, el
mensaje de R vuelve al LLM.

El hub reserva el corte final y los cueles al operador también en modo **actuar**. El catálogo los identifica como
`human-only`. `trazo_crear` usa la superficie evaluada en las coordenadas de la escena, incluidas rotaciones y escalas.
Con el ajuste activado añade puntos en los segmentos cuyo punto medio queda a más de 0.05 mm de la superficie,
hasta el límite del componente. Devuelve la desviación máxima medida en los puntos medios en
`desviacion_max_puntos_medios_mm`. El operador revisa el trazo en R y decide si lo aplica.

## Puesta en marcha

1. `.mcp.json` ya trae `proca-mcp` (ruta absoluta a `hub.mjs`). Reinicia Claude Code o `/mcp` para cargarlo.
2. PROCA R abierto (`Abrir-PROCA-R.cmd`; queda en el 8831 y el hub lo encuentra solo) y, para el modo del agente, el humano elige «proponer» en R.
3. `blender-trazo/Abrir-Trazo.cmd` abre Blender con el add-on y **conecta el puente solo** (o, en Blender, barra N → PROCA R →
   «Conectar con el LLM»). El puente escribe `%LOCALAPPDATA%\PROCA\Trazo\puente.json` (puerto + token de sesión;
   `PROCA_TRAZO_DIR` lo cambia).
4. Cargar el modelo **desde R** exige la cuenta con licencia (token en las preferencias del add-on, lo pone el humano);
   sin token, `trazo_cargar_modelo` con `ruta` a `original.stl`/`alivio.stl` del caso.

## Seguridad del puente

Solo loopback, token aleatorio por sesión, **juego cerrado de órdenes** (`estado, cargar_modelo, crear_trazo, listar, borrar,
documento, borrador_r, sondear, captura`): no existe «ejecutar código». `cargar_modelo` solo abre `.stl` y la URL/token de R
son los que puso el humano en el panel. Nunca se imprimen tokens.

## Pruebas

- Puente (Blender sin GUI, modelo sintético): `blender -b --factory-startup --python blender-trazo/tests/test_puente.py`
  con `PRUEBA_DIR` apuntando a una carpeta vacía → `PRUEBA_PUENTE OK`.
- Ajuste de contornos y edición de malla: `blender -b --factory-startup --python-exit-code 1 --python blender-trazo/tests/prueba_superficie.py`
  desde esta carpeta. Se pueden añadir rutas a STL locales después de `--`. Reporta las desviaciones medidas antes y después.
- Procesos (sin R, sin interfaz, paladar sintético): `node blender-procesos/tests/prueba_hub.mjs` → `PRUEBA_PROCESOS OK (60 comprobaciones)`;
- Hub: handshake + `tools/list` (32 herramientas con R arriba desde v0.2; 26 en v0.1) + flujo completo contra R temporal (`PPR_DATA` aparte,

## Por construir (cortes del doc de proyecto)

`v_*` (visor), `d_*` (sondas del kernel), `f_*`, `i_*`, `ops_*`, `host_*`, `core_*`; `catalog.json` y modos por actor en el
propio hub (hoy los modos los aplica el MCP de R que se reexpone). De `proceso_*`: los procesos de R que faltan (componentes, que
necesita las definiciones del diseño; terminación y cueles son del humano), la unión con borde palatino preservado, tomar la entrada de una capa del caso abierto en R, y una bandeja de propuestas de malla en R.

> `proca-mcp/` está en el `.gitignore` de la raíz y no tiene repo propio: hoy no está versionado (LEY §3: ningún repo sin remoto).
