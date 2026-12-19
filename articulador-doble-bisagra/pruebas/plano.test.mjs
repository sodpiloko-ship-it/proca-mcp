// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { v, I4, apl, aplDir, mul, rotEje, tras, invRigida } from '../app/js/mat.js';
import { marcoOclusal, ligaPlano, desajuste, SECTORES, LIMITES_SECTOR, matrizSector } from '../app/js/plano.js';
import { montajePromedio, paramsDef, RAD } from '../app/js/motor.js';

const kit = JSON.parse(readFileSync(new URL('../diseno/anatomias-v2/anatomias.json', import.meta.url)));
const K = kit.plano_oclusal;
const T = mul(tras([12, -40, 7]), mul(rotEje(v.uni([1, 2, -1]), .9), rotEje([0, 0, 1], 2.1)));
const mover = (A, q) => ({ p: apl(A, q.p), n: aplDir(A, q.n), puntos: Object.fromEntries(Object.entries(q.puntos).map(([k, p]) => [k, apl(A, p)])) });
const igual = (A, B, tol = 1e-9) => A.forEach((x, i) => assert.ok(Math.abs(x - B[i]) < tol, `${i}: ${x} ≠ ${B[i]}`));
const P = [[3, -20, 90], [-25, -24, 60], [20, -30, 75], [0, 0, 0]];

test('El kit v2 trae su plano oclusal leído con el lector del articulador', () => {
  assert.ok(Math.abs(v.norma(K.n) - 1) < 1e-6 && K.n[1] > .98, 'la normal apunta a la superior');
  assert.ok(K.puntos.incisal[0] === 0 && K.n[0] === 0 && K.p[0] === 0, 'la línea media del kit es exacta');
  assert.ok(K.puntos.molar_d[0] < -15 && K.puntos.molar_i[0] === -K.puntos.molar_d[0]);
  assert.ok(K.puntos.incisal[2] > K.puntos.molar_d[2] + 25, 'el incisal va delante de los molares');
  assert.ok(K.lector.confianza > .7 && K.lector.avisos.length === 0);
  assert.ok(K.curva.k > 0 && K.curva.u0 === 0);
  assert.deepEqual(kit.arcadas.superior.length + kit.arcadas.inferior.length, 28);
});

test('El marco oclusal es rígido, derecho y nace en el incisal proyectado al plano', () => {
  const F = marcoOclusal(K), x = aplDir(F, [1, 0, 0]), y = aplDir(F, [0, 1, 0]), z = aplDir(F, [0, 0, 1]), o = apl(F, [0, 0, 0]);
  for (const e of [x, y, z]) assert.ok(Math.abs(v.norma(e) - 1) < 1e-12);
  assert.ok(Math.abs(v.dot(x, y)) < 1e-12 && Math.abs(v.dot(y, z)) < 1e-12 && v.dist(v.cruz(y, z), x) < 1e-12);
  assert.ok(v.dist(y, K.n) < 1e-9 && x[0] > .99 && z[2] > .99, 'X izquierda, Y normal, Z anterior');
  assert.ok(Math.abs(v.dot(v.res(o, K.p), K.n)) < 1e-9, 'el origen está en el plano');
  assert.ok(v.norma(v.cruz(v.res(K.puntos.incisal, o), K.n)) < 1e-9, 'y bajo el incisal');
});

test('Ligar el kit consigo mismo no lo mueve, y ligarlo a una copia movida la recupera', () => {
  igual(ligaPlano(K, K), I4());
  igual(ligaPlano(K, mover(T, K)), T);
  const d = desajuste(K, mover(T, K));
  for (const x of Object.values(d)) assert.ok(Math.abs(x) < 1e-9);
});

