# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Validador de restauraciones dentales: sirve para CUALQUIER STL, venga del generador que venga.

Uso:
  python validador.py corona.stl [--antagonista sup.stl] [--vecinos a.stl b.stl] [--eje X Y Z]
                      [--perfil perfil.json] [--sin-fresado] [--salida informe.json]

Todo en milímetros, en el marco del STL. Cada medida lleva su zona y su ubicación: NUNCA un solo número de espesor
(el reporte de Codex del 16-dic mostró 0.453, 0.551 y 0.433 mm para la misma corona según dónde se medía).
Nivel de evidencia de todo lo que sale de aquí: «comprobado en digital». Nada es validación física.
"""
import argparse, json, sys, time
import numpy as np
import trimesh
from scipy import ndimage as ndi

PERFIL = dict(
    espesor_oclusal_mm=1.0,      # PROCA: perfil de la corona 35-36; el laboratorio lo cambia
    espesor_axial_mm=0.6,
    banda_cervical_mm=0.55,      # el espesor se informa aparte en esta banda (no se mezcla con el cuerpo)
    rampa_hasta_mm=1.1,          # entre la banda y esta distancia la pared sube hacia su espesor pleno (zona «transicion»)
    fresa_diametro_mm=1.0,
    fresa_tolerancia_mm=0.1,     # una celda de la rejilla: la prueba de alcance exige esta tolerancia
    penetracion_tolerada_mm=0.02,
    angulo_pliegue_grados=150.0,
    umbral_banda_delgada_mm=0.40,  # bandas de 0.10 mm por debajo de este valor
    muestras_espesor=30000,
)


def cargar(ruta):
    m = trimesh.load(ruta, process=False)
    if isinstance(m, trimesh.Scene):
        m = trimesh.util.concatenate(list(m.geometry.values()))
    m.merge_vertices()   # un STL repite los vértices por cara: sin esto «no es hermético» siempre
    return m


def _escena(m):
    import open3d as o3d
    e = o3d.t.geometry.RaycastingScene()
    e.add_triangles(o3d.core.Tensor(np.asarray(m.vertices, np.float32)), o3d.core.Tensor(np.asarray(m.faces, np.uint32)))
    return e, o3d


def _area_vertices(m):
    a = np.zeros(len(m.vertices))
    af = m.area_faces / 3.0
    for k in range(3):
        np.add.at(a, m.faces[:, k], af)
    return a


def solido(m):
    """Es un sólido cerrado y limpio. Sin esto ninguna distancia firmada es confiable."""
    caras = np.asarray(m.faces)
    ar = m.area_faces
    comp = m.split(only_watertight=False)
    return dict(
        hermetico=bool(m.is_watertight), orientado=bool(m.is_winding_consistent), volumen_mm3=round(float(m.volume), 2),
        componentes=len(comp), caras=int(len(caras)), caras_degeneradas=int((ar < 1e-9).sum()),
        dimensiones_mm=np.ptp(m.vertices, 0).round(2).tolist())


def margen_estimado(m, grados=100.0):
    """Estima el margen: el anillo de aristas vivas (filo entre la superficie externa y el intradós) es la mayor
    cadena conexa de aristas con ángulo diedro alto. El margen NO es plano ni está a altura constante (en 35 el borde
    sube y baja >1 mm): por eso se mide la distancia al anillo, no la altura sobre el punto más bajo.
    Devuelve (puntos Nx3, info) o (None, info) si no hay un anillo creíble."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    ang = np.degrees(m.face_adjacency_angles)
    k = np.where(ang > grados)[0]
    if len(k) < 30:
        return None, dict(aristas=int(len(k)), motivo='sin aristas vivas suficientes')
    E = m.face_adjacency_edges[k]
    n = len(m.vertices)
    g = coo_matrix((np.ones(len(E)), (E[:, 0], E[:, 1])), (n, n))
    _, lab = connected_components(g, False)
    lv = lab[E[:, 0]]
    mayor = np.bincount(lv).argmax()
    A = E[lv == mayor]
    P = (m.vertices[A[:, 0]] + m.vertices[A[:, 1]]) / 2
    c = P.mean(0)
    u, sv, vt = np.linalg.svd(P - c, full_matrices=False)
    nrm = vt[2]
    cuerpo = np.asarray(m.centroid) - c
    if nrm @ cuerpo < 0:
        nrm = -nrm
    q = (P - c) @ vt[:2].T
    th = np.sort(np.degrees(np.arctan2(q[:, 1], q[:, 0])))
    huecos = np.diff(np.r_[th, th[0] + 360])
    cobertura = 360 - float(huecos.max())
    return P, dict(aristas=int(len(A)), cobertura_grados=round(cobertura, 0), eje_sugerido=nrm.round(3).tolist(),
                   z_min=round(float(P[:, 2].min()), 2), z_max=round(float(P[:, 2].max()), 2), cerrado=bool(cobertura > 330))


