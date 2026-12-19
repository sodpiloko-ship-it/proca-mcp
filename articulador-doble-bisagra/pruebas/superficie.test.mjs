// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { v, apl, mul, tras, rotEje, I4 } from '../app/js/mat.js';
import { matrizPieza, POSE0, marcoPieza } from '../app/js/piezas.js';
import { segmentoMasCercano } from '../app/js/margen.js';
import { indiceTriangulos, puntoMasCercano, proyectarCurva, icpRigido } from '../app/js/superficie.js';
import { nuevaBase, ajustarAltura, asentar } from '../app/js/dientes-asentar.js';

const centro=[0,0,0], marco=marcoPieza(I4());
const plano=indiceTriangulos({pos:[-5,-5,0,5,-5,0,5,5,0,-5,5,0],idx:[0,1,2,0,2,3]},{centro,radio:8});
test('Proyección interior, borde, normal y radio de búsqueda',()=>{
  const q=puntoMasCercano(plano,[2.1,-.5,.7],1);
  assert.ok(v.dist(q.p,[2.1,-.5,0])<1e-6);
  assert.deepEqual(q.normal,[0,0,1]);
  assert.deepEqual(puntoMasCercano(plano,[5.3,2,0],1).p,[5,2,0]);
  assert.equal(puntoMasCercano(plano,[1,1,2],1),null);
  const r=proyectarCurva(plano,[[0,0,1],[0,0,3]]);
  assert.deepEqual(r.poli,[centro,[0,0,3]]);
  assert.equal(r.media,.5);
});

function elipsoide(n) {
  const puntos=[], idx=[];
  for (let i=0;i<=n;i++) for (let j=0;j<2*n;j++) {
    const a=i*Math.PI/n, b=j*Math.PI/n;
    const x=Math.sin(a)*Math.cos(b), y=Math.sin(a)*Math.sin(b), z=Math.cos(a);
    const bulto=Math.exp(-12*((x-.8)**2+(y-.48)**2+(z-.36)**2));
    puntos.push([5*x+bulto,3*y,4*z]);
    const k=i*2*n+j, l=i*2*n+(j+1)%(2*n);
    if (i<n) idx.push(k,k+2*n,l,l,k+2*n,l+2*n);
  }
  return {puntos,indice:indiceTriangulos({pos:puntos.flat(),idx},{centro,radio:8})};
}
const {puntos,indice}=elipsoide(24);
const cercano=(p,u)=>puntoMasCercano(indice,p,u);
test('Curva proyectada sobre el elipsoide con bulto',()=>{
  const r=proyectarCurva(indice,puntos.slice(576,624).map(p=>v.esc(p,1.06)));
  assert.ok(r.max>0);
  for (const p of r.poli) assert.ok(cercano(p,.01)?.d<.01);
});
const T=mul(tras([1.5,0,0]),rotEje([1,2,3],Math.PI/30));
const r=icpRigido({puntos:puntos.map(p=>apl(T,p)), cercano});
test('ICP punto a plano recupera 1.5 mm y 6 grados',()=>{
  assert.ok(r.rms<.05 && r.usados>.9,JSON.stringify(r));
  assert.ok(Math.abs(r.giro_grados-6)<.1 && Math.abs(r.traslacion_mm-1.5)<.02);
  for (const p of puntos) assert.ok(v.dist(apl(r.M,apl(T,p)),p)<.05);
});
test('La matriz conserva distancias y orientación',()=>{
  const a=puntos[50], b=puntos[632], M=r.M;
  assert.ok(Math.abs(v.dist(apl(M,a),apl(M,b))-v.dist(a,b))<1e-9);
  assert.ok(Math.abs(v.dot(M,v.cruz(M.slice(4),M.slice(8)))-1)<1e-9);
});
const anillo=Array.from({length:120},(_,i)=>[4*Math.cos(i*Math.PI/60),3*Math.sin(i*Math.PI/60),0]);
test('ICP punto a punto alinea un anillo desplazado 1 mm',()=>{
  const r=icpRigido({puntos:anillo.map(p=>v.sum(p,[1,0,0])),cercano:p=>segmentoMasCercano(p,anillo,true)});
  assert.ok(r.rms<.05 && r.usados>.9);
});
const pieza={base:[1.05,0,0,0,0,1.05,0,0,0,0,1.05,0,0,0,0,1],pose:{...POSE0,m:.7,torque:12,giro:-9}};
test('Asentar absorbe la pose en la base y conserva la escala',()=>{
  const q=nuevaBase(pieza,marco,T);
  assert.deepEqual(q.pose,POSE0);
  const A=matrizPieza(q.base,marco,q.pose), B=matrizPieza(pieza.base,marco,pieza.pose);
  for (const p of anillo) assert.ok(v.dist(apl(A,p),apl(T,apl(B,p)))<1e-9);
});
test('Altura compensa la escala, respeta límites y rechaza lecturas ausentes',()=>{
  const q=ajustarAltura(pieza,marco,.1,1.15,o=>1.15-o*1.05);
  assert.ok(Math.abs(q.pose.o-1)<1e-8);
  assert.equal(q.pose.torque,12);
  assert.equal(ajustarAltura(pieza,marco,0,8,()=>2).pose.o,5);
  assert.throws(()=>ajustarAltura(pieza,marco,0,9,()=>assert.fail()),/Sin lectura/);
  assert.throws(()=>ajustarAltura(pieza,marco,0,1,()=>9),/Sin lectura/);
  let vueltas=0;
  ajustarAltura(pieza,marco,0,.3,()=>{ vueltas++; return .3; });
  assert.equal(vueltas,12);
  // Pendiente mayor que 1 y con quiebre (lo medido en el caso Figshare 265): debe acotar y llegar.
  const quiebre=o=>o>-.55 ? -.03-1.5*(o+.55) : -.03-1.9*(o+.55);
  const z=ajustarAltura({...pieza,pose:{...POSE0}},marco,.05,quiebre(0),quiebre);
  assert.ok(z.asentado.rms<=.02,'rms '+z.asentado.rms);
  // Contacto en una vertiente: la separación cambia sólo 0.4 mm por cada mm de altura. Debe llegar igual.
  let medidas=0;
  const s=ajustarAltura({...pieza,pose:{...POSE0}},marco,.1,.9,o=>{ medidas++; return .9-.4*1.05*o; });
  assert.ok(!/No se alcanzó/.test(s.lecturaAsentado) && s.asentado.rms<=.02);
  assert.ok(medidas<=4);
});
test('El margen informa el desajuste de tamaño sin alterar la malla',()=>{
  const pos=anillo.flat(), copia=pos.slice();
  const q=asentar({...pieza,pose:POSE0},marco,pos,null,anillo);
  assert.deepEqual(pos,copia);
  assert.ok(q.asentado.rms>.1);
  assert.match(q.lecturaAsentado,/máx./);
  assert.throws(()=>asentar(pieza,marco,puntos.flat(),{pos:[],idx:[]},null),/Usa el margen/);
});
