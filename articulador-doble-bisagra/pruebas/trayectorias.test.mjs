// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Trayectorias de los cóndilos (2026-12-18): se trazan con motor.js, sin dientes, y coinciden con lo que hace «mover».
import test from 'node:test';
import assert from 'node:assert/strict';
import { trazarTrayectorias, mallaTrayectorias, datosMiniTrayectorias, CURVAS, ESQUEMA_TRAYECTORIAS } from '../app/js/trayectorias.js';
import { paramsDef, pose } from '../app/js/motor.js';
import { apl } from '../app/js/mat.js';

const conP = o => { const P = paramsDef(); for (const k in o) P[k].valor = o[k]; return P; };

test('las trayectorias son las posiciones del cóndilo que da pose() en cualquier apertura', () => {
  for (const o of [{}, { sci_d: 55, sci_i: 20, bennett_d: 25, iss_i: 1.2, dic: 96 }]) {
    const P = conP(o), T = trazarTrayectorias(P), h = P.dic.valor / 2;
    let peor = 0;
    for (const ex of Object.values(T.excursiones)) for (const q of ex) for (const th of [0, -0.3, 0.05]) {
      const M = pose(P, q.sD, q.sI, th);
      peor = Math.max(peor, Math.hypot(...apl(M, [-h, 0, 0]).map((x, j) => x - q.D[j])), Math.hypot(...apl(M, [h, 0, 0]).map((x, j) => x - q.I[j])));
    }
    assert.ok(peor < 1e-3, `diferencia ${peor} mm`);
  }
});

test('cada cóndilo tiene sus tres curvas y los ángulos del caso', () => {
  const T = trazarTrayectorias(conP({ sci_d: 40, bennett_d: 20, sci_i: 30, bennett_i: 10 }));
  assert.equal(T.esquema, ESQUEMA_TRAYECTORIAS);
  for (const l of ['d', 'i']) for (const c of Object.keys(CURVAS[l])) assert.equal(T.lados[l][c].puntos.length, T.muestras);
  assert.equal(T.lados.d.protrusiva.medidas.inclinacion, 40);
  assert.equal(T.lados.i.protrusiva.medidas.inclinacion, 30);
  assert.ok(Math.abs(T.lados.d.mediotrusiva.medidas.horizontal - 20) < 0.05);   // Bennett progresivo
  assert.ok(Math.abs(T.lados.i.mediotrusiva.medidas.horizontal - 10) < 0.05);
  assert.ok(T.lados.d.laterotrusiva.medidas.hacia_adentro_mm < 0);              // el de trabajo sale hacia afuera
  assert.equal(T.origen.resumen, 'promedio');
});

test('el origen dice qué datos son del paciente', () => {
  const P = paramsDef(); for (const k of ['dic', 'sci_d', 'sci_i', 'bennett_d', 'bennett_i', 'iss_d', 'iss_i']) P[k].fuente = 'cbct';
  assert.equal(trazarTrayectorias(P).origen.resumen, 'medido');
  P.iss_i.fuente = 'promedio'; assert.equal(trazarTrayectorias(P).origen.resumen, 'mixto');
});

test('malla de la capa y entrada del Mini', () => {
  const T = trazarTrayectorias(paramsDef()), m = mallaTrayectorias(T);
  assert.equal(m.pos.length, m.col.length); assert.ok(m.idx.every(i => i < m.pos.length / 3));
  const J = datosMiniTrayectorias(T, { M: [], Minf: [], normal: [0, 1, 0], incisal: [0, -50, 80] });
  assert.equal(J.tipo, 'trayectorias'); assert.equal(J.ancho, 110); assert.equal(J.trayectorias, T);
});
