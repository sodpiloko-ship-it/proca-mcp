# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Genera, exporta y verifica restauraciones de un caso, sin rutas fijas.

  python correr.py <carpeta_del_caso> 35 36 [--alto 0.75] [--dz auto] [--config diseno_caso.auto.json] [--salida salida-auto]

La carpeta del caso lleva entrada/ (lower_r.npz, upper.npz, X.npy, mar2.npz, diseno_caso.json).
Escribe en <caso>/<salida>/ (por defecto salida/): corona_<fdi>.stl, o<fdi>.npz, superior_en_marco_inferior.stl, informe_<fdi>.json, generacion.log.
Los dientes se generan en el orden dado (un diente puede usar la corona ya generada de su vecino).
Imprime UN json con el resumen de cada corona. Mira siempre el render antes de entregar.
"""
import argparse, json, os, sys, time

ap = argparse.ArgumentParser()
ap.add_argument('caso')
ap.add_argument('fdi', nargs='+', type=int)
ap.add_argument('--alto', type=float, default=None)
ap.add_argument('--dz', default=None)
ap.add_argument('--config', default='diseno_caso.json', help="archivo de entrada/ con los datos por diente: diseno_caso.json (a mano) o diseno_caso.auto.json (medir.py)")
ap.add_argument('--salida', default='salida')
a = ap.parse_args()
caso = os.path.abspath(a.caso)
os.environ['PROCA_ENTRADA'] = os.path.join(caso, 'entrada')
os.environ['PROCA_SALIDA'] = os.path.join(caso, a.salida)
os.environ['PROCA_CONFIG'] = a.config
os.makedirs(os.environ['PROCA_SALIDA'], exist_ok=True)
AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [AQUI, os.path.join(AQUI, '..')]

real = sys.stdout
log = open(os.path.join(os.environ['PROCA_SALIDA'], 'generacion.log'), 'w', encoding='utf8', buffering=1)
sys.stdout = log
resumen = {}
try:
    import trimesh
    import comp, exp          # importar lee el caso (arcadas, margenes, kit); tarda unos segundos
    import validador
    sal = comp.SAL
    trimesh.Trimesh(comp.VU, comp.FU, process=False).export(sal + 'superior_en_marco_inferior.stl')
    hechas = []
    for f in a.fdi:
        t0 = time.time()
        cfg = comp.CFG['dientes'][str(f)]
        comp.generar(f, a.alto, a.dz if a.dz is not None else cfg.get('dz', 'auto'))
        m, c = exp.solido(f)
        stl = sal + f'corona_{f}.stl'
        m.export(stl)
        marg = validador._leer_margen(comp.ENT + f'mar2.npz:{f}')
        limpieza = None
        pk = validador.picos(m, marg)
        if pk['picos']:       # espolones: se mueven a la media de sus vecinos (solo ellos) y se guarda de nuevo
            limpieza = dict(antes=pk['picos'], salto_antes_mm=pk['peor'][0]['salto_mm'], **validador.limpiar_picos(m, marg))
            m.export(stl)
        rep = validador.validar(stl, antagonista=sal + 'superior_en_marco_inferior.stl', vecinos=[h for h in hechas],
                                eje=c.B[2].tolist(), margen=comp.ENT + f'mar2.npz:{f}', con_fresado=True)
        rep['limpieza_de_picos'] = limpieza
        json.dump(rep, open(sal + f'informe_{f}.json', 'w', encoding='utf8'), indent=1, ensure_ascii=False)
        hechas.append(stl)
        e = rep['espesor']
        resumen[str(f)] = dict(stl=stl, veredicto=rep['veredicto'], hermetico=rep['solido']['hermetico'],
                               espesor_min={z: (e[z]['minimo_mm'] if e.get(z) else None) for z in ('oclusal', 'axial', 'transicion', 'cervical')},
                               contactos=rep['contactos'], picos=rep['picos']['picos'], astillas=rep['pliegues']['pliegues'],
                               fresado_inalcanzable_mm3=(rep.get('fresado') or {}).get('volumen_inalcanzable_mm3'),
                               limpieza_de_picos=limpieza, segundos=round(time.time() - t0, 1), informe=sal + f'informe_{f}.json')
except Exception as ex:
    import traceback
    traceback.print_exc(file=log)
    resumen['error'] = f'{type(ex).__name__}: {ex} (ver generacion.log)'
finally:
    sys.stdout = real
    log.close()
sys.stdout.buffer.write((json.dumps(resumen, ensure_ascii=False, indent=1) + '\n').encode('utf8'))
sys.exit(1 if 'error' in resumen else 0)
