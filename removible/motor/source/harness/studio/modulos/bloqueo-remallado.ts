// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { remeshForSculpt, type MeshData, type RemeshResult } from './remallado'
import { analyzeTopology } from './orientacion-topologica'
import { disposeBlockoutRemeshCertificate, type BlockoutRemeshCertificate } from './bloqueo-certificado'

/** Refine the FINAL union, including scan faces and all independent bodies.
 * Original is never modified. Surface subdivision supplies sculpt vertices
 * without smoothing away anatomy or reintroducing undercuts by reprojection.
 */
export async function remeshBlockoutForSculpt(mesh: MeshData, targetEdgeMm: number, certificate?: BlockoutRemeshCertificate): Promise<RemeshResult> {
  let result: RemeshResult
  try {
    result = await remeshForSculpt(mesh, {
      targetEdgeMm, method: 'engine-split', iterations: 8,
      splitThresholdRatio: 4 / 3, stopAtQuality: true, blockoutCertificate: certificate,
      maxTriangles: 2000000, timeBudgetMs: 25000,
    })
  } finally { disposeBlockoutRemeshCertificate(certificate) }
  const report = result.metrics.remesh.geometryValidation
  const health = analyzeTopology(result.mesh)
  if (!health.closed || health.nonManifoldEdges || health.nonManifoldVertices ||
      health.inconsistentEdges || health.invalidFaces || health.invalidVertices || health.looseVertices ||
      !report?.valid || !report.complete || report.scope !== 'full') {
    throw new Error('El remallado de Bloqueo no produjo una superficie válida para editar; se conserva la malla anterior.')
  }
  if (!result.metrics.remesh.qualityAchieved) {
    throw Object.assign(new Error('El remallado de Bloqueo no alcanzó la densidad necesaria para editar por secciones; se conserva la malla anterior.'), { remesh: result.metrics.remesh })
  }
  return result
}
