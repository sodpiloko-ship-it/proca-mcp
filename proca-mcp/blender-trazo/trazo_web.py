# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""PROCA R · Trazo web — servidor local mínimo (solo stdlib) para la interfaz de dibujo.

    python trazo_web.py [--port 8845] [--stl ruta/al/modelo.stl]

Solo escucha en 127.0.0.1. Sirve web/ y guarda/lee los trazos en
%LOCALAPPDATA%/PROCA/Trazo/trazos.json (el archivo que importa Blender).
No toca R ni datos de casos; el modelo lo abre el navegador desde un STL que tú eliges.
"""
import argparse
import json
import mimetypes
import os
import sys
import tempfile
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

AQUI = Path(__file__).resolve().parent
WEB = AQUI / "web"
R_PUBLIC = AQUI.parents[1] / "proca-r" / "app" / "public"   # módulos de previsualización de R (solo lectura)
R_APP = R_PUBLIC.parent
DEMO = AQUI / "demo" / "paladar-sintetico.stl"
SALIDA = Path(os.environ.get("PROCA_TRAZO_DIR") or
              Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir()) / "PROCA" / "Trazo")
MAX_CUERPO = 8 * 1024 * 1024
MODELO = {"ruta": None}
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/javascript", ".mjs")


_R = {}


def validador_r():
    """El validador REAL de R (server.py::components / finish_lines): mismos valores por defecto y mismos límites.
    Se importa sin arrancar nada; PPR_DATA va a un temporal para que no toque los datos de R."""
    if "m" not in _R:
        import importlib.util
        os.environ.setdefault("PPR_DATA", str(Path(tempfile.gettempdir()) / "proca_trazo_r_import"))
        sys.path.insert(0, str(R_APP))
        spec = importlib.util.spec_from_file_location("ppr_server", R_APP / "server.py")
        mod = importlib.util.module_from_spec(spec)
        sys.modules["ppr_server"] = mod
        spec.loader.exec_module(mod)
        _R["m"] = mod
    return _R["m"]


def normalizar(doc):
    m = validador_r()
    comp = doc.get("components", [])
    fin = doc.get("finishLines", [])
    return {"components": m.components(comp) if comp else [], "finishLines": m.finish_lines(fin) if fin else []}


def valido(doc):
    """Estructura mínima: listas de componentes con puntos [x,y,z] finitos."""
    if not isinstance(doc, dict):
        return False
    for clave in ("components", "finishLines"):
        lista = doc.get(clave, [])
        if not isinstance(lista, list) or len(lista) > 100:
            return False
        for c in lista:
            pts = c.get("points") if isinstance(c, dict) else None
            if not isinstance(pts, list) or not 1 <= len(pts) <= 2000:
                return False
            for p in pts:
                if (not isinstance(p, list) or len(p) != 3
                        or not all(isinstance(v, (int, float)) and abs(v) < 1e5 for v in p)):
                    return False
    return True


class Manejador(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(WEB), **k)

    def log_message(self, fmt, *args):
        pass

    def end_headers(self):
        # Interfaz local de desarrollo: nunca servir una versión vieja desde la caché del navegador.
        if not any(h.lower().startswith(b"cache-control") for h in getattr(self, "_headers_buffer", [])):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _json(self, codigo, cuerpo):
        datos = json.dumps(cuerpo, ensure_ascii=False).encode("utf-8")
        self.send_response(codigo)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(datos)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(datos)

    def _archivo(self, ruta, tipo):
        datos = Path(ruta).read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", tipo)
        self.send_header("Content-Length", str(len(datos)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(datos)

    def do_GET(self):
        ruta = urlparse(self.path).path
        if ruta == "/api/trazos":
            f = SALIDA / "trazos.json"
            if not f.is_file():
                return self._json(404, {"error": "sin-trazos"})
            return self._archivo(f, "application/json; charset=utf-8")
        if ruta == "/modelo.stl":
            f = MODELO["ruta"] or (DEMO if DEMO.is_file() else None)
            if not f:
                return self._json(404, {"error": "sin-modelo"})
            return self._archivo(f, "model/stl")
        if ruta.startswith("/r/"):
            f = (R_PUBLIC / ruta[3:]).resolve()
            if f.suffix == ".js" and f.is_file() and f.parent == R_PUBLIC:
                return self._archivo(f, "text/javascript; charset=utf-8")
            return self._json(404, {"error": "no-existe"})
        if ruta == "/api/info":
            return self._json(200, {"modelo": Path(MODELO["ruta"]).name if MODELO["ruta"] else "demo sintético",
                                    "salida": str(SALIDA / "trazos.json")})
        return super().do_GET()

    def do_POST(self):
        destino = urlparse(self.path).path
        if destino not in ("/api/trazos", "/api/normalizar"):
            return self._json(404, {"error": "no-existe"})
        origen = self.headers.get("Origin")
        if origen and origen not in {f"http://127.0.0.1:{self.server.server_port}",
                                     f"http://localhost:{self.server.server_port}"}:
            return self._json(403, {"error": "origen-no-permitido"})
        try:
            n = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            n = 0
        if not 0 < n <= MAX_CUERPO:
            return self._json(413, {"error": "tamano"})
        try:
            doc = json.loads(self.rfile.read(n).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return self._json(400, {"error": "json"})
        if destino == "/api/normalizar":
            try:
                return self._json(200, normalizar(doc))
            except ValueError as e:
                return self._json(422, {"error": str(e)})
            except Exception as e:  # el validador de R no debe tumbar el servidor
                return self._json(500, {"error": f"validador de R: {e}"})
        if not valido(doc):
            return self._json(400, {"error": "trazos-no-validos"})
        SALIDA.mkdir(parents=True, exist_ok=True)
        tmp = SALIDA / "trazos.json.tmp"
        tmp.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(tmp, SALIDA / "trazos.json")
        return self._json(200, {"guardado": str(SALIDA / "trazos.json"),
                                "componentes": len(doc.get("components", [])),
                                "terminaciones": len(doc.get("finishLines", []))})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8845)
    ap.add_argument("--stl", help="STL a ofrecer como modelo por defecto (si no, el demo sintético)")
    a = ap.parse_args()
    if a.stl:
        f = Path(a.stl).resolve()
        if not f.is_file() or f.suffix.lower() != ".stl":
            sys.exit("--stl debe ser un archivo .stl existente")
        MODELO["ruta"] = f
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), Manejador)
    print(f"PROCA R - Trazo web http://127.0.0.1:{a.port}  (trazos en {SALIDA / 'trazos.json'})", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
