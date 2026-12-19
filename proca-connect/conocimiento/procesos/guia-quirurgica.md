# Guía quirúrgica sobre CBCT

## Objetivo
Posiciones de implantes guiadas por los dientes y una guía que las reproduzca. Simulación: no se usa en pacientes
mientras no haya camisas del sistema real, guía impresa y probada y revisión de un cirujano.
Primera versión: implantes y guía de una pieza. Las guías apilables y la prótesis son extensiones.

## Entradas
- CBCT con las arcadas completas y el conducto visible. Sin escaneos la mucosa es supuesta.
- Sistema de implantes: medidas, camisa, fresas. Sin él, se trabaja con camisa genérica y se dice.

## La persona confirma
1. Curva de cada arcada y línea media.
2. Recorrido del conducto dentario (hoy se marca a mano sobre los cortes).
3. Cóndilos, dimensión vertical y borde incisal.
4. Dientes que se extraen.
5. Cada implante: posición, medida y salida del tornillo.
6. Antes de generar la guía: tipo de apoyo y camisa.

## Contrato
| Paso | Entrega |
|---|---|
| Cargar | volumen con su tamaño de vóxel |
| Marcas | `caso.json`: curva, línea media, conducto, cóndilos, extracciones (con quién las confirmó) |
| Dientes | enfilado en el marco del eje bicondilar |
| Implantes | en `caso.json`: `fdi`, plataforma `p0`, dirección `eje`, largo `L`, radio `r` (mm) |
| Verificar | salida de `verificadores/implantes.py`: todos «cumple» |
| Guía | sólido cerrado de una pieza, con su informe (penetración, orificios, pasadores) |

## Cómo se ha hecho
Caso 469, en `articulador-doble-bisagra/casos/_cbct-libre/mmdental/visor/scripts/` (ejemplos; traen datos de ese
caso escritos dentro y no sirven tal cual en otro):

| Paso | Ejemplo |
|---|---|
| Abrir el volumen y trazar el arco | `ver.py`, `base.py` |
| Hueso y pared | `pared.py` |
| Enfilado | `enfilado.py` (kit `anatomias-v2`, sin deformar) |
| Búsqueda de implantes | `plan3.py` |
| Montaje en el articulador | `montar469.py`, `oclusion469.mjs`; MCP `articulador`: `colocar_arcada`, `mover_sector`, `analizar` |
| Guías | `guia469.py`, `stack469.py` |
| Prótesis | `protesis469.py` |
| Comprobaciones | `verif_enf.py`, `verif_protesis.py` |

Para un solo implante apoyado en dientes ya existe la pestaña Guía del articulador (`guia.py`, `app/js/guia.js`).

## Verificación
- Implantes: `python verificadores/implantes.py caso.json` — pared, ápice, conducto y separación contra `minimos.json`.
- Guía: sin verificador fijo todavía. Informar penetración en hueso, retiro libre, diámetro y ángulo de cada orificio.
- Referencia: `referencia/caso-469`.

## Errores conocidos
- «97 % de la superficie del implante dentro del hueso» se veía bien y dejaba 0 mm de pared junto a la cresta.
- El enfilado que no usa el eje de los cóndilos queda rodado al montarlo (4.7° en el 469).
- Con la zona de contacto en 4 mm, el articulador dice «Faltan las arcadas» si son de hueso: usar 8 mm.
- El hueso anterior superior puede no permitir que el tornillo salga por el diente: decirlo, no forzarlo.

## Falta
- Marcas desde una página (curva, conducto) en lugar de números dentro del código.
- Que los pasos de enfilado, búsqueda y guía lean `caso.json`.
- Verificador de la guía. Segundo caso de referencia.
