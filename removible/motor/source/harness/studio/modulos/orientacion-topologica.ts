// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Indexed topology only: never welds, moves vertices, or reverses closed shells. */
import { countDuplicatePositions } from './topologia-rapida'

export type MeshData = { positions: Float32Array; indices: Uint32Array }
export type TopologyAnalysis = {
  closed: boolean
  openEdges: number
  nonManifoldEdges: number
  looseVertices: number
  duplicateVertices: number
  loops: number[][]
  branchedVertices: number
  inconsistentEdges: number
  nonManifoldVertices: number
  invalidFaces: number
  invalidVertices: number
}

export class TopologyError extends Error {
  constructor(public readonly code: 'invalid-mesh' | 'non-manifold' | 'non-orientable', message: string) {
    super(message)
    this.name = 'TopologyError'
  }
}

function hash(a: number, b: number): number {
  let h = (Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b)) >>> 0
  h ^= h >>> 15
  h = Math.imul(h, 0x2c1b3c6d) >>> 0
  return (h ^ (h >>> 12)) >>> 0
}

function next(h: number): number { return h % 3 === 2 ? h - 2 : h + 1 }

function inspect(mesh: MeshData, includeDuplicates: boolean): { health: TopologyAnalysis; twin: Int32Array } {
  const p = mesh.positions, idx = mesh.indices
  const nv = Math.floor(p.length / 3), ni = idx.length - idx.length % 3
  let slots = 16
  while (slots < ni * 2) slots *= 2
  const table = new Int32Array(slots)
  const counts = new Uint8Array(ni)
  const twin = new Int32Array(ni).fill(-1)
  const usedVertex = new Uint8Array(nv)
  const badVertex = new Uint8Array(nv)
  const badPosition = new Uint8Array(nv)
  const validFace = new Uint8Array(ni / 3)
  let invalidVertices = p.length % 3 ? 1 : 0
  for (let v = 0; v < nv; v++) {
    if (!Number.isFinite(p[v * 3]) || !Number.isFinite(p[v * 3 + 1]) || !Number.isFinite(p[v * 3 + 2])) {
      badPosition[v] = 1
      invalidVertices++
    }
  }
  let invalidFaces = idx.length % 3 ? 1 : 0
  for (let f = 0; f < ni; f += 3) {
    const a = idx[f], b = idx[f + 1], c = idx[f + 2]
    if (a >= nv || b >= nv || c >= nv || a === b || b === c || c === a || badPosition[a] || badPosition[b] || badPosition[c]) {
      invalidFaces++
      continue
    }
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2]
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2]
    if (uy * vz === uz * vy && uz * vx === ux * vz && ux * vy === uy * vx) {
      invalidFaces++
      continue
    }
    validFace[f / 3] = 1
    usedVertex[a] = usedVertex[b] = usedVertex[c] = 1
    for (let h = f; h < f + 3; h++) {
      const u = idx[h], v = idx[next(h)]
      const lo = Math.min(u, v), hi = Math.max(u, v)
      let slot = hash(lo, hi) & (slots - 1)
      while (table[slot]) {
        const first = table[slot] - 1
        const x = idx[first], y = idx[next(first)]
        if ((x === u && y === v) || (x === v && y === u)) break
        slot = (slot + 1) & (slots - 1)
      }
      if (!table[slot]) { table[slot] = h + 1; counts[h] = 1; continue }
      const first = table[slot] - 1
      if (counts[first] === 1) { twin[first] = h; twin[h] = first }
      else {
        if (twin[first] >= 0) twin[twin[first]] = -1
        twin[first] = -1
        badVertex[u] = badVertex[v] = 1
      }
      if (counts[first] < 255) counts[first]++
    }
  }

  // Each corner is a node in its vertex link. Adjacent faces join the corners
  // at both endpoints; a manifold vertex has exactly one connected fan.
  const parent = new Int32Array(ni)
  for (let h = 0; h < ni; h++) parent[h] = h
  const root = (a: number): number => {
    let r = a
    while (parent[r] !== r) r = parent[r]
    while (parent[a] !== a) { const b = parent[a]; parent[a] = r; a = b }
    return r
  }
  const join = (a: number, b: number): void => { parent[root(a)] = root(b) }
  const degree = new Uint32Array(nv)
  const outgoing = new Int32Array(nv).fill(-1)
  const boundaryNext = new Int32Array(ni).fill(-1)
  let openEdges = 0, nonManifoldEdges = 0, inconsistentEdges = 0
  for (let h = 0; h < ni; h++) {
    if (counts[h] > 2) { nonManifoldEdges++; continue }
    if (counts[h] === 1) {
      const u = idx[h], v = idx[next(h)]
      degree[u]++; degree[v]++; openEdges++
      boundaryNext[h] = outgoing[u]; outgoing[u] = h
    }
    const t = twin[h]
    if (t <= h) continue
    const same = idx[h] === idx[t]
    if (same) inconsistentEdges++
    join(h, same ? t : next(t))
    join(next(h), same ? next(t) : t)
  }
  const firstRoot = new Int32Array(nv).fill(-1)
  for (let h = 0; h < ni; h++) {
    if (!validFace[Math.floor(h / 3)]) continue
    const v = idx[h], r = root(h)
    if (firstRoot[v] < 0) firstRoot[v] = r
    else if (firstRoot[v] !== r) badVertex[v] = 1
  }
  let looseVertices = 0, branchedVertices = 0, nonManifoldVertices = 0
  for (let v = 0; v < nv; v++) {
    if (!usedVertex[v]) looseVertices++
    if (degree[v] && degree[v] !== 2) { branchedVertices++; badVertex[v] = 1 }
    if (badVertex[v]) nonManifoldVertices++
  }
  const visited = new Uint8Array(ni)
  const loops: number[][] = []
  for (let h = 0; h < ni; h++) {
    if (counts[h] !== 1 || visited[h]) continue
    const start = idx[h], loop: number[] = []
    let edge = h, closed = false
    while (edge >= 0 && !visited[edge]) {
      visited[edge] = 1
      loop.push(idx[edge])
      const v = idx[next(edge)]
      if (v === start) { closed = true; break }
      edge = outgoing[v]
      while (edge >= 0 && visited[edge]) edge = boundaryNext[edge]
    }
    if (closed && loop.length >= 3) loops.push(loop)
  }
  return {
    twin,
    health: {
      closed: ni > 0 && openEdges === 0 && nonManifoldEdges === 0 && looseVertices === 0 &&
        nonManifoldVertices === 0 && inconsistentEdges === 0 && invalidFaces === 0 && invalidVertices === 0,
      openEdges, nonManifoldEdges, looseVertices,
      duplicateVertices: includeDuplicates ? countDuplicatePositions(p) : 0,
      loops, branchedVertices, inconsistentEdges, nonManifoldVertices, invalidFaces, invalidVertices,
    },
  }
}

