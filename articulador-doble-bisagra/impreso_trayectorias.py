# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Articulador MINI POR TRAYECTORIAS (2026-12-18): primero las trayectorias de los cóndilos, después el articulador.

    python impreso_trayectorias.py <entrada.json> <carpeta_salida>     # STL + informe.json (con la verificación)
    python impreso_trayectorias.py --verificar <carpeta_salida>        # sólo vuelve a simular el superior.stl que ya existe

La entrada la arma app/js/trayectorias.js (datosMiniTrayectorias): las trayectorias trazadas (protrusiva, laterotrusiva y
mediotrusiva de cada cóndilo, en el marco del articulador) y los escaneos. Aquí NO se recalcula la cinemática ni entra
ningún diente: las guías se construyen barriendo la esfera del cóndilo a lo largo de cada curva trazada.

Diseño (tipo Arcon, dos piezas):
  inferior  modelo inferior + dos esferas SOBRE EL EJE BICONDILAR (por omisión en los cóndilos mismos) con cuello, postes y
            travesaño. Una esfera sobre el eje no se mueve al abrir: la apertura queda libre y es la del caso.
  superior  modelo superior + dos cajas abiertas por abajo + travesaño. La cavidad de cada caja es el barrido de la esfera
            por las tres curvas de su cóndilo. La pared que GUÍA queda exactamente a un radio de la curva (sin holgura):
              · techo (todas las curvas): el superior descansa sobre las esferas por su peso
              · protrusiva: pared de afuera (las dos juntas centran la pieza inferior)
              · mediotrusiva: pared de adentro (Bennett)
              · laterotrusiva: pared de atrás (el cóndilo de trabajo se apoya atrás)
            La holgura va sólo del lado que no guía y hacia abajo (la caja está abierta: el superior se quita levantándolo).
