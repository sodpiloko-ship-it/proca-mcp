// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test'; import assert from 'node:assert/strict';
import { v, apl, aplDir, mul, anguloRot, invRigida } from '../app/js/mat.js';
import { paramsDef, bisagras, pose, montajePromedio, deRegistro, validarParam, trayecto, RAD } from '../app/js/motor.js';
import { Oclusion, analizar } from '../app/js/oclusion.js';
import { arcadas, VERDAD } from '../app/js/sintetico.js';
import { transformar, leerMalla, aSTL } from '../app/js/mallas.js';
import { leerArcadas, dienteAprox } from '../app/js/arcada.js';
const cerca = (a, b, e, m) => assert.ok(Math.abs(a-b) < e, `${m||''} ${a} ≠ ${b}`);
const P = (o = {}) => { const p = paramsDef(); for (const k in o) p[k] = { valor: o[k], fuente: 'manual' }; return p; };

test('en reposo la mandíbula no se mueve', () => { const M = pose(P(), 0, 0, 0); for (const p of [[-55,0,0],[0,-50,80]]) assert.ok(v.dist(apl(M, p), p) < 1e-9); });

test('las dos bisagras conservan la distancia entre cóndilos en cualquier recorrido', () => {
  const p = P({ sci_d: 50, sci_i: 20, bennett_d: 25, bennett_i: 8, iss_i: 2, dic: 104 });
  for (const [a, b] of [[0,8],[8,0],[6,6],[3,9],[-1,4]]) { const h = bisagras(p, a, b); cerca(v.dist(h.D, h.I), 104, 1e-6); const M = pose(p, a, b, .05); cerca(v.dist(apl(M, [-52,0,0]), h.D), 0, 1e-6); cerca(v.dist(apl(M, [52,0,0]), h.I), 0, 1e-6); }
});

test('cada cóndilo sigue su propia inclinación y Bennett', () => {
  const p = P({ sci_d: 45, sci_i: 25, bennett_i: 12 }), b = bisagras(p, 6, 6); cerca(Math.atan2(-b.D[1], b.D[2])/RAD, 45, 1e-6); cerca(Math.atan2(-b.I[1], b.I[2])/RAD, 25, 1e-6);
  const l = bisagras(p, 0, 6); // lateralidad derecha: orbita el izquierdo, hacia medial (−X)
  assert.ok(l.I[0] < 55); cerca(Math.atan2(55-l.I[0], l.I[2])/RAD, 12, 1e-6); assert.ok(l.D[0] < -55, 'el lado de trabajo se desplaza hacia afuera');
});

test('cerrar sube el incisal y abrir lo baja', () => { assert.ok(apl(pose(P(), 0, 0, .05), [0,-50,80])[1] > -50); assert.ok(apl(pose(P(), 0, 0, -.05), [0,-50,80])[1] < -50); });

test('una curva medida manda sobre el ángulo', () => { const p = P({ sci_d: 10 }); p.curva_d = { valor: [[0,0],[3,-3],[8,-4]], fuente: 'cbct' }; const [y, z] = trayecto(p, 'd', Math.hypot(3,3)); cerca(y, -3, 1e-6); cerca(z, 3, 1e-6); });

test('un registro excéntrico devuelve los ángulos con los que se generó', () => {
  const V = P({ sci_d: 41, sci_i: 29, bennett_d: 11, bennett_i: 18 });
  const r = Object.fromEntries(deRegistro('protrusiva', pose(V, 5, 5, -.03), P()).valores.map(x => [x.param, x.valor])); cerca(r.sci_d, 41, .11); cerca(r.sci_i, 29, .11);
  const d = deRegistro('lateral_d', pose(V, 0, 5, -.02), P()).valores[0]; assert.equal(d.param, 'bennett_i'); cerca(d.valor, 18, .3);
  const i = deRegistro('lateral_i', pose(V, 5, 0, -.02), P()).valores[0]; assert.equal(i.param, 'bennett_d'); cerca(i.valor, 11, .3);
  assert.equal(deRegistro('protrusiva', pose(V, 1, 1, 0), P()).valores.length, 0, 'un registro corto no debe dar ángulos');
});

