# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""PROCA R · Trazo — interfaz de dibujo en Blender para el removible (PPR).

Dibujas sobre el modelo (mouse o tableta) cómo debe ir la estructura:
placa / conector mayor, ganchos, descansos, conectores menores, barras y línea de
terminación. Los trazos se ajustan a la superficie del modelo y se entregan a PROCA R
en SU formato (mm, mismo marco que la capa STL del caso). R sigue siendo el motor:
Blender aquí es solo la superficie de dibujo (no se usa como motor de geometría).

Instalación: Edit > Preferences > Add-ons > Install from Disk… (este archivo),
o  blender --python proca_trazo.py  para una sesión suelta.
Panel: vista 3D > barra lateral (N) > pestaña «PROCA R».
"""

bl_info = {
    "name": "PROCA R · Trazo",
    "author": "PROCA",
    "version": (0, 2, 0),
    "blender": (4, 2, 0),
    "location": "Vista 3D > Barra lateral > PROCA R",
    "description": "Dibuja sobre el modelo el diseño del removible y envíalo a PROCA R",
    "category": "3D View",
}

import base64
import heapq
import json
import math
import re
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

import bpy
import bmesh
from bpy.app.handlers import persistent
from bpy.props import (BoolProperty, EnumProperty, FloatProperty, IntProperty,
                       StringProperty)
from mathutils import Vector
from mathutils.bvhtree import BVHTree

COLECCION = "PROCA Trazos"
ID_PREFIJO = "trazo-"
MODELO_PROP = "proca_modelo"

# tipo -> (etiqueta, cerrado por defecto, color RGBA, destino en el borrador de R)
TIPOS = {
    "placa": ("Placa / conector mayor", True, (0.95, 0.55, 0.10, 1), "components"),
    "gancho": ("Gancho (retenedor)", False, (0.15, 0.55, 0.95, 1), "components"),
    "descanso": ("Descanso / apoyo", False, (0.85, 0.15, 0.25, 1), "components"),
    "conector": ("Conector menor", False, (0.20, 0.75, 0.35, 1), "components"),
    "barra": ("Barra", False, (0.65, 0.35, 0.90, 1), "components"),
    "curva": ("Curva libre", False, (0.80, 0.80, 0.20, 1), "components"),
    "terminacion": ("Línea de terminación", False, (0.10, 0.85, 0.85, 1), "finishLines"),
}
TIPOS_ENUM = [(k, v[0], "") for k, v in TIPOS.items()]

# Límites del validador de R (server.py::components)
MAX_PUNTOS_PLACA = 2000
MAX_PUNTOS = 200
MIN_PUNTOS = {"placa": 3}
TOLERANCIA_SEGMENTO_MM = 0.05


# ───────────────────────── geometría pura (sin UI; testeable) ─────────────────────────

def _largo(puntos, cerrado=False):
    total = sum((puntos[i] - puntos[i - 1]).length for i in range(1, len(puntos)))
    if cerrado and len(puntos) > 2:
        total += (puntos[0] - puntos[-1]).length
    return total


def remuestrear(puntos, separacion, cerrado=False, limite=None):
    """Puntos equidistantes a lo largo de la polilínea (conserva extremos)."""
    if len(puntos) < 2 or separacion <= 0:
        return list(puntos)
    ruta = list(puntos) + ([puntos[0]] if cerrado else [])
    acum = [0.0]
    for i in range(1, len(ruta)):
        acum.append(acum[-1] + (ruta[i] - ruta[i - 1]).length)
    total = acum[-1]
    if total < 1e-9:
        return [puntos[0]]
    n = max(3 if cerrado else 1, int(round(total / separacion)))
    if limite is not None:
        n = min(n, limite if cerrado else limite - 1)
    salida, j = [], 1
    for k in range(n + 1):
        d = total * k / n
        while j < len(acum) - 1 and acum[j] < d:
            j += 1
        seg = acum[j] - acum[j - 1]
        t = 0.0 if seg < 1e-12 else (d - acum[j - 1]) / seg
        salida.append(ruta[j - 1].lerp(ruta[j], min(max(t, 0.0), 1.0)))
    if cerrado:
        salida.pop()  # R guarda una sola copia del punto de cierre
    return salida


def suavizar(puntos, pasadas, cerrado=False):
    """Media móvil de 3 puntos; en abiertos conserva los extremos."""
    pts = [p.copy() for p in puntos]
    n = len(pts)
    if n < 3:
        return pts
    for _ in range(pasadas):
        nuevo = [p.copy() for p in pts]
        rango = range(n) if cerrado else range(1, n - 1)
        for i in rango:
            nuevo[i] = (pts[(i - 1) % n] + pts[i] * 2 + pts[(i + 1) % n]) / 4
        pts = nuevo
    return pts


def pegar_a_superficie(bvh, puntos):
    """Proyecta cada punto al triángulo más cercano del modelo."""
    salida = []
    for p in puntos:
        hit = bvh.find_nearest(p)
        salida.append(hit[0].copy() if hit[0] is not None else p.copy())
    return salida


def densificar(bvh, control, separacion, cerrado=False):
    """Une los clics con segmentos que SIGUEN la superficie (no la atraviesan)."""
    if len(control) < 2:
        return pegar_a_superficie(bvh, control)
    ruta = remuestrear(control, separacion, cerrado, MAX_PUNTOS_PLACA)
    return pegar_a_superficie(bvh, ruta)


def refinar_segmentos(bvh, puntos, cerrado, limite):
    """Refina primero las cuerdas más alejadas de la superficie en su punto medio."""
    pendientes = []
    ordenados = dict(enumerate(puntos))
    n = len(puntos)

    def evaluar(i, j, a, b):
        medio = (a + b) / 2
        proyectado, _, _, distancia = bvh.find_nearest(medio)
        if proyectado is not None and distancia > TOLERANCIA_SEGMENTO_MM:
            k = (i + j) / 2
            if i < k < j and min((proyectado - a).length, (proyectado - b).length) > .001:
                heapq.heappush(pendientes, (-distancia, i, j, k, proyectado))

    for i in range(n if cerrado else n - 1):
        evaluar(i, i + 1, puntos[i], puntos[(i + 1) % n])
    while pendientes and len(ordenados) < limite:
        _, i, j, medio, punto = heapq.heappop(pendientes)
        ordenados[medio] = punto
        evaluar(i, medio, ordenados[i], punto)
        evaluar(medio, j, punto, ordenados[j % n])
    return [ordenados[k] for k in sorted(ordenados)]


def preparar_trazo(bvh, crudo, tipo, separacion, pasadas_suavizado, cerrado):
    """Puntos del trazo ya finales: suavizados, equiespaciados, pegados y dentro de los límites de R."""
    if len(crudo) < 2:
        return pegar_a_superficie(bvh, crudo)
    limite = MAX_PUNTOS_PLACA if tipo == "placa" else MAX_PUNTOS
    pts = remuestrear(crudo, separacion, cerrado, limite * 2)
    if pasadas_suavizado:
        pts = suavizar(pts, pasadas_suavizado, cerrado)
    pts = pegar_a_superficie(bvh, pts)
    if len(pts) > limite:
        pts = remuestrear(pts, separacion, cerrado, limite)
        pts = pegar_a_superficie(bvh, pts)
    return refinar_segmentos(bvh, pts, cerrado, limite) if len(pts) < limite else pts


def _redondear(p):
    return [round(p[0], 4), round(p[1], 4), round(p[2], 4)]


EXTRA_VECTORES = ("pointWidths", "pointHeights", "pointRadii")


def aplicar_medidas(obj, tipo, n, extra):
    """Muestra en Blender el grosor del trazo (ancho/alto por punto de R) con el bisel de la curva."""
    if tipo == "placa":
        obj.data.bevel_depth = max(0.1, float(extra.get("thickness", 0.8)) / 2)
        return
    radio = float(extra.get("radius", 0.6))
    redondo = extra.get("profile", "round") == "round"

    def diam(clave, vec, i):
        if isinstance(extra.get(vec), list) and len(extra[vec]) == n:
            return float(extra[vec][i])
        return 2 * radio if redondo else float(extra.get(clave, 1.8 if clave == "width" else 3.0))
    obj.data.bevel_depth = 0.5
    for i, sp in enumerate(obj.data.splines[0].points):
        sp.radius = (diam("width", "pointWidths", i) + diam("height", "pointHeights", i)) / 2


def componente_desde(obj):
    """Un objeto-trazo -> dict en el formato de R. Devuelve (destino, dict)."""
    tipo = obj["proca_tipo"]
    destino = TIPOS[tipo][3]
    spline = obj.data.splines[0]
    mw = obj.matrix_world
    puntos = [_redondear(mw @ Vector(p.co[:3])) for p in spline.points]
    cerrado = bool(obj.get("proca_cerrado", TIPOS[tipo][1]))
    if tipo == "gancho":
        cerrado = False
    item = {"id": obj["proca_id"], "type": "terminacion" if destino == "finishLines" else tipo,
            "points": puntos}
    if tipo == "placa":
        item.update(closed=True, boundaryMode="polyline")
    elif cerrado:
        item["closed"] = True
    extra = obj.get("proca_extra")
    if extra:
        try:
            extra = json.loads(extra)
        except ValueError:
            extra = {}
        for k, v in extra.items():
            if k in ("points", "id", "type"):
                continue
            if k in EXTRA_VECTORES and not (isinstance(v, list) and len(v) == len(puntos)):
                continue  # cambiaste el número de puntos: la medida por punto ya no corresponde
            item.setdefault(k, v)
    # R solo conserva «tooth» en pónticos: el diente viaja aparte, en «anotaciones» del JSON.
    return destino, item


def anotacion_de(obj):
    diente = str(obj.get("proca_diente", "")).strip()
    if diente and re.fullmatch(r"[1-4][1-8]", diente):
        return {"id": obj["proca_id"], "diente": diente}
    return None


def armar_borrador(objetos):
    out = {"components": [], "finishLines": []}
    for obj in objetos:
        destino, item = componente_desde(obj)
        minimo = MIN_PUNTOS.get(item["type"], 2)
        if len(item["points"]) < minimo:
            raise ValueError(f"{obj.name}: {item['type']} necesita al menos {minimo} puntos.")
        out[destino].append(item)
    return out


# ───────────────────────── escena ─────────────────────────

def coleccion_trazos(crear=True):
    col = bpy.data.collections.get(COLECCION)
    if col is None and crear:
        col = bpy.data.collections.new(COLECCION)
        bpy.context.scene.collection.children.link(col)
    return col


def objetos_trazo():
    col = coleccion_trazos(False)
    if not col:
        return []
    return sorted([o for o in col.objects if o.get("proca_tipo")], key=lambda o: o.get("proca_orden", 0))


def objeto_modelo(context=None):
    ctx = context or bpy.context
    for o in ctx.scene.objects:
        if o.get(MODELO_PROP):
            return o
    return None


_indice_modelo = {}


@persistent
def _invalidar_indice(_scene, depsgraph):
    ids = _indice_modelo.get("ids", ())
    if ids and any(u.id.original.session_uid in ids and (u.is_updated_geometry or u.is_updated_transform)
                   for u in depsgraph.updates):
        _indice_modelo.clear()


@persistent
def _vaciar_indice(*_):
    _indice_modelo.clear()


def bvh_modelo(obj):
    """Índice de la superficie evaluada en coordenadas de la escena (mm)."""
    dg = bpy.context.evaluated_depsgraph_get()
    modelo = obj.evaluated_get(dg)
    ids = (obj.session_uid, obj.data.session_uid)
    matriz = modelo.matrix_world
    clave = (ids, tuple(tuple(fila) for fila in matriz))
    if _indice_modelo.get("clave") == clave:
        return _indice_modelo["bvh"]
    if matriz.is_identity:
        arbol = BVHTree.FromObject(obj, dg)
    else:
        # La distancia mínima bajo una escala no uniforme se mide en el marco de R.
        malla = bmesh.new()
        try:
            malla.from_mesh(modelo.data)
            malla.transform(matriz)
            malla.normal_update()
            arbol = BVHTree.FromBMesh(malla)
        finally:
            malla.free()
    _indice_modelo.update(ids=ids, clave=clave, bvh=arbol)
    return arbol


def _material_color(color):
    nombre = "PROCA Trazo " + "".join(f"{int(c * 255):02x}" for c in color[:3])
    mat = bpy.data.materials.get(nombre)
    if mat is None:
        mat = bpy.data.materials.new(nombre)
        mat.diffuse_color = color
    return mat


def crear_trazo(tipo, puntos, cerrado=None, diente="", nombre=None, vista=False, id_fijo=None, extra=None):
    """Crea el objeto-curva de un trazo. vista=True: solo vista previa (no cuenta como trazo)."""
    etiqueta, cerrado_def, color, _ = TIPOS[tipo]
    cerrado = cerrado_def if cerrado is None else cerrado
    orden = int(time.time() * 1000) % 10**9
    usados = {o.get("proca_id") for o in objetos_trazo()}
    n_prev = len(usados) + 1
    while f"{ID_PREFIJO}{tipo}-{n_prev}" in usados:
        n_prev += 1
    nombre = nombre or f"{tipo}-{n_prev}"
    curva = bpy.data.curves.new(nombre, "CURVE")
    curva.dimensions = "3D"
    curva.bevel_depth = 0.18
    curva.bevel_resolution = 2
    spline = curva.splines.new("POLY")
    spline.points.add(len(puntos) - 1)
    for sp, p in zip(spline.points, puntos):
        sp.co = (p.x, p.y, p.z, 1.0)
    spline.use_cyclic_u = bool(cerrado)
    obj = bpy.data.objects.new(nombre, curva)
    obj.color = color
    obj.data.materials.append(_material_color(color))
    obj.show_in_front = True
    if vista:
        bpy.context.scene.collection.objects.link(obj)
        return obj
    obj["proca_tipo"] = tipo
    obj["proca_cerrado"] = bool(cerrado)
    obj["proca_diente"] = diente
    obj["proca_id"] = id_fijo or f"{ID_PREFIJO}{tipo}-{n_prev}"
    obj["proca_orden"] = orden
    if extra:
        obj["proca_extra"] = json.dumps(extra)
        aplicar_medidas(obj, tipo, len(puntos), extra)
    coleccion_trazos().objects.link(obj)
    return obj


# ───────────────────────── conexión con R ─────────────────────────

class ErrorR(Exception):
    pass


def _token():
    """Token de la cuenta R (solo en preferencias del usuario, nunca en el .blend)."""
    try:
        return bpy.context.preferences.addons[__name__].preferences.token.strip()
    except Exception:
        return ""


def _http(base, ruta, cuerpo=None, actor=None, binario=False, timeout=20):
    url = base.rstrip("/") + ruta
    datos = None
    cab = {}
    if cuerpo is not None:
        datos = json.dumps(cuerpo).encode("utf-8")
        cab["Content-Type"] = "application/json"
    if actor:
        cab["X-Proca-Actor"] = actor
    token = _token()
    if token:
        cab["Authorization"] = "Bearer " + token
    req = urllib.request.Request(url, data=datos, headers=cab)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            crudo = r.read()
    except urllib.error.HTTPError as e:
        try:
            detalle = json.loads(e.read().decode("utf-8"))
        except Exception:
            detalle = {}
        if e.code in (401, 403) and ruta.startswith("/data/"):
            raise ErrorR("R exige una cuenta con licencia R vigente para exportar el STL. Pega tu token en "
                         "Preferencias > Add-ons > PROCA R · Trazo, o usa «Cargar STL» con el original.stl "
                         "de la carpeta del caso (NO el escaneo crudo: R lo reorienta).")
        raise ErrorR(f"R respondió {e.code}: {detalle.get('error') or detalle or e.reason}")
    except (urllib.error.URLError, OSError) as e:
        raise ErrorR("No se alcanza PROCA R en " + base + ". Abre PROCA R (Abrir-PROCA-R.cmd) y reintenta. " + str(e))
    return crudo if binario else json.loads(crudo.decode("utf-8"))


def estado_r(base, caso=None):
    q = "?" + urllib.parse.urlencode({"caseId": caso}) if caso else ""
    return _http(base, "/api/state" + q)


def fusionar_con_r(base, caso, borrador):
    """Cuerpo de /api/design: el diseño del caso con los 'trazo-*' reemplazados por los de Blender.
    No escribe nada en R."""
    est = estado_r(base, caso)
    modelo = objeto_modelo()
    caso_modelo = modelo.get("proca_caso") if modelo else None
    if caso_modelo and caso_modelo != est.get("caseId"):
        raise ErrorR("El modelo de dibujo pertenece a otro caso. Vuelve a cargar la capa correcta.")
    caso = caso or est.get("caseId")
    if not caso:
        raise ErrorR("R no tiene un caso abierto.")
    ajeno = lambda c: not str(c.get("id", "")).startswith(ID_PREFIJO)
    comp = [c for c in est.get("components", []) if ajeno(c)] + borrador["components"]
    fin = [c for c in est.get("finishLines", []) if ajeno(c)] + borrador["finishLines"]
    return {"caseId": caso, "baseRevision": int(est["revision"]),
            "components": comp, "finishLines": fin}


def enviar_a_r(base, caso, borrador):
    """Fusiona los trazos con el diseño de R (reemplaza solo los 'trazo-*') y lo aplica como el humano
    que dibuja (R conserva historial: se puede deshacer allá)."""
    return _http(base, "/api/design", fusionar_con_r(base, caso, borrador))


def cargar_malla_de_r(base, caso, capa=None):
    """Descarga el STL de la capa de trabajo (alivio) u original del caso. Devuelve ruta temporal."""
    import os
    import tempfile
    est = estado_r(base, caso)
    capas = est.get("layers", {})
    elegida = capa or ("alivio" if "alivio" in capas else "original")
    info = capas.get(elegida) or {}
    url = info.get("stlUrl")
    if not url:
        raise ErrorR(f"El caso no tiene capa STL ({elegida}). Prepárala en R.")
    crudo = _http(base, url, binario=True, timeout=120)
    fd, ruta = tempfile.mkstemp(prefix="proca_trazo_", suffix=".stl")
    os.close(fd)
    with open(ruta, "wb") as f:
        f.write(crudo)
    return ruta, elegida, est


def importar_stl(ruta, nombre):
    antes = set(bpy.data.objects)
    if hasattr(bpy.ops.wm, "stl_import"):
        bpy.ops.wm.stl_import(filepath=ruta, forward_axis="Y", up_axis="Z", global_scale=1.0)
    else:  # Blender < 4.0
        bpy.ops.import_mesh.stl(filepath=ruta, axis_forward="Y", axis_up="Z", global_scale=1.0)
    nuevos = [o for o in bpy.data.objects if o not in antes]
    if not nuevos:
        raise ErrorR("Blender no importó ningún objeto del STL.")
    obj = nuevos[0]
    if obj.type != "MESH" or not len(obj.data.polygons):
        bpy.data.objects.remove(obj, do_unlink=True)
        raise ErrorR("El STL no contiene triángulos.")
    obj.name = nombre
    obj[MODELO_PROP] = True
    obj["proca_archivo"] = ruta
    obj.color = (0.86, 0.84, 0.80, 1.0)
    return obj


def configurar_escena(context):
    us = context.scene.unit_settings
    us.system = "METRIC"
    us.scale_length = 0.001  # 1 unidad de Blender = 1 mm (el marco de R)
    us.length_unit = "MILLIMETERS"
    for a in context.screen.areas if context.screen else []:
        if a.type == "VIEW_3D":
            a.spaces[0].shading.color_type = "OBJECT"
            a.spaces[0].clip_end = 5000


# ───────────────────────── interfaz web (ligera) ─────────────────────────

PUERTO_WEB = 8845


def carpeta_compartida():
    import os
    from pathlib import Path
    base = os.environ.get("PROCA_TRAZO_DIR") or (
        Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "PROCA" / "Trazo")
    return Path(base)


def importar_documento(doc, reemplazar=True):
    """Crea los trazos de un JSON (de la web o exportado) con sus ids. Devuelve cuántos."""
    if reemplazar:
        for o in objetos_trazo():
            bpy.data.objects.remove(o, do_unlink=True)
    dientes = {a.get("id"): a.get("diente", "") for a in doc.get("anotaciones", []) if isinstance(a, dict)}
    n = 0
    for clave in ("components", "finishLines"):
        for item in doc.get(clave, []):
            tipo = item.get("type")
            if tipo not in TIPOS:
                tipo = "curva"
            pts = [Vector(p) for p in item.get("points", [])]
            if len(pts) < 2:
                continue
            cerrado = bool(item.get("closed", TIPOS[tipo][1]))
            extra = {k: v for k, v in item.items() if k not in ("points", "id", "type")}
            crear_trazo(tipo, pts, cerrado=cerrado, diente=dientes.get(item.get("id"), ""),
                        id_fijo=str(item.get("id")) if item.get("id") else None, extra=extra)
            n += 1
    return n


def web_escuchando(puerto=PUERTO_WEB):
    import socket
    with socket.socket() as s:
        s.settimeout(0.3)
        return s.connect_ex(("127.0.0.1", puerto)) == 0


def abrir_web(ruta_stl=None):
    import subprocess
    import sys
    import webbrowser
    from pathlib import Path
    if not web_escuchando():
        script = Path(__file__).resolve().parent / "trazo_web.py"
        if not script.is_file():
            raise ErrorR("No encuentro trazo_web.py junto al add-on.")
        cmd = [sys.executable, str(script), "--port", str(PUERTO_WEB)]
        if ruta_stl:
            cmd += ["--stl", str(ruta_stl)]
        subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        import time as _t
        for _ in range(30):
            if web_escuchando():
                break
            _t.sleep(0.1)
    webbrowser.open(f"http://127.0.0.1:{PUERTO_WEB}/")


# ───────────────────────── puente con el LLM (PROCA MCP) ─────────────────────────
#
# Un servidor TCP en 127.0.0.1 DENTRO de Blender, una línea JSON por orden. El hub (proca-mcp/hub.mjs)
# lo expone al LLM como trazo_*. Reglas:
#  · Juego CERRADO de órdenes (abajo, ORDENES): no hay «ejecutar código». El LLM dibuja, mira y mide.
#  · Solo loopback + token aleatorio por sesión (puente.json, en la carpeta del usuario).
#  · Todo se ejecuta en el hilo principal de Blender (bpy.app.timers); los hilos de red solo encolan.
#  · «Enviar a R» NO está aquí: el agente solo PROPONE (hub -> r_design_set, versión ia:*); el humano
#    aplica con el botón «Enviar a PROCA R».

import hmac
import os
import queue
import secrets
import socket
import threading

PUERTO_PUENTE = 9877
MAX_LINEA = 4 * 1024 * 1024
ESPERA_ORDEN = 90
MAX_PUNTOS_ORDEN = 5000
VISTAS = {  # dirección de la cámara respecto al modelo (en el marco de R)
    "superior": (0, 0, 1), "inferior": (0, 0, -1), "frontal": (0, -1, 0), "posterior": (0, 1, 0),
    "derecha": (1, 0, 0), "izquierda": (-1, 0, 0), "iso": (0.6, -0.6, 0.5),
}


class ErrorPuente(Exception):
    pass


def _vec(p, etiqueta="punto"):
    ok = (isinstance(p, (list, tuple)) and len(p) == 3 and
          all(isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) and abs(x) <= 10000
              for x in p))
    if not ok:
        raise ErrorPuente(f"Cada {etiqueta} requiere tres números (mm), entre -10000 y 10000.")
    return Vector(p)


def _lista_puntos(valor, minimo):
    if not isinstance(valor, list) or len(valor) < minimo or len(valor) > MAX_PUNTOS_ORDEN:
        raise ErrorPuente(f"«puntos» debe ser una lista de {minimo} a {MAX_PUNTOS_ORDEN} puntos [x,y,z] en mm.")
    return [_vec(p) for p in valor]


def _modelo_requerido():
    m = objeto_modelo()
    if m is None:
        raise ErrorPuente("No hay modelo cargado: usa trazo_cargar_modelo.")
    return m


def _caja(obj):
    esquinas = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    mn = Vector([min(c[i] for c in esquinas) for i in range(3)])
    mx = Vector([max(c[i] for c in esquinas) for i in range(3)])
    return mn, mx


def _r3(v):
    return [round(v[0], 3), round(v[1], 3), round(v[2], 3)]


def _resumen_trazo(obj):
    spline = obj.data.splines[0]
    pts = [obj.matrix_world @ Vector(p.co[:3]) for p in spline.points]
    cerrado = bool(obj.get("proca_cerrado"))
    extra = obj.get("proca_extra")
    return {"id": obj["proca_id"], "tipo": obj["proca_tipo"], "cerrado": cerrado, "puntos": len(pts),
            "largo_mm": round(_largo(pts, cerrado), 2), "diente": obj.get("proca_diente") or None,
            "medidas": json.loads(extra) if extra else {}}


def _poner_modelo(ruta, nombre, context, caso=None):
    anteriores = [o for o in context.scene.objects if o.get(MODELO_PROP)]
    if anteriores and objetos_trazo():
        previo = anteriores[0]
        mismo_caso = caso and previo.get("proca_caso") == caso
        mismo_archivo = (not caso and not previo.get("proca_caso") and
                         os.path.normcase(os.path.abspath(ruta)) == os.path.normcase(os.path.abspath(previo.get("proca_archivo", ""))))
        if not (mismo_caso or mismo_archivo):
            raise ErrorR("Hay trazos sobre otro modelo. Guarda los trazos y retíralos antes de cambiar de modelo.")
    obj = importar_stl(ruta, nombre)
    if caso:
        obj["proca_caso"] = caso
    for o in anteriores:
        bpy.data.objects.remove(o, do_unlink=True)
    configurar_escena(context)
    return obj


def orden_estado(a):
    ctx = bpy.context
    p = ctx.scene.proca_trazo
    info = {"app": "PROCA Trazo", "version": ".".join(map(str, bl_info["version"])),
            "blender": bpy.app.version_string, "unidades": "mm (1 unidad de Blender = 1 mm; marco de R)",
            "caso": p.caso or None, "url_r": p.url, "modelo": None,
            "trazos": [_resumen_trazo(o) for o in objetos_trazo()], "tipos": sorted(TIPOS)}
    m = objeto_modelo(ctx)
    if m:
        mn, mx = _caja(m)
        info["modelo"] = {"nombre": m.name, "triangulos": len(m.data.polygons), "min": _r3(mn), "max": _r3(mx),
                          "centro": _r3((mn + mx) / 2), "dimensiones": _r3(mx - mn)}
    return info


def orden_cargar_modelo(a):
    ctx = bpy.context
    p = ctx.scene.proca_trazo
    ruta = a.get("ruta")
    caso = a.get("caso")
    if caso is not None and (not isinstance(caso, str) or not re.fullmatch(r"[a-f0-9]{12}", caso)):
        raise ErrorPuente("Se requiere el id de caso de PROCA R.")
    if ruta:
        ruta = str(ruta)
        if not ruta.lower().endswith(".stl") or not os.path.isfile(ruta):
            raise ErrorPuente("«ruta» debe ser un .stl existente. No cargues el escaneo crudo: R lo reorienta.")
        obj = _poner_modelo(ruta, "Modelo", ctx, caso)
        p.caso = caso or ""
        capa = "archivo"
    else:  # desde R: la URL y el token son los que puso el humano en el panel/preferencias
        ruta, capa, est = cargar_malla_de_r(p.url, caso, a.get("capa"))
        obj = _poner_modelo(ruta, f"Modelo {capa}", ctx, est.get("caseId"))
        p.caso = est.get("caseId", p.caso)
    ctx.view_layer.update()
    return {"capa": capa, **orden_estado({})}


def orden_crear_trazo(a):
    tipo = a.get("tipo")
    if tipo not in TIPOS:
        raise ErrorPuente(f"«tipo» debe ser uno de: {', '.join(sorted(TIPOS))}.")
    modelo = _modelo_requerido()
    p = bpy.context.scene.proca_trazo
    crudos = _lista_puntos(a.get("puntos"), MIN_PUNTOS.get(tipo, 2))
    cerrado = True if tipo == "placa" else (False if tipo == "gancho" else bool(a.get("cerrado", TIPOS[tipo][1])))
    sep = float(a.get("separacion", p.separacion))
    suav = int(a.get("suavizado", p.suavizado))
    if not (0.1 <= sep <= 5.0) or not (0 <= suav <= 10):
        raise ErrorPuente("«separacion» va de 0.1 a 5 mm y «suavizado» de 0 a 10.")
    diente = str(a.get("diente", "") or "")
    if diente and not re.fullmatch(r"[1-4][1-8]", diente):
        raise ErrorPuente("«diente» es FDI de dos cifras (11–48).")
    ident = a.get("id")
    if ident is not None and not re.fullmatch(r"trazo-[a-z0-9-]{1,40}", str(ident)):
        raise ErrorPuente("«id» debe empezar por «trazo-» (minúsculas, números y guiones).")
    extra = a.get("medidas") or {}
    if not isinstance(extra, dict) or len(json.dumps(extra)) > 20000:
        raise ErrorPuente("«medidas» debe ser un objeto pequeño con las medidas de R (thickness, radius, …).")
    extra = {k: v for k, v in extra.items() if k not in ("points", "id", "type")}
    bvh = bvh_modelo(modelo)
    lejos = max(bvh.find_nearest(c)[3] or 0.0 for c in crudos)
    ajustar = bool(a.get("ajustar", True))
    pts = preparar_trazo(bvh, crudos, tipo, sep, suav, cerrado) if ajustar else crudos
    limite = MAX_PUNTOS_PLACA if tipo == "placa" else MAX_PUNTOS
    if len(pts) > limite:
        raise ErrorPuente(f"R admite hasta {limite} puntos para {tipo}.")
    if len({tuple(_redondear(p)) for p in pts}) < MIN_PUNTOS.get(tipo, 2):
        raise ErrorPuente("El trazo se reduce a muy pocos puntos distintos sobre el modelo.")
    for k in EXTRA_VECTORES:
        if isinstance(extra.get(k), list) and len(extra[k]) != len(pts):
            raise ErrorPuente(f"«{k}» tiene {len(extra[k])} valores y el trazo quedó con {len(pts)} puntos: "
                              "usa «ajustar»: false para conservar tus puntos tal cual.")
    anteriores = [o for o in objetos_trazo() if ident and o["proca_id"] == ident]
    obj = crear_trazo(tipo, pts, cerrado=cerrado, diente=diente, id_fijo=ident, extra=extra or None)
    for anterior in anteriores:
        bpy.data.objects.remove(anterior, do_unlink=True)
    bpy.context.view_layer.update()
    res = _resumen_trazo(obj)
    res["puntos_enviados_lejos_de_la_superficie_mm"] = round(lejos, 3)
    n = len(pts)
    medios = ((pts[i] + pts[(i + 1) % n]) / 2 for i in range(n if cerrado else n - 1))
    desviacion = max(bvh.find_nearest(medio)[3] for medio in medios)
    res["desviacion_max_puntos_medios_mm"] = round(desviacion, 4)
    if lejos > 2.0 and ajustar:
        res["aviso"] = ("Algún punto estaba a más de 2 mm del modelo y se pegó a la superficie: "
                        "mira trazo_vista o usa trazo_sondear antes de proponer.")
    if desviacion > TOLERANCIA_SEGMENTO_MM:
        res["aviso"] = (res.get("aviso", "") + " Revisa la adaptación entre puntos del trazo.").strip()
    return res


def orden_listar(a):
    return {"trazos": [_resumen_trazo(o) for o in objetos_trazo()]}


def orden_borrar(a):
    if a.get("todos"):
        obs = objetos_trazo()
    else:
        obs = [o for o in objetos_trazo() if o["proca_id"] == a.get("id")]
        if not obs:
            raise ErrorPuente("No existe un trazo con ese id (trazo_listar los muestra).")
    n = len(obs)
    for o in obs:
        bpy.data.objects.remove(o, do_unlink=True)
    return {"borrados": n, "quedan": len(objetos_trazo())}


def orden_documento(a):
    try:
        return documento_trazos(bpy.context)
    except ValueError as e:
        raise ErrorPuente(str(e))


def orden_borrador_r(a):
    """Diseño de R con los trazos fusionados (sin escribir). El hub lo entrega a r_design_set (proponer)."""
    p = bpy.context.scene.proca_trazo
    borr = armar_borrador(objetos_trazo())
    if not (borr["components"] or borr["finishLines"]):
        raise ErrorPuente("No hay trazos que proponer.")
    cuerpo = fusionar_con_r(p.url, p.caso or None, borr)
    return {"caseId": cuerpo["caseId"], "baseRevision": cuerpo["baseRevision"],
            "draft": {"components": cuerpo["components"], "finishLines": cuerpo["finishLines"]},
            "trazos": len(borr["components"]) + len(borr["finishLines"])}


def orden_sondear(a):
    modelo = _modelo_requerido()
    bvh = bvh_modelo(modelo)
    salida = {}
    if a.get("puntos") is not None:
        res = []
        puntos = _lista_puntos(a["puntos"], 1)
        if len(puntos) > 200:
            raise ErrorPuente("Sondea hasta 200 puntos por llamada.")
        for v in puntos:
            loc, nor, _i, dist = bvh.find_nearest(v)
            res.append(None if loc is None else {"superficie": _r3(loc), "normal": _r3(nor), "distancia_mm": round(dist, 3)})
        salida["cercanos"] = res
    if a.get("rayos") is not None:
        rayos = a["rayos"]
        if not isinstance(rayos, list) or not (1 <= len(rayos) <= 200):
            raise ErrorPuente("«rayos» es una lista de 1 a 200 objetos {origen:[x,y,z], direccion:[x,y,z]}.")
        res = []
        for r in rayos:
            if not isinstance(r, dict):
                raise ErrorPuente("Cada rayo es {origen, direccion}.")
            d = _vec(r.get("direccion"), "dirección")
            if d.length < 1e-9:
                raise ErrorPuente("La dirección del rayo no puede ser cero.")
            loc, nor, _i, dist = bvh.ray_cast(_vec(r.get("origen"), "origen"), d.normalized())
            res.append(None if loc is None else {"superficie": _r3(loc), "normal": _r3(nor), "distancia_mm": round(dist, 3)})
        salida["rayos"] = res
    if not salida:
        raise ErrorPuente("Pide «puntos» (superficie más cercana) o «rayos».")
    return salida


def orden_captura(a):
    """PNG del modelo y los trazos con una cámara ortográfica temporal (no toca tu vista)."""
    import mathutils
    modelo = _modelo_requerido()
    vista = a.get("vista", "superior")
    if vista not in VISTAS:
        raise ErrorPuente(f"«vista» debe ser una de: {', '.join(VISTAS)}.")
    rx, ry = int(a.get("ancho", 900)), int(a.get("alto", 700))
    if not (200 <= rx <= 1600 and 200 <= ry <= 1600):
        raise ErrorPuente("«ancho» y «alto» van de 200 a 1600 px.")
    escena = bpy.context.scene
    mn, mx = _caja(modelo)
    centro = (mn + mx) / 2
    diag = (mx - mn).length
    d = Vector(VISTAS[vista]).normalized()
    hacia = -d
    if abs(d.z) > 0.999:
        rot = mathutils.Euler((0.0, 0.0, 0.0) if d.z > 0 else (math.pi, 0.0, 0.0)).to_quaternion()
    else:
        rot = hacia.to_track_quat("-Z", "Y")
    derecha = rot @ Vector((1, 0, 0))
    arriba = rot @ Vector((0, 1, 0))
    esquinas = [Vector((x, y, z)) for x in (mn.x, mx.x) for y in (mn.y, mx.y) for z in (mn.z, mx.z)]
    ancho_m = max((c - centro).dot(derecha) for c in esquinas) - min((c - centro).dot(derecha) for c in esquinas)
    alto_m = max((c - centro).dot(arriba) for c in esquinas) - min((c - centro).dot(arriba) for c in esquinas)
    if rx >= ry:
        escala = max(ancho_m, alto_m * rx / ry) * 1.12
    else:
        escala = max(alto_m, ancho_m * ry / rx) * 1.12
    cam_data = bpy.data.cameras.new("proca_captura")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = max(escala, 1.0)
    cam_data.clip_start = 0.5
    cam_data.clip_end = diag * 6
    cam = bpy.data.objects.new("proca_captura", cam_data)
    cam.location = centro + d * diag * 2
    cam.rotation_mode = "QUATERNION"
    cam.rotation_quaternion = rot
    escena.collection.objects.link(cam)
    r, sh = escena.render, escena.display.shading
    guardado = (escena.camera, r.engine, r.resolution_x, r.resolution_y, r.resolution_percentage, r.filepath,
                r.image_settings.file_format, r.image_settings.color_mode, sh.light, sh.color_type, r.film_transparent)
    fd, ruta = tempfile.mkstemp(prefix="proca_captura_", suffix=".png")
    os.close(fd)
    try:
        escena.camera = cam
        r.engine = "BLENDER_WORKBENCH"
        r.resolution_x, r.resolution_y, r.resolution_percentage = rx, ry, 100
        r.image_settings.file_format, r.image_settings.color_mode = "PNG", "RGB"
        r.film_transparent = False
        sh.light, sh.color_type = "STUDIO", "OBJECT"
        r.filepath = ruta
        bpy.ops.render.render(write_still=True)
        with open(ruta, "rb") as f:
            png = f.read()
    finally:
        (escena.camera, r.engine, r.resolution_x, r.resolution_y, r.resolution_percentage, r.filepath,
         r.image_settings.file_format, r.image_settings.color_mode, sh.light, sh.color_type,
         r.film_transparent) = guardado
        bpy.data.objects.remove(cam, do_unlink=True)
        bpy.data.cameras.remove(cam_data)
        try:
            os.remove(ruta)
        except OSError:
            pass
    return {"vista": vista, "ancho": rx, "alto": ry, "mm_por_pixel": round(escala / max(rx, ry), 4),
            "orientacion": {"derecha_de_la_imagen": _r3(derecha), "arriba_de_la_imagen": _r3(arriba)},
            "png_base64": base64.b64encode(png).decode("ascii")}


ORDENES = {
    "estado": orden_estado, "cargar_modelo": orden_cargar_modelo, "crear_trazo": orden_crear_trazo,
    "listar": orden_listar, "borrar": orden_borrar, "documento": orden_documento,
    "borrador_r": orden_borrador_r, "sondear": orden_sondear, "captura": orden_captura,
}


def ejecutar_orden(nombre, args):
    """Corre UNA orden del juego cerrado. Los errores esperados vuelven como texto para el LLM."""
    fn = ORDENES.get(nombre)
    if fn is None:
        raise ErrorPuente(f"Orden desconocida «{nombre}». Válidas: {', '.join(sorted(ORDENES))}.")
    if not isinstance(args, dict):
        raise ErrorPuente("«args» debe ser un objeto.")
    return fn(args)


class Puente:
    """Servidor local: hilos de red -> cola -> bpy.app.timers (hilo principal)."""

    def __init__(self):
        self.activo = False
        self.puerto = 0
        self.token = ""
        self.sock = None
        self.cola = queue.Queue()
        self.conexiones = 0

    def archivo(self):
        return carpeta_compartida() / "puente.json"

    def iniciar(self, puerto=PUERTO_PUENTE):
        if self.activo:
            return self.puerto
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            s.bind(("127.0.0.1", puerto))
        except OSError:
            s.bind(("127.0.0.1", 0))  # el puerto habitual está ocupado: el hub lee el real de puente.json
        s.listen(4)
        self.sock, self.puerto = s, s.getsockname()[1]
        self.token = secrets.token_hex(16)
        self.activo = True
        f = self.archivo()
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps({"host": "127.0.0.1", "port": self.puerto, "token": self.token,
                                 "pid": os.getpid(), "blender": bpy.app.version_string,
                                 "inicio": time.strftime("%Y-%m-%dT%H:%M:%S")}), encoding="utf-8")
        threading.Thread(target=self._aceptar, name="proca-puente", daemon=True).start()
        import atexit
        atexit.register(self.detener)  # al cerrar Blender no queda un puente.json huérfano
        if not bpy.app.timers.is_registered(self.bombear):
            bpy.app.timers.register(self.bombear, first_interval=0.05, persistent=True)
        return self.puerto

    def detener(self):
        self.activo = False
        try:
            if self.sock:
                self.sock.close()
        except OSError:
            pass
        self.sock = None
        try:
            f = self.archivo()
            if f.is_file() and json.loads(f.read_text(encoding="utf-8")).get("pid") == os.getpid():
                f.unlink()
        except (OSError, ValueError):
            pass

    def _aceptar(self):
        while self.activo:
            try:
                conn, _addr = self.sock.accept()
            except OSError:
                return
            threading.Thread(target=self._atender, args=(conn,), daemon=True).start()

    def _atender(self, conn):
        self.conexiones += 1
        try:
            conn.settimeout(600)
            lector = conn.makefile("rb")
            while self.activo:
                linea = lector.readline(MAX_LINEA + 1)
                if not linea:
                    return
                if len(linea) > MAX_LINEA:
                    conn.sendall(b'{"ok":false,"error":"Orden demasiado grande."}\n')
                    return
                try:
                    msg = json.loads(linea.decode("utf-8"))
                    if not isinstance(msg, dict):
                        raise ValueError
                except ValueError:
                    conn.sendall(b'{"ok":false,"error":"JSON no valido."}\n')
                    continue
                if not hmac.compare_digest(str(msg.get("token", "")), self.token):
                    conn.sendall(b'{"ok":false,"error":"Token no valido (lee puente.json)."}\n')
                    return
                caja = {"ev": threading.Event(), "msg": msg, "resp": None}
                self.cola.put(caja)
                if not caja["ev"].wait(ESPERA_ORDEN):
                    caja["resp"] = {"ok": False, "error": "Blender no respondió a tiempo (¿ventana bloqueada?)."}
                caja["resp"]["id"] = msg.get("id")
                conn.sendall((json.dumps(caja["resp"], ensure_ascii=False) + "\n").encode("utf-8"))
        except (OSError, ValueError):
            pass
        finally:
            self.conexiones -= 1
            try:
                conn.close()
            except OSError:
                pass

    def bombear(self):
        """Hilo principal de Blender: ejecuta las órdenes encoladas."""
        if not self.activo:
            return None
        t0 = time.time()
        while time.time() - t0 < 0.5:
            try:
                caja = self.cola.get_nowait()
            except queue.Empty:
                break
            msg = caja["msg"]
            try:
                caja["resp"] = {"ok": True, "resultado": ejecutar_orden(msg.get("cmd"), msg.get("args") or {})}
            except (ErrorPuente, ErrorR, ValueError) as e:
                caja["resp"] = {"ok": False, "error": str(e)}
            except Exception as e:  # noqa: BLE001 - nunca tumbar el timer de Blender
                caja["resp"] = {"ok": False, "error": f"Error interno: {type(e).__name__}: {e}"}
            caja["ev"].set()
        return 0.05


PUENTE = Puente()


# ───────────────────────── operadores ─────────────────────────

class PTRAZO_Prefs(bpy.types.AddonPreferences):
    bl_idname = __name__
    token: StringProperty(name="Token de cuenta R (opcional)", subtype="PASSWORD",
                          description="Solo para descargar el STL de la capa cuando R lo exige")

    def draw(self, context):
        self.layout.prop(self, "token")


class PTRAZO_Props(bpy.types.PropertyGroup):
    url: StringProperty(name="URL de R", default=os.environ.get("PROCA_R_URL") or "http://127.0.0.1:8831")
    caso: StringProperty(name="Caso", description="Vacío = el caso abierto en R", default="")
    tipo: EnumProperty(name="Tipo", items=TIPOS_ENUM, default="placa")
    diente: StringProperty(name="Diente (FDI)", description="Opcional: 11–48", default="")
    cerrado: BoolProperty(name="Cerrar el contorno", default=True)
    separacion: FloatProperty(name="Separación (mm)", default=0.6, min=0.1, max=5.0)
    suavizado: IntProperty(name="Suavizado", default=2, min=0, max=10)
    ultimo: StringProperty(default="")


class PTRAZO_OT_cargar_r(bpy.types.Operator):
    bl_idname = "proca_trazo.cargar_r"
    bl_label = "Cargar modelo desde R"
    bl_description = "Trae el STL de Trabajo (o Original) del caso de PROCA R"

    def execute(self, context):
        p = context.scene.proca_trazo
        try:
            ruta, capa, est = cargar_malla_de_r(p.url, p.caso or None)
            obj = _poner_modelo(ruta, f"Modelo {capa}", context, est.get("caseId"))
            p.caso = est.get("caseId", p.caso)
            bpy.ops.object.select_all(action="DESELECT")
            obj.select_set(True)
            context.view_layer.objects.active = obj
            try:
                bpy.ops.view3d.view_selected()
            except Exception:
                pass
        except ErrorR as e:
            self.report({"ERROR"}, str(e))
            return {"CANCELLED"}
        self.report({"INFO"}, f"Modelo cargado ({capa}). Elige un tipo y pulsa Dibujar.")
        return {"FINISHED"}


class PTRAZO_OT_cargar_archivo(bpy.types.Operator):
    bl_idname = "proca_trazo.cargar_archivo"
    bl_label = "Cargar STL"
    bl_description = "Importa un STL local como modelo de dibujo (mm)"
    filepath: StringProperty(subtype="FILE_PATH")
    filter_glob: StringProperty(default="*.stl", options={"HIDDEN"})

    def invoke(self, context, event):
        context.window_manager.fileselect_add(self)
        return {"RUNNING_MODAL"}

    def execute(self, context):
        try:
            obj = _poner_modelo(self.filepath, "Modelo", context, context.scene.proca_trazo.caso or None)
            bpy.ops.object.select_all(action="DESELECT")
            obj.select_set(True)
            context.view_layer.objects.active = obj
        except Exception as e:
            self.report({"ERROR"}, str(e))
            return {"CANCELLED"}
        return {"FINISHED"}


class PTRAZO_OT_dibujar(bpy.types.Operator):
    bl_idname = "proca_trazo.dibujar"
    bl_label = "Dibujar"
    bl_description = ("Clic = punto; arrastrar = trazo libre. Enter/clic derecho termina, "
                      "Retroceso quita el último punto, Esc cancela. Rueda y botón central navegan")

    def invocar_estado(self, context):
        self.modelo = objeto_modelo(context)
        return self.modelo is not None

    def invoke(self, context, event):
        if context.area.type != "VIEW_3D":
            self.report({"ERROR"}, "Úsalo desde la vista 3D.")
            return {"CANCELLED"}
        if not self.invocar_estado(context):
            self.report({"ERROR"}, "Primero carga el modelo.")
            return {"CANCELLED"}
        p = context.scene.proca_trazo
        self.tipo = p.tipo
        self.cerrado = True if self.tipo == "placa" else (False if self.tipo == "gancho" else p.cerrado)
        self.bvh = bvh_modelo(self.modelo)
        self.control = []   # puntos del trazo en curso
        self.arrastrando = False
        self.vista = None   # objeto de vista previa
        context.window_manager.modal_handler_add(self)
        context.workspace.status_text_set(
            f"Trazo {TIPOS[self.tipo][0]}: clic=punto · arrastrar=libre · Enter/clic der.=terminar · "
            "Retroceso=quitar · Esc=cancelar")
        return {"RUNNING_MODAL"}

    def _golpe(self, context, event):
        region, rv3d = context.region, context.region_data
        coord = (event.mouse_region_x, event.mouse_region_y)
        origen = view3d_utils_origin(region, rv3d, coord)
        dirv = view3d_utils_vector(region, rv3d, coord)
        loc, _n, _i, _d = self.bvh.ray_cast(origen, dirv)
        return loc.copy() if loc is not None else None

    def _vista_previa(self, context):
        if self.vista is not None:
            bpy.data.objects.remove(self.vista, do_unlink=True)
            self.vista = None
        if not self.control:
            return
        pts = self.control
        if len(pts) >= 2:
            pts = densificar(self.bvh, pts, context.scene.proca_trazo.separacion, False)
        self.vista = crear_trazo(self.tipo, pts, cerrado=False, nombre="vista-previa", vista=True)
        context.area.tag_redraw()

    def _limpiar(self, context):
        if self.vista is not None:
            bpy.data.objects.remove(self.vista, do_unlink=True)
            self.vista = None
        context.workspace.status_text_set(None)

    def _terminar(self, context):
        p = context.scene.proca_trazo
        minimo = MIN_PUNTOS.get(self.tipo, 2)
        self._limpiar(context)
        if len(self.control) < minimo:
            self.report({"WARNING"}, f"{TIPOS[self.tipo][0]} necesita al menos {minimo} puntos.")
            return
        pts = preparar_trazo(self.bvh, self.control, self.tipo, p.separacion, p.suavizado, self.cerrado)
        obj = crear_trazo(self.tipo, pts, cerrado=self.cerrado, diente=p.diente)
        self.report({"INFO"}, f"{obj.name}: {len(pts)} puntos, {_largo(pts, self.cerrado):.1f} mm")

    def modal(self, context, event):
        if event.type in {"MIDDLEMOUSE", "WHEELUPMOUSE", "WHEELDOWNMOUSE"} or \
                event.type.startswith("NUMPAD") or (event.alt and event.type == "LEFTMOUSE"):
            return {"PASS_THROUGH"}
        p = context.scene.proca_trazo
        if event.type == "LEFTMOUSE" and event.value == "PRESS":
            hit = self._golpe(context, event)
            if hit is not None:
                self.control.append(hit)
                self.arrastrando = True
                self._vista_previa(context)
            return {"RUNNING_MODAL"}
        if event.type == "LEFTMOUSE" and event.value == "RELEASE":
            self.arrastrando = False
            return {"RUNNING_MODAL"}
        if event.type == "MOUSEMOVE" and self.arrastrando:
            hit = self._golpe(context, event)
            if hit is not None and (not self.control or (hit - self.control[-1]).length >= p.separacion):
                self.control.append(hit)
                self._vista_previa(context)
            return {"RUNNING_MODAL"}
        if event.type in {"RET", "NUMPAD_ENTER", "SPACE", "RIGHTMOUSE"} and event.value == "PRESS":
            self._terminar(context)
            return {"FINISHED"}
        if event.type == "BACK_SPACE" and event.value == "PRESS":
            if self.control:
                self.control.pop()
                self._vista_previa(context)
            return {"RUNNING_MODAL"}
        if event.type == "ESC":
            self._limpiar(context)
            return {"CANCELLED"}
        return {"RUNNING_MODAL"}


def view3d_utils_origin(region, rv3d, coord):
    from bpy_extras import view3d_utils
    return view3d_utils.region_2d_to_origin_3d(region, rv3d, coord)


def view3d_utils_vector(region, rv3d, coord):
    from bpy_extras import view3d_utils
    return view3d_utils.region_2d_to_vector_3d(region, rv3d, coord)


class PTRAZO_OT_abrir_web(bpy.types.Operator):
    bl_idname = "proca_trazo.abrir_web"
    bl_label = "Abrir interfaz web"
    bl_description = "Abre la interfaz ligera de dibujo en el navegador (trazos > «Importar trazos»)"

    def execute(self, context):
        modelo = objeto_modelo(context)
        ruta = modelo.get("proca_archivo") if modelo else None
        try:
            abrir_web(ruta)
        except ErrorR as e:
            self.report({"ERROR"}, str(e))
            return {"CANCELLED"}
        return {"FINISHED"}


class PTRAZO_OT_importar_web(bpy.types.Operator):
    bl_idname = "proca_trazo.importar_web"
    bl_label = "Importar trazos de la web"
    bl_description = "Trae a Blender lo guardado en la interfaz web (reemplaza los trazos actuales)"

    def execute(self, context):
        f = carpeta_compartida() / "trazos.json"
        if not f.is_file():
            self.report({"ERROR"}, f"No hay trazos guardados en {f}. En la web pulsa «Guardar para Blender».")
            return {"CANCELLED"}
        try:
            doc = json.loads(f.read_text(encoding="utf-8"))
            n = importar_documento(doc)
        except (ValueError, OSError) as e:
            self.report({"ERROR"}, f"No se pudo leer {f.name}: {e}")
            return {"CANCELLED"}
        self.report({"INFO"}, f"{n} trazos importados.")
        return {"FINISHED"}


class PTRAZO_OT_puente(bpy.types.Operator):
    bl_idname = "proca_trazo.puente"
    bl_label = "Conectar / desconectar el LLM"
    bl_description = ("Abre (o cierra) el puente local con PROCA MCP: el LLM puede ver el modelo, dibujar trazos "
                      "y proponerlos a R. Solo 127.0.0.1, con token; no ejecuta código")

    def execute(self, context):
        if PUENTE.activo:
            PUENTE.detener()
            self.report({"INFO"}, "Puente cerrado.")
        else:
            self.report({"INFO"}, f"Puente abierto en 127.0.0.1:{PUENTE.iniciar()}")
        return {"FINISHED"}


class PTRAZO_OT_borrar_ultimo(bpy.types.Operator):
    bl_idname = "proca_trazo.borrar_ultimo"
    bl_label = "Quitar último trazo"

    def execute(self, context):
        obs = objetos_trazo()
        if not obs:
            return {"CANCELLED"}
        bpy.data.objects.remove(obs[-1], do_unlink=True)
        return {"FINISHED"}


class PTRAZO_OT_borrar_todo(bpy.types.Operator):
    bl_idname = "proca_trazo.borrar_todo"
    bl_label = "Borrar todos los trazos"

    def execute(self, context):
        for o in objetos_trazo():
            bpy.data.objects.remove(o, do_unlink=True)
        return {"FINISHED"}


class PTRAZO_OT_exportar(bpy.types.Operator):
    bl_idname = "proca_trazo.exportar"
    bl_label = "Guardar trazos (JSON)"
    bl_description = "Escribe el borrador en formato de R; un LLM o PROCA MCP puede leerlo"
    filepath: StringProperty(subtype="FILE_PATH", default="trazos.json")
    filter_glob: StringProperty(default="*.json", options={"HIDDEN"})

    def invoke(self, context, event):
        context.window_manager.fileselect_add(self)
        return {"RUNNING_MODAL"}

    def execute(self, context):
        try:
            doc = documento_trazos(context)
        except ValueError as e:
            self.report({"ERROR"}, str(e))
            return {"CANCELLED"}
        with open(self.filepath, "w", encoding="utf-8") as f:
            json.dump(doc, f, ensure_ascii=False, indent=1)
        self.report({"INFO"}, f"{len(doc['components'])} componentes, {len(doc['finishLines'])} terminaciones → {self.filepath}")
        return {"FINISHED"}


def documento_trazos(context):
    obs = objetos_trazo()
    if not obs:
        raise ValueError("No hay trazos.")
    borr = armar_borrador(obs)
    p = context.scene.proca_trazo
    notas = [a for a in (anotacion_de(o) for o in obs) if a]
    return {"app": "PROCA Trazo", "version": 1, "units": "mm", "caseId": p.caso or None,
            "creado": time.strftime("%Y-%m-%dT%H:%M:%S"), **borr, "anotaciones": notas}


class PTRAZO_OT_enviar(bpy.types.Operator):
    bl_idname = "proca_trazo.enviar"
    bl_label = "Enviar a PROCA R"
    bl_description = "Fusiona los trazos con el diseño del caso (reemplaza solo los trazo-*)"

    def execute(self, context):
        p = context.scene.proca_trazo
        try:
            borr = armar_borrador(objetos_trazo())
            if not (borr["components"] or borr["finishLines"]):
                raise ValueError("No hay trazos.")
            res = enviar_a_r(p.url, p.caso or None, borr)
        except (ErrorR, ValueError) as e:
            self.report({"ERROR"}, str(e))
            return {"CANCELLED"}
        p.ultimo = f"Aplicado a R · revisión {res.get('revision')}"
        self.report({"INFO"}, p.ultimo)
        return {"FINISHED"}


class PTRAZO_PT_panel(bpy.types.Panel):
    bl_label = "PROCA R · Trazo"
    bl_idname = "PTRAZO_PT_panel"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "PROCA R"

    def draw(self, context):
        p = context.scene.proca_trazo
        lay = self.layout
        col = lay.box().column(align=True)
        col.label(text="LLM · PROCA MCP")
        col.operator("proca_trazo.puente", icon="LINKED" if PUENTE.activo else "UNLINKED",
                     text=(f"Conectado · puerto {PUENTE.puerto}" if PUENTE.activo else "Conectar con el LLM"),
                     depress=PUENTE.activo)
        col = lay.box().column(align=True)
        col.label(text="1 · Modelo")
        col.prop(p, "url")
        col.prop(p, "caso")
        col.operator("proca_trazo.cargar_r", icon="IMPORT")
        col.operator("proca_trazo.cargar_archivo", icon="FILE_FOLDER")
        col = lay.box().column(align=True)
        col.label(text="2 · Qué dibujas")
        col.prop(p, "tipo", text="")
        if p.tipo in {"gancho", "descanso", "conector"}:
            col.prop(p, "diente", text="Diente (nota)")
        if p.tipo not in {"placa", "gancho"}:
            col.prop(p, "cerrado")
        col.prop(p, "separacion")
        col.prop(p, "suavizado")
        col.operator("proca_trazo.dibujar", icon="GREASEPENCIL")
        col = lay.box().column(align=True)
        col.label(text="Interfaz web (ligera)")
        col.operator("proca_trazo.abrir_web", icon="URL")
        col.operator("proca_trazo.importar_web", icon="IMPORT")
        col = lay.box().column(align=True)
        col.label(text=f"3 · Trazos ({len(objetos_trazo())})")
        for o in objetos_trazo():
            col.label(text=f"{o.name}", icon="CURVE_DATA")
        row = col.row(align=True)
        row.operator("proca_trazo.borrar_ultimo", icon="LOOP_BACK")
        row.operator("proca_trazo.borrar_todo", icon="TRASH")
        col = lay.box().column(align=True)
        col.label(text="4 · Entregar")
        col.operator("proca_trazo.enviar", icon="EXPORT")
        col.operator("proca_trazo.exportar", icon="FILE_TICK")
        if p.ultimo:
            col.label(text=p.ultimo)


CLASES = (PTRAZO_Prefs, PTRAZO_Props, PTRAZO_OT_cargar_r, PTRAZO_OT_cargar_archivo, PTRAZO_OT_dibujar,
          PTRAZO_OT_abrir_web, PTRAZO_OT_importar_web, PTRAZO_OT_puente, PTRAZO_OT_borrar_ultimo, PTRAZO_OT_borrar_todo, PTRAZO_OT_exportar,
          PTRAZO_OT_enviar, PTRAZO_PT_panel)


def register():
    for c in CLASES:
        bpy.utils.register_class(c)
    bpy.types.Scene.proca_trazo = bpy.props.PointerProperty(type=PTRAZO_Props)
    bpy.app.handlers.depsgraph_update_post.append(_invalidar_indice)
    for eventos in (bpy.app.handlers.load_pre, bpy.app.handlers.undo_pre, bpy.app.handlers.redo_pre):
        eventos.append(_vaciar_indice)
    if os.environ.get("PROCA_PUENTE") == "1":  # Abrir-Trazo.cmd lo activa: el LLM ya puede conectarse
        bpy.app.timers.register(lambda: (PUENTE.iniciar(), None)[1], first_interval=1.0)


def unregister():
    PUENTE.detener()
    bpy.app.handlers.depsgraph_update_post.remove(_invalidar_indice)
    for eventos in (bpy.app.handlers.load_pre, bpy.app.handlers.undo_pre, bpy.app.handlers.redo_pre):
        eventos.remove(_vaciar_indice)
    _vaciar_indice()
    del bpy.types.Scene.proca_trazo
    for c in reversed(CLASES):
        bpy.utils.unregister_class(c)


if __name__ == "__main__":
    register()
