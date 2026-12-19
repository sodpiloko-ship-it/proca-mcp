// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Cierre PPR con validación de superficie y base, compartido por escritorio/web. */
import * as THREE from 'three'
import { buildValidatedBase } from './base-validada'
import { fillSecondaryBoundaryLoops as fillValidatedSecondaryLoops } from './secondary-hole-cap'
import { analyzeTopology, normalizeOpenWinding, type TopologyAnalysis } from './orientacion-topologica'
import { validateIntersections, createIntersectionContext, type IntersectionContext, type IntersectionReport } from './geometry-validator'
import { repairLocalFolds } from './local-fold-repair'
import { closeWithNormalShell, NormalShellConstructionError, type NormalShellResult } from './normal-shell-closure'

export type MeshData = { positions: Float32Array; indices: Uint32Array }

export type TopologyReport = {
  vertices: number
  triangles: number
  closed: boolean
  boundaryEdges: number
  nonManifoldEdges: number
  looseVertices: number
  duplicateVertices: number
  connectedComponents: number
  volume: number
  bounds: number[][]
  units: 'mm'
}

export type ClosureMetrics = {
  preparationTimings?: { totalMs: number; phases: Array<{ stage: string; ms: number }> }
  /** Cuerpos que ya estaban cerrados: se conservan, no se eliminan como polvo. */
  preservedClosedComponents?: number
  preparedOpenComponents?: number
  componentClosures?: Array<{ component: number; closure: ClosureMetrics }>
  /** Nonplanar computational support; never a printable planar base. */
  normalSupport?: Omit<NormalShellResult, 'mesh' | 'topology' | 'validation'>
  normalSupportFallback?: { code: NormalShellConstructionError['code']; message: string }
  preservedClosedOriginal: boolean
  filledSecondaryLoops: number
  primaryBoundaryVertices: number
  boundaryEdgesBefore: number
  boundaryEdgesAfter: number
  boundaryLoops: number
  capsAdded: number
  baseDepthMm: number
  baseZMm: number | null
  boundarySmoothIterations: number
  smoothedVertices: number
  maxBoundaryDisplacementMm: number
  maxBoundaryDisplacementLimitMm: 0.6
  dentalVerticesMoved: number
  sourceRepair?: Record<string, unknown>
  baseBoundaryRepair?: Record<string, unknown>
  normalizedFaces?: number
  extrusionTiltDegrees?: number
  extrusionAzimuthDegrees?: number
  baseCandidates?: number
  baseProjections?: number
  baseSearch?: 'normal-first'
  requestedBoundarySmooth?: number
  baseSmoothIterations?: number
  baseSmoothFallback?: boolean
  baseRingRegularization?: Record<string, unknown> | null
  maxBaseRingAdjustmentMm?: number
  baseTransitionTriangles?: number
  baseTransitionCandidates?: number
  baseTransitionInitialPairs?: number
  selfIntersectionValidation?: Record<string, unknown>
  remesh: false
  shapeTried: Array<'solid' | 'horseshoe'>
  shape: 'solid' | 'horseshoe' | null
}

export type CloseOptions = {
  baseDepth?: number
  boundarySmooth?: number
  onProgress?: (progress: { stage: string; message: string }) => void
}

export type CloseResult = {
  mesh: MeshData
  topology: TopologyReport
  closure: ClosureMetrics
}

declare const certifiedPartitionBrand: unique symbol
/** Operation-local capability; serialized data can never authorize a skipped check. */
export type CertifiedPartition = { readonly [certifiedPartitionBrand]: true }
export type CertifiedPartitionReport = Omit<IntersectionReport, 'scope'> & {
  scope: 'composed'; fullCoverage: true; fixedTriangles: number; topology: TopologyAnalysis
}
const certifiedClosures = new WeakMap<CloseResult, { mesh: MeshData; tolerance: number }>()
const certifiedPartitions = new WeakMap<CertifiedPartition, {
  positions: Float32Array; indices: Uint32Array; context: IntersectionContext | null; tolerance: number
}>()

function exactBuffer(a: Float32Array | Uint32Array, b: Float32Array | Uint32Array): boolean {
  return a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
}

