# PROCA Fresado

CAM propio de PROCA para fresadoras Roland DGSHAPE DWX en seco. **MVP en simulación: ningún programa está validado en máquina.**

## Qué hace

Entra el STL de cada restauración (tamaño final). Sale, sin paso de inicio:

1. **Colocación por reglas** en el disco multicapa: las unidades de un trabajo comparten inclinación (plano de sonrisa paralelo a las capas) y altura (relación vertical de boca); XY y giro sobre el eje del disco quedan libres.
2. **Trayectorias** por dos caras a lo largo del eje de inserción de cada unidad: desbaste, semiacabado, acabado con pasada cruzada en paredes, resto fino y corte de conectores con la misma fresa.
3. **Programa NC** para DWX-53D / 52D, sólo con el eje A.
4. **Simulación del programa escrito**: se vuelve a leer el texto y se barre la fresa sobre el tocho.
5. **Informe de reglas** (✓ cumple · ✗ no cumple · · por confirmar), STL de referencia de la colocación y de cada capa, y cotas para replicar a mano.

## Usarlo

| Desde | Cómo |
|---|---|
| El LLM (hub) | `fresado_trabajo` (define unidades y disco; devuelve colocación y reglas; lo demás se genera solo) → `fresado_estado` → `fresado_pagina` |
| La página | `node proca-mcp/fresado/servidor.mjs` y abrir `http://127.0.0.1:8854/`; soltar los STL |
| Línea de comandos | `node proca-mcp/fresado/cli.mjs a.stl b.stl --grosor 18 --sonrisa 0,0,1` |
| Demo sintética | `node proca-mcp/fresado/demo.mjs` crea tres coronas sintéticas en `fresado/demo/` |
| Pruebas | `node --test proca-mcp/fresado/fresado.test.mjs` |

## Marcos de referencia

- **STL**: el del archivo, mm finales.
- **Disco**: origen en el centro, Z = eje del disco, +Z = cara superior (capa incisal), mm de disco crudo. `p_disco = escala·rotacion·p_stl + traslacion` (los tres vienen en cada unidad de la colocación).
- **Montaje**: uno por unidad y cara; la fresa baja por +Z. Arriba = oclusal, abajo = asiento.
- **Máquina** (supuesto): X a lo largo del eje A; al girar A el ángulo a, un punto del disco p queda en `RotX(a)·p`.

## Reglas

Colocación: eje de inserción (estimado → por confirmar), plano de sonrisa (si no viene del diseño → por confirmar), ligadura del grupo, cabe en el grosor, inclinación dentro del recorrido, cabe en el disco, transición de color en su franja, punto crítico en capa resistente, disco con ficha real.
Trayectorias: conectores lejos del margen, fuera de contactos y de la cara visible, repartidos; fresable con la fresa más chica (asiento y oclusal); cuello libre de cada fresa.
Simulación: el programa no invade, rápidos fuera del material, foso abierto, conectores como se diseñaron, superficie dentro de tolerancia.
Siempre «por confirmar» hasta tener máquina: salida validada, avances calibrados.

## Lo que NO es todavía

Sin eje B ni 5 ejes simultáneos · sin montajes adicionales para retenciones · sin colisión de portafresas (sólo cuello libre) · sin anidado entre trabajos · avances fijos · discos y avances de ejemplo · cinemática de la máquina sin medir.
Los seis supuestos de la máquina están en `catalogo/maquinas.json` (`sinConfirmar`) y se repiten en el LEEME de cada programa.

## Datos

- Entradas soltadas en la página: `%LOCALAPPDATA%\PROCA\fresado\casos\<sesión>\`.
- Resultados de la página: `%LOCALAPPDATA%\PROCA\fresado\trabajos\<nombre>-v<n>-<sello>\` (una carpeta por recálculo; no se borran solas).
- Por línea de comandos: `fresado-<nombre>` junto al primer STL, o `--salida`. Nunca sobrescribe: si la carpeta existe, añade fecha y hora.
- Las mallas pueden ser de pacientes: el servicio sólo escucha en 127.0.0.1 y sólo sirve lo que se le dio o generó.
