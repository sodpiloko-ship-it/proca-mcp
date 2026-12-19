# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Prueba del articulador impreso con varios casos extremos.   python pruebas/impreso_prueba.py"""
import json, math, os, subprocess, sys, tempfile
A = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); B = 'file:///' + A.replace('\\', '/') + '/app/js/'
JS = """import fs from 'fs'; const B=%r, d=process.argv[2]; const {arcadas}=await import(B+'sintetico.js'),{aSTL}=await import(B+'mallas.js'),{paramsDef,pose}=await import(B+'motor.js'),{datosImpreso,datosMini}=await import(B+'impreso.js'),{I4}=await import(B+'mat.js'),{leerArcadas}=await import(B+'arcada.js'),{Oclusion}=await import(B+'oclusion.js');
const A=arcadas(); fs.writeFileSync(d+'/superior.stl',Buffer.from(aSTL(A.sup,I4()))); fs.writeFileSync(d+'/inferior.stl',Buffer.from(aSTL(A.inf,I4())));
const C={promedio:{},empinado:{sci_d:60,sci_i:55},plano:{sci_d:5,sci_i:5},bennett:{bennett_d:25,bennett_i:25,iss_d:1},angosto:{dic:92},curva:{curva:1}};
for(const [k,o] of Object.entries(C)){ const P=paramsDef(); for(const q in o) if(q!=='curva') P[q].valor=o[q]; if(o.curva) P.curva_d=P.curva_i={valor:[[0,0],[2,-1.8],[4,-3.4],[6,-4.4],[8,-4.8],[10,-4.9]]}; const poses=[]; for(const s of [0,3,6]) for(const [a,b] of [[1,1],[0,1],[1,0]]) poses.push({n:'Excursion',M:pose(P,a*s,b*s,-.04)}); for(const t of [.1,.25,.4]) poses.push({n:'Apertura',M:pose(P,t*14,t*14,-t)});
 fs.writeFileSync(`${d}/${k}.json`,JSON.stringify({...datosImpreso(P,{M:I4(),Minf:I4(),normal:[0,Math.cos(.1396),Math.sin(.1396)],poses}),superior:d+'/superior.stl',inferior:d+'/inferior.stl'})); const arc=leerArcadas(A.sup,A.inf),plano={p:arc.plano.p,n:arc.n},oc=new Oclusion({sup:A.sup,inf:A.inf,plano}); fs.writeFileSync(`${d}/mini_${k}.json`,JSON.stringify({...datosMini(P,{M:I4(),Minf:I4(),plano,incisal:arc.puntos.incisal,molares:[arc.puntos.molar_d,arc.puntos.molar_i],resolver:(a,b)=>oc.resolver(P,a,b,0,arc.puntos.incisal).M}),superior:d+'/superior.stl',inferior:d+'/inferior.stl'})); } console.log(Object.keys(C).flatMap(k=>[k,'mini_'+k]).join());""" % B
with tempfile.TemporaryDirectory() as d:
    d = d.replace('\\', '/'); open(d + '/a.mjs', 'w', encoding='utf-8').write(JS); casos = subprocess.run(['node', d + '/a.mjs', d], capture_output=True, text=True, check=True).stdout.strip().split(','); mal = 0
    for c in casos:
        r = json.loads(subprocess.run([sys.executable, A + '/impreso.py', f'{d}/{c}.json', f'{d}/{c}'], capture_output=True, text=True, encoding='utf-8').stdout.strip().splitlines()[-1])
        if r['estado'] != 'listo':
            print(c, 'ERROR', r['error']); mal += 1; continue
        if c.startswith('mini_'):
            ok = all(p['estanco'] and p['apoyo_mm2'] > 300 for p in r['piezas'].values()) and not r['choques'] and r['guia_error']['medio'] < .1 and r['desviacion_dientes'] < .35 and (r['desviacion_dientes'] <= .2 or any('se desvía' in a for a in r['avisos'])); mal += not ok
            print('ok ' if ok else 'MAL', c, r['charola'], r['ml'], 'ml', r['guia_error'], 'dientes', r['desviacion_dientes'], r['avisos'], r['choques'][:2]); continue
        g = r['guias']; ok = all(p['estanco'] for p in r['piezas'].values()) and all(abs(x['angulo_caso'] - x['angulo_impreso']) < 1 and x['juego_min'] > r['holgura'] - .04 and x['error_trayectoria'] < r['holgura'] * (1 / math.cos(math.radians(x['angulo_caso'])) - 1) + .05 for x in g.values()) and not r['choques']; mal += not ok
        print('ok ' if ok else 'MAL', c, 'esfera', r['esfera'], [(x['angulo_caso'], x['angulo_impreso'], x['juego_min'], x['error_trayectoria']) for x in g.values()], r['avisos'], r['choques'])
    sys.exit(bool(mal))
