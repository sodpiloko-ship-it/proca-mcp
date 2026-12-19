// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// MOTOR DE LA DOBLE BISAGRA
// Marco del articulador (mm): origen en el punto medio intercondilar; +X izquierda del paciente; +Y craneal; +Z anterior.
// El maxilar es fijo. La mandíbula es un cuerpo rígido con DOS bisagras independientes: cada cóndilo gira y además
// se traslada por su propia trayectoria (inclinación condílea, Bennett, desplazamiento lateral inmediato o curva medida).
import { v, mul, apl, deEjes, rotEje, tras, invRigida } from './mat.js';
export const RAD = Math.PI/180;

export const FUENTES = {
  promedio: { nombre: 'Promedio', real: false }, manual: { nombre: 'Capturado a mano', real: true },
  escaneo: { nombre: 'Estimado del escaneo', real: false }, registro: { nombre: 'Registro de mordida', real: true },
  cbct: { nombre: 'Medido en CBCT', real: true }, ia: { nombre: 'Propuesto por la IA', real: false },
};
// Definición única de parámetros: la usan la interfaz, la validación de lo que propone el LLM y las pruebas.
export const PARAMS = {
  dic:       { nombre: 'Distancia intercondilar', u: 'mm', min: 80, max: 140, paso: 0.5, def: 110, grupo: 'montaje' },
  bonwill:   { nombre: 'Lado de Bonwill (cóndilo–incisal)', u: 'mm', min: 80, max: 130, paso: 0.5, def: 110, grupo: 'montaje' },
  balkwill:  { nombre: 'Ángulo de Balkwill', u: '°', min: 10, max: 40, paso: 0.5, def: 25, grupo: 'montaje' },
  cant:      { nombre: 'Plano oclusal respecto a Frankfort', u: '°', min: -5, max: 25, paso: 0.5, def: 10, grupo: 'montaje' },
  sci_d:     { nombre: 'Inclinación condílea derecha', u: '°', min: 0, max: 75, paso: 0.5, def: 33, grupo: 'condilo_d' },
  sci_i:     { nombre: 'Inclinación condílea izquierda', u: '°', min: 0, max: 75, paso: 0.5, def: 33, grupo: 'condilo_i' },
  bennett_d: { nombre: 'Bennett derecho', u: '°', min: 0, max: 30, paso: 0.5, def: 15, grupo: 'condilo_d' },
  bennett_i: { nombre: 'Bennett izquierdo', u: '°', min: 0, max: 30, paso: 0.5, def: 15, grupo: 'condilo_i' },
  iss_d:     { nombre: 'Desplazamiento inmediato derecho', u: 'mm', min: 0, max: 4, paso: 0.1, def: 0, grupo: 'condilo_d' },
  iss_i:     { nombre: 'Desplazamiento inmediato izquierdo', u: 'mm', min: 0, max: 4, paso: 0.1, def: 0, grupo: 'condilo_i' },
  pasador:   { nombre: 'Pasador incisal (aumento de DVO)', u: 'mm', min: 0, max: 15, paso: 0.1, def: 0, grupo: 'guia' },
};
export const ESTANDARES = {
  promedio: { nombre: 'Estándar promedio', nota: 'Bonwill 110 mm · condílea 33° · Bennett 15°',
    valores: Object.fromEntries(Object.entries(PARAMS).map(([k, p]) => [k, p.def])) },
  plano: { nombre: 'Bisagra simple', nota: 'Sin guía condílea: solo abre y cierra',
    valores: { sci_d: 0, sci_i: 0, bennett_d: 0, bennett_i: 0, iss_d: 0, iss_i: 0 } },
};
export const paramsDef = () => Object.fromEntries(Object.entries(PARAMS).map(([k, p]) => [k, { valor: p.def, fuente: 'promedio' }]));
export function validarParam(clave, valor) {
  const p = PARAMS[clave]; if (!p) return { ok: false, error: `No existe el parámetro «${clave}»` };
  if (typeof valor !== 'number' || !Number.isFinite(valor)) return { ok: false, error: `${p.nombre}: se necesita un número` };
  if (valor < p.min || valor > p.max) return { ok: false, error: `${p.nombre}: ${valor} está fuera del rango ${p.min}–${p.max} ${p.u}` };
  return { ok: true };
}
const val = (P, k) => P[k]?.valor ?? PARAMS[k].def;

// Trayectoria de un cóndilo en su plano parasagital. s = recorrido (mm, + anterior). Devuelve [y, z].
export function trayecto(P, lado, s) {
  const curva = P['curva_'+lado]?.valor;
  if (curva?.length > 1 && s > 0) {
    let acum = 0;
    for (let i = 1; i < curva.length; i++) {
      const dz = curva[i][0]-curva[i-1][0], dy = curva[i][1]-curva[i-1][1], l = Math.hypot(dz, dy);
      if (acum+l >= s || i === curva.length-1) { const t = (s-acum)/l; return [curva[i-1][1]+dy*t, curva[i-1][0]+dz*t]; }
      acum += l;
    }
  }
  const a = val(P, 'sci_'+lado)*RAD;
  return [-s*Math.sin(a), s*Math.cos(a)];
}
// Corrimiento medial del cóndilo orbitante (Bennett progresivo + inmediato, este último se agota en ~1 mm de recorrido)
export const lateral = (P, lado, d) => d <= 0 ? 0 :
  val(P, 'iss_'+lado)*(1-Math.exp(-d/0.4)) + d*Math.cos(val(P,'sci_'+lado)*RAD)*Math.tan(val(P,'bennett_'+lado)*RAD);

