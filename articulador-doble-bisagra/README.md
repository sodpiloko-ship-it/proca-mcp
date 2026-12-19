# Articulador virtual de doble bisagra


Monta las arcadas de un paciente, las mueve con dos cóndilos independientes y calcula los contactos en vivo. Acepta escaneos (STL, PLY, OBJ), registros de mordida excéntricos y CBCT (DICOM). Un LLM conectado lee el caso, mide y propone ajustes que la persona aprueba.

**Abrir:** doble clic en `abrir-articulador.bat` → http://127.0.0.1:8990. Solo escucha en este equipo.

## Cómo se arma un caso
1. **Arcadas en oclusión.** El montaje inicial se calcula solo: plano oclusal, línea media y triángulo de Bonwill.
2. **Estándar.** Parte de valores promedio. Se puede ajustar cada cóndilo por separado y guardar un estándar propio.
3. **Registros de mordida.** Protrusiva → inclinación condílea de cada lado. Lateralidad → Bennett del lado contrario.
4. **CBCT.** Tres puntos unen los escaneos al volumen; luego cóndilos, Frankfort y curva de la eminencia.
5. **Mordida.** En Contactos, «Optimizar mordida» mide el reparto del apoyo, busca una posición más estable y lista posibles excesos. Se alterna entre registrada y optimizada; los escaneos no cambian.
6. **Articulador impreso.** En la pestaña Articulador: *Mini por trayectorias* (por omisión desde 2026-12-18: guías construidas sobre las trayectorias de los cóndilos, verificadas), *Mini anterior* (sigue a los dientes) o *Cóndilos a tamaño real*.
7. **Sin escaneos:** con solo el CBCT, «Generar arcadas» separa superior e inferior y propone los cóndilos; la persona los confirma.
8. **Guía quirúrgica (simulación).** Pestaña Guía: sitio, implante, distancias a hueso, vecinos y conducto, extracción virtual y guía apoyada en dientes.
9. El botón **«n de 8 medidos en el paciente»** dice qué es dato real, qué es promedio y cómo obtener lo que falta.

## Conexión al LLM
| Vía | Requisito |
| --- | --- |
| Pestaña Asistente, Claude | Iniciar sesión una vez con `conectar-claude.bat` |
| Pestaña Asistente, Codex | Cupo en la suscripción |
| Sesión de Claude por MCP | Ya registrado como `articulador` (usuario, 2026-12-16). Necesita el articulador abierto con un caso |

Nunca usa API de pago. Al LLM le llegan números del caso, nunca el alias ni los archivos. La lectura de dientes y la captura sí envían imágenes de las arcadas, sin nombre.

## Marco y cinemática
Milímetros, mano derecha. Origen en el punto medio intercondilar; +X izquierda del paciente, +Y craneal, +Z anterior. El maxilar es fijo. Cada cóndilo gira y se traslada por su guía (ángulo, Bennett, desplazamiento inmediato o curva medida) y la distancia entre cóndilos se conserva. El cierre termina donde tocan los dientes.

## Articulador mini
Las esferas van detrás de los molares y el techo de cada guía es la superficie que recorren cuando el caso se mueve. Repite las excursiones con los dientes en contacto; **no** el arco de apertura, así que no sirve para cambiar la dimensión vertical. Cada generación mide su desviación en los dientes y avisa si pasa de 0.2 mm.

## Guía quirúrgica
Es una simulación para planear y discutir: no está validada para usarse en un paciente. Una arcada sacada de CBCT no tiene la precisión que una guía necesita. La camisa es genérica: hay que poner las medidas del sistema real.

## Articulador impreso a tamaño real
La pieza inferior lleva una esfera centrada en cada cóndilo; la superior, una guía cuya cavidad es el barrido de esa esfera por todas las posiciones que permite el caso. Se arma entrando por el frente con las piezas abiertas, y un perno evita que salga. Esfera de 10 a 14 mm según el Bennett, 0.15 mm de holgura, hasta 8 mm de recorrido y 26° de apertura. Cada generación revisa que las piezas estén cerradas, que las guías coincidan con el caso y que nada choque. **Repite los datos del caso: si un dato es promedio, el impreso también.**

