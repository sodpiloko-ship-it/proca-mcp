// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { analyzeTopology } from './orientacion-topologica'
import { meshTopology } from './cera'
import { validateIntersections, type IntersectionReport, type MeshData } from './geometry-validator'

export type BooleanAltitudeRepair = {
  mesh: MeshData
  validation: IntersectionReport
  initialDegenerateTriangles: number
  movedVertices: number
  maxDisplacementMm: number
  /** Sum of actual Float32 movements, including independent vertices. */
  totalDisplacementMm: number
  maxAllowedTotalDisplacementMm: number
  localProposals: number
  maxLocalProposals: number
  candidateValidations: number
  fullValidations: number
}

const MAX_DISTANCE = .00003
const MAX_DEGENERATES = 16
const fail = () => new Error('La unión presenta caras degeneradas que no admiten regularización de altura localizada; se conserva la malla anterior.')
const coordinate = (p: Float32Array, v: number) => `${p[v * 3]},${p[v * 3 + 1]},${p[v * 3 + 2]}`
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

function faceGeometry(mesh: MeshData, face: number) {
  const p = mesh.positions, idx = mesh.indices, a = idx[face * 3] * 3, b = idx[face * 3 + 1] * 3, c = idx[face * 3 + 2] * 3
  const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]]
  const v = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]]
  const normal = cross(u, v), twiceArea = Math.hypot(...normal)
  const edges = [Math.hypot(...u), Math.hypot(...v), Math.hypot(v[0] - u[0], v[1] - u[1], v[2] - u[2])]
  return { normal, twiceArea, longest: Math.max(...edges), shortest: Math.min(...edges) }
}

function requireTopology(mesh: MeshData): void {
  const topology = analyzeTopology(mesh)
  if (!topology.closed || topology.nonManifoldEdges || topology.nonManifoldVertices || topology.inconsistentEdges ||
      topology.invalidFaces || topology.invalidVertices || topology.looseVertices) throw fail()
}

/** Lift only nonzero, nearly-collinear Boolean facets at derived vertices.
 * Original coordinates, indices and caller buffers remain fixed. Nondegenerate
 * incident faces cannot reverse or degenerate. Every accepted move clears all
 * incident crossings against the whole mesh and strictly reduces degeneracy.
 * The face-only preflight is not a certificate: a fresh final FULL is mandatory. */
