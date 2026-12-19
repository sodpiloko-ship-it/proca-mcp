// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { shellSigns } from './boolean-union-repair'
import { analyzeTopology } from './orientacion-topologica'
/** Explicit casting of independent, translated structures. No preview boolean or remesh. */
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { buildCueles, meshTopology, validateSprues, type MeshData, type SprueConfig, type SprueDefinition, type Vec3 } from './cueles'
import { validateIntersections, type IntersectionReport } from './geometry-validator'
import { validateSpruesOutput } from './sprues-output'

export type AssemblyQuaternion = [number, number, number, number]
export function assemblyQuaternion(value: unknown = [0, 0, 0, 1]): AssemblyQuaternion {
  if (!Array.isArray(value) || value.length !== 4 || value.some(n => typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > 1000000)) throw new Error('Sólo cueles: rotación inválida.')
  const length = Math.hypot(...value)
  if (length < 1e-12) throw new Error('Sólo cueles: rotación inválida.')
  return value.map(n => n / length) as AssemblyQuaternion
}
export type SprueAssemblyPiece = { id: string; mesh: MeshData; translation: Vec3; quaternion?: AssemblyQuaternion }
export type SprueAssemblyDefinition = SprueDefinition & { pieceId: string; tipLocal: Vec3 }
export type SprueAssemblyConfig = Omit<SprueConfig, 'definitions'> & { definitions: SprueAssemblyDefinition[] }
export type SprueAssemblyOptions = {
  signal?: AbortSignal
  onProgress?: (progress: { stage: 'prepare' | 'validate-input' | 'generate' | 'validate-output'; message: string }) => void
}

function xyz(value: unknown, label: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3 || value.some(n => typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > 100000)) {
    throw new Error(`Sólo cueles: ${label} necesita tres coordenadas finitas en mm.`)
  }
  return [value[0], value[1], value[2]]
}

function pieceId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 80) throw new Error('Sólo cueles: identificador de pieza inválido.')
  return value
}

/** Serializable association: only the arrival follows its piece; feeder and approach remain global. */
export function validateSpruesAssembly(value: unknown, pieceIds: string[]): SprueAssemblyConfig {
  if (!pieceIds.length || pieceIds.length > 12 || new Set(pieceIds).size !== pieceIds.length) {
    throw new Error('Sólo cueles: añade entre 1 y 12 piezas con identificadores únicos.')
  }
  pieceIds.forEach(pieceId)
  const config = validateSprues(value)
  if (!config.feeder) throw new Error('Sólo cueles: coloca el centro del árbol.')
  const raw = (value as { definitions?: unknown[] }).definitions
  if (!Array.isArray(raw) || !raw.length || raw.length > 48) throw new Error('Sólo cueles: añade entre 1 y 48 ramas, al menos una por pieza.')
  const known = new Set(pieceIds), linked = new Set<string>()
  const definitions = config.definitions.map((definition, i): SprueAssemblyDefinition => {
    const data = raw[i] as Record<string, unknown>, id = pieceId(data.pieceId)
    if (!known.has(id)) throw new Error(`Sólo cueles: la rama ${definition.id} referencia una pieza inexistente.`)
    linked.add(id)
    return { ...definition, pieceId: id, tipLocal: xyz(data.tipLocal, 'la llegada local') }
  })
  if (pieceIds.some(id => !linked.has(id))) throw new Error('Sólo cueles: cada pieza necesita al menos una rama conectada.')
  return { ...config, definitions }
}

/** New buffers; no centering, scaling, welding or modification of the stored source. */
export function transformAssemblyPiece(mesh: MeshData, translationValue: Vec3, quaternionValue?: AssemblyQuaternion): MeshData {
  const translation = xyz(translationValue, 'la posición XYZ')
  const quaternion = new THREE.Quaternion(...assemblyQuaternion(quaternionValue)), vertex = new THREE.Vector3()
  if (!(mesh?.positions instanceof Float32Array) || !(mesh?.indices instanceof Uint32Array) ||
      mesh.positions.length < 12 || mesh.positions.length % 3 || mesh.indices.length < 12 || mesh.indices.length % 3) {
    throw new Error('Sólo cueles: la estructura no tiene buffers triangulados válidos.')
  }
  const vertices = mesh.positions.length / 3, positions = new Float32Array(mesh.positions.length)
  for (const index of mesh.indices) if (index >= vertices) throw new Error('Sólo cueles: la estructura contiene índices inválidos.')
  for (let i = 0; i < positions.length; i += 3) {
    vertex.fromArray(mesh.positions, i).applyQuaternion(quaternion)
    for (let axis = 0; axis < 3; axis++) {
      positions[i + axis] = vertex.getComponent(axis) + translation[axis]
      if (!Number.isFinite(positions[i + axis]) || Math.abs(positions[i + axis]) > 100000) throw new Error('Sólo cueles: la estructura está fuera del espacio de trabajo.')
    }
  }
  return { positions, indices: new Uint32Array(mesh.indices) }
}

function concatenate(pieces: MeshData[]): MeshData {
  const positions = new Float32Array(pieces.reduce((n, mesh) => n + mesh.positions.length, 0))
  const indices = new Uint32Array(pieces.reduce((n, mesh) => n + mesh.indices.length, 0))
  let p = 0, t = 0
  for (const mesh of pieces) {
    positions.set(mesh.positions, p)
    for (let i = 0; i < mesh.indices.length; i++) indices[t + i] = mesh.indices[i] + p / 3
    p += mesh.positions.length; t += mesh.indices.length
  }
  return { positions, indices }
}

