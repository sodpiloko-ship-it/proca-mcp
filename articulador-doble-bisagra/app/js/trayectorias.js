// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// TRAYECTORIAS DE LOS CÓNDILOS (2026-12-18). Primero se trazan; después el articulador impreso se construye sobre ellas.
// Primero se trazan las trayectorias y despues se construye el articulador.
//
// Se trazan con la doble bisagra del caso (motor.js: inclinación condílea, Bennett, desplazamiento inmediato, distancia
// intercondilar y, si existe, la curva de la eminencia medida en el CBCT). No entra ningún diente: es el movimiento del
// cóndilo, independiente de la oclusión. Marco del articulador: origen intercondilar, +X izquierda, +Y craneal, +Z anterior.
//
// Por cóndilo, tres curvas:
//   protrusiva     los dos cóndilos avanzan igual
//   laterotrusiva  el cóndilo de trabajo (lateralidad hacia su lado): casi sólo se desplaza hacia afuera
//   mediotrusiva   el cóndilo de balance (lateralidad hacia el otro lado): avanza, baja y se mete (Bennett)
import { bisagras, marcoEje, PARAMS, FUENTES } from './motor.js';

export const TRAYECTORIAS = { recorrido: 6, paso: 0.25 };
export const ESQUEMA_TRAYECTORIAS = 'proca-trayectorias-condilo.v1';
// Igual que EXCURSIONES de oclusion.js: cuánto avanza cada cóndilo por mm de excursión
const EXC = { protrusiva: { d: 1, i: 1 }, lateral_d: { d: 0, i: 1 }, lateral_i: { d: 1, i: 0 } };
// Qué excursión produce cada curva de cada cóndilo
export const CURVAS = {
  d: { protrusiva: 'protrusiva', laterotrusiva: 'lateral_d', mediotrusiva: 'lateral_i' },
  i: { protrusiva: 'protrusiva', laterotrusiva: 'lateral_i', mediotrusiva: 'lateral_d' },
};
const LADO = { d: 'D', i: 'I' }, r4 = p => p.map(x => +x.toFixed(4)), grados = r => +(r * 180 / Math.PI).toFixed(2);
const PROPIOS = l => ['sci_' + l, 'bennett_' + l, 'iss_' + l, 'dic'];

// Medidas de una curva respecto a su inicio. medial = +1 si hacia +X es hacia la línea media (cóndilo derecho).
function medidas(pts, medial) {
  const a = pts[0], b = pts.at(-1), d = b.map((x, k) => x - a[k]);
  let largo = 0; for (let k = 1; k < pts.length; k++) largo += Math.hypot(...pts[k].map((x, j) => x - pts[k - 1][j]));
  return {
    desplazamiento: r4(d), largo: +largo.toFixed(3),
    inclinacion: grados(Math.atan2(-d[1], d[2])),            // sagital, respecto a +Z del articulador (bajando = positivo)
    horizontal: grados(Math.atan2(medial * d[0], d[2])),     // en planta, hacia la línea media = positivo (Bennett en la mediotrusiva)
    hacia_adentro_mm: +(medial * d[0]).toFixed(3), baja_mm: +(-d[1]).toFixed(3), avanza_mm: +d[2].toFixed(3),
  };
}

// P: parámetros del caso (motor.js). caso: { montaje: 'cbct'|'promedio', condilos } solo para decir de dónde salió cada dato.
export function trazarTrayectorias(P, { recorrido = TRAYECTORIAS.recorrido, paso = TRAYECTORIAS.paso, caso = {} } = {}) {
  const n = Math.max(2, Math.round(recorrido / paso)), s = Array.from({ length: n + 1 }, (_, k) => +(k * recorrido / n).toFixed(4));
  const excursiones = {};
  for (const [k, e] of Object.entries(EXC)) excursiones[k] = s.map(x => {
    const b = bisagras(P, e.d * x, e.i * x);
    return { s: x, sD: e.d * x, sI: e.i * x, D: r4(b.D), I: r4(b.I), E: marcoEje(b).map(q => +q.toFixed(7)) };
  });
  const fuente = k => { const f = P[k]?.fuente || 'promedio'; return { valor: P[k]?.valor ?? PARAMS[k]?.def, fuente: f, nombre: FUENTES[f]?.nombre || f, real: !!FUENTES[f]?.real }; };
  const lados = {};
  for (const l of ['d', 'i']) {
    const medial = l === 'd' ? 1 : -1, c = {}, curva = P['curva_' + l]?.valor;
    for (const [nom, ex] of Object.entries(CURVAS[l])) {
      const pts = excursiones[ex].map(q => q[LADO[l]]);
      c[nom] = { excursion: ex, s, puntos: pts, medidas: medidas(pts, medial) };
    }
    lados[l] = {
      nombre: l === 'd' ? 'Cóndilo derecho' : 'Cóndilo izquierdo', centro: excursiones.protrusiva[0][LADO[l]], ...c,
      datos: Object.fromEntries(PROPIOS(l).map(k => [k, fuente(k)])),
      eminencia: curva?.length > 1 ? { fuente: fuente('curva_' + l).fuente, puntos: curva.length } : null,
    };
  }
  const usados = ['dic', 'sci_d', 'sci_i', 'bennett_d', 'bennett_i', 'iss_d', 'iss_i'], reales = usados.filter(k => fuente(k).real);
  return {
    esquema: ESQUEMA_TRAYECTORIAS, creado: new Date().toISOString(),
    marco: 'articulador: mm, origen en el punto medio intercondilar, +X izquierda del paciente, +Y craneal, +Z anterior; el maxilar es fijo',
    recorrido, paso: +(recorrido / n).toFixed(4), muestras: n + 1,
    origen: {
      montaje: caso.montaje || 'promedio', condilos_cbct: !!(caso.condilos?.d && caso.condilos?.i),
      medidos: reales, promedio: usados.filter(k => !fuente(k).real),
      resumen: reales.length === usados.length ? 'medido' : reales.length ? 'mixto' : 'promedio',
      nota: 'Trazadas con la doble bisagra del caso, sin dientes: no dependen de la oclusión.',
    },
    parametros: Object.fromEntries(Object.keys(PARAMS).map(k => [k, fuente(k)])),
    lados, excursiones,
  };
}

