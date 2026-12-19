// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { spline, longitud, remuestrear, distanciaAPolilinea, segmentoMasCercano } from '../app/js/margen.js';
import { invSimilitud } from '../app/js/piezas.js';
import { v, mul, tras, rotEje, I4 } from '../app/js/mat.js';

const circulo=Array.from({length:12},(_,i)=>[5*Math.cos(i*Math.PI/6),5*Math.sin(i*Math.PI/6),0]);
test('La spline interpola los controles abiertos y cerrados y conserva la longitud circular',()=>{
  for (const c of [true,false]) {
    const poli=spline(circulo,c);
    for (const p of circulo) assert.ok(poli.some(q=>v.dist(p,q)<1e-6));
    if (c) assert.ok(Math.abs(longitud(poli,c)/31.4-1)<.01);
    else assert.deepEqual(poli.at(-1),circulo.at(-1));
  }
});
test('360 muestras uniformes sin duplicar el cierre',()=>{
  const poli=spline(circulo,true), q=remuestrear(poli,360,true);
  assert.equal(q.length,360);
  q.forEach((p,i)=>assert.ok(Math.abs(v.dist(p,q[(i+1)%360])*360/longitud(poli,true)-1)<.02));
});
test('Inserción sobre el cierre, extremos abiertos y segmentos nulos',()=>{
  const p=[[0,0,0],[2,0,0],[2,2,0]], q=[1,1,0];
  assert.equal(segmentoMasCercano(q,p,true).indice,2);
  assert.equal(distanciaAPolilinea(q,p,false),1);
  assert.deepEqual(remuestrear([p[0],...p],3,false),p);
  assert.equal(remuestrear([q],360,false).length,360);
});
test('Inversa de similitud con escala, giro y traslación',()=>{
  const R=rotEje(v.uni([1,-2,3]),.8);
  const A=mul(tras([4,5,6]),R.map((x,i)=>i<12 ? x*1.37 : x));
  mul(invSimilitud(A),A).forEach((x,i)=>assert.ok(Math.abs(x-I4()[i])<1e-9));
});
