# PROCA Corona — MVP (corona o fijo de hasta 3 unidades)

> **Última revisión: 2026-12-16.** MVP con anatomía **sintética** (sin pacientes). Nada validado en máquina ni en clínica.

Página local `http://127.0.0.1:8855/` + namespace `corona_*` del hub (0.5.0), construidos sobre el patrón del articulador (abajo). Dos mitades en una sola página:

1. **Historia (landing de PROCA Ed):** modelo de estudio sobre la mesa con una corona → la interfaz (corona, muñón, margen, vecinos, antagonista) → los espacios (cemento, contacto, oclusal, pared; con sección z = 0) → prever (cuatro fallos que se repiten) → la IA hace el mismo proceso.
2. **Taller, cuatro pasos:** (1) malla lista (desde Ops, alineada y preparada) · (2) margen · (3) diente · (4) entrega.

## Página actual: sólo el margen
`index.html` + `margen.js`: cargar un escaneo, un clic en el muñón y el margen (arrastrar, pegada/volando, añadir, quitar, validar). Validado, se descarga en las coordenadas originales: `/api/margen/exportar` (`.json`) y `?formato=pts`. La historia, la demo, el diente y la entrega salieron de la página y están en `archivo-completo/`; el hub conserva todas las herramientas. Un escaneo nuevo ya no hereda el antagonista del anterior. La oclusal del motor es ahora de molar (cuatro cúspides, fosa y surcos).

## Patrón del articulador: el sistema calcula, nosotros validamos
Misma arquitectura que `articulador_*` (`proca-mcp/ns/articulador.mjs`: proponer → el humano confirma o corrige → generar con compuerta):

| Pieza | Dónde | Papel |
|---|---|---|
| Motor | `geometria.js` + `motor.js` (compartidos; corren en Node y en el navegador) | CALCULA: margen por curvatura con confianza, posición con correcciones, medidas, avisos, STL |
| Servidor | `servidor.mjs` (:8855) | guarda el caso (fuente única), dibuja las imágenes (`vista.mjs`), genera con compuerta |
| Página | `index.html` + `app.js` | PRESENTACIÓN: historia + taller; ahí la persona valida |
| Hub | `ns/corona.mjs` | `corona_proponer` → `corona_margen`/`corona_posicionar` → `corona_generar`; `corona_estado`, `corona_pagina` |

**Proponer.** `corona_proponer` no genera nada: propone las esferas de cada pilar (cada una con `confianza` y `motivos`: subgingival, tapada por el vecino, arista débil), la posición con las correcciones del sistema y todas las medidas. Devuelve dos imágenes con regla de 5 mm y la lista `propuesta.revisar` con lo que la persona debe mirar. Con el muñón sintético marca 5 de 12 esferas (las linguales subgingivales y las proximales).

**Validar (lo hace una persona).** En la página, cada esfera marcada en rojo hay que abrirla (clic en la lista o en la esfera) antes de poder pulsar «Valido el margen»; la posición se valida por unidad y no se puede con avisos graves. La ruta `/api/validar` exige el encabezado de la página y **el hub no la expone**: el LLM no puede validar por su cuenta. Vía chat: la persona aprueba lo que vio y el LLM llama `corona_generar {confirmado:true, huella}` con la **huella** de `corona_proponer`/`corona_estado`; si algo cambió desde entonces, la huella no coincide y se rechaza.

**La validación pertenece al contenido.** La huella se calcula sobre las esferas (posición y modo), la posición y las correcciones. Cualquier edición (del humano o del LLM) invalida lo validado; si el estado vuelve a ser idéntico al que la persona vio, vuelve a valer.

**Generar.** Sólo si todo cumple (hermética, sin interferencias, espacio oclusal, pared; conectores ≥ 9 mm² **estimados** en el fijo) **y** está validado. Escribe en `corona/out/<carpeta>/` un STL binario cerrado por unidad (+ `conjunto-fijo.stl`) y `manifiesto.json` con material, esferas (con la confianza que dio el sistema), posición, medidas, **quién validó y cuándo** (`pagina` o `chat`) y SHA-256. No sube nada a Ops. El póntico se traslapa 0.5 mm con los pilares: **la fusión booleana queda pendiente**. Verificado de forma independiente (Python): tamaño = 84 + 50·triángulos, 0 aristas abiertas, volumen positivo.

## Margen (paso 2 de la página)
- Spline cerrado centrípeto por todas las esferas. Clic en el muñón añade (inserta en el tramo más cercano); arrastrar mueve; doble clic o `V` alterna **pegada ⇄ volando**; clic derecho o `Supr` quita.
- **Pegada:** la esfera se proyecta al muñón. **Volando:** queda libre (se arrastra en el plano de la pantalla) y el spline pasa por ella sin pegarse; una gaussiana de 1.3 mm de arco la mezcla con el tramo pegado.
- **Atravesar estructuras:** el clic ignora encía y vecinos y llega al muñón aunque esté tapado; apagado, cae en lo primero que toca y se marca ⚠.
- La propuesta lanza rayos horizontales sobre el muñón y toma la primera arista convexa desde abajo (error contra el margen verdadero sintético: 0.09 mm medio, 0.18 máx, con 12 esferas).

