// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { v } from '../app/js/mat.js';
import { prepararEsculpido, trazo, aplicarMuestra, iniciarGesto, cambioGesto, cambioMaximo, pesosCervicales, LIMITE_FORMA } from '../app/js/esculpido.js';

// Octaedro soldado, subdividido y proyectado a radio 2.
function esfera(pico=0) {
  const p=[[0,0,2],[0,0,-2],[2,0,0],[0,2,0],[-2,0,0],[0,-2,0]];
  let caras=[];
  for (let i=0; i<4; i++) {
    const a=i+2,b=(i+1)%4+2;
    caras.push([0,a,b],[1,b,a]);
  }
  for (let k=0; k<4; k++) {
    const cache=new Map();
    function medio(a,b) {
      const key=Math.min(a,b)+':'+Math.max(a,b);
      if (!cache.has(key)) cache.set(key,p.push(v.esc(v.uni(v.medio(p[a],p[b])),2))-1);
      return cache.get(key);
    }
    caras=caras.flatMap(([a,b,c])=>{
      const x=medio(a,b),y=medio(b,c),z=medio(c,a);
      return [[a,x,z],[b,y,x],[c,z,y],[x,y,z]];
    });
  }
  p[0][2]+=pico;
  return prepararEsculpido({pos:Float32Array.from(p.flat()),idx:Uint32Array.from(caras.flat())});
}
const opciones={centro:[0,0,2],radio:1.2,fuerza:.1,modo:'agregar'};
const punto=(a,i)=>a.subarray(i*3,i*3+3);
test('Agregar respeta radio, dirección y fuerza. Deshacer restaura cada bit',()=>{
  const ctx=esfera(), {pos,pos0}=ctx, c=trazo(ctx,opciones);
  assert.ok(c.ids.length>1);
  assert.ok(c.ids instanceof Uint32Array && c.antes instanceof Float32Array && c.despues instanceof Float32Array);
  c.ids.forEach((i,j)=>{
    const a=punto(pos0,i), b=punto(pos,i);
    assert.ok(v.dist(a,opciones.centro)<opciones.radio);
    assert.ok(v.norma(b)>v.norma(a));
    assert.ok(v.dist(a,b)<=.100001);
    assert.deepEqual(b,punto(c.despues,j));
    pos.set(punto(c.antes,j),3*i);
  });
  assert.deepEqual(pos,pos0);
});
test('Quitar y surco entran, con surco más estrecho',()=>{
  const n=trazo(esfera(),opciones).ids.length;
  for (const modo of ['quitar','surco']) {
    const c=trazo(esfera(),{...opciones,modo});
    assert.ok(c.ids.length>0);
    if (modo==='surco') assert.ok(c.ids.length<n);
    c.ids.forEach((_,i)=>assert.ok(v.norma(punto(c.despues,i))<v.norma(punto(c.antes,i))));
  }
});
test('Peso cero protege en los cuatro modos',()=>{
  for (const modo of ['agregar','quitar','suavizar','surco']) {
    const ctx=esfera(.2), peso=new Float32Array(ctx.vecinos.length).fill(1);
    peso[0]=0;
    trazo(ctx,{...opciones,modo,peso});
    assert.deepEqual(punto(ctx.pos,0),punto(ctx.pos0,0));
  }
});
test('Suavizado compensado reduce el pico y conserva el radio medio',()=>{
  const ctx=esfera(.3);
  const error=()=>Math.abs(ctx.pos[2]-ctx.vecinos[0].reduce((s,i)=>s+ctx.pos[3*i+2],0)/ctx.vecinos[0].length);
  const antes=error();
  trazo(ctx,{...opciones,modo:'suavizar'});
  assert.ok(error()<antes);
  const lisa=esfera();
  trazo(lisa,{...opciones,centro:[0,0,2],radio:50,modo:'suavizar'});
  assert.ok(lisa.vecinos.reduce((s,_,i)=>s+v.norma(punto(lisa.pos,i)),0)/lisa.vecinos.length>1.98);
});
test('Tope, holgura y límite acumulado respecto al kit',()=>{
  const ctx=esfera(), sep=new Float32Array(ctx.vecinos.length).fill(.08);
  trazo(ctx,{...opciones,tope:{sep,holgura:.05}});
  assert.ok(Math.abs(ctx.pos[2]-2.03)<1e-6);
  assert.ok(cambioMaximo(ctx.pos,ctx.pos0)<=.030001);
  assert.equal(trazo(ctx,{...opciones,tope:{sep,holgura:.1}}).ids.length,0);
  for (let i=0;i<30;i++) trazo(ctx,{...opciones,centro:punto(ctx.pos,0).slice()});
  assert.ok(Math.abs(cambioMaximo(ctx.pos,ctx.pos0)-LIMITE_FORMA)<1e-5);
});
test('Un gesto compartido no acumula y entrega un único cambio',()=>{
  const ctx=esfera(), gesto=iniciarGesto(ctx);
  for (let i=0;i<10;i++) aplicarMuestra(ctx,{...opciones,gesto});
  assert.ok(cambioMaximo(ctx.pos,ctx.pos0)<=.100001);
  const c=cambioGesto(ctx,gesto);
  assert.equal(c.ids.length,new Set(c.ids).size);
  c.ids.forEach((i,j)=>ctx.pos.set(punto(c.antes,j),3*i));
  assert.deepEqual(ctx.pos,ctx.pos0);
});
test('Una pared desconectada a 0.02 mm queda fija',()=>{
  const ctx=prepararEsculpido({pos:new Float32Array([0,0,2,.1,0,2,0,.1,2,0,0,2.02,.1,0,2.02,0,.1,2.02]),
    idx:new Uint32Array([0,1,2,3,4,5])});
  assert.deepEqual([...trazo(ctx,opciones).ids],[0,1,2]);
});
test('Protección cervical por eje y por margen con rampa',()=>{
  const ctx={pos:new Float32Array([0,0,.2,0,0,.7,0,0,1.1])};
  for (const o of [{marco:{o:[0,0,0],O:[0,0,1]}},{curva:[[-1,0,0],[1,0,0]]}]) {
    const p=pesosCervicales(ctx,o);
    assert.ok(p[0]===0 && Math.abs(p[1]-.5)<1e-6 && p[2]===1);
  }
});