def _saltos(m):
    """Cuánto se aparta cada vértice del plano de sus vecinos, medido sobre su normal (mm), y la media de sus vecinos."""
    from scipy.sparse import coo_matrix
    V = np.asarray(m.vertices)
    n = len(V)
    E = m.edges_unique
    A = coo_matrix((np.ones(len(E)), (E[:, 0], E[:, 1])), (n, n))
    A = (A + A.T).tocsr()
    deg = np.asarray(A.sum(1)).ravel()
    media = (A @ V) / np.maximum(deg, 1)[:, None]
    fuera = np.abs(np.einsum('ij,ij->i', V - media, np.asarray(m.vertex_normals))) * (deg > 0)
    return fuera, media, float(np.median(m.edges_unique_length))


def _marcados(m, margen, aristas, minimo_mm):
    from scipy.spatial import cKDTree
    fuera, media, med = _saltos(m)
    V = np.asarray(m.vertices)
    lejos = np.ones(len(V), bool) if margen is None else cKDTree(margen).query(V)[0] > 0.4   # el filo del margen es agudo por diseño
    k = (fuera > max(aristas * med, minimo_mm)) & lejos     # y que la fresa pueda notarlo: >= su tolerancia
    return k, fuera, media, med, (float(fuera[lejos].max()) if lejos.any() else 0.0)


def picos(m, margen=None, aristas=2.5, minimo_mm=0.10):
    """Picos: vértices que sobresalen o se hunden más de `aristas` veces la arista mediana respecto al plano de sus vecinos.
    Complementa la prueba de pliegue (que solo ve láminas dobladas hacia atrás)."""
    k, fuera, media, med, salto = _marcados(m, margen, aristas, minimo_mm)
    V = np.asarray(m.vertices)
    idx = np.where(k)[0]
    o = idx[np.argsort(-fuera[idx])[:5]]
    return dict(picos=int(k.sum()), salto_max_mm=round(salto, 3), arista_mediana_mm=round(med, 4),
                peor=[dict(salto_mm=round(float(fuera[i]), 3), en=V[i].round(2).tolist()) for i in o])


def limpiar_picos(m, margen=None, aristas=2.5, minimo_mm=0.10, vueltas=8):
    """Mueve cada pico a la media de sus vecinos (solo esos vértices; la topología y el margen no cambian) y repite.
    Devuelve un resumen. Modifica `m` en sitio: guarda el STL de nuevo y vuelve a validar."""
    V0 = np.asarray(m.vertices).copy()
    total = set()
    for _ in range(vueltas):
        k, fuera, media, med, _s = _marcados(m, margen, aristas, minimo_mm)
        if not k.any():
            break
        V = np.asarray(m.vertices).copy()
        V[k] = media[k]
        m.vertices = V
        total |= set(np.where(k)[0].tolist())
    mov = np.linalg.norm(np.asarray(m.vertices) - V0, axis=1)
    return dict(vertices_movidos=int((mov > 0).sum()), desplazamiento_max_mm=round(float(mov.max()), 3), vueltas=_ + 1)


def pliegues(m, grados, margen=None):
    """Prueba de pliegue (astillas/picos). Dos caras vecinas casi opuestas = una lámina doblada sobre sí misma.
    Los pliegues sobre el anillo del margen son el filo normal de la corona: se cuentan aparte. Los demás son astillas.
    Lección 2026-12-16: las cifras no vieron una astilla que el render sí; esta prueba la encuentra, pero hay que mirar el render igual."""
    from scipy.spatial import cKDTree
    ang = np.degrees(m.face_adjacency_angles)
    k = np.where(ang > grados)[0]
    pos = m.triangles_center[m.face_adjacency[k]].mean(1) if len(k) else np.zeros((0, 3))
    en_margen = np.zeros(len(k), bool)
    if margen is not None and len(k):
        en_margen = cKDTree(margen).query(pos)[0] < 0.4
    fuera = np.where(~en_margen)[0]
    o = fuera[np.argsort(-ang[k][fuera])[:5]] if len(fuera) else []
    ejemplos = [dict(angulo=round(float(ang[k][i]), 1), en=pos[i].round(2).tolist()) for i in o]
    ar = m.area_faces
    ed = m.edges_unique_length[m.faces_unique_edges].max(1)
    aguja = ar / np.maximum(ed ** 2, 1e-12)
    return dict(pliegues_total=int(len(k)), en_el_filo_del_margen=int(en_margen.sum()), pliegues=int(len(fuera)), peor=ejemplos,
                triangulos_aguja=int((aguja < 1e-3).sum()))


