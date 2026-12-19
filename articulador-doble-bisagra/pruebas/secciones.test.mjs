// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { marcoPieza } from '../app/js/piezas.js';
import { LIMITE_SECCION, catalogo, influencia, desplazar, validar, limpiar, centros, masCercana, reformar, resumen } from '../app/js/secciones.js';

const kit = JSON.parse(readFileSync(new URL('../diseno/anatomias-v2/anatomias.json', import.meta.url)));
const pieza = f => kit.piezas[f], marco = f => marcoPieza(pieza(f).filas4x4), secs = f => catalogo(pieza(f));
const aMontaje = ({ o, M, V, O }, l) => [0, 1, 2].map(k => o[k] + l[0] * M[k] + l[1] * V[k] + l[2] * O[k]);

// Nube de puntos con forma de corona en ejes locales (domo + paredes + base), más los centros de las secciones.
function nube(f) {
  const [w, d, h] = pieza(f).dim, L = [];
  for (let x = -w / 2; x <= w / 2; x += .35) for (let y = -d / 2; y <= d / 2; y += .35)
    L.push([x, y, h * (1 - .12 * (2 * x / w) ** 2 - .12 * (2 * y / d) ** 2)]);
  for (let z = 0; z < h * .85; z += .4) for (let a = 0; a < 6.283; a += .12) L.push([w / 2 * Math.cos(a), d / 2 * Math.sin(a), z]);
  const propios = L.length;
  for (const s of secs(f)) L.push([...s.centro]);
  return { local: L, propios, pos: Float32Array.from(L.flatMap(l => aMontaje(marco(f), l))) };
}
const N = nube(46), S46 = secs(46), dim = pieza(46).dim, m46 = marco(46);
const D = mov => desplazar(N.pos, m46, dim, S46, mov);
const vec = (a, i) => [a[3 * i], a[3 * i + 1], a[3 * i + 2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const indice = id => N.propios + S46.findIndex(s => s.id === id);

test('El kit v2 trae secciones con centro, radio y grupo en las 32 piezas', () => {
  assert.equal(Object.keys(kit.piezas).length, 32);
  for (const f of Object.keys(kit.piezas)) {
    const c = secs(f);
    assert.ok(c.length >= 16 && c.every(s => s.id && s.grupo && s.radio > 1 && s.centro.length === 3));
    assert.equal(new Set(c.map(s => s.id)).size, c.length);
    assert.equal(pieza(f).dim.length, 3);
  }
});

test('Sin movimiento no cambia nada', () => {
  assert.ok(D({}).every(x => x === 0) && D(null).every(x => x === 0) && D({ MV: [0, 0, 0] }).every(x => x === 0));
});

test('Mover una cúspide la sube lo pedido, sobre el eje oclusal de la pieza', () => {
  const d = vec(D({ MV: [0, 0, .5] }), indice('MV'));
  assert.ok(Math.abs(dot(d, m46.O) - .5) < 1e-4, String(dot(d, m46.O)));
  assert.ok(Math.abs(dot(d, m46.M)) < 1e-5 && Math.abs(dot(d, m46.V)) < 1e-5);
  const lado = vec(D({ MV: [.4, -.3, 0] }), indice('MV'));
  assert.ok(Math.abs(dot(lado, m46.M) - .4) < 1e-4 && Math.abs(dot(lado, m46.V) + .3) < 1e-4);
});

test('La influencia cae con la distancia, se corta en su alcance y respeta la base cervical', () => {
  const s = S46.find(x => x.id === 'MV'), h = dim[2], campo = D({ MV: [0, 0, 1] });
  let lejos = 0, base = 0, movidos = 0;
  N.local.forEach((l, i) => {
    const r = Math.hypot(l[0] - s.centro[0], l[1] - s.centro[1], l[2] - s.centro[2]), mm = Math.hypot(...vec(campo, i));
    assert.ok(Math.abs(mm - influencia(l, s, h)) < 1e-4);
    if (r > s.radio * Math.sqrt(3.7)) lejos = Math.max(lejos, mm);
    if (l[2] === 0) base = Math.max(base, mm);
    if (mm > 1e-6) movidos++;
  });
  assert.equal(lejos, 0);
  assert.equal(base, 0);
  assert.ok(movidos > 50 && movidos < N.local.length * .6);
  const a = influencia([s.centro[0] + 1, s.centro[1], s.centro[2]], s, h), b = influencia([s.centro[0] + 2, s.centro[1], s.centro[2]], s, h);
  assert.ok(1 > a && a > b && b > 0);
});

test('Las secciones se suman y se deshacen exactas', () => {
  const a = { MV: [.3, 0, -.2] }, b = { DL: [0, .25, .4], RM: [-.1, 0, 0] }, ab = D({ ...a, ...b }), Da = D(a), Db = D(b), menos = D({ MV: [-.3, 0, .2] });
  for (let i = 0; i < ab.length; i++) {
    assert.ok(Math.abs(ab[i] - Da[i] - Db[i]) < 1e-6);
    assert.ok(Math.abs(Da[i] + menos[i]) < 1e-7);
  }
});

test('El lado izquierdo es el espejo del derecho', () => {
  const espejo = Float32Array.from(N.pos, (x, i) => i % 3 ? x : -x), mov = { MV: [.4, .2, .3], PD: [-.2, 0, 0] };
  const der = D(mov), izq = desplazar(espejo, marco(36), pieza(36).dim, secs(36), mov);
  for (let i = 0; i < der.length; i++) assert.ok(Math.abs(izq[i] - (i % 3 ? der[i] : -der[i])) < 1e-5);
});

test('Validar rechaza secciones ajenas y valores fuera de rango, y quita los ceros', () => {
  assert.throws(() => validar(S46, { XX: [0, 0, .1] }));
  assert.throws(() => validar(S46, { MV: [0, 0, LIMITE_SECCION + .01] }));
  assert.throws(() => validar(S46, { MV: [0, NaN, 0] }));
  assert.throws(() => validar(S46, { MV: [0, 0] }));
  assert.deepEqual(validar(S46, { MV: [0, 0, .5], DV: [0, 0, 0] }), { MV: [0, 0, .5] });
  assert.equal(validar(S46, { MV: [0, 0, 0] }), null);
  assert.equal(limpiar(null), null);
});

test('El centro de la sección sigue al movimiento y se elige la más cercana', () => {
  const mov = { MV: [.5, 0, .5] }, c = centros(S46, dim, mov).find(x => x.id === 'MV').p, s = S46.find(x => x.id === 'MV');
  assert.ok(Math.abs(c[0] - s.centro[0] - .5) < 1e-3 && Math.abs(c[2] - s.centro[2] - .5) < 1e-3);
  assert.equal(masCercana(S46, dim, mov, c), 'MV');
  assert.equal(masCercana(S46, dim, null, S46.find(x => x.id === 'FC').centro), 'FC');
  assert.equal(S46.find(x => x.id === masCercana(S46, dim, null, s.centro, 'Proximal')).grupo, 'Proximal');
});

test('Cambiar las secciones conserva lo esculpido encima', () => {
  const kit0 = N.pos.slice(), pos0 = kit0.slice(), pos = kit0.slice(), ctx = { kit0, pos0, pos };
  const esc = Float32Array.from(pos, (_, i) => i % 7 === 0 ? .2 * Math.sin(i) : 0);
  for (let i = 0; i < pos.length; i++) pos[i] += esc[i];
  const pasos = [{ MV: [0, 0, .6] }, { MV: [0, 0, .6], DL: [.2, .2, 0] }, { DL: [.2, .2, 0] }, null];
  for (let k = 0; k < 40; k++) for (const mov of pasos) {
    const campo = D(mov);
    reformar(ctx, campo);
    for (let i = 0; i < pos.length; i += 97) {
      assert.ok(Math.abs(pos0[i] - (kit0[i] + campo[i])) < 2e-5);
      assert.ok(Math.abs(pos[i] - pos0[i] - esc[i]) < 2e-4);
    }
  }
  assert.deepEqual(pos0, kit0);
});

test('El resumen cuenta las secciones movidas y el mayor cambio', () => {
  const mov = { MV: [0, 0, .5], DV: [0, 0, 0] }, r = resumen(mov, D(mov));
  assert.equal(r.movidas, 1);
  assert.ok(Math.abs(r.max_mm - .5) < 1e-3);
  assert.deepEqual(resumen(null, null), { movidas: 0, max_mm: 0 });
});

// ── Ángulos línea, tercios vestibulares y simetría ──
import { reflejo, simetricas, GRUPOS } from '../app/js/secciones.js';
import { contralateral } from '../app/js/piezas.js';

test('Cada pieza trae cuatro ángulos línea y tres tercios vestibulares, iguales a los de su contralateral', () => {
  for (const f of Object.keys(kit.piezas)) {
    const c = secs(f), ids = g => c.filter(s => s.grupo === g).map(s => s.id).sort().join();
    assert.equal(ids('Ángulos línea'), 'ADL,ADV,AML,AMV');
    assert.equal(ids('Perfil vestibular'), 'VC,VM,VO');
    assert.ok(c.every(s => s.radios.length === 3 && s.radios.every(r => r > 1)));
    assert.ok(c.every((s, i) => !i || GRUPOS.indexOf(c[i - 1].grupo) <= GRUPOS.indexOf(s.grupo)), 'grupos en orden');
    const otra = secs(contralateral(+f));
    assert.deepEqual(c.map(s => [s.id, s.centro, s.radios]), otra.map(s => [s.id, s.centro, s.radios]));
  }
  assert.deepEqual([11, 23, 36, 47].map(contralateral), [21, 13, 46, 37]);
});

test('Un ángulo línea se mueve de cervical a oclusal y no arrastra el ángulo opuesto', () => {
  for (const f of [11, 14, 46]) {
    const c = secs(f), alto = pieza(f).dim[2], a = c.find(s => s.id === 'AMV'), opuesto = c.find(s => s.id === 'ADL');
    const en = t => influencia([a.centro[0], a.centro[1], t * alto], a, alto);
    assert.ok(en(.5) > .9 && en(.8) > .55 && en(.35) > .6, `franja vertical en ${f}: ${[en(.35), en(.5), en(.8)].map(x => x.toFixed(2))}`);
    assert.equal(en(0), 0); // el margen no se mueve
    assert.ok(influencia(opuesto.centro, a, alto) < .01);
    assert.ok(a.centro[0] > 0 && a.centro[1] > 0 && opuesto.centro[0] < 0 && opuesto.centro[1] < 0);
  }
});

test('Los tercios vestibulares mueven el perfil de esa cara y dejan quieta la lingual', () => {
  for (const f of [11, 13, 15, 46]) {
    const c = secs(f), [ancho, fondo, alto] = pieza(f).dim, t = id => c.find(s => s.id === id), vm = t('VM');
    assert.ok(t('VC').centro[2] < vm.centro[2] && vm.centro[2] < t('VO').centro[2]);
    assert.ok(influencia(vm.centro, vm, alto) > .95);
    assert.ok(influencia([.35 * ancho, vm.centro[1], vm.centro[2]], vm, alto) > .6, 'ancho de la cara');
    assert.ok(influencia([0, -fondo / 2, vm.centro[2]], vm, alto) < .01, 'cara lingual');
    // Los tres juntos trasladan el perfil casi parejo, de 30 % de la altura hacia arriba.
    for (let z = .3; z <= .9; z += .1) {
      const cerca = ['VC', 'VM', 'VO'].map(t).sort((a, b) => Math.abs(a.centro[2] - z * alto) - Math.abs(b.centro[2] - z * alto))[0];
      const p = [0, cerca.centro[1], z * alto], suma = ['VC', 'VM', 'VO'].reduce((s, id) => s + influencia(p, t(id), alto), 0);
      assert.ok(suma > .75 && suma < 1.3, `perfil parejo en ${f} a ${z.toFixed(1)}: ${suma.toFixed(2)}`);
    }
  }
});

test('La simetría copia a la contralateral sólo lo que cambió', () => {
  const destino = { DV: [0, .2, 0], MV: [.1, 0, 0] };
  assert.deepEqual(reflejo(null, { MV: [0, 0, .5] }, destino), { DV: [0, .2, 0], MV: [0, 0, .5] });
  assert.deepEqual(reflejo({ MV: [0, 0, .5] }, { MV: [0, 0, .5], AMV: [.3, 0, 0] }, null), { AMV: [.3, 0, 0] });
  assert.deepEqual(reflejo({ MV: [0, 0, .5] }, null, destino), { DV: [0, .2, 0] }); // reiniciar también va en espejo
  assert.equal(reflejo({ MV: [0, 0, .5] }, null, { MV: [0, 0, .5] }), null);
  assert.deepEqual(destino, { DV: [0, .2, 0], MV: [.1, 0, 0] }); // no toca lo que recibe
  assert.ok(simetricas({ MV: [0, 0, .5], DV: [0, 0, 0] }, { MV: [0, 0, .5] }) && simetricas(null, {}) && !simetricas({ MV: [0, 0, .5] }, null));
});

test('El mismo movimiento en 46 y 36 es un espejo sobre la línea media del kit', () => {
  const mov = { AMV: [.5, .3, 0], VM: [0, .4, 0], MV: [0, 0, .5] }, espejo = p => [-p[0], p[1], p[2]];
  for (const [d, i] of [[46, 36], [11, 21], [14, 24]]) {
    const md = marco(d), mi = marco(i), movs = Object.fromEntries(Object.entries(mov).filter(([id]) => secs(d).some(s => s.id === id)));
    for (const s of secs(d)) {
      const Pd = aMontaje(md, s.centro), Pi = aMontaje(mi, s.centro);
      const dd = desplazar(Float32Array.from(Pd), md, pieza(d).dim, secs(d), movs), di = desplazar(Float32Array.from(Pi), mi, pieza(i).dim, secs(i), movs);
      for (let k = 0; k < 3; k++) {
        assert.ok(Math.abs(Pi[k] - espejo(Pd)[k]) < .02, `posición de ${s.id} en ${d}/${i}`);
        assert.ok(Math.abs(di[k] - espejo(dd)[k]) < .005, `movimiento de ${s.id} en ${d}/${i}`);
      }
    }
  }
});