/** Derive a private fixed-face proof only from an unmodified, validated closure. */
export function createCertifiedPartition(result: CloseResult, sourceVertices: number): CertifiedPartition {
  const certificate = certifiedClosures.get(result), snapshot = certificate?.mesh
  if (!certificate || !snapshot || !exactBuffer(result.mesh.positions, snapshot.positions) || !exactBuffer(result.mesh.indices, snapshot.indices)) {
    throw new Error('Certified closure is unavailable or has changed')
  }
  if (!Number.isSafeInteger(sourceVertices) || sourceVertices <= 0 || sourceVertices > snapshot.positions.length / 3) {
    throw new Error('Invalid certified source vertex count')
  }
  const fixed: number[] = []
  for (let f = 0; f < snapshot.indices.length; f += 3) {
    if (snapshot.indices[f] < sourceVertices && snapshot.indices[f + 1] < sourceVertices && snapshot.indices[f + 2] < sourceVertices) {
      fixed.push(snapshot.indices[f], snapshot.indices[f + 1], snapshot.indices[f + 2])
    }
  }
  const positions = snapshot.positions.slice(0, sourceVertices * 3), indices = new Uint32Array(fixed)
  const token = Object.freeze({}) as CertifiedPartition
  certifiedPartitions.set(token, { positions, indices, tolerance: certificate.tolerance,
    context: indices.length ? createIntersectionContext({ positions, indices }) : null })
  return token
}

/** All pairs are covered: certified unchanged pairs plus a complete appended check.
 * Face order used for BVH partitioning is temporary; caller geometry remains intact. */
export function validateCertifiedPartition(token: CertifiedPartition, mesh: MeshData): CertifiedPartitionReport {
  const started = performance.now(), proof = certifiedPartitions.get(token)
  if (!proof) throw new Error('Certified partition is unavailable or disposed')
  if (mesh.positions.length < proof.positions.length || mesh.positions.length % 3 || mesh.indices.length % 3) {
    throw new Error('Certified partition mesh is malformed')
  }
  for (let i = 0; i < proof.positions.length; i++) {
    if (!Object.is(mesh.positions[i], proof.positions[i])) throw new Error('Certified partition source positions changed')
  }
  const sourceVertices = proof.positions.length / 3
  let fixedOffset = 0, ordered = true
  for (let i = 0; i < mesh.indices.length; i += 3) {
    if (mesh.indices[i] >= sourceVertices || mesh.indices[i + 1] >= sourceVertices || mesh.indices[i + 2] >= sourceVertices) continue
    if (mesh.indices[i] !== proof.indices[fixedOffset] || mesh.indices[i + 1] !== proof.indices[fixedOffset + 1] || mesh.indices[i + 2] !== proof.indices[fixedOffset + 2]) ordered = false
    fixedOffset += 3
  }
  if (fixedOffset !== proof.indices.length) throw new Error('Certified partition source face count changed')
  // Stable-index remeshing is the normal path: no per-face strings or hash map.
  const expected = ordered ? null : new Map<string, number>()
  if (expected) for (let i = 0; i < proof.indices.length; i += 3) expected.set(`${proof.indices[i]}:${proof.indices[i + 1]}:${proof.indices[i + 2]}`, i / 3)
  const seen = new Uint8Array(proof.indices.length / 3), fixedFaceIds = new Uint32Array(seen.length)
  fixedOffset = 0
  const changed: number[] = [], changedFaceIds: number[] = []
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = mesh.indices[i], b = mesh.indices[i + 1], c = mesh.indices[i + 2]
    if (a < sourceVertices && b < sourceVertices && c < sourceVertices) {
      const slot = expected ? expected.get(`${a}:${b}:${c}`) : fixedOffset++
      if (slot === undefined || seen[slot]) throw new Error('Certified partition source faces changed')
      seen[slot] = 1; fixedFaceIds[slot] = i / 3
    } else { changed.push(a, b, c); changedFaceIds.push(i / 3) }
  }
  if (seen.some(value => !value)) throw new Error('Certified partition source faces are missing')
  const indices = new Uint32Array(proof.indices.length + changed.length)
  indices.set(proof.indices); indices.set(changed, proof.indices.length)
  const report = validateIntersections({ positions: mesh.positions, indices }, {
    tolerance: proof.tolerance, firstNewTriangle: proof.indices.length / 3, context: proof.context ?? undefined,
  })
  const topology = analyzeTopology(mesh)
  const topologyValid = topology.closed && !topology.openEdges && !topology.nonManifoldEdges && !topology.nonManifoldVertices &&
    !topology.invalidFaces && !topology.invalidVertices && !topology.inconsistentEdges && !topology.branchedVertices && !topology.looseVertices
  const faceId = (id: number): number => id < fixedFaceIds.length ? fixedFaceIds[id] : changedFaceIds[id - fixedFaceIds.length]
  return { ...report, scope: 'composed', fullCoverage: true, fixedTriangles: proof.indices.length / 3, topology,
    valid: report.valid && report.complete && topologyValid,
    examples: report.examples.map(example => ({ ...example, faces: example.faces.map(faceId) as [number, number] })),
    ms: performance.now() - started }
}