def espesor(m, eje, perfil, margen):
    """Espesor de pared por zona, con ubicación. Rayo hacia dentro desde cada punto de la superficie hasta la pared opuesta."""
    eje = np.asarray(eje, float) / np.linalg.norm(eje)
    sc, o3d = _escena(m)
    V = np.asarray(m.vertices)
    rng = np.random.default_rng(0)
    n = len(V)
    idx = np.arange(n) if n <= perfil['muestras_espesor'] else rng.choice(n, perfil['muestras_espesor'], replace=False)
    N = np.asarray(m.vertex_normals)[idx]
    P = V[idx]
    o = (P - N * 1e-3).astype(np.float32)
    r = sc.cast_rays(o3d.core.Tensor(np.concatenate([o, -N.astype(np.float32)], 1)))['t_hit'].numpy().astype(float)
    ok = np.isfinite(r)
    t = np.where(ok, r + 1e-3, np.nan)
    from scipy.spatial import cKDTree
    h = cKDTree(margen).query(P)[0]               # distancia 3D al anillo del margen (no altura: el margen no es plano)
    cos = N @ eje
    zona = np.where(h < perfil['banda_cervical_mm'], 'cervical', np.where(h < perfil['rampa_hasta_mm'], 'transicion', np.where(cos > np.cos(np.radians(50)), 'oclusal', 'axial')))
    av = _area_vertices(m)[idx] * (n / len(idx))
    sal = dict(muestras=int(len(idx)), sin_pared_opuesta=int((~ok).sum()))
    for z in ('oclusal', 'axial', 'transicion', 'cervical'):
        k = (zona == z) & ok
        if not k.any():
            sal[z] = None
            continue
        j = np.where(k)[0][np.argmin(t[k])]
        sal[z] = dict(minimo_mm=round(float(t[j]), 3), p5_mm=round(float(np.quantile(t[k], .05)), 3), en=P[j].round(2).tolist(),
                      distancia_al_margen_mm=round(float(h[j]), 2), muestras=int(k.sum()))
    # bandas delgadas de 0.10 mm bajo el umbral: dónde y cuánta superficie, por zona
    u = perfil['umbral_banda_delgada_mm']
    bandas = []
    for a in np.arange(0, u, .10):
        b = a + .10
        for z in ('oclusal', 'axial', 'transicion', 'cervical'):
            k = (zona == z) & ok & (t >= a) & (t < b)
            if k.any():
                bandas.append(dict(zona=z, de_mm=round(float(a), 2), a_mm=round(float(b), 2), area_mm2=round(float(av[k].sum()), 2)))
    sal['bandas_delgadas'] = bandas
    # el espesor «de cuerpo» (sin la banda cervical) y el global se informan por separado a propósito
    kc = ok & (zona != 'cervical') & (zona != 'transicion')
    sal['cuerpo_sin_banda_ni_rampa_min_mm'] = round(float(t[kc].min()), 3) if kc.any() else None
    sal['global_min_mm'] = round(float(np.nanmin(t)), 3) if ok.any() else None
    return sal