/** A directed boundary report, with vertex-link and winding checks as well as edge counts. */
export function analyzeTopology(mesh: MeshData): TopologyAnalysis {
  return inspect(mesh, true).health
}

export type WindingResult = {
  mesh: MeshData
  flippedFaces: number
  openComponents: number
  preservedClosedComponents: number
  inconsistentEdgesBefore: number
  inconsistentEdgesAfter: number
}

/**
 * BFS assigns relative face parity. For each open component choose the parity
 * that changes fewer faces (ties preserve its seed). Closed shells retain every
 * input index, including inward cavity shells. Invalid topology fails explicitly.
 */
export function normalizeOpenWinding(mesh: MeshData): WindingResult {
  const { health, twin } = inspect(mesh, false)
  if (health.invalidFaces || health.invalidVertices || !mesh.indices.length) {
    throw new TopologyError('invalid-mesh', 'La malla contiene caras o coordenadas invalidas.')
  }
  if (health.nonManifoldEdges || health.nonManifoldVertices || health.branchedVertices) {
    throw new TopologyError('non-manifold', 'La malla contiene aristas o vertices no-manifold.')
  }
  const idx = mesh.indices, nf = idx.length / 3
  const parity = new Int8Array(nf).fill(-1)
  const queue = new Uint32Array(nf)
  let output: Uint32Array | null = null
  let flippedFaces = 0, openComponents = 0, preservedClosedComponents = 0
  let inconsistentEdgesAfter = 0
  for (let seed = 0; seed < nf; seed++) {
    if (parity[seed] >= 0) continue
    let read = 0, size = 1, ones = 0, open = false, componentInconsistent = 0
    queue[0] = seed; parity[seed] = 0
    while (read < size) {
      const f = queue[read++]
      ones += parity[f]
      for (let h = f * 3; h < f * 3 + 3; h++) {
        const t = twin[h]
        if (t < 0) { open = true; continue }
        const other = Math.floor(t / 3)
        const same = idx[h] === idx[t] ? 1 : 0
        if (same && t > h) componentInconsistent++
        const expected = parity[f] ^ same
        if (parity[other] < 0) { parity[other] = expected; queue[size++] = other }
        else if (parity[other] !== expected) {
          throw new TopologyError('non-orientable', 'La malla contiene un conflicto de orientacion no orientable.')
        }
      }
    }
    if (!open) { preservedClosedComponents++; inconsistentEdgesAfter += componentInconsistent; continue }
    openComponents++
    const invert = ones > size / 2 ? 1 : 0
    for (let q = 0; q < size; q++) {
      const f = queue[q]
      if (!(parity[f] ^ invert)) continue
      if (!output) output = new Uint32Array(idx)
      const b = output[f * 3 + 1]
      output[f * 3 + 1] = output[f * 3 + 2]; output[f * 3 + 2] = b
      flippedFaces++
    }
  }
  return {
    mesh: output ? { positions: mesh.positions, indices: output } : mesh,
    flippedFaces, openComponents, preservedClosedComponents,
    inconsistentEdgesBefore: health.inconsistentEdges, inconsistentEdgesAfter,
  }
}