test('montaje promedio: rígido, cóndilos a la distancia de Bonwill y plano inclinado', () => {
  const pt = { incisal: [3,10,50], molar_d: [-25,8,10], molar_i: [26,9,10] }, M = montajePromedio(pt, [0,1,0], P()); cerca(anguloRot(mul(M, invRigida(M))), 0, 1e-6);
  const inc = apl(M, pt.incisal); cerca(v.dist(inc, [55,0,0]), 110, .01); cerca(v.dist(inc, [-55,0,0]), 110, .01); const n = aplDir(M, [0,1,0]); cerca(Math.acos(n[1])/RAD, 10, .5); assert.ok(n[2] > 0, 'el plano oclusal baja hacia adelante');
});

test('rangos y valores no numéricos se rechazan', () => { assert.ok(!validarParam('sci_d', 120).ok); assert.ok(!validarParam('sci_d', '30').ok); assert.ok(!validarParam('inventado', 3).ok); assert.ok(!validarParam('dic', NaN).ok); assert.ok(validarParam('dic', 104).ok); });

test('contactos: sin penetración fuera de la mordida, con desoclusión, y simétricos', () => {
  const A = arcadas(), p = P({ dic: VERDAD.dic, sci_d: 38, sci_i: 30 }), arc = leerArcadas(A.sup, A.inf); assert.ok(arc.ok, arc.avisos.join()); cerca(arc.puntos.incisal[0], 0, 1.5); assert.ok(arc.izquierda[0] > .98, 'izquierda del paciente');
  const oc = new Oclusion({ sup: A.sup, inf: A.inf, plano: { p: arc.plano.p, n: arc.n } }), inc = arc.puntos.incisal;
  const r0 = oc.resolver(p, 0, 0, 0, inc); cerca(r0.theta, 0, 1e-5); assert.ok(oc.contactos(.1).length > 0);
  for (const [a, b] of [[3,3],[0,3],[3,0]]) { oc.resolver(p, a, b, 0, inc); const c = oc.contactos(.1); assert.ok(c.length > 0); assert.ok(Math.min(...c.map(x => x.separacion)) > -.2, 'penetra demasiado'); }
  const ab = oc.resolver(p, 0, 0, 10, inc); cerca(v.dist(apl(ab.M, inc), inc), 10, .05); assert.equal(oc.contactos(.1).length, 0);
  const an = analizar(oc, p, { incisal: inc, diente: q => dienteAprox(arc, q) }); assert.ok(an.mip.length && an.excursiones.lateral_d.pasos.length === 5);
});

test('el pasador incisal mantiene la dimensión vertical', () => { const A = arcadas(), arc = leerArcadas(A.sup, A.inf), oc = new Oclusion({ sup: A.sup, inf: A.inf, plano: { p: arc.plano.p, n: arc.n } }), r = oc.resolver(P({ pasador: 3 }), 0, 0, 0, arc.puntos.incisal); cerca(v.dist(apl(r.M, arc.puntos.incisal), arc.puntos.incisal), 3, .02); });

test('los dientes se numeran del lado correcto', () => { const A = arcadas(), arc = leerArcadas(A.sup, A.inf), [x, y, z] = arc.puntos.molar_i; assert.ok(x > 0); assert.ok(dienteAprox(arc, [x,y,z]).fdi >= 36); assert.ok(dienteAprox(arc, arc.puntos.molar_d).fdi >= 46); });

test('STL: exportar y volver a leer conserva la malla', () => { const A = arcadas(.5), I = [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1], b = leerMalla(aSTL(A.inf, I), 'x.stl'); assert.ok(Math.abs(b.idx.length-A.inf.idx.length) < 60); });
test('archivos equivocados dan una razón clara', () => { const e = new TextEncoder(); assert.throws(() => leerMalla(e.encode('<?xml version="1.0"?><HPS version="1.0">').buffer, 'a.dcm'), /3Shape/); assert.throws(() => leerMalla(e.encode('hola').buffer, 'a.stl'), /no reconocido/); });
