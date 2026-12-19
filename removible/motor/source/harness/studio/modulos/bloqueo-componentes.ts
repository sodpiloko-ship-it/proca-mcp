// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Block each independent solid without introducing bridges or dropping shells. */
import { unionIndexed } from '../../../core/src/geometry/manifold'
import { applyBlockout, meshTopology, type BlockoutParams, type BlockoutResult, type BlockoutTimings, type MeshData } from './bloqueo'
import { repairSolidUnion, type BooleanUnionRepair } from './boolean-union-repair'
import { analyzeTopology } from './orientacion-topologica'
import { validateIntersections, type IntersectionReport } from './geometry-validator'

declare const referenceCertificateBrand: unique symbol
/** Opaque, process-local, one-use capability. Its report is held privately. */
export type BlockoutReferenceCertificate = { readonly [referenceCertificateBrand]: true }
type ReferenceProof = { positions: Float32Array; indices: Uint32Array; validation: IntersectionReport }
const referenceProofs = new WeakMap<BlockoutReferenceCertificate, ReferenceProof>()

function copyReport(report: IntersectionReport): IntersectionReport {
  return { ...report, examples: report.examples.map(example => ({ ...example, faces: [example.faces[0], example.faces[1]] as [number, number] })) }
}

function validateReference(mesh: MeshData): IntersectionReport {
  if (!(mesh.positions instanceof Float32Array) || !(mesh.indices instanceof Uint32Array)) {
    throw new Error('Original no tiene los buffers geométricos esperados; se conserva la malla anterior.')
  }
  requireClosed(mesh)
  const report = validateIntersections(mesh, { maxPairs: 1 })
  if (!report.valid || !report.complete || report.scope !== 'full') {
    throw new Error('Los cuerpos de Original presentan cruces, contactos o caras degeneradas; se conserva la malla anterior.')
  }
  return report
}

/** Validate once for the worker's immediate blockout operation. Neither the
 * token nor a public report can be restored from project state or forged. */
export function createBlockoutReferenceCertificate(original: MeshData): { certificate: BlockoutReferenceCertificate; validation: IntersectionReport } {
  const validation = validateReference(original)
  const certificate = Object.freeze(Object.create(null)) as BlockoutReferenceCertificate
  referenceProofs.set(certificate, { positions: original.positions.slice(), indices: original.indices.slice(), validation })
  return { certificate, validation: copyReport(validation) }
}

function sameBytes(a: Float32Array | Uint32Array, b: Float32Array | Uint32Array): boolean {
  if (a.byteLength !== b.byteLength) return false
  const left = new Uint32Array(a.buffer, a.byteOffset, a.byteLength / 4)
  const right = new Uint32Array(b.buffer, b.byteOffset, b.byteLength / 4)
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false
  return true
}

/** Consume even a stale capability: retries must validate again. Exact bytes,
 * including signed zero, bind the proof to both coordinates and connectivity. */
export function consumeBlockoutReferenceCertificate(original: MeshData, certificate: unknown): IntersectionReport | null {
  if (!certificate || typeof certificate !== 'object') return null
  const token = certificate as BlockoutReferenceCertificate, proof = referenceProofs.get(token)
  referenceProofs.delete(token)
  if (!proof || !(original.positions instanceof Float32Array) || !(original.indices instanceof Uint32Array) ||
      !sameBytes(original.positions, proof.positions) || !sameBytes(original.indices, proof.indices)) return null
  return copyReport(proof.validation)
}

/** Release snapshots if the worker abandons the operation before consumption. */
export function disposeBlockoutReferenceCertificate(certificate: unknown): void {
  if (certificate && typeof certificate === 'object') referenceProofs.delete(certificate as BlockoutReferenceCertificate)
}

export type ComponentBlockoutMetrics = Omit<BlockoutResult, 'mesh'> & {
  component: number
  inputVertices: number
  inputTriangles: number
  inputVolumeMm3: number
  outputVolumeMm3: number
}

export type BlockoutComponentsResult = BlockoutResult & {
  componentProcessing?: {
    method: 'sequential-components+indexed-union'
    inputComponents: number
    outputComponents: number
    removedComponents: 0
    bridgesAdded: 0
    originalUnionVolumeMm3: number
    outputVolumeMm3: number
    inputValidation: IntersectionReport
    inputValidationReused: boolean
    /** Time spent here checking bytes or obtaining a fresh source certificate. */
    inputValidationMs: number
    unionValidation: IntersectionReport
    unionRepair: Omit<BooleanUnionRepair, 'mesh' | 'validation'>
    originalUnionMs: number
    finalUnionMs: number
    finalValidationMs: number
    /** These scalar summaries describe the component calculations, not a new
     * quality sample or a single grid over the final Boolean surface. */
    aggregateSemantics: {
      counts: 'sum'
      errors: 'maximum-before-final-union'
      grid: 'maximum-dimension-per-axis-not-a-single-grid'
      cellMm: 'maximum-component-cell'
      volume: 'final-union-minus-original-union'
    }
    components: ComponentBlockoutMetrics[]
  }
}

