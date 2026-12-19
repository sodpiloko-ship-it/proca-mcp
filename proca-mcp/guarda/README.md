# PROCA Guarda — guarda oclusal superior desde el LLM (`guarda_*`)

Estado: **experimental** (2026-12-18). Evidencia digital; no validada en clínica ni impresa.

Patrón del articulador y de corona: **el sistema propone y verifica → el humano valida → se genera.**

| Archivo | Qué es |
|---|---|
| `motor.mjs` | Geometría (alturas sobre el plano oclusal, paso 0.25 mm) y verificación. Importa el motor de `articulador-doble-bisagra/app/js` (mallas, arcada, motor, oclusión, mat, volumen) por URL de archivo; `PROCA_ARTICULADOR_DIR` lo cambia. |
| `servidor.mjs` | Servidor local 127.0.0.1 (puerto 8856, `PROCA_GUARDA_PORT`; salida `out/` o `PROCA_GUARDA_OUT`). Caso en memoria. |
| `cbct.mjs` | Cóndilos desde el CBCT del caso del articulador (reusa `volumen.js`: reducir, buscarCondilos, guiaEminencia). |
| `vista.mjs` | PNG sin dependencias (z-buffer, fuente 3×5, regla de 5 mm). |
| `index.html`, `app.js` | La página: three.js de `../corona/vendor`, excursiones, contorno arrastrable, validar y generar. Sin bucle rAF: `window.__guarda.dibujar()`. |
| `../ns/guarda.mjs` | Namespace del hub. |
| `../tests/prueba_guarda.mjs` | 16 comprobaciones por stdio (`PROCA_GUARDA_PORT=8866 node tests/prueba_guarda.mjs`, ≈1 min). |

## Cómo se construye

- Marco: plano oclusal de la arcada superior (u anterior, w izquierda, h hacia la superior).
- **Intaglio** T = min(U − alivio, cobertura), U = la superior vista desde abajo (filtro mínimo 3×3) → sin retenciones por construcción.
- **Contorno**: U ≤ cobertura, cierre de 2 mm, mayor componente, dilatación `pared`; spline Catmull-Rom cerrada de puntos de control.
- **Mesa**: cierre con bola de `radio_mesa` sobre las partes oclusales posteriores de la inferior (h > −3); anteriores asentados.
- **Apertura**: búsqueda binaria del ángulo de bisagra para que T − espesor_min ≥ mesa; luego barrido del arco de cierre (0.5° a 10°) para que nada estorbe; el flanco se recorta donde mide < 0.9 mm.
- **Rampas** canina D (43), canina I (33) y anterior (31/41) sobre el recorrido medido de la punta guía, huella redondeada (coseno), nunca más cerca que Lc + 0.1 en céntrica.
- **Verificación** con `Oclusion` del articulador (g0 = 0): contactos por diente, guía e interferencias por excursión, desoclusión posterior (10.º hueco más chico de premolares/molares), espesor, malla cerrada.
- **Criterios** para generar: hermética, espesor de mesa, borde ≥ 0.9, posteriores bilaterales en céntrica, desoclusión ≥ 0.3 mm a 2 mm de recorrido condilar (si hay rampas).
- **Huella** = sha256(caso, opciones, contorno, cóndilos)[:12]; cualquier cambio invalida la validación.

## Caso de demostración

Figshare 265 (Xiang Li 2024, doi:10.6084/m9.figshare.26965903, CC BY 4.0) = caso del articulador `20261217-171036-8f76`.
Con opciones por omisión (mesa 1.5 mm, 2026-12-18): 3.49° (incisal 5.16 mm, molares 2.92 mm; decide 47), 7.08 ml cerrada,
14 dientes con contacto, desoclusión a 2 mm: protrusiva 0.65, lat D 1.59, lat I 1.93 mm. CBCT: radios 4.2/5.5 mm,
DIC 98.6 mm; con esa bisagra 5.27° (medido con la mesa anterior de 2 mm). Eminencia 24°/48° = estimación sin Frankfort: revisar.

## Límites conocidos

Sólo superior; paredes verticales a la inserción; rampas por reglas; `proponer` tarda ≈ 12 s; el contorno que llega de Trazo
se toma en planta (u, w). La validación en la página se distingue por el encabezado `X-Origen: pagina` (403 sin él).
