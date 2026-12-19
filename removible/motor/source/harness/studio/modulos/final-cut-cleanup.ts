// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { repairBooleanSlivers } from './boolean-slivers'
import { regularizeBooleanAltitude } from './boolean-altitude'
import { meshTopology } from './cera'
import { validateIntersections, type MeshData } from './geometry-validator'
import { repairSolidUnion } from './boolean-union-repair'

/** Transactional, sub-micron cleanup; never return a partly repaired mesh. */
export function cleanFinalCut(input: MeshData, original: MeshData = input) {
  const before = validateIntersections(input, { affectedFaces: new Uint32Array(0) })
  const unchanged = { mesh: input, repairedDegenerates: 0, collapses: 0, movedVertices: 0, volumeDeltaMm3: 0, maxDisplacementMm: 0 }
  if (!before.degenerateTriangles || before.degenerateTriangles > 16 || before.invalidTriangles) return unchanged
  try {
    const volume = Math.abs(meshTopology(input).volume)
    let repaired
    try { repaired = { ...repairBooleanSlivers(input, { maxCollapses: 16, maxDistanceMm: .0002 }), movedVertices: 0 } }
    catch {
      // Nearly collinear facets may have no short edge. The existing altitude
      // repair locks original coordinates and bounds total motion to 0.00003 mm.
      repaired = { ...regularizeBooleanAltitude(input, original), collapses: 0 }
    }
    const volumeDeltaMm3 = Math.abs(Math.abs(meshTopology(repaired.mesh).volume) - volume)
    // At most one part per million, additionally capped at 0.0001 cubic mm.
    if (!Number.isFinite(volumeDeltaMm3) || volumeDeltaMm3 > Math.min(.0001, volume * 1e-6)) return unchanged
    return { mesh: repaired.mesh, repairedDegenerates: before.degenerateTriangles,
      collapses: repaired.collapses, movedVertices: repaired.movedVertices, volumeDeltaMm3, maxDisplacementMm: repaired.maxDisplacementMm }
  } catch { return unchanged }
}

/** The final Boolean may create more slivers than the small contraction path
 * can resolve. Reconstruct only its numerical triangulation, preserving shells
 * and the same strict volume budget. A failed proposal leaves the cut untouched. */
export async function prepareFinalCut(input:MeshData,original:MeshData){
  const local=cleanFinalCut(input,original),validation=validateIntersections(local.mesh)
  if(validation.valid&&validation.complete&&validation.scope==='full')return local
  try{
    const repaired=await repairSolidUnion(input,original,false,{maxDistanceMm:.0002})
    const volume=Math.abs(meshTopology(input).volume),volumeDeltaMm3=Math.abs(Math.abs(meshTopology(repaired.mesh).volume)-volume)
    if(!Number.isFinite(volumeDeltaMm3)||volumeDeltaMm3>Math.min(.0001,volume*1e-6))return local
    return {mesh:repaired.mesh,repairedDegenerates:validation.degenerateTriangles,collapses:repaired.collapses,
      movedVertices:(repaired.numericalRepair?.crossingVertices??0)+(repaired.numericalRepair?.altitudeRepair?.movedVertices??0),volumeDeltaMm3,
      maxDisplacementMm:repaired.maxDisplacementMm+(repaired.numericalRepair?.totalSimplifyToleranceMm??0)+(repaired.numericalRepair?.totalCrossingDisplacementMm??0)+(repaired.numericalRepair?.altitudeRepair?.totalDisplacementMm??0),
      numericalRepair:repaired.numericalRepair}
  }catch{return local}
}