// Curva de una trayectoria como tubo (para la capa de la página). pts en el marco del articulador.
export function tuboTrayectoria(pts, r = 0.45, lados = 10) {
  const n = pts.length, pos = new Float32Array(n * lados * 3), idx = [];
  for (let k = 0; k < n; k++) {
    const a = pts[Math.max(0, k - 1)], b = pts[Math.min(n - 1, k + 1)];
    let t = b.map((x, j) => x - a[j]); const lt = Math.hypot(...t) || 1; t = t.map(x => x / lt);
    const ref = Math.abs(t[1]) < .9 ? [0, 1, 0] : [1, 0, 0];
    let u = [t[1] * ref[2] - t[2] * ref[1], t[2] * ref[0] - t[0] * ref[2], t[0] * ref[1] - t[1] * ref[0]]; const lu = Math.hypot(...u); u = u.map(x => x / lu);
    const w = [t[1] * u[2] - t[2] * u[1], t[2] * u[0] - t[0] * u[2], t[0] * u[1] - t[1] * u[0]];
    for (let j = 0; j < lados; j++) { const f = 2 * Math.PI * j / lados, c = Math.cos(f) * r, s = Math.sin(f) * r; pos.set([0, 1, 2].map(q => pts[k][q] + u[q] * c + w[q] * s), (k * lados + j) * 3); }
  }
  for (let k = 0; k < n - 1; k++) for (let j = 0; j < lados; j++) { const a = k * lados + j, b = k * lados + (j + 1) % lados, c = a + lados, d = b + lados; idx.push(a, c, b, b, c, d); }
  return { pos, idx: Uint32Array.from(idx) };
}
// Las seis curvas en una sola malla con color por tipo (vértices de color en 0..255, como espera escena.js)
export const COLOR_CURVA = { protrusiva: [40, 150, 70], laterotrusiva: [214, 120, 20], mediotrusiva: [150, 60, 170] };
export function mallaTrayectorias(T, r = 0.45) {
  const partes = [];
  for (const l of ['d', 'i']) for (const k of Object.keys(COLOR_CURVA)) partes.push([tuboTrayectoria(T.lados[l][k].puntos, r), COLOR_CURVA[k]]);
  const nv = partes.reduce((a, [m]) => a + m.pos.length, 0), ni = partes.reduce((a, [m]) => a + m.idx.length, 0), pos = new Float32Array(nv), col = new Uint8Array(nv), idx = new Uint32Array(ni);
  let ov = 0, oi = 0;
  for (const [m, c] of partes) { pos.set(m.pos, ov); for (let k = 0; k < m.pos.length; k += 3) col.set(c, ov + k); idx.set(m.idx.map(x => x + ov / 3), oi); ov += m.pos.length; oi += m.idx.length; }
  return { pos, idx, col };
}

// Entrada del Mini por trayectorias (impreso_trayectorias.py). Las guías salen SOLO de T; los dientes no intervienen.
export const MINI_TRAYECTORIAS = { esfera: 6, holgura: 0.15, holgura_guia: 0.02, ancho: null, abre: 30, cierra: 3 };
export function datosMiniTrayectorias(T, { M, Minf, normal, incisal, opciones = {} }) {
  const o = { ...MINI_TRAYECTORIAS, ...opciones };
  return { tipo: 'trayectorias', trayectorias: T, M_sup: M, M_inf: Minf, normal, incisal, esfera: o.esfera, holgura: o.holgura, holgura_guia: o.holgura_guia,
    ancho: o.ancho || T.parametros.dic.valor, abre: o.abre, cierra: o.cierra, parametros: Object.fromEntries(Object.entries(T.parametros).map(([k, x]) => [k, x.valor])) };
}
