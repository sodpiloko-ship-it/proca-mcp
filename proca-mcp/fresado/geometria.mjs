// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Geometría mínima del fresado: vectores, rotaciones 3x3 y STL. Sin dependencias.
 *  Las mallas son Float32Array con 9 números por triángulo (sopa de triángulos). Milímetros. */
import { readFileSync, writeFileSync } from 'node:fs'

export const suma = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const resta = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const punto = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cruz = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const escala = (a, k) => [a[0] * k, a[1] * k, a[2] * k]
export const largo = (a) => Math.hypot(a[0], a[1], a[2])
export function unidad(a) {
  const l = largo(a)
  if (!(l > 1e-12)) throw new Error('Vector nulo: no tiene dirección.')
  return escala(a, 1 / l)
}
export const grados = (rad) => rad * 180 / Math.PI
export const radianes = (g) => g * Math.PI / 180
export const anguloEntre = (a, b) => Math.acos(Math.max(-1, Math.min(1, punto(unidad(a), unidad(b)))))

// Matrices 3x3 por filas: [m00,m01,m02, m10,m11,m12, m20,m21,m22].
export const IDENT = Object.freeze([1, 0, 0, 0, 1, 0, 0, 0, 1])
export const mulM = (A, B) => {
  const C = new Array(9)
  for (let f = 0; f < 3; f++) for (let c = 0; c < 3; c++) C[f * 3 + c] = A[f * 3] * B[c] + A[f * 3 + 1] * B[3 + c] + A[f * 3 + 2] * B[6 + c]
  return C
}
export const tras = (A) => [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]]
export const apl = (M, p) => [
  M[0] * p[0] + M[1] * p[1] + M[2] * p[2],
  M[3] * p[0] + M[4] * p[1] + M[5] * p[2],
  M[6] * p[0] + M[7] * p[1] + M[8] * p[2],
]
/** Rotación de `ang` radianes alrededor de `eje` (Rodrigues). */
export function rotEje(eje, ang) {
  const [x, y, z] = unidad(eje), c = Math.cos(ang), s = Math.sin(ang), t = 1 - c
  return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c]
}
export const rotX = (a) => rotEje([1, 0, 0], a)
export const rotY = (a) => rotEje([0, 1, 0], a)
export const rotZ = (a) => rotEje([0, 0, 1], a)
/** La rotación más corta que lleva la dirección `a` a la dirección `b`. */
export function rotDesdeHasta(a, b) {
  a = unidad(a); b = unidad(b)
  const c = punto(a, b)
  if (c > 1 - 1e-12) return [...IDENT]
  if (c < -1 + 1e-12) return rotEje(cruz(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]), Math.PI)
  return rotEje(cruz(a, b), Math.acos(c))
}

/** Lee un STL binario o ASCII. Devuelve la sopa de triángulos. */
export function leerSTL(ruta) {
  const b = readFileSync(ruta)
  if (b.length >= 84) {
    const n = b.readUInt32LE(80)
    if (84 + n * 50 === b.length) {
      const tri = new Float32Array(n * 9)
      for (let i = 0, o = 84; i < n; i++, o += 50) for (let k = 0; k < 9; k++) tri[i * 9 + k] = b.readFloatLE(o + 12 + k * 4)
      return tri
    }
  }
  const nums = []
  const re = /vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g
  const txt = b.toString('latin1')
  let m
  while ((m = re.exec(txt))) nums.push(Number(m[1]), Number(m[2]), Number(m[3]))
  if (!nums.length || nums.length % 9) throw new Error(`STL ilegible o incompleto: ${ruta}`)
  return Float32Array.from(nums)
}

/** Escribe un STL binario. Nunca lo llames sobre una ruta que no creaste tú. */
export function escribirSTL(ruta, tri, nombre = 'PROCA fresado') {
  const n = tri.length / 9
  const b = Buffer.alloc(84 + n * 50)
  b.write(nombre.slice(0, 79), 0, 'latin1')
  b.writeUInt32LE(n, 80)
  for (let i = 0, o = 84; i < n; i++, o += 50) {
    const p = i * 9
    const u = [tri[p + 3] - tri[p], tri[p + 4] - tri[p + 1], tri[p + 5] - tri[p + 2]]
    const w = [tri[p + 6] - tri[p], tri[p + 7] - tri[p + 1], tri[p + 8] - tri[p + 2]]
    const nn = cruz(u, w), l = largo(nn) || 1
    b.writeFloatLE(nn[0] / l, o); b.writeFloatLE(nn[1] / l, o + 4); b.writeFloatLE(nn[2] / l, o + 8)
    for (let k = 0; k < 9; k++) b.writeFloatLE(tri[p + k], o + 12 + k * 4)
  }
  writeFileSync(ruta, b)
  return ruta
}

/** p' = M·(s·p) + t para cada vértice. Devuelve una malla nueva. */
export function transformar(tri, M = IDENT, s = 1, t = [0, 0, 0]) {
  const out = new Float32Array(tri.length)
  for (let i = 0; i < tri.length; i += 3) {
    const x = tri[i] * s, y = tri[i + 1] * s, z = tri[i + 2] * s
    out[i] = M[0] * x + M[1] * y + M[2] * z + t[0]
    out[i + 1] = M[3] * x + M[4] * y + M[5] * z + t[1]
    out[i + 2] = M[6] * x + M[7] * y + M[8] * z + t[2]
  }
  return out
}

export function caja(tri) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < tri.length; i += 3) for (let k = 0; k < 3; k++) {
    const v = tri[i + k]
    if (v < min[k]) min[k] = v
    if (v > max[k]) max[k] = v
  }
  return { min, max, centro: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2] }
}

/** Extremos de la malla a lo largo de una dirección unitaria. */
export function extremos(tri, dir) {
  let lo = Infinity, hi = -Infinity
  for (let i = 0; i < tri.length; i += 3) {
    const d = tri[i] * dir[0] + tri[i + 1] * dir[1] + tri[i + 2] * dir[2]
    if (d < lo) lo = d
    if (d > hi) hi = d
  }
  return [lo, hi]
}

export function unir(mallas) {
  const total = mallas.reduce((n, m) => n + m.length, 0)
  const out = new Float32Array(total)
  let o = 0
  for (const m of mallas) { out.set(m, o); o += m.length }
  return out
}
