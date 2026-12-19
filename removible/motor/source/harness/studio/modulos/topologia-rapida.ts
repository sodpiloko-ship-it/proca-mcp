// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/**
 * Primitivas de topologia con claves numericas y arreglos tipados (sin cadenas en Map/Set).
 * Misma semantica que las versiones con `${a}:${b}` que reemplazan, ~10x mas rapidas con mallas
 * de cientos de miles de triangulos (un escaneo real ronda 385 mil).
 */

function nextPow2(n: number): number {
  let p = 16
  while (p < n) p *= 2
  return p
}

function mixHash(a: number, b: number): number {
  let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b)) >>> 0
  h ^= h >>> 15
  h = Math.imul(h, 0x2c1b3c6d) >>> 0
  h ^= h >>> 12
  return h >>> 0
}

export type EdgeTable = {
  /** Aristas distintas, en orden de primera aparicion. */
  size: number
  /** Extremos de la primera orientacion vista. */
  u: Uint32Array
  v: Uint32Array
  /** Caras que usan la arista (satura en 255). */
  count: Uint8Array
}

/**
 * Cuenta las aristas no dirigidas de una malla indexada. `skipDegenerate` ignora u === v
 * (como boundaryAnalysis del worker); sin el, las cuenta (como meshTopology).
 */
export function buildEdgeTable(indices: ArrayLike<number>, skipDegenerate: boolean): EdgeTable {
  const triangleIndexCount = indices.length - (indices.length % 3)
  const slots = nextPow2(triangleIndexCount * 2)
  const mask = slots - 1
  const table = new Int32Array(slots)
  const eu = new Uint32Array(triangleIndexCount)
  const ev = new Uint32Array(triangleIndexCount)
  const ec = new Uint8Array(triangleIndexCount)
  let size = 0
  for (let i = 0; i < triangleIndexCount; i += 3) {
    const a = indices[i]
    const b = indices[i + 1]
    const c = indices[i + 2]
    for (let e = 0; e < 3; e++) {
      const x = e === 0 ? a : e === 1 ? b : c
      const y = e === 0 ? b : e === 1 ? c : a
      if (skipDegenerate && x === y) continue
      const lo = x < y ? x : y
      const hi = x < y ? y : x
      let slot = mixHash(lo, hi) & mask
      for (;;) {
        const entry = table[slot]
        if (entry === 0) {
          eu[size] = x
          ev[size] = y
          ec[size] = 1
          size++
          table[slot] = size
          break
        }
        const k = entry - 1
        const ku = eu[k]
        const kv = ev[k]
        if ((ku === lo && kv === hi) || (ku === hi && kv === lo)) {
          if (ec[k] < 255) ec[k]++
          break
        }
        slot = (slot + 1) & mask
      }
    }
  }
  return { size, u: eu, v: ev, count: ec }
}

/** First numerically identical Float32 vertex for each position. Hashes use
 * exact stored coordinates, with signed zeros canonicalized for equality. */
export function firstCoincidentVertices(positions: Float32Array): Uint32Array {
  const count = positions.length / 3
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length)
  const table = new Uint32Array(nextPow2(count * 2))
  const mask = table.length - 1
  const first = new Uint32Array(count)
  for (let vertex = 0; vertex < count; vertex++) {
    const offset = vertex * 3
    const x = positions[offset], y = positions[offset + 1], z = positions[offset + 2]
    let slot = mixHash(mixHash(x === 0 ? 0 : bits[offset], y === 0 ? 0 : bits[offset + 1]), z === 0 ? 0 : bits[offset + 2]) & mask
    while (table[slot] !== 0) {
      const other = (table[slot] - 1) * 3
      if (x === positions[other] && y === positions[other + 1] && z === positions[other + 2]) break
      slot = (slot + 1) & mask
    }
    if (table[slot] === 0) table[slot] = vertex + 1
    first[vertex] = table[slot] - 1
  }
  return first
}

function sameQuantized(a: number, b: number): boolean {
  return a === b || (a !== a && b !== b)
}

/**
 * Identifica vertices por posicion redondeada a 1/`scale` (equivale a la clave
 * `${round(x*scale)}:${round(y*scale)}:${round(z*scale)}`). `remap[v]` = id compacto del primer
 * vertice con esa posicion; `first[id]` = vertice original que lo introdujo.
 */
