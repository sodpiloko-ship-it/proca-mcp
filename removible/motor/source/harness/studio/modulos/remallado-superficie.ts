// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { buildEdgeTable } from './topologia-rapida'

type IndexedSurface = { positions: Float32Array; indices: Uint32Array }
export type SplitSurfaceOptions = {
  targetEdgeMm: number
  maxTriangles?: number
  maxPasses?: number
  timeBudgetMs?: number
  /** Stop when the exact p95 order statistic already meets the caller's quality contract. */
  maxP95EdgeMm?: number
}

// Same absolute face tolerance as the final geometry validator. This preflight
// only rejects proposed splits; it never certifies intersections or the input.
const FACE_TOLERANCE_MM = 1e-6
type EmitTriangle = (a: number, b: number, c: number) => void

function subdivideFace(a: number, b: number, c: number, ab: number, bc: number, ca: number, alternate: boolean, emit: EmitTriangle): void {
  const marked = Number(ab >= 0) + Number(bc >= 0) + Number(ca >= 0)
  if (!marked) emit(a, b, c)
  else if (marked === 3) {
    emit(a, ab, ca); emit(ab, b, bc); emit(ca, bc, c); emit(ab, bc, ca)
  } else if (marked === 1) {
    if (ab >= 0) { emit(a, ab, c); emit(ab, b, c) }
    else if (bc >= 0) { emit(b, bc, a); emit(bc, c, a) }
    else { emit(c, ca, b); emit(ca, a, b) }
  } else {
    const x = ca < 0 ? a : ab < 0 ? b : c
    const y = ca < 0 ? b : ab < 0 ? c : a
    const z = ca < 0 ? c : ab < 0 ? a : b
    const xy = ca < 0 ? ab : ab < 0 ? bc : ca
    const yz = ca < 0 ? bc : ab < 0 ? ca : ab
    if (alternate) { emit(x, xy, z); emit(xy, yz, z) }
    else { emit(x, xy, yz); emit(x, yz, z) }
    emit(xy, y, yz)
  }
}

/**
 * Conforming subdivision of INDEXED edges. Existing vertices are never moved or
 * merged, including vertices that happen to have the same position. New vertices
 * are rounded midpoints; the caller must validate the resulting Float32 geometry
 * before accepting it. This does not smooth, project or claim uniform triangles.
 */
