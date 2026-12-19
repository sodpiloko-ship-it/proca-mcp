// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test'; import assert from 'node:assert/strict';
import { v, apl, mul, rotEje, tras, invRigida } from '../app/js/mat.js'; import { arcadas } from '../app/js/sintetico.js'; import { transformar } from '../app/js/mallas.js'; import { leerArcadas, dienteAprox, dienteLeido } from '../app/js/arcada.js'; import { Mordida, optimizar } from '../app/js/mordida.js';
function engranadas() { // la superior copia a la inferior con 0.5 mm de holgura lateral: contacto repartido y verdad conocida
  const A = arcadas(), { X, Z0, nx, nz, paso } = A.dim, H = A.HL, id = new Int32Array(nx*nz).fill(-1), pos = [], idx = [], r = 2;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { let h = -9; for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) { const x = i+a, z = j+b; if (x >= 0 && z >= 0 && x < nx && z < nz) h = Math.max(h, H[z*nx+x]); } if (h > -8.9) { id[j*nx+i] = pos.length/3; pos.push(...apl(A.G, [-X+i*paso, h, Z0+j*paso])); } }
  for (let j = 0; j < nz-1; j++) for (let i = 0; i < nx-1; i++) { const a = id[j*nx+i], b = id[j*nx+i+1], c = id[(j+1)*nx+i], d = id[(j+1)*nx+i+1]; if (a >= 0 && b >= 0 && c >= 0 && d >= 0) idx.push(a,b,c,b,d,c); }
  return { ...A, sup: { pos: new Float32Array(pos), idx: new Uint32Array(idx) } };
}
const A = engranadas(), arc = leerArcadas(A.sup, A.inf), plano = { p: arc.plano.p, n: arc.n }, diente = p => dienteAprox(arc, p) || {};

test('una mordida basculada se reasienta: mejora el reparto y se mueve poco', () => {
  const c = arc.plano.p, T = mul(tras(c), mul(rotEje([0,0,1], .012), tras(v.esc(c, -1)))), inf = transformar(A.inf, mul(tras([0,-.1,0]), T)); // gira sobre el eje anteroposterior: un lado alto
  const m = new Mordida({ sup: A.sup, inf, plano, diente }), r = optimizar(m), des = x => Math.abs(x.der-x.izq); console.log('reparto', r.antes.der.toFixed(2), '→', r.despues.der.toFixed(2), 'cumple', r.antes.cumple, '→', r.despues.cumple, 'mov', r.movimiento.toFixed(2));
  assert.ok(r.despues.cumple > r.antes.cumple); assert.ok(des(r.despues) < des(r.antes)-.1); assert.ok(r.movimiento < 1);
});
test('un punto alto agregado aparece como el mayor exceso, en su lugar', () => {
  const pos = A.inf.pos.slice(), C = arc.puntos.molar_i; let k = -1, mejor = -99; for (let i = 0; i < pos.length; i += 3) { const p = [pos[i], pos[i+1], pos[i+2]], l = v.sum(p, [0,0,0]); if (p[0] > 20 && v.dist(p, C) < 12) { const h = v.dot(v.res(p, plano.p), plano.n); if (h > mejor) { mejor = h; k = i; } } }
  const c = [pos[k], pos[k+1], pos[k+2]]; for (let i = 0; i < pos.length; i += 3) { const p = [pos[i], pos[i+1], pos[i+2]], d = v.dist(p, c); if (d < 2) { const s = .45*Math.cos(d/2*Math.PI/2)**2; pos.set(v.sum(p, v.esc(plano.n, s)), i); } }
  const base = new Mordida({ sup: A.sup, inf: A.inf, plano, diente }), m = new Mordida({ sup: A.sup, inf: { pos, idx: A.inf.idx }, plano, diente }), s0 = base.sep(apl(base.B, c)).d, q = m.asentar(1, undefined, true), s1 = -q[1]; console.log('separación original sobre el punto', s0.toFixed(2), 'la mandíbula baja', s1.toFixed(2));
  const e = m.excesos(m.asentar(16, q, true), .03); assert.ok(s0 < .45); { assert.ok(e.length); assert.ok(v.dist(e[0].p, c) < 2.5, `el mayor exceso quedó a ${v.dist(e[0].p, c).toFixed(1)} mm`); }
});
test('las preparaciones no dan apoyo y se mide su espacio', () => {
  const prep = p => { const t = diente(p); return t.fdi === 36 ? { ...t, estado: 'preparacion', rel: .3 } : t; }, m = new Mordida({ sup: A.sup, inf: A.inf, plano, diente: prep }), r = optimizar(m); assert.ok(!r.despues.dientes.some(t => t.fdi === 36 && t.parte > 0)); assert.ok(r.espacios.some(e => e.fdi === 36));
});
test('la corrección es rígida y pequeña', () => { const m = new Mordida({ sup: A.sup, inf: A.inf, plano, diente }), X = m.aMatriz(m.asentar(1)); assert.ok(Math.abs(v.dist(apl(X, [0,0,0]), apl(X, [10,0,0]))-10) < 1e-9); assert.ok(v.dist(apl(X, arc.puntos.incisal), arc.puntos.incisal) < 1); });
test('un contacto en el borde de un molar se asigna al molar, no al premolar vecino', () => { const d = [{ fdi: 45, p: [0,0,0] }, { fdi: 46, p: [0,0,-10] }]; assert.equal(dienteLeido(d, [0,0,-5.2]).fdi, 46); assert.equal(dienteLeido(d, [0,0,-2]).fdi, 45); assert.equal(dienteLeido(d, [30,0,0]), null); });
