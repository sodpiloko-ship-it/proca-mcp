// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { meshTopology } from './cera'
import { validateIntersections, type IntersectionReport, type MeshData } from './geometry-validator'

type Sliver = { vertices: number[]; edgeLengths: number[] }
export type SliverRepairResult = {
  mesh: MeshData
  validation: IntersectionReport
  collapses: number
  /** Maximum accumulated contraction path over all original vertex lineages. */
  maxDisplacementMm: number
  maxEdgeCollapseMm: number
  candidateValidations: number
  fullValidations: number
}

/** An intermediate search result, deliberately not a whole-mesh certificate.
 * Only the bounded blockout-union fallback consumes it; its next step must run
 * fresh FULL validation before any surface can be returned to the caller. */
export type SliverRepairCandidate = Omit<SliverRepairResult, 'validation'> & {
  initialValidation: IntersectionReport
  remainingDegenerateTriangles: number
}

function findSlivers(mesh: MeshData, tolerance: number): Sliver[] {
  const result: Sliver[] = [], p = mesh.positions, idx = mesh.indices
  for (let face = 0; face < idx.length; face += 3) {
    const vertices = [idx[face], idx[face + 1], idx[face + 2]]
    const a = vertices[0] * 3, b = vertices[1] * 3, c = vertices[2] * 3
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    const edgeLengths = [Math.hypot(ux, uy, uz), Math.hypot(vx - ux, vy - uy, vz - uz), Math.hypot(vx, vy, vz)]
    const twiceArea = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
    const longest = Math.max(...edgeLengths)
    if (longest <= tolerance || twiceArea <= longest * tolerance) result.push({ vertices, edgeLengths })
  }
  return result
}

/** Contract only an edge whose link is exactly its two incident opposite vertices.
 * Retain an existing Float32 point: never smooth or perturb the surrounding scan. */
function contractEdge(mesh: MeshData, kept: number, removed: number, lineageBounds: Float64Array, keptBound: number): { mesh: MeshData; affectedFaces: Uint32Array; lineageBounds: Float64Array } | null {
  const neighborsKept = new Set<number>(), neighborsRemoved = new Set<number>(), opposites: number[] = []
  const indices = mesh.indices
  for (let face = 0; face < indices.length; face += 3) {
    const tri = [indices[face], indices[face + 1], indices[face + 2]]
    const hasKept = tri.includes(kept), hasRemoved = tri.includes(removed)
    if (hasKept) for (const v of tri) neighborsKept.add(v)
    if (hasRemoved) for (const v of tri) neighborsRemoved.add(v)
    if (hasKept && hasRemoved) opposites.push(tri.find(v => v !== kept && v !== removed)!)
  }
  neighborsKept.delete(kept); neighborsKept.delete(removed)
  neighborsRemoved.delete(kept); neighborsRemoved.delete(removed)
  const shared = [...neighborsKept].filter(v => neighborsRemoved.has(v))
  if (opposites.length !== 2 || shared.length !== 2 || shared.some(v => !opposites.includes(v))) return null

  const vertexMap = new Map<number, number>(), positions: number[] = [], faces: number[] = [], affectedFaces: number[] = [], bounds: number[] = []
  for (let face = 0; face < indices.length; face += 3) {
    const before = [indices[face], indices[face + 1], indices[face + 2]]
    const tri = before.map(v => v === removed ? kept : v)
    if (tri[0] === tri[1] || tri[1] === tri[2] || tri[2] === tri[0]) continue
    if (before.includes(removed)) {
      // Include every surviving incidence of the moved/index-merged vertex.
      // The other faces keep exactly their coordinates and adjacency to each
      // other; compaction changes labels only, so their old pair verdicts hold.
      affectedFaces.push(faces.length / 3)
      const normal = (vertices: number[]): number[] => {
        const p = mesh.positions, a = vertices[0] * 3, b = vertices[1] * 3, c = vertices[2] * 3
        const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
        const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
        return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
      }
      const oldNormal = normal(before), newNormal = normal(tri)
      if (oldNormal[0] * newNormal[0] + oldNormal[1] * newNormal[1] + oldNormal[2] * newNormal[2] <= 0) return null
    }
    for (const vertex of tri) {
      let mapped = vertexMap.get(vertex)
      if (mapped === undefined) {
        mapped = positions.length / 3; vertexMap.set(vertex, mapped)
        positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2])
        bounds.push(vertex === kept ? keptBound : lineageBounds[vertex])
      }
      faces.push(mapped)
    }
  }
  return { mesh: { positions: new Float32Array(positions), indices: new Uint32Array(faces) }, affectedFaces: new Uint32Array(affectedFaces), lineageBounds: new Float64Array(bounds) }
}

/** Bounded cleanup of sub-micron Boolean slivers, never a general mesh repair.
 * Every candidate retains closure/components. A face-only preflight avoids
 * traversing every unchanged triangle pair before a known tiny-edge repair.
 * Candidates are never certificates: a fresh final FULL is mandatory, including
 * any pre-existing conflicts outside the repaired region. The intermediate
 * protected-source path retains its FULL precondition unless the explicit
 * pre-kernel candidate mode is selected; that mode cannot certify a mesh. */
