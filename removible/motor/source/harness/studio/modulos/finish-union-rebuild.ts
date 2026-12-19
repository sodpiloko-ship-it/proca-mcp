// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import {getManifold, toManifold, fromManifoldIndexed} from '../../../core/src/geometry/manifold'
import {analyzeTopology} from './orientacion-topologica'
import {validateIntersections, type MeshData} from './geometry-validator'
import {meshTopology} from './cera'
import {shellSigns} from './boolean-union-repair'

/** Detail is a derived design surface. Reconstruct its Boolean triangulation
 * before sculpt refinement instead of locking every inherited vertex. Each
 * attempt starts from the same union; tolerances never accumulate. This is
 * surface reconstruction, not voxel remeshing. The source operand is untouched. */
export async function rebuildFinishUnion(input: MeshData, targetEdgeMm: number) {
  if (!Number.isFinite(targetEdgeMm) || targetEdgeMm < .04 || targetEdgeMm > .3) throw new Error('Calidad de terminación inválida.')
  const started=performance.now(), before=meshTopology(input), signs=shellSigns(input)
  const wasm=await getManifold(), solid=toManifold(wasm,input)
  const tolerances=[...new Set([.0001,.001,Math.min(.01,targetEdgeMm*.05)])].sort((a,b)=>a-b)
  let attempts=0
  try {
    if (solid.status()!=='NoError'||solid.isEmpty()||signs==='invalid') throw new Error('La unión de terminación no forma un sólido.')
    for (const toleranceMm of tolerances) {
      if (solid.tolerance()>toleranceMm) continue
      const reconstructed=solid.simplify(toleranceMm)
      attempts++
      try {
        if (reconstructed.status()!=='NoError'||reconstructed.isEmpty()||reconstructed.tolerance()>toleranceMm) continue
        const mesh=fromManifoldIndexed(reconstructed), topology=analyzeTopology(mesh), shape=meshTopology(mesh)
        if (!topology.closed||topology.nonManifoldEdges||topology.nonManifoldVertices||topology.invalidFaces||topology.invalidVertices||topology.inconsistentEdges||topology.looseVertices||shape.connectedComponents!==before.connectedComponents||shellSigns(mesh)!==signs||shape.volume<=0) continue
        const validation=validateIntersections(mesh,{maxPairs:1})
        if (!validation.valid||!validation.complete||validation.scope!=='full') continue
        return {mesh,metrics:{method:'union-surface-reconstruction',toleranceMm,attempts,elapsedMs:performance.now()-started,validation}}
      } finally {reconstructed.delete()}
    }
    throw new Error('No se pudo reconstruir la superficie unida de terminación para remallarla; se conserva Estructura.')
  } finally {solid.delete()}
}