## Diente (paso 3) y correcciones del sistema
Altura, mesiodistal, vestibulolingual, giro e inclinaciones mueven **sólo la anatomía**; margen e intaglio quedan fijos. `corregir:true` aplica **reglas deterministas** (no geometría generativa): recorta interferencias (contacto objetivo 0.03 mm), cierra contacto abierto, baja la oclusal hasta 0.6 mm del antagonista y refuerza paredes. Una pared fina junto al margen suele venir de una esfera mal puesta: el aviso nombra la esfera en vez de recortar.

## Tu escaneo (la interfaz para subirlo)
En el paso 1 de la página, **«Mi escaneo»**: arrastras (o eliges) la malla con el muñón preparado y, si quieres, su antagonista (`.stl` o `.ply`; binario o ASCII). Todo se lee **en esta máquina** (el servidor sólo escucha en 127.0.0.1; el archivo se guarda en `%LOCALAPPDATA%\PROCA\corona\casos\`). Después:
1. **Clic en la superficie oclusal del muñón.** Con ese punto el sistema fija el marco: estima el eje (normal de la zona + afinado con los centros de cortes horizontales del muñón), el lado vestibular (hacia afuera de la arcada) y el origen en el eje. El muñón se resalta; si el eje se ve inclinado hay botones para inclinarlo ±5°, invertir arriba, intercambiar mesial/distal o marcar otro punto.
2. **El sistema mide.** Lanza rayos desde el eje y obtiene el perfil polar del muñón (96 ángulos × altura; sigue la pared hacia arriba y abajo y se detiene en un salto hacia afuera, aceptando socavados). El margen propuesto es la arista convexa más baja de cada perfil; sin arista usa el borde inferior de la pared y la confianza baja. Marca esferas subgingivales o tapadas por un vecino.
3. **Contra tu malla.** Los vecinos son las caras de tu arcada que quedan fuera del muñón y por encima de la encía (contacto = distancia con signo a ellas); el antagonista, un rayo hacia arriba contra su malla; la encía, un rayo hacia abajo junto al margen. La corona usa el mismo motor que la demo.
4. **Valida la persona**, igual que en la demo, y se genera `corona-OD.stl` (marco canónico) y `corona-OD_marco-escaneo.stl` (en las coordenadas ORIGINALES de tu malla, para importarla junto a ella). El manifiesto trae la matriz escaneo→canónico.
Por el hub: `corona_escaneo {inferior, superior?, od?, semilla?}` con rutas absolutas; sin semilla pide al humano el clic en la página.

**Lo que está medido y lo que no.** Con una arcada sintética girada, trasladada y con ruido de 0.03 mm (`tests/prueba_escaneo.mjs`, 18/18; repetida 7 veces): eje recuperado a 0–1.2°, margen a 0.08 mm de media y 0.18 máx contra el margen verdadero conocido. **No hay ninguna prueba con un escaneo clínico real**: el único escaneo del repo con margen de referencia (`docs/rig-molar-proca/scan_22.stl`) resultó ser una corona hueca, no un muñón, y no se tocaron escaneos de pacientes. Pendientes conocidos: el fijo desde escaneo (hoy sólo corona de 1 unidad); la tapa oclusal del muñón se aproxima plana al borde; la separación mesial/distal depende de confirmar el sentido de x; vecinos y encía no están segmentados (se separan por altura y por el contorno del muñón); si el clic cae en otro diente, el sistema mide ESE diente (se ve en el resalte).

## MCP
| Herramienta | Qué hace |
|---|---|
| `corona_pagina` | arranca el servicio y devuelve la URL; `tipo` y `paso` dejan la página ahí |
| `corona_escaneo` | carga el escaneo del usuario (rutas), con semilla opcional |
| `corona_proponer` | el sistema calcula; imágenes + lista a validar + huella |
| `corona_estado` | el caso sin necesitar la página: esferas, medidas, avisos, quién validó, huella |
| `corona_margen` | `sugerir` · `set` · `punto` (corrige; invalida) |
| `corona_posicionar` | posición y `corregir` (corrige; invalida) |
| `corona_generar` | genera con compuerta |

Pruebas: `node proca-mcp/tests/prueba_escaneo.mjs` (escaneo, 18/18) y `node proca-mcp/tests/prueba_corona.mjs` (demo, 16/16 el 2026-12-16; la persona se simula con `/api/validar` y el encabezado de la página).

## A dónde va
1. Mallas reales: la ranura es `proponerMargen` de `motor.js`: sustituirla por el motor de margen del kernel de F/D (`editor`, `marginSpline`) y leer las mallas de Ops (`ops.*`) ya alineadas, igual que el articulador recibe dos STL montados. Hoy el muñón es una revolución con margen verdadero conocido.
2. Sustituir los neighbors/antagonista analíticos por mallas y las distancias radiales por distancias a malla.
3. Fusión booleana de conectores y sección medida.
5. Relación con `fija/` (PROCA F, visor de 8853): este MVP es el recorrido corto de corona y fijo de 3; F conserva morph, verificación por OD y esculpido.
