// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { fromManifoldIndexed, getManifold, toManifold } from '../../../core/src/geometry/manifold'
import { validateIntersections, type MeshData } from './geometry-validator'
import { analyzeTopology } from './orientacion-topologica'
import { meshTopology } from './cera'
import { remeshVolumetricUnion } from './remallado-volumetrico'

const invalidStroke = () => new Error('La pincelada cruza o colapsa la superficie. Se conserva la malla anterior.')
/** Valid edits keep their exact buffers. Crossed edits receive one bounded
 * union/remesh at the normal 0.2 mm quality, followed by simplification when
 * needed. A dense reconstruction is never accepted as a fallback. */
export async function prepareSculptSave(source: MeshData, edited: MeshData) {
  if (!source.indices.length || !edited.indices.length || !edited.positions.length) throw invalidStroke()
  const editedValidation = validateIntersections(edited)
  if (editedValidation.valid && editedValidation.complete) return { mesh: edited, validation: editedValidation, repair: null }
  const started = performance.now(), timeBudgetMs = 120_000
  const checkBudget = () => {
    if (performance.now() - started >= timeBudgetMs) throw new Error('La recuperación del esculpido agotó su tiempo. Se conserva la malla anterior.')
  }
  const inputFaces = source.indices.length / 3, maxOutputFaces = Math.max(2000, Math.ceil(inputFaces * 1.25))
  const sourceComponents = meshTopology(source).connectedComponents
  const rebuilt = await remeshVolumetricUnion([edited], { voxelMm: .2, maxCells: 20_000_000, timeBudgetMs })
  checkBudget()
  const reconstructedFaces = rebuilt.mesh.indices.length / 3
  let candidate = rebuilt.mesh, simplificationToleranceMm = 0
  const simplificationAttempts: Array<{ toleranceMm: number; faces: number }> = []
  if (reconstructedFaces > maxOutputFaces) {
    const wasm = await getManifold(), original = toManifold(wasm, rebuilt.mesh)
    try {
      for (const toleranceMm of [.005, .01]) {
        checkBudget()
        // Each attempt starts from the reconstruction, never the preceding
        // simplified mesh, so the two tolerances cannot accumulate.
        const reduced = original.simplify(toleranceMm)
        try {
          if (String(reduced.status()) !== 'NoError' || reduced.isEmpty() || reduced.tolerance() > toleranceMm) throw invalidStroke()
          const mesh = fromManifoldIndexed(reduced), faces = mesh.indices.length / 3
          simplificationAttempts.push({ toleranceMm, faces })
          if (faces <= maxOutputFaces) { candidate = mesh; simplificationToleranceMm = toleranceMm; break }
        } finally { reduced.delete() }
      }
    } finally { original.delete() }
  }
  if (candidate.indices.length / 3 > maxOutputFaces) throw new Error('La recuperación del esculpido excede la densidad permitida. Se conserva la malla anterior.')
  checkBudget()
  // Own the output buffers; neither source nor the edited input is modified.
  const mesh = { positions: candidate.positions.slice(), indices: candidate.indices.slice() }
  checkBudget()
  const validation = validateIntersections(mesh), topology = analyzeTopology(mesh)
  const components = meshTopology(mesh).connectedComponents
  checkBudget()
  if (!validation.valid || !validation.complete || !topology.closed || topology.invalidFaces || topology.invalidVertices ||
      topology.nonManifoldEdges || topology.nonManifoldVertices || topology.inconsistentEdges || topology.looseVertices ||
      topology.branchedVertices || components !== sourceComponents) throw invalidStroke()
  return { mesh, validation, repair: {
    method: 'bounded-sculpt-volume-reconstruction' as const, voxelMm: .2,
    editedPairs: editedValidation.pairs, editedValidation, remesh: rebuilt.metrics.remesh,
    inputFaces, reconstructedFaces, outputFaces: mesh.indices.length / 3, maxOutputFaces,
    simplificationToleranceMm, simplificationAttempts,
    clearancePolicy: 'deferred-to-final-cut',
    connectedComponents: components, elapsedMs: performance.now() - started,
  } }
}
