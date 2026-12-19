# Restauraciones: corona, fijo, carilla y provisional

## Objetivo
Una restauración cerrada, medida y revisada en el articulador, con lo que no se comprobó dicho por escrito.

## Entradas
Escaneo de trabajo y antagonista en mordida; margen; material. CBCT o registros si se quiere que los movimientos
sean de la persona y no promedio.

## La persona confirma
Diente, margen, escala del escaneo, registro intermaxilar, anatomía y entrega.

## Contrato
Margen como curva sobre el escaneo → pieza sólida de una sola parte → verificación por zona → versión guardada.

## Cómo se ha hecho
**Las reglas obligatorias de geometría, espesor, oclusión y medición viven en un solo sitio:**
`articulador-doble-bisagra/diseno/reglas.md` (MCP `articulador`: `diseno_reglas`). Léelas antes; no se copian aquí.

| Necesidad | Herramientas |
|---|---|
| Varias piezas en una orden | `fija_registrar_unidades`, `fija_disenar_unidades`, `fija_verificar` |
| Corona y fijo de 3 con validación | `corona_proponer` … `corona_generar` |
| Coronas con anatomía propia | `diseno_medir`, `diseno_generar`, `diseno_verificar` |
| Revisar en el articulador | `leer_caso`, `analizar`, `mover`, `captura` |

## Verificación
`diseno_verificar` o `fija_verificar`. Si dice «falla», no se entrega. Excursiones con `analizar`.
Sin antagonista: «oclusión sin comprobar».

## Errores conocidos
- `fija` no detecta el margen de un diente sin preparar; un trazo que no sigue el escaneo se rechaza.
- La corona de biblioteca usa la anatomía de una instalación de prueba de bibliotecas comerciales: no se publica ni se entrega como propia.
- Crear el caso del articulador no tiene herramienta: se usa la interfaz local.

## Falta
Caso de referencia con valores esperados. Margen en diente sin preparar. Paso directo de fija al articulador.