export function quantizedVertexIds(
  positions: ArrayLike<number>,
  scale: number,
): { remap: Uint32Array; count: number; first: Uint32Array } {
  const n = Math.floor(positions.length / 3)
  const slots = nextPow2(n * 2)
  const mask = slots - 1
  const table = new Int32Array(slots).fill(-1)
  const remap = new Uint32Array(n)
  const first = new Uint32Array(n)
  let count = 0
  for (let v = 0; v < n; v++) {
    const rx = Math.round(positions[v * 3] * scale)
    const ry = Math.round(positions[v * 3 + 1] * scale)
    const rz = Math.round(positions[v * 3 + 2] * scale)
    let slot = mixHash(mixHash(rx, ry), rz) & mask
    for (;;) {
      const entry = table[slot]
      if (entry < 0) {
        table[slot] = v
        remap[v] = count
        first[count] = v
        count++
        break
      }
      if (
        sameQuantized(Math.round(positions[entry * 3] * scale), rx) &&
        sameQuantized(Math.round(positions[entry * 3 + 1] * scale), ry) &&
        sameQuantized(Math.round(positions[entry * 3 + 2] * scale), rz)
      ) {
        remap[v] = remap[entry]
        break
      }
      slot = (slot + 1) & mask
    }
  }
  return { remap, count, first }
}

/** Vertices cuya posicion (a 1e-5) ya la tenia otro vertice anterior. */
export function countDuplicatePositions(positions: ArrayLike<number>): number {
  const n = Math.floor(positions.length / 3)
  return n - quantizedVertexIds(positions, 1e5).count
}

/**
 * Soldadura por posicion (1e-5): une vertices coincidentes, descarta caras degeneradas y caras
 * repetidas (mismo conjunto de vertices en cualquier orden). Conserva el orden de primera aparicion.
 */
export function weldByPosition(positions: Float32Array, indices: Uint32Array): { positions: Float32Array; indices: Uint32Array } {
  const { remap, count, first } = quantizedVertexIds(positions, 1e5)
  const outPositions = new Float32Array(count * 3)
  for (let id = 0; id < count; id++) {
    const base = first[id] * 3
    outPositions[id * 3] = positions[base]
    outPositions[id * 3 + 1] = positions[base + 1]
    outPositions[id * 3 + 2] = positions[base + 2]
  }
  const faceCount = Math.floor(indices.length / 3)
  const out = new Uint32Array(faceCount * 3)
  const slots = nextPow2(faceCount * 2)
  const mask = slots - 1
  const table = new Int32Array(slots).fill(-1)
  let kept = 0
  for (let f = 0; f < faceCount; f++) {
    const a = remap[indices[f * 3]]
    const b = remap[indices[f * 3 + 1]]
    const c = remap[indices[f * 3 + 2]]
    if (a === b || b === c || c === a) continue
    // clave ordenada (s0 <= s1 <= s2)
    let s0 = a
    let s1 = b
    let s2 = c
    if (s0 > s1) { const t = s0; s0 = s1; s1 = t }
    if (s1 > s2) { const t = s1; s1 = s2; s2 = t }
    if (s0 > s1) { const t = s0; s0 = s1; s1 = t }
    let slot = mixHash(mixHash(s0, s1), s2) & mask
    let duplicate = false
    for (;;) {
      const entry = table[slot]
      if (entry < 0) {
        table[slot] = kept
        break
      }
      const o = entry * 3
      let t0 = out[o]
      let t1 = out[o + 1]
      let t2 = out[o + 2]
      if (t0 > t1) { const t = t0; t0 = t1; t1 = t }
      if (t1 > t2) { const t = t1; t1 = t2; t2 = t }
      if (t0 > t1) { const t = t0; t0 = t1; t1 = t }
      if (t0 === s0 && t1 === s1 && t2 === s2) {
        duplicate = true
        break
      }
      slot = (slot + 1) & mask
    }
    if (duplicate) continue
    out[kept * 3] = a
    out[kept * 3 + 1] = b
    out[kept * 3 + 2] = c
    kept++
  }
  return { positions: outPositions, indices: out.slice(0, kept * 3) }
}