## Diseño de restauraciones (`diseno/`)
Base: generador y validador de restauraciones con reglas fijas (`diseno/reglas.md`). Las bibliotecas de anatomía no vienen en el repositorio.
- `diseno/reglas.md`: reglas obligatorias para generar y entregar (cemento + fresa, sin picos, margen real, espesor por zona, evidencia).
- `diseno/validador.py`: valida el STL de **cualquier generador**: sólido cerrado, pliegues, picos, espesor por zona con ubicación, contacto/penetración con antagonista y vecinos, alcance de la fresa. Reproduce la verificación manual de 35 y 36 con ±0.04 mm.
- `diseno/generador/`: el generador de coronas (kit Anatomías HD + escaneo + margen + cemento + compensación de fresa), sin rutas fijas; `correr.py` lo ejecuta y verifica. Ver su `LEEME.md` y los límites.
- `diseno/flujo-ppr.md`: flujo de dibujo de PPR con compuertas y pruebas.
- MCP `articulador`: `diseno_reglas`, `diseno_medir` (datos por diente desde el escaneo), `diseno_generar` + `diseno_estado` (en segundo plano), `diseno_verificar`, `diseno_registrar` (bitácora de pruebas en `casos/<caso>/bitacora-pruebas.jsonl`). Funcionan sin tener el articulador abierto.
- Prueba: `python pruebas/validador_prueba.py` (geometría de verdad conocida, sin pacientes).

## Archivos
- `app/js/mordida.js` asentamiento y excesos · `app/js/impreso.js` + `impreso.py` articulador impreso
- `app/js/motor.js` doble bisagra y montaje · `oclusion.js` contactos · `arcada.js` lectura de las arcadas
- `impreso_mini.py` mini · `guia.js` + `guia.py` guía quirúrgica · `arcadascbct.js` arcadas desde CBCT · `formatos.js` NRRD, NIfTI, GIPL
- `dicom.js`, `volumen.js` CBCT · `registro.js` registros excéntricos · `sintetico.js` caso con verdad conocida
- `servidor.py`, `llm.py`, `mcp_articulador.py` · `app/acciones.json` lo que el LLM puede hacer
- `casos/` datos de pacientes, **fuera de git**
- La numeración de dientes usa `../articulador-autocolocacion/caso.py`

Pruebas: `npm test`, `python pruebas/impreso_prueba.py` y `python pruebas/validador_prueba.py`.

## Límites conocidos
- El CBCT se probó con estudios de uso libre de 3D Slicer (`casos/_cbct-libre/dental`; hoy sólo queda `PreDentalSurgery` en disco), uno sintético y, desde 2026-12-17, con el paciente 265 del conjunto de Figshare 10.6084/m9.figshare.26965903 (CC BY 4.0: CBCT NIfTI + escaneos del mismo paciente; registro 0.28/0.24 mm; ver `casos/_cbct-libre/figshare-26965903/LEEME.md`). Ninguno era DICOM de un equipo dental.
- Desde 2026-12-17 sólo una arcada nueva (superior o inferior) reinicia la lectura, los puntos, los registros de mordida y el registro al CBCT. Una restauración o carilla ya no los borra; sí reinicia la mordida optimizada y el impreso, porque cambian los contactos.
- `GET /api/casos` puede dar 500 si coincide con el guardado del caso (lectura de `caso.json` durante el reemplazo atómico en Windows); al repetir responde bien.
- El articulador impreso todavía no se ha impreso ni medido en físico: la holgura de 0.15 mm depende de la resina y la impresora.
- La guía de la eminencia es ósea: no incluye el disco.
- Los `.dcm` de 3Shape son mallas propietarias: hay que exportarlas como STL o PLY.
- No lee DICOM con JPEG 2000 ni JPEG-LS.
- Es una herramienta técnica de apoyo, no un dispositivo médico certificado.
