// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Liga de una anatomía completa al plano oclusal del caso y movimiento de sus sectores sobre ese plano.
// Puro: corre en navegador y en node. Matrices 4×4 por filas (mat.js).
import { v, mul, apl, invRigida, rotEje, tras } from './mat.js';

// Marco del plano oclusal → mundo. Origen: el punto incisal proyectado al plano.
// X izquierda del paciente, Y normal al plano (hacia la superior), Z anterior sobre el plano. Es la misma
// convención con la que motor.js monta los escaneos, así que lo que se liga al plano se monta igual que ellos.
export function marcoOclusal({ p, n, puntos }) {
  const y = v.uni(n), medio = v.medio(puntos.molar_d, puntos.molar_i);
  let z = v.res(puntos.incisal, medio);
  z = v.res(z, v.esc(y, v.dot(z, y)));
  if (!(v.norma(z) > 1e-6)) throw new Error('Revisa los tres puntos de la arcada');
  z = v.uni(z);
  const x = v.cruz(y, z), o = v.res(puntos.incisal, v.esc(y, v.dot(v.res(puntos.incisal, p), y)));
  return [x[0], y[0], z[0], o[0], x[1], y[1], z[1], o[1], x[2], y[2], z[2], o[2], 0, 0, 0, 1];
}

// Rígida que lleva el montaje del kit al marco del caso: plano sobre plano, incisal sobre incisal y línea media
// sobre línea media. Nunca escala: si la arcada del caso es de otro tamaño, se ve en desajuste().
export const ligaPlano = (kit, caso) => mul(marcoOclusal(caso), invRigida(marcoOclusal(kit)));

// Cuánto difiere la arcada del caso de la del kit una vez ligadas (mm, caso − kit).
export function desajuste(kit, caso) {
  const en = q => { const F = invRigida(marcoOclusal(q)); return k => apl(F, q.puntos[k]); };
  const a = en(kit), b = en(caso), r = {};
  const ancho = f => f('molar_i')[0] - f('molar_d')[0], fondo = f => -(f('molar_i')[2] + f('molar_d')[2]) / 2;
  for (const k of ['molar_d', 'molar_i']) { const p = a(k), q = b(k); r[k + '_mm'] = Math.hypot(q[0] - p[0], q[2] - p[2]); }
  return { ...r, ancho_mm: ancho(b) - ancho(a), fondo_mm: fondo(b) - fondo(a), incisal_sobre_el_plano_mm: b('incisal')[1] - a('incisal')[1] };
}

// 2026-12-18: calota de enfilado (la «calota» o disco cóncavo de laboratorio). Esfera de radio R (Monson,
// 100 mm por omisión) que pasa por el punto incisal y por los dos puntos molares del caso, con el centro en la línea
// media y hacia la superior. Devuelve el casquete como malla en el marco del caso (el de los escaneos), con las dos
// caras, y la esfera para medir: distancia(p) > 0 = el punto queda por encima de la calota (hacia la superior).
export function calotaOclusal(caso, R = 100, { ancho = 72, atras = 14, adelante = 10, paso = 2 } = {}) {
  const F = marcoOclusal(caso), iF = invRigida(F), en = p => apl(iF, p);
  const md = en(caso.puntos.molar_d), mi = en(caso.puntos.molar_i), a = (mi[0] - md[0]) / 2, zm = (md[2] + mi[2]) / 2, ym = (md[1] + mi[1]) / 2;
  // centro (0, yc, zc): a R del incisal (origen) y de los molares (±a, ym, zm)
  const k = (a * a + ym * ym + zm * zm) / 2; // yc·ym + zc·zm = k  y  yc² + zc² = R²
  const d = Math.hypot(ym, zm), t = Math.atan2(zm, ym), c = Math.acos(Math.max(-1, Math.min(1, k / (R * d))));
  const sol = [t + c, t - c].map(f => [R * Math.cos(f), R * Math.sin(f)]).filter(([y]) => y > 0).sort((p, q) => q[0] - p[0]);
  if (!sol.length) throw new Error('La calota no alcanza los molares con ese radio');
  const [yc, zc] = sol[0], centro = apl(F, [0, yc, zc]);
  const xs = [], zs = []; for (let x = -ancho / 2; x <= ancho / 2 + 1e-6; x += paso) xs.push(x); for (let z = zm - atras; z <= adelante + 1e-6; z += paso) zs.push(z);
  const nx = xs.length, nz = zs.length, pos = new Float32Array(nx * nz * 3 * 2), col = new Uint8Array(nx * nz * 3 * 2), idx = [];
  for (const [cara, dy] of [[0, 0], [1, 0.06]]) for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const x = xs[i], z = zs[j], r2 = R * R - x * x - (z - zc) ** 2, y = yc - Math.sqrt(Math.max(0, r2)) + dy, q = apl(F, [x, y, z]), o = ((cara * nz + j) * nx + i) * 3;
    pos.set(q, o); const linea = Math.abs(x) < paso / 2 || Math.abs(z) < 1e-6 || Math.abs(z - zm) < paso / 2; col.set(linea ? [150, 70, 20] : [232, 176, 70], o); }
  for (const [cara, inv] of [[0, false], [1, true]]) for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const b = cara * nz * nx, p = b + j * nx + i, q = p + 1, r = p + nx, s = r + 1; idx.push(...(inv ? [p, q, r, q, s, r] : [p, r, q, q, r, s])); }
  const distancia = p => R - v.norma(v.res(p, centro)); // dentro de la esfera (hacia la superior) = positivo
  return { pos, idx: Uint32Array.from(idx), col, centro, radio: R, distancia };
}

