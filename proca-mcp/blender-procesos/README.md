# Procesos — Blender como motor de procesos de PROCA R (base, 2026-11-12)

(2026-11-12) «comencemos con la base de lo que será la conexión de PROCA R, con Blender como motor de
procesos». `trazo_*` usa Blender como superficie de dibujo; `proceso_*` lo usa **sin interfaz** para correr trabajos de
geometría con nombre, entrada y salida definidas. Última revisión: 2026-11-12.

## Contrato

**Qué es un proceso.** Una entrada del **juego cerrado** `catalogo.json` (fuente única: la leen el hub y el ejecutor). Cada
proceso envuelve una función del motor Blender de R (`proca-r/fuente/engine/worker.py`, importado tal cual, sin copiar su
código) y declara: parámetros (nombres y rangos de R), entrada, salida, tiempo límite y criterios. No existe «ejecutar código».

**Cómo se pide.** `proceso_lanzar { proceso, entrada, entradas?, parametros?, limite_s? }`. `entrada` es la ruta absoluta de un
`.stl` en el marco de R (mm; no se reorienta ni se escala). Si el proceso declara mallas adicionales en el catálogo
(`entrada.adicionales`), van en `entradas { nombre: ruta }`: son obligatorias y no se admite ninguna otra. El hub valida todo
antes de tocar Blender (proceso del catálogo, parámetros en rango, sin parámetros ni entradas ajenos, `.stl` existentes y
≤ 150 MB) y devuelve un identificador `p-AAAAMMDD-xxxxxxxx`. Los parámetros son números, salvo `zones` de `alivio`: una lista
de hasta 100 zonas `{ center:[x,y,z], radius 0.1–15, strength 0–1, normal:[x,y,z] }` (rangos del servidor de R).

**Cómo corre.**
- Cola en orden de llegada (tope 8). **Un Blender a la vez**: candado `motor.lock` compartido entre hubs (cada sesión del LLM
  tiene el suyo); si lo ocupa otro, el trabajo espera en cola y se reintenta solo.
- Antes de lanzar se mide la memoria libre (mínimo 500 MB, `PROCA_PROCESOS_MIN_LIBRE_MB`); si no alcanza, el trabajo termina en
  `error` con la cifra medida. `remallar` rechaza un vóxel que daría más de 3 M de triángulos estimados.
- `blender -b --factory-startup -noaudio --python-exit-code 1 --python ejecutor.py -- <trabajo.json>`, sin ventana.
- **Tiempo límite** de 35 s por solicitud. `limite_s` admite enteros de 1 a 35. El plazo incluye la lectura de entradas, la cola, el arranque de Blender y el cálculo. Un trabajo que vence en cola nunca arranca. Si vence durante el cálculo, el hub detiene Blender y descarta la publicación del STL.
- **Cancelación**: `proceso_cancelar` saca el trabajo de la cola o detiene Blender → `cancelado`. La salida se escribe de forma
  atómica al final, así que un trabajo cancelado o vencido nunca deja una malla a medias.
- **Progreso**: el ejecutor escribe `progreso.json` (fase, %, mensaje); `proceso_estado` lo devuelve y, con `esperar_s`, espera.
- Si el hub se cierra, detiene su Blender y el trabajo queda `interrumpido` (no hay Blender huérfano).
- Estados: `en_cola → corriendo → terminado | error | cancelado | tiempo_agotado | interrumpido`.

**Qué devuelve** (`proceso_resultado`): archivos de salida (ruta, bytes, sha256), métricas medidas con el censo del motor de R
de la entrada y de la salida (vértices, triángulos, cerrada, aristas de borde y no-manifold, volumen, caja, área), desviación en
mm entre ambas (muestreo de vértices contra la otra superficie: máx., media, p95; y `fuera`, que cuenta sólo los puntos que
quedan fuera del otro sólido cuando éste es cerrado, para comprobar «sólo añade» o «sólo quita»), métricas propias de R (`motor_r`), los
**criterios** del catálogo evaluados uno por uno (`validacion`), si la entrada sigue intacta (sha256) y la cola de `blender.log`.