/** Single bodies do not need another edge table or compacted vertex buffers. */
function hasMultipleComponents(mesh: MeshData): boolean {
  if (mesh.positions.length % 3 || mesh.indices.length % 3 || !mesh.indices.length) return false
  const count = mesh.positions.length / 3, parent = Uint32Array.from({ length: count }, (_, i) => i)
  const find = (v: number): number => {
    while (parent[v] !== v) { parent[v] = parent[parent[v]]; v = parent[v] }
    return v
  }
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = mesh.indices[i], b = mesh.indices[i + 1], c = mesh.indices[i + 2]
    // Preserve the existing implementation's handling of malformed input.
    if (a >= count || b >= count || c >= count) return false
    parent[find(b)] = find(a); parent[find(c)] = find(a)
  }
  const first = find(mesh.indices[0])
  for (let i = 3; i < mesh.indices.length; i += 3) if (find(mesh.indices[i]) !== first) return true
  return false
}

function splitComponents(mesh: MeshData): MeshData[] {
  const count = mesh.positions.length / 3, parent = Uint32Array.from({ length: count }, (_, i) => i)
  const find = (v: number): number => {
    while (parent[v] !== v) { parent[v] = parent[parent[v]]; v = parent[v] }
    return v
  }
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = mesh.indices[i], b = mesh.indices[i + 1], c = mesh.indices[i + 2]
    parent[find(b)] = find(a); parent[find(c)] = find(a)
  }
  const groups = new Map<number, { positions: number[]; indices: number[]; remap: Map<number, number> }>()
  for (const vertex of mesh.indices) {
    const root = find(vertex)
    let group = groups.get(root)
    if (!group) { group = { positions: [], indices: [], remap: new Map() }; groups.set(root, group) }
    let mapped = group.remap.get(vertex)
    if (mapped === undefined) {
      mapped = group.positions.length / 3; group.remap.set(vertex, mapped)
      group.positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2])
    }
    group.indices.push(mapped)
  }
  return [...groups.values()].map(group => ({ positions: new Float32Array(group.positions), indices: new Uint32Array(group.indices) }))
}

function signedVolume(mesh: MeshData): number {
  const p = mesh.positions, x = p[0], y = p[1], z = p[2]
  let volume = 0
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = mesh.indices[i] * 3, b = mesh.indices[i + 1] * 3, c = mesh.indices[i + 2] * 3
    const ax = p[a] - x, ay = p[a + 1] - y, az = p[a + 2] - z
    const bx = p[b] - x, by = p[b + 1] - y, bz = p[b + 2] - z
    const cx = p[c] - x, cy = p[c + 1] - y, cz = p[c + 2] - z
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6
  }
  return volume
}

function requireClosed(mesh: MeshData): void {
  const topology = analyzeTopology(mesh)
  if (!topology.closed || topology.nonManifoldEdges || topology.nonManifoldVertices || topology.branchedVertices ||
      topology.inconsistentEdges || topology.invalidFaces || topology.invalidVertices || topology.looseVertices) {
    throw new Error('Cada cuerpo de Bloqueo debe estar cerrado y tener una topología válida; Original se conserva.')
  }
}

/** The one-body route delegates unchanged when no certificate is supplied.
 * Multi-body inputs have exact-buffer FULL before any work, either computed
 * here or consumed from the worker's private capability. Each body uses the existing implementation, then
 * every result participates in an exact indexed union and complete final check.
 * A negative shell may be a cavity, so never turn it into independent material. */