const tramo = (q, a, b) => Array.from({ length: Math.abs(b - a) + 1 }, (_, i) => 10 * q + a + Math.sign(b - a) * i);
export const SECTORES = {
  superior:        { nombre: 'Arcada superior',              fdi: [...tramo(1, 8, 1), ...tramo(2, 1, 8)] },
  anterior_sup:    { nombre: 'Anteriores superiores',        fdi: [...tramo(1, 3, 1), ...tramo(2, 1, 3)] },
  posterior_sup_d: { nombre: 'Posteriores superiores derechos',   fdi: tramo(1, 8, 4) },
  posterior_sup_i: { nombre: 'Posteriores superiores izquierdos', fdi: tramo(2, 4, 8) },
  inferior:        { nombre: 'Arcada inferior',              fdi: [...tramo(4, 8, 1), ...tramo(3, 1, 8)] },
  anterior_inf:    { nombre: 'Anteriores inferiores',        fdi: [...tramo(4, 3, 1), ...tramo(3, 1, 3)] },
  posterior_inf_d: { nombre: 'Posteriores inferiores derechos',   fdi: tramo(4, 8, 4) },
  posterior_inf_i: { nombre: 'Posteriores inferiores izquierdos', fdi: tramo(3, 4, 8) },
};
// Los posteriores de un lado tienen su espejo en el otro. Las arcadas completas y los anteriores cruzan la línea
// media: se mueven en bloque y no tienen espejo.
export const SECTOR_ESPEJO = { posterior_sup_d: 'posterior_sup_i', posterior_sup_i: 'posterior_sup_d', posterior_inf_d: 'posterior_inf_i', posterior_inf_i: 'posterior_inf_d' };
// El mismo movimiento visto en el espejo de la línea media: lateral y giro cambian de signo.
export const espejoSector = mov => Object.fromEntries(Object.entries(mov).map(([k, x]) => [k, (k === 'lateral' || k === 'giro') && x ? -x : x]));
export const LIMITES_SECTOR = { lateral: 3, anterior: 3, altura: 3, giro: 10 };
export const MOV_SECTOR0 = Object.freeze({ lateral: 0, anterior: 0, altura: 0, giro: 0 });

// Movimiento rígido de un sector sobre el plano oclusal. F = marcoOclusal del caso. lateral (+ izquierda),
// anterior y altura (+ hacia la superior) en mm; giro en grados alrededor de la normal del plano, por el pivote.
export function matrizSector(F, mov, pivote) {
  const { lateral, anterior, altura, giro } = { ...MOV_SECTOR0, ...mov };
  const x = [F[0], F[4], F[8]], y = [F[1], F[5], F[9]], z = [F[2], F[6], F[10]];
  const d = v.sum(v.sum(v.esc(x, lateral), v.esc(y, altura)), v.esc(z, anterior));
  return mul(tras(v.sum(pivote, d)), mul(rotEje(y, giro * Math.PI / 180), tras(v.esc(pivote, -1))));
}
