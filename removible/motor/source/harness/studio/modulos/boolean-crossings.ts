// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { analyzeTopology } from './orientacion-topologica'
import { meshTopology } from './cera'
import { validateIntersections, type IntersectionReport, type MeshData } from './geometry-validator'

export type BooleanCrossingRepair = {
  mesh: MeshData
  validation: IntersectionReport
  movedVertices: number
  maxDisplacementMm: number
  totalDisplacementMm: number
  localProposals: number
  maxLocalProposals: number
  candidateValidations: number
  fullValidations: number
}

const MAX_DISTANCE = .00003
const MAX_PAIRS = 8
const PROPOSALS_PER_PAIR = 64
const MAX_PROPOSALS = 512
const MAX_CANDIDATE_VALIDATIONS = 16
const coordinateKey = (p: Float32Array, vertex: number): string => `${p[vertex * 3]},${p[vertex * 3 + 1]},${p[vertex * 3 + 2]}`

function normal(mesh: MeshData, face: number): [number, number, number] {
  const p = mesh.positions, i = mesh.indices, a = i[face * 3] * 3, b = i[face * 3 + 1] * 3, c = i[face * 3 + 2] * 3
  const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
  const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
}

/** A small prefilter only: every face incident to the proposed vertex plus the
 * known conflicting faces. Acceptance still requires an affected check against
 * the WHOLE mesh, followed by fresh final FULL. Preserve source face ordering so
 * the validator uses the same canonical pair order in all three scopes. */
function localNeighborhood(mesh: MeshData, incidences: number[], pairs: IntersectionReport['examples']) {
  const faces = [...new Set([...incidences, ...pairs.flatMap(pair => pair.faces)])].sort((a, b) => a - b)
  const moving = new Set(incidences), map = new Map<number, number>(), positions: number[] = [], indices: number[] = [], affected: number[] = []
  for (let face = 0; face < faces.length; face++) {
    if (moving.has(faces[face])) affected.push(face)
    for (const vertex of mesh.indices.subarray(faces[face] * 3, faces[face] * 3 + 3)) {
      let mapped = map.get(vertex)
      if (mapped === undefined) {
        mapped = positions.length / 3; map.set(vertex, mapped)
        positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2])
      }
      indices.push(mapped)
    }
  }
  return { mesh: { positions: new Float32Array(positions), indices: new Uint32Array(indices) }, map, affectedFaces: new Uint32Array(affected) }
}

/** Resolve only microscopic Float32 crossings on newly-created Boolean vertices.
 * Original coordinates are locked. No topology, triangle winding or input buffer
 * is changed. Fixed proposal, displacement and validation budgets bound failure.
 * Unchanged conflicts are tracked explicitly; a successful return ALWAYS has a
 * new complete FULL certificate and strict closed manifold topology. */
