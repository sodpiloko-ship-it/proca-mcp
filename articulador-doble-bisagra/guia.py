# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Guía quirúrgica apoyada en dientes, para UN implante.   python guia.py <entrada.json> <carpeta_salida>

Marco de la guía (mm): +Y sale de los dientes hacia la boca (la guía baja en −Y), X y Z en el plano oclusal.
La guía nunca toca nada que esté por debajo del ecuador de un diente: los socavados se bloquean con el mapa de alturas.
SIMULACIÓN: la fidelidad depende de la malla de entrada; una arcada sacada de CBCT no sirve para una guía clínica.
"""
import json, os, sys, time, math
import numpy as np, trimesh
from scipy import ndimage as nd
from scipy.spatial import cKDTree
from skimage.measure import marching_cubes
from impreso import NoSePuede, a_malla, a_manifold

H, PASO = .2, .25
u = lambda v: np.asarray(v, float) / np.linalg.norm(v)


def alturas(m, x0, z0, n):
    """Altura de la arcada vista desde la boca, en una rejilla."""
    T = m.triangles; b = [(1, 0, 0), (0, 1, 0), (0, 0, 1), (1/3, 1/3, 1/3), (.5, .5, 0), (0, .5, .5), (.5, 0, .5)]; P = np.vstack([T[:, 0] * a + T[:, 1] * c + T[:, 2] * d for a, c, d in b])
    i, j = ((P[:, 0] - x0) / H).round().astype(int), ((P[:, 2] - z0) / H).round().astype(int); k = (i >= 0) & (j >= 0) & (i < n[0]) & (j < n[1]); A = np.full(n, -99.); np.maximum.at(A, (i[k], j[k]), P[k, 1]); hueco = A < -90; c = nd.grey_closing(A, size=(3, 3)); return np.where(hueco, c, A)


def construir(J, sal):
    t0 = time.time(); avisos = []; m = trimesh.load(J['malla'], force='mesh').apply_transform(np.array(J['M'], float).reshape(4, 4)); p, eje = np.array(J['plataforma'], float), u(J['eje'])  # eje: del ápice hacia la boca
    al, g, hol, cob = J['alcance'], J['grosor'], J['holgura'], J['cobertura']; Re, alto, off = J['camisa_exterior'] / 2, J['camisa_alto'], J['camisa_offset']; arriba, abajo = p + eje * off, p + eje * (off - alto); t = np.array([J['tangente'][0], J['tangente'][2]], float); t /= np.linalg.norm(t); nl = np.array([-t[1], t[0]])
    c = np.array([p[0], p[2]]); x0, z0 = c - al - 6; n = (int((2 * al + 12) / H),) * 2; A = alturas(m, x0, z0, n); gx, gz = np.meshgrid(x0 + np.arange(n[0]) * H, z0 + np.arange(n[1]) * H, indexing='ij')
    if J.get('de_cbct'):
        A = np.where(A > -90, nd.median_filter(A, 5), A)
    fuera = np.zeros(n, bool)
    if J.get('extraer'):  # extracción virtual: todo lo que hay entre las caras de los dientes vecinos
        al_, la_ = (gx - c[0]) * t[0] + (gz - c[1]) * t[1], (gx - c[0]) * nl[0] + (gz - c[1]) * nl[1]; fuera = (al_ > J['extraer'][0]) & (al_ < J['extraer'][1]) & (np.abs(la_) < 10)
    enc = J['altura_encia']; A = np.where(fuera, np.minimum(np.maximum(A, enc), enc), A); cerca = np.hypot(gx - c[0], gz - c[1]) < Re + 3.5; A = np.where(cerca, np.maximum(np.minimum(A, np.where(fuera, enc, 99)), enc), A)
    R = np.hypot(gx - c[0], gz - c[1]); v = (A > -90) & ~fuera & (R < al)
    if v.sum() * H * H < 60:
        raise NoSePuede("No hay dientes suficientes cerca del sitio para apoyar la guía")
    L = nd.maximum_filter(np.where(v, A, -99), footprint=np.hypot(*np.mgrid[-15:16, -15:16]) <= 15); corona = v & (A > L - cob)  # coronas: lo que está a menos de `cobertura` del borde más alto de alrededor
    corona &= A > J['altura_min']; et, k = nd.label(corona); tam = nd.sum(corona, et, range(1, k + 1)) if k else []; corona &= np.isin(et, [i + 1 for i, s in enumerate(tam) if s * H * H > 6])
    if corona.sum() * H * H < 60:
        raise NoSePuede("No se distinguen coronas para apoyar la guía")
    # superficie de apoyo con sus paredes: los socavados quedan rellenos porque solo se ve desde arriba
    S = [np.stack([gx[A > -90], A[A > -90], gz[A > -90]], 1)]
    for dx, dz in ((1, 0), (0, 1), (-1, 0), (0, -1)):
        B = np.roll(A, (-dx, -dz), (0, 1)); k = (A > -90) & (A - np.maximum(B, -12) > 1.6 * H); a, b = A[k], np.maximum(B[k], -12); q = np.ceil((a - b) / H).astype(int); i = np.repeat(np.arange(len(a)), q); s = np.concatenate([np.arange(1, x + 1) for x in q]) if len(q) else np.zeros(0); S.append(np.stack([gx[k][i] + dx * H / 2, a[i] - s * H, gz[k][i] + dz * H / 2], 1))
    arbol = cKDTree(np.vstack(S)); top = max(float(A[corona].max()) + g, arriba[1] + 1) + 1; bajo = min(float((L[corona] - cob).min()), abajo[1]) - 1
    ej = [np.arange(x0, x0 + n[0] * H, PASO), np.arange(bajo, top, PASO), np.arange(z0, z0 + n[1] * H, PASO)]; F = np.full([len(e) for e in ej], 9., np.float32); X, Z = np.meshgrid(ej[0], ej[2], indexing='ij'); ix, iz = ((X - x0) / H).round().astype(int).clip(0, n[0] - 1), ((Z - z0) / H).round().astype(int).clip(0, n[1] - 1)
    piso = float(np.median(L[corona])) - cob - .6; dc = nd.distance_transform_edt(~corona) * H; dcor = dc[ix, iz]; As, Ls = A[ix, iz], nd.grey_dilation(np.where(corona, L, -99), size=(25, 25))[ix, iz]; a_ = (X - c[0]) * t[0] + (Z - c[1]) * t[1]; l_ = (X - c[0]) * nl[0] + (Z - c[1]) * nl[1]; largo = list(J['barra'])
    ad = ((gx - c[0]) * t[0] + (gz - c[1]) * t[1])[corona]; libre = [((ad * s > 0) & (ad * s < 18)).sum() * H * H < 15 for s in (-1, 1)]  # extremo libre: de ese lado la barra termina en la camisa
    if libre[0]: largo[0] = -(Re + 1.5)
    if libre[1]: largo[1] = Re + 1.5
    for j, y in enumerate(ej[1]):
        Q = np.stack([X, np.full_like(X, y), Z], -1); r = Q - p; h = r @ eje; rad = np.linalg.norm(r - h[..., None] * eje, axis=-1); cuerpo = np.maximum(dcor - g, np.maximum(Ls - cob, piso) - y); porta = np.maximum(rad - (Re + 2.6), np.maximum(h - off, (off - alto) - h)); barra = np.maximum.reduce([np.abs(l_) - 4.2, a_ - largo[1], largo[0] - a_, h - off, (off - alto) - h])
        util = (np.minimum(dcor - g, np.minimum(rad - Re - 3, np.abs(l_) - 5)) < 1.5); d = np.full(X.shape, 9.); d[util] = arbol.query(Q[util], workers=-1, distance_upper_bound=g + 2.5)[0]; d = np.where(np.isfinite(d), d, 9.); d = np.where(y < As, -np.minimum(d, 3), d)
        f = np.minimum(np.minimum(np.maximum(cuerpo, d - g), porta), barra); f = np.maximum.reduce([f, hol - d, Re + J['juego_camisa'] - rad, R[ix, iz] - al]); F[:, j] = f
    # ventanas para comprobar el asentamiento: una cúspide visible a cada lado
    pico = corona & (A == nd.maximum_filter(np.where(corona, A, -99), size=21)); along = (gx - c[0]) * t[0] + (gz - c[1]) * t[1]; vent = []
    for s in (-1, 1):
        k = pico & (along * s > largo[1 if s > 0 else 0] * s + 2) & (R < al - 4)
        if k.any():
            i = np.argmin(np.where(k, R, 99)); vent.append([float(gx.flat[i]), float(gz.flat[i])])
    for w in vent:
        F = np.maximum(F, (1.7 - np.hypot(X - w[0], Z - w[1]))[:, None, :])
    F = nd.gaussian_filter(np.clip(F, -1, 1), .55); F[np.abs(F) < 1e-4] = 1e-4  # sin valores exactos en la frontera: la malla sale siempre cerrada
    V, T, _, _ = marching_cubes(np.pad(F, 1, constant_values=9.), 0., spacing=(PASO,) * 3); guia = a_manifold(V + [x0 - PASO, bajo - PASO, z0 - PASO], T, "la guía"); P = sorted(guia.decompose(), key=lambda q: -q.volume()); total = guia.volume(); guia = P[0]
    if guia.volume() < .9 * total:
        avisos.append("Parte de la guía quedaba suelta y se quitó: revisa el apoyo")
    G = a_malla(guia); G = trimesh.smoothing.filter_taubin(G, iterations=6) if J.get('de_cbct') else G
    # ── comprobaciones sobre la pieza terminada
    W = G.vertices; i, j = ((W[:, 0] - x0) / H).round().astype(int).clip(0, n[0] - 1), ((W[:, 2] - z0) / H).round().astype(int).clip(0, n[1] - 1); dd = arbol.query(W)[0]; dentro = W[:, 1] < A[i, j] - .02; choque = float((dd * dentro).max()); r = W - p; hh = r @ eje; ra = np.linalg.norm(r - hh[:, None] * eje, axis=1); k = (ra < Re + .25) & (hh > off - alto + .5) & (hh < off - .5)
    if k.sum() < 50:
        raise NoSePuede("No se formó el alojamiento de la camisa")
    q = W[k]; ce = []  # eje real del orificio: centros por rebanada
    for a in np.linspace(off - alto + .8, off - .8, 8):
        s = q[np.abs(hh[k] - a) < .4]
        if len(s) > 12:
            e1 = u(np.cross(eje, [1, 0, .2])); e2 = np.cross(eje, e1); xy = np.c_[(s - p) @ e1, (s - p) @ e2]; so = np.linalg.lstsq(np.c_[2 * xy, np.ones(len(xy))], (xy ** 2).sum(1), rcond=None)[0]; ce.append([a, so[0], so[1], math.sqrt(max(0, so[2] + so[0] ** 2 + so[1] ** 2))])
    ce = np.array(ce); ang = float(np.degrees(np.hypot(np.polyfit(ce[:, 0], ce[:, 1], 1)[0], np.polyfit(ce[:, 0], ce[:, 2], 1)[0]))); desc = float(np.hypot(ce[:, 1], ce[:, 2]).max())
    cen = G.triangles_center; i, j = ((cen[:, 0] - x0) / H).round().astype(int).clip(0, n[0] - 1), ((cen[:, 2] - z0) / H).round().astype(int).clip(0, n[1] - 1); ap = (arbol.query(cen)[0] < hol + .2) & corona[i, j]; lados = [float(G.area_faces[ap & (((cen[:, [0, 2]] - c) @ t) * s > 0)].sum()) for s in (-1, 1)]; col = max(0., (g - 0) and max(0., float(np.hypot(*(np.array([arriba[0], arriba[2]]) - c)))))
    if min(lados) < 25:
        avisos.append("Extremo libre: la guía solo apoya de un lado del implante y puede bascular. Conviene que cruce la arcada y lleve fijación.")
    if choque > max(.12, hol):
        avisos.append(f"La guía invade {choque:.2f} mm algún diente: aumenta la holgura")
    if not G.is_watertight:
        avisos.append("La guía no quedó cerrada")
    os.makedirs(sal, exist_ok=True); iV = np.linalg.inv(np.array(J['vol_a_guia'], float).reshape(4, 4)); G.export(os.path.join(sal, 'guia_impresion.stl')); G.copy().apply_transform(iV).export(os.path.join(sal, 'guia.stl'))
    I = dict(estado='listo', estanca=bool(G.is_watertight), medidas=[round(float(x), 1) for x in np.ptp(G.vertices, axis=0)], ml=round(float(abs(G.volume)) / 1000, 1), caras=len(G.faces), orificio=dict(diametro=round(float(ce[:, 3].mean() * 2), 2), angulo=round(ang, 2), desvio=round(desc, 2)), apoyo_mm2=[round(x) for x in lados], invade=round(choque, 2), ventanas=len(vent), avisos=avisos, segundos=round(time.time() - t0, 1)); json.dump(I, open(os.path.join(sal, 'informe.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1); return I


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    try:
        r = construir(json.load(open(sys.argv[1], encoding='utf-8')), sys.argv[2])
    except NoSePuede as e:
        r = dict(estado='error', error=str(e))
    except Exception as e:
        import traceback; traceback.print_exc(); r = dict(estado='error', error=f"No se pudo construir: {type(e).__name__}: {e}")
    print(json.dumps(r, ensure_ascii=False)); sys.exit(0 if r['estado'] == 'listo' else 1)
