# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Verificador fijo de implantes contra hueso, conducto y entre sí.   python implantes.py caso.json [--salida informe.json]

No propone nada: mide lo que dice caso.json y lo compara con ../minimos.json. Sale con 1 si algo no cumple.

caso.json:  { "volumen": "ruta al .nii/.nii.gz (relativa al caso) o .npy", "vox_mm": 0.25 (sólo .npy),
              "arcadas": { "superior": { "implantes": [ {"fdi", "p0":[x,y,z], "eje":[x,y,z], "L", "r"} ], "canal": [ [[x,y,z],...] ] } } }
Coordenadas en mm del volumen: x = i·vox, y = j·vox, z = k·vox, con el arreglo en orden [k, j, i].
p0 es la plataforma y eje va de la plataforma al ápice.
"""
import argparse, gzip, json, os, struct, sys
from pathlib import Path
# un solo hilo de cálculo: con varios, las librerías reservan memoria de más y fallan en equipos cargados
for _v in ('OPENBLAS_NUM_THREADS', 'OMP_NUM_THREADS', 'MKL_NUM_THREADS'):
    os.environ.setdefault(_v, '1')
import numpy as np
from scipy import ndimage as nd
from scipy.spatial import cKDTree

MINIMOS = Path(__file__).resolve().parents[1] / 'minimos.json'
MARGEN, UMBRAL_HUESO, UMBRAL_AIRE = 20.0, 300, -400
u = lambda v: np.asarray(v, float) / np.linalg.norm(v)


def volumen(ruta, vox):
    """(forma [k, j, i], tamaño de vóxel, función que lee sólo el recorte pedido). No carga el estudio entero."""
    if ruta.suffix == '.npy':
        if not vox:
            sys.exit('Con .npy hace falta "vox_mm" en el caso.')
        V = np.load(ruta, mmap_mode='r')
        return V.shape, float(vox), lambda lo, hi: np.array(V[lo[2]:hi[2], lo[1]:hi[1], lo[0]:hi[0]], np.float32)
    abrir = gzip.open if ruta.suffix == '.gz' else open
    with abrir(ruta, 'rb') as f:
        b = f.read(348)
    dim = struct.unpack('<8h', b[40:56]); dt = struct.unpack('<h', b[70:72])[0]; pix = struct.unpack('<8f', b[76:108])
    inicio, pend, orden = struct.unpack('<fff', b[108:120])
    if max(pix[1:4]) - min(pix[1:4]) > 1e-3:
        sys.exit('El verificador necesita vóxeles cúbicos.')
    tipo = np.dtype({2: 'u1', 4: '<i2', 8: '<i4', 16: '<f4', 512: '<u2'}[dt])
    nx, ny, nz = dim[1:4]

    def leer(lo, hi):
        s = np.empty((hi[2] - lo[2], hi[1] - lo[1], hi[0] - lo[0]), np.float32)
        with abrir(ruta, 'rb') as f:
            f.seek(int(inicio) + int(lo[2]) * nx * ny * tipo.itemsize)
            for k in range(s.shape[0]):
                corte = np.frombuffer(f.read(nx * ny * tipo.itemsize), tipo).reshape(ny, nx)
                s[k] = corte[lo[1]:hi[1], lo[0]:hi[0]]
        if pend not in (0.0, 1.0) or orden:
            s *= pend or 1.0
            s += orden
        return s
    return (nz, ny, nx), float(pix[1]), leer


def componentes(mascara, elegir):
    """Máscara con los componentes que `elegir(tamaños)` devuelve, contando y copiando rebanada por rebanada."""
    etiquetas, n = nd.label(mascara)
    tam = np.zeros(n + 1, np.int64)
    for corte in etiquetas:
        tam += np.bincount(corte.ravel(), minlength=n + 1)
    tam[0] = 0
    queda = np.zeros(n + 1, bool); queda[elegir(tam)] = True; queda[0] = False
    salida = np.empty(mascara.shape, bool)
    for k in range(len(etiquetas)):
        salida[k] = queda[etiquetas[k]]
    return salida


def distancia_al_exterior(estudio, puntos):
    """Distancia (mm) de cada punto de hueso al exterior, con la médula rellena y sin contar senos, nariz ni boca."""
    forma, H, leer = estudio
    lo = np.maximum(np.floor((puntos.min(0) - MARGEN) / H).astype(int), 0)                  # x, y, z
    hi = np.minimum(np.ceil((puntos.max(0) + MARGEN) / H).astype(int), np.array(forma[::-1]))
    s = leer(lo, hi)
    nd.gaussian_filter(s, 1.2, output=s)
    env = nd.binary_closing(s > UMBRAL_HUESO, iterations=2)
    for eje in range(3):
        vista = np.moveaxis(env, eje, 0)
        for k in range(vista.shape[0]):
            vista[k] = nd.binary_fill_holes(vista[k])
    env = componentes(env, lambda tam: np.argsort(tam)[-2:])
    aire = componentes(s < UMBRAL_AIRE, lambda tam: np.where(tam > 2000)[0])
    env &= ~nd.binary_dilation(aire, iterations=1)
    del s, aire
    # Distancia sólo donde se pregunta (igual que una transformada de distancia, sin cargarla entera en memoria):
    # el vóxel de fuera más cercano a uno de hueso siempre está pegado al borde.
    borde = cKDTree(np.argwhere(nd.binary_dilation(env) & ~env))
    origen = lo[::-1]                                                                         # k, j, i

    def muestra(P):
        c = P.reshape(-1, 3)[:, ::-1] / H - origen                                           # índices k, j, i
        base = np.floor(c).astype(int); f = c - base
        total = np.zeros(len(c))
        for esquina in np.ndindex(2, 2, 2):
            v = base + esquina
            peso = np.prod(np.where(esquina, f, 1 - f), axis=1)
            dentro = ((v >= 0) & (v < env.shape)).all(1)
            hueso = np.zeros(len(c), bool); hueso[dentro] = env[tuple(v[dentro].T)]
            d = np.zeros(len(c))
            if hueso.any():
                d[hueso] = borde.query(v[hueso])[0] * H
            total += peso * d
        return total.reshape(P.shape[:-1]).astype(np.float32)
    return muestra


def superficie(q):
    p, e = np.array(q['p0'], float), u(q['eje'])
    e1 = u(np.cross(e, [1, 0, 0] if abs(e[0]) < .9 else [0, 1, 0])); e2 = np.cross(e, e1)
    a = np.linspace(0, 2 * np.pi, 48, endpoint=False); hs = np.arange(0, q['L'] + .01, .25)
    aro = np.cos(a)[:, None] * e1 + np.sin(a)[:, None] * e2
    return p + hs[:, None, None] * e + q['r'] * aro[None], hs, p + q['L'] * e


def a_polilinea(P, linea):
    d = np.full(len(P), 1e9)
    for a, b in zip(linea[:-1], linea[1:]):
        v = b - a; t = np.clip((P - a) @ v / max(v @ v, 1e-9), 0, 1)
        d = np.minimum(d, np.linalg.norm(P - a - t[:, None] * v, axis=1))
    return d


def verificar(ruta_caso):
    ruta_caso = Path(ruta_caso).resolve()
    J = json.loads(ruta_caso.read_text(encoding='utf-8'))
    M = {k: v['valor'] for k, v in json.loads(MINIMOS.read_text(encoding='utf-8'))['guia-quirurgica'].items()}
    ruta = (ruta_caso.parent / J['volumen']).resolve()
    if not ruta.is_file():
        sys.exit(f'Falta el volumen: {ruta}')
    estudio = volumen(ruta, J.get('vox_mm'))
    informe = dict(caso=J.get('caso'), evidencia='digital', minimos=M, implantes=[], avisos=[])
    for arcada, A in J['arcadas'].items():
        imps = A['implantes']
        if not imps:
            continue
        sup = [superficie(q) for q in imps]
        dist = distancia_al_exterior(estudio, np.concatenate([s[0].reshape(-1, 3) for s in sup]))
        canales = [np.array(c, float) for c in A.get('canal', []) if len(c) > 1]
        if arcada == 'inferior' and not canales:
            informe['avisos'].append('Arcada inferior sin conducto marcado: la distancia al conducto queda sin comprobar.')
        nubes = [s[0][::2, ::2].reshape(-1, 3) for s in sup]
        for n, (q, (P, hs, apice)) in enumerate(zip(imps, sup)):
            w = dist(P)
            otros = [cKDTree(o) for m, o in enumerate(nubes) if m != n]
            r = dict(fdi=q['fdi'], arcada=arcada,
                     pared_hueso_mm=round(float(w[hs <= q['L'] - 2].min()), 2),
                     apice_hueso_mm=round(float(dist(apice[None])[0]), 2),
                     conducto_mm=round(float(min(a_polilinea(P.reshape(-1, 3), c).min() for c in canales) - M['radio_conducto_mm']), 2) if canales else None,
                     entre_implantes_mm=round(float(min(t.query(nubes[n])[0].min() for t in otros)), 2) if otros else None)
            r['cumple'] = {k: (None if r[k] is None else r[k] >= M[k]) for k in ('pared_hueso_mm', 'apice_hueso_mm', 'conducto_mm', 'entre_implantes_mm')}
            r['veredicto'] = 'no cumple' if False in r['cumple'].values() else 'sin comprobar' if (arcada == 'inferior' and r['conducto_mm'] is None) else 'cumple'
            informe['implantes'].append(r)
    v = [r['veredicto'] for r in informe['implantes']]
    informe['veredicto'] = 'no cumple' if 'no cumple' in v or not v else 'sin comprobar' if 'sin comprobar' in v else 'cumple'
    return informe


if __name__ == '__main__':
    a = argparse.ArgumentParser(); a.add_argument('caso'); a.add_argument('--salida')
    a = a.parse_args()
    informe = verificar(a.caso)
    texto = json.dumps(informe, ensure_ascii=False, indent=1)
    if a.salida:
        Path(a.salida).write_text(texto, encoding='utf-8')
    sys.stdout.reconfigure(encoding='utf-8'); print(texto)
    sys.exit(0 if informe['veredicto'] == 'cumple' else 1)
