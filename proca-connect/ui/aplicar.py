# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Pone el tema de PROCA Connect (tema.css + modulos/<id>.css) en cada pagina de modulo.

    python aplicar.py            aplica o actualiza (se puede repetir las veces que sea)
    python aplicar.py --revisar  dice que paginas no tienen el tema al dia; no escribe

Antes de cambiar un archivo por primera vez guarda el original en respaldo/.
"""
import json
import re
import shutil
import sys
from pathlib import Path

UI = Path(__file__).resolve().parent
RAIZ = UI.parents[1]
MCP = "proca-mcp"

# modulo -> pagina que recibe el bloque de estilo
PAGINAS = {
    "panel": "proca-connect/connect.html",
    "union": f"{MCP}/articulador/pagina.html",
    "corona": f"{MCP}/corona/estilo.css",
    "trazo": f"{MCP}/blender-trazo/web/index.html",
    "guarda": f"{MCP}/guarda/index.html",
}
# colores que las paginas ponen desde JavaScript: (archivo, antes, despues)
COLORES = [
    (f"{MCP}/corona/margen.js", "new THREE.Color('#ece7dd')", "new THREE.Color('#e6e9eb')"),
    (f"{MCP}/guarda/app.js", "setClearColor(0xece7dd)", "setClearColor(0xe6e9eb)"),
    (f"{MCP}/blender-trazo/web/trazo.js", "new THREE.Color(0x0d0d0d)", "new THREE.Color(0xe6e9eb)"),
    (f"{MCP}/blender-trazo/web/trazo.js", "color: 0xffffff, depthTest: false, transparent: true", "color: 0x163967, depthTest: false, transparent: true"),
    (f"{MCP}/blender-trazo/web/trazo.js", "color: i === selPunto ? 0xffffff :", "color: i === selPunto ? 0x163967 :"),
    (f"{MCP}/articulador/pagina.html", "escena.background = new THREE.Color(0xffffff)", "escena.background = new THREE.Color(0xe6e9eb)"),
    (f"{MCP}/articulador/pagina.html", "g.inferior, 0x9fbde0)", "g.inferior, 0xdde3e6)"),
    (f"{MCP}/articulador/pagina.html", "g.superior, 0xdcbc98)", "g.superior, 0xe7e0d0)"),
]
INICIO, FIN = "/* tema-proca:inicio */", "/* tema-proca:fin */"
BLOQUE = re.compile(r"(<style data-tema-proca>\r?\n)?" + re.escape(INICIO) + r".*?" + re.escape(FIN) + r"\r?\n(</style>\r?\n)?", re.S)


def guardar(ruta: Path, nuevo: str):
    copia = UI / "respaldo" / ruta.relative_to(RAIZ)
    if not copia.exists():
        copia.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ruta, copia)
    ruta.write_bytes(nuevo.encode("utf-8"))


def con_tema(ruta: Path, modulo: str, texto: str) -> str:
    css = (UI / "tema.css").read_text("utf-8") + (UI / "modulos" / f"{modulo}.css").read_text("utf-8")
    bloque = f"{INICIO}\n{css.strip()}\n{FIN}\n"
    limpio = BLOQUE.sub("", texto)
    if ruta.suffix == ".css":
        return limpio.rstrip("\n") + "\n\n" + bloque
    bloque = f"<style data-tema-proca>\n{bloque}</style>\n"
    if "</head>" in limpio:
        return limpio.replace("</head>", bloque + "</head>", 1)
    corte = re.compile(r"\r?\n?").match(limpio, limpio.rindex("</style>") + len("</style>")).end()
    return limpio[:corte] + bloque + limpio[corte:]


def lineas_con_tema(texto: str) -> str:
    """La página de líneas es un solo archivo: su editor va como texto JSON y lleva su propia copia del tema."""
    bloque = f"{INICIO}\n{(UI / 'tema.css').read_text('utf-8').strip()}\n{FIN}\n"
    cambiar = lambda s: BLOQUE.sub(lambda _: bloque, s, count=1)
    antes, despues = texto.split("template=", 1)
    editor, fin = json.JSONDecoder().raw_decode(despues)
    nuevo = json.dumps(cambiar(editor), ensure_ascii=False).replace("</script>", "<\\/script>")
    return cambiar(antes) + "template=" + nuevo + despues[fin:]


def main() -> int:
    revisar, pendientes = "--revisar" in sys.argv, []
    ruta = RAIZ / MCP / "blender-trazo" / "web" / "lineas.html"
    texto = ruta.read_bytes().decode("utf-8")
    if INICIO not in texto:
        print("AVISO lineas.html: no tiene las marcas del tema, revisar a mano")
    else:
        editor = lambda s: json.JSONDecoder().raw_decode(s.split("template=", 1)[1])[0]
        nuevo = lineas_con_tema(texto)
        if editor(nuevo) != editor(texto) or nuevo.split("template=")[0] != texto.split("template=")[0]:
            pendientes.append("proca-mcp/blender-trazo/web/lineas.html")
            if not revisar:
                guardar(ruta, nuevo)
    for modulo, relativa in PAGINAS.items():
        ruta = RAIZ / relativa
        texto = ruta.read_bytes().decode("utf-8")
        nuevo = con_tema(ruta, modulo, texto)
        plano = lambda s: re.sub(r"\n+", "\n", s.replace("\r\n", "\n"))
        if plano(nuevo) != plano(texto):
            pendientes.append(relativa)
            if not revisar:
                guardar(ruta, nuevo)
    for relativa, antes, despues in COLORES:
        ruta = RAIZ / relativa
        texto = ruta.read_bytes().decode("utf-8")
        if antes in texto:
            pendientes.append(f"{relativa}: {antes}")
            if not revisar:
                guardar(ruta, texto.replace(antes, despues))
        elif despues not in texto:
            print(f"AVISO {relativa}: ya no esta «{antes}», revisar a mano")
    print(("Sin el tema al dia:" if revisar else "Actualizados:") if pendientes else "Todo al dia.")
    for p in pendientes:
        print("  ", p)
    return 1 if revisar and pendientes else 0


if __name__ == "__main__":
    sys.exit(main())