export function disposeCertifiedPartition(token: CertifiedPartition): void {
  certifiedPartitions.get(token)?.context?.dispose()
  certifiedPartitions.delete(token)
}

export const CLOSE_OPEN_ERROR = 'No se pudo cerrar Original con una base. Revisa los contornos antes de generar Bloqueo.'
export const CLOSE_BRANCH_ERROR = 'El borde tiene ramificaciones o aristas no-manifold. Revisa los contornos antes de generar Bloqueo.'
export const CLOSE_NO_LOOP_ERROR = 'No se pudo cerrar Original: la malla no tiene un borde abierto valido.'

const SHAPE_ORDER: Array<'solid' | 'horseshoe'> = ['solid', 'horseshoe']

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

function cloneMesh(mesh: MeshData): MeshData {
  return { positions: new Float32Array(mesh.positions), indices: new Uint32Array(mesh.indices) }
}

function boundsOf(positions: ArrayLike<number>): number[][] {
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2]
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  if (!Number.isFinite(minX)) return [[0, 0, 0], [0, 0, 0]]
  return [[minX, minY, minZ], [maxX, maxY, maxZ]]
}

function signedVolume(mesh: MeshData): number {
  const p = mesh.positions
  const idx = mesh.indices
  let volume = 0
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3
    volume += (
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])
    ) / 6
  }
  return volume
}

function flipMesh(mesh: MeshData): MeshData {
  const indices = new Uint32Array(mesh.indices)
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const b = indices[i + 1]
    indices[i + 1] = indices[i + 2]
    indices[i + 2] = b
  }
  return { positions: mesh.positions, indices }
}

function outwardMesh(mesh: MeshData): MeshData {
  return signedVolume(mesh) < 0 ? flipMesh(mesh) : mesh
}

function connectedComponents(indices: Uint32Array, vertexCount: number): number {
  const parent = new Uint32Array(vertexCount)
  for (let i = 0; i < vertexCount; i++) parent[i] = i
  const find = (x: number): number => {
    let r = x
    while (parent[r] !== r) r = parent[r]
    while (parent[x] !== x) {
      const n = parent[x]
      parent[x] = r
      x = n
    }
    return r
  }
  const used = new Uint8Array(vertexCount)
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2]
    if (a >= vertexCount || b >= vertexCount || c >= vertexCount) continue
    used[a] = 1; used[b] = 1; used[c] = 1
    parent[find(b)] = find(a)
    parent[find(c)] = find(a)
  }
  const roots = new Set<number>()
  for (let i = 0; i < vertexCount; i++) if (used[i]) roots.add(find(i))
  return roots.size
}

const analyzeLoops = analyzeTopology

export function meshTopology(mesh: MeshData): TopologyReport {
  const health = analyzeLoops(mesh)
  const vertices = mesh.positions.length / 3
  return {
    vertices,
    triangles: mesh.indices.length / 3,
    closed: health.closed,
    boundaryEdges: health.openEdges,
    nonManifoldEdges: health.nonManifoldEdges,
    looseVertices: health.looseVertices,
    duplicateVertices: health.duplicateVertices,
    connectedComponents: connectedComponents(mesh.indices, vertices),
    volume: Math.abs(signedVolume(mesh)),
    bounds: boundsOf(mesh.positions),
    units: 'mm',
  }
}

