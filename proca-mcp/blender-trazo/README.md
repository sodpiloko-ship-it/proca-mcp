# PROCA R · Trazo — dibujar el removible sobre el modelo (Blender)

Interfaz de dibujo para el diseño PPR. Dibujas sobre el modelo; los trazos se pegan a la superficie y se
entregan a PROCA R **en su formato** (mm, mismo marco que la capa STL del caso). R sigue siendo el motor;
Blender solo es la superficie de dibujo (no se reactiva como motor, ver `PROCA-MCP.md` §Qué NO tocar).

Última revisión: 2026-11-05 · Blender 5.2 · `proca_trazo.py` (un solo archivo, v0.2).

## Conexión en vivo con el LLM (v0.2)

El add-on abre un **puente TCP en 127.0.0.1** dentro de Blender y el hub `proca-mcp/hub.mjs` lo expone al LLM como `trazo_*`
(estado, cargar modelo, vista PNG, sondear superficie, crear/listar/borrar trazos, documento, proponer a R).
`Abrir-Trazo.cmd` lo conecta solo; a mano: panel **LLM · PROCA MCP > Conectar con el LLM**. Puerto y token de sesión en
`%LOCALAPPDATA%\PROCA\Trazo\puente.json`. Juego **cerrado** de órdenes (sin ejecutar código), todo en el hilo principal
(`bpy.app.timers`). El agente solo **propone** (versión `ia:*` en R); el humano aplica con «Enviar a PROCA R».
Detalle y prueba: `../README.md`, `tests/test_puente.py`.

## Interfaz web ligera (splines con la previsualización de R) → Blender

`python trazo_web.py` (stdlib, 127.0.0.1:8845; en el panel de la app: `preview_start trazo-web`) o, desde Blender,
panel PROCA R > **Abrir interfaz web**. Es la herramienta de curvas/mallas de R sin R: **no usa las capas de
bloqueo ni de trabajo**, solo el modelo original que abras.

- **Splines**: clic = punto de control (curva Catmull-Rom centrípeta que sigue la superficie); Enter termina.
  Clic en un trazo lo selecciona y muestra sus puntos: arrástralos; **Mayús+clic** en el trazo añade un punto;
  **Supr/Retroceso** quita el punto seleccionado; botón derecho gira, central mueve, rueda acerca.
- **Medidas como en R**: Ctrl+rueda = ancho del punto, Alt+rueda = alto; sliders de ancho/alto (por punto o todo el trazo),
  perfil, tamaño del gancho, grosor y rampa de borde de la placa, cerrar curva.
- **Previsualización = geometría de R**: la web importa los módulos de R desde `proca-r/app/public` (servidos en `/r/`):
  `tubeGeometry`/`tubeSpline` (ganchos, descansos, conectores, barras, curvas, terminación), `buildPalatalInSurfaceFrame` +
  `palatalGeometry` (placa con grosor/rampa; si R no puede proyectar, muestra su mismo mensaje), `projectSurfacePoint`,
  `setCurveDimension`. Sin copias: si R cambia, la web cambia.
- **Valores por defecto y validación = los de R**: `POST /api/normalizar` llama al `components()` / `finish_lines()` del
  `server.py` de R (se importa sin arrancar nada). Lo que se guarda ya está normalizado.
- **Guardar para Blender** escribe `%LOCALAPPDATA%\PROCA\Trazo\trazos.json` (`PROCA_TRAZO_DIR` lo cambia). En Blender:
  **Importar trazos de la web** (reemplaza los trazos; carga el mismo STL). Los puntos son los de control; el grosor se ve con el
  bisel de la curva; las medidas de R (`pointWidths`, `thickness`, …) viajan en el objeto y vuelven al exportar a R
  (si cambias el número de puntos, las medidas por punto se descartan). **Recuperar guardado** en la web vuelve a abrirlos.
- Demo: `demo/paladar-sintetico.stl` (paladar abovedado con reborde; sintético, sin PHI).

