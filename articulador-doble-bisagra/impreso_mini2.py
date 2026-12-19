# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Articulador MINI DE DOS ETAPAS: del tamaño de los modelos y guiado SOLO por los cóndilos del caso.

    python impreso_mini2.py <entrada.json> <carpeta_salida>      # escribe STL + informe.json

Tres piezas (la entrada la arma app/js/mini2.js; aquí no se repite la cinemática):
  superior  modelo superior + techo + tres bloques con pistas. Cada pista es el camino de un seguidor del carro en
            protrusiva, lateralidad derecha y lateralidad izquierda: el movimiento del eje bicondilar, sin dientes.
  carro     tres seguidores (esferas) que corren por esas pistas y dos rieles en arco centrados en el eje bicondilar.
  inferior  modelo inferior + una aleta con dos lengüetas que giran en los rieles: la apertura, sobre el eje real.

Mandíbula = carro(sD, sI) · giro(apertura). Si cambia la oclusión, el movimiento impreso no cambia.
Marco de trabajo: oclusal (x izquierda, y hacia la superior, z adelante; y = 0 en el plano oclusal), como impreso_mini.
PROTOTIPO DE DISEÑO: revisa choques y juego en la computadora; todavía no se ha impreso ni medido.
"""
import json, os, sys, time
import numpy as np, trimesh, manifold3d as mf
from impreso import NoSePuede, a_malla, capsula, macizo
from impreso_mini import prisma, cuerpo_mayor, herradura, sin_rebabas

CUELLO, RANURA, ALMA = 1.2, .2, 1.6    # radio del brazo del seguidor; holgura de su rendija; grosor del alma de la lengüeta
PISO, TAPA, BLOQUE = -1.6, .6, 1.3     # el tablero del carro va de PISO a TAPA; los bloques del superior empiezan en BLOQUE
RAMAS = ('protrusiva', 'lateral_d', 'lateral_i')


def bola(c, r, n=32):
    return mf.Manifold.sphere(r, n).translate(tuple(map(float, c)))


def cadena(puntos, r, n=32):
    """Barrido de una esfera por una línea de puntos."""
    b = [bola(p, r, n) for p in puntos]
    return b[0] if len(b) == 1 else mf.Manifold.batch_boolean([mf.Manifold.batch_hull([b[i], b[i + 1]]) for i in range(len(b) - 1)], mf.OpType.Add)


def franja(pares, r, n=24):
    """Barrido de un segmento (dos puntos por paso) por una serie de pasos."""
    b = [[bola(a, r, n), bola(c, r, n)] for a, c in pares]
    if len(b) == 1:
        return mf.Manifold.batch_hull(b[0])
    return mf.Manifold.batch_boolean([mf.Manifold.batch_hull(b[i] + b[i + 1]) for i in range(len(b) - 1)], mf.OpType.Add)


def giro(p, d, ang):
    return trimesh.transformations.rotation_matrix(ang, d, p)


def mover(m, M):
    return m.transform(np.asarray(M, float)[:3])


def aplicar(M, p):
    return (np.asarray(M)[:3, :3] @ np.asarray(p, float) + np.asarray(M)[:3, 3])


def construir(J, sal):
    t0 = time.time(); avisos = []; R, hol, W, H, zt = J['esfera'] / 2, J['holgura'], J['pared'], J['altura'], J['corte_z']; rt = J['riel'] / 2
    O = np.array(J['oclusal'], float).reshape(4, 4); iO = np.linalg.inv(O); G = np.array(J['malla'], float).reshape(*J['malla_n'], 4, 4); T = O @ G @ iO
    n = T.shape[0] - 1; paso = J['recorrido'] / n; nt = int(round(J['trabajo'] / paso)); abre, cierra = np.radians(J['abre']), np.radians(J['cierra'])
    pa, da = aplicar(O, [0, 0, 0]), O[:3, :3] @ np.array(J['eje']['d'], float); da /= np.linalg.norm(da)
    ramas = dict(protrusiva=[T[i, i] for i in range(n + 1)], lateral_d=[T[0, j] for j in range(nt + 1)], lateral_i=[T[i, 0] for i in range(nt + 1)])

    # ── modelos: herraduras cortadas justo detrás del último diente, como en el mini anterior
    leer = lambda f, M: trimesh.load(f, force='mesh').apply_transform(O @ np.array(M, float).reshape(4, 4)); x = J['x']
    es, ei = leer(J['superior'], J['M_sup']), leer(J['inferior'], J['M_inf']); arriba, abajo = np.array([0, 1., 0]), np.array([0, -1., 0])
    cs, ci = es.vertices[(es.vertices[:, 1] < 4) & (es.vertices[:, 2] > zt - 1)][:, [0, 2]], ei.vertices[(ei.vertices[:, 1] > -4) & (ei.vertices[:, 2] > zt - 1)][:, [0, 2]]
    ms, ts = macizo(es, arriba, que="el modelo superior"); mi, ti = macizo(ei, abajo, que="el modelo inferior"); tras = (0., 0., 1.); an = [(-x, zt), (x, zt)]
    ms, mi = herradura(ms.trim_by_plane(tras, zt), cs, an, J['margen']), herradura(mi.trim_by_plane(tras, zt), ci, an, J['margen']); Hs, Hi = min(H, ts), min(H, ti)
    ms, mi = cuerpo_mayor(sin_rebabas(ms.trim_by_plane((0., -1., 0.), -Hs), Hs, -1), 'superior', avisos), cuerpo_mayor(sin_rebabas(mi.trim_by_plane((0., 1., 0.), -Hi), -Hi, 1), 'inferior', avisos)
    if Hs < 9:
        raise NoSePuede("El escaneo superior es muy corto para las pistas: usa los cóndilos a tamaño real")

    # ── etapa 1: seguidores del carro y sus pistas en el superior
    xs = min(max(x - 3.5, 19), 24); F = [np.array([-xs, 0., zt - 11.]), np.array([xs, 0., zt - 11.]), np.array([0., 0., zt - 28.])]
    # altura: los seguidores bajan con la trayectoria. La torre de pistas crece lo necesario para que la pista quede cerrada por abajo en todo el camino.
    dy = np.array([aplicar(M, f)[1] - f[1] for f in F for r in RAMAS for M in ramas[r]]); baja_max, sube_max = float(-dy.min()), float(max(dy.max(), 0)); TECHO = 2.2
    Hr = max(Hs, BLOQUE + 1.5 + 2 * (R + 1.4 * hol) + baja_max + sube_max + TECHO)
    if Hr > 21:
        raise NoSePuede("La trayectoria baja demasiado para el mini: usa los cóndilos a tamaño real")
    yf = Hr - TECHO - 1.4 * hol - R - sube_max
    for f in F:
        f[1] = yf
    lugares = lambda f, r: [aplicar(M, f) for M in ramas[r]]; pistas, ranuras, bloques, carro = [], [], [], []
    # armado: el carro entra al final de la protrusiva, más allá del recorrido de trabajo, en dirección perpendicular a la pista
    Me = ramas['protrusiva'][-1]; tg = aplicar(Me, F[2]) - aplicar(ramas['protrusiva'][-2], F[2]); tg /= np.linalg.norm(tg); entra_dir = np.cross(da, tg); entra_dir *= -np.sign(entra_dir[1]) or 1.
    for k, f in enumerate(F):
        h = hol * (1.4 if k == 2 else 1)   # el tercero sólo impide cabecear: con algo más de holgura no traba a los otros dos
        todo = np.array([p for r in RAMAS for p in lugares(f, r)]); lado = np.array([-1. if k == 1 else 1., 0, 0])   # el brazo sale hacia el centro
        # Brazo horizontal: sale de la esfera por una rendija de 2.8 mm en la pared de la pista. El piso y el techo quedan enteros,
        # también donde las ramas se juntan; ahí la esfera queda entre dos superficies, que es el movimiento intermedio del caso.
        e = (todo - f) @ lado; Lb = float(e.max() - e.min()) + R + h + W + 2.4; punta = f + lado * Lb; poste = np.array([punta[0], TAPA - .6, punta[2]])   # el poste libra su bloque en todo el recorrido
        for r in RAMAS:
            pistas.append(cadena(lugares(f, r), R + h)); ranuras.append(franja([(aplicar(M, f), aplicar(M, punta)) for M in ramas[r]], CUELLO + RANURA))
        c, q = aplicar(Me, f), aplicar(Me, punta); largo = yf + 9
        pistas.append(capsula(c, c + entra_dir * largo, R + h + .3)); ranuras.append(franja([(c, q), (c + entra_dir * largo, q + entra_dir * largo)], CUELLO + RANURA))
        b = mf.Manifold.batch_hull([bola(p, R + h + W, 24) for p in todo]).trim_by_plane((0., 1., 0.), BLOQUE)
        lo, hi = todo.min(0) - (R + h + W - .8), todo.max(0) + (R + h + W - .8); bloques.append(b + prisma(lo[0], hi[0], max(todo[:, 1].min(), BLOQUE), Hr, lo[2], hi[2]))
        carro += [bola(f, R, 48), capsula(f, punta, CUELLO), capsula(punta, poste, 1.6)]
    techo = prisma(-(xs + 8), xs + 8, Hr - TECHO, Hr, F[2][2] - 9, zt + 1.5)
    if Hr > Hs + .05:   # el zócalo del modelo sube hasta el techo para que la pieza se imprima plana
        techo += mf.Manifold.extrude(ms.rotate((90, 0, 0)).slice(Hs - .3), Hr - Hs + .3).translate((0, 0, Hs - .3)).rotate((-90, 0, 0))
    huecos = mf.Manifold.batch_boolean(pistas + ranuras, mf.OpType.Add); guias = (techo + mf.Manifold.batch_boolean(bloques, mf.OpType.Add)) - huecos; superior = (ms - huecos) + guias

    # ── etapa 2: rieles en arco centrados en el eje bicondilar (carro) y lengüetas (inferior)
    Lt, ext = 7., 3.; C0 = lambda s: np.array([s * 7., -7.4, zt - 12.]); rho = float(np.linalg.norm(np.cross(C0(1) - pa, da))); pt = Lt / 2 / rho
    arco = lambda c, a0, a1: [aplicar(giro(pa, da, a), c) for a in np.linspace(a0, a1, max(3, int(np.ceil(abs(a1 - a0) * rho / .8)) + 1))]
    quillas, surcos, lenguas, almas = [], [], [], []
    for s in (-1, 1):
        c, d = C0(s), np.array([s * 1.9, -7.4, zt - 12.])   # centro de la lengüeta y raíz de su alma, junto a la aleta
        quillas.append(cadena(arco(c, -pt - cierra, pt + abre), rt + hol + W, 24)); surcos.append(cadena(arco(c, -pt - cierra, pt + abre + ext / rho), rt + hol, 24))
        surcos.append(franja(list(zip(arco(c, -pt - cierra, pt + abre + ext / rho), arco(d - [s * 2.5, 0, 0], -pt - cierra, pt + abre + ext / rho))), ALMA / 2 + .2))
        lenguas.append(cadena(arco(c, -pt, pt), rt, 32)); almas.append(franja(list(zip(arco(c, -pt, pt), arco(d, -pt, pt))), ALMA / 2))
    tablero = prisma(-(xs + 3), xs + 3, PISO, TAPA, F[2][2] - 5, zt - 6.5)
    carro = mf.Manifold.batch_boolean(carro + [tablero] + quillas, mf.OpType.Add) - mf.Manifold.batch_boolean(surcos, mf.OpType.Add)
    travesano = prisma(-(x + 3), x + 3, -Hi, -7.5, zt - 2.5, zt + 2.)
    if (travesano ^ mi).volume() < 20:
        raise NoSePuede("El modelo inferior no llega al corte posterior: no hay dónde unir la aleta")
    puntas = [p for s in (-1, 1) for p in arco(np.array([s * .8, -7.4, zt - 12.]), -pt, pt)]
    aleta = mf.Manifold.batch_hull([prisma(-2.4, 2.4, -Hi, -7.5, zt - 2.5, zt - 1.)] + [bola(p, 1.6, 24) for p in puntas])
    brazo = mf.Manifold.batch_boolean([travesano, aleta] + lenguas + almas, mf.OpType.Add); inferior = mi + brazo

    piezas = dict(superior=superior, carro=carro, inferior=inferior)
    for nom, q in piezas.items():
        partes = [k for k in q.decompose() if k.volume() > 1]
        if len(partes) != 1:
            avisos.append(f"La pieza {nom} no quedó en un solo cuerpo ({len(partes)})")
        piezas[nom] = max(q.decompose(), key=lambda k: k.volume())
    superior, carro, inferior = piezas['superior'], piezas['carro'], piezas['inferior']

    # ── choques: cada rama en su recorrido de trabajo, con la boca cerrada de más, en cierre y abierta
    choques, revisadas = [], 0; aperturas = (-cierra, 0., abre / 2, abre)
    for a in aperturas:   # inferior contra carro: no depende de dónde esté el carro
        v = (carro ^ mover(inferior, giro(pa, da, a))).volume(); revisadas += 1
        if v > .05:
            choques.append(dict(entre='carro e inferior', apertura=round(float(np.degrees(a)), 1), mm3=round(v, 2)))
    for r in RAMAS:
        for i, M in enumerate(ramas[r][:nt + 1]):
            v = (superior ^ mover(carro, M)).volume(); revisadas += 1
            if v > .05:
                choques.append(dict(entre='superior y carro', rama=r, mm=round(i * paso, 1), mm3=round(v, 2)))
            for a in aperturas:   # diente contra diente no cuenta: la apertura real la deciden los dientes
                K = M @ giro(pa, da, a); v = (guias ^ mover(inferior, K)).volume() + (ms ^ mover(brazo, K)).volume(); revisadas += 1
                if v > .05:
                    choques.append(dict(entre='superior e inferior', rama=r, mm=round(i * paso, 1), apertura=round(float(np.degrees(a)), 1), mm3=round(v, 2)))
    if choques:
        avisos.append("Las piezas rozan en alguna posición: revisa «choques»")

    # ── sujeción: cuánto se puede sacar cada pieza de su camino antes de tocar (juego). None = no toca: está suelta
    tr = lambda u: trimesh.transformations.translation_matrix(u); sujecion = {}; flojos = []
    def juego(nombre, fija, movil, M, hacer, tope, limite):
        peor = 0.
        for s in (-1, 1):
            toca = lambda q: (fija ^ mover(movil, hacer(s * q) @ M)).volume() > .003
            if not toca(tope):
                peor = None; break
            lo, hi = 0., tope
            for _ in range(7):
                m = (lo + hi) / 2; lo, hi = (lo, m) if toca(m) else (m, hi)
            peor = max(peor, hi)
        sujecion[nombre] = None if peor is None else round(float(peor), 2)
        if peor is None or peor > limite:
            flojos.append(nombre)
    for r in RAMAS:
        m = nt // 2 + 1; M = ramas[r][m]; tg = aplicar(ramas[r][m + 1], F[0]) - aplicar(ramas[r][m - 1], F[0]); tg /= np.linalg.norm(tg)
        u1 = np.array([0, 1., 0]) - tg * tg[1]; u1 /= np.linalg.norm(u1); u2 = np.cross(tg, u1); medio = (aplicar(M, F[0]) + aplicar(M, F[1])) / 2; atras = aplicar(M, F[2])
        juego(f'{r}: subir o bajar (mm)', superior, carro, M, lambda q: tr(u1 * q), 1.5, .5)
        juego(f'{r}: de lado (mm)', superior, carro, M, lambda q: tr(u2 * q), 1.5, .5)
        juego(f'{r}: cabecear (°)', superior, carro, M, lambda q: giro(medio, [1, 0, 0], np.radians(q)), 5., 1.5)
        juego(f'{r}: girar (°)', superior, carro, M, lambda q: giro(atras, [0, 1, 0], np.radians(q)), 5., 1.5)
    c1 = C0(1); rad = c1 - (pa + da * np.dot(c1 - pa, da)); rad /= np.linalg.norm(rad); G0 = giro(pa, da, abre / 2); rad = G0[:3, :3] @ rad
    juego('inferior en el riel: de lado (mm)', carro, inferior, G0, lambda q: tr(da * q), 1.5, .5)
    juego('inferior en el riel: separar del eje (mm)', carro, inferior, G0, lambda q: tr(rad * q), 1.5, .5)
    if flojos:
        avisos.append("Juego mayor al esperado en: " + "; ".join(flojos))
    # ── armado: el carro entra por abajo en protrusiva máxima y no se sale en el recorrido de trabajo
    entra = all((superior ^ mover(carro, tr(entra_dir * mm_) @ Me)).volume() < .05 for mm_ in (1, 2, 3, 4, 6, 8, 11, 14))
    Mt = ramas['protrusiva'][nt]; sale = (superior ^ mover(carro, tr(Mt[:3, :3] @ [0, -1., 0] * 1.5) @ Mt)).volume() < .05
    if not entra:
        avisos.append("El carro no entra por la posición de armado")
    if sale:
        avisos.append("El carro se puede salir dentro del recorrido de trabajo")
    separa = None   # la inferior se suelta del carro abriendo de más, por el extremo abierto de los rieles
    for g in np.arange(J['abre'] + 1, J['abre'] + 22, 1.):
        if (carro ^ mover(inferior, giro(pa, da, np.radians(g)))).volume() > .05:
            break
        if (mf.Manifold.batch_boolean(quillas, mf.OpType.Add) ^ mover(mf.Manifold.batch_boolean(lenguas, mf.OpType.Add), giro(pa, da, np.radians(g)))).volume() < 1e-6:
            separa = float(g); break
    if separa is None:
        avisos.append("La pieza inferior no se puede soltar del carro abriendo de más")

    # ── ¿sigue al cóndilo? Posición de cada cóndilo que impone el carro en el extremo de cada rama (marco oclusal, mm)
    cond = dict(d=pa - da * J['parametros']['dic'] / 2, i=pa + da * J['parametros']['dic'] / 2)
    sigue = {r: {l: [round(float(v), 3) for v in aplicar(ramas[r][nt], c) - c] for l, c in cond.items()} for r in RAMAS}
    inc = aplicar(O, J['incisal']); abre_mm = float(np.linalg.norm(aplicar(giro(pa, da, abre), inc) - inc))

    # ── piezas: en el marco del articulador para el visor y acostadas para la charola
    os.makedirs(sal, exist_ok=True); arch = {}; ch = []; desp = 0.
    cara = dict(superior=np.array([[1., 0, 0, 0], [0, 0, 1, 0], [0, -1, 0, Hr], [0, 0, 0, 1]]), carro=np.array([[1., 0, 0, 0], [0, 0, 1, 0], [0, -1, 0, TAPA], [0, 0, 0, 1]]), inferior=np.array([[1., 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, Hi], [0, 0, 0, 1]]))
    for nom, q in piezas.items():
        m = a_malla(q); f = m.copy().apply_transform(cara[nom]); f.apply_translation([-f.bounds.mean(0)[0], desp - f.bounds[0][1], -f.bounds[0][2]]); desp = f.bounds[1][1] + 4; f.export(os.path.join(sal, nom + '_impresion.stl')); ch.append(f)
        arch[nom] = dict(estanco=bool(m.is_watertight), caras=len(m.faces), medidas=[round(float(v), 1) for v in np.ptp(m.vertices, axis=0)], ml=round(float(q.volume()) / 1000, 1)); m.apply_transform(iO).export(os.path.join(sal, nom + '.stl'))
        if not m.is_watertight:
            avisos.append(f"La pieza {nom} no quedó cerrada")
    trimesh.util.concatenate(ch).export(os.path.join(sal, 'charola.stl')); todo = np.vstack([a_malla(q).vertices for q in piezas.values()])
    I = dict(estado='listo', tipo='mini2', seguidor=J['esfera'], riel=J['riel'], holgura=hol, altura=[round(Hr, 1), round(Hi, 1)], baja_el_seguidor=round(baja_max, 2), piezas=arch, armado=[round(float(v), 1) for v in np.ptp(todo, axis=0)],
             ml=round(sum(a['ml'] for a in arch.values()), 1), recorrido=J['trabajo'], entrada=J['entrada'], apertura=dict(grados=J['abre'], incisal_mm=round(abre_mm, 1), cierra_de_mas=J['cierra']), radio_riel=round(rho, 1),
             ramas=list(RAMAS), condilos_al_final=sigue, eje=dict(p=[round(float(v), 2) for v in pa], d=[round(float(v), 4) for v in da]), seguidores=[[round(float(v), 2) for v in f] for f in F],
             centro_lengueta=[round(float(v), 2) for v in C0(1)], revisadas=revisadas, choques=choques, sujecion=sujecion, se_arma_por_abajo=bool(entra), se_suelta_a_grados=separa, abre_hacia_abajo=bool(aplicar(giro(pa, da, abre), inc)[1] < inc[1]), usa_dientes=False, avisos=avisos, segundos=round(time.time() - t0, 1))
    json.dump(I, open(os.path.join(sal, 'informe.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1); return I


if __name__ == '__main__':
    try:
        print(json.dumps(construir(json.load(open(sys.argv[1], encoding='utf-8')), sys.argv[2]), ensure_ascii=False))
    except NoSePuede as e:
        print(json.dumps(dict(estado='error', error=str(e)), ensure_ascii=False))
