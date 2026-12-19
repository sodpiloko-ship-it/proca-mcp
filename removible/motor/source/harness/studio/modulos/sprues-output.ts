// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { validateIntersections, type MeshData } from './geometry-validator'
import { prepareBooleanSliversCandidate } from './boolean-slivers'
import { regularizeBooleanAltitude } from './boolean-altitude'
import { analyzeTopology } from './orientacion-topologica'
import { meshTopology } from './cueles'

/** Only numerical facets created by the casting Boolean may be adjusted.
 * Keep all exact source coordinates protected; never repair an intersecting tree
 * or replace its anatomy with a coarse remesh. Callers' buffers remain intact. */
export function validateSpruesOutput(input: MeshData, source: MeshData) {
  const started = performance.now()
  let mesh = input, validation = validateIntersections(mesh)
  let numericalRepair: null | { initialDegenerates: number; collapses: number; maxCollapseDisplacementMm: number; altitudeVertices: number; totalAltitudeDisplacementMm: number } = null
  if (validation.complete && !validation.pairs && !validation.invalidTriangles &&
      validation.degenerateTriangles > 0 && validation.degenerateTriangles <= 16) {
    try {
      const candidate = prepareBooleanSliversCandidate(mesh, source, { allowResidualDegenerates: true })
      const altitude = candidate.remainingDegenerateTriangles ? regularizeBooleanAltitude(candidate.mesh, source) : null
      const repaired = altitude?.mesh ?? candidate.mesh
      const checked = altitude?.validation ?? validateIntersections(repaired)
      const topology = analyzeTopology(repaired)
      if (checked.valid && checked.complete && checked.scope === 'full' && topology.closed &&
          !topology.nonManifoldEdges && !topology.nonManifoldVertices && !topology.inconsistentEdges &&
          !topology.invalidFaces && !topology.invalidVertices && !topology.looseVertices &&
          meshTopology(repaired).connectedComponents === 1) {
        numericalRepair = { initialDegenerates: validation.degenerateTriangles, collapses: candidate.collapses,
          maxCollapseDisplacementMm: candidate.maxDisplacementMm, altitudeVertices: altitude?.movedVertices ?? 0,
          totalAltitudeDisplacementMm: altitude?.totalDisplacementMm ?? 0 }
        mesh = repaired; validation = checked
      }
    } catch {
      // Retain the original failed certificate and output; never bless a partial repair.
    }
  }
  return { mesh, validation, numericalRepair, elapsedMs: performance.now() - started }
}
