// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { analyzeTopology, type TopologyAnalysis } from './orientacion-topologica'
import { validateIntersections, type IntersectionReport, type MeshData } from './geometry-validator'

const LIMITS = { correctedVertices: 128, groups: 32, coneIterations: 256, coneDot: .05, normalFieldPasses: 3 }

export class NormalShellConstructionError extends Error {
  constructor(
    readonly code: 'invalid-source' | 'budget-exceeded' | 'normal-cone-infeasible' | 'invalid-shell',
    message: string,
    readonly details: { validation?: IntersectionReport; topology?: TopologyAnalysis; correctedVertices?: number } = {},
  ) { super(message); this.name = 'NormalShellConstructionError' }
}

export type NormalShellResult = {
  mesh: MeshData
  topology: TopologyAnalysis
  validation: IntersectionReport
  supportKind: 'computational-normal-shell'
  computationalOnly: true
  basePlanar: false
  thicknessMm: number
  /** Vertex offsets after Float32 conversion, not minimum wall clearance. */
  minVertexOffsetMm: number
  maxVertexOffsetMm: number
  sourceVertices: number
  sourceTriangles: number
  sourceBoundaryLoops: number
  conflictingNormalFaces: number
  correctedNormalVertices: number
  correctedNormalGroups: number
  minimumCorrectedConeDot: number | null
  invertedOffsetFaces: number
  normalFieldPasses: number
  timings: { generationMs: number; topologyMs: number; validationMs: number; totalMs: number }
}

function soundTopology(health: TopologyAnalysis): boolean {
  return !health.invalidFaces && !health.invalidVertices && !health.nonManifoldEdges && !health.nonManifoldVertices &&
    !health.inconsistentEdges && !health.branchedVertices && !health.looseVertices
}

/** Close an oriented open surface with a thin computational support. The entire
 * input remains the exact face/vertex prefix. Only its reversed inner copy moves.
 * This is not a printable base or a certified wall thickness. Callers must verify
 * that downstream operations support this nonplanar shell representation.
 *
 * One bounded construction and one FULL validation; source validity flags are
 * neither accepted nor trusted. Known-invalid candidates fail without retries. */
