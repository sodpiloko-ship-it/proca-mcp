# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Prueba del mini de dos etapas con cinco configuraciones de cóndilo y arcadas sintéticas (sin pacientes).

    python pruebas/impreso_mini2_prueba.py [carpeta_salida]

Imprime, por caso: piezas cerradas, choques, juego de cada unión y avisos. Con carpeta, deja ahí los STL.
Falla (código 1) si algún caso no genera, choca, tiene una pieza abierta o trae avisos.
"""
import json, os, subprocess, sys, tempfile
AQUI = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
B = 'file:///' + AQUI.replace('\\', '/') + '/app/js/'
CASOS = dict(promedio={}, empinado=dict(sci_d=55, sci_i=55), plano=dict(sci_d=10, sci_i=10),
             bennett=dict(bennett_d=25, bennett_i=25, iss_d=1), desigual=dict(sci_d=45, sci_i=25))
JS = """import fs from 'fs';
const B = %r, d = process.argv[2], C = %s;
const { arcadas } = await import(B + 'sintetico.js'), { aSTL } = await import(B + 'mallas.js'), { paramsDef } = await import(B + 'motor.js'),
  { datosMini2 } = await import(B + 'mini2.js'), { I4 } = await import(B + 'mat.js'), { leerArcadas } = await import(B + 'arcada.js');
const A = arcadas(); fs.writeFileSync(d + '/superior.stl', Buffer.from(aSTL(A.sup, I4()))); fs.writeFileSync(d + '/inferior.stl', Buffer.from(aSTL(A.inf, I4())));
const arc = leerArcadas(A.sup, A.inf), plano = { p: arc.plano.p, n: arc.n };
for (const [k, o] of Object.entries(C)) { const P = paramsDef(); for (const q in o) P[q].valor = o[q];
  fs.writeFileSync(`${d}/${k}.json`, JSON.stringify({ ...datosMini2(P, { M: I4(), Minf: I4(), plano, incisal: arc.puntos.incisal, molares: [arc.puntos.molar_d, arc.puntos.molar_i] }), superior: d + '/superior.stl', inferior: d + '/inferior.stl' })); }
""" % (B, json.dumps(CASOS))


def main():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    fallas = []
    with tempfile.TemporaryDirectory() as temporal:
        d = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else temporal).replace('\\', '/')
        os.makedirs(d, exist_ok=True)
        with open(temporal + '/datos.mjs', 'w', encoding='utf-8') as f:
            f.write(JS)
        subprocess.run(['node', temporal + '/datos.mjs', d], check=True)
        for caso in CASOS:
            r = subprocess.run([sys.executable, AQUI + '/impreso_mini2.py', f'{d}/{caso}.json', f'{d}/{caso}'],
                               capture_output=True, text=True, encoding='utf-8', errors='replace', env={**os.environ, 'PYTHONIOENCODING': 'utf-8'}, timeout=300)
            try:
                I = json.loads(r.stdout.strip().splitlines()[-1])
            except Exception:
                print(f'{caso:<9} ERROR\n' + (r.stderr or r.stdout)[-1500:]); fallas.append(caso); continue
            if I.get('estado') != 'listo':
                print(f'{caso:<9} {I}'); fallas.append(caso); continue
            s = I['sujecion']
            mm = max((v for k, v in s.items() if 'mm' in k and v is not None), default=None)
            gr = max((v for k, v in s.items() if '°' in k and v is not None), default=None)
            abiertas = [k for k, v in I['piezas'].items() if not v['estanco']]
            print(f"{caso:<9} {I['ml']} ml · armado {I['armado']} mm · choques {len(I['choques'])} de {I['revisadas']} · juego {mm} mm / {gr}° · "
                  f"sueltos {[k for k, v in s.items() if v is None]} · abiertas {abiertas} · entra {I['se_arma_por_abajo']} · suelta {I['se_suelta_a_grados']}°")
            for c in I['choques'][:3]:
                print('           choque', c)
            for a in I['avisos']:
                print('           aviso', a)
            if I['choques'] or abiertas or I['avisos']:
                fallas.append(caso)
    print(f'\n{len(CASOS) - len(fallas)}/{len(CASOS)} casos limpios' + (' · fallan: ' + ', '.join(fallas) if fallas else ''))
    sys.exit(1 if fallas else 0)


if __name__ == '__main__':
    main()