test('La liga es rígida aunque la arcada del caso sea de otro tamaño, y el desajuste lo dice', () => {
  const F = marcoOclusal(K), enPlano = (p, d) => apl(F, v.sum(apl(invRigida(F), p), d));
  const grande = { p: K.p, n: K.n, puntos: { incisal: K.puntos.incisal, molar_d: enPlano(K.puntos.molar_d, [-1, 0, -3]), molar_i: enPlano(K.puntos.molar_i, [1, 0, -3]) } };
  const caso = mover(T, grande), L = ligaPlano(K, caso);
  for (const a of P) for (const b of P) assert.ok(Math.abs(v.dist(apl(L, a), apl(L, b)) - v.dist(a, b)) < 1e-9);
  assert.ok(v.dist(aplDir(L, K.n), caso.n) < 1e-9, 'plano sobre plano');
  assert.ok(Math.abs(v.dot(v.res(apl(L, K.p), caso.p), caso.n)) < 1e-9);
  assert.ok(v.dist(apl(L, apl(F, [0, 0, 0])), apl(marcoOclusal(caso), [0, 0, 0])) < 1e-9, 'incisal sobre incisal');
  const d = desajuste(K, caso);
  assert.ok(Math.abs(d.fondo_mm - 3) < 1e-9 && Math.abs(d.ancho_mm - 2) < 1e-9);
  assert.ok(Math.abs(d.molar_d_mm - Math.hypot(1, 3)) < 1e-9 && Math.abs(d.incisal_sobre_el_plano_mm) < 1e-9);
});

test('Ligada al plano, la anatomía se monta en el semiajustable con sus parámetros', () => {
  const caso = mover(T, K), L = ligaPlano(K, caso), incisalKit = K.puntos.incisal;
  for (const cant of [10, 17.5]) {
    const Pm = paramsDef(); Pm.cant.valor = cant;
    const M = montajePromedio(caso.puntos, caso.n, Pm), A = mul(M, L);
    const n = aplDir(A, K.n), inc = apl(A, incisalKit), h = Pm.dic.valor / 2;
    assert.ok(Math.abs(Math.acos(n[1]) / RAD - cant) < 1e-6, 'el plano de la anatomía queda a la inclinación del articulador');
    assert.ok(Math.abs(inc[0]) < 1e-9, 'incisal en la línea media');
    for (const c of [[-h, 0, 0], [h, 0, 0]]) assert.ok(Math.abs(v.dist(c, inc) - Pm.bonwill.valor) < 1e-6, 'lado de Bonwill');
  }
});

test('Los sectores reparten las 32 piezas', () => {
  const de = k => SECTORES[k].fdi, juntos = (...k) => k.flatMap(de).sort();
  assert.equal(new Set([...de('superior'), ...de('inferior')]).size, 32);
  assert.deepEqual(juntos('anterior_sup', 'posterior_sup_d', 'posterior_sup_i'), [...de('superior')].sort());
  assert.deepEqual(juntos('anterior_inf', 'posterior_inf_d', 'posterior_inf_i'), [...de('inferior')].sort());
  assert.deepEqual(de('posterior_inf_i'), [34, 35, 36, 37, 38]);
  assert.deepEqual(Object.keys(LIMITES_SECTOR), ['lateral', 'anterior', 'altura', 'giro']);
});

test('Un sector se mueve en rígido sobre el plano y gira sobre su pivote', () => {
  const F = marcoOclusal(K), piv = [-24, -25, 72];
  igual(matrizSector(F, {}, piv), I4());
  const G = matrizSector(F, { lateral: 1.5, anterior: -2, altura: .7 }, piv), d = aplDir(invRigida(F), v.res(apl(G, piv), piv));
  assert.ok(v.dist(d, [1.5, .7, -2]) < 1e-9, 'lateral, altura y anterior en los ejes del plano');
  const R = matrizSector(F, { giro: 8 }, piv);
  assert.ok(v.dist(apl(R, piv), piv) < 1e-9, 'el giro deja quieto el pivote');
  assert.ok(v.dist(aplDir(R, K.n), K.n) < 1e-9, 'y es alrededor de la normal del plano');
  for (const a of P) for (const b of P) assert.ok(Math.abs(v.dist(apl(R, a), apl(R, b)) - v.dist(a, b)) < 1e-9);
});