function assertFull(report: IntersectionReport, label: string): void {
  if (!report.valid) throw new Error(`Sólo cueles: ${label} presenta ${report.pairs} cruces/contactos y ${report.degenerateTriangles} caras degeneradas. Revisa las piezas y sus ramas; se conserva el proyecto.`)
}

/**
 * Cancellation is checked between stages. During synchronous WASM/FULL work the
 * host must terminate its job worker, as for the normal casting operation.
 * The visual flask is deliberately absent from the input and output contract.
 */
export async function buildSpruesAssembly(pieces: SprueAssemblyPiece[], value: unknown, options: SprueAssemblyOptions = {}) {
  const started = performance.now()
  const checkpoint = async (stage: Parameters<NonNullable<SprueAssemblyOptions['onProgress']>>[0]['stage'], message: string) => {
    if (options.signal?.aborted) throw new DOMException('Generación de cueles cancelada.', 'AbortError')
    options.onProgress?.({ stage, message })
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    if (options.signal?.aborted) throw new DOMException('Generación de cueles cancelada.', 'AbortError')
  }
  await checkpoint('prepare', 'Colocando las estructuras y sus llegadas')
  if (!Array.isArray(pieces)) throw new Error('Sólo cueles: lista de piezas inválida.')
  const config = validateSpruesAssembly(value, pieces.map(piece => pieceId(piece.id)))
  const transformed: MeshData[] = [], pieceMetrics: Array<{ id: string; translation: Vec3; quaternion: AssemblyQuaternion; triangles: number }> = []
  let totalTriangles = 0
  for (const piece of pieces) {
    const quaternion = assemblyQuaternion(piece.quaternion)
    const rotation = new THREE.Quaternion(...quaternion)
    const mesh = transformAssemblyPiece(piece.mesh, piece.translation, quaternion)
    totalTriangles += mesh.indices.length / 3
    if (totalTriangles > 2000000) throw new Error('Sólo cueles: las estructuras superan el límite conjunto de 2 millones de caras.')
    const topo = meshTopology(mesh)
    if (topo.boundaryEdges || topo.nonManifoldEdges || topo.looseVertices || Math.abs(topo.volume) <= 1e-8) {
      throw new Error(`Sólo cueles: la pieza ${piece.id} debe estar cerrada y tener volumen antes de añadir cueles.`)
    }
    const health = analyzeTopology(mesh)
    if (health.inconsistentEdges || health.nonManifoldVertices || !/^0,0,[1-9]/.test(shellSigns(mesh))) {
      throw new Error(`Solo cueles: la pieza ${piece.id} tiene orientacion invertida o inconsistente; corrige las normales de cada cascara.`)
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3))
    geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1))
    try {
      const tree = new MeshBVH(geometry, { indirect: true })
      for (const definition of config.definitions.filter(branch => branch.pieceId === piece.id)) {
        const wanted = new THREE.Vector3(...definition.tipLocal).applyQuaternion(rotation).add(new THREE.Vector3(...piece.translation))
        const hit = tree.closestPointToPoint(wanted)
        if (!hit) throw new Error(`Sólo cueles: no se encontró la llegada de ${definition.id} sobre su pieza.`)
        const target: Vec3 = [hit.point.x, hit.point.y, hit.point.z]
        definition.points[0] = [...config.feeder!] as Vec3
        definition.points[definition.points.length - 1] = target
        definition.tipLocal = new THREE.Vector3(...target).sub(new THREE.Vector3(...piece.translation)).applyQuaternion(rotation.clone().invert()).toArray() as Vec3
      }
    } finally { geometry.dispose() }
    transformed.push(mesh)
    pieceMetrics.push({ id: piece.id, translation: [...piece.translation] as Vec3, quaternion, triangles: mesh.indices.length / 3 })
  }
  const assembly = concatenate(transformed), preparedMs = performance.now() - started
  await checkpoint('validate-input', 'Comprobando las estructuras colocadas')
  const inputValidation = validateIntersections(assembly)
  assertFull(inputValidation, 'la colocación de estructuras')
  await checkpoint('generate', 'Uniendo las estructuras al árbol de cueles')
  const generateStarted = performance.now(), built = await buildCueles(assembly, config, { preserveStructure: true })
  const generationMs = performance.now() - generateStarted
  await checkpoint('validate-output', 'Comprobando que el árbol esté unido y cerrado')
  const checked = validateSpruesOutput(built.colado, assembly), validation = checked.validation
  assertFull(validation, 'el árbol generado')
  built.colado = checked.mesh
  built.topology = meshTopology(checked.mesh)
  if (built.topology.connectedComponents !== 1 || built.topology.boundaryEdges || built.topology.nonManifoldEdges || built.topology.looseVertices) {
    throw new Error('Sólo cueles: quedan piezas separadas o bordes abiertos; revisa las llegadas.')
  }
  if (options.signal?.aborted) throw new DOMException('Generación de cueles cancelada.', 'AbortError')
  const authored = new Map(config.definitions.map(definition => [definition.id, definition]))
  const definitions = (built.metrics.sprues.definitions as Array<Record<string, unknown>>).map(definition => {
    const original = authored.get(String(definition.id))!
    return { ...definition, pieceId: original.pieceId, tipLocal: [...original.tipLocal] }
  })
  return {
    colado: built.colado, pieces: pieceMetrics, config, topology: built.topology,
    validation, inputValidation, warnings: built.warnings,
    metrics: { sprues: { ...built.metrics.sprues, mode: 'sprues-only', pieces: pieceMetrics, definitions,
      flaskIncluded: false, remesh: built.metrics.sprues.remesh, numericalRepair: checked.numericalRepair, timings: { prepareMs: preparedMs, inputValidationMs: inputValidation.ms,
        generationMs, outputValidationMs: checked.elapsedMs, totalMs: performance.now() - started } } },
  }
}
