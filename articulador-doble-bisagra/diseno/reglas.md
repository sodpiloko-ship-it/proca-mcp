# Reglas para generar y entregar una restauración sin errores

Obligatorias. Salen de lo que se pagó con trabajo (coronas 45, 35 y 36, carillas 12-22) y de los criterios de la bitácora de Codex del 16-dic-2026. Las cumple el generador y las comprueba `validador.py` (`diseno_verificar` en el MCP): **si el validador dice «falla», no se entrega.**

## Niveles de evidencia (siempre uno de tres)
1. **reportado**: alguien lo dijo o lo midió en otro lado y aquí no se volvió a medir.
2. **digital**: lo comprobó este validador sobre el STL. Es lo máximo que da esta herramienta.
3. **físico**: se imprimió, se fresó o se probó en boca/modelo. Nada de lo de hoy llega aquí.

Nunca se presenta un dato digital como físico ni un promedio como medido en el paciente.

## Geometría
1. **Cemento Y compensación de fresa, siempre.** Cemento: 15 µm en el margen, 60 µm a 1 mm y más, rampa de 1 mm. Fresa Ø1.0 mm con tolerancia 0.1 mm. No es opcional.
2. **Sin picos ni astillas.** Prueba de pliegue (`pliegues` fuera del filo del margen = 0). Los números no vieron una astilla que el render sí: **mira siempre el render**.
3. **El margen no es plano.** Se mide la distancia al margen (curva real), nunca la altura sobre el punto más bajo. Si no hay curva entregada, el validador la estima del filo del STL y avisa.
4. **Tres cosas independientes:** eje de inserción, espacio de cemento y espesor de pared. Cambiar una no mueve las otras.
5. **Sin socavados** respecto al eje de inserción: el radio no disminuye al bajar por el eje.
6. **Sólido cerrado y orientado, una sola pieza.** Sin eso no hay distancia firmada confiable.
7. **Emergencia continua**: la corona sale por la pared de la preparación sin escalón ni sobrecontorno (revisar en cortes cervicales superpuestos con la preparación, todo el perímetro).

## Espesor: nunca un solo número
Se informa por zona, con la ubicación (XYZ) y la distancia al margen:
- **cervical**: dentro de 0.55 mm del margen. Va aparte y es el filo, así que es delgada por diseño; se revisa su continuidad.
- **rampa**: de 0.55 a 1.1 mm del margen, la pared sube a su espesor pleno.
- **oclusal** y **axial**: cuerpo. Perfil por defecto 1.0 y 0.6 mm; el laboratorio lo cambia (p. ej. zirconio fresado: objetivo 0.43 mm en 15).
- Bandas delgadas: superficie en mm² por cada 0.10 mm por debajo de 0.40 mm, por zona.

Una lectura «de 0.551 mm» sin decir la zona no vale: en OD15 el mismo diente dio 0.453, 0.551 y 0.433 mm según dónde se medía.

## Oclusión
- Con antagonista: penetración 0 (tolerancia 0.02 mm), contacto a 60 y 100 µm como área, separación mínima.
- La superficie oclusal nunca pasa del escaneo superior (recorte radial hacia el antagonista, **no** por normales: las normales cavan hoyos).
- Hay que comprobar **excursiones** (protrusiva y laterales) en el articulador, con y sin apertura correctiva, y guardar **ambos** resultados (HD5: 323 de 805 muestras con interferencia sin corregir, 0 con hasta 0.49°). Guardar la lista por pieza y posición.
- Una corona sin antagonista queda «oclusión sin comprobar», no «pasa».

## Medición correcta (errores ya cometidos)
- Distancia firmada solo contra un **sólido cerrado**; contra parches abiertos da falsos signos.
- No medir el intradós contra toda la malla inferior: crece hacia el vecino y deja un pico.
- La prueba de alcance de la fresa exige una celda de tolerancia; sin ella reporta ruido como inalcanzable.
- Al comparar dos motores, igualar primero las constantes (110 frente a 110.164 mm de distancia intercondílea).
- Un movimiento común a las dos arcadas no es movimiento de la mandíbula: tomar el maxilar de referencia. Prueba de regresión: el mismo movimiento rígido en ambas arcadas debe dar movimiento relativo cero.

## Suavizado
Suavizado compensado con protección cervical. Antes de aceptarlo: mismo trazo antes y después, comparar desplazamientos, confirmar que se conservan margen, intradós y los cambios previos. Valorar cúspides y crestas a la vista.

## Entrega
- Cada pieza diseñada es una **capa apagable** en el articulador.
- Al exportar, reabrir el STL **en posición de fresado** y medir ahí (la medición del archivo de entrega, no la del modelo en memoria).
- Registrar la prueba con `diseno_registrar`: caso, versión, entrada, parámetros, zona medida, antes y después, evidencia, decisión.
- Los datos de pacientes viven solo en `casos/` (fuera de git). Los scripts por caso no llevan rutas fijas.
- Nada de esto está validado clínica ni físicamente. No se diagnostica.