// Posición de las dos bisagras para un recorrido (sD, sI). La distancia entre cóndilos SIEMPRE se conserva (hueso rígido).
export function bisagras(P, sD, sI) {
  const h = val(P, 'dic')/2, [yD, zD] = trayecto(P, 'd', sD), [yI, zI] = trayecto(P, 'i', sI);
  const ancho = Math.sqrt(Math.max(1, 4*h*h-(yD-yI)**2-(zD-zI)**2));
  let xD, xI;
  if (sD > sI) { xD = -h+lateral(P, 'd', sD-sI); xI = xD+ancho; }       // orbita el derecho (trabaja el izquierdo)
  else if (sI > sD) { xI = h-lateral(P, 'i', sI-sD); xD = xI-ancho; }   // orbita el izquierdo (trabaja el derecho)
  else { xD = -ancho/2; xI = ancho/2; }
  return { D: [xD, yD, zD], I: [xI, yI, zI] };
}
// Marco móvil del eje que pasa por ambos cóndilos, sin rotación de apertura. Mandíbula(local) → articulador.
export function marcoEje(b) {
  const x = v.uni(v.res(b.I, b.D)), z0 = [0, 0, 1], y = v.uni(v.cruz(z0, x)), z = v.cruz(x, y), o = v.medio(b.D, b.I);
  return [x[0], y[0], z[0], o[0], x[1], y[1], z[1], o[1], x[2], y[2], z[2], o[2], 0, 0, 0, 1];
}
// theta > 0 CIERRA, theta < 0 ABRE (rad). Giro sobre el eje bicondilar.
export const pose = (P, sD, sI, theta) => mul(marcoEje(bisagras(P, sD, sI)), rotEje([1, 0, 0], -theta));

// Montaje promedio: triángulo de Bonwill + Balkwill sobre el plano oclusal del escaneo
export function montajePromedio(puntos, normal, P) {
  const mm = v.medio(puntos.molar_d, puntos.molar_i), n = v.uni(normal);
  let a = v.res(puntos.incisal, mm); a = v.uni(v.res(a, v.esc(n, v.dot(a, n))));
  const x = v.cruz(n, a), dic = val(P,'dic'), B = val(P,'balkwill')*RAD, c = val(P,'cant')*RAD;
  const h = Math.sqrt(Math.max(400, val(P,'bonwill')**2-(dic/2)**2));
  const o = v.sum(puntos.incisal, v.sum(v.esc(a, -h*Math.cos(B)), v.esc(n, h*Math.sin(B))));
  const z = v.sum(v.esc(a, Math.cos(c)), v.esc(n, Math.sin(c))), y = v.res(v.esc(n, Math.cos(c)), v.esc(a, Math.sin(c)));
  return deEjes(x, y, z, o);
}
// Montaje con cóndilos medidos (CBCT): eje real. frank = [porion, orbital] opcional para la horizontal de Frankfort.
export function montajeCondilos(cD, cI, anterior, frank) {
  const x = v.uni(v.res(cI, cD)), o = v.medio(cD, cI);
  let z = frank ? v.res(frank[1], frank[0]) : anterior;
  z = v.uni(v.res(z, v.esc(x, v.dot(z, x))));
  return deEjes(x, v.cruz(z, x), z, o);
}
export function ajusteFino(m, aj) { // corrección manual: traslación y giros alrededor del incisal o del origen
  if (!aj) return m;
  const g = mul(rotEje([0,1,0], (aj.ry||0)*RAD), mul(rotEje([1,0,0], (aj.rx||0)*RAD), rotEje([0,0,1], (aj.rz||0)*RAD)));
  return mul(tras([aj.x||0, aj.y||0, aj.z||0]), mul(g, m));
}
// Qué tan abierta está la boca: distancia vertical en el punto incisal
export const movIncisal = (M, inc) => v.res(apl(M, inc), inc);
// Ángulo de apertura que produce `mm` de separación en el incisal
export const mmAAngulo = (mm, inc) => 2*Math.asin(Math.min(1, mm/2/Math.hypot(inc[1], inc[2])));

// De un registro excéntrico (la inferior escaneada en otra posición) a ajustes condíleos.
// M = movimiento rígido de la mandíbula en el marco del articulador.
export function deRegistro(tipo, M, P) {
  const h = val(P,'dic')/2, res = [], D = v.res(apl(M, [-h,0,0]), [-h,0,0]), I = v.res(apl(M, [h,0,0]), [h,0,0]);
  const angulo = d => Math.atan2(-d[1], d[2])/RAD, rec = d => Math.hypot(d[1], d[2]);
  const avisos = [];
  const pon = (k, x) => { const r = validarParam(k, Math.round(x*10)/10); if (r.ok) res.push({ param: k, valor: Math.round(x*10)/10 }); else avisos.push(r.error); };
  const minimo = 2;
  if (tipo === 'protrusiva') {
    for (const [l, d] of [['d', D], ['i', I]]) if (rec(d) >= minimo) pon('sci_'+l, angulo(d)); else avisos.push(`El cóndilo ${l==='d'?'derecho':'izquierdo'} avanzó ${rec(d).toFixed(1)} mm: con menos de ${minimo} mm el ángulo no es fiable`);
  } else {
    const l = tipo === 'lateral_d' ? 'i' : 'd', d = l === 'i' ? I : D; // en lateral derecha orbita el izquierdo
    if (rec(d) < minimo) avisos.push(`El cóndilo orbitante avanzó ${rec(d).toFixed(1)} mm: hace falta una lateralidad más amplia`);
    else { const med = l === 'i' ? -d[0] : d[0]; pon('bennett_'+l, Math.max(0, Math.atan2(med, d[2])/RAD)); }
  }
  return { valores: res, avisos, condilos: { D, I } };
}
export { mul, apl, invRigida };