def contra(m, otros, perfil, nombre):
    """Penetración y separación frente a una malla (antagonista o vecino). Positivo = separación."""
    sc, o3d = _escena(m)
    om = otros
    P = np.asarray(om.vertices)
    c = np.asarray(m.centroid)
    k = np.linalg.norm(P - c, axis=1) < 12
    if not k.any():
        return dict(contra=nombre, sin_puntos_cerca=True)
    P = P[k].astype(np.float32)
    d = sc.compute_signed_distance(o3d.core.Tensor(P)).numpy().astype(float)   # negativo = dentro de la corona
    pen = float(max(-d.min(), 0))
    # separación desde la corona hacia la otra malla, y área a menos de 60 y 100 µm
    sc2, _ = _escena(om)
    du = sc2.compute_distance(o3d.core.Tensor(np.asarray(m.vertices, np.float32))).numpy().astype(float)
    av = _area_vertices(m)
    near = du < 0.5
    return dict(contra=nombre, penetracion_max_mm=round(pen, 3), puntos_dentro_mas_de_tolerancia=int((d < -perfil['penetracion_tolerada_mm']).sum()),
                separacion_min_mm=round(float(du[near].min()), 3) if near.any() else None,
                area_mm2_a_menos_de_0p06=round(float(av[du < .06].sum()), 2), area_mm2_a_menos_de_0p10=round(float(av[du < .10].sum()), 2))


def fresado(m, perfil, H=0.1):
    """Alcance de la fresa: volumen de aire (en el exterior Y en el intradós) que una esfera de la fresa no puede tocar.
    Lección: la prueba por apertura exige tolerancia de una celda; sin ella informa ruido como inalcanzable."""
    rb = perfil['fresa_diametro_mm'] / 2
    tol = max(perfil['fresa_tolerancia_mm'], H)
    lo = np.asarray(m.bounds[0]) - 2.0
    hi = np.asarray(m.bounds[1]) + 2.0
    ax = [np.arange(lo[i], hi[i], H) for i in range(3)]
    sc, o3d = _escena(m)
    G = np.stack(np.meshgrid(*ax, indexing='ij'), -1)
    sd = np.empty(G.shape[:3], float)
    flat = G.reshape(-1, 3)
    out = sd.reshape(-1)
    for a in range(0, len(flat), 400000):
        out[a:a + 400000] = sc.compute_signed_distance(o3d.core.Tensor(flat[a:a + 400000].astype(np.float32))).numpy()
    aire = sd >= 0
    E = ndi.distance_transform_edt(aire, sampling=H)
    centros = E >= rb
    cubierto = ndi.distance_transform_edt(~centros, sampling=H) < rb + tol
    inalc = aire & ~cubierto & (E < rb + 2.0)
    lab, n = ndi.label(inalc)
    vol = float(inalc.sum() * H ** 3)
    comp = []
    if n:
        tam = ndi.sum(inalc, lab, range(1, n + 1)) * H ** 3
        for i in np.argsort(-tam)[:5]:
            c = np.array(ndi.center_of_mass(lab == i + 1))
            comp.append(dict(volumen_mm3=round(float(tam[i]), 3), centro=(lo + c * H).round(2).tolist()))
    return dict(fresa_radio_mm=rb, tolerancia_mm=tol, rejilla_mm=H, volumen_inalcanzable_mm3=round(vol, 3), componentes=int(n), mayores=comp)


def veredicto(rep, perfil):
    falla, revisar = [], []
    s = rep['solido']
    if not s['hermetico'] or not s['orientado']:
        falla.append('El sólido no está cerrado u orientado: ninguna distancia firmada es confiable.')
    if s['componentes'] > 1:
        revisar.append(f"{s['componentes']} piezas sueltas en el STL.")
    if rep['pliegues']['pliegues']:
        falla.append(f"{rep['pliegues']['pliegues']} pliegues fuera del filo del margen (astillas): mira el render y limpia antes de fresar.")
    if rep['picos']['picos']:
        falla.append(f"{rep['picos']['picos']} picos (peor {rep['picos']['peor'][0]['salto_mm']} mm en {rep['picos']['peor'][0]['en']}): un pico es un espolón de fresado; límpialo y mira el render.")
    e = rep['espesor']
    for z, lim in (('oclusal', perfil['espesor_oclusal_mm']), ('axial', perfil['espesor_axial_mm'])):
        if e.get(z) and e[z]['minimo_mm'] < lim - 1e-6:
            (falla if e[z]['minimo_mm'] < lim - 0.05 else revisar).append(f"Espesor {z} mínimo {e[z]['minimo_mm']} mm < {lim} mm (en {e[z]['en']}).")
    if e.get('cervical'):
        revisar.append(f"Banda cervical (<{perfil['banda_cervical_mm']} mm del margen): mínimo {e['cervical']['minimo_mm']} mm en {e['cervical']['en']}; se mide aparte del cuerpo. Revisa su continuidad en cortes cervicales y que la emergencia continúe la pared de la preparación sin escalón.")
    for c in rep.get('contactos', []):
        if c.get('penetracion_max_mm', 0) > perfil['penetracion_tolerada_mm']:
            falla.append(f"Penetra {c['contra']} {c['penetracion_max_mm']} mm.")
    f = rep.get('fresado')
    if f and f['volumen_inalcanzable_mm3'] > 0.5:
        revisar.append(f"Fresado: {f['volumen_inalcanzable_mm3']} mm³ inalcanzables para la fresa Ø{perfil['fresa_diametro_mm']}.")
    return dict(estado='falla' if falla else ('revisar' if revisar else 'pasa'), fallas=falla, revisar=revisar,
                evidencia='comprobado en digital (no es validación física); mira siempre el render')