**Dónde queda.** Todo en `%LOCALAPPDATA%\PROCA\Procesos\trabajos\<id>\` (`PROCA_PROCESOS_DIR` lo cambia): `trabajo.json`,
`estado.json`, `progreso.json`, `blender.log`, `resultado.json`, `salida.stl`, `propuesta.json`. La entrada nunca se escribe;
el hub **no borra nada** (la limpieza de trabajos viejos es del humano). La cabecera del STL de salida se escribe nueva: nunca
se copia la de la entrada.

**Cómo lo recibe R.** `proceso_proponer_a_r { trabajo, nombre? }` sólo acepta un trabajo `terminado`, con malla, con todos sus
criterios cumplidos y con la entrada intacta. Deja `propuesta.json` junto a la malla y, con R abierto en modo «proponer», guarda
una versión `ia:proceso-<proceso>-<id>` (el diseño activo no cambia; en «observar» R responde 403). **Importar la malla en R lo
hace el humano** (R la valida al importarla); `finalize`, cueles y `finish.export` siguen siendo sólo del humano.
Límite conocido: R hoy no tiene puerta para que un agente le entregue una malla, así que la versión `ia:*` es un recibo que
nombra la propuesta, no la malla aplicada. Una bandeja de propuestas de malla en R es una decisión pendiente.

## Catálogo (v2: los cuatro iniciales más bloqueo, alivio y unión, 2026-11-12)

| Proceso | Qué hace | Función de R | Parámetros (rango de R) | Criterios (provisionales) |
|---|---|---|---|---|
| `censo` | sólo mide la malla | `worker.topology` | — | — |
| `cerrar` | cierra un escaneo abierto: borde suavizado, faldón y base; no mueve la superficie dental | `preparation.close` (acción `prepare`) | `boundarySmooth` 0–50 (8), `baseDepth` 0.5–30 mm (3) | cerrada; entrada a ≤ 0.6 mm de la salida |
| `remallar` | remallado por vóxel de una malla cerrada | `worker.voxel_remesh` | `voxel` 0.08–0.6 mm (0.2) | cerrada; p95 de desviación ≤ 1 vóxel en ambos sentidos |
| `corte` | copia desplazada por la normal, sin remallar | `worker.offset_copy` (acción `cut`, pendiente en el motor nativo) | `offset` 0–1 mm (0.03) | cerrada; misma topología; desplazamiento ≤ offset |
| `bloqueo` | bloquea socavados en el eje de inserción: extruye las caras que miran en contra, une con el Original y remalla. Entrada: Original cerrado | `worker.blockout` (acción `blockout`) | `normalThreshold` −1–1 (0), `draftAngle` 0–15° (3), `extrusion` 0.1–60 mm (18), `blockoutVoxel` 0.08–0.6 mm (0.3), `direction` −1 o +1 (−1), `insertionX`/`insertionY` ±180° (0) | cerrada; el Original queda contenido (fuera ≤ 1 vóxel) |
| `alivio` | malla de Trabajo: (bloqueo − zonas) ∪ original, remallada. Entrada: Bloqueo; `entradas.original`: Original cerrado | `worker.relief` (acción `relief`) | `voxel` 0.08–0.6 mm (0.2), `zones` (lista, hasta 100) | cerrada; el Original queda contenido; la salida no sobresale del Bloqueo (ambos ≤ 1 vóxel) |
| `union` | funde en una estructura remallada las piezas cerradas de Componentes (uno o varios sólidos en el `.stl`) | `finishing.unify` (acción `union`) | `unionVoxel` 0.04–0.5 mm (0.2) | cerrada; una sola pieza conectada; no pierde material (fuera ≤ 1 vóxel); p95 de la salida a ≤ 1 vóxel de las piezas |

Cadena del modelo: `cerrar` → `bloqueo` → `alivio`. Límites conocidos de los tres nuevos:
- `alivio` cubre el alivio **por zonas**; el alivio esculpido de R (`relief_sculpt`) y la cera (`wax`) no están en el catálogo.
- `union` desde un `.stl` remalla todo: **no conserva el borde palatino de la placa** (R lo protege con una marca en la malla
  que el STL no lleva, o rehaciendo la placa desde las definiciones del diseño).
- Las zonas y el eje de inserción los decide quien diseña; el proceso sólo los ejecuta y mide.

Añadir un proceso = una entrada en `catalogo.json` + una rama en `correr()` de `ejecutor.py` que llame a la función de R.

## Prueba (sin R, sin interfaz, malla sintética)

```
node proca-mcp/blender-procesos/tests/prueba_hub.mjs [carpeta_de_trabajo]
```

Habla con el hub por stdio y verifica el catálogo, los rechazos y los procesos
encadenados sobre `blender-trazo/demo/paladar-sintetico.stl` (cerrar → remallar, corte, bloqueo → alivio con una zona), unión
sobre componentes sintéticos que la propia prueba escribe en su carpeta de trabajo (dos esferas solapadas; y tres con una suelta,
que no pasa «una_pieza»), cola (un Blender a la vez), cancelación, tiempo límite, propuesta sin R, entradas intactas y cierre del
hub sin Blender huérfano. No borra nada.

## Configuración

`PROCA_BLENDER` (ruta de `blender.exe`; por defecto Blender 5.2), `PROCA_R_MOTOR_BLENDER` (carpeta de `worker.py`; por defecto
`proca-r/fuente/engine`), `PROCA_PROCESOS_DIR`, `PROCA_PROCESOS_MIN_LIBRE_MB`.
