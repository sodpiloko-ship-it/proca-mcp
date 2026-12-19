// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'

/**
 * Estimación de curvatura por punto a partir de una nube (posiciones + normales).
 *
 * Para cada punto se ajusta una cuádrica local (la altura sobre el plano tangente
 * como función de las coordenadas tangenciales) por mínimos cuadrados sobre sus
 * k-vecinos. La segunda forma fundamental II = [[c_aa, c_ab],[c_ab, c_bb]] tiene
 * por valores propios las **curvaturas principales** k1, k2. De ahí:
 *   - curvatura media H = (k1+k2)/2
 *   - curvatura gaussiana K = k1·k2   (K<0 ⇒ SILLA → interproximal; K>0 ⇒ cúspide/fosa)
 *
 * Trabaja sobre la muestra de puntos (no la topología), usando una rejilla
 * uniforme para los vecinos → no necesita índices de la malla.
 */

export interface CurvatureField {
  k1: Float32Array // curvatura principal mayor (con signo)
  k2: Float32Array // curvatura principal menor (con signo)
  valid: Uint8Array // 1 si el ajuste tuvo suficientes vecinos
}

/** Rejilla uniforme para k-vecinos más cercanos sobre una nube de puntos. */
export class KGrid {
  private pts: Float32Array
  private count: number
  private cell: number
  private min = new THREE.Vector3()
  private nx = 1
  private ny = 1
  private nz = 1
  private grid = new Map<number, number[]>()
  private scratch: number[] = [] // candidatos del k-NN (reutilizado, sin alocar por consulta)
  diag = 1

  constructor(points: Float32Array) {
    this.pts = points
    this.count = points.length / 3
    const box = new THREE.Box3()
    const v = new THREE.Vector3()
    for (let i = 0; i < this.count; i++) {
      box.expandByPoint(v.set(points[i * 3], points[i * 3 + 1], points[i * 3 + 2]))
    }
    this.min.copy(box.min)
    const size = box.getSize(new THREE.Vector3())
    this.diag = size.length() || 1
    // Los datos son una SUPERFICIE 2D: con resolución ~cbrt(n) las celdas quedan
    // densísimas (muchos puntos por celda) y el k-NN se vuelve lentísimo. Para
    // superficie, ~sqrt(n) deja ~1 punto por celda ocupada → consultas rápidas.
    const res = Math.min(256, Math.max(16, Math.round(Math.sqrt(this.count))))
    this.cell = Math.max(this.diag / res, 1e-6)
    this.nx = Math.max(1, Math.ceil(size.x / this.cell) + 1)
    this.ny = Math.max(1, Math.ceil(size.y / this.cell) + 1)
    this.nz = Math.max(1, Math.ceil(size.z / this.cell) + 1)
    for (let i = 0; i < this.count; i++) {
      const k = this.cellKey(points[i * 3], points[i * 3 + 1], points[i * 3 + 2])
      let arr = this.grid.get(k)
      if (!arr) this.grid.set(k, (arr = []))
      arr.push(i)
    }
  }

  private cellIndex(x: number, y: number, z: number): [number, number, number] {
    return [
      Math.floor((x - this.min.x) / this.cell),
      Math.floor((y - this.min.y) / this.cell),
      Math.floor((z - this.min.z) / this.cell)
    ]
  }
  private cellKey(x: number, y: number, z: number): number {
    const [ix, iy, iz] = this.cellIndex(x, y, z)
    return (ix * this.ny + iy) * this.nz + iz
  }

  /** Índices de los `k` vecinos más cercanos al punto índice `qi` (excluye a sí mismo). */
  knn(qi: number, k: number, out: number[]): number {
    const x = this.pts[qi * 3], y = this.pts[qi * 3 + 1], z = this.pts[qi * 3 + 2]
    const cx = Math.floor((x - this.min.x) / this.cell)
    const cy = Math.floor((y - this.min.y) / this.cell)
    const cz = Math.floor((z - this.min.z) / this.cell)
    // Recolecta candidatos en un buffer REUTILIZADO (sin alocar por consulta).
    const cand = this.scratch
    cand.length = 0
    const rMax = Math.max(this.nx, this.ny, this.nz)
    for (let r = 0; r <= rMax; r++) {
      for (let ix = cx - r; ix <= cx + r; ix++) {
        for (let iy = cy - r; iy <= cy + r; iy++) {
          const base = (ix * this.ny + iy) * this.nz
          for (let iz = cz - r; iz <= cz + r; iz++) {
            if (r > 0 && Math.abs(ix - cx) !== r && Math.abs(iy - cy) !== r && Math.abs(iz - cz) !== r) continue
            const arr = this.grid.get(base + iz)
            if (!arr) continue
            for (let a = 0; a < arr.length; a++) if (arr[a] !== qi) cand.push(arr[a])
          }
        }
      }
      // Con ~1 punto/celda (superficie), k·2 candidatos + una cáscara basta.
      if (cand.length >= k * 2 && r >= 1) break
    }
    cand.sort((a, b) => this.d2(qi, a) - this.d2(qi, b))
    const n = Math.min(k, cand.length)
    for (let i = 0; i < n; i++) out[i] = cand[i]
    return n
  }

  private d2(a: number, b: number): number {
    const dx = this.pts[a * 3] - this.pts[b * 3]
    const dy = this.pts[a * 3 + 1] - this.pts[b * 3 + 1]
    const dz = this.pts[a * 3 + 2] - this.pts[b * 3 + 2]
    return dx * dx + dy * dy + dz * dz
  }
}

