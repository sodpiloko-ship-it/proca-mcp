# Arquitectura de la base de procesos de PROCA Connect

> Versión 0.1 · 2026-12-19. Sirve a Claude, Codex y a los modelos que vengan.

## La idea
Un modelo nuevo no necesita que le dicten cada paso. Necesita saber **qué se quiere lograr, con qué datos, qué no puede
decidir solo y cómo se comprueba que quedó bien.** Por eso aquí el **contrato es fijo y el método es reemplazable**: los
programas son ejemplos; la verificación es la que manda. Si un modelo encuentra una forma mejor y pasa la verificación,
esa forma se adopta.

## Capas
| Capa | Dónde | Cambia | Quién la cambia |
|---|---|---|---|
| 1. Principios | `principios.md` | casi nunca | una persona |
| 2. Mínimos | `minimos.json` | cuando hay evidencia nueva | una persona |
| 3. Verificadores (código fijo) | `verificadores/` | cuando una prueba lo pide | se propone y una persona aprueba |
| 4. Procesos | `procesos/*.md` + `indice.json` | con cada caso | se propone y una persona aprueba |
| 5. Aprendizajes | `aprendizajes/registro.jsonl` | todo el tiempo | cualquier modelo o persona agrega |
| 6. Casos de referencia | `referencia/` | al ganar un caso bueno | se propone y una persona aprueba |

Debajo están las **herramientas** que ya existen (articulador, fija, corona, guarda, Trazo), que se conectan por MCP.
MCP es sólo el enchufe: el conocimiento son archivos de texto que cualquier asistente puede leer.

## Cómo entra un asistente
- **Con acceso a archivos (Claude Code, Codex):** abre `conocimiento/AGENTS.md` (Claude lo recibe por `CLAUDE.md`).
- **Sólo con herramientas:** `connect_procesos` → `connect_proceso` → trabaja → `connect_aprendizaje`.

Las dos puertas leen los mismos archivos. No hay dos versiones que mantener.

## Cómo mejora
```
caso real → algo falla o sale mejor → aprendizaje (estado «propuesto»)
          → cambio propuesto a un proceso, un mínimo o un verificador
          → python probar.py  (los casos de referencia deben seguir pasando)
          → una persona aprueba → sube la versión en indice.json → aprendizaje «incorporado»
```
Un aprendizaje que se repite debe terminar en un **verificador**, no en otro párrafo: lo que comprueba el código no
depende de que el modelo se acuerde.

Un asistente **nunca** cambia un mínimo, un verificador o un caso de referencia para que su trabajo pase.

## Cómo llega un modelo nuevo
1. Corre `probar.py`: confirma que la instalación mide igual que antes.
2. Resuelve un caso de referencia con su propio método.
3. Se compara contra `esperado.json` y contra los mínimos. Si pasa y es mejor (más simple, más rápido, más casos),
   propone reemplazar el programa de ejemplo. Los contratos no se tocan.

## Qué falta (en este orden)
1. Que `guia-quirurgica` corra desde un `caso.json` en todos sus pasos (hoy sólo la medición de implantes).
2. Un segundo caso de referencia: con uno solo no se sabe qué es regla y qué es casualidad del caso.
3. Verificadores para la guía generada (penetración, asiento, orificios) y para el fijo.
4. Que el aprendizaje «propuesto» aparezca en el panel de Connect para aprobarlo con un botón.
