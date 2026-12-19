# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Prueba técnica de ajuste en Blender. Después de -- se admiten STL adicionales."""
import importlib.util
import json
import math
from pathlib import Path
import sys
from time import perf_counter

import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

base = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("proca_trazo", base / "proca_trazo.py")
trazo = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = trazo
spec.loader.exec_module(trazo)
trazo.register()


def verificar_modelo(ruta, transformar):
    trazo.orden_cargar_modelo({"ruta": str(ruta)})
    obj = trazo.objeto_modelo()
    if transformar:
        obj.matrix_world = (Matrix.Translation((12, -9, 7)) @ Matrix.Rotation(.63, 4, 'Y')
                            @ Matrix.Diagonal((1.3, .81, 1.1, 1.0)))
        bpy.context.view_layer.update()
    cara = max(obj.data.polygons, key=lambda c: c.area)
    vertices = [obj.matrix_world @ obj.data.vertices[i].co for i in cara.vertices]
    normal = (vertices[1] - vertices[0]).cross(vertices[2] - vertices[0]).normalized()
    inicio = perf_counter()
    arbol = trazo.bvh_modelo(obj)
    construir_ms = (perf_counter() - inicio) * 1000
    puntos = [p.lerp(sum(vertices, Vector()) / 3, .2) + normal * .03 for p in vertices]
    inicio = perf_counter()
    lectura = trazo.orden_sondear({"puntos": [list(p) for p in puntos]})
    consulta_ms = (perf_counter() - inicio) * 1000
    assert trazo.bvh_modelo(obj) is arbol
    assert all(x and x["distancia_mm"] <= .031 for x in lectura["cercanos"])
    trazo.orden_crear_trazo({"tipo": "placa", "id": "trazo-prueba", "separacion": .1,
                            "suavizado": 0, "puntos": [list(p) for p in puntos]})
    componente = trazo.armar_borrador(trazo.objetos_trazo())["components"][0]
    # Verificación independiente del árbol cacheado: triángulos del objeto en coordenadas globales.
    referencia = BVHTree.FromPolygons(
        [obj.matrix_world @ v.co for v in obj.data.vertices], [p.vertices[:] for p in obj.data.polygons],
        all_triangles=True)
    error = max(referencia.find_nearest(Vector(p))[3] for p in componente["points"])
    assert error < .001, error
    # Tres contornos repartidos por la malla, con controles espaciados varios mm.
    mediciones = []
    for fraccion in (.25, .5, .75):
        cara = obj.data.polygons[int(len(obj.data.polygons) * fraccion)]
        a, b, c = [obj.matrix_world @ obj.data.vertices[i].co for i in cara.vertices]
        centro = (a + b + c) / 3
        eje = (b - a).normalized()
        lado = (b - a).cross(c - a).normalized().cross(eje)
        control = [centro + 4 * math.cos(t * math.tau / 8) * eje + 2 * math.sin(t * math.tau / 8) * lado
                   for t in range(8)]
        base = trazo.pegar_a_superficie(arbol, trazo.suavizar(trazo.remuestrear(control, .8, True), 2, True))
        res = trazo.orden_crear_trazo({"tipo": "placa", "id": "trazo-prueba", "separacion": .8,
                                      "puntos": [list(p) for p in control]})
        puntos_r = [Vector(p) for p in trazo.armar_borrador(trazo.objetos_trazo())["components"][0]["points"]]
        def error_medio(poligono):
            return max(referencia.find_nearest((p + poligono[(i + 1) % len(poligono)]) / 2)[3]
                       for i, p in enumerate(poligono))
        antes, despues = error_medio(base), error_medio(puntos_r)
        error = max(error, *(referencia.find_nearest(p)[3] for p in puntos_r))
        assert error < .001
        assert abs(despues - res["desviacion_max_puntos_medios_mm"]) < .001
        assert despues <= antes + .001 or res.get("aviso")
        mediciones.append(dict(puntos=len(puntos_r), antes_mm=round(antes, 4), despues_mm=round(despues, 4)))
    trazo.orden_borrar({"id": "trazo-prueba"})
    if transformar:
        obj.data.transform(Matrix.Translation((0, 0, 1)))
        obj.data.update()
        bpy.context.view_layer.update()
        assert trazo.bvh_modelo(obj) is not arbol, "Se reutilizó un índice anterior a la edición"
    print("AJUSTE " + json.dumps(dict(triangulos=len(obj.data.polygons), puntos=len(componente["points"]),
          error_max_mm=round(error, 7), construir_ms=round(construir_ms, 2), consulta_ms=round(consulta_ms, 2),
          contornos=mediciones)))


try:
    verificar_modelo(base / "demo" / "paladar-sintetico.stl", True)
    for archivo in (sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []):
        verificar_modelo(Path(archivo), False)
finally:
    trazo.unregister()
