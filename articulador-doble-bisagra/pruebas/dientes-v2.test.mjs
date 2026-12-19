// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Reglas de la fase 3 que viven en dientes.js: volver a ligar, mover un sector y convivir con el esculpido.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { v, apl, mul, rotEje, tras, invRigida } from '../app/js/mat.js';
import { marcoPieza, matrizPieza, matrizPose, POSE0 } from '../app/js/piezas.js';
import { ligaPlano, marcoOclusal, matrizSector, SECTORES } from '../app/js/plano.js';
import { catalogo, desplazar, reformar } from '../app/js/secciones.js';
import { prepararEsculpido, cambioMaximo, trazo } from '../app/js/esculpido.js';

const kit = JSON.parse(readFileSync(new URL('../diseno/anatomias-v2/anatomias.json', import.meta.url)));
const K = kit.plano_oclusal, marco = f => marcoPieza(kit.piezas[f].filas4x4);
const mover = (A, q) => ({ p: apl(A, q.p), n: [0, 1, 2].map(i => A[i * 4] * q.n[0] + A[i * 4 + 1] * q.n[1] + A[i * 4 + 2] * q.n[2]), puntos: Object.fromEntries(Object.entries(q.puntos).map(([k, p]) => [k, apl(A, p)])) });
const T1 = mul(tras([8, -30, 5]), rotEje(v.uni([1, 1, 0]), .7)), T2 = mul(tras([9, -29, 4]), rotEje(v.uni([1, 1, .1]), .74));
const P = [[3, -20, 90], [-25, -24, 60], [20, -30, 75]];
const cerca = (a, b, tol = 1e-9) => assert.ok(v.dist(a, b) < tol, JSON.stringify([a, b]));

test('Volver a ligar conserva lo que la pieza se movió o asentó', () => {
  const L1 = ligaPlano(K, mover(T1, K)), L2 = ligaPlano(K, mover(T2, K));
  const R = mul(tras([.4, -.2, .1]), rotEje([0, 0, 1], .05)); // un asentado, en el marco del kit
  const base = mul(L1, R), nueva = mul(mul(L2, invRigida(L1)), base);
  for (const p of P) cerca(apl(nueva, p), apl(L2, apl(R, p)));
  for (const a of P) for (const b of P) assert.ok(Math.abs(v.dist(apl(nueva, a), apl(nueva, b)) - v.dist(a, b)) < 1e-9);
});

test('Mover un sector aplica el mismo rígido a todas sus piezas y gira sobre su centro cervical', () => {
  const caso = mover(T1, K), L = ligaPlano(K, caso), fs = SECTORES.posterior_inf_d.fdi.filter(f => f % 10 !== 8);
  const pose = { ...POSE0, m: .3, giro: 5 }, local = f => matrizPieza(L, marco(f), pose);
  const centros = fs.map(f => apl(local(f), marco(f).o)), pivote = v.esc(centros.reduce(v.sum), 1 / centros.length);
  cerca(apl(local(46), marco(46).o), apl(L, v.sum(marco(46).o, v.esc(marco(46).M, .3)))); // el centro cervical real: base · pose
  const G = matrizSector(marcoOclusal(caso), { anterior: .5, altura: -.3, giro: 4 }, pivote);
  for (const f of fs) for (const p of P)
    cerca(apl(matrizPieza(mul(G, L), marco(f), pose), p), apl(G, apl(local(f), p)));
  const despues = fs.map(f => apl(matrizPieza(mul(G, L), marco(f), pose), marco(f).o));
  for (let i = 0; i < fs.length; i++) for (let j = 0; j < i; j++)
    assert.ok(Math.abs(v.dist(despues[i], despues[j]) - v.dist(centros[i], centros[j])) < 1e-9, 'las piezas del sector no cambian entre sí');
});

test('La pose inicial de una pieza v2 es la liga, sin escala', () => {
  const L = ligaPlano(K, mover(T1, K)), A = matrizPieza(L, marco(11), POSE0);
  assert.deepEqual(matrizPose(marco(11), POSE0).map(x => +x.toFixed(12)), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  assert.ok(Math.abs(Math.hypot(A[0], A[4], A[8]) - 1) < 1e-12);
});

test('Las secciones conviven con el esculpido real: lo esculpido y su tope no cambian', () => {
  // casquete triangulado en los ejes locales del 46
  const m = marco(46), [w, d, h] = kit.piezas[46].dim, n = 28, pos = [], idx = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
    const x = (i / n - .5) * w, y = (j / n - .5) * d, z = h * (1 - .2 * (2 * x / w) ** 2 - .2 * (2 * y / d) ** 2);
    pos.push(...[0, 1, 2].map(k => m.o[k] + x * m.M[k] + y * m.V[k] + z * m.O[k]));
  }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * (n + 1) + i; idx.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1); }
  const ctx = prepararEsculpido({ pos: new Float32Array(pos), idx: new Uint32Array(idx) });
  assert.deepEqual(ctx.kit0, ctx.pos0);
  const secs = catalogo(kit.piezas[46]), mv = secs.find(s => s.id === 'MV'), centro = [0, 1, 2].map(k => m.o[k] + mv.centro[0] * m.M[k] + mv.centro[1] * m.V[k] + mv.centro[2] * m.O[k]);
  trazo(ctx, { modo: 'agregar', centro, radio: 2, fuerza: .3 });
  const esc = ctx.pos.map((x, i) => x - ctx.pos0[i]), max = cambioMaximo(ctx.pos, ctx.pos0);
  assert.ok(max > .05);
  for (const mov of [{ MV: [0, 0, .8] }, { MV: [.3, 0, .8], DL: [0, .4, -.2] }, null]) {
    reformar(ctx, desplazar(ctx.kit0, m, kit.piezas[46].dim, secs, mov));
    for (let i = 0; i < esc.length; i++) assert.ok(Math.abs(ctx.pos[i] - ctx.pos0[i] - esc[i]) < 2e-4);
    assert.ok(Math.abs(cambioMaximo(ctx.pos, ctx.pos0) - max) < 2e-4);
  }
  assert.deepEqual(ctx.pos0, ctx.kit0);
});
