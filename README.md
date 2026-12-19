# PROCA MCP

Plataforma abierta de diseño dental que se maneja desde tu propio asistente (Claude, Codex u otro cliente MCP),
en tu equipo. Sin costo y sin cuentas: tus archivos no salen de tu computadora por este programa; lo que tu
asistente envíe a su proveedor depende de ese servicio.

> **Aviso.** No es un dispositivo médico autorizado y nada está validado en clínica ni en máquina. No diagnostica.
> Quien diseña y entrega una pieza es el profesional responsable, que debe revisarla.

| Carpeta | Qué es |
|---|---|
| `proca-connect/` | Panel local, entrada MCP (`connect.mjs`), procesos y tema de las páginas |
| `proca-mcp/` | Herramientas y módulos: trazo y líneas de removible, corona, guarda, articulador, fresado |
| `removible/` | Motor de mallas de removible (paquete y fuente), sin interfaz ni cuenta |
| `articulador-doble-bisagra/` | Articulador semiajustable y su MCP (`mcp_articulador.py`) |

## Licencia

Libre bajo **AGPL-3.0** (`LICENSE`, `NOTICE.md`). El nombre PROCA no se cede.

## Instalar

Windows, Python 3.10 o posterior y Node 22 o posterior.

```powershell
git clone https://github.com/sodpiloko-ship-it/proca-mcp.git "$env:USERPROFILE\proca-mcp"
```

Después, `proca-connect\Instalar-PROCA-Connect.cmd`: revisa el equipo, dice qué falta y escribe la configuración
MCP que se agrega a tu asistente.

## Versión estable y versión al día

Este repositorio es la **base estable y gratuita**. La formación y el acceso a un repositorio más actualizado se
ofrecen aparte, en [PROCA Ed](https://procaed.com).

Qué cambió en cada versión: `proca-connect/NOVEDADES.md`. Para ponerte al día: `git pull`.

## Lo que este repositorio no trae

- El motor de **Unión al articulador 2** (el módulo aparece pero no funciona solo) y **Fija**.
- La aplicación PROCA R: aquí va sólo su motor de mallas.
- **Bibliotecas de anatomía** y **casos de pacientes**.
- El CBCT público del caso de referencia: sin él, `conocimiento/probar.py` marca esa prueba como sin comprobar.
  Se baja de <https://doi.org/10.6084/m9.figshare.28505276> (CC BY 4.0).