def _leer_margen(ruta):
    ruta = str(ruta)
    clave = None
    if ':' in ruta[2:]:                      # «archivo.npz:35» elige el arreglo
        ruta, clave = ruta.rsplit(':', 1)
    if ruta.endswith('.npz'):
        z = np.load(ruta)
        return np.asarray(z[clave or z.files[0]], float)
    if ruta.endswith('.json'):
        return np.asarray(json.load(open(ruta, encoding='utf8')), float)
    return np.loadtxt(ruta, delimiter=',')


def validar(ruta, antagonista=None, vecinos=(), eje=None, perfil=None, con_fresado=True, margen=None):
    """eje y margen se pasan si se conocen (lo normal: el diseño los tiene). Si no, se estiman y el informe lo dice."""
    p = dict(PERFIL)
    p.update(perfil or {})
    t0 = time.time()
    m = cargar(ruta)
    avisos = []
    if margen is not None:
        M, info = _leer_margen(margen), dict(fuente='entregado')
    else:
        M, info = margen_estimado(m)
        info['fuente'] = 'estimado de las aristas vivas del STL'
        if M is None or not info.get('cerrado'):
            avisos.append('Margen no confiable (anillo incompleto o ausente): pasa --margen con la curva real; la banda cervical no se puede separar bien.')
    if eje is None:
        eje = info.get('eje_sugerido', [0, 0, 1])
        avisos.append('Eje de inserción estimado de la normal del anillo del margen; pasa --eje si lo conoces (es independiente del espacio de cemento y del espesor).')
    rep = dict(archivo=str(ruta), eje=list(map(float, eje)), margen=info, perfil=p, solido=solido(m), pliegues=pliegues(m, p['angulo_pliegue_grados'], M), picos=picos(m, M))
    if rep['solido']['hermetico'] and M is not None:
        rep['espesor'] = espesor(m, eje, p, M)
    else:
        rep['espesor'] = dict(error='sólido no cerrado o sin margen: no se mide el espesor por zona')
    rep['contactos'] = ([contra(m, cargar(antagonista), p, 'antagonista')] if antagonista else []) + [contra(m, cargar(v), p, str(v)) for v in vecinos]
    if con_fresado and rep['solido']['hermetico']:
        rep['fresado'] = fresado(m, p)
    rep['avisos'] = avisos
    if 'error' in rep['espesor']:
        rep['veredicto'] = dict(estado='falla', fallas=[rep['espesor']['error']], revisar=avisos, evidencia='comprobado en digital')
    else:
        rep['veredicto'] = veredicto(rep, p)
        rep['veredicto']['revisar'] = avisos + rep['veredicto']['revisar']
        if avisos and rep['veredicto']['estado'] == 'pasa':
            rep['veredicto']['estado'] = 'revisar'
    rep['segundos'] = round(time.time() - t0, 1)
    return rep


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('stl')
    ap.add_argument('--antagonista')
    ap.add_argument('--vecinos', nargs='*', default=[])
    ap.add_argument('--eje', nargs=3, type=float, default=None)
    ap.add_argument('--margen', help='curva del margen: .npz (primer arreglo), .json o .csv con puntos XYZ')
    ap.add_argument('--perfil')
    ap.add_argument('--sin-fresado', action='store_true')
    ap.add_argument('--salida')
    a = ap.parse_args()
    per = json.load(open(a.perfil, encoding='utf8')) if a.perfil else None
    r = validar(a.stl, a.antagonista, a.vecinos, a.eje, per, not a.sin_fresado, a.margen)
    txt = json.dumps(r, indent=1, ensure_ascii=False)
    if a.salida:
        open(a.salida, 'w', encoding='utf8').write(txt)
    sys.stdout.buffer.write((txt + '\n').encode('utf8'))