export async function applyBlockoutComponents(original: MeshData, parameters: BlockoutParams = {}, certificate?: BlockoutReferenceCertificate): Promise<BlockoutComponentsResult> {
  const started = performance.now()
  const certified = certificate === undefined ? null : consumeBlockoutReferenceCertificate(original, certificate)
  if (!hasMultipleComponents(original)) {
    // Supplying a forged/stale/disposed token must never bypass source FULL,
    // including this otherwise unchanged single-body delegation.
    if (certificate !== undefined && !certified) validateReference(original)
    return applyBlockout(original, parameters)
  }
  const inputValidation = certified ?? validateReference(original)
  const inputValidationReused = certified !== null, inputValidationMs = performance.now() - started
  const parts = splitComponents(original)
  const inputVolumes = parts.map(part => {
    requireClosed(part)
    const volume = signedVolume(part)
    if (!Number.isFinite(volume) || volume <= 0) throw new Error('El conjunto contiene una cavidad o un cuerpo invertido; no se convierte en material de Bloqueo.')
    return volume
  })
  // FULL detects crossing surfaces, but positive nested solids also have clean
  // surfaces. Measure their physical union instead of double-counting volume.
  let phase = performance.now()
  const { status: originalStatus, volume: originalUnionVolumeMm3 } = await unionIndexed(parts, false)
  const originalUnionMs = performance.now() - phase
  if (originalStatus !== 'NoError' || !Number.isFinite(originalUnionVolumeMm3) || originalUnionVolumeMm3 <= 0) {
    throw new Error('No se pudo medir la unión de los cuerpos originales; se conserva la malla anterior.')
  }
  const results: BlockoutResult[] = []
  for (const part of parts) results.push(await applyBlockout(part, parameters))
  phase = performance.now()
  const united = await unionIndexed(results.map(result => result.mesh), false)
  const finalUnionMs = performance.now() - phase
  if (united.status !== 'NoError') throw new Error('La unión de los cuerpos de Bloqueo no produjo un sólido válido.')
  phase = performance.now()
  const checked = await repairSolidUnion(united.mesh, original, false)
  requireClosed(checked.mesh)
  // The repair result carries FULL for these exact buffers. Never substitute a
  // per-component certificate: newly overlapping envelopes need global coverage.
  const validation = checked.validation
  if (!validation.valid || !validation.complete || validation.scope !== 'full') throw new Error('La unión de Bloqueo no superó la validación geométrica completa.')
  const topology = meshTopology(checked.mesh), outputVolumeMm3 = signedVolume(checked.mesh)
  if (!topology.connectedComponents || !Number.isFinite(outputVolumeMm3) || outputVolumeMm3 <= 0) throw new Error('La unión de Bloqueo quedó vacía o invertida.')
  const addedVolume = outputVolumeMm3 - originalUnionVolumeMm3
  if (addedVolume < -Math.max(.05, originalUnionVolumeMm3 * 1e-4)) throw new Error('La unión de Bloqueo perdió volumen respecto al conjunto original.')
  const finalValidationMs = performance.now() - phase
  const sum = (get: (result: BlockoutResult) => number) => results.reduce((total, result) => total + get(result), 0)
  const maximum = (get: (result: BlockoutResult) => number) => results.reduce((largest, result) => Math.max(largest, get(result)), -Infinity)
  const timings: BlockoutTimings = { frameMs: 0, rasterMs: 0, coneMs: 0, solidMs: 0, unionMs: 0, reprojectMs: 0, selectMs: 0, remeshMs: 0, validationMs: 0 }
  for (const key of Object.keys(timings) as Array<keyof BlockoutTimings>) timings[key] = sum(result => result.timings[key] ?? 0)
  timings.unionMs += originalUnionMs + finalUnionMs
  timings.validationMs! += inputValidationMs + finalValidationMs
  const components = results.map((result, component) => {
    const { mesh, ...metrics } = result
    return { ...metrics, component: component + 1, inputVertices: parts[component].positions.length / 3,
      inputTriangles: parts[component].indices.length / 3, inputVolumeMm3: inputVolumes[component], outputVolumeMm3: signedVolume(mesh) }
  })
  const { mesh: _mesh, validation: _validation, ...unionRepair } = checked
  return {
    mesh: checked.mesh, geometryValidation: validation,
    method: 'heightfield+union', copiedOriginal: results.every(result => result.copiedOriginal) && addedVolume <= .05,
    selectedFaces: sum(result => result.selectedFaces), patches: sum(result => result.patches),
    draftDistance: results[0].draftDistance, insertionAxis: results[0].insertionAxis,
    addedVolumeMm3: Math.max(0, addedVolume), maxUndercutDepthMm: maximum(result => result.maxUndercutDepthMm),
    residualUndercutMm: maximum(result => result.residualUndercutMm), envelopeGapZMm: maximum(result => result.envelopeGapZMm),
    sampledObstructionZMm: maximum(result => result.sampledObstructionZMm), cellMm: maximum(result => result.cellMm),
    grid: [maximum(result => result.grid[0]), maximum(result => result.grid[1])],
    reprojectedVertices: sum(result => result.reprojectedVertices), raisedVertices: sum(result => result.raisedVertices),
    maxOriginalProtrusionMm: maximum(result => result.maxOriginalProtrusionMm), occlusalErrorP95Mm: maximum(result => result.occlusalErrorP95Mm),
    elapsedMs: performance.now() - started, timings,
    warnings: [...results.flatMap((result, component) => result.warnings.map(warning => `Cuerpo ${component + 1}: ${warning}`)),
      `Bloqueo conserva los ${parts.length} cuerpos de entrada en ${topology.connectedComponents} cuerpos cerrados; no se descartaron fragmentos ni se añadieron puentes.`],
    componentProcessing: {
      method: 'sequential-components+indexed-union', inputComponents: parts.length, outputComponents: topology.connectedComponents,
      removedComponents: 0, bridgesAdded: 0, originalUnionVolumeMm3, outputVolumeMm3,
      inputValidation, inputValidationReused, inputValidationMs, unionValidation: validation, unionRepair, originalUnionMs, finalUnionMs, finalValidationMs,
      aggregateSemantics: { counts: 'sum', errors: 'maximum-before-final-union', grid: 'maximum-dimension-per-axis-not-a-single-grid',
        cellMm: 'maximum-component-cell', volume: 'final-union-minus-original-union' }, components,
    },
  }
}
