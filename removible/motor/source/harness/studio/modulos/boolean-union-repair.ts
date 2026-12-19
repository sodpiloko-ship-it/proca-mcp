// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { getManifold, toManifold, fromManifoldIndexed } from '../../../core/src/geometry/manifold'
import { analyzeTopology } from './orientacion-topologica'
import { validateIntersections, type IntersectionReport, type MeshData } from './geometry-validator'
import { repairBooleanSlivers, prepareBooleanSliversCandidate, type SliverRepairResult, type SliverRepairCandidate } from './boolean-slivers'
import { regularizeBooleanCrossings, type BooleanCrossingRepair } from './boolean-crossings'
import { regularizeBooleanAltitude, type BooleanAltitudeRepair } from './boolean-altitude'
import { meshTopology } from './cera'

/** Preserve cavity orientation as well as shell count across reconstruction. */
export function shellSigns(mesh: MeshData): string {
  const count = mesh.positions.length / 3, parent = Uint32Array.from({ length: count }, (_, i) => i)
  const find = (v: number): number => {
    while (parent[v] !== v) { parent[v] = parent[parent[v]]; v = parent[v] }
    return v
  }
  for (let f = 0; f < mesh.indices.length; f += 3) {
    const a = mesh.indices[f], b = mesh.indices[f + 1], c = mesh.indices[f + 2]
    if (a >= count || b >= count || c >= count) return 'invalid'
    parent[find(b)] = find(a); parent[find(c)] = find(a)
  }
  const volumes = new Map<number, number>(), p = mesh.positions
  for (let f = 0; f < mesh.indices.length; f += 3) {
    const root = find(mesh.indices[f]), origin = root * 3
    const a = mesh.indices[f] * 3, b = mesh.indices[f + 1] * 3, c = mesh.indices[f + 2] * 3
    const ax = p[a] - p[origin], ay = p[a + 1] - p[origin + 1], az = p[a + 2] - p[origin + 2]
    const bx = p[b] - p[origin], by = p[b + 1] - p[origin + 1], bz = p[b + 2] - p[origin + 2]
    const cx = p[c] - p[origin], cy = p[c + 1] - p[origin + 1], cz = p[c + 2] - p[origin + 2]
    volumes.set(root, (volumes.get(root) ?? 0) + ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx))
  }
  const signs = [0, 0, 0]
  for (const volume of volumes.values()) {
    if (!Number.isFinite(volume)) return 'invalid'
    signs[volume < 0 ? 0 : volume > 0 ? 2 : 1]++
  }
  return signs.join(',')
}

export type BooleanUnionRepair = SliverRepairResult & {
  numericalRepair: null | {
    method: 'protected-local' | 'reconstructed-local'
    simplifyToleranceMm: number
    reconstructionPasses: number
    totalSimplifyToleranceMm: number
    crossingVertices: number
    maxCrossingDisplacementMm: number
    totalCrossingDisplacementMm: number
    localProposals: number
    maxLocalProposals: number
    sourceValidated: boolean
    altitudeRepair: Omit<BooleanAltitudeRepair, 'mesh' | 'validation'> | null
    elapsedMs: number
  }
}

/** Preserve the existing fast path. Only its rejected Float32 Boolean result
 * enters protected local repair, then bounded reconstruction if needed; no
 * caller-supplied validity flag is used.
 * The original operand must itself pass FULL, and only a fresh FULL-valid,
 * strictly closed final surface can leave this function. */