/** Resuelve un sistema 5×5 (eliminación gaussiana con pivoteo parcial). */
function solve5(A: Float64Array, b: Float64Array): number[] | null {
  const m = new Float64Array(A)
  const v = new Float64Array(b)
  let scale = 0
  for (let i = 0; i < 25; i++) scale = Math.max(scale, Math.abs(A[i]))
  const tol = scale * 1e-12 + 1e-300
  for (let col = 0; col < 5; col++) {
    let piv = col
    let max = Math.abs(m[col * 5 + col])
    for (let r = col + 1; r < 5; r++) {
      const val = Math.abs(m[r * 5 + col])
      if (val > max) { max = val; piv = r }
    }
    if (max < tol) return null
    if (piv !== col) {
      for (let kk = 0; kk < 5; kk++) {
        const t = m[col * 5 + kk]; m[col * 5 + kk] = m[piv * 5 + kk]; m[piv * 5 + kk] = t
      }
      const tb = v[col]; v[col] = v[piv]; v[piv] = tb
    }
    const d = m[col * 5 + col]
    for (let r = 0; r < 5; r++) {
      if (r === col) continue
      const f = m[r * 5 + col] / d
      if (f === 0) continue
      for (let kk = col; kk < 5; kk++) m[r * 5 + kk] -= f * m[col * 5 + kk]
      v[r] -= f * v[col]
    }
  }
  const x: number[] = new Array(5)
  for (let i = 0; i < 5; i++) x[i] = v[i] / m[i * 5 + i]
  return x
}

/** Valores propios de una simétrica 2×2 [[a,b],[b,c]] (mayor, menor). */
function eig2(a: number, b: number, c: number): [number, number] {
  const tr = a + c
  const det = a * c - b * b
  const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det))
  return [tr / 2 + disc, tr / 2 - disc]
}

/**
 * Estima k1,k2 por punto. `k` vecinos por ajuste (16–24 va bien). Devuelve
 * curvaturas en unidades de 1/longitud (mismas que la nube en mundo).
 */
export function estimateCurvature(
  positions: Float32Array,
  normals: Float32Array,
  grid: KGrid,
  k = 18
): CurvatureField {
  const n = positions.length / 3
  const k1 = new Float32Array(n)
  const k2 = new Float32Array(n)
  const valid = new Uint8Array(n)
  const nbr: number[] = new Array(k)
  const u = new THREE.Vector3()
  const vv = new THREE.Vector3()
  const nrm = new THREE.Vector3()
  const d = new THREE.Vector3()
  const ref = new THREE.Vector3()
  // Buffers reutilizados (sin alocar por punto → mucho menos GC en mallas grandes).
  const AtA = new Float64Array(25)
  const Atb = new Float64Array(5)
  const f = new Float64Array(5)

  for (let i = 0; i < n; i++) {
    const got = grid.knn(i, k, nbr)
    if (got < 6) { valid[i] = 0; continue }
    const px = positions[i * 3], py = positions[i * 3 + 1], pz = positions[i * 3 + 2]
    nrm.set(normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2])
    if (nrm.lengthSq() < 1e-12) { valid[i] = 0; continue }
    nrm.normalize()
    // Marco tangente (u,v) ⟂ n.
    ref.set(1, 0, 0)
    if (Math.abs(nrm.x) > 0.9) ref.set(0, 1, 0)
    u.copy(ref).addScaledVector(nrm, -ref.dot(nrm)).normalize()
    vv.crossVectors(nrm, u).normalize()

    AtA.fill(0)
    Atb.fill(0)
    // Sistema normal del ajuste h = c0·a + c1·b + c2·a²/2 + c3·a·b + c4·b²/2.
    for (let j = 0; j < got; j++) {
      const q = nbr[j]
      d.set(positions[q * 3] - px, positions[q * 3 + 1] - py, positions[q * 3 + 2] - pz)
      const a = d.dot(u)
      const b = d.dot(vv)
      const h = d.dot(nrm)
      f[0] = a
      f[1] = b
      f[2] = 0.5 * a * a
      f[3] = a * b
      f[4] = 0.5 * b * b
      for (let r = 0; r < 5; r++) {
        Atb[r] += f[r] * h
        for (let cc = 0; cc < 5; cc++) AtA[r * 5 + cc] += f[r] * f[cc]
      }
    }
    const sol = solve5(AtA, Atb)
    if (!sol) { valid[i] = 0; continue }
    // II = [[c2, c3],[c3, c4]] → curvaturas principales = valores propios.
    const [e1, e2] = eig2(sol[2], sol[3], sol[4])
    k1[i] = e1
    k2[i] = e2
    valid[i] = 1
  }
  return { k1, k2, valid }
}

export function curvatureFeatureLocks(
  positions: Float32Array,
  normals: Float32Array,
  edge: number,
  percentile = 0.8
): Uint8Array | null {
  if (positions.length / 3 < 16) return null
  const cur = estimateCurvature(positions, normals, new KGrid(positions), 18)
  const n = cur.k1.length
  const values: number[] = []
  for (let i = 0; i < n; i++) {
    if (cur.valid[i]) values.push(Math.max(Math.abs(cur.k1[i]), Math.abs(cur.k2[i])))
  }
  if (values.length === 0) return null
  values.sort((a, b) => a - b)
  const p50 = values[Math.floor(values.length * 0.5)]
  const pHi = values[Math.floor(values.length * Math.max(0.5, Math.min(0.98, percentile)))]
  if (pHi < Math.max(p50 * 1.5, p50 + 1e-6)) return null
  const locks = new Uint8Array(n)
  let any = 0
  for (let i = 0; i < n; i++) {
    const k = cur.valid[i] ? Math.max(Math.abs(cur.k1[i]), Math.abs(cur.k2[i])) : 0
    const target = 1 / Math.sqrt(Math.max(k, 1e-6))
    if (k >= pHi || target < edge * 1.35) {
      locks[i] = 1
      any++
    }
  }
  return any ? locks : null
}