function fillSecondaryBoundaryLoops(mesh: MeshData, loops: number[][]): { mesh: MeshData; filled: number; primaryLoop: number } {
  return fillValidatedSecondaryLoops(mesh, loops)
}

function meanZ(positions: Float32Array, vertices?: number[]): number {
  if (vertices && vertices.length) {
    let sum = 0
    for (const v of vertices) sum += positions[v * 3 + 2]
    return sum / vertices.length
  }
  let sum = 0
  const n = positions.length / 3
  for (let i = 0; i < n; i++) sum += positions[i * 3 + 2]
  return n ? sum / n : 0
}

function baseZMmFor(mesh: MeshData, loop: number[], baseDepth: number): number {
  const box = boundsOf(mesh.positions)
  const down = meanZ(mesh.positions) >= meanZ(mesh.positions, loop)
  return down ? box[0][2] - baseDepth : box[1][2] + baseDepth
}

function maxLoopDisplacement(source: MeshData, closed: MeshData, loop: number[]): number {
  let max = 0
  const srcN = source.positions.length / 3
  if (closed.positions.length / 3 < srcN) return 0
  for (const v of loop) {
    if (v >= srcN) continue
    const a = v * 3
    const dx = closed.positions[a] - source.positions[a]
    const dy = closed.positions[a + 1] - source.positions[a + 1]
    const dz = closed.positions[a + 2] - source.positions[a + 2]
    const d = Math.hypot(dx, dy, dz)
    if (d > max) max = d
  }
  return max
}

function isClosedByIndex(mesh: MeshData): boolean {
  const topo = meshTopology(mesh)
  return topo.closed && topo.boundaryEdges === 0 && topo.nonManifoldEdges === 0 && topo.connectedComponents === 1 && topo.volume > 0
}

/** A complete input check plus complete added-face check covers all pairs in the result.
 * Only a bounded, reported local fold repair may change source coordinates. */
export function closeOpenScan(input: MeshData, options: CloseOptions = {}): CloseResult {
  const result = closeOpenScanValidated(input, options)
  // Every successful path above this boundary has complete geometric coverage.
  // Keep the proof separate from mutable public metrics and from project JSON.
  certifiedClosures.set(result, { mesh: cloneMesh(result.mesh), tolerance: 1e-6 })
  return result
}