export async function repairSolidUnion(input: MeshData, originalSource: MeshData | (() => MeshData), requireSingleComponent = true, options: { maxDistanceMm?: number } = {}): Promise<BooleanUnionRepair> {
  let attemptedFullValidations = 0, initialDegenerates = 0
  try {
    const direct = repairBooleanSlivers(input, options)
    if (requireSingleComponent && meshTopology(direct.mesh).connectedComponents !== 1) throw new Error('La unión no admite regularización geométrica: Bloqueo debe contener un solo componente conectado; se conserva la malla anterior.')
    return { ...direct, numericalRepair: null }
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('no admiten reparación localizada')) throw error
    const failed = error as Error & { fullValidations?: number; initialValidation?: IntersectionReport }
    attemptedFullValidations = Number(failed.fullValidations) || 0
    initialDegenerates = failed.initialValidation?.degenerateTriangles ?? 0
  }
  const started = performance.now()
  const fail = () => new Error('La unión no admite regularización geométrica localizada; se conserva la malla anterior.')
  // Keep the exceptional browser operation bounded. An over-budget model must
  // fail explicitly rather than silently switch to a coarser anatomical mesh.
  if (input.indices.length / 3 > 1_000_000 || input.positions.length / 3 > 600_000) throw fail()
  const original = typeof originalSource === 'function' ? originalSource() : originalSource
  const originalValidation = validateIntersections(original, { maxPairs: 1 })
  if (!originalValidation.valid) throw fail()
  // The union already happened before this function. Numerical cleanup must
  // preserve its shells, including when a caller legitimately allows several.
  const expectedComponents = meshTopology(input).connectedComponents
  const expectedSigns = shellSigns(input)
  if (expectedSigns === 'invalid') throw fail()
  let current = input, previousDegenerates = initialDegenerates, previousFullValidations = attemptedFullValidations + 1
  const finish = (candidate: SliverRepairCandidate, fixed: BooleanCrossingRepair | BooleanAltitudeRepair, altitude: BooleanAltitudeRepair | null, pass: number): BooleanUnionRepair => {
    if (!fixed.validation.valid || !fixed.validation.complete || fixed.validation.scope !== 'full') throw fail()
    const finalTopology = analyzeTopology(fixed.mesh)
    const finalComponents = meshTopology(fixed.mesh).connectedComponents
    if (!finalTopology.closed || finalTopology.nonManifoldEdges || finalTopology.nonManifoldVertices || finalTopology.invalidFaces || finalTopology.invalidVertices || finalTopology.inconsistentEdges || finalTopology.looseVertices || finalComponents !== expectedComponents || shellSigns(fixed.mesh) !== expectedSigns || (requireSingleComponent && finalComponents !== 1)) throw fail()
    const altitudeMetrics = altitude ? (({ mesh: _mesh, validation: _validation, ...metrics }) => metrics)(altitude) : null
    return {
      mesh: fixed.mesh, validation: fixed.validation,
      collapses: candidate.collapses,
      maxDisplacementMm: candidate.maxDisplacementMm,
      maxEdgeCollapseMm: candidate.maxEdgeCollapseMm,
      candidateValidations: candidate.candidateValidations + fixed.candidateValidations,
      fullValidations: previousFullValidations + candidate.fullValidations + fixed.fullValidations,
      numericalRepair: {
        method: pass ? 'reconstructed-local' : 'protected-local',
        simplifyToleranceMm: pass ? .00001 : 0,
        reconstructionPasses: pass,
        totalSimplifyToleranceMm: pass * .00001,
        crossingVertices: altitude ? 0 : fixed.movedVertices,
        maxCrossingDisplacementMm: altitude ? 0 : fixed.maxDisplacementMm,
        totalCrossingDisplacementMm: altitude ? 0 : fixed.totalDisplacementMm,
        localProposals: fixed.localProposals,
        maxLocalProposals: fixed.maxLocalProposals,
        sourceValidated: true,
        altitudeRepair: altitudeMetrics,
        elapsedMs: performance.now() - started,
      },
    }
  }
  // Duplicate Float32 cut points can inflate raw contact counts. Use exactly
  // the fast path's bounded, affected-checked contractions, with Original now
  // locked, before introducing a kernel retriangulation. The candidate is not
  // trusted: crossing repair still requires complete FULL with at most 8 pairs
  // and a fresh final FULL. Failed proposals are discarded before reconstruction.
  // Inputs beyond the existing 16-face budget skip this attempt entirely.
  if (initialDegenerates <= 16) {
    let consumedFullValidations = 0
    try {
      const candidate = prepareBooleanSliversCandidate(input, original, { ...options, faceOnlyPreflight: true })
      consumedFullValidations += candidate.fullValidations
      const fixed = regularizeBooleanCrossings(candidate.mesh, original)
      consumedFullValidations += fixed.fullValidations
      return finish(candidate, fixed, null, 0)
    } catch (error) {
      if (!(error instanceof Error) || (!error.message.includes('reparación localizada') && !error.message.includes('regularización geométrica localizada'))) throw error
      previousFullValidations += consumedFullValidations + (Number((error as Error & { fullValidations?: number }).fullValidations) || 0)
    }
  }
  const wasm = await getManifold()
  // One extra Float32 roundtrip is allowed only when the first reconstruction
  // reduced degeneracy without producing crossings. No unbounded retry loop.
  for (let pass = 1; pass <= 2; pass++) {
    const imported = toManifold(wasm, current)
    let simplified: ReturnType<typeof toManifold> | undefined
    let roundtrip: MeshData
    try {
      if (imported.status() !== 'NoError' || imported.isEmpty() || imported.tolerance() > .00001) throw fail()
      simplified = imported.simplify(.00001)
      if (simplified.status() !== 'NoError' || simplified.isEmpty() || simplified.tolerance() > .00001) throw fail()
      roundtrip = fromManifoldIndexed(simplified)
    } finally { simplified?.delete(); imported.delete() }
    const topology = analyzeTopology(roundtrip)
    if (!topology.closed || topology.nonManifoldEdges || topology.nonManifoldVertices || topology.invalidFaces || topology.inconsistentEdges || topology.looseVertices || meshTopology(roundtrip).connectedComponents !== expectedComponents || shellSigns(roundtrip) !== expectedSigns) throw fail()
    let candidate: ReturnType<typeof prepareBooleanSliversCandidate>
    try { candidate = prepareBooleanSliversCandidate(roundtrip, original, { ...options, allowResidualDegenerates: true }) }
    catch (error) {
      const failed = error as Error & { fullValidations?: number; initialValidation?: IntersectionReport }
      const diagnosis = failed.initialValidation
      if (!(error instanceof Error) || pass !== 1 || !diagnosis?.complete || diagnosis.scope !== 'full' || diagnosis.pairs || diagnosis.invalidTriangles ||
          !diagnosis.degenerateTriangles || diagnosis.degenerateTriangles >= previousDegenerates) throw error
      previousFullValidations += failed.fullValidations ?? 0
      previousDegenerates = diagnosis.degenerateTriangles
      current = roundtrip
      continue
    }
    // The candidate is never a certificate. Every accepted reconstruction
    // finishes with a fresh complete FULL and strict manifold topology.
    let altitude: BooleanAltitudeRepair | null = null
    try {
      if (candidate.remainingDegenerateTriangles) altitude = regularizeBooleanAltitude(candidate.mesh, original)
    } catch (error) {
      // A failed altitude proposal must not remove the established second
      // reconstruction. Restart from the untouched roundtrip, so failed or
      // partial moves/contractions cannot spend a hidden cumulative budget.
      const diagnosis = candidate.initialValidation
      if (!(error instanceof Error) || !error.message.includes('regularización de altura localizada') || pass !== 1 || !diagnosis.complete || diagnosis.pairs || diagnosis.invalidTriangles ||
          !diagnosis.degenerateTriangles || diagnosis.degenerateTriangles >= previousDegenerates) throw error
      previousFullValidations += candidate.fullValidations + (Number((error as Error & { fullValidations?: number }).fullValidations) || 0)
      previousDegenerates = diagnosis.degenerateTriangles
      current = roundtrip
      continue
    }
    const fixed = altitude ?? regularizeBooleanCrossings(candidate.mesh, original)
    return finish(candidate, fixed, altitude, pass)
  }
  throw fail()
}

/** Blockout retains its stricter one-body contract. Detail permits separate design pieces. */
export async function repairBlockoutUnion(input: MeshData, originalSource: MeshData | (() => MeshData)): Promise<BooleanUnionRepair> {
  return repairSolidUnion(input, originalSource)
}
