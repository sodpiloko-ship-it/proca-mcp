# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Construye el kit PROCA Anatomías v2 a partir de las Anatomías HD de Codex (diseno/anatomias-hd).

    python diseno/anatomias-v2/construir.py [--triangulos 12000] [--arista 0.7]

Qué hace, en orden:
  1. Devuelve cada STL de Codex al orden de su plantilla (los hitos de anatomias.json sirven de testigo).
  2. Aligera cada corona por cuádricas, parte las aristas largas sobre la superficie HD y mide cuánto se
     aparta de la HD, en los dos sentidos.
  3. Revisa que cada pieza sea un sólido cerrado y que ningún par se cruce en cierre.
  4. Lee el plano oclusal de las dos arcadas con el MISMO lector del articulador (app/js/arcada.js).
  5. Genera las dos bases (rebordes) para montar la anatomía sin escaneos.
  6. Escribe STL/, anatomias.json y control.json.

No toca casos ni el kit de origen. Sin red.
"""
import argparse, hashlib, json, struct, subprocess, sys, time
from pathlib import Path

import numpy as np
import trimesh
import fast_simplification
import manifold3d

AQUI = Path(__file__).resolve().parent
HD = AQUI.parent / "anatomias-hd"
SUP = [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28]
INF = [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38]
SIN_TERCEROS = lambda fs: [f for f in fs if f % 10 != 8]
plantilla = lambda f: f % 10 + (10 if f < 30 else 40)


def topologia(N, W, B):
    """Caras de la plantilla de Codex (motor.js, topology(1)): rejilla oclusal, anillos de pared y tapa cervical."""
    A, n = N * 4, (N + 1) ** 2 + N * 4 * (B + W) + 1
    caras = []
    quad = lambda a, b, c, d: caras.extend([a, b, c, c, d, a])
    for y in range(N):
        for x in range(N):
            a = y * (N + 1) + x
            quad(a, a + 1, a + N + 2, a + N + 1)
    borde = ([j for j in range(N)] + [(j + 1) * (N + 1) - 1 for j in range(N)]
             + [(N + 1) ** 2 - 1 - j for j in range(N)] + [(N - j) * (N + 1) for j in range(N)])
    previo = borde
    for k in range(W + B):
        sig = [(N + 1) ** 2 + k * A + i for i in range(len(borde))]
        for i in range(len(previo)):
            j = (i + 1) % len(previo)
            quad(previo[i], sig[i], sig[j], previo[j])
        previo = sig
    for i in range(len(previo)):
        caras.extend([previo[i], n - 1, previo[(i + 1) % len(previo)]])
    return np.array(caras, dtype=np.int64).reshape(-1, 3), n


def leer_stl(ruta):
    b = ruta.read_bytes()
    n = struct.unpack_from("<I", b, 80)[0]
    t = np.dtype([("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")])
    return np.frombuffer(b, dtype=t, count=n, offset=84)["v"].astype(np.float64)


def escribir_stl(ruta, pos, caras):
    tri = pos[caras].astype("<f4")
    nor = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    nor /= np.maximum(np.linalg.norm(nor, axis=1, keepdims=True), 1e-20)
    reg = np.zeros(len(caras), dtype=np.dtype([("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")]))
    reg["n"], reg["v"] = nor, tri
    datos = b"PROCA Anatomias v2".ljust(80, b" ") + struct.pack("<I", len(caras)) + reg.tobytes()
    ruta.write_bytes(datos)
    return hashlib.sha256(datos).hexdigest()


def recuperar(f, caras, n, hitos):
    """STL de Codex → vértices en el orden de la plantilla. Falla si el orden o los hitos no casan."""
    t = leer_stl(HD / "STL" / f"OD_{f}.stl")
    if len(t) != len(caras):
        raise SystemExit(f"OD {f}: {len(t)} triángulos, se esperaban {len(caras)}")
    for volteo in (False, True):
        F = caras[:, [1, 0, 2]] if volteo else caras
        P = np.zeros((n, 3))
        P[F.reshape(-1)] = t.reshape(-1, 3)
        if np.abs(P[F.reshape(-1)] - t.reshape(-1, 3)).max() == 0:
            peor = max(np.linalg.norm(P[h["index"]] - np.array(h["montaje"])) for h in hitos)
            if peor > 1e-4:
                raise SystemExit(f"OD {f}: los hitos no casan con la malla ({peor:.4f} mm)")
            return P, F
    raise SystemExit(f"OD {f}: el STL no sigue el orden de la plantilla")


def distancia(malla, puntos):
    return trimesh.proximity.closest_point(malla, puntos)[1]


def solido(pos, caras):
    m = manifold3d.Manifold(manifold3d.Mesh(vert_properties=np.asarray(pos, dtype=np.float32),
                                            tri_verts=np.asarray(caras, dtype=np.uint32)))
    if m.status() != manifold3d.Error.NoError:
        raise SystemExit(f"Malla no válida para la prueba de cruces: {m.status()}")
    return m


def partir_aristas(v, c, limite, hd):
    """Parte por la mitad toda arista más larga que `limite` y lleva el punto nuevo a la superficie HD.
    La decimación deja triángulos grandes en las paredes lisas: sin esto no hay vértices que mover ni esculpir ahí."""
    v, c = [np.asarray(p, dtype=np.float64) for p in v], [list(map(int, t)) for t in c]
    for _ in range(40):
        C, V = np.array(c), np.array(v)
        lados = np.concatenate([C[:, [0, 1]], C[:, [1, 2]], C[:, [2, 0]]])
        cara = np.tile(np.arange(len(C)), 3)
        clave = np.sort(lados, axis=1)
        largo = np.linalg.norm(V[clave[:, 0]] - V[clave[:, 1]], axis=1)
        orden = np.argsort(-largo)
        orden = orden[largo[orden] > limite]
        if not len(orden):
            return V, C
        de = {}
        for i in range(len(clave)):
            de.setdefault((int(clave[i, 0]), int(clave[i, 1])), []).append(int(cara[i]))
        tocadas, nuevos, hechas = set(), [], set()
        for i in orden:
            k = (int(clave[i, 0]), int(clave[i, 1]))
            fs = de[k]
            if k in hechas or tocadas.intersection(fs):
                continue
            hechas.add(k)
            tocadas.update(fs)
            m = len(v) + len(nuevos)
            nuevos.append((V[k[0]] + V[k[1]]) / 2)
            for f in fs:
                t = c[f]
                j = next(j for j in range(3) if {t[j], t[(j + 1) % 3]} == set(k))
                a, b, x = t[j], t[(j + 1) % 3], t[(j + 2) % 3]
                c[f] = [a, m, x]
                c.append([m, b, x])
        v.extend(trimesh.proximity.closest_point(hd, np.array(nuevos))[0])
    raise SystemExit("partir_aristas no terminó")


def tapa_limpia(v, c, o, O, hd, corte=0.4, paso=0.55):
    """Rehace el cierre cervical. En la plantilla de Codex es un abanico de 448 agujas hacia el centro; tras
    aligerar queda como astillas. Aquí se sustituye por anillos concéntricos apoyados en la superficie HD."""
    z = (v - o) @ O
    tapa = (z[c] < corte).all(axis=1)
    resto = c[~tapa]
    lados = np.concatenate([resto[:, [0, 1]], resto[:, [1, 2]], resto[:, [2, 0]]])
    _, inv, veces = np.unique(np.sort(lados, axis=1), axis=0, return_inverse=True, return_counts=True)
    borde = lados[veces[inv.reshape(-1)] == 1]
    sig = {int(a): int(b) for a, b in borde}
    lazo = [int(borde[0, 0])]
    while sig[lazo[-1]] != lazo[0]:
        lazo.append(sig[lazo[-1]])
        if len(lazo) > len(borde):
            raise SystemExit("El contorno cervical no cierra")
    if len(lazo) != len(borde):
        raise SystemExit("El contorno cervical tiene más de un lazo")
    lazo = lazo[::-1]  # la tapa recorre el contorno al revés que la pared
    P0 = v[lazo]
    g = P0.mean(axis=0)
    tramo = np.linalg.norm(np.roll(P0, -1, axis=0) - P0, axis=1)
    acum = np.concatenate([[0], np.cumsum(tramo)])
    perimetro, radio = acum[-1], np.linalg.norm(P0 - g, axis=1).mean()
    cerrado = np.vstack([P0, P0[:1]])
    en = lambda t: np.stack([np.interp(t * perimetro, acum, cerrado[:, k]) for k in range(3)], axis=1)
    K = max(2, int(np.ceil(radio / paso)))
    lazos, params, nuevos, n0 = [lazo], [acum[:-1] / perimetro], [], len(v)
    for k in range(1, K):
        e = 1 - k / K
        n = max(6, int(round(perimetro * e / paso)))
        t = np.arange(n) / n
        pts = trimesh.proximity.closest_point(hd, g + e * (en(t) - g))[0]
        lazos.append(list(range(n0 + len(nuevos), n0 + len(nuevos) + n)))
        params.append(t)
        nuevos.extend(pts)
    centro = n0 + len(nuevos)
    nuevos.append(trimesh.proximity.closest_point(hd, [g])[0][0])
    caras = []
    for (A, ta), (B, tb) in zip(zip(lazos, params), zip(lazos[1:], params[1:])):
        i = j = 0
        while i < len(A) or j < len(B):
            sa = ta[i + 1] if i + 1 < len(A) else 1.0
            sb = tb[j + 1] if j + 1 < len(B) else 1.0
            if j == len(B) or (i < len(A) and sa <= sb):
                caras.append([A[i % len(A)], A[(i + 1) % len(A)], B[j % len(B)]])
                i += 1
            else:
                caras.append([A[i % len(A)], B[(j + 1) % len(B)], B[j % len(B)]])
                j += 1
    U = lazos[-1]
    caras += [[U[i], U[(i + 1) % len(U)], centro] for i in range(len(U))]
    m = trimesh.Trimesh(np.vstack([v, nuevos]), np.vstack([resto, caras]), process=False)
    m.remove_unreferenced_vertices()
    return np.asarray(m.vertices), np.asarray(m.faces), len(caras)


def catmull(P, paso=1.0):
    """Curva suave que pasa por los puntos, remuestreada cada `paso` mm."""
    P = np.asarray(P)
    Q = np.vstack([2 * P[0] - P[1], P, 2 * P[-1] - P[-2]])
    fino = []
    for i in range(1, len(Q) - 2):
        for t in np.linspace(0, 1, 12, endpoint=False):
            a, b, c, d = Q[i - 1], Q[i], Q[i + 1], Q[i + 2]
            fino.append(.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t ** 3))
    fino.append(P[-1])
    fino = np.array(fino)
    s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(fino, axis=0), axis=1))])
    u = np.linspace(0, s[-1], max(8, int(round(s[-1] / paso)) + 1))
    return np.stack([np.interp(u, s, fino[:, k]) for k in range(3)], axis=1), u / s[-1], s / s[-1]


def base_arcada(piezas, fdis, normal, apical, alto=3.2, lados=24):
    """Reborde en herradura bajo las bases cervicales: sólo sostiene la arcada, nunca llega al plano oclusal."""
    centros = np.array([[piezas[f]["filas4x4"][i] for i in (3, 7, 11)] for f in fdis])
    anchos = np.array([piezas[f]["dim"][1] / 2 + 1.0 for f in fdis])
    t0, t1 = centros[0] - centros[1], centros[-1] - centros[-2]
    centros = np.vstack([centros[0] + 4 * t0 / np.linalg.norm(t0), centros, centros[-1] + 4 * t1 / np.linalg.norm(t1)])
    anchos = np.concatenate([[anchos[0]], anchos, [anchos[-1]]])
    eje, u, s = catmull(centros + apical * (alto - .5))
    # anchos interpolados por longitud de arco entre las piezas
    largo = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(centros, axis=0), axis=1))])
    ancho = np.interp(u, largo / largo[-1], anchos)
    tang = np.gradient(eje, axis=0)
    tang /= np.linalg.norm(tang, axis=1, keepdims=True)
    lat = np.cross(tang, normal)
    lat /= np.linalg.norm(lat, axis=1, keepdims=True)
    arr = np.cross(lat, tang)
    ang = np.linspace(0, 2 * np.pi, lados, endpoint=False)
    # los extremos se cierran en punta redondeada
    cierre = np.minimum(1, np.minimum(np.arange(len(eje)), np.arange(len(eje))[::-1]) / 3 + .35)
    pos = [eje[i] + cierre[i] * (ancho[i] * np.cos(a) * lat[i] + alto * np.sin(a) * arr[i]) for i in range(len(eje)) for a in ang]
    pos += [eje[0], eje[-1]]
    caras, n = [], len(eje)
    for i in range(n - 1):
        for j in range(lados):
            a, b = i * lados + j, i * lados + (j + 1) % lados
            caras += [[a, b, b + lados], [a, b + lados, a + lados]]
    for j in range(lados):
        caras.append([n * lados, (j + 1) % lados, j])
        caras.append([n * lados + 1, (n - 1) * lados + j, (n - 1) * lados + (j + 1) % lados])
    pos, caras = np.array(pos), np.array(caras)
    m = trimesh.Trimesh(pos, caras, process=False)
    if m.volume < 0:
        caras = caras[:, [1, 0, 2]]
        m = trimesh.Trimesh(pos, caras, process=False)
    if not m.is_watertight:
        raise SystemExit("La base no cerró")
    return pos, caras


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--triangulos", type=int, default=12000, help="objetivo de la decimación, antes de partir aristas")
    ap.add_argument("--arista", type=float, default=0.7, help="arista máxima en mm")
    ap.add_argument("--solo-plano", action="store_true", help="no rehace las mallas: sólo plano oclusal, bases y JSON")
    op = ap.parse_args()
    t0 = time.time()
    kit = json.loads((HD / "anatomias.json").read_text(encoding="utf-8"))
    banco = json.loads((AQUI / "fuente" / "datos.json").read_text(encoding="utf-8"))
    caras_hd, n_hd = topologia(banco["N"], banco["W"], banco["B"])
    (AQUI / "STL").mkdir(exist_ok=True)

    piezas, control, mallas, pares = {}, {}, {}, []
    if op.solo_plano:
        previo = json.loads((AQUI / "anatomias.json").read_text(encoding="utf-8"))
        ctrl = json.loads((AQUI / "control.json").read_text(encoding="utf-8"))
        piezas = {int(f): p for f, p in previo["piezas"].items()}
        control = {int(f): c for f, c in ctrl["piezas"].items()}
        pares, malla = ctrl["pares"], previo["malla"]
    else:
        malla = {"metodo": "decimación por cuádricas de la malla HD; el cierre cervical se rehace con anillos; las aristas largas se parten y el punto nuevo se lleva a la superficie HD",
                 "triangulos_decimacion": op.triangulos, "arista_max_mm": op.arista}
    for f in [] if op.solo_plano else SUP + INF:
        p = kit["piezas"][str(f)]
        P, F = recuperar(f, caras_hd, n_hd, p["puntos"])
        hd = trimesh.Trimesh(P, F, process=False)
        v, c = fast_simplification.simplify(P.astype(np.float32), F.astype(np.int32), target_count=op.triangulos, agg=5)
        marco = np.array(p["filas4x4"]).reshape(4, 4)
        v, c, n_tapa = tapa_limpia(np.asarray(v, dtype=np.float64), np.asarray(c, dtype=np.int64), marco[:3, 3], marco[:3, 2], hd)
        v, c = partir_aristas(v, c, op.arista, hd)
        m = trimesh.Trimesh(v, c, process=False)
        if not (m.is_watertight and m.is_winding_consistent and m.volume > 0 and m.body_count == 1 and m.euler_number == 2):
            raise SystemExit(f"OD {f}: la malla aligerada no es un sólido cerrado de una pieza")
        ida, vuelta = distancia(m, P), distancia(hd, v)
        aristas = np.linalg.norm(v[m.edges_unique[:, 0]] - v[m.edges_unique[:, 1]], axis=1)
        astillas = int((np.degrees(m.face_angles).min(axis=1) < 2).sum())
        huella = escribir_stl(AQUI / "STL" / f"OD_{f}.stl", v, c)
        hitos = [{k: h[k] for k in ("id", "label", "group", "radius", "local", "montaje")} for h in p["puntos"]]
        fuera = max(float(distancia(m, [h["montaje"]])[0]) for h in hitos)
        piezas[f] = {"FDI": f, "nombre": p["nombre"], "filas4x4": p["filas4x4"], "dim": banco["meta"][str(plantilla(f))]["dim"],
                     "triangulos": int(len(c)), "vertices": int(len(v)), "puntos": hitos}
        control[f] = {"triangulos": int(len(c)), "vertices": int(len(v)), "cerrada": True, "volumen_mm3": round(float(m.volume), 3),
                      "volumen_hd_mm3": round(float(hd.volume), 3),
                      "desviacion_mm": {"hd_a_v2_max": round(float(ida.max()), 4), "hd_a_v2_p99": round(float(np.percentile(ida, 99)), 4),
                                        "hd_a_v2_media": round(float(ida.mean()), 4), "v2_a_hd_max": round(float(vuelta.max()), 4)},
                      "arista_mm": {"media": round(float(aristas.mean()), 3), "max": round(float(aristas.max()), 3)},
                      "caras_con_angulo_menor_de_2_grados": astillas, "caras_de_la_tapa_cervical": n_tapa,
                      "hito_mas_lejos_de_la_superficie_mm": round(fuera, 4), "sha256": huella}
        mallas[f] = (v, c, m)
        print(f"OD {f}: {len(c)} triángulos · desviación máx {ida.max():.4f} / {vuelta.max():.4f} mm · arista máx {aristas.max():.2f} · astillas {astillas}", flush=True)

    # Cruces y separaciones en cierre, entre todos los pares cercanos
    solidos = {f: solido(v, c) for f, (v, c, _) in mallas.items()}
    cajas = {f: (v.min(0), v.max(0)) for f, (v, _, _) in mallas.items()}
    todos = [] if op.solo_plano else SUP + INF
    for i, a in enumerate(todos):
        for b in todos[i + 1:]:
            if np.any(cajas[a][0] > cajas[b][1] + 1) or np.any(cajas[b][0] > cajas[a][1] + 1):
                continue
            sep = min(float(distancia(mallas[b][2], mallas[a][0]).min()), float(distancia(mallas[a][2], mallas[b][0]).min()))
            if sep > 1:
                continue
            cruce = float((solidos[a] ^ solidos[b]).volume())
            pares.append({"a": a, "b": b, "tipo": "antagonistas" if (a < 30) != (b < 30) else "vecinos",
                          "separacion_mm": round(sep, 4), "cruce_mm3": round(cruce, 6)})
    cruzados = [p for p in pares if p["cruce_mm3"] > 0]
    print(f"Pares a menos de 1 mm: {len(pares)} · con cruce: {len(cruzados)}")

    # Plano oclusal con el lector del articulador, sobre 14 + 14
    r = subprocess.run(["node", str(AQUI / "plano.mjs")], capture_output=True, text=True, encoding="utf-8")
    if r.returncode:
        raise SystemExit("plano.mjs falló: " + r.stderr)
    arc = json.loads(r.stdout)
    if not arc.get("ok"):
        raise SystemExit("El lector no reconoció las arcadas del kit: " + "; ".join(arc.get("avisos", [])))
    # El kit es simétrico por construcción y el lector es aproximado (pensado para escaneos): del lector se toman
    # el plano y el extremo posterior; la línea media y el incisal salen exactos de los hitos del kit.
    espejo = np.array([-1, 1, 1])
    hito = lambda f, i: np.array(next(q["montaje"] for q in piezas[f]["puntos"] if q["id"] == i))
    n = np.array(arc["n"]) * [0, 1, 1]
    n /= np.linalg.norm(n)
    incisal = (hito(31, "C") + hito(41, "C")) / 2 * [0, 1, 1]
    molar_i = (np.array(arc["puntos"]["molar_i"]) + np.array(arc["puntos"]["molar_d"]) * espejo) / 2
    anterior = np.cross([1, 0, 0], n)
    giro = float(np.degrees(np.arcsin(abs(np.dot(arc["anterior"], [1, 0, 0])))))
    plano = {"definicion": "Plano medio de las zonas en contacto de las dos arcadas en cierre (14 + 14), leído con leerArcadas "
                           "(app/js/arcada.js), el mismo lector que el articulador usa con los escaneos. Incisal = borde de "
                           "los incisivos inferiores en la línea media (hitos C de 31 y 41). Molares = extremo posterior de "
                           "cada lado según el lector, promediado entre lados. La línea media es exacta: el kit es simétrico.",
             "p": (np.array(arc["plano"]["p"]) * [0, 1, 1]).tolist(), "n": n.tolist(),
             "puntos": {"incisal": incisal.tolist(), "molar_d": (molar_i * espejo).tolist(), "molar_i": molar_i.tolist()},
             "anterior": anterior.tolist(), "izquierda": [1, 0, 0],
             "curva": {"lat": [1, 0, 0], "ant": anterior.tolist(), "u0": 0, "w0": arc["curva"]["w0"], "k": arc["curva"]["k"]},
             "lector": {"confianza": arc["confianza"], "avisos": arc["avisos"], "incisal": arc["puntos"]["incisal"],
                        "incisal_fuera_de_la_linea_media_mm": round(abs(arc["puntos"]["incisal"][0]), 2),
                        "giro_de_la_linea_media_grados": round(giro, 2)},
             "inclinacion_en_el_montaje_de_codex_grados": round(float(np.degrees(np.arccos(abs(n[1])))), 2)}

    arcadas = {"superior": SIN_TERCEROS(SUP), "inferior": SIN_TERCEROS(INF)}
    bases = {}
    for nombre, signo in (("superior", 1), ("inferior", -1)):
        pos, caras = base_arcada(piezas, arcadas[nombre], n, signo * n)
        huella = escribir_stl(AQUI / "STL" / f"base-{nombre}.stl", pos, caras)
        # la base no debe asomarse al plano oclusal
        alt = (pos - np.array(plano["p"])) @ n * signo
        bases[nombre] = {"archivo": f"STL/base-{nombre}.stl", "triangulos": int(len(caras)),
                         "distancia_minima_al_plano_mm": round(float(alt.min()), 2), "sha256": huella}

    salida = {
        "version": "PROCA.Anatomias/3", "kit": "anatomias-v2",
        "derivado_de": "anatomias-hd: Anatomías HD de Codex (sesión del 2026-12-16), 82 880 triángulos por pieza",
        "unidades": "mm", "origen": kit["origen"], "ejes": kit["ejes"],
        "local": "M mesial, V vestibular, O oclusal desde la base cervical. Las poses incluyen las reflexiones anatómicas.",
        "uso": kit["uso"],
        "malla": malla,
        "secciones": "Cada entrada de piezas[fdi].puntos es una sección que se puede mover: id, grupo, centro local y radio de "
                     "influencia. El modelo de deformación es el de las zonas de Codex y vive en app/js/secciones.js.",
        "plano_oclusal": plano, "arcadas": arcadas, "bases": bases,
        "piezas": {str(f): piezas[f] for f in SUP + INF},
    }
    (AQUI / "anatomias.json").write_text(json.dumps(salida, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    # Ángulos línea y tercios vestibulares: se miden sobre las mallas recién escritas y se añaden a las secciones.
    r = subprocess.run(["node", str(AQUI / "zonas.mjs")], capture_output=True, text=True, encoding="utf-8")
    if r.returncode:
        raise SystemExit("zonas.mjs falló: " + r.stderr)
    print(r.stdout.strip())
    d = [c["desviacion_mm"] for c in control.values()]
    resumen = {"piezas": len(control), "arista_max_mm": max(c["arista_mm"]["max"] for c in control.values()),
               "triangulos_por_pieza": [min(c["triangulos"] for c in control.values()), max(c["triangulos"] for c in control.values())],
               "triangulos_totales": sum(c["triangulos"] for c in control.values()),
               "triangulos_hd_totales": len(caras_hd) * len(control),
               "desviacion_max_mm": max(max(x["hd_a_v2_max"], x["v2_a_hd_max"]) for x in d),
               "caras_con_angulo_menor_de_2_grados": sum(c.get("caras_con_angulo_menor_de_2_grados", 0) for c in control.values()),
               "desviacion_media_mm": round(float(np.mean([x["hd_a_v2_media"] for x in d])), 4),
               "pares_cercanos": len(pares), "pares_con_cruce": len(cruzados),
               "separacion_minima_vecinos_mm": min(p["separacion_mm"] for p in pares if p["tipo"] == "vecinos"),
               "separacion_minima_antagonistas_mm": min(p["separacion_mm"] for p in pares if p["tipo"] == "antagonistas")}
    (AQUI / "control.json").write_text(json.dumps({"resumen": resumen, "plano_oclusal": plano, "bases": bases,
                                                   "piezas": {str(f): c for f, c in control.items()}, "pares": pares},
                                                  ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(resumen, ensure_ascii=False, indent=1))
    print(f"Plano oclusal: n = {np.round(n, 4).tolist()} · lector: {plano['lector']}")
    print(f"Listo en {time.time() - t0:.0f} s")
    if cruzados:
        print("OJO: pares con cruce:", [(p["a"], p["b"], p["cruce_mm3"]) for p in cruzados])
        sys.exit(2)


if __name__ == "__main__":
    main()