export function splitIndexedSurface(input: IndexedSurface, options: SplitSurfaceOptions) {
  const { targetEdgeMm } = options
  const maxTriangles = options.maxTriangles ?? 500000
  const maxPasses = options.maxPasses ?? 5
  const timeBudgetMs = options.timeBudgetMs ?? Infinity
  if (!Number.isFinite(targetEdgeMm) || targetEdgeMm <= 0 ||
      !Number.isSafeInteger(maxTriangles) || maxTriangles < 1 ||
      !Number.isSafeInteger(maxPasses) || maxPasses < 1 || maxPasses > 12 ||
      !(timeBudgetMs >= 0) || (options.maxP95EdgeMm !== undefined &&
        (!Number.isFinite(options.maxP95EdgeMm) || options.maxP95EdgeMm <= 0))) throw new Error('Subdivisión: parámetros inválidos.')
  if (input.positions.length % 3 || input.indices.length % 3) throw new Error('Subdivisión: buffers incompletos.')
  const originalVertices = input.positions.length / 3
  for (const p of input.positions) if (!Number.isFinite(p)) throw new Error('Subdivisión: coordenada inválida.')
  for (const i of input.indices) if (i >= originalVertices) throw new Error('Subdivisión: índice inválido.')

  const started = performance.now(), targetSquared = targetEdgeMm * targetEdgeMm
  // An input already above the cap is kept intact rather than silently simplified.
  const triangleBudget = Math.max(maxTriangles, input.indices.length / 3)
  let mesh = input, splitEdges = 0, passes = 0, budgetLimited = false
  let timeBudgetExceeded = false, precisionLimited = false, protectedEdges = 0
  for (let pass = 0; pass < maxPasses; pass++) {
    if (performance.now() - started >= timeBudgetMs) { timeBudgetExceeded = true; break }
    const { positions, indices } = mesh, vertices = positions.length / 3
    if (vertices * vertices > Number.MAX_SAFE_INTEGER) throw new Error('Subdivisión: demasiados vértices.')
    const edges = buildEdgeTable(indices, false)
    const lengths = new Float64Array(edges.size), candidates = new Uint32Array(edges.size)
    let count = 0, qualityEdges = 0
    for (let e = 0; e < edges.size; e++) {
      if (edges.count[e] > 2) throw new Error('Subdivisión: arista no manifold.')
      const a = edges.u[e] * 3, b = edges.v[e] * 3
      const dx = positions[a] - positions[b], dy = positions[a + 1] - positions[b + 1], dz = positions[a + 2] - positions[b + 2]
      const squared = dx * dx + dy * dy + dz * dz
      if (options.maxP95EdgeMm !== undefined && Math.sqrt(squared) <= options.maxP95EdgeMm) qualityEdges++
      if (squared <= targetSquared) continue
      const x = Math.fround((positions[a] + positions[b]) / 2)
      const y = Math.fround((positions[a + 1] + positions[b + 1]) / 2)
      const z = Math.fround((positions[a + 2] + positions[b + 2]) / 2)
      if ((x === positions[a] && y === positions[a + 1] && z === positions[a + 2]) ||
          (x === positions[b] && y === positions[b + 1] && z === positions[b + 2])) {
        precisionLimited = true
        continue
      }
      lengths[e] = squared
      candidates[count++] = e
    }
    // Same floor(.95*(n-1)) rank as edgeLengthStats, without allocating/sorting
    // another edge array. A fresh FULL geometry check remains the caller's duty.
    if (options.maxP95EdgeMm !== undefined && qualityEdges > Math.floor(.95 * (edges.size - 1))) break
    if (!count) break
    const ordered = candidates.subarray(0, count)
    ordered.sort((a, b) => lengths[b] - lengths[a] || a - b)
    const selected: number[] = []
    let addedTriangles = 0
    for (const e of ordered) {
      // One extra face for EACH incident triangle, even when several of its edges split.
      const cost = edges.count[e]
      if (indices.length / 3 + addedTriangles + cost > triangleBudget) { budgetLimited = true; continue }
      selected.push(e)
      addedTriangles += cost
    }
    if (!selected.length) break
    const proposedPositions = new Float32Array(positions.length + selected.length * 3)
    proposedPositions.set(positions)
    const selectedByKey = new Map<number, number>()
    const key = (a: number, b: number) => a < b ? a * vertices + b : b * vertices + a
    for (let i = 0; i < selected.length; i++) {
      const e = selected[i], a = edges.u[e], b = edges.v[e], midpoint = vertices + i
      selectedByKey.set(key(a, b), i)
      for (let axis = 0; axis < 3; axis++) proposedPositions[midpoint * 3 + axis] = (positions[a * 3 + axis] + positions[b * 3 + axis]) / 2
    }

    // A valid thin triangle can become degenerate after midpoint rounding, or
    // simply when its already tiny altitude is halved. Cancel its marked edges
    // on BOTH incidences and protect its vertex neighborhood: rounding a broad
    // neighboring face can otherwise cross a microscopic wedge despite keeping
    // its own area positive. Each vertex/edge is protected once per pass; this
    // queue is linear, not repeated whole-mesh scans. Final FULL is still needed.
    const faces = indices.length / 3, faceEdges = new Int32Array(indices.length).fill(-1)
    const firstFace = new Int32Array(selected.length).fill(-1), secondFace = new Int32Array(selected.length).fill(-1)
    const enabled = new Uint8Array(selected.length).fill(1), alternate = new Uint8Array(faces)
    const vertexHead = new Int32Array(vertices).fill(-1), vertexNext = new Int32Array(selected.length * 2)
    const protectedVertex = new Uint8Array(vertices)
    for (let i = 0; i < selected.length; i++) {
      const edge = selected[i], a = edges.u[edge], b = edges.v[edge]
      vertexNext[i * 2] = vertexHead[a]; vertexHead[a] = i * 2
      vertexNext[i * 2 + 1] = vertexHead[b]; vertexHead[b] = i * 2 + 1
    }
    const queue = new Uint32Array(faces), queued = new Uint8Array(faces)
    let head = 0, tail = 0, pending = 0
    const enqueue = (face: number) => {
      if (face < 0 || queued[face]) return
      queue[tail] = face; tail = (tail + 1) % faces; pending++; queued[face] = 1
    }
    for (let face = 0; face < faces; face++) {
      const offset = face * 3
      for (let side = 0; side < 3; side++) {
        const selectedId = selectedByKey.get(key(indices[offset + side], indices[offset + (side + 1) % 3]))
        if (selectedId === undefined) continue
        faceEdges[offset + side] = selectedId
        if (firstFace[selectedId] < 0) firstFace[selectedId] = face
        else secondFace[selectedId] = face
        enqueue(face)
      }
    }
    let nx = 0, ny = 0, nz = 0, score = Infinity
    const p = proposedPositions
    const assess: EmitTriangle = (a, b, c) => {
      const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2]
      const ux = p[b * 3] - ax, uy = p[b * 3 + 1] - ay, uz = p[b * 3 + 2] - az
      const vx = p[c * 3] - ax, vy = p[c * 3 + 1] - ay, vz = p[c * 3 + 2] - az
      const wx = p[b * 3] - p[c * 3], wy = p[b * 3 + 1] - p[c * 3 + 1], wz = p[b * 3 + 2] - p[c * 3 + 2]
      const longest = Math.sqrt(Math.max(ux * ux + uy * uy + uz * uz, vx * vx + vy * vy + vz * vz, wx * wx + wy * wy + wz * wz))
      const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx
      const cross = Math.sqrt(cx * cx + cy * cy + cz * cz)
      if (longest <= FACE_TOLERANCE_MM || cross <= FACE_TOLERANCE_MM * longest || cx * nx + cy * ny + cz * nz <= 0) score = 0
      else score = Math.min(score, cross / longest)
    }
    while (pending) {
      const face = queue[head]; head = (head + 1) % faces; pending--; queued[face] = 0
      const offset = face * 3, a = indices[offset], b = indices[offset + 1], c = indices[offset + 2]
      const midpoint = (side: number) => { const e = faceEdges[offset + side]; return e >= 0 && enabled[e] ? vertices + e : -1 }
      const ab = midpoint(0), bc = midpoint(1), ca = midpoint(2)
      const marked = Number(ab >= 0) + Number(bc >= 0) + Number(ca >= 0)
      if (!marked) { alternate[face] = 0; continue }
      const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2]
      const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2]
      nx = uy * vz - uz * vy; ny = uz * vx - ux * vz; nz = ux * vy - uy * vx
      score = Infinity; subdivideFace(a, b, c, ab, bc, ca, false, assess)
      const standardScore = score
      if (marked === 2) { score = Infinity; subdivideFace(a, b, c, ab, bc, ca, true, assess) }
      alternate[face] = Number(marked === 2 && score > standardScore)
      if (Math.max(standardScore, score) > 0) continue
      precisionLimited = true
      for (let side = 0; side < 3; side++) {
        const vertex = indices[offset + side]
        if (protectedVertex[vertex]) continue
        protectedVertex[vertex] = 1
        for (let link = vertexHead[vertex]; link >= 0; link = vertexNext[link]) {
          const e = link >> 1
          if (!enabled[e]) continue
          enabled[e] = 0; protectedEdges++
          enqueue(firstFace[e]); enqueue(secondFace[e])
        }
      }
    }
    let acceptedEdges = 0
    addedTriangles = 0
    const midpointIds = new Int32Array(selected.length).fill(-1)
    for (let i = 0; i < selected.length; i++) if (enabled[i]) {
      midpointIds[i] = vertices + acceptedEdges++; addedTriangles += edges.count[selected[i]]
    }
    if (!acceptedEdges) break
    const nextPositions = new Float32Array(positions.length + acceptedEdges * 3)
    nextPositions.set(positions)
    for (let i = 0; i < selected.length; i++) if (enabled[i]) {
      for (let axis = 0; axis < 3; axis++) nextPositions[midpointIds[i] * 3 + axis] = proposedPositions[(vertices + i) * 3 + axis]
    }
    const nextIndices = new Uint32Array(indices.length + addedTriangles * 3)
    let cursor = 0
    const triangle = (a: number, b: number, c: number) => {
      nextIndices[cursor++] = a; nextIndices[cursor++] = b; nextIndices[cursor++] = c
    }
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2]
      const midpoint = (side: number) => { const e = faceEdges[i + side]; return e < 0 ? -1 : midpointIds[e] }
      subdivideFace(a, b, c, midpoint(0), midpoint(1), midpoint(2), Boolean(alternate[i / 3]), triangle)
    }
    if (cursor !== nextIndices.length) throw new Error('Subdivisión: presupuesto de caras inconsistente.')
    mesh = { positions: nextPositions, indices: nextIndices }
    splitEdges += acceptedEdges
    passes++
  }
  return { mesh, splitEdges, passes, budgetLimited, timeBudgetExceeded, precisionLimited, protectedEdges }
}
