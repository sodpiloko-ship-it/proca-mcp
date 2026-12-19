// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { v, I4, apl, mul, rotEje, tras } from '../app/js/mat.js';
import { POSE0, marcoPieza, matrizPose, matrizPieza, similitud3, referenciaKit, ordenFDI } from '../app/js/piezas.js';

const kit = JSON.parse(readFileSync(new URL('../diseno/anatomias-hd/anatomias.json',import.meta.url)));
const marco = marcoPieza(kit.piezas[46].filas4x4);
const cerca = (a,b) => assert.ok(v.dist(a,b)<1e-6, JSON.stringify([a,b]));
const P = [[1,2,3],[-4,1,0],[3,4,1]], s = 1.17;
const base = mul(tras([10,-3,2]),mul(rotEje(v.uni([2,3,-1]),1.3),[s,0,0,0,0,s,0,0,0,0,s,0,0,0,0,1]));
const giros = {inclinacion:12, torque:-17, giro:23};

test('Pose inicial y avance mesial de un milímetro', () => {
  assert.deepEqual(matrizPose(marco,POSE0),I4());
  cerca(apl(matrizPose(marco,{m:1}),marco.o),v.sum(marco.o,marco.M));
});
test('Los giros mantienen el pivote cervical y las distancias en todos los cuadrantes', () => {
  for (const f of ordenFDI) {
    const h = marcoPieza(kit.piezas[f].filas4x4), A = matrizPose(h,giros);
    cerca(apl(A,h.o),h.o);
    assert.ok(Math.abs(v.dist(apl(A,P[0]),apl(A,P[1]))-v.dist(P[0],P[1])) < 1e-6);
  }
});
test('Similitud de tres puntos recupera escala, giro y traslación', () => {
  const A = similitud3(P,P.map(p => apl(base,p)));
  A.forEach((x,i) => assert.ok(Math.abs(x-base[i]) < 1e-6));
});
test('La pieza montada sólo recibe la escala uniforme de la base', () => {
  const A = matrizPieza(base,marco,{...giros,m:1,v:2,o:-3});
  for (const p of P) for (const q of P)
    assert.ok(Math.abs(v.dist(apl(A,p),apl(A,q))-s*v.dist(p,q)) < 1e-6);
});
test('Referencias del kit v2 en el montaje intercondilar', () => {
  const r = referenciaKit(kit);
  assert.ok(Math.abs(r.incisal[0]) < .01 && r.molar_d[0] < 0 && r.molar_i[0] > 0);
  cerca(apl(similitud3(r,r),P[0]),P[0]);
});

// ── Simetría de la posición y de los sectores ──
import { readFileSync as leerKit } from 'node:fs';
import { reflejoPose, contralateral as otraPieza, marcoPieza as marcoDe, matrizPieza as matrizDe } from '../app/js/piezas.js';
import { matrizSector, espejoSector, SECTOR_ESPEJO, SECTORES as SECT } from '../app/js/plano.js';
import { apl as aplicarM } from '../app/js/mat.js';
const kitV2 = JSON.parse(leerKit(new URL('../diseno/anatomias-v2/anatomias.json', import.meta.url)));
const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], espejoX = p => [-p[0], p[1], p[2]];

test('La pose en espejo copia sólo lo que cambió y cambia de signo los giros', () => {
  const antes = { m: 0, v: 0, o: 0, inclinacion: 0, torque: 0, giro: 0 }, destino = { ...antes, v: .3, torque: 2 };
  assert.deepEqual(reflejoPose(antes, { ...antes, m: .5, giro: 4 }, destino), { m: .5, v: .3, o: 0, inclinacion: 0, torque: 2, giro: -4 });
  assert.deepEqual(reflejoPose({ ...antes, m: .5, giro: 4 }, antes, { ...antes, m: .5, giro: -4 }), antes); // restablecer va en espejo, sin −0
  assert.deepEqual(destino, { ...antes, v: .3, torque: 2 });
});

test('Una pieza y su contralateral con la pose en espejo quedan en espejo sobre la línea media', () => {
  const pose = { m: .6, v: -.4, o: .3, inclinacion: 7, torque: -5, giro: 9 }, cero = { m: 0, v: 0, o: 0, inclinacion: 0, torque: 0, giro: 0 };
  for (const f of [11, 13, 16, 46, 44]) {
    const g = otraPieza(f), a = marcoDe(kitV2.piezas[f].filas4x4), b = marcoDe(kitV2.piezas[g].filas4x4);
    const A = matrizDe(I, a, pose), B = matrizDe(I, b, reflejoPose(cero, pose, cero));
    for (const h of kitV2.piezas[f].puntos) {
      const hg = kitV2.piezas[g].puntos.find(x => x.id === h.id), pa = aplicarM(A, h.montaje), pb = aplicarM(B, hg.montaje);
      for (let k = 0; k < 3; k++) assert.ok(Math.abs(pb[k] - espejoX(pa)[k]) < .03, `${h.id} de ${f}/${g}: ${pa.map(x => x.toFixed(2))} ↔ ${pb.map(x => x.toFixed(2))}`);
    }
    // Sin cambiar el signo de los giros NO es un espejo: la prueba distingue.
    const mal = aplicarM(matrizDe(I, b, pose), kitV2.piezas[g].puntos[0].montaje), bien = espejoX(aplicarM(A, kitV2.piezas[f].puntos[0].montaje));
    assert.ok(Math.hypot(...mal.map((x, k) => x - bien[k])) > .3);
  }
});

test('El sector de un lado y su espejo se mueven en espejo', () => {
  assert.deepEqual(espejoSector({ lateral: .5, anterior: .2, altura: -.3, giro: 4 }), { lateral: -.5, anterior: .2, altura: -.3, giro: -4 });
  assert.deepEqual(espejoSector({ altura: .4, lateral: 0 }), { altura: .4, lateral: 0 });
  for (const [k, e] of Object.entries(SECTOR_ESPEJO)) { assert.equal(SECTOR_ESPEJO[e], k); assert.deepEqual(SECT[k].fdi.map(otraPieza).sort(), [...SECT[e].fdi].sort()); }
  assert.ok(!SECTOR_ESPEJO.superior && !SECTOR_ESPEJO.anterior_inf);
  const mov = { lateral: .5, anterior: .2, altura: -.3, giro: 4 }, pivote = [-22, 3, 40];
  const G = matrizSector(I, mov, pivote), H = matrizSector(I, espejoSector(mov), espejoX(pivote));
  for (const p of [[-25, 1, 35], [-18, 4, 48], [-30, 0, 30]]) {
    const a = espejoX(aplicarM(G, p)), b = aplicarM(H, espejoX(p));
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(a[k] - b[k]) < 1e-9);
  }
});
