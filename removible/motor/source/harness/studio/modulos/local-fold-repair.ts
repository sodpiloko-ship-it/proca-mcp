// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { validateIntersections, type MeshData, type IntersectionReport } from './geometry-validator'

export type LocalFoldRepairErrorCode = 'local_repair_invalid_limit' | 'local_repair_invalid_source' | 'local_repair_too_many_intersections' | 'local_repair_locked_boundary' | 'local_repair_stalled' | 'local_repair_iteration_limit' | 'local_repair_final_validation'
export type LocalFoldRepairErrorDetails = {
  maxDeviationMm: number
  maxIterations: number
  iteration?: number
  initialPairs?: number
  pairs?: number
  degenerateTriangles?: number
  invalidTriangles?: number
  validationComplete?: boolean
}
export class LocalFoldRepairError extends Error {
  readonly code: LocalFoldRepairErrorCode
  readonly details: Readonly<LocalFoldRepairErrorDetails>
  constructor(code: LocalFoldRepairErrorCode, message: string, details: LocalFoldRepairErrorDetails) {
    super(message)
    this.name = 'LocalFoldRepairError'
    this.code = code
    this.details = Object.freeze({ ...details })
  }
}
export type LocalFoldRepairProgress = {
  /** Completed iteration, starting at one. */
  iteration: number
  maxIterations: number
  initialPairs: number
  pairs: number
  movedVertices: number
  maxMovementMm: number
  plateau: boolean
}
export type LocalFoldRepairOptions = { maxDeviationMm?: number; maxIterations?: number; allowBoundaryRepair?: boolean; onProgress?: (progress: LocalFoldRepairProgress) => void }
export type LocalFoldRepairResult = {
  mesh: MeshData
  validation: IntersectionReport
  initialPairs: number
  history: Array<{ iteration: number; step: number; pairs: number; movedVertices: number; maxMovement: number; plateau: boolean }>
  movedVertices: number
  movedVertexIds: number[]
  maxMovement: number
  certifiedHausdorffBound: number
  affectedBounds: [number[], number[]] | null
  boundaryVerticesMoved: number
  maxBoundaryMovement: number
  boundaryRepairAttempted: boolean
  attempts: number
  totalIterations: number
  unchangedConnectivity: true
  ms: number
}

/** Input fold repair, independent of base construction. Only vertices of detected
 * intersecting triangles may move; every other vertex and all connectivity remain
 * fixed. Boundary vertices are locked in the initial search; closing a scan may
 * explicitly retry only vertices of conflicting faces at its boundary. Maximum movement is hard-capped at
 * 0.05 mm relative to input, including Float32 rounding. At most three consecutive
 * steps may retain the same intersection count, provided stored coordinates move.
 * This allows a fold to pass through a count plateau without relaxing the final
 * complete intersection check or increasing the displacement budget.
 *
 * With identical triangle connectivity, barycentric correspondence bounds BOTH
 * directed Hausdorff distances by max vertex movement. This is a surface-wide
 * conservative bound, not a vertex-only sampling estimate. */
export function repairLocalFolds(source: MeshData, options: LocalFoldRepairOptions = {}): LocalFoldRepairResult {
  const start = performance.now()
  try { return repairFoldPass(source, options, false) } catch (error) {
    if (!options.allowBoundaryRepair || !(error instanceof LocalFoldRepairError) ||
      !['local_repair_locked_boundary', 'local_repair_stalled', 'local_repair_iteration_limit'].includes(error.code)) throw error
    // Restart from the source, never accumulate two displacement budgets.
    const result = repairFoldPass(source, options, true)
    result.attempts = 2
    result.totalIterations += error.details.iteration ?? 0
    result.ms = performance.now() - start
    return result
  }
}

