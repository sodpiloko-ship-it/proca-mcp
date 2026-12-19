# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Articulador MINI por caso: del tamaño de los modelos, dos piezas, plano sobre la charola y sin soportes.

Las esferas no están en los cóndilos sino justo detrás de los molares. El techo de cada guía es la superficie que esa
esfera recorre cuando la mandíbula hace los movimientos del caso (cóndilos + contacto entre dientes, calculados por la
aplicación). Con las dos esferas apoyadas en su techo y los dientes en contacto, la posición queda determinada: es la misma
que con los cóndilos en su lugar. Lo que NO repite es el arco de apertura: al abrir gira sobre las esferas, no sobre los cóndilos.

Marco de trabajo: oclusal (x izquierda, y hacia la superior, z adelante; y = 0 en el plano oclusal).
"""
import json, os, time
import cv2
import numpy as np, trimesh, manifold3d as mf
from scipy.spatial import cKDTree
from impreso import NoSePuede, a_malla, capsula, denso, iso, macizo, PASO

CUELLO, LABIO = 2.2, 1.5   # radio del cuello; cuánto abraza la guía por debajo del centro de la esfera (cierre a presión suave)


def prisma(x0, x1, y0, y1, z0, z1):
    return mf.Manifold.cube((x1 - x0, y1 - y0, z1 - z0)).translate((x0, y0, z0))


def cuerpo_mayor(m, nombre, avisos):
    p = sorted(m.decompose(), key=lambda x: -x.volume())
    if len(p) > 1 and p[1].volume() > 30:
        avisos.append(f"La pieza {nombre} queda partida con esta altura de zócalo: aumenta la altura")
    return p[0]


def herradura(m, corona, anclas, margen):
    """Deja solo la franja de los dientes: fuera vestíbulo, paladar y rebabas. corona: vértices de las coronas (x, z)."""
    e = .25; pts = []
    for a in anclas:  # de los dientes más atrasados de ese lado hasta la guía, aunque falten molares
        l = corona[corona[:, 0] * a[0] > 0]; l = corona if not len(l) else l; c = l[np.argsort(l[:, 1])[:max(20, len(l) // 60)]].mean(0); pts.append(c + (np.array(a) - c) * np.linspace(0, 1, 80)[:, None])
    q = np.vstack([corona, *pts]); o = q.min(0) - 9; n = np.ceil((q.max(0) + 9 - o) / e).astype(int)
    def capa(v, r):
        m_ = np.zeros((n[1], n[0]), np.uint8); k = ((v - o) / e).astype(int); m_[k[:, 1], k[:, 0]] = 255; return cv2.dilate(m_, el(r))
    el = lambda r: cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * int(r / e) + 1,) * 2); im = np.maximum(capa(corona, margen), capa(np.vstack(pts), 5.))  # el brazo hacia la guía nunca baja de 10 mm de ancho
    im = cv2.morphologyEx(cv2.morphologyEx(im, cv2.MORPH_CLOSE, el(2.5)), cv2.MORPH_OPEN, el(2)); im = (cv2.GaussianBlur(im, (0, 0), 3) > 127).astype(np.uint8)
    c, _ = cv2.findContours(im, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE); c = [x[:, 0].astype(float)[::3] * e + o for x in c if len(x) > 60]
    s = mf.CrossSection([np.c_[x[:, 0], -x[:, 1]] for x in c], mf.FillRule.EvenOdd); return m ^ mf.Manifold.extrude(s, 120).rotate((-90, 0, 0)).translate((0, -60, 0))


def sin_rebabas(m, base, s):
    """Quita láminas de menos de 2 mm pegadas a la charola (restos del vestíbulo). base: y del zócalo; s: +1 si el modelo crece hacia +y."""
    z = m.rotate((90, 0, 0)); c = z.slice(base + s * .4); k = c.offset(-1, mf.JoinType.Round).offset(2.2, mf.JoinType.Round); r = c - k
    if r.area() < .5:
        return m
    p = mf.Manifold.extrude(r.offset(.3, mf.JoinType.Round), 3.5).translate((0, 0, base - .5 if s > 0 else base - 3)); return (z - p).rotate((-90, 0, 0))


def guia(P, R, hol, alivio, pared, techo):
    """Bloque con la guía tallada. P: posiciones de la esfera (a×b×3). techo: altura del zócalo superior."""
    L = denso(P, .2); re = R + hol + pared; lo = np.array([L[:, 0].min() - re - 1, L[:, 1].min() - R - 3, L[:, 2].min() - re - 1]); hi = np.array([L[:, 0].max() + re + 1, techo + 1, L[:, 2].max() + re + 1])
    ej = [np.arange(a, b, PASO) for a, b in zip(lo, hi)]; G = np.stack(np.meshgrid(*ej, indexing='ij'), -1); q = G.reshape(-1, 3); s = G.shape[:3]
    d2, k = cKDTree(L[:, [0, 2]]).query(q[:, [0, 2]], workers=-1); cuerpo = np.maximum.reduce([d2 - re, q[:, 1] - techo, L[k, 1] - LABIO - q[:, 1]])
    d, k = cKDTree(L).query(q, workers=-1); ny = np.clip((q[:, 1] - L[k, 1]) / np.maximum(d, 1e-6), 0, 1); f = np.clip(ny / .55, 0, 1); vacio = d - (R + hol - (hol - alivio) * f * f * (3 - 2 * f))  # ajustado en todo el techo, holgado solo a los lados
    return iso(cuerpo.reshape(s), lo, "el bloque de la guía"), iso(vacio.reshape(s), lo, "la guía mini")


def alturas(m, x, z0, z1, mayor):
    """Borde del modelo junto al corte posterior, cerca de x."""
    v = a_malla(m).vertices; k = (abs(v[:, 0] - x) < 6.5) & (v[:, 2] > z0) & (v[:, 2] < z1); return None if not k.any() else float(v[k, 1].max() if mayor else v[k, 1].min())


def unir(m, x, w, y0, y1, z_atras, z_frente, que):
    """Puente entre el bloque y el modelo: avanza hasta morder el modelo de verdad."""
    for mas in np.arange(1.5, 16, 1.):
        p = prisma(x - w, x + w, y0, y1, z_atras, z_frente + mas)
        if (p ^ m).volume() > 1.2 * w * (y1 - y0):
            return p
    raise NoSePuede(f"No hay modelo {que} detrás del último diente donde unir la guía")


def construir(J, sal):
    t0 = time.time(); avisos = []; R, hol, ali, W, H, zt = J['esfera'] / 2, J['holgura'], J['alivio'], J['pared'], J['altura'], J['corte_z']; O = np.array(J['oclusal'], float).reshape(4, 4); iO = np.linalg.inv(O)
    margen = J['margen']; leer = lambda f, M: trimesh.load(f, force='mesh').apply_transform(O @ np.array(M, float).reshape(4, 4)); arriba, abajo = np.array([0, 1., 0]), np.array([0, -1., 0])
    es, ei_ = leer(J['superior'], J['M_sup']), leer(J['inferior'], J['M_inf']); cs, ci = es.vertices[(es.vertices[:, 1] < 4) & (es.vertices[:, 2] > zt - 1)][:, [0, 2]], ei_.vertices[(ei_.vertices[:, 1] > -4) & (ei_.vertices[:, 2] > zt - 1)][:, [0, 2]]
    def coronas(c, arc):  # con los dientes identificados, solo cuenta lo que está junto a su centro: la encía alta de atrás no es diente
        D = np.array([[d['x'], d['z'], d['r']] for d in J.get('dientes', []) if d['arcada'] == arc], float).reshape(-1, 3); k = (np.hypot(c[:, None, 0] - D[None, :, 0], c[:, None, 1] - D[None, :, 1]) < D[None, :, 2] * 1.1).any(1) if len(D) > 3 else np.ones(len(c), bool)
        return c[k] if k.sum() > 200 else c
    cs, ci = coronas(cs, 'superior'), coronas(ci, 'inferior')
    ms, ts = macizo(es, arriba, que="el modelo superior"); mi, ti = macizo(ei_, abajo, que="el modelo inferior"); tras = (0., 0., 1.)
    an = [(-J['x'], zt), (J['x'], zt)]; ms, mi = herradura(ms.trim_by_plane(tras, zt), cs, an, margen), herradura(mi.trim_by_plane(tras, zt), ci, an, margen); G = np.array(J['malla'], float).reshape(*J['malla_n'], 4, 4); T = O @ G @ iO; x = J['x']
    def recorrido(b):
        return np.einsum('abij,j->abi', T, np.r_[b, 1])[..., :3]
    # la esfera se coloca tan adelante como permita su recorrido sin invadir los modelos
    yb = J.get('y', 1.5); prueba = {l: recorrido([s * x, yb, zt - 10]) for l, s in (('d', -1), ('i', 1))}; av = max(p[..., 2].max() for p in prueba.values()) - (zt - 10); zb = zt - .8 - (R + hol + W) - av
    b0 = {l: np.array([s * x, yb, zb]) for l, s in (('d', -1), ('i', 1))}; P = {l: recorrido(b0[l]) for l in 'di'}
    hi = [alturas(mi, b0[l][0], zt - .1, zt + 3 + av, True) for l in 'di']; hu = [alturas(ms, b0[l][0], zt - .1, zt + 3 + av, False) for l in 'di']
    yl = max([yb + 1] + [h + 1.2 for h in hi if h is not None]); Hs = min(max(H, yl + 3.5, yb + R + hol + 2), ts); Hi = min(H, ti)
    if Hs < yl + 2:
        raise NoSePuede("El escaneo superior es muy corto para unir la guía: usa el tamaño real")
    ms, mi = cuerpo_mayor(sin_rebabas(ms.trim_by_plane((0., -1., 0.), -Hs), Hs, -1), 'superior', avisos), cuerpo_mayor(sin_rebabas(mi.trim_by_plane((0., 1., 0.), -Hi), -Hi, 1), 'inferior', avisos)
    ys = min([yb - R - 2] + [h - 1.2 for h in hu if h is not None]); bloque = hueco = base = None; suma = lambda a, b: b if a is None else a + b
    if ys < -Hi + 3:
        raise NoSePuede("No cabe la unión inferior con esta altura: aumenta la altura del zócalo")
    for l in 'di':
        c, v = guia(P[l], R, hol, ali, W, Hs); bloque = suma(bloque, c + unir(ms, b0[l][0], R + hol + W - .5, yl, Hs, zt - 4, zt, 'superior')); hueco = suma(hueco, v); b = b0[l]
        lado = cs[cs[:, 0] * b[0] > 0]
        if len(lado):  # faltan molares superiores: un brazo macizo une la guía con el último diente
            u_ = lado[np.argsort(lado[:, 1])[:max(20, len(lado) // 60)]].mean(0); a_ = np.array([b[0], zt - 2.])
            if u_[1] - a_[1] > 8:
                V = ei_.vertices; s_ = np.clip((V[:, 2] - a_[1]) / (u_[1] - a_[1]), 0, 1); lejos = np.hypot(V[:, 0] - (a_[0] + (u_[0] - a_[0]) * s_), V[:, 2] - (a_[1] + (u_[1] - a_[1]) * s_)); y0 = max(yl, float(V[lejos < 6][:, 1].max()) + 1.6)
                if Hs - y0 > 2.5:
                    d_ = mf.Manifold.cylinder(Hs - y0, 4, 4, 40).rotate((-90, 0, 0)); bloque += mf.Manifold.batch_hull([d_.translate((float(q_[0]), y0, float(q_[1]))) for q_ in (a_, u_)])
                else:
                    avisos.append('El brazo superior queda delgado donde faltan molares: aumenta la altura del zócalo')
        col = mf.Manifold.cylinder(ys + Hi, 3.4, 3.4, 48).rotate((-90, 0, 0)).translate((b[0], -Hi, b[2]))
        base = suma(base, mf.Manifold.sphere(R, 96).translate(tuple(b)) + capsula(b, [b[0], ys + .5 - CUELLO, b[2]], CUELLO) + col + unir(mi, b[0], 3.4, -Hi, ys, b[2], zt, 'inferior'))
    bloque -= hueco; superior, inferior = (ms - hueco) + bloque, mi + base
    for q, nom in ((superior, 'superior'), (inferior, 'inferior')):
        if len([k for k in q.decompose() if k.volume() > 1]) != 1:
            avisos.append(f"La pieza {nom} no quedó en un solo cuerpo")
    superior, inferior = (max(q.decompose(), key=lambda k: k.volume()) for q in (superior, inferior))
    # ── ¿traduce bien? En cada posición, hasta dónde deja subir el techo impreso a la esfera contra dónde debería estar
    S = a_malla(superior); cen = S.triangles_center; err = {}; todos = []
    for l in 'di':
        b = P[l].reshape(-1, 3); k = np.all((cen > b.min(0) - 9) & (cen < b.max(0) + 9), axis=1); loc = S.submesh([k], append=True, repair=False); lo = b[:, 1] - .5; hi_ = b[:, 1] + .6
        for _ in range(13):
            m = (lo + hi_) / 2; ok = trimesh.proximity.closest_point(loc, np.c_[b[:, 0], m, b[:, 2]])[1] >= R; lo = np.where(ok, m, lo); hi_ = np.where(ok, hi_, m)
        e = lo - b[:, 1]; err[l] = e.reshape(P[l].shape[:2]); todos.append(e)
    # efecto en los dientes: plano por las dos esferas y el punto que guía (incisal); los molares quedan entre ambos
    dient = np.array(J['molares'], float) @ O[:3, :3].T + O[:3, 3]; inc = O[:3, :3] @ np.array(J['incisal']) + O[:3, 3]; peso = np.clip((inc[2] - dient[:, 2]) / (inc[2] - zb), 0, 1); ed, ei = (err[l] - err[l][0, 0] for l in 'di'); lado = np.clip(.5 + dient[:, 0] / (2 * x), 0, 1)
    en = np.stack([p * (ed * (1 - q) + ei * q) for p, q in zip(peso, lado)]); desv = float(np.abs(en).max())
    # apertura: giro sobre las esferas contra giro sobre los cóndilos, a 2 mm de apertura incisal
    c = O[:3, :3] @ np.zeros(3) + O[:3, 3]; ab = 0.; ejes = (np.array([0, yb, zb]), c)
    def abrir(p, e, mm):
        r = inc[1:] - e[1:]; a = mm / np.linalg.norm(r); d = p[1:] - e[1:]; return np.array([e[1] + d[0] * np.cos(a) - d[1] * np.sin(a), e[2] + d[0] * -np.sin(a) * -1 + d[1] * np.cos(a)])
    ab = max(float(np.linalg.norm(abrir(p, ejes[0], 2) - abrir(p, ejes[1], 2))) for p in [inc, *dient])
    # ── choques: movimientos del caso y apertura sobre las esferas
    choques = []; gira = lambda g: trimesh.transformations.rotation_matrix(np.radians(g), [1, 0, 0], [0, yb, zb]); tope = 0
    for a in range(0, T.shape[0], 2):
        for b in range(0, T.shape[1], 2):
            M = T[a, b][:3]; v = (bloque ^ inferior.transform(M)).volume() + (ms ^ base.transform(M)).volume()
            if v > .05:
                choques.append(dict(movimiento='Excursiones', mm3=round(v, 2)))
    for g in (4, 8, 12, 16, 20, 25, 30):
        if (superior ^ inferior.transform(gira(g)[:3])).volume() > .05:
            break
        tope = g
    if choques:
        avisos.append("Las piezas rozan en alguna excursión: aumenta la altura del zócalo o reduce el recorrido")
    if desv > .2:
        avisos.append(f"En este caso el mini se desvía hasta {desv:.2f} mm en los dientes: si necesitas más fidelidad, usa los cóndilos a tamaño real")
    if tope < 8:
        avisos.append(f"Solo abre {tope}° antes de rozar: para verlo por dentro, sepáralas")
    # ── piezas: en el marco del articulador para el visor y acostadas para la charola
    os.makedirs(sal, exist_ok=True); arch = {}; ch = []; A = {'superior': (superior, np.array([[1., 0, 0, 0], [0, 0, 1, 0], [0, -1, 0, Hs], [0, 0, 0, 1]])), 'inferior': (inferior, np.array([[1., 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, Hi], [0, 0, 0, 1]]))}; desp = 0.
    for nom, (q, B) in A.items():
        m = a_malla(q); f = m.copy().apply_transform(B); f.apply_translation([-f.bounds.mean(0)[0], desp - f.bounds[0][1], -f.bounds[0][2]]); desp = f.bounds[1][1] + 4; f.export(os.path.join(sal, nom + '_impresion.stl')); ch.append(f); d = np.ptp(m.vertices, axis=0)
        n = f.face_normals; plano = float(f.area_faces[(n[:, 2] < -.999) & (f.triangles_center[:, 2] < .05)].sum())
        arch[nom] = dict(estanco=bool(m.is_watertight), caras=len(m.faces), medidas=[round(float(v), 1) for v in np.ptp(f.vertices, axis=0)], ml=round(float(q.volume()) / 1000, 1), apoyo_mm2=round(plano)); m.apply_transform(iO).export(os.path.join(sal, nom + '.stl'))
        if not m.is_watertight:
            avisos.append(f"La pieza {nom} no quedó cerrada")
    todo = trimesh.util.concatenate(ch); todo.export(os.path.join(sal, 'charola.stl')); med = np.ptp(todo.vertices, axis=0); e = np.concatenate(todos)
    I = dict(estado='listo', tipo='mini', esfera=J['esfera'], holgura=hol, altura=[round(Hs, 1), round(Hi, 1)], piezas=arch, charola=[round(float(v), 1) for v in med], capas_50=int(np.ceil(med[2] / .05)), ml=round(sum(a['ml'] for a in arch.values()), 1),
             guia_error=dict(medio=round(float(np.abs(e - ali).mean()), 3), max=round(float(np.abs(e - ali).max()), 3)), desviacion_dientes=round(desv, 3), desviacion_apertura_2mm=round(ab, 2), apertura_max=tope, choques=choques, poses=int(T.shape[0] * T.shape[1]), recorrido=J['recorrido'], avisos=avisos, segundos=round(time.time() - t0, 1))
    json.dump(I, open(os.path.join(sal, 'informe.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1); return I
