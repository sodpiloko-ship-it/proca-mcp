// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { buildEdgeTable } from './topologia-rapida'

type Mesh = { positions: Float32Array; indices: Uint32Array }

/** PROCA D cleanBorder: one spike-removal pass and contour-only Laplacian passes.
 * Interior vertices never move. Unlike the original directed-edge implementation,
 * winding errors and branched boundaries cannot be mistaken for contour loops.
 */
export function smoothOpenEdges(source: Mesh, passes = 8) {
  if (!Number.isInteger(passes) || passes < 1 || passes > 24) throw new Error('Pasadas de borde no válidas.')
  const vertexCount = source.positions.length / 3
  if (!Number.isInteger(vertexCount) || source.indices.length % 3) throw new Error('Malla de borde no válida.')
  for (const value of source.positions) if (!Number.isFinite(value)) throw new Error('Malla de borde no válida.')
  for (const id of source.indices) if (id >= vertexCount) throw new Error('Índice de borde no válido.')
  let indices = source.indices
  let table = buildEdgeTable(indices, false)
  const key = (a: number, b: number) => Math.min(a, b) * vertexCount + Math.max(a, b)
  const boundary = new Set<number>()
  for (let e = 0; e < table.size; e++) if (table.count[e] === 1) boundary.add(key(table.u[e], table.v[e]))
  let removedSpikes = 0
  if (indices.length > 12 && boundary.size) {
    const kept = new Uint32Array(indices.length)
    let n = 0
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2]
      const count = Number(boundary.has(key(a, b))) + Number(boundary.has(key(b, c))) + Number(boundary.has(key(c, a)))
      // A disconnected triangle has three boundary edges, but is not a hanging spike.
      if (count === 2) { removedSpikes++; continue }
      kept[n++] = a; kept[n++] = b; kept[n++] = c
    }
    if (removedSpikes) { indices = kept.slice(0, n); table = buildEdgeTable(indices, false) }
  }
  const adjacent = new Map<number, number[]>()
  for (let e = 0; e < table.size; e++) if (table.count[e] === 1) {
    const a = table.u[e], b = table.v[e]
    if (!adjacent.has(a)) adjacent.set(a, [])
    if (!adjacent.has(b)) adjacent.set(b, [])
    adjacent.get(a)!.push(b); adjacent.get(b)!.push(a)
  }
  const loops: number[][] = [], visited = new Set<number>()
  let skippedBranches = 0
  for (const seed of adjacent.keys()) {
    if (visited.has(seed)) continue
    const component: number[] = [], queue = [seed]
    visited.add(seed)
    for (let q = 0; q < queue.length; q++) {
      const v = queue[q]; component.push(v)
      for (const next of adjacent.get(v)!) if (!visited.has(next)) { visited.add(next); queue.push(next) }
    }
    if (component.some(v => adjacent.get(v)!.length !== 2)) { skippedBranches++; continue }
    if (component.length < 4) continue
    const loop = [seed]; let previous = seed, current = adjacent.get(seed)![0]
    while (current !== seed && loop.length <= component.length) {
      loop.push(current)
      const neighbors = adjacent.get(current)!, next = neighbors[0] === previous ? neighbors[1] : neighbors[0]
      previous = current; current = next
    }
    if (current === seed && loop.length === component.length) loops.push(loop)
  }
  const moved = new Uint8Array(vertexCount), positions = source.positions.slice()
  for (const loop of loops) for (const v of loop) moved[v] = 1
  const affected: number[] = []
  for (let f = 0; f < indices.length; f += 3) if (moved[indices[f]] || moved[indices[f + 1]] || moved[indices[f + 2]]) affected.push(f)
  const normal = (p: Float32Array, f: number) => {
    const a = indices[f] * 3, b = indices[f + 1] * 3, c = indices[f + 2] * 3
    const x = p[b] - p[a], y = p[b + 1] - p[a + 1], z = p[b + 2] - p[a + 2]
    const u = p[c] - p[a], v = p[c + 1] - p[a + 1], w = p[c + 2] - p[a + 2]
    return [y * w - z * v, z * u - x * w, x * v - y * u]
  }
  // One reusable scratch buffer; trial moves remain transactional until local faces stay oriented.
  const candidate = positions.slice()
  let limitedPasses = 0
  for (let pass = 0; pass < passes && loops.length; pass++) {
    let accepted = false
    for (let attempt = 0; attempt < 10; attempt++) {
      const weight = 0.25 / 2 ** attempt
      for (const loop of loops) for (let j = 0; j < loop.length; j++) {
        const v = loop[j] * 3, a = loop[(j + loop.length - 1) % loop.length] * 3, b = loop[(j + 1) % loop.length] * 3
        for (let k = 0; k < 3; k++) candidate[v + k] = positions[v + k] + weight * (positions[a + k] + positions[b + k] - 2 * positions[v + k])
      }
      accepted = affected.every(f => {
        const n = normal(positions, f), next = normal(candidate, f), length2 = n[0] ** 2 + n[1] ** 2 + n[2] ** 2
        return length2 > 1e-20 && n[0] * next[0] + n[1] * next[1] + n[2] * next[2] > length2 * 0.05
      })
      if (accepted) { if (attempt) limitedPasses++; break }
    }
    if (!accepted) { limitedPasses++; break }
    for (const loop of loops) for (const v of loop) for (let k = 0; k < 3; k++) positions[v * 3 + k] = candidate[v * 3 + k]
  }
  let maxMovementMm = 0, smoothedVertices = 0
  for (let v = 0; v < vertexCount; v++) if (moved[v]) {
    const distance = Math.hypot(positions[v * 3] - source.positions[v * 3], positions[v * 3 + 1] - source.positions[v * 3 + 1], positions[v * 3 + 2] - source.positions[v * 3 + 2])
    if (distance > 0) smoothedVertices++
    maxMovementMm = Math.max(maxMovementMm, distance)
  }
  // Compact only after removals. Preserve every surviving position, including interior anatomy.
  let mesh: Mesh = { positions, indices }
  if (removedSpikes) {
    const map = new Int32Array(vertexCount).fill(-1); let count = 0
    for (const id of indices) if (map[id] < 0) map[id] = count++
    const compact = new Float32Array(count * 3), compactIndices = new Uint32Array(indices.length)
    for (let v = 0; v < vertexCount; v++) if (map[v] >= 0) compact.set(positions.subarray(v * 3, v * 3 + 3), map[v] * 3)
    for (let i = 0; i < indices.length; i++) compactIndices[i] = map[indices[i]]
    mesh = { positions: compact, indices: compactIndices }
  }
  return { mesh, loops: loops.length, removedSpikes, smoothedVertices, skippedBranches, limitedPasses, maxMovementMm, passes, remesh: false }
}
