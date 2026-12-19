// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bordeAbierto,ajustarBorde} from '../app/js/ajuste-cervical.js';
import {seccionar} from '../app/js/corte-margen.js';
import {I4} from '../app/js/mat.js';
const mesh={pos:new Float32Array([0,0,0,1,0,0,1,1,0,0,1,0,.5,.5,1]),idx:new Uint32Array([0,1,4,1,2,4,2,3,4,3,0,4])};
const curva=z=>[[0,0,z],[1,0,z],[1,1,z],[0,1,z]];
test('Ajuste cervical conserva el original y mide en espacio del escaneo',()=>{
 assert.equal(bordeAbierto(mesh).length,4);
 const A=I4();A[10]=2;
 const r=ajustarBorde(mesh,A,curva(.1));
 assert.ok(Math.abs(r.pos[2]-.05)<1e-6);
 assert.equal(mesh.pos[2],0);
 assert.throws(()=>ajustarBorde(mesh,A,curva(2)));
});
test('Corte transversal conserva la escala',()=>{
 assert.deepEqual(seccionar([{a:[-1,0,0],b:[1,0,0],c:[1,2,0]}],[0,0,0],[1,0,0],[0,1,0],[0,0,1]),[[[0,0],[1,0]]]);
});

test('El ajuste interpola los vertices vecinos sin valores no finitos',()=>{
 const pos=mesh.pos.slice();pos[14]=.3;
 const r=ajustarBorde({...mesh,pos},I4(),curva(.05));
 assert.ok(r.pos.every(Number.isFinite));
 assert.ok(r.pos[14]>pos[14]);
});