export function regularizeBooleanCrossings(input: MeshData, original: MeshData): BooleanCrossingRepair {
  let fullValidations = 0
  const fail = (): Error => Object.assign(new Error('La unión presenta cruces que no admiten reparación localizada; se conserva la malla anterior.'), { fullValidations })
  const topology = analyzeTopology(input), shape = meshTopology(input)
  let validation = validateIntersections(input, { maxPairs: MAX_PAIRS + 1, maxExamples: MAX_PAIRS + 1 })
  fullValidations++
  if (!topology.closed || topology.nonManifoldEdges || topology.nonManifoldVertices || topology.invalidFaces ||
    topology.invalidVertices || topology.looseVertices || !validation.complete || validation.pairs > MAX_PAIRS ||
    validation.degenerateTriangles || validation.invalidTriangles) throw fail()
  // More independent conflicts may require visiting later candidate vertices.
  // Only cheap proposals scale: pair, displacement and global-check caps stay.
  const maxLocalProposals = Math.min(MAX_PROPOSALS, PROPOSALS_PER_PAIR * Math.max(1, validation.pairs))
  if (validation.valid) return { mesh: input, validation, movedVertices: 0, maxDisplacementMm: 0, totalDisplacementMm: 0, localProposals: 0, maxLocalProposals, candidateValidations: 0, fullValidations: 1 }

  const protectedCoordinates = new Set<string>()
  for (let vertex = 0; vertex < original.positions.length / 3; vertex++) protectedCoordinates.add(coordinateKey(original.positions, vertex))
  const locked = new Uint8Array(input.positions.length / 3)
  for (let vertex = 0; vertex < locked.length; vertex++) if (protectedCoordinates.has(coordinateKey(input.positions, vertex))) locked[vertex] = 1
  const mesh = { positions: input.positions.slice(), indices: input.indices }
  let unresolved = validation.examples.slice(), localProposals = 0, candidateValidations = 0, maxDisplacementMm = 0, totalDisplacementMm = 0
  const moved = new Set<number>()

  while (unresolved.length) {
    const vertices = [...new Set(unresolved[0].faces.flatMap(face => Array.from(mesh.indices.subarray(face * 3, face * 3 + 3))))]
    let accepted = false
    for (const vertex of vertices) {
      if (locked[vertex] || moved.has(vertex)) continue
      const incidences: number[] = []
      for (let face = 0; face < mesh.indices.length / 3; face++) {
        if (mesh.indices[face * 3] === vertex || mesh.indices[face * 3 + 1] === vertex || mesh.indices[face * 3 + 2] === vertex) incidences.push(face)
      }
      const beforeNormals = incidences.map(face => normal(mesh, face)), before = mesh.positions.slice(vertex * 3, vertex * 3 + 3)
      const local = localNeighborhood(mesh, incidences, unresolved), localVertex = local.map.get(vertex)!
      for (const distance of [1e-6, 2e-6, 5e-6, 1e-5, 2e-5]) {
        for (let axis = 0; axis < 3 && !accepted; axis++) for (const sign of [-1, 1]) {
          if (++localProposals > maxLocalProposals) throw fail()
          mesh.positions.set(before, vertex * 3)
          mesh.positions[vertex * 3 + axis] = before[axis] + distance * sign
          const actual = Math.hypot(mesh.positions[vertex * 3] - before[0], mesh.positions[vertex * 3 + 1] - before[1], mesh.positions[vertex * 3 + 2] - before[2])
          if (!actual || totalDisplacementMm + actual > MAX_DISTANCE) continue
          if (incidences.some((face, index) => { const after = normal(mesh, face), prior = beforeNormals[index]; return after[0] * prior[0] + after[1] * prior[1] + after[2] * prior[2] <= 0 })) continue
          local.mesh.positions.set(mesh.positions.subarray(vertex * 3, vertex * 3 + 3), localVertex * 3)
          const prefilter = validateIntersections(local.mesh, { maxPairs: 1, affectedFaces: local.affectedFaces })
          if (!prefilter.complete || prefilter.pairs || prefilter.degenerateTriangles || prefilter.invalidTriangles) continue
          if (++candidateValidations > MAX_CANDIDATE_VALIDATIONS) throw fail()
          const report = validateIntersections(mesh, { maxPairs: 1, affectedFaces: new Uint32Array(incidences) })
          if (!report.complete || report.pairs || report.degenerateTriangles || report.invalidTriangles) continue
          // This affected check proves all pairs touching the changed incidence
          // clear. Every other triangle and its topology stayed byte-identical.
          const changed = new Set(incidences)
          unresolved = unresolved.filter(pair => !pair.faces.some(face => changed.has(face)))
          totalDisplacementMm += actual; maxDisplacementMm = Math.max(maxDisplacementMm, actual); moved.add(vertex); accepted = true
          break
        }
        if (accepted) break
      }
      if (accepted) break
      mesh.positions.set(before, vertex * 3)
    }
    if (!accepted) throw fail()
  }

  validation = validateIntersections(mesh)
  fullValidations++
  const finalTopology = analyzeTopology(mesh), finalShape = meshTopology(mesh)
  if (!validation.valid || !validation.complete || !finalTopology.closed || finalTopology.nonManifoldEdges || finalTopology.nonManifoldVertices ||
    finalTopology.invalidFaces || finalTopology.invalidVertices || finalTopology.looseVertices || finalShape.connectedComponents !== shape.connectedComponents ||
    Math.sign(finalShape.volume) !== Math.sign(shape.volume)) throw fail()
  return { mesh, validation, movedVertices: moved.size, maxDisplacementMm, totalDisplacementMm, localProposals, maxLocalProposals, candidateValidations, fullValidations: 2 }
}
