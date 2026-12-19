// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { analyzeMeshFragments } from '../../../../../public/mesh-fragments-core.js'
import { analyzeTopology } from './orientacion-topologica'
import type { MeshData } from './geometry-validator'

export type DerivedCavityInspection = {
  eligible: boolean
  reason: string
  positiveComponents: number
  negativeComponents: number
  sampleRays: number
  cavities: Array<{ vertices: number; triangles: number; areaMm2: number; signedVolumeMm3: number; diagonalMm: number; insideSamples: number }>
}

/** Eligibility for retrying a derived Boolean operand, NEVER permission to
 * remove a shell or a geometric validity certificate. Inputs are immutable.
 * The caller must still require one component, strict topology and fresh FULL
 * on the entire regenerated output, including any subsequent numeric repair. */
export function inspectDerivedCavities(mesh: MeshData): DerivedCavityInspection {
  const report: DerivedCavityInspection = { eligible: false, reason: 'unsupported_components', positiveComponents: 0, negativeComponents: 0, sampleRays: 0, cavities: [] }
  if (mesh.indices.length / 3 > 1_000_000 || mesh.positions.length / 3 > 600_000) return { ...report, reason: 'inspection_budget' }
  let inventory: ReturnType<typeof analyzeMeshFragments>
  try { inventory = analyzeMeshFragments(mesh) } catch { return { ...report, reason: 'invalid_topology' } }
  if (inventory.components.length < 2 || inventory.components.length > 9 || inventory.totals.looseVertices || inventory.components.some(part => !part.closed)) return report
  const health = analyzeTopology(mesh)
  if (health.nonManifoldVertices || health.nonManifoldEdges || health.inconsistentEdges || health.invalidVertices) return { ...report, reason: 'invalid_topology' }
  // Closure above is indexed. Collinear Float32 faces in the main generated
  // shell may still need the existing numeric repair; eligibility never excuses
  // them from the strict topology and FULL required on the regenerated result.
  const parts = inventory.components.map(part => ({ ...part, volume: 0, faceIds: [] as number[], vertexIds: new Set<number>() }))
  const bySeed = new Map(parts.map(part => [part.seed, part]))
  const p = mesh.positions, indices = mesh.indices
  for (let face = 0; face < indices.length / 3; face++) {
    const part = bySeed.get(inventory.faceSeeds[face])!, ids = [indices[face * 3], indices[face * 3 + 1], indices[face * 3 + 2]]
    part.faceIds.push(face); for (const vertex of ids) part.vertexIds.add(vertex)
    // Translate to a local origin before the signed sum; tiny cavities far from
    // world zero must not acquire a spurious sign through volume cancellation.
    const q = ids.map(vertex => [0, 1, 2].map(k => p[vertex * 3 + k] - part.bounds[0][k]))
    part.volume += (q[0][0] * (q[1][1] * q[2][2] - q[1][2] * q[2][1]) + q[0][1] * (q[1][2] * q[2][0] - q[1][0] * q[2][2]) + q[0][2] * (q[1][0] * q[2][1] - q[1][1] * q[2][0])) / 6
  }
  const positives = parts.filter(part => part.volume > 0), negatives = parts.filter(part => part.volume < 0)
  report.positiveComponents = positives.length; report.negativeComponents = negatives.length
  if (positives.length !== 1 || !negatives.length || negatives.length > 8 || positives.length + negatives.length !== parts.length) return report
  if (negatives.reduce((sum, part) => sum + part.faces, 0) > 512) return { ...report, reason: 'inspection_budget' }
  for (const part of negatives) {
    const diagonalMm = Math.hypot(...part.bounds[0].map((x, k) => part.bounds[1][k] - x))
    const entry = { vertices: part.vertices, triangles: part.faces, areaMm2: part.areaMm2, signedVolumeMm3: part.volume, diagonalMm, insideSamples: 0 }
    report.cavities.push(entry)
    if (part.faces > 128 || part.vertices + part.faces > 256 || diagonalMm > .1 || part.areaMm2 > .001 || -part.volume > 1e-6) return { ...report, reason: 'cavity_too_large' }
    const remap = new Map<number, number>(), positions: number[] = [], compactIndices: number[] = []
    for (const face of part.faceIds) for (const vertex of indices.subarray(face * 3, face * 3 + 3)) {
      if (!remap.has(vertex)) { remap.set(vertex, positions.length / 3); positions.push(p[vertex * 3], p[vertex * 3 + 1], p[vertex * 3 + 2]) }
      compactIndices.push(remap.get(vertex)!)
    }
    const topology = analyzeTopology({ positions: new Float32Array(positions), indices: new Uint32Array(compactIndices) })
    if (!topology.closed || topology.nonManifoldVertices || topology.nonManifoldEdges || topology.invalidFaces) return { ...report, reason: 'invalid_cavity_topology' }
  }
  const mainIndices = new Uint32Array(positives[0].faces * 3)
  positives[0].faceIds.forEach((face, index) => mainIndices.set(indices.subarray(face * 3, face * 3 + 3), index * 3))
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(p, 3)); geometry.setIndex(new THREE.BufferAttribute(mainIndices, 1))
  try {
    const bvh = new MeshBVH(geometry, { indirect: true })
    const directions = [[1, .317, .791], [-.63, 1, .177], [.177, -.391, 1]].map(values => new THREE.Vector3(...values).normalize())
    for (let component = 0; component < negatives.length; component++) {
      const part = negatives[component], samples = [...part.vertexIds].map(vertex => new THREE.Vector3().fromArray(p, vertex * 3))
      for (const face of part.faceIds) samples.push(new THREE.Vector3().fromArray(p, indices[face * 3] * 3).add(new THREE.Vector3().fromArray(p, indices[face * 3 + 1] * 3)).add(new THREE.Vector3().fromArray(p, indices[face * 3 + 2] * 3)).multiplyScalar(1 / 3))
      for (const point of samples) {
        const nearest = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }
        if (!bvh.closestPointToPoint(point, nearest) || nearest.distance <= 1e-6) return { ...report, reason: 'cavity_on_outer_surface' }
        for (const direction of directions) {
          const hits = bvh.raycast(new THREE.Ray(point, direction), THREE.DoubleSide).map(hit => hit.distance).sort((a, b) => a - b)
          let crossings = 0, previous = -Infinity
          for (const distance of hits) if (distance > 1e-8 && distance - previous > 1e-7) { crossings++; previous = distance }
          report.sampleRays++
          if (crossings % 2 !== 1) return { ...report, reason: 'cavity_not_inside' }
        }
        report.cavities[component].insideSamples++
      }
    }
    return { ...report, eligible: true, reason: 'bounded_internal_negative_shells' }
  } finally { geometry.dispose() }
}
