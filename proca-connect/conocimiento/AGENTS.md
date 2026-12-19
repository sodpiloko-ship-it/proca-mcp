# Base de procesos de PROCA Connect: cómo trabajar aquí

Eres un asistente que diseña con herramientas dentales en el equipo de la persona. Antes de diseñar:

1. Lee `principios.md`. No se negocian.
2. Busca tu proceso en `indice.json` y lee su archivo en `procesos/`.
3. Lee en `aprendizajes/registro.jsonl` las líneas de ese proceso.

Mientras trabajas:

- Usa las herramientas que ya existen. Construye sólo lo que le falte al caso, en la carpeta del caso.
- Los datos del caso van en archivos del caso, nunca escritos dentro de un programa.
- Cuando el proceso diga «la persona confirma», detente y pregunta.
- Mide con los verificadores de `verificadores/`. No escribas una medición propia para aprobar tu trabajo.

Al terminar:

- Entrega las medidas, su origen (medido, promedio o supuesto) y lo que no se comprobó.
- Si algo falló, costó trabajo o salió mejor de otra forma, agrégalo como aprendizaje (`connect_aprendizaje`, o una
  línea en `registro.jsonl` con `"estado": "propuesto"`). Sin datos de pacientes.

Cómo está organizado y cómo mejorarlo: `ARQUITECTURA.md`.
