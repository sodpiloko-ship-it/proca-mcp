# Generador de coronas

Convierte una preparación escaneada en una corona cerrada, con cemento y compensación de fresa, y la verifica con `../validador.py`.
Nació de las coronas 35 y 36 del 2026-12-16 (anatomías HD de GPT) y ahora corre **sin rutas fijas**: todo sale de la carpeta del caso.

## Cómo se usa
Desde el MCP `articulador` (sesión de Claude):
1. `diseno_reglas` → leer las reglas.
2. `diseno_generar {caso, fdi:[35,36]}` → arranca en segundo plano (varios minutos por diente).
3. `diseno_estado {caso}` → «corriendo» o, al terminar, el resumen con el veredicto por corona.
4. `diseno_registrar` → dejar la decisión en la bitácora del caso.

Desde la terminal: `python diseno/generador/correr.py casos/<caso> 35 36 [--alto 0.75] [--dz auto]`.

## Datos por diente: medidos automáticamente (`medir.py`)
`diseno_medir {caso, fdi}` (o `python diseno/generador/medir.py casos/<caso> 35 36`) escribe `entrada/diseno_caso.auto.json` leyendo solo el escaneo: eje de inserción (menor inclinación con socavado casi mínimo), centro, tangente del arco, contactos con el vecino (natural: cresta − 2.1 mm; también preparado: punto medio entre márgenes), vecinos, plano y escala vestibulolingual. Cada número lleva en `_medido` de dónde salió.
`diseno_generar ... config:"auto"` lo usa y escribe en `salida-auto/`. Al terminar limpia los **picos** (vértices que sobresalen más de 0.10 mm y 2.5 aristas) moviéndolos a la media de sus vecinos y lo anota en el resumen (`limpieza_de_picos`).

**Prueba con 35 y 36 (config a mano vs automática):** mediana de diferencia entre coronas 0.005 y 0.012 mm (p95 0.40 y 0.22 mm, máximo 0.88 y 0.59); penetración en vecinos naturales 0.005 mm (34) y 0.068 mm (37); 35 cumple oclusal 1.0 mm. Las reglas se **calibraron con esos dos dientes**: con otro caso hay que mirar `_medido` y el render. Lo que NO se mide: `sz` (0.75 por defecto; depende del espacio oclusal), el margen mismo (`mar2.npz` viene del trazado) ni la orientación mesial/distal de un diente suelto (se pasa `--distal X Y`).

## Qué necesita un caso (`casos/<caso>/entrada/`)
| Archivo | Qué es |
|---|---|
| `lower_r.npz` | arcada inferior reparada: `V`, `F`, `C` (color por vértice, BGR; el color separa diente de encía) |
| `upper.npz` | arcada superior: `V`, `F` |
| `X.npy` | matriz 4×4 del superior respecto al inferior (la mordida) |
| `mar2.npz` | curva del margen por diente, clave = FDI (360 puntos XYZ) |
| `diseno_caso.json` | datos por diente (ver abajo) |
Kit de anatomías: `diseno/anatomias-hd/` (o la variable `PROCA_KIT`).

`diseno_caso.json`, por diente: `c` centro de la preparación, `inc` inclinación del eje, `pm`/`pd` contactos mesial y distal (XY) y `zc` su altura, `sy` escala vestibulolingual, `sz` escala de altura, `contactos` puntos 3D de contacto proximal, `vecinos` (qué mallas no puede cruzar: `vecino`/`vec2` por color de diente, o `pieza` = una corona ya generada), `plano` (límite distal, opcional).

## Orden interno
`c1` arcadas y preparación → `c3` perfil del donante y vecinos → `g2`/`g5` kit escalado por los contactos → `comp` compensación de intradós y exterior con la fresa → `exp` sólido cerrado → `validador`.
`comp.generar(f)` es el punto de entrada; `correr.py` lo envuelve.

## Límites (léelos)
- `diseno_caso.json` (a mano) y `diseno_caso.auto.json` (`medir.py`) existen los dos; la medición automática es un punto de partida calibrado con dos dientes, no una verdad.
- Las arcadas deben venir ya reparadas y separadas diente/encía por color; hoy se preparan aparte (`m1.py`, `entrega.py`, `v1.py` son de ese trabajo, sin refactor).
- Genera la **corona externa** del kit con su intradós; no hay carillas, incrustaciones ni puentes.
- No comprueba excursiones (protrusiva y laterales) ni está cargado en el articulador: pendiente.
- Nada de esto está validado clínica ni físicamente. Mira el render antes de entregar.
