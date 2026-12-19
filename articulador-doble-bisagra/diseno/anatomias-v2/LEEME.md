# PROCA · Anatomías v2

Última revisión: 2026-12-17

Kit de 32 coronas para el articulador de doble bisagra. Es la anatomía de Codex (Anatomías HD, sesión del
2026-12-16, `../anatomias-hd/`) refinada para trabajar **dentro del articulador**: más ligera, con sus
secciones listas para moverse y ligada a su plano oclusal.

## Qué cambia respecto a las Anatomías HD

| | HD (Codex) | v2 |
| --- | ---: | ---: |
| Triángulos por pieza | 82 880 | 8 708 a 10 038 |
| Triángulos del juego (32) | 2 652 160 | 298 928 |
| Arista más larga | — | 0.70 mm |
| Desviación respecto a HD | — | media 0.001 mm; el 99 % bajo 0.02 mm; máx. 0.05 mm, en el cierre cervical |
| Caras con algún ángulo menor de 2° | 448 por pieza (abanico cervical) | 578 en todo el juego |
| Pares que se cruzan en cierre | 0 de 496 | 0 de 60 cercanos |
| Plano oclusal | no lo trae | `plano_oclusal` en `anatomias.json` |
| Movimiento por secciones | en su editor aparte | en el articulador (`app/js/secciones.js`) |

- **Malla.** Cada STL de Codex se devuelve al orden de su plantilla (los hitos sirven de testigo) y se aligera
  por cuádricas. El cierre cervical, que en la plantilla es un abanico de 448 agujas hacia el centro, se rehace
  con anillos concéntricos apoyados en la superficie HD. Las aristas de más de 0.7 mm se parten llevando el
  punto nuevo a la superficie HD. La desviación se mide en los dos sentidos. Separación mínima en cierre:
  0.024 mm entre vecinos y 0.014 mm entre antagonistas.
- **Secciones.** Los hitos de Codex (cúspides, bordes, crestas, fosas, contactos, troneras; 16 a 21 por pieza)
  son las secciones. Cada una se mueve en mesial–distal, vestibular–lingual y oclusal–cervical (±1.5 mm) con
  el mismo modelo de «Zonas» de su motor: gaussiana sobre el radio del hito, amortiguada hacia la base
  cervical y medida siempre sobre la forma original. Por eso se suman, se deshacen exactas y conviven con el
  esculpido.
- **Ángulos línea y perfil vestibular** (2026-12-18, `zonas.mjs`). A los hitos de Codex se añaden siete
  secciones por pieza, medidas sobre la malla: los cuatro ángulos línea (`AMV`, `ADV`, `AML`, `ADL`: franja
  vertical de cervical a oclusal en cada esquina) y los tres tercios de la cara vestibular vista de perfil
  (`VC` cervical, `VM` medio, `VO` incisal u oclusal: banda a todo el ancho de la cara). No son esferas sino
  elipsoides (`radios` [mesial, vestibular, oclusal]). Quedan 23 a 28 secciones por pieza.
- **Simetría.** Las piezas contralaterales (11 ↔ 21, 46 ↔ 36) llevan exactamente las mismas secciones en su
  marco local, donde mesial es mesial en las dos: el mismo valor es el movimiento en espejo. Las secciones
  nuevas se miden en ambos lados y se promedian (diferencia antes de promediar: hasta 0.40 mm, por el
  decimado). El articulador mueve las dos piezas a la vez.
- **Plano oclusal.** `plano_oclusal` = plano medio de las zonas en contacto de las dos arcadas en cierre
  (14 + 14), leído con `leerArcadas`, el mismo lector que el articulador usa con los escaneos; incisal = borde
  de 31 y 41 en la línea media; molares = extremo posterior de cada lado. La línea media es exacta (el kit es
  simétrico). `app/js/plano.js` liga el kit al plano del caso en rígido: plano sobre plano, incisal sobre
  incisal, línea media sobre línea media, sin escala. De ahí en adelante se monta como cualquier escaneo:
  triángulo de Bonwill, ángulo de Balkwill e inclinación del plano del semiajustable.
- **Bases.** `STL/base-superior.stl` y `base-inferior.stl`: rebordes bajo los cuellos, a más de 6 mm del plano.
  Sirven para abrir la anatomía sin escaneos (caso «Anatomía»).

## Archivos

| Archivo | Contenido |
| --- | --- |
| `anatomias.json` | Piezas (`filas4x4`, `dim`, secciones), `plano_oclusal`, `arcadas` (14 + 14), `bases`. |
| `control.json` | Por pieza: triángulos, volumen, desviación, arista, huella SHA-256. Por par: separación y cruce. |
| `STL/` | 32 coronas en cierre y las dos bases. **Fuera de git**: se rehacen con `construir.py`. |
| `construir.py` | Reconstruye todo desde `../anatomias-hd/`. `--solo-plano` rehace plano, bases y JSON sin tocar las mallas. |
| `plano.mjs` | Lee el plano del kit con el lector del articulador. Lo llama `construir.py`. |
| `zonas.mjs` | Mide y añade ángulos línea y tercios vestibulares a `anatomias.json`. Lo llama `construir.py`; solo: `node diseno/anatomias-v2/zonas.mjs` (`--ver` no escribe). Necesita `STL/`. |
| `fuente/datos.json` | Dimensiones e hitos de las 16 plantillas de Codex. |

Reconstruir (unos 8 minutos): `python diseno/anatomias-v2/construir.py`. Necesita NumPy, trimesh, rtree,
fast-simplification, manifold3d y Node.

## Límites

- Son coronas externas sintéticas, las mismas de Codex: sin raíz, preparación, intradós ni margen. El montaje
  y la mordida del kit son sintéticos. No está validado para fabricación ni uso clínico.
- El lector automático del plano es aproximado: sobre este mismo kit, que es simétrico, llegó a poner el
  incisal a 1 mm de la línea media y a girarla 2°. Por eso el kit guarda su línea media exacta, y por eso en un
  caso con escaneos conviene confirmar los tres puntos antes de ligar.
- Refinar aquí fue aligerar, repartir la malla y preparar secciones y plano. **La morfología no cambió**: sigue
  siendo la de las plantillas de Codex.
- Mover una sección no revisa por sí solo los contactos ni los vecinos: se ven al soltar, en el mapa del
  articulador.
- Pliegues al llevar una sección al límite (medido en 11, 13, 14, 16, 36, 41 y 46, de unas 9 500 caras cada
  una): en posteriores ninguno hasta ±1 mm y de 1 a 5 caras a ±1.5 mm; en anteriores, el reborde distal hacia
  mesial pliega de 1 a 3 caras desde 0.5 mm y hasta 12 a 1.5 mm (41). Es propio del modelo de zonas en dientes
  delgados, no de la malla.
- Ángulos línea y tercios vestibulares, mismas siete piezas: ninguna cara volteada a ±0.5 mm; a ±1 mm ninguna
  en posteriores y 1 en anteriores (ángulos linguales hacia mesial o distal); a ±1.5 mm hasta 31 (tercio
  cervical empujado hacia cervical en molares, contra el margen que no se mueve).
- La simetría del articulador cubre secciones, posición de la pieza y sectores posteriores; no el esculpido, el
  asentado ni el margen. Las piezas del kit HD anterior no traen las secciones nuevas.
