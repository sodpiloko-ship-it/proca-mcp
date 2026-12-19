// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Datos para fabricar el articulador de ESTE caso: todas las posiciones que su doble bisagra permite a cada cóndilo.
import { bisagras, pose, PARAMS, RAD } from './motor.js';
import { v, apl } from './mat.js';

export const IMPRESION = { esfera: 10, holgura: .15, recorrido: 8, abre: 26 };
// P: parámetros; M/Minf: escaneo→articulador; normal: plano oclusal; poses: [{n, M}] para comprobar choques
export function datosImpreso(P, { M, Minf, normal, poses, opciones = {} }) {
  const o = { ...IMPRESION, ...opciones }, n = 16, s = Array.from({ length: n+1 }, (_, i) => o.recorrido*i/n), r3 = p => p.map(x => +x.toFixed(4));
  const posiciones = { d: s.map(a => s.map(b => r3(bisagras(P, a, b).D))), i: s.map(a => s.map(b => r3(bisagras(P, a, b).I))) };
  // la ranura se ensancha con el Bennett: la esfera crece lo necesario para no salirse (10 a 14 mm)
  const ancho = l => { const x = posiciones[l].flat().map(p => p[0]); return Math.max(...x)-Math.min(...x); }; if (!opciones.esfera) o.esfera = Math.min(14, Math.max(o.esfera, Math.ceil((Math.max(ancho('d'), ancho('i'))+6+1.2)*2)/2));
  const largo = o.recorrido+o.esfera/2+14, e = [o.recorrido, o.recorrido+(largo-o.recorrido)*.5, largo].map(x => bisagras(P, x, x)), pr = s.filter(x => x <= 6).map(x => bisagras(P, x, x)), c = bisagras(P, 0, 0);
  poses = [...poses, ...[12, 17, 22].map(x => ({ n: 'Montaje', M: pose(P, x, x, -22*RAD) }))]; // entrar por el frente, con la boca abierta
  return { esfera: o.esfera, holgura: o.holgura, abre: o.abre, M_sup: M, M_inf: Minf, normal, centro: { d: r3(c.D), i: r3(c.I) }, posiciones, entrada: { d: e.map(x => r3(x.D)), i: e.map(x => r3(x.I)) }, protrusion: { d: pr.map(x => r3(x.D)), i: pr.map(x => r3(x.I)) }, poses, parametros: Object.fromEntries(Object.keys(PARAMS).map(k => [k, P[k].valor])) };
}

// MINI: la esfera va detrás de los molares y su guía sale del movimiento completo del caso.
// resolver(sD, sI) → pose de la mandíbula con los dientes en contacto. dientes: [{fdi, p}] en el marco del articulador
export const MINI = { esfera: 7, holgura: .15, alivio: .04, pared: 2, altura: 13, recorrido: 5, margen: 1.8 };
export function datosMini(P, { M, Minf, plano, incisal, molares, dientes = [], resolver, opciones = {} }) {
  const o = { ...MINI, ...opciones }, n = v.uni(plano.n), x = v.uni(v.res([1, 0, 0], v.esc(n, n[0]))), z = v.cruz(x, n), org = v.sum(plano.p, v.esc(x, -plano.p[0]/x[0])), O = [...x, -v.dot(x, org), ...n, -v.dot(n, org), ...z, -v.dot(z, org), 0, 0, 0, 1];
  const ancho = f => ({ 6: 5.2, 7: 5, 8: 4.8 })[f%10] || 3.5, at = dientes.map(d => ({ ...d, q: apl(O, d.p) })), mol = molares.map(p => apl(O, p)); // corte justo detrás del último diente de cualquiera de las dos arcadas
  const corte = (at.length ? Math.min(...at.map(d => d.q[2]-ancho(d.fdi))) : Math.min(...mol.map(p => p[2])))-1.5, ult = at.filter(d => d.fdi > 30).sort((a, b) => a.q[2]-b.q[2]).slice(0, 2), med = ult.length ? ult.reduce((s, d) => s+Math.abs(d.q[0]), 0)/ult.length : (Math.abs(mol[0][0])+Math.abs(mol[1][0]))/2;
  const k = 8, s = Array.from({ length: k+1 }, (_, i) => o.recorrido*i/k), malla = []; for (const a of s) for (const b of s) malla.push(resolver(a, b).map(q => +q.toFixed(7)));
  const ref = at.filter(d => d.fdi%10 > 3).map(d => d.p); return { tipo: 'mini', ...o, dientes: at.map(d => ({ arcada: d.fdi > 30 ? 'inferior' : 'superior', x: +d.q[0].toFixed(2), z: +d.q[2].toFixed(2), r: d.fdi > 30 && d.fdi%10 < 3 ? 2.7 : ({ 1: 4, 2: 3.4, 3: 3.6 })[d.fdi%10] || ancho(d.fdi)+.9 })), M_sup: M, M_inf: Minf, oclusal: O, corte_z: corte, x: Math.max(17, Math.min(26, med)), malla: malla.flat(), malla_n: [k+1, k+1], incisal, molares: ref.length ? ref : molares, parametros: Object.fromEntries(Object.keys(PARAMS).map(q => [q, P[q].valor])) };
}