function closeOpenScanValidated(input: MeshData, options: CloseOptions): CloseResult {
  const started = performance.now(), phases: Array<{ stage: string; ms: number }> = []
  let phase = '', phaseStarted = started
  const progress = (stage: string, message: string): void => {
    const now = performance.now()
    if (phase) phases.push({ stage: phase, ms: now - phaseStarted })
    phase = stage; phaseStarted = now
    options.onProgress?.({ stage, message })
  }
  const timings = () => ({ totalMs: performance.now() - started, phases: [...phases, { stage: phase, ms: performance.now() - phaseStarted }] })
  progress('diagnosis', 'Analizando la malla y sus bordes')
  const normalized = normalizeOpenWinding(input)
  const source = normalized.mesh
  const health = analyzeLoops(source)
  if (health.nonManifoldEdges || health.nonManifoldVertices || health.branchedVertices) throw new Error(CLOSE_BRANCH_ERROR)
  if (health.looseVertices || health.invalidFaces || health.invalidVertices || health.inconsistentEdges) throw new Error(CLOSE_OPEN_ERROR)
  if (connectedComponents(source.indices, source.positions.length / 3) > 1 && !health.closed) {
    const result = closeWithClosedComponents(source, { ...options, onProgress: p => progress(p.stage, p.message) })
    result.closure.normalizedFaces = (result.closure.normalizedFaces ?? 0) + normalized.flippedFaces
    result.closure.preparationTimings = timings()
    return result
  }
  const baseDepth = Number.isFinite(options.baseDepth) ? Math.max(0.1, Number(options.baseDepth)) : 3
  const boundarySmooth = Math.max(0, Math.round(Number.isFinite(options.boundarySmooth) ? Number(options.boundarySmooth) : 8))
  const common = {
    boundarySmoothIterations: 0, requestedBoundarySmooth: boundarySmooth,
    smoothedVertices: 0, maxBoundaryDisplacementMm: 0, maxBoundaryDisplacementLimitMm: 0.6 as const,
    dentalVerticesMoved: 0, remesh: false as const, normalizedFaces: normalized.flippedFaces,
  }
  if (health.closed) {
    progress('validation', 'Validando la superficie cerrada')
    const validation = validateIntersections(source)
    if (!validation.valid) throw new Error('La malla cerrada contiene autointersecciones o caras degeneradas. Requiere reparación localizada antes de continuar.')
    const mesh = cloneMesh(source)
    return { mesh, topology: meshTopology(mesh), closure: {
      ...common, preservedClosedOriginal: true, filledSecondaryLoops: 0, primaryBoundaryVertices: 0,
      boundaryEdgesBefore: 0, boundaryEdgesAfter: 0, boundaryLoops: 0, capsAdded: 0,
      baseDepthMm: baseDepth, baseZMm: null, shapeTried: [], shape: null,
      selfIntersectionValidation: { input: validation }, preparationTimings: timings(),
    } }
  }
  if (!health.loops.length) throw new Error(CLOSE_NO_LOOP_ERROR)
  progress('repair', 'Reparando defectos locales con desplazamiento acotado')
  const repaired = repairLocalFolds(source, { allowBoundaryRepair: true, onProgress: step => {
    options.onProgress?.({ stage: 'repair', message: `Reparación local: ${step.pairs} cruces pendientes · paso ${step.iteration}` })
  } })
  progress('boundaries', 'Preparando los contornos y la base')
  const filled = fillSecondaryBoundaryLoops(repaired.mesh, health.loops)
  const afterFill = filled.filled ? analyzeLoops(filled.mesh) : health
  if (afterFill.nonManifoldEdges || afterFill.nonManifoldVertices || afterFill.branchedVertices || afterFill.loops.length !== 1) throw new Error(CLOSE_OPEN_ERROR)
  // Secondary caps also require geometric acceptance; arbitrary zipper topology is never enough.
  if (filled.filled && !validateIntersections(filled.mesh, { firstNewTriangle: repaired.mesh.indices.length / 3 }).valid) {
    throw new Error('Un hueco secundario no admite una tapa sin autointersecciones. Requiere reparación localizada del contorno.')
  }
  const baseZMm = baseZMmFor(filled.mesh, afterFill.loops[0], baseDepth)
  const built = buildValidatedBase(filled.mesh, afterFill.loops[0], baseZMm, boundarySmooth,
    () => progress('base-fallback', 'El borde requiere una dirección alternativa; buscando una base válida'),
    { reference: source, onProgress: step => options.onProgress?.({ stage: 'base-repair', message: `Ajustando el borde defectuoso: ${step.pairs} cruces pendientes` }) })
  const baseBoundaryRepair = 'baseBoundaryRepair' in built ? built.baseBoundaryRepair : undefined
  progress('validation', 'Validando el cierre y la geometría final')
  const mesh = outwardMesh(built.mesh), topology = meshTopology(mesh)
  if (!topology.closed || topology.connectedComponents !== 1 || topology.volume <= 0) throw new Error(CLOSE_OPEN_ERROR)
  const originalBoundary = new Set(health.loops.flat())
  let movedVertices = 0, boundaryVerticesMoved = 0, maxMovementMm = 0, maxBoundaryMovementMm = 0
  const affectedMin = [Infinity, Infinity, Infinity], affectedMax = [-Infinity, -Infinity, -Infinity]
  for (let offset = 0; offset < source.positions.length; offset += 3) {
    const movement = Math.hypot(mesh.positions[offset] - source.positions[offset], mesh.positions[offset + 1] - source.positions[offset + 1], mesh.positions[offset + 2] - source.positions[offset + 2])
    if (!movement) continue
    movedVertices++; maxMovementMm = Math.max(maxMovementMm, movement)
    if (originalBoundary.has(offset / 3)) { boundaryVerticesMoved++; maxBoundaryMovementMm = Math.max(maxBoundaryMovementMm, movement) }
    for (let axis = 0; axis < 3; axis++) {
      affectedMin[axis] = Math.min(affectedMin[axis], source.positions[offset + axis], mesh.positions[offset + axis])
      affectedMax[axis] = Math.max(affectedMax[axis], source.positions[offset + axis], mesh.positions[offset + axis])
    }
  }
  return { mesh, topology, closure: {
    ...common, preservedClosedOriginal: false, filledSecondaryLoops: filled.filled,
    primaryBoundaryVertices: filled.primaryLoop, boundaryEdgesBefore: health.openEdges,
    boundaryEdgesAfter: 0, boundaryLoops: health.loops.length, capsAdded: filled.filled + 1,
    baseDepthMm: baseDepth, baseZMm, shapeTried: ['solid'], shape: 'solid',
    dentalVerticesMoved: movedVertices,
    maxBoundaryDisplacementMm: maxBoundaryMovementMm,
    ...(baseBoundaryRepair ? { baseBoundaryRepair } : {}),
    sourceRepair: { initialPairs: repaired.initialPairs, movedVertices,
      maxMovementMm, surfaceDeviationBoundMm: maxMovementMm,
      boundaryVerticesMoved, maxBoundaryMovementMm, boundaryRepairAttempted: repaired.boundaryRepairAttempted || Boolean(baseBoundaryRepair), unchangedConnectivity: repaired.unchangedConnectivity,
      affectedBounds: movedVertices ? [affectedMin, affectedMax] : null, maxAllowedMovementMm: baseBoundaryRepair ? 0.1 : 0.05,
      maxAllowedInteriorMovementMm: 0.05, iterations: repaired.totalIterations, attempts: repaired.attempts, repairMs: repaired.ms },
    extrusionTiltDegrees: built.extrusionTiltDegrees, extrusionAzimuthDegrees: built.extrusionAzimuthDegrees,
    baseCandidates: built.baseCandidates, baseProjections: built.baseProjections, baseSearch: 'normal-first', baseSmoothIterations: built.baseSmoothIterations,
    baseSmoothFallback: built.baseSmoothFallback, baseRingRegularization: built.baseRingRegularization,
    maxBaseRingAdjustmentMm: built.maxBaseRingAdjustmentMm,
    baseTransitionTriangles: built.transitionTriangles,
    baseTransitionCandidates: built.transitionCandidates,
    baseTransitionInitialPairs: built.transitionInitialPairs,
    selfIntersectionValidation: { repairedInput: repaired.validation, addedFaces: built.validation }, preparationTimings: timings(),
  } }
}

