# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Mide sobre el escaneo los datos por diente que el generador necesita (antes escritos a mano).

  python medir.py <carpeta_del_caso> 35 36 [--distal X Y] [--salida entrada/diseno_caso.auto.json]

Lee entrada/{lower_r.npz, upper.npz, X.npy, mar2.npz}; no necesita el kit. Escribe un JSON con el mismo esquema que
diseno_caso.json y, por diente, una sección `_medido` que dice de dónde salió cada número y qué tan firme es.
Es geometría y reglas calibradas con DOS dientes (35 y 36 de un solo caso): sirve de punto de partida, no de
verdad. Revisa `_medido` y mira el render.

Qué mide y cómo:
  eje de inserción  de la curva del margen y las caras de la preparación: el eje de menor inclinación respecto a Z
                    cuyo socavado queda a 0.2 mm² del mínimo posible (el socavado casi no discrimina: por eso se prefiere
                    la menor inclinación).
  centro c          centroide del margen + 1.3 mm sobre el eje (calibrado con 35 y 36: 1.5 y 1.1 mm).
  tangente del arco PCA de las caras de diente de la ventana (±16 mm), proyectada perpendicular al eje.
  contactos         vecino natural: z = cresta del vecino - 2.1 mm (35→34 y 36→37 dieron 2.2 y 2.0); xy = el vecino más
                    cercano a esa altura cerca del centro vestibulolingual.
                    vecino también preparado: punto medio entre los márgenes enfrentados, 0.5 mm más alto que el lado natural.
  vecinos           mallas de dientes naturales (color) en cada lado; o `pieza` si ese vecino se genera antes.
  plano             solo si el vecino distal también se prepara y se genera después: plano por el contacto.
  sy                1.15 × ancho vestibulolingual del margen / ancho del kit, entre 0.95 y 1.10.
  sz                0.75 por defecto (NO se mide: depende del espacio oclusal y de la compensación; ver --alto).