Marco: el del articulador (mm; origen intercondilar; +X izquierda; +Y craneal; +Z anterior).
PROTOTIPO: se verifica en la computadora (simulación de la esfera en la pieza impresa); no se ha impreso ni medido.
"""
import json, os, sys, time
import numpy as np, trimesh, manifold3d as mf
from impreso import NoSePuede, a_malla, capsula, macizo, anclas

PARED, VIGA, CUELLO, POSTE = 2.5, 4.5, 2.0, 3.5     # caja, travesaños, cuello de la esfera y poste (radios en mm)
JUEGO_CUELLO, BAJA = .4, 4.                         # holgura del cuello en su ranura; caída de la cavidad bajo la caja
FACETA = .008                                       # la esfera facetada (96 lados) queda dentro de su radio: se compensa
EXC = {'protrusiva': 'Protrusiva', 'lateral_d': 'Lateralidad derecha', 'lateral_i': 'Lateralidad izquierda'}
CURVAS = {'d': {'protrusiva': 'protrusiva', 'laterotrusiva': 'lateral_d', 'mediotrusiva': 'lateral_i'},
          'i': {'protrusiva': 'protrusiva', 'laterotrusiva': 'lateral_i', 'mediotrusiva': 'lateral_d'}}
Y = np.array([0., 1., 0.]); X = np.array([1., 0., 0.]); Z = np.array([0., 0., 1.])
u = lambda v: np.asarray(v, float) / np.linalg.norm(v)


def bola(c, r, n=32):
    return mf.Manifold.sphere(r, n).translate(tuple(map(float, c)))


def rx(a):
    c, s = np.cos(a), np.sin(a); return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])


def marco_eje(D, I):
    """motor.js marcoEje: eje por los dos cóndilos, sin giro de apertura."""
    x = u(np.subtract(I, D)); y = u(np.cross(Z, x)); z = np.cross(x, y); M = np.eye(4); M[:3, :3] = np.c_[x, y, z]; M[:3, 3] = (np.asarray(D) + I) / 2; return M


def esferas(J):
    """Centros de las dos esferas del Mini por excursión y muestra. Van sobre el eje real: k = ancho / distancia intercondilar."""
    T = J['trayectorias']; ex = T['excursiones']; k = J['ancho'] / J['parametros']['dic']; B = {}
    for e, lista in ex.items():
        D = np.array([q['D'] for q in lista]); I = np.array([q['I'] for q in lista]); m = (D + I) / 2
        B[e] = dict(s=np.array([q['s'] for q in lista]), d=m + k * (D - m), i=m + k * (I - m), D=D, I=I, E=np.array([q['E'] for q in lista]).reshape(-1, 4, 4))
    return B, k


def lados_libres(l, curva, t, t_pro):
    """Lado de la curva que NO guía (hacia ahí va la holgura). t: tangente; t_pro: tangente de la protrusiva al arrancar."""
    medial = X if l == 'd' else -X
    if curva == 'laterotrusiva':   # se apoya atrás: la holgura va adelante, SIGUIENDO la pendiente de la protrusiva
        return [t_pro]             # (si fuera horizontal dejaría una meseta que levanta la esfera al iniciar la protrusiva)
    lado = u(np.cross(Y, t)); lado = lado if lado @ medial > 0 else -lado   # perpendicular a la curva, hacia la línea media
    return [lado] if curva == 'protrusiva' else [-lado]   # protrusiva guía afuera; mediotrusiva guía adentro


def barrido(c, libres, hol, r, n, baja):
    """Barrido de la esfera de radio r por la curva c (puntos), con la holgura en los lados libres y abierto hacia abajo."""
    partes = []
    for j in range(len(c) - 1):
        pts = []
        for q in (j, j + 1):
            for o in [np.zeros(3)] + [hol * v for v in libres[q]]:
                pts += [c[q] + o, c[q] + o - Y * baja]
        partes.append(mf.Manifold.batch_hull([bola(p, r, n) for p in pts]))
    return mf.Manifold.batch_boolean(partes, mf.OpType.Add)


def curvas_lado(B, l):
    """Las tres curvas de la esfera del lado l: {nombre: (puntos, excursión)}."""
    return {c: (B[e][l], e) for c, e in CURVAS[l].items()}


def tangentes(c):
    t = np.gradient(c, axis=0); return [u(v) if np.linalg.norm(v) > 1e-9 else X for v in t]


def construir(J, sal):
    t0 = time.time(); avisos = []; R = J['esfera'] / 2; hol = J['holgura']; hg = J.get('holgura_guia', .02); n = u(J['normal'])
    B, k = esferas(J); w = J['ancho'] / 2; abre, cierra = np.radians(J['abre']), np.radians(J['cierra'])
    leer = lambda f, M: trimesh.load(f, force='mesh').apply_transform(np.array(M, float).reshape(4, 4))
    ms, ts = macizo(leer(J['superior'], J['M_sup']), n, que="el modelo superior"); mi, ti = macizo(leer(J['inferior'], J['M_inf']), -n, que="el modelo inferior")

    # ── cajas: cavidad = barrido de la esfera por cada curva; cuerpo = barrido de una esfera mayor, cortado abajo
    todas = np.vstack([B[x][l] for x in B for l in 'di']); y_fondo = {l: float(np.vstack([B[x][l] for x in B])[:, 1].min()) - 3. for l in 'di'}
    cavidad, cuerpo, ranura = [], [], []
    for l in 'di':
        for nom, (c, ex) in curvas_lado(B, l).items():
            lib = [lados_libres(l, nom, t, tangentes(B['protrusiva'][l])[0]) for t in tangentes(c)]
            cavidad.append(barrido(c, lib, hg if nom == 'protrusiva' else hol, R + FACETA, 96, R + BAJA + 6))   # la protrusiva toca a la mediotrusiva: su holgura es un falso desplazamiento inmediato
            cuerpo.append(barrido(c, lib, hol, R + PARED, 32, R + BAJA).trim_by_plane((0., 1., 0.), y_fondo[l]))
        # ranura del cuello: el cuello gira con la apertura alrededor del centro de la esfera (que está en el eje)
        angs = np.linspace(-cierra, abre, max(3, int(np.degrees(abre + cierra) / 5) + 1))
        for ex in B:
            P = B[ex][l]; E = B[ex]['E']
            for j in range(len(P) - 1):
                for a0, a1 in zip(angs[:-1], angs[1:]):
                    pts = []
                    for q in (j, j + 1):
                        for a in (a0, a1):
                            d = E[q][:3, :3] @ rx(a) @ -Y; pts += [P[q] + d * R * .5, P[q] + d * (R + 14.)]
                    ranura.append(mf.Manifold.batch_hull([bola(p, CUELLO + JUEGO_CUELLO, 16) for p in pts]))
    hueco = mf.Manifold.batch_boolean(cavidad + ranura, mf.OpType.Add); cajas = mf.Manifold.batch_boolean(cuerpo, mf.OpType.Add)

    # ── pieza superior: cajas + travesaño sobre ellas + vigas al zócalo del modelo
    yb = R + PARED + 1.5; zb = 2.; an = anclas(ms, n, ts, 0)
    marco_s = cajas + capsula([-w, yb, zb], [w, yb, zb], VIGA)
    for a in an:
        marco_s += capsula([a[0], yb, zb], a, VIGA)
    superior = max(((ms + marco_s) - hueco).decompose(), key=lambda q: q.volume()); marco_s = marco_s - hueco

    # ── pieza inferior: esferas en reposo + cuello + poste + travesaño + vigas al zócalo inferior
    ai = anclas(mi, -n, ti, 0); yc = min(a[1] for a in ai); LP = R + 9.
    marco_i = None
    for l, a in (('d', ai[0]), ('i', ai[1])):
        c = B['protrusiva'][l][0]; p = c - Y * LP; b = np.array([c[0], yc, c[2]])
        x = bola(c, R, 128) + capsula(c, p, CUELLO) + capsula(p, b, POSTE) + capsula(b, a, VIGA); marco_i = x if marco_i is None else marco_i + x
    marco_i += capsula([B['protrusiva']['d'][0][0], yc, B['protrusiva']['d'][0][2]], [B['protrusiva']['i'][0][0], yc, B['protrusiva']['i'][0][2]], VIGA)
    inferior = max((mi + marco_i).decompose(), key=lambda q: q.volume())
    for q, nom in ((ms + marco_s - hueco, 'superior'), (mi + marco_i, 'inferior')):
        if len([x for x in q.decompose() if x.volume() > 1]) != 1:
            avisos.append(f"La pieza {nom} no quedó en un solo cuerpo: revisa el escaneo")

    # ── choques: cada excursión, cerrada de más, en cierre y abriendo. Diente contra diente no cuenta.
    choques, revisadas = [], 0; mueve = lambda m, M: m.transform(np.asarray(M, float)[:3])
    for ex in B:
        for j in range(0, len(B[ex]['s']), 4):
            for a in (-cierra, 0., abre / 3, 2 * abre / 3, abre):
                M = B[ex]['E'][j].copy(); M[:3, :3] = M[:3, :3] @ rx(a); revisadas += 1   # pose(sD, sI, θ) de motor.js; el reposo es la identidad
                v = (superior ^ mueve(marco_i, M)).volume() + (marco_s ^ mueve(mi, M)).volume()
                if v > .05:
                    choques.append(dict(excursion=ex, mm=float(B[ex]['s'][j]), apertura=round(float(np.degrees(a)), 1), mm3=round(v, 2)))
    # armado: el superior baja vertical sobre las esferas (la caja está abierta por abajo)
    arma = [t for t in (.5, 1, 2, 4, 8, 15, 25, 40) if (mueve(superior, np.r_[np.c_[np.eye(3), Y * t], [[0, 0, 0, 1]]]) ^ inferior).volume() > .05]
    if choques:
        avisos.append("Las piezas rozan en alguna posición: revisa «choques»")
    if arma:
        avisos.append("El superior no se puede quitar levantándolo: estorba a " + ", ".join(f"{t} mm" for t in arma))

    # ── piezas en el marco del articulador
    os.makedirs(sal, exist_ok=True); arch = {}
    for nom, q in (('superior', superior), ('inferior', inferior)):
        m = a_malla(q); m.export(os.path.join(sal, nom + '.stl')); arch[nom] = dict(estanco=bool(m.is_watertight), caras=len(m.faces), medidas=[round(float(x), 1) for x in np.ptp(m.vertices, axis=0)], ml=round(float(q.volume()) / 1000, 1))
        if not m.is_watertight:
            avisos.append(f"La pieza {nom} no quedó cerrada")
    todo = np.vstack([a_malla(q).vertices for q in (superior, inferior)])
    json.dump(J, open(os.path.join(sal, 'entrada.json'), 'w', encoding='utf-8'))
    V = verificar(J, a_malla(superior))
    if not V['cumple']:
        avisos.append("La simulación del impreso no cumple la meta (< 0.1 mm y < 0.5°): revisa «verificacion»")
    I = dict(estado='listo', tipo='trayectorias', esfera=J['esfera'], holgura=hol, holgura_guia=hg, ancho=J['ancho'], k_eje=round(k, 4), recorrido=J['trayectorias']['recorrido'],
             apertura=dict(grados=J['abre'], cierra_de_mas=J['cierra']), piezas=arch, armado=[round(float(x), 1) for x in np.ptp(todo, axis=0)], ml=round(sum(a['ml'] for a in arch.values()), 1),
             revisadas=revisadas, choques=choques, se_quita_levantando=not arma, usa_dientes=False, verificacion=V, origen=J['trayectorias']['origen'], avisos=avisos, segundos=round(time.time() - t0, 1))
    json.dump(I, open(os.path.join(sal, 'informe.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1); return I


# ── Verificación: la esfera recorriendo las guías del superior IMPRESO ────────────────────────────────────────────────
def verificar(J, S):
    """Simula la pieza inferior (dos esferas rígidas sobre el eje) dentro del superior.stl. Para cada excursión y muestra:
    el superior se apoya por su peso (la esfera sube hasta el techo) y la mano empuja hacia el lado de trabajo en las
    lateralidades (la esfera de balance contra su pared de Bennett) y hacia atrás al cóndilo de trabajo. Del par de
    esferas resultante se reconstruyen los cóndilos (sobre el mismo eje) y se comparan con lo trazado y con motor.js."""
    R = J['esfera'] / 2; B, k = esferas(J); h = J['parametros']['dic'] / 2; inc = np.asarray(J['incisal'], float)
    loc = {}
    for l in 'di':
        P = np.vstack([B[x][l] for x in B]); c = S.triangles_center; sel = np.all((c > P.min(0) - R - 6) & (c < P.max(0) + R + 6), axis=1)
        loc[l] = S.submesh([sel], append=True, repair=False)
    dist = lambda l, p: trimesh.proximity.closest_point(loc[l], np.atleast_2d(p))[1]
    cabe = lambda l, p: dist(l, p) >= R

    def techo(l, p):           # sube cada centro hasta que la esfera toca el techo
        p = np.atleast_2d(p).astype(float); lo = np.full(len(p), -.6); hi = np.full(len(p), .4)
        ok0 = cabe(l, p + Y * lo[:, None])
        for _ in range(22):
            m = (lo + hi) / 2; c = cabe(l, p + Y * m[:, None]); lo, hi = np.where(c, m, lo), np.where(c, hi, m)
        return np.where(ok0, lo, np.nan)

    def holgura(l, p, d, tope=1.5, bajo=.2):   # cuánto se puede mover la esfera en la dirección d, «bajo» mm debajo del techo
        p = np.atleast_2d(p).astype(float) - Y * bajo; lo = np.zeros(len(p)); hi = np.full(len(p), tope); d = np.atleast_2d(d)
        sin_tope = cabe(l, p + d * hi[:, None])
        for _ in range(20):
            m = (lo + hi) / 2; c = cabe(l, p + d * m[:, None]); lo, hi = np.where(c, m, lo), np.where(c, hi, m)
        return np.where(sin_tope, tope, lo)

    def a_condilos(bd, bi):    # las esferas están sobre el eje: los cóndilos se extrapolan sobre la misma recta
        m = (bd + bi) / 2; return m + (bd - m) / k, m + (bi - m) / k

    res = {}; peor = dict(mm=0., grados=0.); filas = []
    for ex in B:
        bd, bi = B[ex]['d'].copy(), B[ex]['i'].copy()
        bd[:, 1] += techo('d', bd); bi[:, 1] += techo('i', bi)
        # juego lateral del par (las esferas van unidas): hacia +X lo limita la que antes toque
        mas = np.minimum(holgura('d', bd, X), holgura('i', bi, X)); menos = np.minimum(holgura('d', bd, -X), holgura('i', bi, -X))
        trab = {'lateral_d': 'd', 'lateral_i': 'i'}.get(ex)
        if trab:   # la mano empuja hacia el lado de trabajo y lleva atrás al cóndilo de trabajo; el peso sube las esferas al techo.
            sx = 1. if ex == 'lateral_i' else -1.
            for _ in range(6):   # subir y empujar por turnos hasta que la esfera se asienta en la esquina techo-pared
                tx = sx * np.minimum(holgura('d', bd, sx * X, bajo=.002), holgura('i', bi, sx * X, bajo=.002)); bd[:, 0] += tx; bi[:, 0] += tx
                b = bd if trab == 'd' else bi; b[:, 2] -= holgura(trab, b, -Z, bajo=.002)
                bd[:, 1] += techo('d', bd); bi[:, 1] += techo('i', bi)
        cd, ci = a_condilos(bd, bi)
        jl = {'protrusiva': np.maximum(mas, menos), 'lateral_i': menos, 'lateral_d': mas}[ex]         # juego hacia el lado que nadie empuja
        for l, C, T0 in (('d', cd, B[ex]['D']), ('i', ci, B[ex]['I'])):
            curva = next(c for c, x in CURVAS[l].items() if x == ex); err = np.linalg.norm(C - T0, axis=1)
            def ang(P):
                d = P[-1] - P[0]; md = 1 if l == 'd' else -1
                return np.degrees(np.arctan2(-d[1], d[2])), np.degrees(np.arctan2(md * d[0], d[2])), d
            a_s, h_s, ds = ang(C); a_t, h_t, dt = ang(T0)
            # dirección local, tramos de 1 mm: ángulo entre lo simulado y lo trazado
            paso = max(1, int(round(1. / max(J['trayectorias']['paso'], 1e-6)))); loc_ang = 0.
            for j in range(0, len(C) - paso):
                a, b = C[j + paso] - C[j], T0[j + paso] - T0[j]
                if np.linalg.norm(b) > .3:
                    loc_ang = max(loc_ang, np.degrees(np.arccos(np.clip(a @ b / np.linalg.norm(a) / np.linalg.norm(b), -1, 1))))
            cuerda = float(np.degrees(np.arccos(np.clip(ds @ dt / np.linalg.norm(ds) / np.linalg.norm(dt), -1, 1))))
            # ángulos de la trayectoria (de reposo al final): dirección 3D; inclinación y Bennett donde tienen sentido
            g = max(cuerda, abs(a_s - a_t) if curva != 'laterotrusiva' else 0., abs(h_s - h_t) if curva == 'mediotrusiva' else 0.)
            fila = dict(lado=l, curva=curva, excursion=ex, error_max_mm=round(float(err.max()), 4), error_medio_mm=round(float(err.mean()), 4), error_angulo_grados=round(float(g), 3),
                        direccion_grados=round(cuerda, 3), direccion_local_1mm_grados=round(float(loc_ang), 3),
                        inclinacion_trazada=None if curva == 'laterotrusiva' else round(float(a_t), 2), inclinacion_impresa=None if curva == 'laterotrusiva' else round(float(a_s), 2),
                        bennett_trazado=round(float(h_t), 2) if curva == 'mediotrusiva' else None, bennett_impreso=round(float(h_s), 2) if curva == 'mediotrusiva' else None,
                        largo_mm=round(float(np.linalg.norm(dt)), 3), juego_sin_empuje_mm=round(float(np.nanmax(jl)), 3),
                        por_muestra=[[round(float(x), 3) for x in v] for v in (C - T0)])
            filas.append(fila); peor['mm'] = max(peor['mm'], fila['error_max_mm']); peor['grados'] = max(peor['grados'], fila['error_angulo_grados'])
        # contra motor.js (lo que hace «mover»): la mandíbula del impreso frente a pose(sD, sI, θ) en el incisal
        di = []
        for j in range(len(cd)):
            Ms = marco_eje(cd[j], ci[j]); Mt = B[ex]['E'][j]
            for a in (0., np.radians(15)):   # la pose de reposo es la identidad (motor.js): el incisal en reposo es J['incisal']
                ps = Ms[:3, :3] @ rx(a) @ inc + Ms[:3, 3]; pt = Mt[:3, :3] @ rx(a) @ inc + Mt[:3, 3]
                di.append(np.linalg.norm(ps - pt))
        res[ex] = dict(incisal_max_mm=round(float(max(di)), 4), muestras=len(cd))
    cumple = bool(peor['mm'] < .1 and peor['grados'] < .5)
    return dict(meta='error < 0.1 mm y < 0.5° por trayectoria y por lado (ángulo: dirección de la trayectoria completa, inclinación y Bennett)', cumple=cumple, peor=peor, trayectorias=filas, incisal_contra_motor=res,
                como='superior.stl real; esfera de radio exacto; techo por peso; lateralidades empujadas al lado de trabajo y el cóndilo de trabajo atrás')


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    try:
        if sys.argv[1] == '--verificar':
            J = json.load(open(os.path.join(sys.argv[2], 'entrada.json'), encoding='utf-8')); r = dict(estado='listo', verificacion=verificar(J, trimesh.load(os.path.join(sys.argv[2], 'superior.stl'))))
        else:
            r = construir(json.load(open(sys.argv[1], encoding='utf-8')), sys.argv[2])
    except NoSePuede as x:
        r = dict(estado='error', error=str(x))
    print(json.dumps(r, ensure_ascii=False)); sys.exit(0 if r['estado'] == 'listo' else 1)