/** Original puede incluir fragmentos cerrados, igual que en preparation.py.
 * El único borde abierto recibe la base; los otros cuerpos no deben influir
 * en su dirección ni desaparecer por un umbral de tamaño. */
function closeWithClosedComponents(source: MeshData, options: CloseOptions): CloseResult {
  const health = analyzeLoops(source)
  if (health.nonManifoldEdges || health.branchedVertices) throw new Error(CLOSE_BRANCH_ERROR)
  if (health.looseVertices) throw new Error(CLOSE_OPEN_ERROR)
  const n = source.positions.length / 3
  const parent = Uint32Array.from({ length: n }, (_, i) => i)
  const find = (v: number): number => {
    while (parent[v] !== v) { parent[v] = parent[parent[v]]; v = parent[v] }
    return v
  }
  for (let i = 0; i < source.indices.length; i += 3) {
    const a = source.indices[i], b = source.indices[i + 1], c = source.indices[i + 2]
    parent[find(b)] = find(a); parent[find(c)] = find(a)
  }
  // The shared topology already identifies every open component. Decide before
  // allocating per-component geometry copies and vertex remaps.
  const componentRoots = new Set<number>(), openRoots = new Set<number>()
  for (let i = 0; i < source.indices.length; i += 3) componentRoots.add(find(source.indices[i]))
  for (const loop of health.loops) if (loop.length) openRoots.add(find(loop[0]))
  let normalSupportFallback: ClosureMetrics['normalSupportFallback']
  if (openRoots.size > 1 && openRoots.size === componentRoots.size) {
    // Separate open fragments can project onto one another. A bounded inward
    // normal shell closes each surface without inventing bridges or extending
    // planar bases through other fragments. Validate the complete assembly.
    options.onProgress?.({stage:'normal-support',message:'Cerrando los fragmentos por sus normales y conservando la superficie'})
    try {
      const {mesh,topology:shellHealth,validation,...normalSupport}=closeWithNormalShell(source)
      const topology=meshTopology(mesh)
      if(!topology.closed||topology.connectedComponents!==componentRoots.size||topology.volume<=0)throw new Error(CLOSE_OPEN_ERROR)
      return {mesh,topology,closure:{
        preservedClosedOriginal:false,preservedClosedComponents:0,preparedOpenComponents:openRoots.size,normalSupport,
        filledSecondaryLoops:0,primaryBoundaryVertices:0,boundaryEdgesBefore:health.openEdges,
        boundaryEdgesAfter:shellHealth.openEdges,boundaryLoops:normalSupport.sourceBoundaryLoops,capsAdded:0,
        baseDepthMm:0,baseZMm:null,boundarySmoothIterations:0,requestedBoundarySmooth:options.boundarySmooth??8,
        smoothedVertices:0,maxBoundaryDisplacementMm:0,maxBoundaryDisplacementLimitMm:0.6,dentalVerticesMoved:0,
        remesh:false,shapeTried:[],shape:null,selfIntersectionValidation:{assembly:validation},
      }}
    } catch (error) {
      if (!(error instanceof NormalShellConstructionError) ||
        (error.code !== 'budget-exceeded' && error.code !== 'normal-cone-infeasible')) throw error
      // Failure of an offset shell is not proof that boundary closure is
      // impossible. Keep every shell budget intact and try the existing
      // independent base path once; its FULL assembly judge still decides.
      normalSupportFallback = { code: error.code, message: error.message }
      options.onProgress?.({stage:'fragment-bases',message:'El soporte por normales no es viable; cerrando cada fragmento por su borde'})
    }
  }
  const groups = new Map<number, { positions: number[]; indices: number[]; remap: Map<number, number> }>()
  for (const v of source.indices) {
    const root = find(v)
    let group = groups.get(root)
    if (!group) { group = { positions: [], indices: [], remap: new Map() }; groups.set(root, group) }
    let mapped = group.remap.get(v)
    if (mapped === undefined) {
      mapped = group.positions.length / 3; group.remap.set(v, mapped)
      group.positions.push(source.positions[v * 3], source.positions[v * 3 + 1], source.positions[v * 3 + 2])
    }
    group.indices.push(mapped)
  }
  const parts = [...groups.values()].map(g => ({ positions: new Float32Array(g.positions), indices: new Uint32Array(g.indices) }))
  const open = parts.filter(p => !analyzeLoops(p).closed)
  if (open.length > 1) {
    // Separate scans need independent boundaries, never a cap across fragments
    // or implicit removal of a smaller body. Keep original IDs for edit masks
    // and certify the assembly, including pairs from different components.
    const results=parts.map(part=>closeOpenScanValidated(part,options))
    const groupList=[...groups.values()]
    const positions=new Float32Array(source.positions.length+results.reduce((sum,result,i)=>sum+result.mesh.positions.length-parts[i].positions.length,0))
    const indices=new Uint32Array(results.reduce((sum,result)=>sum+result.mesh.indices.length,0))
    positions.set(source.positions)
    let nextVertex=n,nextIndex=0
    for(let i=0;i<parts.length;i++){
      const part=parts[i],result=results[i],originalIds=[...groupList[i].remap.keys()],count=part.positions.length/3
      for(let v=0;v<result.mesh.positions.length/3;v++){
        const destination=v<count?originalIds[v]:nextVertex+v-count
        positions.set(result.mesh.positions.subarray(v*3,v*3+3),destination*3)
      }
      for(const v of result.mesh.indices)indices[nextIndex++]=v<count?originalIds[v]:nextVertex+v-count
      nextVertex+=result.mesh.positions.length/3-count
    }
    const mesh={positions,indices},topology=meshTopology(mesh)
    const combined=analyzeLoops(mesh)
    if(!topology.closed||topology.connectedComponents!==parts.length||topology.volume<=0||combined.nonManifoldVertices||combined.inconsistentEdges||combined.invalidFaces||combined.invalidVertices)throw new Error(CLOSE_OPEN_ERROR)
    options.onProgress?.({stage:'assembly-validation',message:'Validando todos los fragmentos cerrados y sus bases'})
    const validation=validateIntersections(mesh)
    if(!validation.valid)throw new Error('Las bases de los fragmentos se intersectan. Revisa su separación en Limpieza → Fragmentos; no se eliminó ninguna pieza.')
    const primary=results.reduce((best,result,i)=>parts[i].indices.length>parts[best].indices.length?i:best,0)
    const closure={...results[primary].closure, ...(normalSupportFallback ? { normalSupportFallback } : {})}
    for(const key of ['filledSecondaryLoops','primaryBoundaryVertices','boundaryEdgesBefore','boundaryLoops','capsAdded','dentalVerticesMoved'] as const)closure[key]=results.reduce((sum,result)=>sum+result.closure[key],0)
    closure.preservedClosedOriginal=false
    closure.preservedClosedComponents=parts.length-open.length
    closure.preparedOpenComponents=open.length
    closure.componentClosures=results.map((result,component)=>({component,closure:result.closure}))
    closure.selfIntersectionValidation={assembly:validation}
    const repairs=results.map(result=>result.closure.sourceRepair).filter((value):value is Record<string,unknown>=>Boolean(value))
    if(repairs.length)closure.sourceRepair={movedVertices:closure.dentalVerticesMoved,maxMovementMm:Math.max(...repairs.map(r=>Number(r.maxMovementMm))),surfaceDeviationBoundMm:Math.max(...repairs.map(r=>Number(r.surfaceDeviationBoundMm))),unchangedConnectivity:true,boundaryVerticesMoved:repairs.reduce((sum,r)=>sum+Number(r.boundaryVerticesMoved??0),0),maxBoundaryMovementMm:Math.max(...repairs.map(r=>Number(r.maxBoundaryMovementMm??0)))}
    closure.maxBoundaryDisplacementMm=Math.max(...results.map(r=>r.closure.maxBoundaryDisplacementMm))
    return {mesh,topology,closure}
  }
  const main = open[0] ?? parts[0]
  const result = closeOpenScan(main, options)
  const preserved = parts.filter(p => p !== main)
  if (preserved.some(p => !isClosedByIndex(p))) throw new Error(CLOSE_OPEN_ERROR)
  // Conserva los IDs originales (máscaras de ediciÃƒÂ³n) y el winding de las
  // cáscaras cerradas; una cáscara interior puede delimitar una cavidad.
  const mainGroup = [...groups.values()][parts.indexOf(main)]
  const originalIds = [...mainGroup.remap.keys()]
  const mainVertices = main.positions.length / 3
  const positions = new Float32Array(source.positions.length + result.mesh.positions.length - main.positions.length)
  positions.set(source.positions)
  for (let v = 0; v < result.mesh.positions.length / 3; v++) {
    const destination = v < mainVertices ? originalIds[v] : n + v - mainVertices
    positions.set(result.mesh.positions.subarray(v * 3, v * 3 + 3), destination * 3)
  }
  const indices = new Uint32Array(source.indices.length - main.indices.length + result.mesh.indices.length)
  let iOffset = 0
  for (let i = 0; i < source.indices.length; i += 3) {
    if (find(source.indices[i]) === find(originalIds[0])) continue
    indices.set(source.indices.subarray(i, i + 3), iOffset); iOffset += 3
  }
  for (const v of result.mesh.indices) indices[iOffset++] = v < mainVertices ? originalIds[v] : n + v - mainVertices
  const mesh = { positions, indices }
  options.onProgress?.({ stage: 'assembly-validation', message: 'Validando la base con los cuerpos conservados' })
  const topology = meshTopology(mesh)
  if (!topology.closed || topology.connectedComponents !== parts.length || topology.volume <= 0) throw new Error(CLOSE_OPEN_ERROR)
  const validation = validateIntersections(mesh)
  if (!validation.valid) throw new Error('Los cuerpos conservados se intersectan con la base o entre sí. Revisa los fragmentos antes de cerrar.')
  return { mesh, topology, closure: { ...result.closure, preservedClosedComponents: parts.length - open.length } }
}
