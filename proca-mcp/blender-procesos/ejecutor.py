# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Ejecutor de procesos de PROCA R en Blender SIN interfaz. Lo lanza el hub (ns/proceso.mjs):

  blender -b --factory-startup -noaudio --python-exit-code 1 --python ejecutor.py -- <trabajo.json>

Contrato (ver README.md de esta carpeta):
  - Lee trabajo.json {id, proceso, parametros, entrada:{ruta}, entradas:{nombre:{ruta}}, dir, motor_r}.
  - El proceso sale de un JUEGO CERRADO (catalogo.json). No existe «ejecutar código».
  - La geometría la hace el motor Blender de R (proca-r/fuente/engine/worker.py), importado tal cual:
    aquí no se reimplementa nada de R; sólo se adapta la entrada (un .stl) y se mide el resultado.
  - La entrada nunca se escribe. Todo lo que se produce queda en la carpeta del trabajo:
    progreso.json (mejor esfuerzo), salida.stl (escritura atómica) y resultado.json (siempre, con ok o error).
  - Milímetros numéricos en el marco de la entrada: no se reorienta ni se escala.
  - La cabecera del STL de salida se escribe nueva; nunca se copia la de la entrada (puede traer datos ajenos).
"""
import importlib.util
import json
import os
import struct
import sys
import time
import traceback
from pathlib import Path

sys.dont_write_bytecode = True

import bpy  # noqa: E402
import numpy as np  # noqa: E402
from mathutils import Matrix, Vector  # noqa: E402
from mathutils.bvhtree import BVHTree  # noqa: E402

AQUI = Path(__file__).resolve().parent
T0 = time.time()


class ErrorProceso(Exception):
    """Error con mensaje para quien pidió el proceso (sin traza)."""


def escribir_json(ruta, datos):
    tmp = Path(str(ruta) + ".tmp")
    tmp.write_text(json.dumps(datos, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, ruta)


def progreso(carpeta, fase, pct, mensaje):
    print(f"PROCESO: [{pct:3d}%] {fase}: {mensaje}", flush=True)
    try:  # mejor esfuerzo: si el hub lo está leyendo, se omite esta actualización
        escribir_json(carpeta / "progreso.json", {"fase": fase, "pct": pct, "mensaje": mensaje, "t": round(time.time() - T0, 2)})
    except OSError:
        pass


def cargar_motor_r(carpeta_motor):
    ruta = Path(carpeta_motor) / "worker.py"
    if not ruta.is_file():
        raise ErrorProceso("No se encontró el motor Blender de R (worker.py) en " + str(carpeta_motor) + ".")
    spec = importlib.util.spec_from_file_location("proca_r_worker", str(ruta))
    modulo = importlib.util.module_from_spec(spec)
    sys.modules["proca_r_worker"] = modulo
    spec.loader.exec_module(modulo)
    return modulo


def validar_parametros(definicion, dados):
    """Defensa en profundidad: el hub ya validó; aquí se repite contra el mismo catálogo."""
    if not isinstance(dados, dict):
        raise ErrorProceso("Los parámetros deben ser un objeto.")
    ajenos = sorted(set(dados) - set(definicion))
    if ajenos:
        raise ErrorProceso("Parámetros desconocidos: " + ", ".join(ajenos) + ".")
    limpio = {}
    for nombre, d in definicion.items():
        valor = dados.get(nombre, d["defecto"])
        if d["tipo"] == "zonas":
            limpio[nombre] = validar_zonas(nombre, d, valor)
            continue
        if isinstance(valor, bool) or not isinstance(valor, (int, float)) or valor != valor or abs(valor) == float("inf"):
            raise ErrorProceso(f"{nombre} debe ser un número.")
        if d["tipo"] == "entero" and valor != int(valor):
            raise ErrorProceso(f"{nombre} debe ser un entero.")
        if not d["min"] <= valor <= d["max"]:
            raise ErrorProceso(f"{nombre} debe estar entre {d['min']} y {d['max']}.")
        if "valores" in d and valor not in d["valores"]:
            raise ErrorProceso(f"{nombre} debe ser uno de: " + ", ".join(str(v) for v in d["valores"]) + ".")
        limpio[nombre] = int(valor) if d["tipo"] == "entero" else float(valor)
    return limpio


def numero(valor, etiqueta, bajo, alto):
    if isinstance(valor, bool) or not isinstance(valor, (int, float)) or valor != valor or not bajo <= valor <= alto:
        raise ErrorProceso(f"{etiqueta} debe ser un número entre {bajo} y {alto}.")
    return float(valor)


def validar_zonas(nombre, d, valor):
    """Zonas de alivio con los rangos del servidor de R (zones()). Es el mismo control que hace el hub."""
    if not isinstance(valor, list) or len(valor) > d["max"]:
        raise ErrorProceso(f"{nombre} debe ser una lista de hasta {d['max']} zonas.")
    z = d["zona"]
    tope = z["coordenada_max"]
    salida = []
    for i, zona in enumerate(valor):
        if not isinstance(zona, dict):
            raise ErrorProceso(f"{nombre}[{i}] debe ser un objeto.")
        ajenos = sorted(set(zona) - {"center", "radius", "strength", "normal"})
        if ajenos:
            raise ErrorProceso(f"{nombre}[{i}] trae campos desconocidos: " + ", ".join(ajenos) + ".")
        puntos = {}
        for campo in ("center", "normal"):
            punto = zona.get(campo, z["normal"]["defecto"] if campo == "normal" else None)
            if not isinstance(punto, list) or len(punto) != 3:
                raise ErrorProceso(f"{nombre}[{i}].{campo} debe ser [x, y, z].")
            puntos[campo] = [numero(x, f"{nombre}[{i}].{campo}", -tope, tope) for x in punto]
        largo = sum(x * x for x in puntos["normal"]) ** 0.5
        if largo < 1e-8:
            raise ErrorProceso(f"{nombre}[{i}].normal no puede ser nula.")
        salida.append({
            "center": puntos["center"], "normal": [x / largo for x in puntos["normal"]],
            "radius": numero(zona.get("radius", z["radius"]["defecto"]), f"{nombre}[{i}].radius", z["radius"]["min"], z["radius"]["max"]),
            "strength": numero(zona.get("strength", z["strength"]["defecto"]), f"{nombre}[{i}].strength", z["strength"]["min"], z["strength"]["max"])})
    return salida


def vaciar_escena():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)


def importar_stl(w, ruta, nombre="PROCESO_entrada"):
    """Importa el .stl sin reorientar ni escalar y lo deja como un solo objeto con transformación horneada.
    No toca lo que ya hay en la escena: un proceso puede leer más de una malla."""
    antes = set(bpy.data.objects)
    bpy.ops.wm.stl_import(filepath=str(ruta), forward_axis="Y", up_axis="Z", global_scale=1.0)
    crudos = [o for o in bpy.data.objects if o not in antes and o.type == "MESH"]
    if not crudos:
        raise ErrorProceso("El archivo no contiene una malla STL legible: " + Path(ruta).name + ".")
    # El importador STL crea mallas nuevas sin modificadores. Hornea su transformación una vez.
    for o in crudos:
        o.data.transform(o.matrix_world)
        o.matrix_world = Matrix.Identity(4)
    ob = crudos[0] if len(crudos) == 1 else w.joined(crudos, nombre)
    ob.name = nombre
    if not ob.data.polygons:
        raise ErrorProceso("El archivo STL no contiene triángulos.")
    return ob


def area_mm2(ob):
    ob.data.calc_loop_triangles()
    n = len(ob.data.loop_triangles)
    if not n:
        return 0.0
    co = np.empty(len(ob.data.vertices) * 3, dtype=np.float32)
    ob.data.vertices.foreach_get("co", co)
    co = co.reshape((-1, 3)).astype(np.float64)
    tri = np.empty(n * 3, dtype=np.int32)
    ob.data.loop_triangles.foreach_get("vertices", tri)
    indices = tri.reshape((-1, 3))
    area_doble = 0.0
    for i in range(0, n, 65536):
        c = co[indices[i:i + 65536]]
        area_doble += np.linalg.norm(np.cross(c[:, 1] - c[:, 0], c[:, 2] - c[:, 0]), axis=1).sum()
    return float(area_doble * 0.5)


def censo(w, ob):
    m = w.topology(ob)
    m["areaMm2"] = round(area_mm2(ob), 3)
    m["volume"] = round(float(m["volume"]), 3)
    m["bounds"] = [[round(float(x), 4) for x in fila] for fila in m["bounds"]]
    m["sizeMm"] = [round(m["bounds"][1][i] - m["bounds"][0][i], 4) for i in range(3)]
    return m


def distancias(de, arbol, muestras, a_cerrada=False):
    """Distancia (mm) de una muestra de vértices de «de» a la superficie de «a».
    Si «a» es cerrada añade «fuera»: sólo los puntos que quedan FUERA del sólido «a» (el lado lo da la normal del
    punto más cercano). Sirve para comprobar contención: «sólo añade» o «sólo quita»."""
    co = np.empty(len(de.data.vertices) * 3, dtype=np.float32)
    de.data.vertices.foreach_get("co", co)
    co = co.reshape((-1, 3))
    # Distribución uniforme e inclusión de ambos extremos, sin exceder el tope publicado.
    indices = np.linspace(0, len(co) - 1, min(muestras, len(co)), dtype=np.intp)
    d, fuera = [], []
    for p in co[indices]:
        punto = Vector((float(p[0]), float(p[1]), float(p[2])))
        cerca, normal, _, dist = arbol.find_nearest(punto)
        d.append(dist)
        if a_cerrada:
            fuera.append(dist if (punto - cerca).dot(normal) > 0 else 0.0)
    d = np.array(d, dtype=np.float64)
    salida = {"max": round(float(d.max()), 5), "media": round(float(d.mean()), 5),
              "p95": round(float(np.percentile(d, 95)), 5), "muestras": int(len(d))}
    if a_cerrada:
        f = np.array(fuera, dtype=np.float64)
        salida["fuera"] = {"max": round(float(f.max()), 5), "p95": round(float(np.percentile(f, 95)), 5),
                           "puntos": int((f > 0).sum())}
    return salida


def escribir_stl(ob, ruta, cabecera):
    ob.data.calc_loop_triangles()
    co = np.empty(len(ob.data.vertices) * 3, dtype="<f4")
    ob.data.vertices.foreach_get("co", co)
    co = co.reshape((-1, 3))
    tri = np.empty(len(ob.data.loop_triangles) * 3, dtype="<u4")
    ob.data.loop_triangles.foreach_get("vertices", tri)
    indices = tri.reshape((-1, 3))
    tipo = np.dtype([("n", "<f4", (3,)), ("v", "<f4", (3, 3)), ("a", "<u2")])
    tmp = Path(str(ruta) + ".tmp")
    with open(tmp, "wb") as f:
        f.write(cabecera.encode("ascii", "replace")[:80].ljust(80, b" "))
        f.write(struct.pack("<I", len(indices)))
        for i in range(0, len(indices), 65536):
            esquinas = co[indices[i:i + 65536]]
            normales = np.cross(esquinas[:, 1] - esquinas[:, 0], esquinas[:, 2] - esquinas[:, 0])
            largo = np.linalg.norm(normales, axis=1)
            registros = np.zeros(len(esquinas), dtype=tipo)
            registros["n"] = normales / np.where(largo > 0, largo, 1)[:, None]
            registros["v"] = esquinas
            f.write(registros)
    os.replace(tmp, ruta)
    return len(indices)


def leer(datos, ruta):
    for clave in ruta.split("."):
        if not isinstance(datos, dict) or clave not in datos:
            return None
        datos = datos[clave]
    return datos


def evaluar(criterios, resultado, parametros):
    """Criterios declarados en el catálogo, evaluados contra las métricas medidas."""
    salida = []
    for c in criterios:
        medido = leer(resultado, c["metrica"])
        if "valor_de" in c:
            limite = parametros[c["valor_de"]] * c.get("factor", 1)
        elif "valor_de_metrica" in c:
            limite = leer(resultado, c["valor_de_metrica"])
        else:
            limite = c["valor"]
        if medido is None or limite is None:
            ok = False
        elif c["op"] == "==":
            ok = medido == limite
        else:
            ok = medido <= limite + c.get("margen", 0)
        salida.append({"id": c["id"], "ok": bool(ok), "medido": medido, "limite": limite, "op": c["op"], "descripcion": c["descripcion"]})
    return {"ok": all(c["ok"] for c in salida), "criterios": salida}


def correr(trabajo, carpeta):
    catalogo = json.loads((AQUI / "catalogo.json").read_text(encoding="utf-8"))
    nombre = trabajo.get("proceso")
    definicion = catalogo["procesos"].get(nombre) if isinstance(nombre, str) else None
    if definicion is None:
        raise ErrorProceso("Proceso desconocido: " + str(nombre) + ". Válidos: " + ", ".join(catalogo["procesos"]) + ".")
    p = validar_parametros(definicion["parametros"], trabajo.get("parametros") or {})
    limites = catalogo["limites"]
    entrada = Path(trabajo["entrada"]["ruta"])
    if entrada.suffix.lower() != ".stl" or not entrada.is_file():
        raise ErrorProceso("La entrada debe ser un archivo .stl existente.")
    if entrada.resolve().parent == carpeta.resolve():
        raise ErrorProceso("La entrada no puede estar dentro de la carpeta de este trabajo.")

    progreso(carpeta, "motor", 5, "Cargando el motor Blender de R")
    w = cargar_motor_r(trabajo["motor_r"])

    progreso(carpeta, "leer", 15, "Leyendo la malla de entrada")
    vaciar_escena()
    ob = importar_stl(w, entrada)
    medida_entrada = censo(w, ob)
    if definicion["entrada"]["requiere_cerrada"] and not medida_entrada["closed"]:
        raise ErrorProceso(f"«{nombre}» requiere una malla cerrada y la entrada tiene {medida_entrada['boundaryEdges']} aristas de borde. "
                           + ("Revisa los componentes: cada pieza debe ser cerrada." if nombre == "union" else "Corre antes el proceso «cerrar»."))
    resultado = {"ok": True, "trabajo": trabajo["id"], "proceso": nombre, "parametros": p, "unidades": "mm",
                 "entrada": medida_entrada, "entradas": {}, "salida": None, "motor_r": {}, "desviacion": None}
    extras = {}
    dadas = trabajo.get("entradas") or {}
    for clave, d in (definicion["entrada"].get("adicionales") or {}).items():
        ruta_extra = Path((dadas.get(clave) or {}).get("ruta") or "")
        if ruta_extra.suffix.lower() != ".stl" or not ruta_extra.is_file():
            raise ErrorProceso(f"«{nombre}» necesita «entradas.{clave}»: un archivo .stl existente.")
        if ruta_extra.resolve().parent == carpeta.resolve():
            raise ErrorProceso("Las entradas no pueden estar dentro de la carpeta de este trabajo.")
        extras[clave] = importar_stl(w, ruta_extra, "PROCESO_entrada_" + clave)
        resultado["entradas"][clave] = censo(w, extras[clave])
        if d["requiere_cerrada"] and not resultado["entradas"][clave]["closed"]:
            raise ErrorProceso(f"«entradas.{clave}» debe ser una malla cerrada y tiene "
                               f"{resultado['entradas'][clave]['boundaryEdges']} aristas de borde.")
    referencia = w.copy_mesh(ob, "PROCESO_referencia") if definicion["salida"] else None
    referencias_extra = {clave: w.copy_mesh(o, "PROCESO_referencia_" + clave) for clave, o in extras.items()}
    # «fuera» se decide con la normal: en las referencias cerradas se orienta hacia afuera (un .stl puede traerla invertida).
    for ref, medida in [(referencia, medida_entrada)] + [(referencias_extra[k], resultado["entradas"][k]) for k in extras]:
        if ref is not None and medida["closed"]:
            w.recalc(ref)

    def tope_de_triangulos(area, voxel):
        estimado = int(2 * area / (voxel ** 2))
        if estimado > limites["triangulos_estimados_max"]:
            raise ErrorProceso(f"Con vóxel {voxel} mm saldrían ~{estimado} triángulos (tope {limites['triangulos_estimados_max']} "
                               "por memoria del equipo). Usa un vóxel mayor.")
        resultado["motor_r"]["triangulosEstimados"] = estimado

    progreso(carpeta, "procesar", 35, definicion["titulo"])
    w.METRICS.clear()
    w.WARNINGS.clear()
    final = ob
    if nombre == "cerrar":
        w.closure(ob, 0.2, p["boundarySmooth"], p["baseDepth"])  # el vóxel no interviene en el cierre (remesh: False)
    elif nombre == "remallar":
        tope_de_triangulos(medida_entrada["areaMm2"], p["voxel"])
        w.voxel_remesh(ob, p["voxel"])
    elif nombre == "corte":
        final = w.offset_copy(ob, p["offset"], "PROCESO_corte")
    elif nombre == "bloqueo":
        # Cota superior del área: la entrada más las paredes y el fondo de la extrusión sobre su caja.
        sx, sy, _ = medida_entrada["sizeMm"]
        tope_de_triangulos(medida_entrada["areaMm2"] + 2 * (sx + sy) * p["extrusion"] + sx * sy, p["blockoutVoxel"])
        w.assign("original", ob)      # blockout() lee la capa «original» de R y no la modifica
        w.blockout(p)
        final = w.obj("bloqueo")
    elif nombre == "alivio":
        tope_de_triangulos(medida_entrada["areaMm2"], p["voxel"])
        w.assign("bloqueo", ob)       # relief() lee «bloqueo» y «original» y deja «alivio»; no modifica ninguna
        w.assign("original", extras["original"])
        w.relief(p, p["zones"])
        final = w.obj("alivio")
    elif nombre == "union":
        tope_de_triangulos(medida_entrada["areaMm2"], p["unionVoxel"])
        w.assign("componentes", ob)   # unify() lee «componentes» y deja «estructura»
        # Sin definiciones de componentes: un .stl no trae la marca del borde palatino, así que todo se remalla.
        final = w.finishing_module().unify(w, p, [])
    resultado["motor_r"].update(json.loads(json.dumps(w.METRICS, default=str)))
    avisos = list(w.WARNINGS)

    if definicion["salida"]:
        progreso(carpeta, "medir", 70, "Midiendo el resultado")
        w.check_nonempty(final, definicion["titulo"])
        medida_salida = censo(w, final)
        n = limites["muestras_desviacion"]
        depsgraph = bpy.context.evaluated_depsgraph_get()
        bvh_ref = BVHTree.FromObject(referencia, depsgraph)
        bvh_final = BVHTree.FromObject(final, depsgraph)
        resultado["desviacion"] = {"salida_a_entrada": distancias(final, bvh_ref, n, medida_entrada["closed"]),
                                   "entrada_a_salida": distancias(referencia, bvh_final, n, medida_salida["closed"])}
        for clave, ref in referencias_extra.items():
            resultado["desviacion"][clave + "_a_salida"] = distancias(ref, bvh_final, n, medida_salida["closed"])
        progreso(carpeta, "escribir", 90, "Escribiendo salida.stl")
        archivo = definicion["salida"]["archivo"]
        escribir_stl(final, carpeta / "salida.pendiente", f"PROCA proceso {nombre} / {trabajo['id']} / millimetres")
        medida_salida["archivo"] = archivo
        medida_salida["capaRSugerida"] = definicion["salida"]["capa_r_sugerida"]
        resultado["salida"] = medida_salida
    resultado["validacion"] = evaluar(definicion["criterios"], resultado, p)
    resultado["avisos"] = avisos
    resultado["motor"] = {"blender": bpy.app.version_string, "segundos": round(time.time() - T0, 2)}
    return resultado


def main():
    argumentos = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if len(argumentos) != 1:
        print("PROCESO: uso: blender -b --python ejecutor.py -- <trabajo.json>", flush=True)
        sys.exit(2)
    ruta = Path(argumentos[0]).resolve()
    carpeta = ruta.parent
    try:
        trabajo = json.loads(ruta.read_text(encoding="utf-8"))
        resultado = correr(trabajo, carpeta)
    except Exception as e:  # noqa: BLE001
        esperado = isinstance(e, (ErrorProceso, ValueError))
        if not esperado:
            traceback.print_exc()
        mensaje = str(e) if esperado else f"Fallo interno del proceso ({type(e).__name__}); ver blender.log."
        print("PROCESO: ERROR: " + mensaje, flush=True)
        escribir_json(carpeta / "resultado.json", {"ok": False, "error": mensaje, "segundos": round(time.time() - T0, 2)})
        sys.exit(1)
    escribir_json(carpeta / "resultado.json", resultado)
    progreso(carpeta, "listo", 100, "Proceso terminado")
    sys.exit(0)


main()