export function closeWithNormalShell(source: MeshData, options: { thicknessMm?: number; maxTriangles?: number } = {}): NormalShellResult {
  const started = performance.now(), thicknessMm = options.thicknessMm ?? .01, maxTriangles = options.maxTriangles ?? 1_000_000
  if (!Number.isFinite(thicknessMm) || thicknessMm < .01 || thicknessMm > .3 || !Number.isSafeInteger(maxTriangles) || maxTriangles < 1) {
    throw new NormalShellConstructionError('invalid-source', 'El espesor o el límite de triángulos del soporte por normales no es válido.')
  }
  const health = analyzeTopology(source), p = source.positions, index = source.indices, n = p.length / 3
  if (!soundTopology(health) || !health.openEdges || !health.loops.length) {
    throw new NormalShellConstructionError('invalid-source', 'El soporte por normales requiere una superficie abierta, orientada y con topología válida.', { topology: health })
  }
  const targetTriangles = index.length / 3 * 2 + health.openEdges * 2
  if (targetTriangles > maxTriangles || n * 2 > 0xffffffff) {
    throw new NormalShellConstructionError('budget-exceeded', 'El soporte por normales supera el límite de triángulos o vértices permitido.')
  }
  const normals = new Float64Array(p.length), faceNormals = new Float64Array(index.length)
  for (let f = 0; f < index.length; f += 3) {
    const a = index[f] * 3, b = index[f + 1] * 3, c = index[f + 2] * 3
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, length = Math.hypot(x, y, z)
    faceNormals[f] = x / length; faceNormals[f + 1] = y / length; faceNormals[f + 2] = z / length
    for (const v of [a, b, c]) { normals[v] += x; normals[v + 1] += y; normals[v + 2] += z }
  }
  for (let v = 0; v < n; v++) {
    const length = Math.hypot(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2])
    if (!Number.isFinite(length) || length <= 1e-15) throw new NormalShellConstructionError('normal-cone-infeasible', 'Un vértice de la superficie no tiene una dirección normal definida.')
    for (let k = 0; k < 3; k++) normals[v * 3 + k] /= length
  }

  // A vertex average can point through an incident face, while a DIFFERENT
  // tiny face in its fan folds under independent offsets. Keep the entire
  // one-ring star coherent; selecting only the negative-dot face misses that
  // neighboring fold. Original coordinates and triangles remain untouched.
  const conflictingVertices = new Set<number>()
  let conflictingNormalFaces = 0
  for (let f = 0; f < index.length; f += 3) {
    let conflict = false
    for (let j = 0; j < 3; j++) {
      const v = index[f + j] * 3
      if (normals[v] * faceNormals[f] + normals[v + 1] * faceNormals[f + 1] + normals[v + 2] * faceNormals[f + 2] <= 0) {
        conflict = true; conflictingVertices.add(index[f + j])
      }
    }
    if (!conflict) continue
    conflictingNormalFaces++
  }
  const initialNormals = normals.slice(), positions = new Float32Array(p.length * 2)
  positions.set(p)
  const invertedFaces = new Set<number>(), parent = new Map<number, number>()
  const root = (v: number): number => { let r = parent.get(v)!; while (parent.get(r) !== r) r = parent.get(r)!; return r }
  const join = (a: number, b: number): void => { parent.set(root(b), root(a)) }
  const groups = new Map<number, { vertices: number[]; faces: number[] }>()
  let minimumCorrectedConeDot: number | null = null, normalFieldPasses = 0
  for (; normalFieldPasses < LIMITS.normalFieldPasses;) {
    normalFieldPasses++; normals.set(initialNormals); parent.clear(); groups.clear(); minimumCorrectedConeDot = null
    for (let f = 0; f < index.length; f += 3) {
      if (![index[f], index[f + 1], index[f + 2]].some(v => conflictingVertices.has(v))) continue
      for (let j = 0; j < 3; j++) if (!parent.has(index[f + j])) parent.set(index[f + j], index[f + j])
      if (parent.size > LIMITS.correctedVertices) throw new NormalShellConstructionError('budget-exceeded', 'La corrección local de normales supera el límite de vértices permitido.', { correctedVertices: parent.size })
      join(index[f], index[f + 1]); join(index[f], index[f + 2])
    }
    for (const v of parent.keys()) { const r = root(v); if (!groups.has(r)) groups.set(r, { vertices: [], faces: [] }); groups.get(r)!.vertices.push(v) }
    if (groups.size > LIMITS.groups) throw new NormalShellConstructionError('budget-exceeded', 'La corrección local de normales supera el límite de zonas permitido.')
    for (let f = 0; f < index.length; f += 3) {
      const touched = new Set<number>()
      for (let j = 0; j < 3; j++) if (parent.has(index[f + j])) touched.add(root(index[f + j]))
      for (const r of touched) groups.get(r)!.faces.push(f)
    }
    for (const group of groups.values()) {
      let x = 0, y = 0, z = 0
      for (const v of group.vertices) { x += normals[v * 3]; y += normals[v * 3 + 1]; z += normals[v * 3 + 2] }
      let length = Math.hypot(x, y, z)
      if (length <= 1e-15) throw new NormalShellConstructionError('normal-cone-infeasible', 'Una zona del borde no admite una dirección normal común.')
      x /= length; y /= length; z /= length
      let minimum = -Infinity
      for (let iteration = 0; iteration < LIMITS.coneIterations; iteration++) {
        let worst = group.faces[0]; minimum = Infinity
        for (const f of group.faces) {
          const dot = x * faceNormals[f] + y * faceNormals[f + 1] + z * faceNormals[f + 2]
          if (dot < minimum) { minimum = dot; worst = f }
        }
        if (minimum >= LIMITS.coneDot - 1e-6) break
        const correction = LIMITS.coneDot + .001 - minimum
        x += correction * faceNormals[worst]; y += correction * faceNormals[worst + 1]; z += correction * faceNormals[worst + 2]
        length = Math.hypot(x, y, z); x /= length; y /= length; z /= length
      }
      if (!Number.isFinite(minimum) || minimum < LIMITS.coneDot - 1e-6) {
        throw new NormalShellConstructionError('normal-cone-infeasible', 'Un pliegue local de la superficie no admite una dirección interior común dentro de los límites permitidos.')
      }
      minimumCorrectedConeDot = Math.min(minimumCorrectedConeDot ?? Infinity, minimum)
      for (const v of group.vertices) { normals[v * 3] = x; normals[v * 3 + 1] = y; normals[v * 3 + 2] = z }
    }

    // Positive incident normal dots alone do not prevent a small triangle from
    // reversing under differential offsets. Inspect the actual Float32 inner
    // copy before any BVH; enlarge only the affected stars and solve again.
    for (let v = 0; v < p.length; v++) positions[p.length + v] = p[v] - normals[v] * thicknessMm
    let inverted = 0
    for (let f = 0; f < index.length; f += 3) {
      const a = p.length + index[f] * 3, b = p.length + index[f + 1] * 3, c = p.length + index[f + 2] * 3
      const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2]
      const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2]
      const dot = (uy * vz - uz * vy) * faceNormals[f] + (uz * vx - ux * vz) * faceNormals[f + 1] + (ux * vy - uy * vx) * faceNormals[f + 2]
      if (dot > 0) continue
      inverted++; invertedFaces.add(f / 3)
      for (let j = 0; j < 3; j++) conflictingVertices.add(index[f + j])
    }
    if (!inverted) break
    if (normalFieldPasses === LIMITS.normalFieldPasses) throw new NormalShellConstructionError('invalid-shell', 'La capa interior conserva caras invertidas después de la corrección local; se mantiene la superficie original.')
  }

  const indices = new Uint32Array(targetTriangles * 3)
  indices.set(index)
  let minVertexOffsetMm = Infinity, maxVertexOffsetMm = 0
  for (let v = 0; v < n; v++) {
    const distance = Math.hypot(positions[p.length + v * 3] - p[v * 3], positions[p.length + v * 3 + 1] - p[v * 3 + 1], positions[p.length + v * 3 + 2] - p[v * 3 + 2])
    minVertexOffsetMm = Math.min(minVertexOffsetMm, distance); maxVertexOffsetMm = Math.max(maxVertexOffsetMm, distance)
  }
  for (let f = 0; f < index.length; f += 3) indices.set([index[f] + n, index[f + 2] + n, index[f + 1] + n], index.length + f)
  let cursor = index.length * 2
  for (const loop of health.loops) for (let k = 0; k < loop.length; k++) {
    const a = loop[k], b = loop[(k + 1) % loop.length]
    indices.set([b, a, a + n, b, a + n, b + n], cursor); cursor += 6
  }
  const mesh = { positions, indices }, generated = performance.now(), topology = analyzeTopology(mesh), topologyDone = performance.now()
  if (!topology.closed || !soundTopology(topology) || minVertexOffsetMm <= 0) {
    throw new NormalShellConstructionError('invalid-shell', 'La extrusión por normales no produjo un soporte cerrado con topología válida.', { topology })
  }
  const validation = validateIntersections(mesh, { maxPairs: 1 })
  if (!validation.valid || !validation.complete || validation.scope !== 'full') {
    throw new NormalShellConstructionError('invalid-shell', 'El soporte derivado por normales contiene cruces o triángulos inválidos; se conserva la superficie original.', { topology, validation })
  }
  return {
    mesh, topology, validation, supportKind: 'computational-normal-shell', computationalOnly: true, basePlanar: false,
    thicknessMm, minVertexOffsetMm, maxVertexOffsetMm, sourceVertices: n, sourceTriangles: index.length / 3,
    sourceBoundaryLoops: health.loops.length, conflictingNormalFaces, correctedNormalVertices: parent.size,
    correctedNormalGroups: groups.size, minimumCorrectedConeDot,
    invertedOffsetFaces: invertedFaces.size, normalFieldPasses,
    timings: { generationMs: generated - started, topologyMs: topologyDone - generated, validationMs: performance.now() - topologyDone, totalMs: performance.now() - started },
  }
}
