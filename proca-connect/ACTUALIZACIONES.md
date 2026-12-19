# Cómo se actualiza PROCA Connect (estado al 2026-12-19)

## De dónde toma el MCP cada cosa

No hay paso de publicación: el asistente lee **directamente estas carpetas de este equipo**.

| Quién | Entra por | Carga |
|---|---|---|
| Claude Code y Claude Desktop | `proca-connect/connect.mjs` | el hub de `proca-mcp/` y las herramientas `connect_*` |
| Codex | `%LOCALAPPDATA%/PROCA/R-MCP/r-llm-hub.mjs` | lo mismo, a través de `connect.mjs` |
| MCP del articulador | `articulador-doble-bisagra/mcp_articulador.py` | ese archivo |
| Páginas de los módulos | `modulos.json` (carpeta y comando de cada uno) | los archivos de la carpeta del módulo |

Cambiar un archivo aquí **ya es** actualizar este equipo. **Ningún otro equipo recibe nada**: no hay
repositorio remoto ni paquete para repartir.

## Cuándo se ve un cambio

| Cambiaste | Para verlo |
|---|---|
| Página (HTML, CSS, JS) | recargar la pestaña; si no cambia, cerrar Connect y abrirlo |
| Servidor de un módulo (`.py`, `.mjs`) | cerrar Connect y abrirlo |
| Herramientas MCP, `connect.mjs`, `modulos.json` | reiniciar el asistente (Claude o Codex) |

## Pasar una actualización

1. Hacer el cambio en la carpeta del módulo. Una página se prueba abriéndola, no sólo leyendo el código.
2. Si es de colores o formas: cambiar `ui/tema.css` (común) o `ui/modulos/<id>.css` (de una página) y correr
   `python ui/aplicar.py`. Con `--revisar` dice qué páginas quedaron atrás.
3. `python pruebas/prueba_connect.py`. Si tocaste procesos o verificadores, además `python conocimiento/probar.py`.
4. Anotarlo en `NOVEDADES.md`, en palabras de quien usa la herramienta, y subir `version` en `modulos.json`:
   el último número para arreglos, el de en medio para funciones nuevas.

## Explicar una actualización

Cada entrada de `NOVEDADES.md` dice **qué cambia para la persona**, **cómo se usa** y **qué no cambió o no se
comprobó**. Ese texto es el que se manda o se publica.

## El repositorio

`https://github.com/sodpiloko-ship-it/proca-mcp`, rama `main`. Publicar es `git push` a `main` después de la prueba;
otro equipo se pone al día con `git pull`. Todavía no hay aviso ni actualización automática dentro de Connect.

Revisar antes de cada `push`: ningún caso, nombre de paciente, llave ni biblioteca de anatomía.
