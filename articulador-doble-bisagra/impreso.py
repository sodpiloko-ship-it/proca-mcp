# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Articulador impreso POR CASO: dos piezas con los cóndilos del paciente en su lugar y guías que repiten su movimiento.

Pieza inferior = modelo inferior + postes + dos esferas centradas en los cóndilos.
Pieza superior = modelo superior + dos cajas cuya cavidad es el barrido de la esfera por TODAS las posiciones que la
doble bisagra de este caso permite (inclinación condílea, Bennett, desplazamiento inmediato o curva de la eminencia).
Las trayectorias llegan calculadas por la aplicación (motor.js): aquí no se repite la cinemática, solo se construye.

    python impreso.py <entrada.json> <carpeta_salida>      # escribe STL + informe.json
Marco: el del articulador (mm; origen intercondilar; +X izquierda, +Y craneal, +Z anterior).
"""
import json, os, sys, time
import numpy as np, trimesh, manifold3d as mf
from scipy.spatial import cKDTree
from skimage.measure import marching_cubes

PASO = .3          # rejilla de las cajas condíleas (mm); el campo es una distancia exacta, el error queda en micras
CUELLO, POSTE, VIGA, PARED, PERNO = 2.6, 4.5, 4.5, 3.2, 1.25
JUEGO_CUELLO, LARGO_CUELLO = .4, 14.


class NoSePuede(Exception):
    pass


u = lambda v: np.asarray(v, float) / np.linalg.norm(v)


def a_manifold(V, F, que):
    m = mf.Manifold(mf.Mesh(np.asarray(V, np.float32), np.asarray(F, np.uint32)))
    if m.status() != mf.Error.NoError or m.is_empty():
        raise NoSePuede(f"No se pudo cerrar {que} ({m.status()})")
    return m if m.volume() > 0 else a_manifold(V, np.asarray(F)[:, ::-1], que)


def a_malla(m):
    g = m.to_mesh(); return trimesh.Trimesh(np.asarray(g.vert_properties)[:, :3], np.asarray(g.tri_verts), process=False)


def capsula(a, b, r, n=40):
    e = mf.Manifold.sphere(r, n); return mf.Manifold.batch_hull([e.translate(tuple(map(float, a))), e.translate(tuple(map(float, b)))])


# ── Modelo macizo a partir de un escaneo abierto ──────────────────────────────
def limpiar(m):
    """Una sola superficie, sin aristas ni vértices ambiguos: lo necesario para poder cerrarla."""
    m.merge_vertices(); m.update_faces(m.nondegenerate_faces()); m.update_faces(m.unique_faces())
    for _ in range(12):
        e = np.sort(m.edges_sorted, axis=1); _, inv, c = np.unique(e, axis=0, return_inverse=True, return_counts=True); inv = inv.ravel()
        mala = (c[inv] > 2).reshape(-1, 3).any(1)
        dir_ = m.edges; borde = c[inv] == 1; ini = np.bincount(dir_[borde][:, 0], minlength=len(m.vertices)); mala |= (ini > 1)[m.faces].any(1)
        if not mala.any():
            break
        m.update_faces(~mala)
    m = max(m.split(only_watertight=False), key=lambda x: len(x.faces)); m.remove_unreferenced_vertices(); return m


def lazos(m):
    e = m.edges; s = np.sort(e, axis=1); _, inv, c = np.unique(s, axis=0, return_inverse=True, return_counts=True); sig = dict(map(tuple, e[c[inv.ravel()] == 1])); r = []
    while sig:
        a, b = next(iter(sig.items())); l = [a]; del sig[a]
        while b != a and b in sig:
            l.append(b); b = sig.pop(b)
        r.append(np.array(l))
    return sorted(r, key=len, reverse=True)


def macizo(m, n, grosor=3., que="el modelo"):
    """Cierra el escaneo con un zócalo. n apunta hacia el zócalo. Las superficies dentales no se tocan."""
    if m.is_watertight:  # modelo que ya trae base
        return a_manifold(m.vertices, m.faces, que), float((m.vertices @ n).max())
    m = limpiar(m); L = lazos(m)
    if not L:
        return a_manifold(m.vertices, m.faces, que), float((m.vertices @ n).max())
    V, F = [m.vertices], [m.faces]; k = len(m.vertices); tope = float((m.vertices @ n).max()) + grosor
    for l in L[1:]:  # huecos internos
        V.append(m.vertices[l].mean(0)[None]); F.append(np.c_[np.roll(l, -1), l, np.full(len(l), k)]); k += 1
    l = L[0]; B = m.vertices[l]; N = len(l); h = B @ n
    seg = np.linalg.norm(np.roll(B, -1, 0) - B, axis=1).mean(); w = max(3, int(5 / max(seg, .05))); ker = np.hanning(2 * w + 3)[1:-1]; ker /= ker.sum()
    suave = np.stack([np.convolve(np.r_[c[-w:], c, c[:w]], ker, 'valid') for c in B.T], 1)  # el borde rasgado del escaneo se alisa al bajar
    plano = suave - np.outer(suave @ n, n); hs = np.maximum(h, np.convolve(np.r_[h[-w:], h, h[:w]], ker, 'valid')) + 2.
    a1 = plano + np.outer(hs, n); a2 = plano + np.outer(np.full(N, tope + 12), n); centro = a2.mean(0)[None]
    V += [a1, a2, centro]; i = np.arange(N); j = np.roll(i, -1); A0, A1, A2, c = l, k + i, k + N + i, k + 2 * N
    q = lambda p, r: [np.c_[p[j], p[i], r[i]], np.c_[p[j], r[i], r[j]]]
    F += q(A0, A1) + q(A1, A2) + [np.c_[A2[j], A2[i], np.full(N, c)]]
    s = a_manifold(np.vstack(V), np.vstack(F), que); s = s.trim_by_plane(tuple(map(float, -n)), -tope)  # corta el sobrante y deja el zócalo plano
    p = s.decompose(); return max(p, key=lambda x: x.volume()), tope


# ── Cajas condíleas ───────────────────────────────────────────────────────────
def iso(campo, org, que):
    c = np.pad(campo, 1, constant_values=9.); V, F, _, _ = marching_cubes(c, 0., spacing=(PASO,) * 3); return a_manifold(V + org - PASO, F, que)


def denso(P, paso=.25):
    """Malla de posiciones (a×b×3) interpolada para que el barrido sea continuo."""
    from scipy.ndimage import zoom
    d = max(np.linalg.norm(np.diff(P, axis=0), axis=2).max(), np.linalg.norm(np.diff(P, axis=1), axis=2).max()); f = max(1, int(np.ceil(d / paso)))
    n = [(s - 1) * f + 1 for s in P.shape[:2]]; return np.stack([zoom(P[..., i], (n[0] / P.shape[0], n[1] / P.shape[1]), order=1, grid_mode=False) for i in range(3)], -1).reshape(-1, 3)


def caja(P, entrada, R, holgura, abre):
    """P: posiciones del centro de la esfera. entrada: prolongación por donde se monta. Devuelve (cuerpo, vacío, datos)."""
    L = denso(P); E = np.asarray(entrada, float); T = np.vstack([np.linspace(a, b, 12) for a, b in zip(E[:-1], E[1:])]); r = R + holgura + PARED
    fin = E[-1]; d = u(E[-1] - E[0]); corto = E[0] + d * (np.linalg.norm(E[-1] - E[0]) - 4)
    ang = np.radians(np.linspace(-3, abre, 9)); dirs = np.stack([np.zeros(9), -np.cos(ang), -np.sin(ang)], 1); S = np.vstack([L[::3], T]); t = np.arange(0, LARGO_CUELLO + 12, .5)
    N = (S[:, None, None] + dirs[None, :, None] * t[None, None, :, None]).reshape(-1, 3)
    Q = (S[:, None, None] + dirs[None, :, None] * np.arange(LARGO_CUELLO + POSTE - CUELLO, LARGO_CUELLO + 26, .8)[None, None, :, None]).reshape(-1, 3)  # con guías empinadas el poste pasa cerca de la caja
    todo = np.vstack([L, T]); lo, hi = todo.min(0) - r - 2, todo.max(0) + r + 2; ej = [np.arange(a, b, PASO) for a, b in zip(lo, hi)]; G = np.stack(np.meshgrid(*ej, indexing='ij'), -1); q = G.reshape(-1, 3); s = G.shape[:3]
    dl = cKDTree(L).query(q, workers=-1)[0]; dt = cKDTree(T).query(q, workers=-1)[0]; dn = cKDTree(N).query(q, workers=-1, distance_upper_bound=CUELLO + JUEGO_CUELLO + 2)[0]; dn = np.where(np.isfinite(dn), dn, 9); dq = cKDTree(Q).query(q, workers=-1, distance_upper_bound=POSTE + 3)[0]; dq = np.where(np.isfinite(dq), dq, 9)
    cuerpo = np.maximum(np.minimum(dl, dt) - r, (q - corto) @ d); vacio = np.minimum(np.minimum(np.minimum(dl, dt) - (R + holgura), dn - (CUELLO + JUEGO_CUELLO)), dq - (POSTE + .6))
    return iso(cuerpo.reshape(s), lo, "la caja condílea"), iso(vacio.reshape(s), lo, "la guía condílea"), dict(d=d, L=L)


def anclas(m, n, tope, z_atras):
    """Dos puntos dentro del zócalo, uno por lado, hacia atrás: ahí se unen las vigas."""
    c = m.trim_by_plane(tuple(map(float, n)), tope - 3.); v = a_malla(c).vertices; r = []
    for s in (-1, 1):
        l = v[v[:, 0] * s > 3]
        if len(l) < 20:
            raise NoSePuede("El modelo no tiene zócalo a ambos lados: no hay dónde unir el articulador")
        z = np.quantile(l[:, 2], .02); q = l[l[:, 2] < z + 9]; x = np.median(q[:, 0]); zz = np.median(q[:, 2]); r.append(np.array([x, (tope - 2.2 - n[0] * x - n[2] * zz) / n[1], zz]))
    return r


def construir(J, sal):
    t0 = time.time(); R = J['esfera'] / 2; hol = J['holgura']; n = u(J['normal']); avisos = []; leer = lambda f, M: trimesh.load(f, force='mesh').apply_transform(np.array(M, float).reshape(4, 4))
    sup, inf = leer(J['superior'], J['M_sup']), leer(J['inferior'], J['M_inf'])
    ms, ts = macizo(sup, n, que="el modelo superior"); mi, ti = macizo(inf, -n, que="el modelo inferior")
    P = {l: np.array(J['posiciones'][l], float) for l in 'di'}; c0 = {l: np.array(J['centro'][l], float) for l in 'di'}; h = abs(c0['i'][0])
    cajas = {l: caja(P[l], J['entrada'][l], R, hol, J['abre']) for l in 'di'}
    # pieza superior
    y = R + hol + PARED + 2.; z = -2.; barra = [np.array([s * h, y, z]) for s in (-1, 1)]; an = anclas(ms, n, ts, 0); marco_s = capsula(*barra, VIGA)
    for s, a in zip((-1, 1), an):
        marco_s += capsula([a[0], y, z], a, VIGA) + capsula([s * h, y - 2.5, z], [s * (h - 12), y, z], VIGA + 1.5)  # refuerzo junto a la guía
    for l in 'di':
        marco_s += cajas[l][0]
    hueco = cajas['d'][1] + cajas['i'][1]; pernos = []
    for l, s in (('d', -1), ('i', 1)):  # seguro que impide que la esfera salga por donde entró
        e = np.array(J['entrada'][l], float); p = e[0] + cajas[l][2]['d'] * (R + PERNO + .6); c = mf.Manifold.cylinder(40, PERNO + .12, PERNO + .12, 32, True).rotate((0, 90, 0)).translate(tuple(map(float, p))); hueco += c; pernos.append(p)
    marco_s -= hueco; superior = (ms - hueco) + marco_s
    # pieza inferior
    ai = anclas(mi, -n, ti, 0); yb = min(a[1] for a in ai); marco_i = None
    for l, s, a in (('d', -1, ai[0]), ('i', 1, ai[1])):
        c = c0[l]; b = np.array([c[0], yb, 0.]); cu = c + [0, -LARGO_CUELLO, 0]
        x = mf.Manifold.sphere(R, 96).translate(tuple(map(float, c))) + capsula(c, cu, CUELLO) + capsula(cu + [0, -POSTE + CUELLO - .6, 0], b, POSTE) + capsula(b, a, VIGA); marco_i = x if marco_i is None else marco_i + x
    marco_i += capsula([c0['d'][0], yb, 0], [c0['i'][0], yb, 0], VIGA); inferior = mi + marco_i
    for q, nom in ((superior, 'superior'), (inferior, 'inferior')):
        if len([x for x in q.decompose() if x.volume() > 1]) != 1:
            avisos.append(f"La pieza {nom} no quedó en un solo cuerpo: revisa el escaneo")
    superior, inferior = (max(q.decompose(), key=lambda x: x.volume()) for q in (superior, inferior))
    # ── comprobaciones sobre las piezas terminadas ──
    S = a_malla(superior); rep = {}; fid = {}
    for l in 'di':
        b = np.array(P[l]).reshape(-1, 3); cen = S.triangles_center; k = np.all((cen > b.min(0) - 14) & (cen < b.max(0) + 14), axis=1); loc = S.submesh([k], append=True, repair=False)
        dist = trimesh.proximity.closest_point(loc, b)[1] - R; fid[l] = dict(juego_min=round(float(dist.min()), 3), juego_max=round(float(dist.max()), 3))
        # trayectoria que obliga el techo impreso: hasta dónde sube la esfera en cada avance
        pr = np.array(J['protrusion'][l], float); alto = []
        for p in pr:
            lo_, hi_ = p[1] - .6, p[1] + 1.2
            for _ in range(14):
                m_ = (lo_ + hi_) / 2; ok = trimesh.proximity.closest_point(loc, [[p[0], m_, p[2]]])[1][0] >= R; lo_, hi_ = (m_, hi_) if ok else (lo_, m_)
            alto.append(lo_)
        alto = np.array(alto); k = len(pr) - 1; a = lambda Y: float(np.degrees(np.arctan2(Y[0] - Y[k], pr[k, 2] - pr[0, 2]))); fid[l].update(angulo_caso=round(a(pr[:, 1]), 1), angulo_impreso=round(a(alto), 1), error_trayectoria=round(float(np.abs((alto - alto[0]) - (pr[:, 1] - pr[0, 1])).max()), 3))
        ancho = float(np.ptp(b[:, 0])) + 2 * (CUELLO + JUEGO_CUELLO)
        if ancho > 2 * R - 1:
            avisos.append(f"El Bennett {'derecho' if l == 'd' else 'izquierdo'} es amplio: la ranura deja poca retención para la esfera")
    choques = []
    for p in J['poses']:
        T = np.array(p['M'], float).reshape(4, 4)[:3]; x = (superior ^ marco_i.transform(T)).volume() + (marco_s ^ mi.transform(T)).volume()
        if p['n'] == 'Montaje':  # al armar no puede estorbar nada, tampoco los dientes
            x = (superior ^ inferior.transform(T)).volume()
        if x > .05:
            choques.append(dict(movimiento=p['n'], mm3=round(x, 2)))
    if choques:
        m = {c['movimiento'] for c in choques}; arma = 'Montaje' in m; m.discard('Montaje')
        if m:
            avisos.append("El bastidor roza en: " + ", ".join(sorted(m)))
        if arma:
            avisos.append("Las piezas se estorban al armarlas: puede hacer falta abrirlas más o recortar el zócalo")
    perno = (mf.Manifold.cylinder(2 * (R + hol + PARED) + 1, PERNO, PERNO, 32) + mf.Manifold.cylinder(2, PERNO + 1.4, PERNO + 1.4, 32)); pernos_m = perno + perno.translate((10, 0, 0))
    os.makedirs(sal, exist_ok=True); arch = {}
    for nom, q in (('superior', superior), ('inferior', inferior), ('seguros', pernos_m)):
        m = a_malla(q); m.export(os.path.join(sal, nom + '.stl')); d = np.ptp(m.vertices, axis=0); arch[nom] = dict(estanco=bool(m.is_watertight), caras=len(m.faces), medidas=[round(float(x), 1) for x in d], ml=round(float(q.volume()) / 1000, 1))
        if not m.is_watertight:
            avisos.append(f"La pieza {nom} no quedó cerrada")
    I = dict(estado='listo', esfera=J['esfera'], holgura=hol, piezas=arch, guias=fid, choques=choques, poses=len(J['poses']), avisos=avisos, segundos=round(time.time() - t0, 1), centros={l: [round(float(x), 2) for x in c0[l]] for l in 'di'})
    json.dump(I, open(os.path.join(sal, 'informe.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1); return I


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    try:
        J = json.load(open(sys.argv[1], encoding='utf-8'))
        if J.get('tipo') == 'mini':
            import impreso_mini
            r = impreso_mini.construir(J, sys.argv[2])
        elif J.get('tipo') == 'trayectorias':   # 2026-12-18: Mini construido sobre las trayectorias trazadas
            import impreso_trayectorias
            r = impreso_trayectorias.construir(J, sys.argv[2])
        else:
            r = construir(J, sys.argv[2])
    except Exception as e:  # el servidor necesita una razón legible, no un rastro
        import traceback
        if type(e).__name__ == 'NoSePuede':
            r = dict(estado='error', error=str(e))
        else:
            traceback.print_exc(); r = dict(estado='error', error=f"No se pudo construir: {type(e).__name__}: {e}")
    print(json.dumps(r, ensure_ascii=False)); sys.exit(0 if r['estado'] == 'listo' else 1)