## Uso (add-on en Blender)

1. Abre PROCA R (`Abrir-PROCA-R.cmd`) con el caso listo (capa Trabajo/alivio calculada si quieres dibujar sobre ella).
2. `Abrir-Trazo.cmd` (o Blender > Preferences > Add-ons > Install from Disk > `proca_trazo.py`). Panel: vista 3D, tecla **N**, pestaña **PROCA R**.
3. **Modelo**: «Cargar modelo desde R» (trae Trabajo, si no Original). R exige cuenta con licencia para exportar el STL: pega tu token en las preferencias del add-on, o usa «Cargar STL» con el `original.stl`/`alivio.stl` de la carpeta del caso. **No cargues el escaneo crudo**: R lo reorienta al importar y los puntos no coincidirían.
4. **Dibujar**: elige el tipo y pulsa *Dibujar*. Clic = punto (los tramos siguen la superficie); arrastrar = trazo libre; **Enter / clic derecho** termina; **Retroceso** quita el último punto; **Esc** cancela; rueda y botón central navegan.
5. **Entregar**: «Enviar a PROCA R» fusiona con el diseño del caso (reemplaza solo lo que empieza por `trazo-`, no toca lo demás; R guarda historial). O «Guardar trazos (JSON)» para que el LLM lo lea.

| Tipo en Blender | Va a R como | Notas |
|---|---|---|
| Placa / conector mayor | `components` `placa` cerrada, `boundaryMode: polyline` | hasta 2000 puntos |
| Gancho | `gancho` abierta | hasta 200 puntos |
| Descanso, conector menor, barra, curva | mismo tipo, abierta (o cerrada si lo marcas) | hasta 200 puntos |
| Línea de terminación | `finishLines` | R la dibuja sobre la unión (etapa Terminación) |

R solo conserva `tooth` en pónticos; el diente que anotes viaja en `anotaciones` del JSON exportado.

## Qué está verificado (2026-11-05)

- Arcada **sintética** (no PHI) importada a una instancia temporal de R: el STL de la capa coincide con las
  `bounds` de R al 0.001 mm; placa de 123 puntos, gancho y terminación de 17 aceptados por el validador de R
  y guardados (revisión 1 → 2); desviación a la superficie ≤ 3e-6 mm.
- El operador modal (clic, arrastre, Enter, vista previa) corrió en la GUI real de Blender con eventos simulados: 1 trazo de 85 puntos, vista previa limpia.
- La puerta de licencia de exportación responde con mensaje claro (401 → instrucciones).
- Web v2 (2026-11-05, panel del navegador de la app, demo `paladar-sintetico.stl`, 21 420 triángulos): gancho de 5 puntos
  (2 784 triángulos) y placa de 6 puntos (16 036 triángulos) construidos con la geometría de R; arrastrar un punto lo
  mueve y reconstruye; Mayús+clic inserta (las medidas por punto siguen: 4→5 anchos); Supr quita; ancho por punto
  `[1.2,1.2,2.4,1.2]`; `/api/normalizar` valida con R; Blender importa con las medidas y el re-export lo vuelve a aceptar R.
  Con el demo anterior (banda en herradura) R rechazó la placa con su error «Grosor perpendicular… alineación insuficiente»:
  es la validación de R, no un fallo de la web. Los eventos fueron de puntero simulados; sin mouse real ni caso clínico.

## Pendiente / límites

- Los trazos se dibujan sobre la capa que cargues; R no los re-proyecta por ti: si cambias el bloqueo o el alivio, vuelve a cargar y redibuja o ajusta.
- Terminación debería dibujarse sobre la capa `estructura` (post-unión): cárgala con «Cargar STL».
- Sin anchos/alturas por punto ni ventanas dentro de placas (R los acepta; falta UI).
- Sin probar con un caso clínico real (PHI): hazlo tú con tu licencia.