"""
import argparse, json, os, sys
import numpy as np
import cv2
from matplotlib.path import Path

K_CONTACTO = 2.1        # mm bajo la cresta del vecino
SUBE_C = 1.3            # mm del centroide del margen al centro de rayos
SUBE_PREPARADO = 0.5    # el contacto entre dos preparados queda más alto que el natural


def cargar(entrada):
    L = np.load(os.path.join(entrada, 'lower_r.npz'))
    V, F, C = L['V'], L['F'], L['C']
    lab = cv2.cvtColor(C[None].astype(np.uint8), cv2.COLOR_BGR2LAB)[0].astype(float) - 128
    T = V[F]
    N = np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0])
    ar = np.linalg.norm(N, axis=1) / 2
    return dict(V=V, F=F, cen=T.mean(1), a=lab[F, 1].mean(1), N=N / (2 * ar[:, None] + 1e-12), ar=ar, MAR=np.load(os.path.join(entrada, 'mar2.npz')))


def caras_preparacion(D, M):
    """caras dentro del contorno del margen y por encima de su altura local"""
    c0 = M.mean(0)
    cen = D['cen']
    r = np.hypot(*(M[:, :2] - c0[:2]).T)
    poly = Path(c0[:2] + (M[:, :2] - c0[:2]) * (1 + .12 / np.maximum(r, 1e-6))[:, None])
    th = np.arctan2(M[:, 1] - c0[1], M[:, 0] - c0[0])
    o = np.argsort(th)
    thf = np.arctan2(cen[:, 1] - c0[1], cen[:, 0] - c0[0])
    zm = np.interp(thf, np.r_[th[o] - 2 * np.pi, th[o], th[o] + 2 * np.pi], np.tile(M[o, 2], 3))
    return poly.contains_points(cen[:, :2]) & (cen[:, 2] > zm - .35)


def eje_insercion(D, kp, paso=1.0, maxgrados=14, tol=0.2):
    cand = []
    for ax in np.arange(-maxgrados, maxgrados + .1, paso):
        for ay in np.arange(-maxgrados, maxgrados + .1, paso):
            z = np.array([np.tan(np.radians(ax)), np.tan(np.radians(ay)), 1.])
            z /= np.linalg.norm(z)
            cand.append((D['ar'][kp & (D['N'] @ z < -0.05)].sum(), ax, ay))
    cand = np.array(cand)
    ok = cand[cand[:, 0] <= cand[:, 0].min() + tol]
    b = ok[np.argmin(np.hypot(ok[:, 1], ok[:, 2]))]
    z = np.array([np.tan(np.radians(b[1])), np.tan(np.radians(b[2])), 1.])
    return z / np.linalg.norm(z), (float(b[1]), float(b[2])), float(b[0]), float(cand[:, 0].min())


def tangente(D, c0, z, pista):
    k = (np.hypot(*(D['cen'][:, :2] - c0[:2]).T) < 16) & (D['a'] < 15) & (D['cen'][:, 2] > c0[2] - 1)
    P = D['cen'][k][:, :2]
    P = P - P.mean(0)
    w, v = np.linalg.eigh(P.T @ P)
    t = np.array([v[0, 1], v[1, 1], 0.])
    t = t - (t @ z) * z
    t /= np.linalg.norm(t)
    if pista is not None and t @ pista < 0:
        t = -t
    return t


def contacto_natural(D, c0, z, t, sg, mzmax, excluir):
    cen = D['cen']
    d = cen - c0
    s, h = d @ t, d @ z
    lat = np.linalg.norm(d - s[:, None] * t - h[:, None] * z, axis=1)
    win = (D['a'] < 15) & ~excluir & (sg * s > 1.5) & (sg * s < 10) & (lat < 1.8) & (cen[:, 2] > mzmax - 0.3)
    if win.sum() < 50:
        return None
    s0 = np.quantile(sg * s[win], .02)
    cerca = win & (sg * s < s0 + 1.5)
    cresta = float(np.quantile(cen[cerca, 2], .99))     # cresta marginal del vecino junto al contacto
    zc = cresta - K_CONTACTO
    band = win & (sg * s < s0 + 2.5) & (np.abs(cen[:, 2] - zc) < .6)
    if band.sum() < 10:
        return None
    i = np.where(band)[0]
    j = i[np.argsort(sg * s[i])[:25]]
    p = cen[j].mean(0)
    p[2] = zc
    return dict(punto=p, cresta=cresta, s=float(abs(s[j].mean())), caras=int(band.sum()))


def medir(entrada, fdi, kit=None, distal=None, ancho_kit=None):
    D = cargar(entrada)
    MAR = D['MAR']
    orden = sorted(fdi)
    prep = {f: caras_preparacion(D, MAR[str(f)]) for f in set(orden) | {int(k) for k in MAR.files}}
    todas = np.zeros(len(D['F']), bool)
    for m in prep.values():
        todas |= m
    out = {}
    for f in orden:
        M = MAR[str(f)]
        c0 = M.mean(0)
        nota = {}
        z, inc, und, und_min = eje_insercion(D, prep[f])
        nota['eje'] = f'menor inclinación con socavado {und:.2f} mm² (mínimo posible {und_min:.2f}); inclinación {inc[0]:.0f}°,{inc[1]:.0f}°'
        c = c0 + z * SUBE_C
        # a qué lado está el distal: hacia el diente f+1 si está preparado, lejos del f-1 si lo está, o lo que pasa el usuario
        if f + 1 in prep and str(f + 1) in MAR.files:
            pista = MAR[str(f + 1)].mean(0) - c0
        elif f - 1 in prep and str(f - 1) in MAR.files:
            pista = c0 - MAR[str(f - 1)].mean(0)
        elif distal is not None:
            pista = np.array([distal[0], distal[1], 0.])
        else:
            raise ValueError(f'No sé cuál es el lado distal del {f}: pasa --distal X Y (dirección en el plano del escaneo hacia atrás en la boca).')
        pista = pista - (pista @ z) * z
        t = tangente(D, c0, z, pista / np.linalg.norm(pista))
        lados = {}
        mzmax = float(M[:, 2].max())
        for nombre, sg in (('mesial', -1), ('distal', 1)):
            vec_f = f + sg
            preparado = str(vec_f) in MAR.files
            if preparado:
                lados[nombre] = dict(preparado=True, vecino=vec_f, sg=sg)
                continue
            r = contacto_natural(D, c0, z, t, sg, mzmax, todas)
            lados[nombre] = dict(preparado=False, sg=sg, contacto=r)
        zref = [l['contacto']['punto'][2] for l in lados.values() if not l['preparado'] and l['contacto']]
        zc_nat = float(np.mean(zref)) if zref else mzmax + 2.3
        if not zref:
            nota['contacto_z'] = 'los dos vecinos están preparados: z = margen más alto + 2.3 mm (un solo caso lo calibró)'
        pts = {}
        for nombre, l in lados.items():
            sg = l['sg']
            if l['preparado']:
                Mo = MAR[str(l['vecino'])]
                a = sg * ((M - c0) @ t)
                b = sg * ((Mo - c0) @ t)
                sa, sb = np.quantile(a, .98), np.quantile(b, .02)
                lat_a = ((M[a > sa - .8] - c0) @ np.cross(z, t)).mean()
                lat_b = ((Mo[b < sb + .8] - c0) @ np.cross(z, t)).mean()
                s_mid = sg * (sa + sb) / 2
                p = c0 + s_mid * t + (lat_a + lat_b) / 2 * np.cross(z, t)
                p[2] = zc_nat + SUBE_PREPARADO
                l['punto'] = p
                nota[f'contacto_{nombre}'] = f'entre los márgenes del {f} y del {l["vecino"]}; z = lado natural + {SUBE_PREPARADO} mm'
            elif l['contacto']:
                l['punto'] = l['contacto']['punto']
                nota[f'contacto_{nombre}'] = f"diente natural: cresta {l['contacto']['cresta']:.2f} - {K_CONTACTO} mm; {l['contacto']['caras']} caras en la banda"
            else:
                l['punto'] = None
                nota[f'contacto_{nombre}'] = 'NO se encontró diente natural a ese lado: pon el contacto a mano'
        if lados['mesial']['punto'] is None or lados['distal']['punto'] is None:
            raise ValueError(f'Diente {f}: falta un contacto ({nota}). Escribe pm/pd/contactos a mano.')
        pm, pd = lados['mesial']['punto'], lados['distal']['punto']
        vecinos, plano = [], None
        for nombre, l in lados.items():
            sg = l['sg']
            if l['preparado']:
                if l['vecino'] in orden and orden.index(l['vecino']) < orden.index(f):
                    vecinos.append(dict(modo='pieza', pieza=int(l['vecino'])))
                else:
                    plano = dict(p=[round(float(x), 2) for x in l['punto']], n=[round(float(x), 3) for x in (sg * t)])
                    nota['plano'] = f"límite hacia el {l['vecino']} (se genera después): plano por el contacto"
            else:
                ctr = l['punto'] + sg * t * 4.5
                vecinos.append(dict(modo='vec2', nombre=str(f + sg), xy=[round(float(ctr[0]), 2), round(float(ctr[1]), 2)], radio=5.5, zmin=round(mzmax - 1.5, 2)))
        # escala vestibulolingual: ancho del margen contra el ancho del kit
        lado = np.cross(z, t)
        ancho_margen = float(np.ptp((M - c0) @ lado))
        sy = None
        if ancho_kit and f in ancho_kit:
            sy = float(np.clip(1.15 * ancho_margen / ancho_kit[f], .95, 1.10))
            nota['sy'] = f'1.15 × ancho del margen {ancho_margen:.2f} mm / ancho del kit {ancho_kit[f]:.2f} mm'
        else:
            nota['sy'] = 'sin kit a la mano: 1.0'
        nota['sz'] = 'no se mide: 0.75 por defecto'
        incl = (float(inc[0]), float(inc[1]))
        out[str(f)] = dict(c=[round(float(x), 2) for x in c], inc=[round(incl[0], 1), round(incl[1], 1)], zcon=2.5, esc=[1.0, round(sy or 1.0, 3), 0.75],
                           pm=[round(float(pm[0]), 2), round(float(pm[1]), 2)], pd=[round(float(pd[0]), 2), round(float(pd[1]), 2)],
                           zc=round(float(zc_nat), 2), sy=round(sy or 1.0, 3), sz=0.75,
                           contactos=[[round(float(x), 2) for x in pm], [round(float(x), 2) for x in pd]],
                           vecinos=vecinos, plano=plano, _medido=nota)
    return dict(_doc='Medido automáticamente por medir.py: revisa _medido por diente. Mismo esquema que diseno_caso.json.', fresa_radio_mm=0.5, dientes=out)


def anchos_kit(kit, fdi):
    import trimesh
    kj = json.load(open(os.path.join(kit, 'anatomias.json'), encoding='utf8'))['piezas']
    res = {}
    for f in fdi:
        m = trimesh.load(os.path.join(kit, 'STL', f'OD_{f}.stl'), process=False)
        Mx = np.array(kj[str(f)]['filas4x4']).reshape(4, 4)
        Vl = (m.vertices - Mx[:3, 3]) @ np.linalg.inv(Mx[:3, :3]).T
        res[f] = float(np.ptp(Vl, 0)[1])
    return res


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('caso')
    ap.add_argument('fdi', nargs='+', type=int)
    ap.add_argument('--distal', nargs=2, type=float)
    ap.add_argument('--kit', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'anatomias-hd'))
    ap.add_argument('--salida')
    a = ap.parse_args()
    ent = os.path.join(os.path.abspath(a.caso), 'entrada')
    cfg = medir(ent, a.fdi, a.kit, a.distal, anchos_kit(a.kit, a.fdi))
    ruta = a.salida or os.path.join(ent, 'diseno_caso.auto.json')
    json.dump(cfg, open(ruta, 'w', encoding='utf8'), indent=1, ensure_ascii=False)
    print(json.dumps(dict(escrito=ruta, dientes=list(cfg['dientes'])), ensure_ascii=False))
