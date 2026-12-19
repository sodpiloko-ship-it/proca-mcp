# PROCA Connect

Panel local que abre los módulos de diseño de PROCA en este equipo y los conecta con el LLM por MCP.
Un icono en la bandeja, una página en `http://127.0.0.1:48831/` y un mapa (`modulos.json`) del que sale todo lo demás.


## Instalar

Doble clic en `Instalar-PROCA-Connect.cmd`. No pide permisos de administrador y no copia nada: registra la carpeta donde está.

| Opción | Qué hace |
|---|---|
| 1 | Accesos en el menú Inicio y en Inicio de Windows, configuración MCP, enciende Connect y abre el panel |
| 2 | Igual, sin arrancar con Windows |
| 3 | Retira los accesos que apuntan a esta carpeta. No borra casos ni módulos |
| 4 | Sólo revisa el equipo y escribe la configuración MCP. No crea accesos ni enciende nada |

Requisitos: Windows, Python 3.10 o posterior. Cada módulo declara lo suyo (Flask, Node 22, Blender) y el instalador dice cuál falta; un módulo sin requisitos aparece en el panel como «Falta instalar» y no bloquea a los demás.

Si mueves la carpeta, vuelve a ejecutar el instalador: los accesos y la configuración MCP llevan rutas absolutas.

**Conectar el asistente:** el instalador escribe `estado/proca-connect.mcp.json`. Copia sus entradas a `mcpServers` del cliente (Claude, Codex) y recarga. Trae `proca-mcp` (el hub más `connect_modulos` y `connect_abrir`) y el MCP propio de cada módulo que lo declare (hoy `articulador`).

## Base de procesos (2026-12-19)

`conocimiento/` es lo que guía al asistente, sea Claude o Codex: principios, mínimos, verificadores fijos, procesos versionados, aprendizajes y casos de referencia. El diseño y la forma de mejorarlo están en `conocimiento/ARQUITECTURA.md`.

- Con acceso a archivos: abrir `conocimiento/` en Claude Code o Codex (`AGENTS.md`; Claude lo recibe por `CLAUDE.md`).
- Sólo con herramientas: `connect_procesos`, `connect_proceso`, `connect_aprendizaje`, `connect_verificar_implantes`.
- Comprobación: `python conocimiento/probar.py`. Después de cambiar un proceso, un mínimo o un verificador, y al estrenar un modelo.
- Conectar solo: `python instalar.py --registrar` escribe la conexión en Codex y en Claude Desktop, guarda copia de lo anterior y no pisa entradas de otra instalación.

## Archivos

| Archivo | Papel |
|---|---|
| `modulos.json` | **El mapa.** Áreas, módulos, estado, cómo se abre cada uno, qué requiere y su MCP |
| `connect.py` | Panel HTTP, apertura de módulos y línea de comandos (`--serve`, `--open`, `url`, `mcp`, `estado`, `verificar`) |
| `connect.html` | La página del panel. Se pinta desde `/estado` |
| `connect.mjs` | Entrada MCP: carga el hub y le añade las herramientas de Connect |
| `tray.cs` → `ConnectTray.exe` | Icono de la bandeja. Su menú sale de `/bandeja`. Se compila al instalar |
| `instalar.py` + `Instalar-PROCA-Connect.cmd` | Instalador |
| `pruebas/prueba_connect.py` | Prueba de punta a punta en puerto y carpeta temporales |
| `local.json` (opcional, sin versionar) | Ajustes de este equipo. Ver `local.ejemplo.json` |
| `estado/` (sin versionar) | Registros (`connect.log`, `<módulo>.log`), `instalacion.json` y la configuración MCP |

## Añadir un módulo

1. Que el módulo cumpla el contrato: **un programa que recibe un puerto y sirve en 127.0.0.1**. Cualquier lenguaje.
2. Añadir su entrada a `modulos.json`.
3. `python connect.py verificar` y `python pruebas/prueba_connect.py`.

No se toca `connect.py`, el panel, la bandeja ni el instalador.

```json
{
  "id": "guarda",                      // minúsculas, números y guiones. Es su ruta: /abrir/guarda
  "alias": ["ferula"],                 // opcional: otras rutas que llevan al mismo módulo
  "area": "guardas",                   // una de «areas»
  "nombre": "Guarda oclusal",
  "resumen": "Una línea para la tarjeta del panel.",
  "estado": "activo",                  // activo | experimental | pendiente | retirado
  "tipo": "web",                       // web (con puerto) | programa (se lanza y ya)
  "origen": "proca-guarda",            // carpeta, relativa a la que contiene a proca-connect, o absoluta
  "comando": ["{python}", "servidor.py", "{puerto}"],   // fichas: {python} {node} {blender} {puerto}
  "salud": "/",                        // ruta que responde cuando ya arrancó
  "abrir": "/",                        // ruta de entrada para la persona
  "requiere": { "python": ["flask"], "node": 22, "blender": true, "archivos": ["servidor.py"] },
  "datos": "casos",                    // dónde guarda el trabajo de la persona (informativo)
  "env": { "CLAVE": "valor" },         // opcional: entorno del proceso
  "mcp": { "servidor": "guarda", "comando": ["{python}", "mcp.py"], "env": { "GUARDA_URL": "{url}" } }
}
```

- `mcp.hub` en vez de `mcp.comando` cuando sus herramientas viven en el hub (`"hub": "trazo_*"`).
- Un módulo **pendiente** no lleva `comando`: lleva `hoy` (qué existe) y `falta` (lista). El panel lo muestra «En preparación» con ese texto y el asistente lo lee con `connect_modulos`.
- Un módulo **retirado** se queda en el mapa para que nadie lo vuelva a añadir; no sale en el panel.

## Cómo funciona

- **Puertos:** Connect escucha en 48831 (`PROCA_CONNECT_PORT` lo cambia). Cada módulo recibe un puerto libre al abrirse; nadie lo escribe a mano.
- **Procesos:** cada módulo es un proceso aparte. Si uno falla no tira a los demás, y su salida queda en `estado/<id>.log`. Todos cuelgan de un objeto de trabajo de Windows: al cerrar o matar Connect, mueren con él.
- **Sólo local:** escucha en 127.0.0.1, exige el `Host` propio, rechaza peticiones de otros orígenes y no se deja enmarcar. No hay cuentas ni red.
- **Dos copias:** si otro Connect ya ocupa el puerto (otra carpeta, o el piloto de Codex), lo dice y no arranca encima.

El estado de cada módulo está en `modulos.json`.