function repairSlivers(input: MeshData, options: { maxDistanceMm?: number; maxCollapses?: number; allowResidualDegenerates?: boolean; faceOnlyPreflight?: boolean }, original?: MeshData): SliverRepairResult | SliverRepairCandidate {
  const maxDistanceMm = Math.min(.0002, options.maxDistanceMm ?? .0002)
  const maxCollapses = Math.min(16, Math.max(0, Math.floor(options.maxCollapses ?? 16)))
  const intermediate = original !== undefined
  const initialFull = intermediate && !options.faceOnlyPreflight
  let mesh = input, validation = validateIntersections(input, initialFull ? { maxPairs: 9 } : { affectedFaces: new Uint32Array(0) }), collapses = 0, maxDisplacementMm = 0, maxEdgeCollapseMm = 0, candidateValidations = 0
  let fullValidations = initialFull ? 1 : 0
  if (!intermediate && !validation.degenerateTriangles && !validation.invalidTriangles) {
    validation = validateIntersections(input, { maxPairs: 1 }); fullValidations++
  }
  const initialValidation = validation
  // Only a complete zero-crossing input may hand residual facets to the
  // bounded altitude stage. This intermediate result is never a certificate.
  const allowResidual = intermediate && options.allowResidualDegenerates && initialValidation.scope === 'full' && initialValidation.complete && initialValidation.pairs === 0
  const protectedCoordinates = original ? new Set<string>() : null
  const coordinate = (p: Float32Array, v: number) => `${p[v * 3]},${p[v * 3 + 1]},${p[v * 3 + 2]}`
  if (original) for (let v = 0; v < original.positions.length / 3; v++) protectedCoordinates!.add(coordinate(original.positions, v))
  const topology = meshTopology(input)
  const fail = () => Object.assign(new Error('La unión presenta cruces o caras degeneradas que no admiten reparación localizada; se conserva la malla anterior.'), { fullValidations, initialValidation })
  if (!topology.closed || !validation.complete || (!intermediate && validation.pairs) || validation.pairs > 8 || validation.invalidTriangles || validation.degenerateTriangles > maxCollapses) throw fail()
  let lineageBounds: Float64Array = new Float64Array(validation.degenerateTriangles ? input.positions.length / 3 : 0)
  while (validation.degenerateTriangles && collapses < maxCollapses) {
    const slivers = findSlivers(mesh, validation.tolerance)
    let accepted = false
    for (const sliver of slivers) {
      const edges = [[0, 1], [1, 2], [2, 0]].map((pair, index) => ({ pair, distance: sliver.edgeLengths[index] })).sort((a, b) => a.distance - b.distance)
      for (const { pair, distance } of edges) {
        if (distance > maxDistanceMm) continue
        for (const reverse of [false, true]) {
          const kept = sliver.vertices[pair[reverse ? 1 : 0]], removed = sliver.vertices[pair[reverse ? 0 : 1]]
          // Every original vertex merged into `removed` travels this edge too.
          // Keep the accumulated path, not the net endpoint displacement. A
          // triangle's barycentric image is bounded by its vertex paths, so
          // independent contractions share the maximum rather than their sum.
          const keptBound = Math.max(lineageBounds[kept], lineageBounds[removed] + distance)
          if (keptBound > maxDistanceMm) continue
          // A derived cut point can contract onto a scan point, but never remove
          // a distinct exact coordinate belonging to the original operand.
          if (protectedCoordinates?.has(coordinate(mesh.positions, removed)) && coordinate(mesh.positions, removed) !== coordinate(mesh.positions, kept)) continue
          const contracted = contractEdge(mesh, kept, removed, lineageBounds, keptBound)
          if (!contracted) continue
          const candidate = contracted.mesh
          const candidateTopology = meshTopology(candidate)
          if (!candidateTopology.closed || candidateTopology.connectedComponents !== topology.connectedComponents || Math.sign(candidateTopology.volume) !== Math.sign(topology.volume)) continue
          // A pathological Boolean result must not turn a bounded local repair
          // into hundreds of BVH checks on the browser's only worker.
          if (candidateValidations >= 32) throw fail()
          candidateValidations++
          const report = validateIntersections(candidate, { maxPairs: 1, affectedFaces: contracted.affectedFaces })
          if (!report.complete || report.pairs || report.invalidTriangles || report.degenerateTriangles >= validation.degenerateTriangles) continue
          mesh = candidate; lineageBounds = contracted.lineageBounds; validation = report; collapses++; maxDisplacementMm = Math.max(maxDisplacementMm, keptBound); maxEdgeCollapseMm = Math.max(maxEdgeCollapseMm, distance); accepted = true
          break
        }
        if (accepted) break
      }
      if (accepted) break
    }
    if (!accepted) {
      if (allowResidual) break
      throw fail()
    }
  }
  if (intermediate) {
    if (validation.degenerateTriangles && !allowResidual) throw fail()
    return { mesh, initialValidation, remainingDegenerateTriangles: validation.degenerateTriangles, collapses, maxDisplacementMm, maxEdgeCollapseMm, candidateValidations, fullValidations }
  }
  if (collapses) { validation = validateIntersections(mesh, { maxPairs: 1 }); fullValidations++ }
  if (!validation.valid) throw fail()
  return { mesh, validation, collapses, maxDisplacementMm, maxEdgeCollapseMm, candidateValidations, fullValidations }
}

export function repairBooleanSlivers(input: MeshData, options: { maxDistanceMm?: number; maxCollapses?: number } = {}): SliverRepairResult {
  return repairSlivers(input, options) as SliverRepairResult
}

/** Prepare only tiny, topologically legal contractions for the next FULL
 * crossing-repair step. Existing crossings are never declared valid here.
 * The optional face-only mode uses the ordinary fast-path preflight with
 * Original locked; all degeneracy must clear before bounded FULL crossing
 * diagnosis. It cannot hand residual facets to the altitude stage. */
export function prepareBooleanSliversCandidate(input: MeshData, original: MeshData, options: { maxDistanceMm?: number; allowResidualDegenerates?: boolean; faceOnlyPreflight?: boolean } = {}): SliverRepairCandidate {
  return repairSlivers(input, options, original) as SliverRepairCandidate
}
