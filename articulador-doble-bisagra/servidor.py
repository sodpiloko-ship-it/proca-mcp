# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Servidor local del articulador. Solo escucha en este equipo; los datos del paciente viven en casos/ (fuera de git).

    python servidor.py [puerto]        # por defecto 8990
"""
import json, os, re, subprocess, sys, threading, time, uuid
from pathlib import Path
from flask import Flask, abort, jsonify, request, send_file, send_from_directory
import llm

AQUI = Path(__file__).resolve().parent
CASOS = Path(os.environ.get("ARTICULADOR_CASOS", AQUI / "casos"))
AUTO = AQUI.parent / "articulador-autocolocacion" / "caso.py"
PUERTO = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].isdigit() else 8990
app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = 600 * 2**20
CASOS.mkdir(exist_ok=True)


@app.before_request
def solo_local():  # evita que otra página web hable con este servidor
    h = request.host.split(":")[0]
    if h not in ("127.0.0.1", "localhost"):
        abort(403)
    o = request.headers.get("Origin")
    if o and o not in (f"http://127.0.0.1:{PUERTO}", f"http://localhost:{PUERTO}"):
        abort(403)


@app.after_request
def cabeceras(r):
    r.headers["Cache-Control"] = "no-store"
    r.headers["X-Content-Type-Options"] = "nosniff"
    return r


def carpeta(i, crear=False):
    if not re.fullmatch(r"[a-z0-9-]{4,40}", i):
        abort(400)
    d = CASOS / i
    if crear:
        d.mkdir(exist_ok=True)
    elif not d.is_dir():
        abort(404)
    return d


def escribir(p, b):  # atómico: un corte no deja el caso a medias
    t = p.with_name(p.name + f".{uuid.uuid4().hex[:6]}.tmp"); t.write_bytes(b); os.replace(t, p)


@app.get("/")
def inicio():
    return send_file(AQUI / "app" / "index.html")


@app.get("/<path:f>")
def estatico(f):
    return send_from_directory(AQUI / "app", f, mimetype="text/javascript" if f.endswith(".js") else None)


# ── Casos ─────────────────────────────────────────────────────────────────────
KIT = AQUI / "diseno" / "anatomias-hd"


@app.get("/api/kit")
def kit():
    archivo = KIT / "anatomias.json"
    if not archivo.is_file():
        return jsonify(error="Falta el kit de anatomías"), 404
    piezas = json.loads(archivo.read_text(encoding="utf-8"))["piezas"]
    return jsonify(kit=KIT.name, piezas={
        f: {k: p[k] for k in ("nombre", "filas4x4", "puntos")}
        for f, p in piezas.items()
    })


@app.get("/api/kit/<path:nombre>")
def pieza_kit(nombre):
    m = re.fullmatch(r"([1-4][1-8])[.]stl", nombre)
    if not m:
        abort(400)
    return send_file(KIT / "STL" / f"OD_{m[1]}.stl", mimetype="model/stl")


# Kits por nombre. /api/kit (arriba) sigue sirviendo el HD de la fase 1 a las pestañas abiertas desde antes.
KITS = {"anatomias-hd": KIT, "anatomias-v2": AQUI / "diseno" / "anatomias-v2"}


def _dim_plantillas():  # ancho, fondo y alto de cada plantilla de Codex: los usa la deformación por secciones
    p = KITS["anatomias-v2"] / "fuente" / "datos.json"
    return {k: m["dim"] for k, m in json.loads(p.read_text(encoding="utf-8"))["meta"].items()} if p.is_file() else {}


@app.get("/api/kits/<nombre>")
def kit_por_nombre(nombre):
    d = KITS.get(nombre) or abort(404)
    archivo = d / "anatomias.json"
    if not archivo.is_file():
        return jsonify(error="Falta el kit de anatomías"), 404
    k, dims = json.loads(archivo.read_text(encoding="utf-8")), _dim_plantillas()
    piezas = {}
    for f, p in k["piezas"].items():
        n = int(f)
        dim = p.get("dim") or dims.get(str(n % 10 + (10 if n < 30 else 40)))
        piezas[f] = {"nombre": p["nombre"], "filas4x4": p["filas4x4"], "puntos": p["puntos"], "dim": dim,
                     "triangulos": p.get("triangulos")}
    return jsonify(kit=nombre, version=k.get("version"), plano_oclusal=k.get("plano_oclusal"),
                   arcadas=k.get("arcadas"), bases=sorted(k.get("bases") or {}), piezas=piezas)


@app.get("/api/kits/<nombre>/<archivo>")
def archivo_kit(nombre, archivo):
    d = KITS.get(nombre) or abort(404)
    m = re.fullmatch(r"([1-4][1-8])[.]stl", archivo)
    ruta = d / "STL" / (f"OD_{m[1]}.stl" if m else archivo)
    if not m and not re.fullmatch(r"base-(superior|inferior)[.]stl", archivo):
        abort(400)
    if not ruta.is_file():
        abort(404)
    return send_file(ruta, mimetype="model/stl")


@app.get("/api/casos")
def listar():
    r = []
    for d in CASOS.iterdir():
        p = d / "caso.json"
        if p.exists():
            try:
                c = json.loads(p.read_text(encoding="utf-8")); r.append({"id": d.name, "alias": c.get("alias") or "Sin nombre", "modificado": p.stat().st_mtime})
            except ValueError:
                r.append({"id": d.name, "alias": "(archivo dañado)", "modificado": p.stat().st_mtime})
    return jsonify(sorted(r, key=lambda x: -x["modificado"]))


@app.post("/api/casos")
def crear():
    i = time.strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:4]; carpeta(i, True); return jsonify(id=i)


@app.get("/api/casos/<i>")
def leer(i):
    p = carpeta(i) / "caso.json"
    return send_file(p, mimetype="application/json") if p.exists() else jsonify(None)


@app.put("/api/casos/<i>")
def guardar(i):
    c = request.get_json(force=True)
    if not isinstance(c, dict):
        abort(400)
    escribir(carpeta(i) / "caso.json", json.dumps(c, ensure_ascii=False, indent=1).encode()); return jsonify(ok=True)


NOMBRE = re.compile(r"[a-z0-9_]{1,40}\.(malla|vol|json)")


@app.route("/api/casos/<i>/archivos/<n>", methods=["GET", "PUT", "DELETE"])
def archivo(i, n):
    if not NOMBRE.fullmatch(n):
        abort(400)
    p = carpeta(i) / n
    if request.method == "PUT":
        escribir(p, request.get_data()); return jsonify(ok=True)
    if not p.exists():
        abort(404)
    if request.method == "DELETE":
        p.unlink(); return jsonify(ok=True)
    return send_file(p, mimetype="application/octet-stream")


@app.route("/api/estandares", methods=["GET", "PUT"])
def estandares():  # estándares propios del laboratorio o consultorio (no son datos de pacientes)
    p = CASOS / "_estandares.json"
    if request.method == "PUT":
        c = request.get_json(force=True)
        if not isinstance(c, dict):
            abort(400)
        escribir(p, json.dumps(c, ensure_ascii=False, indent=1).encode()); return jsonify(ok=True)
    return jsonify(json.loads(p.read_text(encoding="utf-8")) if p.exists() else {})


# ── LLM ───────────────────────────────────────────────────────────────────────
@app.get("/api/llm")
def llm_estado():
    return jsonify(motores=llm.estado(), puente=time.time() - PUENTE["visto_mcp"] < 600)


@app.post("/api/llm")
def llm_charla():
    d = request.get_json(force=True)
    try:
        return jsonify(llm.charlar(d["estado"], d.get("historial", []), str(d["mensaje"])[:6000], d.get("resultados"), d.get("motor", "claude")))
    except RuntimeError as e:
        return jsonify(error=str(e), motores=llm.estado()), 503


def _auto(*a):
    r = subprocess.run([sys.executable, str(AUTO), *map(str, a)], capture_output=True, text=True, encoding="utf-8", errors="replace", cwd=AUTO.parent, timeout=600, env={**os.environ, "PYTHONIOENCODING": "utf-8"})
    try:
        s = json.loads(r.stdout[r.stdout.index("{"):])
    except ValueError:
        s = {}
    if r.returncode and s.get("estado") != "lectura_invalida":
        raise RuntimeError(str(s.get("error") or s.get("mensaje") or (r.stderr.strip().splitlines() or ["No se pudo leer el escaneo"])[-1])[:300])
    return s


def _escaneos(i):
    d = carpeta(i); t = d / "lectura"; t.mkdir(exist_ok=True); r = []
    m = json.loads((d / "caso.json").read_text(encoding="utf-8")).get("mallas", {})
    for n in ("superior", "inferior"):
        p = d / f"{n}.malla"; e = (m.get(n) or {}).get("ext", "stl")
        if not p.exists():
            raise RuntimeError("Faltan los escaneos de ambas arcadas")
        q = t / f"{n}.{e if e in ('stl', 'ply', 'obj') else 'stl'}"; q.write_bytes(p.read_bytes()); r.append(q)
    return t, r


@app.post("/api/casos/<i>/dientes")
def dientes(i):
    """Numeración de dientes: la geometría prepara vistas, un LLM con visión las lee y la geometría valida.
    Sin `lectura` usa el motor local; con `lectura` aplica la que envió una sesión por MCP."""
    if not AUTO.exists():
        return jsonify(error="La autocolocación no está instalada"), 501
    d = request.get_json(silent=True) or {}
    try:
        t, (s, n) = _escaneos(i); L = d.get("lectura")
        if not L:
            p = _auto("preparar", t, s, n)
            if d.get("solo_preparar"):
                return jsonify(p)
            L, _ = llm.con_motor("codex", prompt=p["prompt"], esquema=p["esquema"], imagenes=p["imagenes"], espera=600)
        elif not (t / "_fuente.json").exists():
            _auto("preparar", t, s, n)
        q = t / "lectura_in.json"; q.write_text(json.dumps(L, ensure_ascii=False), encoding="utf-8")
        r = _auto("aplicar", t, q)
        if r.get("estado") == "lectura_invalida":
            return jsonify(error="La lectura no pasó la validación", errores=r["errores"]), 422
        return send_file(t / "colocacion.json", mimetype="application/json")
    except (RuntimeError, ValueError, KeyError, subprocess.TimeoutExpired) as e:
        return jsonify(error=str(e)[:400]), 503


# ── Articulador impreso ───────────────────────────────────────────────────────
@app.post("/api/casos/<i>/impreso")
def impreso(i):
    d = request.get_json(force=True)
    try:
        t, (s, n) = _escaneos(i); sal = carpeta(i) / "impreso"; sal.mkdir(exist_ok=True); e = sal / "entrada.json"
        for viejo in sal.glob("*.stl"):  # que nunca queden piezas de una versión anterior
            viejo.unlink()
        e.write_text(json.dumps({**d, "superior": str(s), "inferior": str(n)}), encoding="utf-8")
        r = subprocess.run([sys.executable, str(AQUI / "impreso.py"), str(e), str(sal)], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        x = json.loads(r.stdout.strip().splitlines()[-1]) if r.stdout.strip() else {"error": "El cálculo se interrumpió"}
        return jsonify(x), (200 if x.get("estado") == "listo" else 422)
    except (RuntimeError, ValueError, subprocess.TimeoutExpired) as x:
        return jsonify(error=str(x)[:300]), 422


@app.get("/api/casos/<i>/impreso/<p>.stl")
def impreso_stl(i, p):
    if p not in ("superior", "inferior", "seguros", "charola", "superior_impresion", "inferior_impresion"):
        abort(404)
    f = carpeta(i) / "impreso" / f"{p}.stl"
    if not f.exists():
        abort(404)
    return send_file(f, mimetype="model/stl", as_attachment=True, download_name=f"articulador-{p}.stl")


# ── Guía quirúrgica (simulación) ──────────────────────────────────────────────
@app.post("/api/casos/<i>/guia")
def guia(i):
    d = request.get_json(force=True); arc = d.get("arcada")
    if arc not in ("superior", "inferior"):
        abort(400)
    try:
        t, (s, n) = _escaneos(i); sal = carpeta(i) / "guia"; sal.mkdir(exist_ok=True); e = sal / "entrada.json"
        for viejo in sal.glob("*.stl"):
            viejo.unlink()
        e.write_text(json.dumps({**d, "malla": str(s if arc == "superior" else n)}), encoding="utf-8")
        r = subprocess.run([sys.executable, str(AQUI / "guia.py"), str(e), str(sal)], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        x = json.loads(r.stdout.strip().splitlines()[-1]) if r.stdout.strip() else {"error": "El cálculo se interrumpió"}
        return jsonify(x), (200 if x.get("estado") == "listo" else 422)
    except (RuntimeError, ValueError, subprocess.TimeoutExpired) as x:
        return jsonify(error=str(x)[:300]), 422


@app.get("/api/casos/<i>/guia/<p>.stl")
def guia_stl(i, p):
    if p not in ("guia", "guia_impresion"):
        abort(404)
    f = carpeta(i) / "guia" / f"{p}.stl"
    if not f.exists():
        abort(404)
    return send_file(f, mimetype="model/stl", as_attachment=True, download_name="guia-quirurgica-SIMULACION.stl")


# ── Puente: una sesión de Claude (MCP) opera el caso que está abierto en pantalla ─────────────────────────────────
# Puede haber varias pestañas. Responde UNA: la viva que tenga un caso abierto y que se haya usado más recientemente.
# El estado del caso nunca se guarda aquí: se lee en vivo, para que el LLM jamás reciba datos de un caso ya cerrado.
PUENTE = {"visto_mcp": 0.0}
PAGINAS, ORDENES, CAMBIO = {}, {}, threading.Condition()
ESPERA_LARGA, VIVA, REENVIO = 5, 9, 8  # segundos


def elegida():  # con CAMBIO tomado
    t = time.time()
    for k in [k for k, x in PAGINAS.items() if t - x["visto"] > VIVA]:
        del PAGINAS[k]
    return max(PAGINAS, key=lambda k: (PAGINAS[k]["caso"], PAGINAS[k]["uso"]), default=None)


def por_entregar(s):  # órdenes nuevas, o entregadas a una pestaña que ya no contestó
    t = time.time()
    return [o for o in ORDENES.values() if o["respuesta"] is None and (o["pagina"] is None or (o["pagina"] != s and t - o["entregada"] > REENVIO))]


@app.post("/api/puente/app")
def puente_app():
    """La aplicación entrega resultados y recoge órdenes (espera larga)."""
    d = request.get_json(force=True); s = str(d.get("sesion"))[:60]; fin = time.time() + ESPERA_LARGA
    with CAMBIO:
        for r in d.get("resultados", []):
            o = ORDENES.get(r.get("id"))
            if o and o["respuesta"] is None:
                o["respuesta"] = r
        PAGINAS[s] = {"visto": time.time(), "caso": bool(d.get("caso")), "uso": float(d.get("uso") or 0)}
        CAMBIO.notify_all()
        while True:
            l = por_entregar(s) if elegida() == s else []
            if l or time.time() >= fin:
                break
            CAMBIO.wait(min(1, max(.01, fin - time.time())))
        for o in l:
            o.update(pagina=s, entregada=time.time())
        if s in PAGINAS:
            PAGINAS[s]["visto"] = time.time()
        return jsonify([{k: o[k] for k in ("id", "accion", "args", "caso")} for o in l])


@app.post("/api/puente/orden")
def puente_orden():
    d = request.get_json(force=True); PUENTE["visto_mcp"] = time.time(); fin = time.time() + 45
    o = {"id": uuid.uuid4().hex, "accion": d.get("accion"), "args": d.get("args") or {}, "caso": d.get("caso"), "pagina": None, "entregada": 0.0, "respuesta": None}
    with CAMBIO:
        if elegida() is None:
            return jsonify(error=f"El articulador no está abierto. Ábrelo en http://127.0.0.1:{PUERTO}"), 409
        ORDENES[o["id"]] = o; CAMBIO.notify_all()
        try:
            while o["respuesta"] is None:
                if time.time() >= fin:
                    return jsonify(error="La aplicación no respondió a tiempo"), 504
                CAMBIO.wait(1)
            return jsonify(o["respuesta"])
        finally:
            ORDENES.pop(o["id"], None)


if __name__ == "__main__":
    print(f"Articulador en http://127.0.0.1:{PUERTO}")
    app.run("127.0.0.1", PUERTO, threaded=True)
