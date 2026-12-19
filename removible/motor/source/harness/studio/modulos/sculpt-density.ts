// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { getManifold, toManifold, fromManifoldIndexed } from '../../../core/src/geometry/manifold'
import { validateIntersections, type MeshData, type IntersectionReport } from './geometry-validator'
import { analyzeTopology } from './orientacion-topologica'
import { meshTopology } from './cera'
import { shellSigns } from './boolean-union-repair'
import { splitIndexedSurface } from './remallado-superficie'
import { surfaceDeviation } from './remallado'

type DensityMetrics = {
  reduced: boolean; reason?: string; inputFaces: number; outputFaces: number; elapsedMs: number;
  toleranceMm?: number; targetEdgeMm?: number; forwardMaxMm?: number; reverseMaxMm?: number;
  geometryValidation?: IntersectionReport;
}

function surfaceSamples(mesh: MeshData): MeshData {
  const positions = new Float32Array(mesh.positions.length + mesh.indices.length)
  positions.set(mesh.positions)
  for (let f = 0; f < mesh.indices.length; f += 3) for (let axis = 0; axis < 3; axis++) {
    positions[mesh.positions.length + f + axis] = (mesh.positions[mesh.indices[f] * 3 + axis]
      + mesh.positions[mesh.indices[f + 1] * 3 + axis] + mesh.positions[mesh.indices[f + 2] * 3 + axis]) / 3
  }
  return { positions, indices: new Uint32Array() }
}

/** Reduce derived design layers only. Never repairs an invalid input or changes
 * Original/Trabajo. Failure preserves the exact validated input buffers. */
export async function reduceSculptDensity(input: MeshData, edgeMm = .3): Promise<{ mesh: MeshData; metrics: DensityMetrics }> {
  if (!Number.isFinite(edgeMm) || edgeMm < .04 || edgeMm > .5) throw new Error('Calidad de esculpido inválida.')
  const started = performance.now(), inputFaces = input.indices.length / 3
  const unchanged = (reason: string) => ({ mesh: input, metrics: {
    reduced: false, reason, inputFaces, outputFaces: inputFaces, elapsedMs: performance.now() - started,
  } })
  if (inputFaces < 10000) return unchanged('already-light')
  const inputTopology = analyzeTopology(input)
  if (!inputTopology.closed || inputTopology.nonManifoldEdges || inputTopology.nonManifoldVertices || inputTopology.invalidFaces || inputTopology.invalidVertices || inputTopology.inconsistentEdges || inputTopology.looseVertices) return unchanged('input-topology')
  const validation = validateIntersections(input)
  if (!validation.valid || !validation.complete || validation.scope !== 'full') return unchanged('input-not-certified')
  const before = meshTopology(input), signs = shellSigns(input)
  const wasm = await getManifold()
  let solid: ReturnType<typeof toManifold> | undefined
  const toleranceMm = .001
  try {
    solid = toManifold(wasm, input)
    if (solid.status() !== 'NoError' || solid.isEmpty() || solid.tolerance() > toleranceMm) return unchanged('kernel-tolerance')
    const reduced = solid.simplify(toleranceMm)
    try {
      if (reduced.status() !== 'NoError' || reduced.isEmpty() || reduced.tolerance() > toleranceMm) return unchanged('simplification-rejected')
      // Put editable vertices back on long planar faces without returning to
      // the inherited dense triangulation. No smoothing or voxel reconstruction.
      const split = splitIndexedSurface(fromManifoldIndexed(reduced), {
        targetEdgeMm: edgeMm * 4 / 3, maxP95EdgeMm: edgeMm * 1.6,
        maxTriangles: Math.floor(inputFaces * .8), maxPasses: 8, timeBudgetMs: 4000,
      })
      const mesh = split.mesh, outputFaces = mesh.indices.length / 3
      if (outputFaces > inputFaces * .8 || split.budgetLimited || split.timeBudgetExceeded) return unchanged('insufficient-reduction')
      const topology = analyzeTopology(mesh), after = meshTopology(mesh)
      if (!topology.closed || topology.nonManifoldEdges || topology.nonManifoldVertices || topology.invalidFaces || topology.invalidVertices || topology.inconsistentEdges || topology.looseVertices || after.connectedComponents !== before.connectedComponents || shellSigns(mesh) !== signs || after.vertices - after.triangles / 2 !== before.vertices - before.triangles / 2 || Math.abs(after.volume / before.volume - 1) > .005) return unchanged('topology-or-volume')
      const checked = validateIntersections(mesh)
      if (!checked.valid || !checked.complete || checked.scope !== 'full') return unchanged('geometry-rejected')
      // All vertices and face centroids in both directions; a sampled distance,
      // not a proof of minimum wall thickness. Existing coverage gates still run.
      const forward = surfaceDeviation(input, surfaceSamples(mesh), Infinity), reverse = surfaceDeviation(mesh, surfaceSamples(input), Infinity)
      if (Math.max(forward.maxMm, reverse.maxMm) > .005) return unchanged('surface-deviation')
      return { mesh, metrics: { reduced: true, inputFaces, outputFaces, toleranceMm,
        targetEdgeMm: edgeMm, forwardMaxMm: forward.maxMm, reverseMaxMm: reverse.maxMm,
        geometryValidation: checked, elapsedMs: performance.now() - started } }
    } finally { reduced.delete() }
  } catch {
    return unchanged('reduction-failed')
  } finally { solid?.delete() }
}

