# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Prueba del Mini por trayectorias con varias configuraciones de cóndilo y arcadas sintéticas (sin pacientes).

    python pruebas/impreso_trayectorias_prueba.py [carpeta_salida]

Por caso: se trazan las trayectorias (app/js/trayectorias.js), se genera el Mini desde ellas (impreso_trayectorias.py) y se
simula la esfera en el superior impreso. Falla (código 1) si algún caso no genera, choca, no se puede quitar levantando,
tiene una pieza abierta o no cumple la meta (< 0.1 mm y < 0.5° por trayectoria y por lado).
"""
import json, os, subprocess, sys, tempfile
AQUI = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
B = 'file:///' + AQUI.replace('\\', '/') + '/app/js/'
CASOS = dict(promedio={}, empinado=dict(sci_d=55, sci_i=55), plano=dict(sci_d=10, sci_i=10),
             bennett=dict(bennett_d=25, bennett_i=25, iss_d=1, iss_i=1), desigual=dict(sci_d=45, sci_i=25),
             estrecho=dict(_ancho=70))
JS = """import fs from 'fs';
const B = %r, d = process.argv[2], C = %s;
const { arcadas } = await import(B + 'sintetico.js'), { aSTL } = await import(B + 'mallas.js'), { paramsDef, montajePromedio } = await import(B + 'motor.js'),
  { trazarTrayectorias, datosMiniTrayectorias } = await import(B + 'trayectorias.js'), { apl, aplDir } = await import(B + 'mat.js'), { leerArcadas } = await import(B + 'arcada.js');
const A = arcadas(), arc = leerArcadas(A.sup, A.inf);
for (const [k, o] of Object.entries(C)) { const P = paramsDef(); for (const q in o) if (q[0] !== '_') P[q].valor = o[q];
  const M = montajePromedio(arc.puntos, arc.n, P); fs.writeFileSync(`${d}/sup_${k}.stl`, Buffer.from(aSTL(A.sup, M))); fs.writeFileSync(`${d}/inf_${k}.stl`, Buffer.from(aSTL(A.inf, M)));
  const T = trazarTrayectorias(P), I = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
  fs.writeFileSync(`${d}/${k}.json`, JSON.stringify({ ...datosMiniTrayectorias(T, { M: I, Minf: I, normal: aplDir(M, arc.n), incisal: apl(M, arc.puntos.incisal), opciones: o._ancho ? { ancho: o._ancho } : {} }),
    superior: `${d}/sup_${k}.stl`, inferior: `${d}/inf_${k}.stl` })); }
""" % (B, json.dumps(CASOS))


def main():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    fallas = []; solo = [c for c in sys.argv[2:]] or list(CASOS)
    with tempfile.TemporaryDirectory() as temporal:
        d = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] != '-' else temporal).replace('\\', '/')
        os.makedirs(d, exist_ok=True)
        with open(temporal + '/datos.mjs', 'w', encoding='utf-8') as f:
            f.write(JS)
        subprocess.run(['node', temporal + '/datos.mjs', d], check=True)
        for caso in solo:
            r = subprocess.run([sys.executable, AQUI + '/impreso_trayectorias.py', f'{d}/{caso}.json', f'{d}/{caso}'],
                               capture_output=True, text=True, encoding='utf-8', errors='replace', env={**os.environ, 'PYTHONIOENCODING': 'utf-8'}, timeout=900)
            try:
                I = json.loads(r.stdout.strip().splitlines()[-1])
            except Exception:
                print(f'{caso:<9} ERROR\n' + (r.stderr or r.stdout)[-1500:]); fallas.append(caso); continue
            if I.get('estado') != 'listo':
                print(f'{caso:<9} {I}'); fallas.append(caso); continue
            V = I['verificacion']; abiertas = [k for k, v in I['piezas'].items() if not v['estanco']]
            print(f"{caso:<9} ancho {I['ancho']} · {I['ml']} ml · armado {I['armado']} mm · choques {len(I['choques'])} de {I['revisadas']} · se quita {I['se_quita_levantando']} · "
                  f"peor {V['peor']['mm']} mm / {V['peor']['grados']}° · incisal {max(x['incisal_max_mm'] for x in V['incisal_contra_motor'].values())} mm · {I['segundos']} s")
            for t in V['trayectorias']:
                print(f"           {t['lado']} {t['curva']:<13} {t['error_max_mm']:.4f} mm  {t['error_angulo_grados']:.3f}°  (incl. {t['inclinacion_trazada']}→{t['inclinacion_impresa']}, Bennett {t['bennett_trazado']}→{t['bennett_impreso']}, juego sin empuje {t['juego_sin_empuje_mm']} mm)")
            for c in I['choques'][:3]:
                print('           choque', c)
            for a in I['avisos']:
                print('           aviso', a)
            if I['choques'] or abiertas or I['avisos'] or not V['cumple'] or not I['se_quita_levantando']:
                fallas.append(caso)
    print(f'\n{len(solo) - len(fallas)}/{len(solo)} casos limpios' + (' · fallan: ' + ', '.join(fallas) if fallas else ''))
    sys.exit(1 if fallas else 0)


if __name__ == '__main__':
    main()