function repairFoldPass(source: MeshData, options: LocalFoldRepairOptions, repairBoundary: boolean): LocalFoldRepairResult {
  const start = performance.now(), maxDeviationMm = options.maxDeviationMm ?? 0.05, maxIterations = options.maxIterations ?? 24
  if (!(maxDeviationMm > 0 && maxDeviationMm <= 0.05) || !Number.isFinite(maxDeviationMm)) throw new LocalFoldRepairError('local_repair_invalid_limit', 'La reparación local requiere un desplazamiento máximo mayor que 0 y no mayor que 0.05 mm.', { maxDeviationMm, maxIterations })
  if (!Number.isInteger(maxIterations) || maxIterations < 1 || maxIterations > 24) throw new LocalFoldRepairError('local_repair_invalid_limit', 'La reparación local requiere entre 1 y 24 iteraciones completas.', { maxDeviationMm, maxIterations })
  let current: MeshData = { positions: source.positions.slice(), indices: source.indices }
  let validation = validateIntersections(current, { maxExamples: 10000 })
  const initialPairs = validation.pairs, history: LocalFoldRepairResult['history'] = []
  const failure = (code: LocalFoldRepairErrorCode, message: string): LocalFoldRepairError => new LocalFoldRepairError(code, message, {
    maxDeviationMm, maxIterations, iteration: history.length, initialPairs, pairs: validation.pairs,
    degenerateTriangles: validation.degenerateTriangles, invalidTriangles: validation.invalidTriangles, validationComplete: validation.complete,
  })
  let plateauSteps = 0
  if (validation.degenerateTriangles || validation.invalidTriangles) throw failure('local_repair_invalid_source', `La reparación local detectó ${validation.degenerateTriangles} caras degeneradas y ${validation.invalidTriangles} caras inválidas. Corrige esas caras antes de preparar la base; la malla original se conserva.`)
  const vertexCount = source.positions.length / 3
  // Compact sorted numeric edge keys avoid allocating a Set for every scan vertex.
  const boundary = new Set<number>()
  if (!validation.valid) {
    const edges = new Float64Array(source.indices.length)
    for (let f = 0; f < source.indices.length; f += 3) for (let j = 0; j < 3; j++) {
      const a = source.indices[f + j], b = source.indices[f + (j + 1) % 3]
      edges[f + j] = Math.min(a, b) * vertexCount + Math.max(a, b)
    }
    edges.sort()
    for (let i = 0; i < edges.length;) {
      let end = i + 1; while (end < edges.length && edges[end] === edges[i]) end++
      if (end - i === 1) { const a = Math.floor(edges[i] / vertexCount); boundary.add(a); boundary.add(edges[i] - a * vertexCount) }
      i = end
    }
  }
  // No interior move can resolve a pair whose six corners are all locked.
  // Avoid spending iterative checks on other folds before the necessary retry.
  if (!repairBoundary && validation.examples.some(example => example.faces.every(face =>
    [0, 1, 2].every(j => boundary.has(source.indices[face * 3 + j]))))) {
    throw failure('local_repair_locked_boundary', 'Hay un cruce formado únicamente por vértices del borde protegido. Requiere reparación localizada de ese borde; la malla original se conserva.')
  }
  for (let iteration = 0; iteration < maxIterations && validation.pairs > 0; iteration++) {
    if (validation.pairs > validation.examples.length) throw failure('local_repair_too_many_intersections', `La malla tiene ${validation.pairs} cruces, más de los que puede resolver esta reparación local acotada. Requiere corrección localizada antes de preparar la base; la malla original se conserva.`)
    const neighbors = new Map<number, Set<number>>()
    for (const example of validation.examples) for (const face of example.faces) for (let j = 0; j < 3; j++) {
      const v = source.indices[face * 3 + j]
      if ((repairBoundary || !boundary.has(v)) && !neighbors.has(v)) neighbors.set(v, new Set())
    }
    if (!neighbors.size) throw failure('local_repair_locked_boundary', `Los ${validation.pairs} cruces restantes afectan únicamente vértices del borde protegido. No se moverá ese borde automáticamente; la malla original se conserva.`)
    for (let f = 0; f < source.indices.length; f += 3) for (let j = 0; j < 3; j++) {
      const adjacent = neighbors.get(source.indices[f + j])
      if (adjacent) { adjacent.add(source.indices[f + (j + 1) % 3]); adjacent.add(source.indices[f + (j + 2) % 3]) }
    }
    const targets = new Map<number, [number, number, number]>()
    for (const [id, adjacent] of neighbors) {
      let x = 0, y = 0, z = 0
      for (const v of adjacent) { x += current.positions[v * 3]; y += current.positions[v * 3 + 1]; z += current.positions[v * 3 + 2] }
      targets.set(id, [x / adjacent.size, y / adjacent.size, z / adjacent.size])
    }
    // All incident faces can change when one vertex moves. Pairs between two
    // other faces retain their previous exact result; include them explicitly.
    const affected: number[] = [], affectedMask = new Uint8Array(source.indices.length / 3)
    for (let f = 0; f < source.indices.length / 3; f++) {
      const i = f * 3
      if (targets.has(source.indices[i]) || targets.has(source.indices[i + 1]) || targets.has(source.indices[i + 2])) { affected.push(f); affectedMask[f] = 1 }
    }
    const unaffectedPairs = validation.examples.filter(ex => !affectedMask[ex.faces[0]] && !affectedMask[ex.faces[1]])
    const affectedFaces = Uint32Array.from(affected)
    let accepted = false
    for (const step of [0.5, 0.25, 0.125, 0.0625]) {
      const candidate: MeshData = { positions: current.positions.slice(), indices: source.indices }
      let withinBound = true, maxStepMovement = 0
      for (const [id, target] of targets) {
        const off = id * 3
        let dx = current.positions[off] + step * (target[0] - current.positions[off]) - source.positions[off]
        let dy = current.positions[off + 1] + step * (target[1] - current.positions[off + 1]) - source.positions[off + 1]
        let dz = current.positions[off + 2] + step * (target[2] - current.positions[off + 2]) - source.positions[off + 2]
        const d = Math.hypot(dx, dy, dz)
        // Rounding headroom; actual stored positions are checked below.
        if (d > maxDeviationMm * 0.999) { const s = maxDeviationMm * 0.999 / d; dx *= s; dy *= s; dz *= s }
        candidate.positions[off] = source.positions[off] + dx
        candidate.positions[off + 1] = source.positions[off + 1] + dy
        candidate.positions[off + 2] = source.positions[off + 2] + dz
        maxStepMovement = Math.max(maxStepMovement, Math.hypot(candidate.positions[off] - current.positions[off], candidate.positions[off + 1] - current.positions[off + 1], candidate.positions[off + 2] - current.positions[off + 2]))
        if (Math.hypot(candidate.positions[off] - source.positions[off], candidate.positions[off + 1] - source.positions[off + 1], candidate.positions[off + 2] - source.positions[off + 2]) > maxDeviationMm) withinBound = false
      }
      if (!withinBound || maxStepMovement <= validation.tolerance) continue
      const partial = validateIntersections(candidate, { maxExamples: 10000, affectedFaces })
      const check: IntersectionReport = { ...partial,
        pairs: partial.pairs + unaffectedPairs.length,
        coplanarPairs: partial.coplanarPairs + unaffectedPairs.filter(ex => ex.kind === 'coplanar-area').length,
        contactPairs: partial.contactPairs + unaffectedPairs.filter(ex => ex.kind === 'contact').length,
        examples: [...partial.examples, ...unaffectedPairs],
      }
      const plateau = check.pairs === validation.pairs
      if ((check.pairs < validation.pairs || plateau && plateauSteps < 3) && check.complete && check.degenerateTriangles === 0 && check.invalidTriangles === 0) {
        plateauSteps = plateau ? plateauSteps + 1 : 0
        current = candidate; validation = check
        let movedVertices = 0, maxMovement = 0
        for (let v = 0; v < source.positions.length; v += 3) {
          const d = Math.hypot(current.positions[v] - source.positions[v], current.positions[v + 1] - source.positions[v + 1], current.positions[v + 2] - source.positions[v + 2])
          if (d > 0) movedVertices++; maxMovement = Math.max(maxMovement, d)
        }
        history.push({ iteration, step, pairs: check.pairs, movedVertices, maxMovement, plateau })
        try { options.onProgress?.({ iteration: iteration + 1, maxIterations, initialPairs, pairs: check.pairs, movedVertices, maxMovementMm: maxMovement, plateau }) } catch { /* An observer must not alter the geometry or its acceptance. */ }
        accepted = true; break
      }
    }
    if (!accepted) throw failure('local_repair_stalled', `La reparación local se detuvo con ${validation.pairs} cruces: no encontró otro paso seguro dentro de ${maxDeviationMm} mm ${repairBoundary ? 'incluido el defecto del borde' : 'y sin mover el borde'}. La malla original se conserva.`)
  }
  if (validation.pairs) throw failure('local_repair_iteration_limit', `La reparación local agotó ${maxIterations} iteraciones y quedan ${validation.pairs} cruces. No se amplió el límite de ${maxDeviationMm} mm; la malla original se conserva.`)
  // Partial checks guide the search only. No repaired result is released without
  // an independent full traversal using the original connectivity and face IDs.
  if (initialPairs) validation = validateIntersections(current, { maxExamples: 10000 })
  if (!validation.valid || !validation.complete || validation.scope !== 'full') throw failure('local_repair_final_validation', `La validación completa rechazó la reparación: ${validation.pairs} cruces, ${validation.degenerateTriangles} caras degeneradas y ${validation.invalidTriangles} caras inválidas${validation.complete ? '' : '; análisis incompleto'}. La malla original se conserva.`)
  let maxMovement = 0, boundaryVerticesMoved = 0, maxBoundaryMovement = 0
  const movedVertexIds: number[] = [], min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (let v = 0; v < source.positions.length; v += 3) {
    const d = Math.hypot(current.positions[v] - source.positions[v], current.positions[v + 1] - source.positions[v + 1], current.positions[v + 2] - source.positions[v + 2])
    if (d > 0) { if (boundary.has(v / 3)) { boundaryVerticesMoved++; maxBoundaryMovement = Math.max(maxBoundaryMovement, d) } movedVertexIds.push(v / 3); for (let c = 0; c < 3; c++) { min[c] = Math.min(min[c], current.positions[v + c], source.positions[v + c]); max[c] = Math.max(max[c], current.positions[v + c], source.positions[v + c]) } }
    maxMovement = Math.max(maxMovement, d)
  }
  return { mesh: current, validation, initialPairs, history, movedVertices: movedVertexIds.length, movedVertexIds, maxMovement,
    certifiedHausdorffBound: maxMovement, affectedBounds: movedVertexIds.length ? [min, max] : null,
    boundaryVerticesMoved, maxBoundaryMovement, boundaryRepairAttempted: repairBoundary, attempts: 1, totalIterations: history.length, unchangedConnectivity: true, ms: performance.now() - start }
}
