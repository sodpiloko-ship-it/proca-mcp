# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""MCP (stdio) del articulador: deja que una sesión de Claude lea y opere el caso que está abierto en pantalla.

Registro en Claude Code:  claude mcp add articulador -- python <carpeta del repositorio>/articulador-doble-bisagra/mcp_articulador.py
Los cambios de parámetros llegan como propuestas: la persona los acepta o descarta en la aplicación.
"""
import base64, json, os, sys, urllib.error, urllib.request

URL = os.environ.get("ARTICULADOR_URL", "http://127.0.0.1:8990")
N, T = {"type": "number"}, {"type": "string"}
PAR = ["dic", "bonwill", "balkwill", "cant", "sci_d", "sci_i", "bennett_d", "bennett_i", "iss_d", "iss_i", "pasador"]
ob = lambda p={}, r=(): {"type": "object", "properties": p, "required": list(r)}
H = {
    "leer_caso": ("Lee el caso abierto: parámetros con su fuente, qué falta medir, avisos, CBCT, dientes y último análisis.", ob()),
    "mover": ("Coloca la mandíbula. condilo_d y condilo_i son el recorrido de cada cóndilo (-1 a 10 mm); apertura en mm en el incisal. Devuelve los contactos.", ob({"condilo_d": N, "condilo_i": N, "apertura": N})),
    "analizar": ("Recorre protrusiva y lateralidades guiadas por los dientes y devuelve contactos, guías e interferencias por milímetro.", ob()),
    "optimizar_mordida": ("Evalúa la estabilidad de la mordida registrada, busca una más estable y lista posibles excesos por diente. No la activa: la persona decide en la aplicación.", ob()),
    "colocar_diente": ("Propone colocar un diente del kit de anatomías v2, ligado al plano oclusal del caso. La persona aprueba.", ob({"fdi": {"type": "integer"}}, ("fdi",))),
    "colocar_arcada": ("Propone colocar la anatomía completa (14 + 14) ligada al plano oclusal del caso, en rígido y sin escala. La persona aprueba.", ob({"arcada": {"type": "string", "enum": ["ambas", "superior", "inferior"]}})),
    "mover_seccion": ("Propone mover una sección de una pieza: cúspide o borde, ángulo línea (AMV, ADV, AML, ADL), tercio vestibular de perfil (VC, VM, VO), cresta, fosa, contacto o tronera. seccion = id de piezas[].secciones_disponibles en leer_caso. m, v, o son valores absolutos en mm (±1.5) hacia mesial, vestibular y oclusal. Va en simetría con la pieza contralateral (11 ↔ 21, 46 ↔ 36) salvo simetria: false. Cambia la forma: revisa después los contactos. La persona aprueba.", ob({"fdi": {"type": "integer"}, "seccion": T, **dict.fromkeys(("m", "v", "o"), N), "simetria": {"type": "boolean"}}, ("fdi", "seccion"))),
    "mover_sector": ("Propone mover en rígido un sector de piezas sobre el plano oclusal: incrementos lateral (+ izquierda), anterior y altura (+ hacia la superior) en mm (±3) y giro en grados (±10). Los posteriores de un lado llevan en espejo a los del otro, salvo simetria: false. La persona aprueba.", ob({"sector": {"type": "string", "enum": ["superior", "anterior_sup", "posterior_sup_d", "posterior_sup_i", "inferior", "anterior_inf", "posterior_inf_d", "posterior_inf_i"]}, **dict.fromkeys(("lateral", "anterior", "altura", "giro"), N), "simetria": {"type": "boolean"}}, ("sector",))),
    "asentar_diente": ("Propone asentar la pieza. La persona aprueba. Holgura en mm para antagonista.", ob({"fdi": {"type": "integer"}, "modo": {"type": "string", "enum": ["diente", "margen", "antagonista"]}, "holgura": {"type": "number", "minimum": 0, "maximum": 0.5, "multipleOf": 0.05}}, ("fdi", "modo"))),
    "mover_diente": ("Propone una pose absoluta. Indica m, v, o (±5 mm) o inclinacion, torque, giro (±30 grados). Va en simetría: la pieza contralateral (11 ↔ 21, 46 ↔ 36) recibe lo mismo en espejo, salvo simetria: false. La persona aprueba.", ob({"fdi": {"type": "integer"}, **dict.fromkeys(("m", "v", "o", "inclinacion", "torque", "giro"), N), "simetria": {"type": "boolean"}}, ("fdi",))),
    "proponer_ajuste": ("Propone un valor para un parámetro. La persona lo aprueba en la aplicación. Explica de dónde sale el dato.", ob({"param": {"type": "string", "enum": PAR}, "valor": N, "motivo": T}, ("param", "valor", "motivo"))),
    "proponer_nota": ("Propone una nota para la bitácora del caso; la persona la aprueba.", ob({"texto": T}, ("texto",))),
    "vista": ("Cambia la cámara.", ob({"vista": {"type": "string", "enum": ["frontal", "derecha", "izquierda", "oclusal_superior", "oclusal_inferior", "perspectiva"]}}, ("vista",))),
    "captura": ("Imagen de lo que muestra el visor en este momento.", ob()),
    "decir": ("Escribe un mensaje en la conversación del caso dentro de la aplicación.", ob({"texto": T}, ("texto",))),
    "dientes_preparar": ("Prepara las vistas para numerar dientes. Devuelve imágenes e instrucciones: léelas y responde con dientes_aplicar.", ob()),
    "diseno_reglas": ("Devuelve las reglas obligatorias para generar y entregar una restauración (cemento, fresa, picos, margen, zonas de espesor, evidencia). Léelas ANTES de diseñar.", ob()),
    "diseno_verificar": ("Verifica un STL de restauración (corona, carilla, etc.) sea cual sea el generador: sólido cerrado, pliegues/astillas, espesor por zona con ubicación (oclusal, axial, rampa, banda cervical), penetración y contacto contra el antagonista y vecinos, y alcance de la fresa. Devuelve un veredicto (pasa/revisar/falla). Es evidencia digital, no validación física.", ob({"stl": T, "antagonista": T, "vecinos": {"type": "array", "items": T}, "eje": {"type": "array", "items": N}, "margen": T, "perfil": {"type": "object"}, "sin_fresado": {"type": "boolean"}}, ("stl",))),
    "diseno_medir": ("Mide sobre el escaneo los datos por diente que necesita el generador (eje de insercion, centro, contactos con los vecinos, vecinos, plano, escala) y los escribe en entrada/diseno_caso.auto.json con una nota de cada numero. Necesita casos/<caso>/entrada/ con las arcadas y los margenes. Es un punto de partida calibrado con dos dientes: revisa lo que devuelve. Rapido (segundos).", ob({"caso": T, "fdi": {"type": "array", "items": {"type": "integer"}}, "distal": {"type": "array", "items": N}}, ("caso", "fdi"))),
    "diseno_generar": ("Genera coronas de un caso con el generador de PROCA (kit Anatomias HD + escaneo + margen + cemento y compensacion de fresa), las exporta y las verifica con el validador. Corre en segundo plano: tarda VARIOS MINUTOS por diente. Devuelve enseguida; consulta diseno_estado. Los dientes se generan en el orden dado (el 36 usa el 35 ya generado). El caso necesita entrada/diseno_caso.json.", ob({"caso": T, "fdi": {"type": "array", "items": {"type": "integer"}}, "alto": N, "dz": T, "config": {"type": "string", "enum": ["manual", "auto"], "description": "manual = entrada/diseno_caso.json (a mano); auto = entrada/diseno_caso.auto.json (de diseno_medir). Por omision manual."}}, ("caso", "fdi"))),
    "diseno_estado": ("Estado de la ultima generacion de un caso: si sigue corriendo, el final del registro y, al terminar, el resumen con el veredicto del validador por corona (espesor por zona, contactos, picos, fresado) y las rutas de los STL.", ob({"caso": T, "config": {"type": "string", "enum": ["manual", "auto"]}}, ("caso",))),
    "diseno_registrar": ("Guarda una prueba de diseño en la bitácora del caso (casos/<caso>/bitacora-pruebas.jsonl): entrada, parámetros, zona medida, antes y después, evidencia y decisión. El nivel de evidencia es reportado, digital o fisico.", ob({"caso": T, "version": T, "entrada": T, "parametros": {"type": "object"}, "zona": T, "antes": {}, "despues": {}, "evidencia": {"type": "string", "enum": ["reportado", "digital", "fisico"]}, "decision": T}, ("caso", "version", "evidencia", "decision"))),
    "dientes_aplicar": ("Aplica la lectura de dientes hecha por ti, con el esquema que devolvió dientes_preparar.", ob({"lectura": {"type": "object"}}, ("lectura",))),
}
ORDEN = {"optimizar_mordida": "optimizar", "proponer_ajuste": "ajustar", "proponer_nota": "nota"}
CASO = {"id": None}  # el último caso leído: toda orden va dirigida a él y se rechaza si en pantalla hay otro


def http(ruta, cuerpo=None, t=700):
    r = urllib.request.Request(URL + ruta, data=None if cuerpo is None else json.dumps(cuerpo).encode(), headers={"Content-Type": "application/json"})
    try:
        return json.load(urllib.request.urlopen(r, timeout=t))
    except urllib.error.HTTPError as e:
        try:
            return json.load(e)
        except ValueError:
            return {"error": f"HTTP {e.code}"}
    except OSError:
        return {"error": f"El servidor del articulador no está encendido ({URL}). Pide a la persona que abra <carpeta del repositorio>/articulador-doble-bisagra/abrir-articulador.bat"}


AQUI = os.path.dirname(os.path.abspath(__file__))
EXT = (".stl", ".ply", ".obj")


def _ruta_malla(p):
    p = os.path.abspath(p)
    if not p.lower().endswith(EXT) or not os.path.isfile(p):
        raise ValueError(f"No es una malla existente (.stl/.ply/.obj): {p}")
    return p


def _caso(a):
    raiz = os.path.realpath(os.path.join(AQUI, "casos"))
    c = os.path.realpath(os.path.join(raiz, a["caso"]))
    if os.path.commonpath([raiz, c]) != raiz or not os.path.isfile(os.path.join(c, "entrada", "diseno_caso.json")):
        raise ValueError("El caso debe ser una carpeta de casos/ que tenga entrada/diseno_caso.json")
    return c


def _vivo(pid):
    import subprocess
    r = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/NH"], capture_output=True)
    return str(pid) in r.stdout.decode("utf8", "replace").split()


def diseno(n, a):
    """Herramientas de diseño: corren fuera del servidor del articulador, con los archivos que se les indican."""
    if n == "diseno_reglas":
        return open(os.path.join(AQUI, "diseno", "reglas.md"), encoding="utf8").read()
    if n == "diseno_registrar":
        raiz = os.path.realpath(os.path.join(AQUI, "casos"))
        carpeta = os.path.realpath(os.path.join(raiz, a["caso"]))
        if os.path.commonpath([raiz, carpeta]) != raiz or not os.path.isdir(carpeta):
            return {"error": "El caso debe ser una carpeta que ya existe dentro de casos/."}
        r = {k: a.get(k) for k in ("version", "entrada", "parametros", "zona", "antes", "despues", "evidencia", "decision")}
        r["cuando"] = __import__("datetime").datetime.now().isoformat(timespec="seconds")
        with open(os.path.join(carpeta, "bitacora-pruebas.jsonl"), "a", encoding="utf8") as f:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
        return {"guardado": os.path.join(carpeta, "bitacora-pruebas.jsonl")}
    if n == "diseno_medir":
        import subprocess
        c = _caso(a) if os.path.isfile(os.path.join(AQUI, "casos", a["caso"], "entrada", "diseno_caso.json")) else os.path.realpath(os.path.join(AQUI, "casos", a["caso"]))
        if not os.path.isfile(os.path.join(c, "entrada", "mar2.npz")):
            return {"error": "Faltan las entradas del caso (entrada/lower_r.npz, upper.npz, X.npy, mar2.npz)."}
        cmd = [sys.executable, os.path.join(AQUI, "diseno", "generador", "medir.py"), c, *map(str, a["fdi"])]
        if a.get("distal"):
            cmd += ["--distal", *map(str, a["distal"][:2])]
        p = subprocess.run(cmd, capture_output=True, timeout=600, env={**os.environ, "PYTHONIOENCODING": "utf-8"})
        if p.returncode:
            return {"error": (p.stderr.decode("utf8", "replace").strip().splitlines() or ["fallo medir.py"])[-1]}
        cfg = json.load(open(os.path.join(c, "entrada", "diseno_caso.auto.json"), encoding="utf8"))
        return {"escrito": os.path.join(c, "entrada", "diseno_caso.auto.json"), "dientes": cfg["dientes"], "aviso": "Calibrado con 35 y 36: revisa _medido de cada diente y compara con tu lectura del escaneo antes de generar."}
    if n in ("diseno_generar", "diseno_estado"):
        import subprocess
        c = _caso(a)
        auto = a.get("config") == "auto"
        sal = os.path.join(c, "salida-auto" if auto else "salida")
        tj = os.path.join(sal, "trabajo.json")
        previo = json.load(open(tj, encoding="utf8")) if os.path.isfile(tj) else None
        vivo = bool(previo) and _vivo(previo["pid"])
        if n == "diseno_generar":
            if vivo:
                return {"error": "Ya hay una generacion corriendo para este caso", "trabajo": previo}
            os.makedirs(sal, exist_ok=True)
            cmd = [sys.executable, os.path.join(AQUI, "diseno", "generador", "correr.py"), c, *map(str, a["fdi"])]
            if a.get("alto") is not None:
                cmd += ["--alto", str(a["alto"])]
            if a.get("dz") is not None:
                cmd += ["--dz", str(a["dz"])]
            if auto:
                cmd += ["--config", "diseno_caso.auto.json", "--salida", "salida-auto"]
            flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(subprocess, "DETACHED_PROCESS", 0)
            for f in ("resumen.json", "generacion.log"):
                if os.path.isfile(os.path.join(sal, f)):
                    os.remove(os.path.join(sal, f))
            p = subprocess.Popen(cmd, stdout=open(os.path.join(sal, "resumen.json"), "wb"), stderr=open(os.path.join(sal, "generacion.err"), "wb"),
                                 env={**os.environ, "PYTHONIOENCODING": "utf-8"}, creationflags=flags)
            t = {"pid": p.pid, "fdi": a["fdi"], "inicio": __import__("datetime").datetime.now().isoformat(timespec="seconds")}
            json.dump(t, open(tj, "w", encoding="utf8"))
            return {"iniciado": True, "trabajo": t, "siguiente": "consulta diseno_estado en unos minutos"}
        if not previo:
            return {"estado": "sin trabajos para este caso"}
        r = {"estado": "corriendo" if vivo else "terminado", "trabajo": previo}
        lg = os.path.join(sal, "generacion.log")
        if os.path.isfile(lg):
            r["registro_final"] = open(lg, encoding="utf8", errors="replace").read().splitlines()[-12:]
        rs = os.path.join(sal, "resumen.json")
        if not vivo and os.path.isfile(rs) and os.path.getsize(rs):
            try:
                r["resumen"] = json.load(open(rs, encoding="utf8"))
            except ValueError:
                r["resumen"] = "no se pudo leer resumen.json"
        return r
    # diseno_verificar
    import subprocess, tempfile
    cmd = [sys.executable, os.path.join(AQUI, "diseno", "validador.py"), _ruta_malla(a["stl"])]
    if a.get("antagonista"):
        cmd += ["--antagonista", _ruta_malla(a["antagonista"])]
    if a.get("vecinos"):
        cmd += ["--vecinos", *[_ruta_malla(v) for v in a["vecinos"]]]
    if a.get("eje"):
        cmd += ["--eje", *map(str, a["eje"][:3])]
    if a.get("margen"):
        cmd += ["--margen", a["margen"]]
    if a.get("sin_fresado"):
        cmd += ["--sin-fresado"]
    with tempfile.TemporaryDirectory() as d:
        if a.get("perfil"):
            pf = os.path.join(d, "perfil.json")
            json.dump(a["perfil"], open(pf, "w", encoding="utf8"))
            cmd += ["--perfil", pf]
        p = subprocess.run(cmd, capture_output=True, timeout=900, env={**os.environ, "PYTHONIOENCODING": "utf-8"})
    if p.returncode:
        return {"error": p.stderr.decode("utf8", "replace")[-1500:]}
    r = json.loads(p.stdout.decode("utf8"))
    r.pop("perfil", None)
    return r


def usar(n, a):
    txt = lambda x: [{"type": "text", "text": x if isinstance(x, str) else json.dumps(x, ensure_ascii=False)}]
    orden = lambda acc, args: http("/api/puente/orden", {"accion": acc, "args": args, "caso": None if acc == "leer" else CASO["id"]})
    if n.startswith("diseno_"):
        try:
            return txt(diseno(n, a))
        except ValueError as e:
            return txt({"error": str(e)})
    if n == "leer_caso":
        r = orden("leer", {}); CASO["id"] = r.get("caso"); return txt(r.get("resultado") or r)
    if not CASO["id"]:
        return txt("Primero usa leer_caso para saber qué caso está abierto.")
    if n.startswith("dientes_"):
        i = CASO["id"]
        if n == "dientes_preparar":
            r = http(f"/api/casos/{i}/dientes", {"solo_preparar": True})
            if "imagenes" not in r:
                return txt(r)
            ims = [{"type": "image", "data": base64.b64encode(open(f, "rb").read()).decode(), "mimeType": "image/png"} for f in r["imagenes"]]
            return ims + txt({"instrucciones": r["prompt"], "esquema": r["esquema"], "avisos": r.get("avisos")})
        r = http(f"/api/casos/{i}/dientes", {"lectura": a["lectura"]})
        return txt(r) if "error" in r else txt(orden("colocacion", r))
    r = orden(ORDEN.get(n, n), a); s = r.get("resultado")
    if n == "captura" and s:
        return [{"type": "image", "data": s["png"].split(",")[1], "mimeType": "image/png"}]
    return txt(s if s is not None else {"error": r.get("error", "Sin respuesta")})


def main():
    sal = sys.stdout.buffer
    for l in sys.stdin.buffer:
        try:
            m = json.loads(l)
        except ValueError:
            continue
        if "id" not in m:
            continue
        r, k = {"jsonrpc": "2.0", "id": m["id"]}, m.get("method")
        try:
            if k == "initialize":
                r["result"] = {"protocolVersion": m["params"].get("protocolVersion", "2025-06-18"), "capabilities": {"tools": {}}, "serverInfo": {"name": "articulador", "version": "1.0.0"},
                               "instructions": "Articulador dental de doble bisagra. Empieza con leer_caso. Distingue lo medido en el paciente de lo promedio, no inventes medidas y no diagnostiques."}
            elif k == "tools/list":
                r["result"] = {"tools": [{"name": n, "description": d, "inputSchema": s} for n, (d, s) in H.items()]}
            elif k == "tools/call":
                n = m["params"]["name"]
                if n not in H:
                    raise KeyError(n)
                r["result"] = {"content": usar(n, m["params"].get("arguments") or {})}
            elif k == "ping":
                r["result"] = {}
            else:
                r["error"] = {"code": -32601, "message": "método no admitido"}
        except Exception as e:  # una herramienta que falla no debe tirar el servidor
            r["result"] = {"content": [{"type": "text", "text": f"Error: {e}"}], "isError": True}
        sal.write(json.dumps(r, ensure_ascii=False).encode() + b"\n"); sal.flush()


if __name__ == "__main__":
    main()