export function regularizeBooleanAltitude(input: MeshData, original: MeshData): BooleanAltitudeRepair {
  requireTopology(input)
  const shape = meshTopology(input), preflight = validateIntersections(input, { affectedFaces: new Uint32Array(0) })
  if (preflight.invalidTriangles || preflight.degenerateTriangles > MAX_DEGENERATES) throw fail()
  const initialDegenerateTriangles = preflight.degenerateTriangles, tolerance = preflight.tolerance
  const isBad = (g: ReturnType<typeof faceGeometry>) => g.longest <= tolerance || g.twiceArea <= g.longest * tolerance
  const protectedCoordinates = new Set<string>()
  for (let v = 0; v < original.positions.length / 3; v++) protectedCoordinates.add(coordinate(original.positions, v))
  const mesh = { positions: input.positions.slice(), indices: input.indices }, moved = new Set<number>()
  const locked = new Uint8Array(mesh.positions.length / 3)
  for (let v = 0; v < locked.length; v++) if (protectedCoordinates.has(coordinate(mesh.positions, v))) locked[v] = 1
  let totalDisplacementMm = 0, maxDisplacementMm = 0, localProposals = 0, candidateValidations = 0
  const proposalLimit = Math.min(512, Math.max(64, initialDegenerateTriangles * 96))
  const validationLimit = Math.min(64, Math.max(8, initialDegenerateTriangles * 8))

  for (let step = 0; step < MAX_DEGENERATES; step++) {
    const degenerate: number[] = []
    for (let face = 0; face < mesh.indices.length / 3; face++) {
      const geometry = faceGeometry(mesh, face)
      if (!isBad(geometry)) continue
      // A collapsed line/edge is not evidence of a rounded, nonzero facet.
      if (!geometry.twiceArea || geometry.shortest <= tolerance) throw fail()
      degenerate.push(face)
    }
    if (!degenerate.length) break
    let accepted = false
    for (const face of degenerate) {
      if (accepted) break
      const tri = Array.from(mesh.indices.subarray(face * 3, face * 3 + 3))
      for (let corner = 0; corner < 3 && !accepted; corner++) {
        const vertex = tri[corner]
        if (locked[vertex] || moved.has(vertex)) continue
        const incidences: number[] = []
        for (let f = 0; f < mesh.indices.length / 3; f++) {
          if (mesh.indices[f * 3] === vertex || mesh.indices[f * 3 + 1] === vertex || mesh.indices[f * 3 + 2] === vertex) incidences.push(f)
        }
        const prior = incidences.map(f => ({ face: f, geometry: faceGeometry(mesh, f) }))
        const stable = prior.filter(item => !isBad(item.geometry)).sort((a, b) => b.geometry.twiceArea - a.geometry.twiceArea)[0]
        if (!stable) continue
        const before = mesh.positions.slice(vertex * 3, vertex * 3 + 3)
        const a = tri[(corner + 1) % 3] * 3, b = tri[(corner + 2) % 3] * 3, p = mesh.positions
        const edge = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]]
        const lateral = cross(stable.geometry.normal, edge), magnitude = Math.hypot(...lateral)
        const directions = [...(magnitude ? [lateral.map(v => v / magnitude), lateral.map(v => -v / magnitude)] : []),
          [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
        const beforeBad = prior.filter(item => isBad(item.geometry)).length
        for (const distance of [2e-6, 5e-6, 1e-5, 2e-5]) {
          if (accepted) break
          for (const direction of directions) {
            if (++localProposals > proposalLimit) throw fail()
            p.set(before, vertex * 3)
            for (let axis = 0; axis < 3; axis++) p[vertex * 3 + axis] = before[axis] + direction[axis] * distance
            const actual = Math.hypot(p[vertex * 3] - before[0], p[vertex * 3 + 1] - before[1], p[vertex * 3 + 2] - before[2])
            if (!actual || totalDisplacementMm + actual > MAX_DISTANCE) continue
            const after = prior.map(item => faceGeometry(mesh, item.face))
            if (prior.some((item, i) => !isBad(item.geometry) && (isBad(after[i]) || dot(item.geometry.normal, after[i].normal) <= 0))) continue
            if (after.filter(isBad).length >= beforeBad) continue
            if (prior.some((item, i) => isBad(item.geometry) && !isBad(after[i]) && dot(after[i].normal, stable.geometry.normal) <= 0)) continue
            if (++candidateValidations > validationLimit) throw fail()
            const report = validateIntersections(mesh, { maxPairs: 1, affectedFaces: new Uint32Array(incidences) })
            if (!report.complete || report.pairs || report.invalidTriangles || report.degenerateTriangles >= degenerate.length) continue
            totalDisplacementMm += actual; maxDisplacementMm = Math.max(maxDisplacementMm, actual)
            moved.add(vertex); accepted = true
            break
          }
        }
        if (!accepted) p.set(before, vertex * 3)
      }
    }
    if (!accepted) throw fail()
  }
  try {
    const validation = validateIntersections(mesh, { maxPairs: 1 })
    requireTopology(mesh)
    if (!validation.valid || !validation.complete || validation.scope !== 'full' || meshTopology(mesh).connectedComponents !== shape.connectedComponents) throw fail()
    return { mesh, validation, initialDegenerateTriangles, movedVertices: moved.size, maxDisplacementMm, totalDisplacementMm,
      maxAllowedTotalDisplacementMm: MAX_DISTANCE, localProposals, maxLocalProposals: proposalLimit, candidateValidations, fullValidations: 1 }
  } catch (error) {
    throw Object.assign(error, { fullValidations: 1 })
  }
}
