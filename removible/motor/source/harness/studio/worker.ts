// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { fileURLToPath } from 'node:url'
import * as fs from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import * as path from 'node:path'
import * as THREE from 'three'
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh'
import { parseMesh } from '../../core/src/mesh/io'
import { triangulateLoopZipper } from '../../core/src/mesh/ops/holes'
import { subtractIndexed, unionIndexed, unionMeshes } from '../../core/src/geometry/manifold'
import { tubeGeometry } from '../../../../public/design-geometry.js'
import { createExampleMesh } from '../../../../public/example-mesh.js'
import { prepareSculptSave } from './modulos/sculpt-save'
import { reduceSculptDensity } from './modulos/sculpt-density'
import { analyzeMeshFragments, excludeMeshFragments } from '../../../../public/mesh-fragments-core.js'
import { applyWax, prepareWaxForRemesh, type WorkSurfaceInfo } from './modulos/cera'
import { createBlockoutReferenceCertificate, type BlockoutReferenceCertificate } from './modulos/bloqueo-componentes'
import { applyDirectBlockoutEnvelope } from './modulos/bloqueo-directo'
import { remeshVolumetricUnion } from './modulos/remallado-volumetrico'
import { certifyWorkContainment } from './modulos/work-containment'
import { shellSigns, repairSolidUnion } from './modulos/boolean-union-repair'
import { buildCueles } from './modulos/cueles'
import { assemblyQuaternion, buildSpruesAssembly, type SprueAssemblyPiece, type AssemblyQuaternion } from './modulos/sprues-assembly'
import { parseSprueStructureStl } from './modulos/sprues-import'
import { validateSpruesOutput } from './modulos/sprues-output'
import { closeOpenScan, createCertifiedPartition, disposeCertifiedPartition } from './modulos/cierre'
import { analyzeTopology } from './modulos/orientacion-topologica'
import { validateIntersections } from './modulos/geometry-validator'
import { prepareFinalCut } from './modulos/final-cut-cleanup'
import {
  buildPonticosYAditamentos,
  buildPontico,
  closeLibraryTooth,
  validateToothId,
  parseProcaTooth,
  type ToothMesh,
} from './modulos/ponticos'
import { separationWarning, unionComponentParts, type UnionPartsResult } from './modulos/union-piezas'
import { repairOriginal, trimOriginal } from './modulos/limpieza'
import { buildEdgeTable, countDuplicatePositions, weldByPosition } from './modulos/topologia-rapida'
import { alignOpenScan, importReference, type ImportOrientationState } from './modulos/orientacion'
import { buildRetenciones } from './modulos/retenciones'
import { applyDetail } from './modulos/terminacion'
import { remeshForSculpt, remeshAddedBase, preservePreparedBaseAfterRefinement, PreparationRefinementError, validateWorkSurface, edgeLengthStats, type RemeshResult } from './modulos/remallado'
import { applyTexture } from './modulos/textura'
import { buildPalatalPlate, createWorkProjector, type WorkProjector } from './modulos/proyeccion'
import { assertPalatalCutCoverage } from './modulos/palatal-cut-coverage'
import { assertPalatalThicknessGuard, inspectPalatalThicknessGuard } from './modulos/palatal-thickness-guard'

;(THREE.BufferGeometry.prototype as any).computeBoundsTree = computeBoundsTree
;(THREE.BufferGeometry.prototype as any).disposeBoundsTree = disposeBoundsTree
;(THREE.Mesh.prototype as any).raycast = acceleratedRaycast

type MeshData = { positions: Float32Array; indices: Uint32Array }
type ComponentPart = { id: string; type: string; mesh: MeshData; preserveCoincidentVertices?: boolean }
type ComponentPartMesh = { id: string; type: string; mesh: MeshData }
type LayerName = 'original' | 'bloqueo' | 'alivio' | 'corte' | 'componentes' | 'estructura' | 'escultura' | 'textura' | 'ppr' | 'colado' | 'referencia' | `assembly_${string}`
type NativeState = {
  version: 1
  created?: string
  updated: string
  migratedFrom?: 'blender'
  parameters: Record<string, unknown>
  layers: Partial<Record<LayerName, { meshFile: string; stlFile: string; metadata: Record<string, unknown>; builtWith?: PreparationParams; legacyBlenderExport?: true }>>
  hidden: {
    source?: { meshFile: string; stlFile: string; metadata: Record<string, unknown> }
    componentParts?: { id: string; type: string; meshFile: string; stlFile: string; metadata: Record<string, unknown> }[]
    waxBase?: { meshFile: string; stlFile: string; metadata: Record<string, unknown>; workSurface?: Record<string, unknown> }
    blockoutReference?: { meshFile: string; stlFile: string; metadata: Record<string, unknown>; sourceHash: string; meshHash: string; preparationKey: string }
    fragmentsOriginal?: { meshFile: string; stlFile: string; metadata: Record<string, unknown>; sourceHash: string; builtWith?: PreparationParams; history: Record<string, unknown>[]; operations?: number }
  }
  importOrientation?: ImportOrientationState
  preparation?: PreparationParams
  mode?: 'sprues-only'
  sprueAssembly?: { pieces: { id: string; name: string; layerId: LayerName; translation: [number, number, number]; quaternion: AssemblyQuaternion }[] }
}

type PreparationParams = { boundarySmooth: number; baseDepth: number }
type BoundaryAnalysis = {
  closed: boolean
  openEdges: number
  nonManifoldEdges: number
  duplicatePositions: number
  looseVertices: number
  loops: number[][]
  branchedVertices: number
}

function parseJsonText(text: string): any {
  return JSON.parse(text.replace(/^\uFEFF/, ''))
}

function userFacingError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  const message = raw.trim() || 'Error desconocido del motor nativo.'
  if (/not\s*manifold|notmanifold/i.test(message)) {
    return 'La operacion booleana no pudo continuar porque una malla no es 2-variedad (manifold). Revisa bordes abiertos, aristas compartidas por mas de dos caras o piezas que solo se tocan en un punto, y vuelve a generar la etapa anterior.'
  }
  if (/mesh has .*propert|status.*error|invalid mesh/i.test(message)) {
    return `La operacion booleana rechazo una malla invalida. Revisa que la etapa anterior este cerrada, sin autointersecciones ni piezas degeneradas. Detalle tecnico: ${message}`
  }
  if (/javascript heap out of memory|heap limit allocation failed|array buffer allocation failed|cannot allocate memory|out of memory|std::bad_alloc/i.test(message)) {
    return 'El motor nativo agoto la memoria durante el calculo. Conserva la ultima malla correcta; cierra otras aplicaciones o reduce la malla antes de repetir la etapa.'
  }
  if (/webassembly|wasm|compileerror/i.test(message)) {
    return `No se pudo iniciar el solver geometrico nativo. Reinicia la aplicacion y vuelve a intentar. Detalle tecnico: ${message}`
  }
  return message
}

const LAYERS: LayerName[] = ['original', 'bloqueo', 'alivio', 'corte', 'componentes', 'estructura', 'escultura', 'textura', 'ppr', 'colado', 'referencia']
const ASSEMBLY_LAYER = /^assembly_[a-f0-9]{12}$/
function isLayerName(name: string): name is LayerName { return LAYERS.includes(name as LayerName) || ASSEMBLY_LAYER.test(name) }
function assemblyPlacements(value: unknown, state: NativeState): NonNullable<NativeState['sprueAssembly']>['pieces'] {
  const rawPieces = (value as { pieces?: unknown[] } | undefined)?.pieces
  if (!Array.isArray(rawPieces) || !rawPieces.length || rawPieces.length > 12) throw new Error('Sólo cueles: añade entre 1 y 12 estructuras.')
  const placed: NonNullable<NativeState['sprueAssembly']>['pieces'] = []
  for (const item of rawPieces) {
    const raw = item as Record<string, any>
    if (!raw || typeof raw.id !== 'string' || !/^[a-f0-9]{12}$/.test(raw.id) || raw.layerId !== `assembly_${raw.id}` || !ASSEMBLY_LAYER.test(raw.layerId)) {
      throw new Error('Sólo cueles: referencia de capa inválida.')
    }
    const layerId = raw.layerId as LayerName
    if (!state.layers[layerId]) throw new Error('Sólo cueles: falta la capa original de una estructura.')
    if (placed.some(piece => piece.id === raw.id)) throw new Error('Sólo cueles: la pieza está repetida en el árbol.')
    if (!Array.isArray(raw.translation) || raw.translation.length !== 3 || raw.translation.some((n: unknown) => typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > 100000)) {
      throw new Error('Sólo cueles: posición XYZ inválida.')
    }
    placed.push({ id: raw.id, name: String(raw.name ?? raw.id).slice(0,160), layerId, translation: [...raw.translation] as [number,number,number], quaternion: assemblyQuaternion(raw.quaternion) })
  }
  return placed
}
const OUTPUTS: Record<string, LayerName> = {
  import_reference: 'original',
  import_reference_mesh: 'referencia',
  import: 'original',
  prepare: 'original',
  blockout: 'bloqueo',
  relief: 'alivio',
  relief_sculpt: 'alivio',
  wax: 'alivio',
  cut: 'corte',
  components: 'componentes',
  union: 'estructura',
  detail: 'escultura',
  sculpt: 'estructura',
  structure_sculpt: 'estructura',
  model_sculpt: 'original',
  model_trim: 'original',
  model_repair: 'original',
  model_fragments: 'original',
  texture: 'textura',
  finalize: 'ppr',
  sprues: 'colado',
  sprues_assembly: 'colado',
}

function normalizeIndices(indices: ArrayLike<number>): Uint32Array {
  return indices instanceof Uint32Array ? indices : Uint32Array.from(indices)
}

function meshFromGeometry(geo: THREE.BufferGeometry): MeshData {
  const pos = geo.getAttribute('position')
  const idx = geo.getIndex()
  if (!pos || !idx) throw new Error('La malla no contiene vertices e indices.')
  return {
    positions: new Float32Array(pos.array as ArrayLike<number>),
    indices: normalizeIndices(idx.array as ArrayLike<number>),
  }
}

function geometryFromMesh(mesh: MeshData): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3))
  geo.setIndex(new THREE.BufferAttribute(mesh.indices, 1))
  geo.computeVertexNormals()
  geo.computeBoundingBox()
  return geo
}

function bounds(positions: Float32Array): number[][] {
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
      const p = parent[x]
      parent[x] = r
      x = p
    }
    return r
  }
  const unite = (a: number, b: number): void => {
    const ra = find(a), rb = find(b)
    if (ra !== rb) parent[rb] = ra
  }
  const used = new Uint8Array(vertexCount)
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2]
    if (a >= vertexCount || b >= vertexCount || c >= vertexCount) continue
    used[a] = 1; used[b] = 1; used[c] = 1
    unite(a, b); unite(b, c)
  }
  const roots = new Set<number>()
  for (let i = 0; i < vertexCount; i++) if (used[i]) roots.add(find(i))
  return roots.size
}

function cullTinyComponents(mesh: MeshData, maxVolumeMm3 = 0.01): { mesh: MeshData; dropped: number; droppedVolume: number } {
  const vertexCount = mesh.positions.length / 3
  const parent = new Uint32Array(vertexCount)
  for (let i = 0; i < vertexCount; i++) parent[i] = i
  const find = (x: number): number => {
    let r = x
    while (parent[r] !== r) r = parent[r]
    while (parent[x] !== x) {
      const p = parent[x]
      parent[x] = r
      x = p
    }
    return r
  }
  const unite = (a: number, b: number): void => {
    const ra = find(a), rb = find(b)
    if (ra !== rb) parent[rb] = ra
  }
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    unite(mesh.indices[i], mesh.indices[i + 1])
    unite(mesh.indices[i + 1], mesh.indices[i + 2])
  }
  const faces = new Map<number, number[]>()
  const volumes = new Map<number, number>()
  const p = mesh.positions
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const root = find(mesh.indices[i])
    let list = faces.get(root)
    if (!list) faces.set(root, (list = []))
    list.push(i)
    const a = mesh.indices[i] * 3, b = mesh.indices[i + 1] * 3, c = mesh.indices[i + 2] * 3
    const volume = (
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])
    ) / 6
    volumes.set(root, (volumes.get(root) ?? 0) + volume)
  }
  if (faces.size <= 1) return { mesh, dropped: 0, droppedVolume: 0 }
  let largestRoot = -1
  let largestVolume = -1
  for (const root of faces.keys()) {
    const volume = Math.abs(volumes.get(root) ?? 0)
    if (volume > largestVolume) {
      largestVolume = volume
      largestRoot = root
    }
  }
  const keepFaces: number[] = []
  let dropped = 0
  let droppedVolume = 0
  for (const [root, list] of faces) {
    const volume = Math.abs(volumes.get(root) ?? 0)
    if (root !== largestRoot && volume <= maxVolumeMm3) {
      dropped++
      droppedVolume += volume
    } else {
      keepFaces.push(...list)
    }
  }
  if (!dropped) return { mesh, dropped: 0, droppedVolume: 0 }
  const remap = new Map<number, number>()
  const positions: number[] = []
  const indices: number[] = []
  const mapped = (v: number): number => {
    let id = remap.get(v)
    if (id === undefined) {
      id = positions.length / 3
      remap.set(v, id)
      const base = v * 3
      positions.push(mesh.positions[base], mesh.positions[base + 1], mesh.positions[base + 2])
    }
    return id
  }
  for (const face of keepFaces) {
    indices.push(mapped(mesh.indices[face]), mapped(mesh.indices[face + 1]), mapped(mesh.indices[face + 2]))
  }
  return { mesh: { positions: new Float32Array(positions), indices: new Uint32Array(indices) }, dropped, droppedVolume }
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

function positionKey(positions: Float32Array, vertex: number): string {
  const base = vertex * 3
  return `${Math.round(positions[base] * 1e5)}:${Math.round(positions[base + 1] * 1e5)}:${Math.round(positions[base + 2] * 1e5)}`
}

function boundaryAnalysis(mesh: MeshData): BoundaryAnalysis {
  const vertexCount = mesh.positions.length / 3
  const usedVertices = new Uint8Array(vertexCount)
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const a = mesh.indices[i], b = mesh.indices[i + 1], c = mesh.indices[i + 2]
    if (a < vertexCount) usedVertices[a] = 1
    if (b < vertexCount) usedVertices[b] = 1
    if (c < vertexCount) usedVertices[c] = 1
  }
  // Tabla de aristas numerica (antes dos Map<string> con ~1M entradas): mismo orden de primera aparicion.
  const edges = buildEdgeTable(mesh.indices, true)

  let openEdges = 0
  let nonManifoldEdges = 0
  const outEdges = new Map<number, number[]>()
  const undirected = new Map<number, number[]>()
  const borderEdges: [number, number][] = []
  for (let e = 0; e < edges.size; e++) {
    const count = edges.count[e]
    if (count > 2) nonManifoldEdges++
    if (count !== 1) continue
    const u = edges.u[e]
    const v = edges.v[e]
    openEdges++
    borderEdges.push([u, v])
    let out = outEdges.get(u)
    if (!out) outEdges.set(u, (out = []))
    out.push(v)
    let au = undirected.get(u)
    if (!au) undirected.set(u, (au = []))
    au.push(v)
    let av = undirected.get(v)
    if (!av) undirected.set(v, (av = []))
    av.push(u)
  }

  let branchedVertices = 0
  for (const adjacent of undirected.values()) if (adjacent.length !== 2) branchedVertices++

  const duplicatePositions = countDuplicatePositions(mesh.positions)

  let looseVertices = 0
  for (let v = 0; v < vertexCount; v++) if (!usedVertices[v]) looseVertices++

  const used = new Set<string>()
  const loops: number[][] = []
  for (const [su, sv] of borderEdges) {
    const startKey = `${su}:${sv}`
    if (used.has(startKey)) continue
    const loop = [su]
    used.add(startKey)
    let cur = sv
    let closed = false
    let guard = 0
    while (guard++ <= borderEdges.length) {
      if (cur === su) {
        closed = true
        break
      }
      loop.push(cur)
      const outs = outEdges.get(cur) ?? []
      const next = outs.find((cand) => !used.has(`${cur}:${cand}`))
      if (next === undefined) break
      used.add(`${cur}:${next}`)
      cur = next
    }
    if (closed && loop.length >= 3) loops.push(loop)
  }

  return {
    closed: openEdges === 0 && nonManifoldEdges === 0 && looseVertices === 0,
    openEdges,
    nonManifoldEdges,
    duplicatePositions,
    looseVertices,
    loops,
    branchedVertices,
  }
}

function topology(mesh: MeshData): Record<string, unknown> {
  const report = boundaryAnalysis(mesh)
  const vertices = mesh.positions.length / 3
  return {
    vertices,
    triangles: mesh.indices.length / 3,
    closed: report.closed,
    boundaryEdges: report.openEdges,
    nonManifoldEdges: report.nonManifoldEdges,
    looseVertices: report.looseVertices,
    duplicateVertices: report.duplicatePositions,
    connectedComponents: connectedComponents(mesh.indices, vertices),
    volume: Math.abs(signedVolume(mesh)),
    bounds: bounds(mesh.positions),
    units: 'mm',
  }
}

function meshDiagonal(positions: Float32Array): number {
  const box = bounds(positions)
  const dx = box[1][0] - box[0][0]
  const dy = box[1][1] - box[0][1]
  const dz = box[1][2] - box[0][2]
  return Math.hypot(dx, dy, dz)
}

function triangleArea(positions: Float32Array, ia: number, ib: number, ic: number): number {
  const a = ia * 3, b = ib * 3, c = ic * 3
  const ux = positions[b] - positions[a]
  const uy = positions[b + 1] - positions[a + 1]
  const uz = positions[b + 2] - positions[a + 2]
  const vx = positions[c] - positions[a]
  const vy = positions[c + 1] - positions[a + 1]
  const vz = positions[c + 2] - positions[a + 2]
  const nx = uy * vz - uz * vy
  const ny = uz * vx - ux * vz
  const nz = ux * vy - uy * vx
  return 0.5 * Math.hypot(nx, ny, nz)
}

function cullNonManifoldSlivers(meshIn: MeshData): MeshData {
  let mesh = weldMesh(meshIn)
  let current = topology(mesh)
  for (let pass = 0; pass < 8 && Number(current.nonManifoldEdges) > 0 && current.boundaryEdges === 0; pass++) {
    const faceCount = mesh.indices.length / 3
    const edgeFaces = new Map<string, number[]>()
    const areas = new Float64Array(faceCount)
    for (let face = 0; face < faceCount; face++) {
      const off = face * 3
      const a = mesh.indices[off], b = mesh.indices[off + 1], c = mesh.indices[off + 2]
      areas[face] = triangleArea(mesh.positions, a, b, c)
      for (const [u, v] of [[a, b], [b, c], [c, a]] as [number, number][]) {
        const key = edgeKey(u, v)
        let list = edgeFaces.get(key)
        if (!list) edgeFaces.set(key, (list = []))
        list.push(face)
      }
    }
    const remove = new Set<number>()
    for (const faces of edgeFaces.values()) {
      if (faces.length <= 2) continue
      const ordered = [...faces].sort((a, b) => areas[a] - areas[b])
      for (let i = 0; i < faces.length - 2; i++) remove.add(ordered[i])
    }
    if (!remove.size) break
    const indices: number[] = []
    for (let face = 0; face < faceCount; face++) {
      if (remove.has(face)) continue
      const off = face * 3
      indices.push(mesh.indices[off], mesh.indices[off + 1], mesh.indices[off + 2])
    }
    const candidate = weldMesh({ positions: mesh.positions, indices: new Uint32Array(indices) })
    const candidateTopology = topology(candidate)
    if (Number(candidateTopology.nonManifoldEdges) >= Number(current.nonManifoldEdges)) break
    mesh = candidate
    current = candidateTopology
  }
  return mesh
}

function fillBoundaryLoops(mesh: MeshData): MeshData {
  const health = boundaryAnalysis(mesh)
  if (health.loops.length === 0) return mesh
  const indices = Array.from(mesh.indices)
  for (const loop of health.loops) triangulateLoopZipper(loop, indices, mesh.positions)
  return weldMesh({ positions: mesh.positions, indices: new Uint32Array(indices) })
}

function weldMesh(mesh: MeshData): MeshData {
  return weldByPosition(mesh.positions, mesh.indices)
}

function separateDuplicatePositions(mesh: MeshData, stepMm = 0.0002): MeshData {
  const groups = new Map<string, number[]>()
  for (let v = 0; v < mesh.positions.length / 3; v++) {
    const key = positionKey(mesh.positions, v)
    let group = groups.get(key)
    if (!group) groups.set(key, (group = []))
    group.push(v)
  }
  if (![...groups.values()].some((group) => group.length > 1)) return mesh
  const normals = vertexNormals(mesh)
  const positions = new Float32Array(mesh.positions)
  for (const group of groups.values()) {
    if (group.length <= 1) continue
    const center = (group.length - 1) / 2
    for (let i = 0; i < group.length; i++) {
      const v = group[i]
      const base = v * 3
      const amount = (i - center) * stepMm
      positions[base] += normals[base] * amount
      positions[base + 1] += normals[base + 1] * amount
      positions[base + 2] += normals[base + 2] * amount
    }
  }
  return { positions, indices: new Uint32Array(mesh.indices) }
}

function vertexNormals(mesh: MeshData): Float32Array {
  const normals = new Float32Array(mesh.positions.length)
  const p = mesh.positions
  const idx = mesh.indices
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    for (const base of [a, b, c]) {
      normals[base] += nx
      normals[base + 1] += ny
      normals[base + 2] += nz
    }
  }
  for (let i = 0; i + 2 < normals.length; i += 3) {
    const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2])
    if (len > 1e-12) {
      normals[i] /= len
      normals[i + 1] /= len
      normals[i + 2] /= len
    } else {
      normals[i] = 0
      normals[i + 1] = 0
      normals[i + 2] = 1
    }
  }
  return normals
}

function offsetByVertexNormals(meshIn: MeshData, offset: number): MeshData {
  const mesh = outwardMesh(weldMesh(meshIn))
  if (Math.abs(offset) <= 1e-12) return { positions: new Float32Array(mesh.positions), indices: new Uint32Array(mesh.indices) }
  const normals = vertexNormals(mesh)
  const positions = new Float32Array(mesh.positions.length)
  for (let i = 0; i + 2 < positions.length; i += 3) {
    positions[i] = mesh.positions[i] + normals[i] * offset
    positions[i + 1] = mesh.positions[i + 1] + normals[i + 1] * offset
    positions[i + 2] = mesh.positions[i + 2] + normals[i + 2] * offset
  }
  return { positions, indices: new Uint32Array(mesh.indices) }
}

function assertFinalSolid(meta: Record<string, unknown>, layerLabel: string, maxComponents = 1): void {
  if (meta.boundaryEdges !== 0 || meta.nonManifoldEdges !== 0 || meta.looseVertices !== 0) {
    throw new Error(`${layerLabel} no quedo cerrado: boundary=${meta.boundaryEdges} nonManifold=${meta.nonManifoldEdges} loose=${meta.looseVertices} dup=${meta.duplicateVertices}.`)
  }
  if (Number(meta.connectedComponents) > maxComponents) {
    throw new Error(maxComponents === 1
      ? `${layerLabel} quedo en ${meta.connectedComponents} piezas sueltas; el MVP nativo no exporta estructuras desconectadas.`
      : `${layerLabel} quedo en ${meta.connectedComponents} partes separadas y solo se admiten ${maxComponents}. Revisa el corte o el offset.`)
  }
  if (Number(meta.volume) <= 0) throw new Error(`${layerLabel} no tiene volumen positivo.`)
}

function assertStructureTopology(meta: Record<string, unknown>, layerLabel: string, allowSeparated: boolean): void {
  if (meta.boundaryEdges !== 0 || meta.nonManifoldEdges !== 0 || meta.looseVertices !== 0) {
    throw new Error(`${layerLabel} no quedo cerrado tras la union Manifold: boundary=${meta.boundaryEdges} nonManifold=${meta.nonManifoldEdges} loose=${meta.looseVertices} dup=${meta.duplicateVertices} cc=${meta.connectedComponents}.`)
  }
  if (Number(meta.volume) <= 0) throw new Error(`${layerLabel} no tiene volumen positivo.`)
  if (meta.connectedComponents !== 1 && !allowSeparated) {
    throw new Error(`${layerLabel} quedo en ${meta.connectedComponents} piezas sueltas; conecta las piezas antes de continuar o activa Separadas.`)
  }
}

async function readSculptVertices(file: string, expectedVertices: number, label: string): Promise<Float32Array> {
  const payload = parseJsonText(await fs.readFile(file, 'utf8'))
  const vertices = payload.vertices
  if (!Array.isArray(vertices) || vertices.length !== expectedVertices) {
    throw new Error(`${label}: conserva todos los vertices de su malla, hasta un millon.`)
  }
  const positions = new Float32Array(expectedVertices * 3)
  for (let i = 0; i < vertices.length; i++) {
    const point = vertices[i]
    if (!Array.isArray(point) || point.length !== 3) throw new Error(`${label}: cada vertice requiere tres coordenadas.`)
    for (let k = 0; k < 3; k++) {
      const value = Number(point[k])
      if (!Number.isFinite(value) || Math.abs(value) > 10000) throw new Error(`${label}: las coordenadas del esculpido deben ser finitas.`)
      positions[i * 3 + k] = value
    }
  }
  return positions
}

function countMovedVertices(before: Float32Array, after: Float32Array, tolerance = 1e-5): { changed: number, maxDistance: number } {
  if (before.length !== after.length) return { changed: Number.POSITIVE_INFINITY, maxDistance: Number.POSITIVE_INFINITY }
  let changed = 0
  let maxDistance = 0
  for (let i = 0; i + 2 < before.length; i += 3) {
    const dx = after[i] - before[i]
    const dy = after[i + 1] - before[i + 1]
    const dz = after[i + 2] - before[i + 2]
    const distance = Math.hypot(dx, dy, dz)
    if (distance > tolerance) changed += 1
    if (distance > maxDistance) maxDistance = distance
  }
  return { changed, maxDistance }
}

async function thicknessGuardPlates(caseDir: string, state: NativeState, components: Record<string, any>[] = []) {
  const plates = []
  for (const part of state.hidden.componentParts ?? []) if (part.type === 'placa') {
    const definition = components.find(component => component.id === part.id && component.type === 'placa')
    if (!definition) throw new Error('Falta la definición de Grosor del palatino. Abre el proyecto completo antes de esculpir.')
    plates.push({ id: part.id, mesh: outwardMesh(await readPprm(path.join(caseDir, part.meshFile))), thicknessMm: Number(definition.thickness ?? .8) })
  }
  return plates
}

async function applySculptFile(caseDir: string, state: NativeState, layer: LayerName, inputFile: string, label: string, extra: Record<string, unknown> = {}, warnings: string[] = [], components: Record<string, any>[] = []): Promise<Record<string, unknown>> {
  const source = await meshForLayer(caseDir, state, layer)
  const positions = await readSculptVertices(inputFile, source.positions.length / 3, label)
  // Preserve the authored edit across Trabajo; subtraction belongs to finalization.
  const sculpted = outwardMesh({ positions, indices: new Uint32Array(source.indices) })
  // An affected-face report intentionally is not a whole-surface certificate.
  const prepared = await prepareSculptSave(source, sculpted)
  const plates = await thicknessGuardPlates(caseDir, state, components)
  const palatalThickness = plates.length ? assertPalatalThicknessGuard({source, result: prepared.mesh, plates, support: await meshForLayer(caseDir, state, 'alivio'), stage: 'sculpt'}) : undefined
  const sourceParts = Number(topology(source).connectedComponents)
  const savedExtra = { ...extra }
  for (const key of ['unionSurface', 'detailSurface']) if (savedExtra[key]) {
    const previous = state.layers[layer]?.metadata?.[key] as Record<string, unknown> | undefined
    if (!prepared.repair && previous?.remeshed === false && previous.restoredValidatedBase === true && previous.remeshMethod === 'validated-surface') {
      const validation = validateIntersections(prepared.mesh, { maxPairs: 1 })
      if (!validation.valid || !validation.complete || validation.scope !== 'full') throw new Error(`${label} no pasó la validación geométrica FULL.`)
      savedExtra[key] = { ...previous, ...savedExtra[key] as Record<string, unknown>,
        remeshed: false, restoredValidatedBase: true, qualityAchieved: false,
        remeshMethod: 'validated-surface', geometryValidation: validation }
    }
  }
  if (prepared.repair) {
    for (const key of ['unionSurface', 'detailSurface']) if (savedExtra[key]) savedExtra[key] = {
      ...savedExtra[key] as Record<string, unknown>, remeshed: true, voxelMm: .2, remeshMethod: 'bounded-volume-union',
      restoredValidatedBase: false, qualityAchieved: undefined, geometryValidation: prepared.validation,
    }
    warnings.push(`${label}: unión y remallado a 0.2 mm, con densidad acotada (${prepared.mesh.indices.length / 3} triángulos).`)
  }
  const meta = await exportLayer(caseDir, state, layer, prepared.mesh, { ...savedExtra, geometryValidation: prepared.validation,
    sculptClearance: { policy: 'deferred-to-final-cut', limitedVertices: 0, maxAdjustmentMm: 0 },
    palatalThickness, sculptRepair: prepared.repair, preserveCoincidentVertices: true })
  assertFinalSolid(meta, label, sourceParts)
  if (Number(meta.connectedComponents) !== sourceParts) throw new Error(`${label} cambió el número de piezas; se conserva la malla anterior.`)
  return meta
}

async function applyModelSculptFile(caseDir: string, state: NativeState, inputFile: string, extra: Record<string, unknown> = {}): Promise<{
  meta: Record<string, unknown>
  beforeTopology: Record<string, unknown>
  afterTopology: Record<string, unknown>
  changedVertices: number
  maximumDisplacementMm: number
}> {
  const source = await meshForLayer(caseDir, state, 'original')
  const positions = await readSculptVertices(inputFile, source.positions.length / 3, 'Original')
  let changedVertices = 0
  let maximumDisplacementMm = 0
  let maxAbs = 0
  for (let i = 0; i + 2 < positions.length; i += 3) {
    maxAbs = Math.max(maxAbs, Math.abs(positions[i]), Math.abs(positions[i + 1]), Math.abs(positions[i + 2]))
    const dx = positions[i] - source.positions[i]
    const dy = positions[i + 1] - source.positions[i + 1]
    const dz = positions[i + 2] - source.positions[i + 2]
    const movement = Math.hypot(dx, dy, dz)
    if (movement > 1e-6) changedVertices++
    if (movement > maximumDisplacementMm) maximumDisplacementMm = movement
  }
  if (maxAbs > 2000 || maximumDisplacementMm > Math.max(25, meshDiagonal(source.positions))) {
    throw new Error('El esculpido del modelo contiene un desplazamiento fuera de escala.')
  }
  for (let i = 0; i + 2 < source.indices.length; i += 3) {
    const a = source.indices[i], b = source.indices[i + 1], c = source.indices[i + 2]
    if (triangleArea(source.positions, a, b, c) > 1e-12 && triangleArea(positions, a, b, c) <= 1e-12) {
      throw new Error('La pincelada colapso una cara. Reduce la intensidad.')
    }
  }
  const beforeTopology = topology(source)
  const sculpted = { positions, indices: new Uint32Array(source.indices) }
  const afterTopology = topology(sculpted)
  if (beforeTopology.closed && (!afterTopology.closed || Number(afterTopology.volume) <= 1e-8)) {
    throw new Error('La pincelada dano el volumen o el cierre del modelo.')
  }
  const meta = await exportLayer(caseDir, state, 'original', sculpted, extra)
  await exportHiddenSource(caseDir, state, sculpted)
  return { meta, beforeTopology, afterTopology: meta, changedVertices, maximumDisplacementMm }
}

async function writePprm(file: string, mesh: MeshData): Promise<void> {
  const vertexCount = mesh.positions.length / 3
  const triangleCount = mesh.indices.length / 3
  const header = Buffer.alloc(20)
  header.write('PPRM', 0, 4, 'ascii')
  header.writeUInt32LE(1, 4)
  header.writeUInt32LE(vertexCount, 8)
  header.writeUInt32LE(triangleCount, 12)
  await fs.writeFile(file, [
    header,
    Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength),
    Buffer.from(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength),
  ])
}

async function writeStl(file: string, mesh: MeshData): Promise<void> {
  const tris = mesh.indices.length / 3
  const out = Buffer.alloc(84 + tris * 50)
  out.write('PROCA PPR nativo STL', 0, 'ascii')
  out.writeUInt32LE(tris, 80)
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)
  const p = mesh.positions
  const idx = mesh.indices
  let off = 84
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
    view.setFloat32(off, nx / len, true)
    view.setFloat32(off + 4, ny / len, true)
    view.setFloat32(off + 8, nz / len, true)
    view.setFloat32(off + 12, p[a], true)
    view.setFloat32(off + 16, p[a + 1], true)
    view.setFloat32(off + 20, p[a + 2], true)
    view.setFloat32(off + 24, p[b], true)
    view.setFloat32(off + 28, p[b + 1], true)
    view.setFloat32(off + 32, p[b + 2], true)
    view.setFloat32(off + 36, p[c], true)
    view.setFloat32(off + 40, p[c + 1], true)
    view.setFloat32(off + 44, p[c + 2], true)
    off += 50
  }
  await fs.writeFile(file, out)
}

async function readPprm(file: string): Promise<MeshData> {
  const buf = await fs.readFile(file)
  if (buf.length < 20 || buf.toString('ascii', 0, 4) !== 'PPRM' || buf.readUInt32LE(4) !== 1) {
    throw new Error('Cabecera PPRM incompleta o no válida.')
  }
  const vertices = buf.readUInt32LE(8)
  const triangles = buf.readUInt32LE(12)
  const expected = 20 + vertices * 12 + triangles * 12
  if (buf.byteLength !== expected) throw new Error(`PPRM incompleto: ${file}`)
  const bytes = buf.byteOffset % 4 === 0 ? buf : Uint8Array.from(buf)
  const start = bytes.byteOffset + 20
  const pos = new Float32Array(bytes.buffer, start, vertices * 3)
  const idx = new Uint32Array(bytes.buffer, start + pos.byteLength, triangles * 3)
  for (const value of pos) if (!Number.isFinite(value)) throw new Error('La capa PPRM contiene coordenadas no finitas.')
  for (const vertex of idx) if (vertex >= vertices) throw new Error('La capa PPRM contiene índices fuera de rango.')
  return { positions: pos, indices: idx }
}

async function exportLayer(caseDir: string, state: NativeState, name: LayerName, mesh: MeshData, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  if (!isLayerName(name)) throw new Error('Nombre de capa no permitido.')
  const preserveCoincidentVertices = extra.preserveCoincidentVertices === true
  // Cerrar already validated its assembly and preserves closed cavity/satellite
  // winding. Other operations keep their existing export orientation policy.
  const preserveWinding = (name === 'original' || ASSEMBLY_LAYER.test(name)) && extra.preserveWinding === true
  const publicExtra = { ...extra }
  delete publicExtra.preserveCoincidentVertices
  delete publicExtra.preserveWinding
  // Topologia de la malla que se exporta, si ya se calculo (la orientacion no cambia sus cifras).
  let meshTopology: Record<string, unknown> | null = null
  if (name === 'ppr' || preserveCoincidentVertices) {
    if (!preserveWinding) mesh = outwardMesh(mesh)
  } else {
    const welded = weldMesh(mesh)
    const weldedTopo = topology(welded)
    // Cerrada y 2-variedad; el numero de cascaras no decide (una Estructura con partes separadas es valida).
    const weldedOk = Boolean(weldedTopo.closed) && Number(weldedTopo.nonManifoldEdges) === 0
    if (weldedOk) {
      mesh = welded
      meshTopology = weldedTopo
    } else {
      // Solo si la soldada no sirve se mira la cruda (antes se calculaba siempre).
      const rawTopo = topology(mesh)
      const rawOk = Boolean(rawTopo.closed) && Number(rawTopo.nonManifoldEdges) === 0
      if (rawOk) {
        mesh = outwardMesh(mesh)
        meshTopology = rawTopo
      } else {
        mesh = welded
        meshTopology = weldedTopo
      }
    }
  }
  const meshFile = `${name}.pprm`
  const stlFile = `${name}.stl`
  meshTopology ??= topology(mesh)
  const stlMesh = name === 'ppr' && Number(meshTopology.duplicateVertices) > 0 ? separateDuplicatePositions(mesh) : mesh
  await Promise.all([writePprm(path.join(caseDir, meshFile), mesh), writeStl(path.join(caseDir, stlFile), stlMesh)])
  const metadata = { ...publicExtra, ...meshTopology, meshFile, stlFile }
  const previous = state.layers[name]
  const builtWith = name === 'original' ? (extra.builtWith as PreparationParams | undefined) ?? previous?.builtWith : previous?.builtWith
  state.layers[name] = builtWith ? { meshFile, stlFile, metadata, builtWith } : { meshFile, stlFile, metadata }
  return metadata
}

async function exportHiddenSource(caseDir: string, state: NativeState, mesh: MeshData, preserveIndexed = false): Promise<void> {
  if (!preserveIndexed) mesh = weldMesh(mesh)
  await Promise.all([writePprm(path.join(caseDir, 'source.pprm'), mesh), writeStl(path.join(caseDir, 'source.stl'), mesh)])
  state.hidden.source = { meshFile: 'source.pprm', stlFile: 'source.stl', metadata: topology(mesh) }
}

async function exportHiddenComponentParts(caseDir: string, state: NativeState, parts: ComponentPart[]): Promise<void> {
  state.hidden.componentParts = []
  for (let i = 0; i < parts.length; i++) {
    const safeId = parts[i].id.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48) || `pieza_${i}`
    const meshFile = `component-${i}-${safeId}.pprm`
    const stlFile = `component-${i}-${safeId}.stl`
    const mesh = parts[i].preserveCoincidentVertices ? outwardMesh(parts[i].mesh) : weldMesh(parts[i].mesh)
    await writePprm(path.join(caseDir, meshFile), mesh)
    await writeStl(path.join(caseDir, stlFile), mesh)
    state.hidden.componentParts.push({ id: parts[i].id, type: parts[i].type, meshFile, stlFile, metadata: topology(mesh) })
  }
}

async function exportHiddenWaxBase(caseDir: string, state: NativeState, mesh: MeshData, workSurface: Record<string, unknown>): Promise<void> {
  await writePprm(path.join(caseDir, 'wax-base.pprm'), mesh)
  await writeStl(path.join(caseDir, 'wax-base.stl'), mesh)
  state.hidden.waxBase = { meshFile: 'wax-base.pprm', stlFile: 'wax-base.stl', metadata: topology(mesh), workSurface }
}

function mergeMeshes(parts: MeshData[]): MeshData {
  let vertexCount = 0
  let indexCount = 0
  for (const part of parts) {
    vertexCount += part.positions.length / 3
    indexCount += part.indices.length
  }
  const positions = new Float32Array(vertexCount * 3)
  const indices = new Uint32Array(indexCount)
  let vertexOffset = 0
  let positionOffset = 0
  let indexOffset = 0
  for (const part of parts) {
    positions.set(part.positions, positionOffset)
    for (let i = 0; i < part.indices.length; i++) indices[indexOffset + i] = part.indices[i] + vertexOffset
    vertexOffset += part.positions.length / 3
    positionOffset += part.positions.length
    indexOffset += part.indices.length
  }
  return { positions, indices }
}

function componentGeometry(component: Record<string, any>, projector: WorkProjector, note: Record<string, unknown>, sourceMesh: THREE.Mesh | null = null): THREE.BufferGeometry {
  const { project } = projector
  const type = String(component.type || '')
  if (['curva', 'gancho', 'descanso', 'conector', 'barra'].includes(type)) {
    const geometry = tubeGeometry(component, project)
    if (!geometry) throw new Error(`El motor nativo no pudo generar "${type}".`)
    return geometry
  }
  if (type === 'placa') return buildPalatalPlate(component, projector, note, sourceMesh)
  throw new Error(`El motor nativo todavía no genera "${type}".`)
}

const RETENTION_TYPES = new Set(['torus', 'retencion', 'retencion_inferior', 'retencion_superior'])
const PONTIC_ATTACHMENT_TYPES = new Set(['pontico', 'aditamento'])

async function loadPonticTeeth(components: Record<string, any>[]): Promise<Map<string, ToothMesh>> {
  const teeth = new Map<string, ToothMesh>()
  const wanted = components.filter((c) => String(c.type || '') === 'pontico' && c.tooth).map((c) => String(c.tooth))
  if (!wanted.length) return teeth
  const root = process.env.PROCA_BIBLIOTECA || fileURLToPath(new URL('../../articulador-doble-bisagra/diseno/anatomias-v2/', import.meta.url))
  const kit = JSON.parse(await fs.readFile(path.join(root, 'anatomias.json'), 'utf8'))
  for (const id of new Set(wanted)) {
    const piece = Object.values(kit.piezas as Record<string, any>).find((p) => String(p.FDI) === id)
    if (!piece) throw new Error('Este diente no está disponible en la biblioteca local.')
    const bytes = await fs.readFile(path.join(root, 'STL', `OD_${id}.stl`))
    teeth.set(id, parseProcaTooth(new Uint8Array(bytes), piece.filas4x4, id))
  }
  return teeth
}

/** Cancel only exact opposite triangle pairs introduced by legacy polygon
 * triangulation. This is a projection view: persisted mesh bytes stay intact. */
function legacyProjectionView(mesh: MeshData): { mesh: MeshData; removedTriangles: number; removedUnusedVertices: number } {
  const vertexCount = mesh.positions.length / 3
  const edgeKey = (a: number, b: number) => a < b ? `${a}:${b}` : `${b}:${a}`
  const edges = buildEdgeTable(mesh.indices, true)
  const nonManifold = new Set<string>()
  for (let e = 0; e < edges.size; e++) if (edges.count[e] > 2) nonManifold.add(edgeKey(edges.u[e], edges.v[e]))
  const groups = new Map<string, { face: number; reversed: boolean }[]>()
  for (let face = 0; face < mesh.indices.length; face += 3) {
    const a = mesh.indices[face], b = mesh.indices[face + 1], c = mesh.indices[face + 2]
    if (a === b || b === c || c === a) continue
    if (![edgeKey(a,b), edgeKey(b,c), edgeKey(c,a)].some(key => nonManifold.has(key))) continue
    const key = [a,b,c].sort((x,y) => x-y).join(':')
    const group = groups.get(key) ?? []
    // Permutation parity distinguishes opposite windings, including rotations.
    group.push({ face, reversed: ((Number(a>b) + Number(a>c) + Number(b>c)) % 2) === 1 })
    groups.set(key, group)
  }
  const removed = new Set<number>()
  for (const group of groups.values()) {
    if (group.length === 2 && group[0].reversed !== group[1].reversed) {
      removed.add(group[0].face); removed.add(group[1].face)
    }
  }
  if (!removed.size) return { mesh, removedTriangles: 0, removedUnusedVertices: 0 }
  const originallyUsed = new Uint8Array(vertexCount)
  for (const id of mesh.indices) originallyUsed[id] = 1
  // Only vertices orphaned by the canceled pair may disappear. An unrelated
  // pre-existing loose vertex remains a genuine invalid-work-surface error.
  if (originallyUsed.includes(0)) return { mesh, removedTriangles: 0, removedUnusedVertices: 0 }
  const indices = new Uint32Array(mesh.indices.length - removed.size * 3)
  const used = new Uint8Array(vertexCount)
  let cursor = 0
  for (let face = 0; face < mesh.indices.length; face += 3) {
    if (removed.has(face)) continue
    for (let k = 0; k < 3; k++) { const id = mesh.indices[face+k]; indices[cursor++] = id; used[id] = 1 }
  }
  const kept = used.reduce((sum, value) => sum + value, 0)
  const positions = new Float32Array(kept * 3), remap = new Uint32Array(vertexCount)
  cursor = 0
  for (let v = 0; v < vertexCount; v++) {
    if (!used[v]) continue
    remap[v] = cursor
    positions.set(mesh.positions.subarray(v*3,v*3+3), cursor++*3)
  }
  for (let i = 0; i < indices.length; i++) indices[i] = remap[indices[i]]
  return { mesh: { positions, indices }, removedTriangles: removed.size, removedUnusedVertices: vertexCount - kept }
}

async function buildComponents(caseDir: string, state: NativeState, components: Record<string, any>[], warnings: string[], timings: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  if (!components.length) throw new Error('Dibuja al menos un componente.')
  const tStart = performance.now()
  let work = outwardMesh(await meshForLayer(caseDir, state, 'alivio'))
  let closed = topology(work).closed
  if (!closed && state.migratedFrom === 'blender' && state.layers.alivio?.legacyBlenderExport) {
    const view = legacyProjectionView(work)
    if (view.removedTriangles && view.mesh.indices.length > 0 && topology(view.mesh).closed) {
      work = view.mesh
      closed = true
      timings.legacyProjection = { removedTriangles: view.removedTriangles, removedUnusedVertices: view.removedUnusedVertices, coordinatesUnchanged: true, sourceFilesUnchanged: true }
      warnings.push(`Compatibilidad del proyecto heredado: se omitieron ${view.removedTriangles} triángulos exactamente opuestos y ${view.removedUnusedVertices} vértices sin uso sólo en la vista de proyección. Las mallas guardadas y sus coordenadas se conservaron; la vista resultante está cerrada y sin aristas no manifold.`)
    }
  }
  if (!closed) throw new Error('Trabajo debe estar cerrado antes de generar componentes.')
  const tWork = performance.now()
  const projector = createWorkProjector(work, process.env.PPR_PROYECCION === 'referencia' ? 'referencia' : 'rejilla')
  const workInfo = (state.layers.alivio?.metadata as any)?.workSurface
  const restoredSource = workInfo?.remeshMethod === 'validated-saved-work' && workInfo.originalCoverage?.complete
    ? createWorkProjector(await meshForLayer(caseDir, state, 'original')).surfaceMesh() : null
  const { project, stats } = projector
  timings.workLoadCheckMs = Math.round(tWork - tStart)
  timings.pieces = [] as Record<string, unknown>[]
  const parts: ComponentPart[] = []
  const retentionComponents = components.filter((component) => RETENTION_TYPES.has(String(component.type || '')))
  const ponticAttachmentComponents = components.filter((component) => PONTIC_ATTACHMENT_TYPES.has(String(component.type || '')) && String(component.stage || 'diseno') !== 'terminacion')
  const otherComponents = components.filter((component) => !RETENTION_TYPES.has(String(component.type || '')) && !PONTIC_ATTACHMENT_TYPES.has(String(component.type || '')))
  let retentionMetrics: Record<string, unknown> = {}
  let ponticMetrics: Record<string, unknown> = {}
  if (retentionComponents.length) {
    const retention = await buildRetenciones(work, components)
    for (const warning of retention.warnings) warnings.push(warning)
    retentionMetrics = retention.metrics
    for (const piece of retention.pieces) {
      parts.push({
        id: piece.id,
        type: piece.type,
        mesh: piece.union === 'JOIN_TANGENT' ? outwardMesh(piece.mesh) : weldMesh(piece.mesh),
        preserveCoincidentVertices: piece.union === 'JOIN_TANGENT',
      })
    }
  }
  if (ponticAttachmentComponents.length) {
    const teeth = await loadPonticTeeth(ponticAttachmentComponents)
    const result = await buildPonticosYAditamentos(ponticAttachmentComponents, teeth)
    for (const warning of result.warnings) warnings.push(warning)
    ponticMetrics = result.metrics
    for (const piece of result.pieces) {
      parts.push({ id: piece.id, type: piece.type, mesh: weldMesh(piece.mesh) })
    }
  }
  for (let i = 0; i < otherComponents.length; i++) {
    const component = otherComponents[i]
    const id = String(component.id || `c${i}`)
    const type = String(component.type || '')
    const tPiece = performance.now()
    const statsBefore = { zCalls: stats.zCalls, zMs: stats.zMs, normalCalls: stats.normalCalls, normalMs: stats.normalMs }
    const note: Record<string, unknown> = {}
    const geometry = componentGeometry(component, projector, note, restoredSource)
    const tGeometry = performance.now()
    try {
      const mesh = outwardMesh(meshFromGeometry(geometry))
      const welded = weldMesh(mesh)
      const meta = topology(welded)
      if (!meta.closed) throw new Error(`El componente ${id} no está cerrado. Revisa su contorno.`)
      if (type === 'placa') {
        const validation = validateIntersections(welded)
        if (!validation.valid || !validation.complete || validation.scope !== 'full') throw new Error('El palatino no pasó la validación geométrica FULL.')
        note.geometryValidation = validation
      }
      parts.push({ id, type, mesh: welded })
      ;(timings.pieces as Record<string, unknown>[]).push({
        id,
        type,
        geometryMs: Math.round(tGeometry - tPiece),
        weldTopologyMs: Math.round(performance.now() - tGeometry),
        projectZCalls: stats.zCalls - statsBefore.zCalls,
        projectZMs: Math.round(stats.zMs - statsBefore.zMs),
        normalCalls: stats.normalCalls - statsBefore.normalCalls,
        normalMs: Math.round(stats.normalMs - statsBefore.normalMs),
        ...note,
      })
    } finally {
      geometry.dispose()
    }
  }
  const tExport = performance.now()
  await exportHiddenComponentParts(caseDir, state, parts)
  const merged = mergeMeshes(parts.map((part) => part.mesh))
  const metadata = await exportLayer(caseDir, state, 'componentes', merged, {
    components: parts.map((part, i) => ({ id: part.id, type: part.type, triangles: part.mesh.indices.length / 3, vertices: part.mesh.positions.length / 3, file: state.hidden.componentParts?.[i]?.meshFile })),
    retentionMetrics: retentionMetrics.components,
    contourRetentions: retentionMetrics.contourRetentions,
    flatRetentions: retentionMetrics.flatRetentions,
    ponticMetrics: ponticMetrics.components,
    preserveCoincidentVertices: parts.some((part) => part.preserveCoincidentVertices),
  })
  if (metadata.boundaryEdges !== 0 || metadata.looseVertices !== 0) {
    throw new Error(`Componentes no quedaron cerrados tras soldar las piezas: boundary=${metadata.boundaryEdges} nonManifold=${metadata.nonManifoldEdges} loose=${metadata.looseVertices} dup=${metadata.duplicateVertices} cc=${metadata.connectedComponents}.`)
  }
  state.layers.componentes!.metadata = metadata
  timings.exportMs = Math.round(performance.now() - tExport)
  timings.projection = { ...stats, zMs: Math.round(stats.zMs), zFallbackMs: Math.round(stats.zFallbackMs), normalMs: Math.round(stats.normalMs), gridBuildMs: Math.round(stats.gridBuildMs), bvhBuildMs: Math.round(stats.bvhBuildMs) }
  return metadata
}

function requirePalatalParts(state: NativeState, requested: unknown): void {
  const authored = Array.isArray(requested) ? requested : []
  const recorded = state.layers.componentes?.metadata.components
  const plates = [...authored, ...(Array.isArray(recorded) ? recorded : [])].filter(part => part?.type === 'placa')
  const backed = state.hidden.componentParts?.filter(part => part.type === 'placa') ?? []
  if (plates.some(part => !backed.some(saved => saved.id === part.id)) || (plates.length && !backed.length)) {
    throw new Error('Falta el respaldo de una placa palatina; regenera Componentes antes de continuar.')
  }
}

async function componentPartMeshes(caseDir: string, state: NativeState): Promise<ComponentPartMesh[]> {
  const parts = state.hidden.componentParts ?? []
  if (!parts.length) return [{ id: 'componentes', type: 'componentes', mesh: await meshForLayer(caseDir, state, 'componentes') }]
  const meshes: ComponentPartMesh[] = []
  for (const part of parts) meshes.push({ id: part.id, type: part.type, mesh: outwardMesh(await readPprm(path.join(caseDir, part.meshFile))) })
  return meshes
}

async function unionVisibleComponentParts(parts: ComponentPartMesh[]): Promise<UnionPartsResult> {
  if (!parts.length) throw new Error('unionMeshes: se requiere al menos 1 pieza')
  return unionComponentParts(parts)
}

async function copyPreviousLayers(caseDir: string, previousDir: string, state: NativeState, invalidLayers: string[]): Promise<void> {
  for (const [name, entry] of Object.entries(state.layers)) {
    if (!isLayerName(name) || (ASSEMBLY_LAYER.test(name) && (entry.meshFile !== `${name}.pprm` || entry.stlFile !== `${name}.stl`))) {
      throw new Error('El proyecto contiene una capa de estructura no permitida.')
    }
    if (invalidLayers.includes(name)) {
      delete state.layers[name as LayerName]
      continue
    }
    await fs.copyFile(path.join(previousDir, entry.meshFile), path.join(caseDir, entry.meshFile))
    await fs.copyFile(path.join(previousDir, entry.stlFile), path.join(caseDir, entry.stlFile))
  }
  if (state.hidden.source) {
    await fs.copyFile(path.join(previousDir, state.hidden.source.meshFile), path.join(caseDir, state.hidden.source.meshFile))
    await fs.copyFile(path.join(previousDir, state.hidden.source.stlFile), path.join(caseDir, state.hidden.source.stlFile))
  }
  if (state.hidden.fragmentsOriginal) {
    const entry = state.hidden.fragmentsOriginal
    if (entry.meshFile !== 'fragments-original.pprm' || entry.stlFile !== 'fragments-original.stl') throw new Error('El respaldo de Fragmentos tiene archivos no permitidos.')
    await fs.copyFile(path.join(previousDir, entry.meshFile), path.join(caseDir, entry.meshFile))
    await fs.copyFile(path.join(previousDir, entry.stlFile), path.join(caseDir, entry.stlFile))
  }
  if (invalidLayers.includes('original')) delete state.hidden.blockoutReference
  if (state.hidden.blockoutReference) {
    const entry = state.hidden.blockoutReference
    if (entry.meshFile !== 'blockout-reference.pprm' || entry.stlFile !== 'blockout-reference.stl') throw new Error('La referencia derivada de Bloqueo tiene archivos no permitidos.')
    await fs.copyFile(path.join(previousDir, entry.meshFile), path.join(caseDir, entry.meshFile))
    await fs.copyFile(path.join(previousDir, entry.stlFile), path.join(caseDir, entry.stlFile))
  }
  if (invalidLayers.includes('alivio')) delete state.hidden.waxBase
  if (state.hidden.waxBase) {
    await fs.copyFile(path.join(previousDir, state.hidden.waxBase.meshFile), path.join(caseDir, state.hidden.waxBase.meshFile))
    await fs.copyFile(path.join(previousDir, state.hidden.waxBase.stlFile), path.join(caseDir, state.hidden.waxBase.stlFile))
  }
  if (invalidLayers.includes('componentes')) delete state.hidden.componentParts
  for (const part of state.hidden.componentParts ?? []) {
    await fs.copyFile(path.join(previousDir, part.meshFile), path.join(caseDir, part.meshFile))
    await fs.copyFile(path.join(previousDir, part.stlFile), path.join(caseDir, part.stlFile))
  }
}

/** Blender exports the same indexed meshes as the native worker, but its result
 * stores layer metadata flat. Adopt those exports without replaying preparation
 * or changing coordinates. UI curves continue to come from the case/request. */
async function loadBlenderState(previousDir: string, inputBlend: string): Promise<NativeState> {
  const fail = (detail: string): never => { throw new Error(`No se pudo recuperar el proyecto Blender: ${detail}`) }
  const project = await fs.open(inputBlend, 'r')
  try {
    const header = Buffer.alloc(64)
    const { bytesRead } = await project.read(header, 0, header.length, 0)
    if (header.toString('utf8').startsWith('PPR nativo:')) {
      throw new Error('Falta nativo-state.json del proyecto nativo; result.json no contiene sus respaldos internos. Restaura el estado nativo antes de continuar.')
    }
    const blender = bytesRead >= 7 && header.toString('ascii',0,7) === 'BLENDER'
    const zstd = bytesRead >= 4 && header.readUInt32LE(0) === 0xfd2fb528
    const gzip = bytesRead >= 2 && header[0] === 0x1f && header[1] === 0x8b
    if (!blender && !zstd && !gzip) return fail('project.blend no tiene una firma de archivo Blender reconocida.')
  } finally { await project.close() }
  let result: Record<string, any>
  try {
    result = parseJsonText(await fs.readFile(path.join(previousDir, 'result.json'), 'utf8'))
  } catch (error) {
    return fail(`result.json falta o no se puede leer. ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!result || result.error || !result.layers || typeof result.layers !== 'object' || Array.isArray(result.layers) || !result.layers.original) {
    return fail('result.json no contiene un resultado válido con la capa original.')
  }
  const state: NativeState = { version: 1, migratedFrom: 'blender', updated: new Date().toISOString(), parameters: {}, layers: {}, hidden: {} }
  const validateExport = async (name: string, metadata: Record<string, any>) => {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata) || metadata.meshFile !== `${name}.pprm` || metadata.stlFile !== `${name}.stl`) {
      return fail(`la capa ${name} contiene referencias de archivo inválidas.`)
    }
    try {
      const mesh = await readPprm(path.join(previousDir, metadata.meshFile))
      const vertexCount = mesh.positions.length / 3
      if ((name === 'original' && (!vertexCount || !mesh.indices.length)) || mesh.positions.some(value => !Number.isFinite(value)) || mesh.indices.some(index => index >= vertexCount)) {
        return fail(`la malla ${name}.pprm contiene coordenadas o índices inválidos.`)
      }
      const stl = await fs.readFile(path.join(previousDir, metadata.stlFile))
      if (stl.length < 84 || stl.length !== 84 + stl.readUInt32LE(80) * 50 || stl.readUInt32LE(80) !== mesh.indices.length / 3) {
        return fail(`el archivo ${name}.stl está incompleto o no corresponde a su malla.`)
      }
      for (let face = 84; face < stl.length; face += 50) {
        for (let offset = 0; offset < 48; offset += 4) {
          if (!Number.isFinite(stl.readFloatLE(face + offset))) return fail(`el archivo ${name}.stl contiene coordenadas inválidas.`)
        }
        const triangle = (face - 84) / 50
        for (let corner = 0; corner < 3; corner++) for (let axis = 0; axis < 3; axis++) {
          if (stl.readFloatLE(face + 12 + corner * 12 + axis * 4) !== mesh.positions[mesh.indices[triangle * 3 + corner] * 3 + axis]) {
            return fail(`el archivo ${name}.stl no corresponde a las coordenadas de su malla PPRM.`)
          }
        }
      }
    } catch (error) {
      return fail(`no se puede conservar la capa ${name}. ${error instanceof Error ? error.message : String(error)}`)
    }
    return { meshFile: metadata.meshFile as string, stlFile: metadata.stlFile as string, metadata }
  }
  for (const [name, metadata] of Object.entries(result.layers)) {
    if (!LAYERS.includes(name as LayerName)) return fail(`la capa ${name} no es compatible.`)
    state.layers[name as LayerName] = { ...await validateExport(name, metadata as Record<string, any>), legacyBlenderExport: true }
  }
  const workSurface = state.layers.alivio?.metadata.workSurface as Record<string, unknown> | undefined
  if (workSurface?.waxBaseFile) {
    if (workSurface.waxBaseFile !== 'wax-base.pprm') return fail('el respaldo de cera contiene una referencia inválida.')
    state.hidden.waxBase = await validateExport('wax-base', { meshFile: 'wax-base.pprm', stlFile: 'wax-base.stl' })
  }
  // Do not invent the unavailable pre-preparation source or import transform.
  return state
}

async function loadState(request: Record<string, any>): Promise<{ state: NativeState; previousDir: string | null }> {
  const inputBlend = typeof request.inputBlend === 'string' ? request.inputBlend : ''
  if (!inputBlend) {
    return { previousDir: null, state: { version: 1, created: new Date().toISOString(), updated: new Date().toISOString(), parameters: {}, layers: {}, hidden: {} } }
  }
  const previousDir = path.dirname(inputBlend)
  let text: string
  try {
    text = await fs.readFile(path.join(previousDir, 'nativo-state.json'), 'utf8')
  } catch (error) {
    // A corrupt/unreadable native snapshot must never silently downgrade to a
    // legacy result, which cannot represent its hidden native state.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return { previousDir, state: await loadBlenderState(previousDir, inputBlend) }
  }
  const raw = parseJsonText(text) as NativeState
  return { previousDir, state: raw }
}

async function meshForLayer(caseDir: string, state: NativeState, name: LayerName): Promise<MeshData> {
  const entry = state.layers[name]
  if (!entry) throw new Error(`Falta la capa ${name}.`)
  return readPprm(path.join(caseDir, entry.meshFile))
}

/**
 * Remallado isotropico real (sin voxel) de la capa que sale de `relief`, `union` o `detail`. Las banderas
 * `remeshed`/`voxelMm` de la capa dicen la verdad: la arista APLICADA (puede subir si no cabe en el tope de
 * triangulos). `contain` = superficie que debe quedar dentro del resultado (Original dentro de Trabajo).
 */
async function remeshSolid(
  mesh: MeshData,
  edgeMm: number,
  label: string,
  warnings: string[],
  options: { contain?: MeshData | null; timeBudgetMs?: number; preserveSurface?: boolean } = {},
): Promise<RemeshResult> {
  try {
    const result = await remeshForSculpt(outwardMesh(mesh), {
      targetEdgeMm: edgeMm,
      contain: options.contain ?? null,
      timeBudgetMs: options.timeBudgetMs ?? 25_000,
      ...(options.preserveSurface ? { method: 'engine-split' as const } : {}),
    })
    warnings.push(...result.warnings)
    return { ...result, mesh: outwardMesh(result.mesh) }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const parts = /cambió el número de partes \((\d+) → (\d+)\)/.exec(message)
    if (parts) {
      throw new Error(`El remallado dejó ${parts[2]} partes separadas en ${label} (entraban ${parts[1]}). Aumenta el contacto entre las piezas o reduce el voxel de detalle.`)
    }
    throw err instanceof Error ? err : new Error(message)
  }
}

function num(value: unknown, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

/** Both generated and sculpted Trabajo incorporate draft wax before validating
 * the final exact surface. Retain the unwaxed base for later edits/removal. */
async function prepareWorkWithWax(caseDir: string, state: NativeState, base: MeshData,
  params: Record<string, unknown>, contours: unknown, baseInfo: WorkSurfaceInfo, warnings: string[]) {
  const wax = Array.isArray(contours) && contours.length
    ? await prepareWaxForRemesh(base, contours, { voxel: params.voxel, workSurface: { ...baseInfo, ready: false, remeshed: false } })
    : null
  // Validate the exact surface once in this operation, with no failed speculative
  // refinement or repeated FULL of the same in-memory buffers afterwards.
  const remesh = validateWorkSurface(wax?.alivio ?? base, num(params.voxel, 0.2))
  warnings.push(...remesh.warnings)
  const finalValidation = remesh.metrics.remesh.geometryValidation!
  const workSurface: WorkSurfaceInfo = {
    ...(wax?.workSurface ?? baseInfo), ready: true, remeshed: remesh.remeshed, restoredValidatedBase: !remesh.remeshed, voxelMm: remesh.voxelMm,
    geometryValidation: finalValidation, qualityAchieved: remesh.metrics.remesh.qualityAchieved,
    ...(wax ? { waxRemeshed: remesh.remeshed } : {}),
  }
  if (wax) {
    await exportHiddenWaxBase(caseDir, state, wax.waxBase, wax.baseWorkSurface)
    warnings.push(...wax.warnings)
  }
  return { remesh, workSurface, wax }
}

const WORK_EDGE_MM = .3
type CoveredOriginal = {
  certificate: ReturnType<typeof certifyWorkContainment>['metrics']
  deadline: number
  exact?: { edges: ReturnType<typeof edgeLengthStats>; validation: ReturnType<typeof validateIntersections> }
}

async function reliefOriginal(caseDir: string, state: NativeState, source: MeshData, work: MeshData,
  params: Record<string, unknown>, warnings: string[], allowDenseReuse: boolean): Promise<{ original: MeshData; coveredOriginal?: CoveredOriginal }> {
  const closed = analyzeTopology(source).closed
  // On production-size scans measure the actual edge distribution. Skip a
  // redundant voxel union only for one closed, exterior, freshly certified
  // skin, without inherited zones or wax, when it already meets the same
  // P95 target as the indexed surface remesher. Non-dense inputs retain the
  // inexpensive existing volumetric workflow.
  const dense = allowDenseReuse && source.indices.length / 3 >= 100_000 && topology(work).connectedComponents === 1
  const edges = dense ? edgeLengthStats(work) : undefined
  const exact = edges && edges.p95 <= 1.6 * WORK_EDGE_MM ? edges : undefined
  if (closed && !exact) return { original: source }
  const started = performance.now(), proofDeadline = started + 35_000
  try {
    const proof = certifyWorkContainment(work, source, () => {
      if (performance.now() >= proofDeadline) throw new Error('Tiempo agotado al certificar la superficie de Original.')
    })
    // Metadata and vertex-only tests cannot establish this. The fresh
    // certificate must cover every source triangle within the stated bound.
    if (proof.metrics.complete && proof.metrics.coveredFaces === source.indices.length / 3 &&
        proof.metrics.toleranceMm === .01 && proof.metrics.certifiedMaxOutsideMm <= .01 &&
        proof.geometryValidation.valid && proof.geometryValidation.complete && proof.geometryValidation.scope === 'full') {
      return { original: source, coveredOriginal: {
        certificate: proof.metrics, deadline: started + 120_000,
        ...(exact ? { exact: { edges: exact, validation: proof.geometryValidation } } : {}),
      } }
    }
  } catch {
    // An unproven enclosure never authorizes omitting Original. Retain the
    // existing validated derived-base route, including its failure checks.
  }
  return { original: closed ? source : (await blockoutReference(caseDir, state, params, warnings)).mesh }
}

/** Join closed operands first (Ctrl+J semantics), then reconstruct their volume.
 * Intersections of the operands are expected; only the resulting skin is FULL
 * validated. An open Original may instead be a freshly certified surface
 * reference; its entire surface must be certified again after reconstruction.
 * Never modify Original or Bloqueo to make this operation succeed. */
async function prepareJoinedRelief(caseDir: string, state: NativeState, original: MeshData,
  blockout: MeshData, params: Record<string, unknown>, contours: unknown,
  baseInfo: WorkSurfaceInfo, warnings: string[], coveredOriginal?: CoveredOriginal) {
  if (coveredOriginal?.exact) {
    const { edges, validation } = coveredOriginal.exact
    const certificate = coveredOriginal.certificate
    const sculpted = baseInfo.mode === 'sculpt'
    const method = sculpted ? 'certified-sculpted-surface' : 'certified-blockout-surface'
    const workSurface: WorkSurfaceInfo = {
      ...baseInfo, version: 4, ready: true, remeshed: false, restoredValidatedBase: true,
      remeshMethod: method, voxelMm: 0, qualityAchieved: false,
      measuredDensityAchieved: true, requestedEdgeMm: WORK_EDGE_MM, edgeP95Mm: edges.p95,
      originalRepresentation: 'covered-original', originalOperandIncluded: false,
      originalCoverageToleranceMm: certificate.toleranceMm, originalCoverage: certificate,
      geometryValidation: validation,
    }
    warnings.push((sculpted ? 'Trabajo conserva la superficie esculpida.' : 'Trabajo conserva la superficie exacta de Bloqueo.') +
      ' Se verificaron su densidad, el cierre y la cobertura completa de Original a 0.01 mm.')
    const remesh = { mesh: blockout, voxelMm: 0, remeshed: false, metrics: { remesh: {
      method, requestedEdgeMm: WORK_EDGE_MM, appliedEdgeMm: 0,
      trianglesIn: blockout.indices.length / 3, trianglesOut: blockout.indices.length / 3,
      verticesOut: blockout.positions.length / 3, edges, geometryValidation: validation,
      qualityAchieved: false, measuredDensityAchieved: true, maxDeviationMm: 0,
      surfacePreserved: true, connectivityPreserved: true, originalCoverage: certificate,
    } } }
    return { remesh, workSurface, wax: null }
  }
  try { writeFileSync(path.join(caseDir, 'progress.json'), JSON.stringify({ stage: 'relief-remesh', message: coveredOriginal
    ? 'Remallando Bloqueo y preservando la superficie de Original a 0.01 mm'
    : 'Uniendo Original y Bloqueo; remallando Alivio a 0.3 mm' }), 'utf8') } catch {}
  const joined = coveredOriginal
    ? await remeshVolumetricUnion([outwardMesh(blockout)], {
      voxelMm: 0.3, containmentSource: original, timeBudgetMs: Math.max(0, coveredOriginal.deadline - performance.now()),
    })
    : await remeshVolumetricUnion([outwardMesh(original), outwardMesh(blockout)], { voxelMm: 0.3, containmentOperand: 0 })
  const originalInfo = coveredOriginal ? {
    originalRepresentation: 'covered-original', originalOperandIncluded: false,
    originalCoverageToleranceMm: coveredOriginal.certificate.toleranceMm,
    originalCoverageBeforeRemesh: coveredOriginal.certificate,
    originalCoverageAfterRemesh: joined.metrics.remesh.workContainment?.certificate,
  } : { originalRepresentation: 'volumetric-operand', originalOperandIncluded: true }
  warnings.push(...joined.warnings)
  const remesh = joined
  if (Array.isArray(contours) && contours.length) {
    // Preserve the existing editable wax backup and exact repeat/removal
    // semantics. Wax is a later edit to the genuinely remeshed work base.
    const waxed = await prepareWorkWithWax(caseDir, state, joined.mesh, { ...params, voxel: 0.3 }, contours,
      { ...baseInfo, ...originalInfo, version: 4, ready: true, remeshed: true, voxelMm: 0.3,
        originalIncluded: true, blockoutIncluded: true, remeshMethod: 'voxel-union' }, warnings)
    Object.assign(waxed.workSurface, { baseRemeshMethod: 'voxel-union', remeshMethod: waxed.remesh.metrics.remesh.method })
    return waxed
  }
  const workSurface: WorkSurfaceInfo = {
    ...baseInfo, ...originalInfo, version: 4, ready: true,
    originalIncluded: true, blockoutIncluded: true,
    remeshed: true, restoredValidatedBase: false, voxelMm: remesh.voxelMm,
    remeshMethod: 'voxel-union', qualityAchieved: remesh.metrics.remesh.qualityAchieved,
    geometryValidation: remesh.metrics.remesh.geometryValidation,
  }
  return { remesh, workSurface, wax: null }
}

async function prepareOriginal(caseDir: string, state: NativeState, parameters: Record<string, unknown>, warnings: string[]): Promise<Record<string, unknown>> {
  let previousProgress = ''
  const onProgress = (progress: { stage: string; message: string }): void => {
    const payload = JSON.stringify({ stage: progress.stage, message: (progress.stage === 'saving' ? progress.message : `1/2 Cerrar: ${progress.message}`).slice(0, 160) })
    if (payload === previousProgress) return
    previousProgress = payload
    // Synchronous, small phase checkpoints are visible while CPU geometry runs.
    // A progress display failure must never change the computed mesh.
    try { writeFileSync(path.join(caseDir, 'progress.json'), payload, 'utf8') } catch {}
  }
  onProgress({ stage: 'diagnosis', message: 'Analizando la malla y sus bordes' })
  const sourceEntry = state.hidden.source
  if (!sourceEntry) throw new Error('Falta la fuente preservada para preparar Original.')
  const source = await readPprm(path.join(caseDir, sourceEntry.meshFile))
  const baseDepth = num(parameters.baseDepth, 3)
  const boundarySmooth = Math.round(num(parameters.boundarySmooth, 8))
  const builtWith = { boundarySmooth, baseDepth }
  const previousPreparation = state.preparation ?? state.layers.original?.builtWith
  if (previousPreparation &&
      (previousPreparation.baseDepth !== baseDepth || previousPreparation.boundarySmooth !== boundarySmooth) &&
      analyzeTopology(source).closed) {
    throw new Error('La fuente ya contiene una base preparada y cerrada. No se puede aplicar otra profundidad o suavizado; recupera el escaneo abierto antes de preparar.')
  }
  const closed = closeOpenScan(source, { baseDepth, boundarySmooth, onProgress })
  if (closed.closure.dentalVerticesMoved) {
    const repair = closed.closure.sourceRepair!
    warnings.push(`Se repararon pliegues locales del escaneo: ${repair.movedVertices} vértices, desplazamiento máximo ${Number(repair.maxMovementMm).toFixed(4)} mm. ${Number(repair.boundaryVerticesMoved) > 0 ? `Se ajustaron ${repair.boundaryVerticesMoved} vértices del borde defectuoso;` : 'El borde se conservó;'} la conectividad y la fuente original se conservaron.`)
  }
  if (closed.closure.extrusionTiltDegrees) {
    warnings.push(`Base cerrada con faldón oblicuo de ${closed.closure.extrusionTiltDegrees}° para evitar cruces. El plano inferior conserva la profundidad solicitada.`)
  }
  if (closed.topology.connectedComponents > 1) {
    warnings.push(`Original cerrado: conserva ${closed.topology.connectedComponents} cuerpos separados. Cada fragmento abierto recibe su propio cierre; no se eliminaron piezas ni añadieron puentes. Revísalos en Limpieza si no los necesitas.`)
  }
  appendBaseConstructionWarnings(closed.closure, warnings)
  let mesh = closed.mesh
  let preparationRemesh: RemeshResult | undefined
  if (closed.closure.normalSupport) {
    warnings.push('Los fragmentos se cerraron con un soporte por normales de 0.01 mm para el cálculo. No es una base plana de impresión. Se conserva su geometría validada sin remallarla; la calidad solicitada se aplica al campo de Bloqueo.')
  } else if (!closed.closure.preservedClosedOriginal) {
    try { writeFileSync(path.join(caseDir, 'progress.json'), JSON.stringify({ stage: 'remesh', message: '2/2 Refinar base: reorganizando la malla y conservando la anatomía' }), 'utf8') } catch {}
    const proof = createCertifiedPartition(closed, source.positions.length / 3)
    try { preparationRemesh = await remeshAddedBase(mesh, source.positions.length / 3, .3, proof) }
    catch (error) {
      if (!(error instanceof PreparationRefinementError)) throw error
      preparationRemesh = preservePreparedBaseAfterRefinement(mesh, .3, error, proof)
    }
    finally { disposeCertifiedPartition(proof) }
    mesh = preparationRemesh.mesh
    warnings.push(...preparationRemesh.warnings)
  }
  state.preparation = builtWith
  onProgress({ stage: 'saving', message: 'Guardando la malla preparada y validada' })
  return exportLayer(caseDir, state, 'original', mesh, {
    builtWith,
    closure: closed.closure,
    ...(closed.closure.normalSupport ? {remeshed:false,remeshScope:'computational-normal-shell',preparationRemesh:{qualityAchieved:false,requestedEdgeMm:.3,skippedReason:'computational-normal-shell'}} : {}),
    ...(preparationRemesh ? { preparationRemesh: preparationRemesh.metrics.remesh, remeshed: preparationRemesh.remeshed, remeshScope: 'added-base' } : {}),
    preserveCoincidentVertices: true,
    preserveWinding: true,
  })
}

function appendBaseConstructionWarnings(closure: ReturnType<typeof closeOpenScan>['closure'], warnings: string[]): void {
  if (closure.baseSmoothFallback) warnings.push(closure.baseBoundaryRepair
    ? 'La base se construyó sin suavizar su anillo; sólo se ajustaron los defectos locales indicados y la fuente original se conserva.'
    : 'La base se construyó sin suavizar su anillo para evitar cruces; la superficie del escaneo se conserva.')
  const repair = closure.baseRingRegularization
  if (repair) warnings.push(`Se ajustaron ${repair.verticesAdjusted} puntos nuevos de la base un máximo de ${Number(repair.maxAdjustmentMm).toFixed(6)} mm para obtener una tapa válida; la superficie del escaneo se conserva.`)
}

/** The scan remains the user's editable Original, including its open boundary.
 * Only Boolean operations need a solid reference. Build that derived solid once
 * per source/base revision and retain it internally, never as a replacement scan. */
async function blockoutReference(caseDir: string, state: NativeState, parameters: Record<string, unknown>, warnings: string[], forBlockout = false): Promise<{mesh:MeshData;inputCertificate?:BlockoutReferenceCertificate;metrics:Record<string,unknown>}> {
  const started = performance.now()
  const sourceEntry = state.layers.original
  if (!sourceEntry) throw new Error('Falta la malla Original para calcular Bloqueo.')
  const source = await meshForLayer(caseDir, state, 'original')
  // Never trust persisted `closed`/validation flags. Certify the current bytes;
  // an already solid Original needs neither another base nor duplicate files.
  const health = analyzeTopology(source)
  if (health.closed && !health.nonManifoldEdges && !health.nonManifoldVertices &&
      !health.branchedVertices && !health.looseVertices && !health.invalidFaces &&
      !health.invalidVertices && !health.inconsistentEdges) {
    // The persisted component count is only an allocation hint: BOTH paths
    // perform a fresh FULL. A false hint merely loses the multi-body reuse.
    let certified: ReturnType<typeof createBlockoutReferenceCertificate> | undefined
    if (forBlockout && Number(sourceEntry.metadata.connectedComponents) > 1) {
      try { certified = createBlockoutReferenceCertificate(source) }
      catch (error) {
        if (!(error instanceof Error) || !error.message.includes('presentan cruces, contactos o caras degeneradas')) throw error
        // A failed reuse certificate is not permission to use the scan as-is.
        // Diagnose and reconstruct this derived input below instead.
      }
    }
    const validation = certified?.validation ?? validateIntersections(source, { maxPairs: 1 })
    if (!validation.valid) {
      if (!forBlockout) throw new Error('La malla cerrada contiene autointersecciones o caras degeneradas. Requiere reparación localizada antes de continuar.')
      // The scan stays untouched. Resolve folded scan faces only in the
      // temporary solid used to calculate Bloqueo; no extra base is created.
      try { writeFileSync(path.join(caseDir, 'progress.json'), JSON.stringify({ stage: 'blockout-input-remesh', message: 'Resolviendo pliegues del escaneo para calcular Bloqueo' }), 'utf8') } catch {}
      const reconstructed = await remeshVolumetricUnion([outwardMesh(source)], { voxelMm: 0.3 })
      warnings.push(...reconstructed.warnings)
      warnings.push('Los pliegues se reconstruyeron a 0.3 mm sólo en la copia de cálculo de Bloqueo; Original se conserva intacto.')
      delete state.hidden.blockoutReference
      return { mesh: reconstructed.mesh, metrics: {
        cacheHit: false, reusedClosedOriginal: false, originalUnchanged: true,
        reconstructedFoldedInput: true, voxelMm: reconstructed.voxelMm,
        sourceValidation: validation, remesh: reconstructed.metrics.remesh,
        elapsedMs: Math.round(performance.now() - started),
      } }
    }
    delete state.hidden.blockoutReference
    return { mesh: source, inputCertificate: certified?.certificate, metrics: {
      cacheHit: false, reusedClosedOriginal: true, originalUnchanged: true,
      elapsedMs: Math.round(performance.now() - started), validationMs: validation.ms,
      geometryValidation: validation, closure: sourceEntry.metadata.closure,
    } }
  }
  const digest = async (file: string): Promise<string> => {
    const bytes = await fs.readFile(file)
    const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes)
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  }
  const sourceHash = await digest(path.join(caseDir, sourceEntry.meshFile))
  const baseDepth = num(parameters.baseDepth, 3), boundarySmooth = Math.round(num(parameters.boundarySmooth, 8))
  const preparationKey = JSON.stringify({ version: 1, baseDepth, boundarySmooth })
  const cached = state.hidden.blockoutReference
  if (cached?.sourceHash === sourceHash && cached.preparationKey === preparationKey && cached.meshFile === 'blockout-reference.pprm' && cached.stlFile === 'blockout-reference.stl') {
    const meshHash = await digest(path.join(caseDir, cached.meshFile))
    if (meshHash === cached.meshHash) {
      const mesh = await readPprm(path.join(caseDir, cached.meshFile))
      const meshMetadata = topology(mesh)
      // A persisted flag is not a certificate: validate cached bytes again.
      const validation = validateIntersections(mesh, { maxPairs: 1 })
      if (meshMetadata.closed && validation.valid) {
        return { mesh, metrics: { sourceHash, meshHash, preparationKey, cacheHit: true, originalUnchanged: true, elapsedMs: Math.round(performance.now() - started), validationMs: validation.ms, closure: cached.metadata.closure } }
      }
    }
  }
  const onProgress = (progress: { stage: string; message: string }): void => {
    try { writeFileSync(path.join(caseDir, 'progress.json'), JSON.stringify({ stage: progress.stage, message: progress.message.slice(0, 160) }), 'utf8') } catch {}
  }
  onProgress({ stage: 'diagnosis', message: 'Preparando soporte derivado; Original se conserva' })
  const previousPreparation = state.preparation ?? state.layers.original?.builtWith
  if (analyzeTopology(source).closed && previousPreparation &&
      (previousPreparation.baseDepth !== baseDepth || previousPreparation.boundarySmooth !== boundarySmooth)) {
    throw new Error('La fuente ya contiene una base preparada y cerrada. No se puede aplicar otra profundidad o suavizado; recupera el escaneo abierto antes de preparar.')
  }
  const closed = closeOpenScan(source, { baseDepth, boundarySmooth, onProgress })
  if (closed.closure.dentalVerticesMoved) {
    const repair = closed.closure.sourceRepair!
    warnings.push(`El soporte derivado repara ${repair.movedVertices} vértices localmente (máximo ${Number(repair.maxMovementMm).toFixed(4)} mm); Original se conserva intacto.`)
  }
  if (closed.closure.extrusionTiltDegrees) warnings.push(`El soporte derivado usa un faldón de ${closed.closure.extrusionTiltDegrees}° para evitar cruces.`)
  if (closed.topology.connectedComponents > 1) warnings.push(`El soporte derivado conserva ${closed.topology.connectedComponents} cuerpos separados del escaneo.`)
  appendBaseConstructionWarnings(closed.closure, warnings)
  const mesh = outwardMesh(closed.mesh)
  const meshFile = 'blockout-reference.pprm', stlFile = 'blockout-reference.stl'
  await Promise.all([writePprm(path.join(caseDir, meshFile), mesh), writeStl(path.join(caseDir, stlFile), mesh)])
  const meshHash = await digest(path.join(caseDir, meshFile))
  const metadata = { ...topology(mesh), closure: closed.closure }
  state.hidden.blockoutReference = { meshFile, stlFile, metadata, sourceHash, meshHash, preparationKey }
  return { mesh, metrics: { sourceHash, meshHash, preparationKey, cacheHit: false, originalUnchanged: true, elapsedMs: Math.round(performance.now() - started), closure: closed.closure } }
}

async function main(): Promise<void> {
  const requestPath = process.argv[2]
  if (requestPath === '--library-tooth') {
    const tooth = validateToothId(process.argv[3])
    const teeth = await loadPonticTeeth([{ type: 'pontico', tooth }])
    process.stdout.write(JSON.stringify(closeLibraryTooth(teeth.get(tooth)!)) + '\n')
    return
  }
  if (!requestPath) throw new Error('Uso: node ppr-studio-worker.mjs <request.json>')
  const request = parseJsonText(await fs.readFile(requestPath, 'utf8'))
  const caseDir = String(request.caseDir || path.dirname(requestPath))
  const { state, previousDir } = await loadState(request)
  // The retired derived reference must not block or burden a new Bloqueo job.
  if (request.action === 'blockout' && state.hidden) delete state.hidden.blockoutReference
  if (previousDir) await copyPreviousLayers(caseDir, previousDir, state, Array.isArray(request.invalidLayers) ? request.invalidLayers : [])
  state.updated = new Date().toISOString()
  state.parameters = request.parameters ?? {}
  const metrics: Record<string, unknown> = {}
  const warnings: string[] = []

  const action = String(request.action || '')
  if (['import', 'prepare', 'blockout', 'relief', 'relief_sculpt', 'model_sculpt', 'model_trim', 'model_repair', 'model_fragments'].includes(action) &&
      !(action === 'relief' && request.revalidateWork === true)) {
    delete state.hidden.waxBase
  }
  if (['import', 'prepare', 'model_sculpt', 'model_trim', 'model_repair', 'model_fragments'].includes(action)) delete state.hidden.blockoutReference
  if (action === 'import') {
    let input: MeshData
    if (request.example === true) {
      input = createExampleMesh()
    } else {
      const inputFile = String(request.inputFile || '')
      const ext = path.extname(inputFile).slice(1).toLowerCase()
      const data = await fs.readFile(inputFile)
      const sliced = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
      input = meshFromGeometry(parseMesh(ext, sliced, { geometryOnly: true }))
    }
    const aligned = alignOpenScan(input)
    state.layers = {}
    state.hidden = {}
    delete state.preparation
    state.importOrientation = aligned.state
    await exportHiddenSource(caseDir, state, aligned.mesh)
    await exportLayer(caseDir, state, 'original', aligned.mesh)
    Object.assign(metrics, aligned.metrics)
    warnings.push(...aligned.warnings)
  } else if (action === 'import_sprue_piece') {
    const pieceId = String(request.pieceId ?? '')
    if (!/^[a-f0-9]{12}$/.test(pieceId)) throw new Error('Sólo cueles: identificador de pieza inválido.')
    if (Object.keys(state.layers).some(name => name !== 'colado' && !ASSEMBLY_LAYER.test(name))) {
      throw new Error('Sólo cueles necesita un proyecto separado del diseño PPR.')
    }
    const layerId: LayerName = `assembly_${pieceId}`
    if (state.layers[layerId]) throw new Error('Sólo cueles: esta pieza ya existe en el proyecto.')
    const existingPieces = Object.keys(state.layers).filter(name => ASSEMBLY_LAYER.test(name))
    if (existingPieces.length >= 12) throw new Error('Sólo cueles admite hasta 12 piezas por árbol.')
    const inputFile = String(request.inputFile || '')
    if (path.extname(inputFile).toLowerCase() !== '.stl') throw new Error('Sólo cueles: importa una estructura en formato STL.')
    const data = await fs.readFile(inputFile)
    const input = parseSprueStructureStl(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
    const orientation = analyzeTopology(input)
    if (orientation.inconsistentEdges || orientation.nonManifoldVertices || !/^0,0,[1-9]/.test(shellSigns(input))) {
      throw new Error('Solo cueles: orientacion invertida o inconsistente en una cascara del STL; corrige sus normales antes de importar.')
    }
    const sourceTopology = topology(input)
    if (!sourceTopology.closed || Number(sourceTopology.volume) <= 1e-8) throw new Error('Sólo cueles: la estructura está abierta o no tiene volumen; importa un STL cerrado.')
    const validation = validateIntersections(input)
    if (!validation.valid) throw new Error(`Sólo cueles: el STL presenta ${validation.pairs} cruces/contactos y ${validation.degenerateTriangles} caras degeneradas; corrige la estructura antes de importarla.`)
    const name = typeof request.name === 'string' && request.name.trim() ? request.name.trim().slice(0, 160) : `Estructura ${existingPieces.length + 1}`
    const metadata = await exportLayer(caseDir, state, layerId, input, { preserveCoincidentVertices: true, preserveWinding: true,
      pieceId, name, role: 'sprue-structure', originalCoordinates: true, geometryValidation: validation })
    state.mode = 'sprues-only'
    state.sprueAssembly = { pieces: assemblyPlacements(request.sprueAssembly, state) }
    const imported = state.sprueAssembly.pieces.find(piece => piece.id === pieceId)
    if (!imported) throw new Error('Sólo cueles: la configuración no incluye la pieza importada.')
    delete state.layers.colado
    metrics.sprueAssembly = { imported, originalCoordinates: true,
      vertices: metadata.vertices, triangles: metadata.triangles, validation }
  } else if (action === 'import_reference_mesh') {
    if (!state.layers.original || !state.importOrientation) throw new Error('Importa primero la malla de trabajo para conservar el registro de la referencia.')
    const inputFile = String(request.inputFile || '')
    const ext = path.extname(inputFile).slice(1).toLowerCase()
    const data = await fs.readFile(inputFile)
    const sliced = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
    const result = importReference(meshFromGeometry(parseMesh(ext, sliced)), state.importOrientation)
    await exportLayer(caseDir, state, 'referencia', result.mesh)
    Object.assign(metrics, result.metrics)
    warnings.push(...result.warnings)
  } else if (action === 'prepare') {
    const prepared = await prepareOriginal(caseDir, state, request.parameters ?? {}, warnings)
    if (prepared.closure) metrics.closure = prepared.closure
    if (prepared.preparationRemesh) metrics.remesh = prepared.preparationRemesh
  } else if (action === 'blockout') {
    const params = request.parameters ?? {}
    const original = await meshForLayer(caseDir, state, 'original')
    try { writeFileSync(path.join(caseDir, 'progress.json'), JSON.stringify({ stage: 'blockout', message: 'Generando superficie de bloqueo y remallando a 0.3 mm' }), 'utf8') } catch {}
    const block = await applyDirectBlockoutEnvelope(original, {
      insertionX: num(params.insertionX, 0), insertionY: num(params.insertionY, 0),
      direction: num(params.direction, -1), draftAngle: num(params.draftAngle, 3), voxelMm: 0.3,
    })
    warnings.push(...block.warnings)
    if (num(params.blockoutVoxel, 0.3) !== 0.3) warnings.push('Bloqueo utiliza la calidad fija de 0.3 mm; se sustituyó el ajuste heredado para este cálculo.')
    const blockoutSurface = {
      version: 4, remeshed: true, ready: true,
      remeshMethod: block.metrics.remesh.method, remeshStage: 'direct-envelope',
      qualityAchieved: block.metrics.remesh.qualityAchieved,
      qualityCriterion: block.metrics.remesh.qualityCriterion,
      gridSpacingMm: block.metrics.remesh.gridSpacingMm, voxelRemesh: false,
      requestedVoxelMm: num(params.blockoutVoxel, 0.3), voxelMm: block.voxelMm,
      method: block.metrics.blockout.method, exactUnion: false,
      originalIncluded: false, inputBooleanPerformed: false,
      finalDraftAngleCertified: block.metrics.blockout.finalDraftAngleCertified,
      geometryValidation: block.geometryValidation,
    }
    const bloqueoMeta = await exportLayer(caseDir, state, 'bloqueo', block.mesh, {
      blockoutSurface, preserveCoincidentVertices: block.geometryValidation.valid,
    })
    if (!bloqueoMeta.closed) throw new Error('Bloqueo no quedo cerrado.')
    // Original is a sampling reference, never an operand here. Join it only
    // when the user advances Trabajo to produce the single Alivio surface.
    delete state.layers.alivio
    metrics.reliefPending = true
    metrics.remesh = { ...block.metrics.remesh, stage: 'direct-envelope' }
    metrics.blockout = {
      ...block.metrics.blockout, voxelMm: block.voxelMm,
      requestedVoxelMm: num(params.blockoutVoxel, 0.3), gridSpacingMm: 0.3, voxelRemesh: false,
      geometryValidation: block.geometryValidation,
    }
  } else if (action === 'relief' && request.revalidateWork === true) {
    const started = performance.now(), deadline = started + 30_000
    const checkBudget = () => {
      if (performance.now() >= deadline) throw new Error('Se agotó el tiempo para validar Trabajo guardado; se conserva el proyecto anterior.')
    }
    const saved = await meshForLayer(caseDir, state, 'alivio')
    const original = await meshForLayer(caseDir, state, 'original')
    let proof: ReturnType<typeof certifyWorkContainment>
    try {
      checkBudget()
      proof = certifyWorkContainment(saved, original, checkBudget)
      checkBudget()
    } catch (error) {
      throw new Error(`Trabajo guardado no pasó la validación. Vuelve a generar Bloqueo y Trabajo. ${error instanceof Error ? error.message : String(error)}`)
    }
    if (!proof.metrics.complete || proof.metrics.coveredFaces !== original.indices.length / 3 ||
        proof.metrics.toleranceMm !== .01 || proof.metrics.certifiedMaxOutsideMm > .01 ||
        !proof.geometryValidation.valid || !proof.geometryValidation.complete || proof.geometryValidation.scope !== 'full') {
      throw new Error('Trabajo guardado no cubre toda la superficie de Original a 0.01 mm. Vuelve a generar Bloqueo y Trabajo.')
    }
    const entry = state.layers.alivio!, previous = entry.metadata.workSurface as WorkSurfaceInfo | undefined
    const workSurface: WorkSurfaceInfo = {
      version: 4, ready: true, remeshed: false, restoredValidatedBase: true,
      mode: previous?.mode === 'sculpt' ? 'sculpt' : 'restored', sourceLayer: 'alivio',
      remeshMethod: 'validated-saved-work', qualityAchieved: false, voxelMm: 0,
      originalIncluded: true, originalOperandIncluded: false, originalRepresentation: 'covered-original',
      originalCoverageToleranceMm: .01, originalCoverage: proof.metrics,
      geometryValidation: proof.geometryValidation,
    }
    // Keep authored wax and its editable backup, without inheriting imported
    // remesh/quality/validation claims. The current full surface was checked.
    for (const key of ['waxContours', 'waxApplied', 'waxBasePreserved', 'waxSurfaceVersion', 'waxBaseFile']) {
      if (previous?.[key] !== undefined) workSurface[key] = previous[key]
    }
    const measured = topology(saved)
    checkBudget()
    // copyPreviousLayers already preserved both files byte-for-byte, including
    // PPRM header/index identity and the saved STL. Only readiness is replaced.
    entry.metadata = { ...entry.metadata, ...measured, workSurface, geometryValidation: proof.geometryValidation }
    metrics.workSurface = workSurface
    metrics.remesh = { method: 'validated-saved-work', remeshed: false, voxelRemesh: false,
      qualityAchieved: false, surfacePreserved: true, connectivityPreserved: true,
      appliedEdgeMm: 0, requestedEdgeMm: num(request.parameters?.voxel, .2),
      geometryValidation: proof.geometryValidation, originalCoverage: proof.metrics }
    metrics.relief = { operation: 'validated-saved-work', revalidatedSavedWork: true,
      remeshed: false, voxelRemesh: false, skippedRedundantUnion: true,
      originalOperandIncluded: false, originalRepresentation: 'covered-original',
      originalCoverage: proof.metrics, vertices: measured.vertices, triangles: measured.triangles,
      elapsedMs: performance.now() - started }
  } else if (action === 'relief') {
    const params = request.parameters ?? {}
    const bloqueo = outwardMesh(await meshForLayer(caseDir, state, 'bloqueo'))
    if (!topology(bloqueo).closed) throw new Error('Bloqueo debe estar cerrado antes de preparar la malla de trabajo.')
    const zones = Array.isArray(request.zones) ? request.zones : []
    const sourceOriginal = await meshForLayer(caseDir, state, 'original')
    const unmodified = !zones.length && !(Array.isArray(request.waxContours) && request.waxContours.length)
    const { original, coveredOriginal } = await reliefOriginal(caseDir, state, sourceOriginal, bloqueo, params, warnings, unmodified)
    if (zones.length) {
      warnings.push('Zonas de alivio heredadas aun no se restan en el motor nativo; Trabajo conserva Bloqueo + Original.')
    }
    const prepared = await prepareJoinedRelief(caseDir, state, original, bloqueo, params, request.waxContours, {
      version: 4,
      originalIncluded: true,
      blockoutIncluded: true,
      reliefZoneCount: zones.length,
      mode: 'generated',
    }, warnings, coveredOriginal)
    const { remesh, workSurface } = prepared
    if (prepared.wax) metrics.wax = { ...prepared.wax.metrics.wax, beforeFirstWorkRemesh: false, afterJoinedWorkRemesh: true, remesh: remesh.remeshed }
    const reliefMeta = await exportLayer(caseDir, state, 'alivio', remesh.mesh, { workSurface, preserveCoincidentVertices: true })
    if (!reliefMeta.closed) throw new Error('La malla de trabajo no quedo cerrada tras remallar.')
    metrics.workSurface = workSurface
    metrics.remesh = remesh.metrics.remesh
    metrics.relief = {
      zones: zones.length,
      operation: coveredOriginal?.exact ? 'certified-blockout-surface' : coveredOriginal ? 'remesh-blockout-covered-original' : 'join-original-blockout-voxel-remesh',
      fusion: coveredOriginal?.exact ? 'certified-containment' : 'voxel-union',
      baseVoxelRemesh: !coveredOriginal?.exact,
      voxelRemesh: remesh.remeshed,
      remeshed: remesh.remeshed,
      remeshMethod: remesh.metrics.remesh.method,
      voxelMm: remesh.voxelMm,
      requestedVoxelMm: remesh.metrics.remesh.requestedEdgeMm,
      vertices: reliefMeta.vertices,
      triangles: reliefMeta.triangles,
      inheritedZonesPending: zones.length,
      skippedRedundantUnion: Boolean(coveredOriginal),
      originalRepresentation: coveredOriginal ? 'covered-original' : 'volumetric-operand',
      originalOperandIncluded: !coveredOriginal,
      originalCoverageBeforeRemesh: coveredOriginal?.certificate,
    }
  } else if (action === 'wax') {
    const params = request.parameters ?? {}
    const before = performance.now()
    const alivio = await meshForLayer(caseDir, state, 'alivio')
    const workSurface = (state.layers.alivio?.metadata as { workSurface?: Record<string, unknown> } | undefined)?.workSurface
    const hiddenBase = state.hidden.waxBase ? await readPprm(path.join(caseDir, state.hidden.waxBase.meshFile)) : null
    const result = await applyWax(alivio, request.waxContours || [], {
      waxBase: hiddenBase,
      workSurface,
      baseWorkSurface: state.hidden.waxBase?.workSurface,
      voxel: params.voxel,
    })
    // Removing wax restores the exact indexed backup already checked by applyWax.
    // A pre-remesh backup is valid for design but does not claim remesh quality.
    // Only adding wax needs to prepare a newly generated work surface.
    if (!result.workSurface.waxApplied) {
      Object.assign(result.workSurface, { ready: true, restoredValidatedBase: !result.workSurface.remeshed, waxRemeshed: false })
      Object.assign(result.metrics.wax, { restoredValidatedBase: !result.workSurface.remeshed })
    } else {
      // A wax union is new geometry, even when its base was remeshed. Do not
      // inherit that base's density flag or geometric certificate.
      const remesh = validateWorkSurface(result.alivio, num(params.voxel, 0.2))
      warnings.push(...remesh.warnings)
      result.alivio = remesh.mesh
      Object.assign(result.workSurface, { ready: true, remeshed: remesh.remeshed, restoredValidatedBase: !remesh.remeshed, voxelMm: remesh.voxelMm, waxRemeshed: result.workSurface.waxApplied && remesh.remeshed, geometryValidation: remesh.metrics.remesh.geometryValidation, qualityAchieved: false })
      Object.assign(result.metrics.wax, { remesh: remesh.remeshed, restoredExactBase: false, preparedPreservedBase: true })
      metrics.remesh = remesh.metrics.remesh
    }
    const meta = await exportLayer(caseDir, state, 'alivio', result.alivio, { workSurface: result.workSurface, preserveCoincidentVertices: true })
    if (result.workSurface.waxApplied) {
      await exportHiddenWaxBase(caseDir, state, result.waxBase, result.baseWorkSurface)
    } else {
      delete state.hidden.waxBase
    }
    Object.assign(metrics, result.metrics)
    warnings.push(...result.warnings)
    metrics.wax = {
      ...(metrics.wax as Record<string, unknown>),
      vertices: meta.vertices,
      triangles: meta.triangles,
      elapsedMs: Math.round(performance.now() - before),
    }
  } else if (action === 'components') {
    const components = Array.isArray(request.components) ? request.components : []
    const before = performance.now()
    const timings: Record<string, unknown> = {}
    const metadata = await buildComponents(caseDir, state, components, warnings, timings)
    metrics.components = {
      timings,
      componentCount: components.length,
      vertices: metadata.vertices,
      triangles: metadata.triangles,
      closed: metadata.closed,
      types: components.map((component: Record<string, unknown>) => component.type),
      source: 'public/design-geometry.js',
      projection: 'three-mesh-bvh closestPointToPoint sobre alivio',
      ...((metadata.retentionMetrics as Record<string, unknown> | undefined) ?? {}),
      ...((metadata.ponticMetrics as Record<string, unknown> | undefined) ?? {}),
      elapsedMs: Math.round(performance.now() - before),
    }
    if (metadata.contourRetentions) metrics.contourRetentions = metadata.contourRetentions
    if (metadata.flatRetentions) metrics.flatRetentions = metadata.flatRetentions
  } else if (action === 'union') {
    const params = request.parameters ?? {}
    const before = performance.now()
    const parts = await componentPartMeshes(caseDir, state)
    const unionResult = await unionVisibleComponentParts(parts)
    const unionCleanup = await repairSolidUnion(unionResult.mesh, () => (parts.find(part => part.type === 'placa') ?? parts[0]).mesh, false)
    unionResult.mesh = unionCleanup.mesh
    metrics.unionCleanup = { ...unionCleanup, mesh: undefined }
    const labelOf = (ids: string[] | undefined, fallback: string): string => {
      const names = [...new Set((ids ?? []).map((id) => unionResult.partLabels[id]).filter(Boolean))]
      if (!names.length) return fallback
      return names.length > 3 ? `${names.slice(0, 2).join(' + ')} + ${names.length - 2} más` : names.join(' + ')
    }
    for (const fusion of unionResult.contactFusions) {
      warnings.push(`Union nativa: se fundieron por contacto ${labelOf(fusion.fromIds, 'una pieza')} y ${labelOf(fusion.toIds, 'otra pieza')} a ${fusion.distanceMm.toFixed(3)} mm (limite ${fusion.limitMm.toFixed(2)} mm).`)
    }
    // Como el motor Blender: unir NO exige una sola pieza (eso lo exige Remallar, salvo «Separadas»).
    if (unionResult.separation) warnings.push(separationWarning(unionResult.separation))
    // Remallado real de la Estructura (cada cascara por separado; ninguna se funde ni se pierde).
    const guardPlates = await thicknessGuardPlates(caseDir, state, request.components || [])
    const guardSupport = guardPlates.length ? await meshForLayer(caseDir, state, 'alivio') : undefined
    // Reprojection can shorten a tapered plate between vertices even when its
    // volume is unchanged. Prefer indexed refinement for authored palatal skins.
    let remesh = await remeshSolid(unionResult.mesh, num(params.unionVoxel, 0.2), 'la Estructura', warnings, { preserveSurface: guardPlates.length > 0 })
    // Surface relaxation can create folds near thin hooks. Resolve them here,
    // before presenting the structure as editable, within the same face budget.
    let prepared = await prepareSculptSave(remesh.mesh, remesh.mesh)
    let density = await reduceSculptDensity(prepared.mesh, num(params.unionVoxel, 0.2))
    let estructura = density.mesh
    const inspectThickness = (mesh: MeshData) => inspectPalatalThicknessGuard({source: unionResult.mesh, result: mesh, plates: guardPlates, support: guardSupport, stage: 'union'})
    let palatalThickness = guardPlates.length ? inspectThickness(estructura) : undefined
    if (palatalThickness && !palatalThickness.valid && density.metrics.reduced) {
      const beforeReduction = inspectThickness(prepared.mesh)
      if (beforeReduction.valid) {
        estructura = prepared.mesh
        density = { mesh: estructura, metrics: { reduced: false, reason: 'palatal-thickness',
          inputFaces: estructura.indices.length / 3, outputFaces: estructura.indices.length / 3, elapsedMs: density.metrics.elapsedMs } }
        palatalThickness = beforeReduction
        warnings.push('Se conserva la densidad de Estructura para proteger el grosor del palatino.')
      }
    }
    if (palatalThickness && (!palatalThickness.valid || !remesh.remeshed)) {
      // Even Float32 subdivision can move a thin shoulder beyond the strict
      // thickness tolerance. Keep the exact union, never relax that tolerance.
      remesh = validateWorkSurface(unionResult.mesh, num(params.unionVoxel, 0.2))
      const validation = remesh.metrics.remesh.geometryValidation!
      if (!validation.valid || !validation.complete || validation.scope !== 'full') throw new Error('La unión exacta no pasó la validación geométrica FULL.')
      estructura = remesh.mesh
      prepared = { ...prepared, mesh: estructura, validation, repair: null }
      density = { mesh: estructura, metrics: { reduced: false, reason: 'palatal-exact-base',
        inputFaces: estructura.indices.length / 3, outputFaces: estructura.indices.length / 3, elapsedMs: density.metrics.elapsedMs } }
      palatalThickness = assertPalatalThicknessGuard({source: unionResult.mesh, result: estructura, plates: guardPlates, support: guardSupport, stage: 'union'})
      warnings.push('Estructura conserva la unión exacta validada para proteger el grosor del palatino; la calidad de remallado solicitada sigue pendiente.')
    }
    metrics.sculptDensity = density.metrics
    if (density.metrics.reduced) warnings.push(`Estructura aligerada: ${density.metrics.inputFaces} → ${density.metrics.outputFaces} triángulos.`)
    if (prepared.repair) warnings.push(`Estructura: unión y remallado a 0.2 mm, con densidad acotada (${estructura.indices.length / 3} triángulos).`)
    const unionSurface = {
      version: 1,
      ready: true,
      remeshed: remesh.remeshed,
      restoredValidatedBase: remesh.metrics.remesh.method === 'validated-surface' && remesh.metrics.remesh.restoredExactBase === true,
      qualityAchieved: remesh.metrics.remesh.qualityAchieved,
      geometryValidation: density.metrics.reduced ? density.metrics.geometryValidation : prepared.validation,
      voxelMm: prepared.repair ? .2 : remesh.voxelMm,
      // lo pedido: `detail` lo compara con `parameters.unionVoxel` para saber si la Estructura quedo desactualizada
      requestedVoxelMm: remesh.metrics.remesh.requestedEdgeMm,
      // con que se remallo (una Estructura de antes de este cambio no lo trae: `detail` no la da por remallada)
      remeshMethod: prepared.repair ? 'bounded-volume-union' : remesh.metrics.remesh.method,
    }
    // Cada cascara debe quedar cerrada y 2-variedad; el numero de cascaras se informa, no se rechaza.
    assertStructureTopology(topology(estructura), 'Estructura', true)
    const unionMeta = await exportLayer(caseDir, state, 'estructura', estructura, { unionSurface, palatalThickness, geometryValidation: density.metrics.reduced ? density.metrics.geometryValidation : prepared.validation, sculptDensity: density.metrics, unionRepair: prepared.repair, preserveCoincidentVertices: true })
    const rawUnionTopology = { ...unionMeta }
    assertStructureTopology(unionMeta, 'Estructura', true)
    metrics.remesh = remesh.metrics.remesh
    metrics.union = {
      partCount: parts.length,
      fusion: 'manifold-union',
      unionRepair: prepared.repair,
      voxelRemesh: !!prepared.repair,
      remeshed: remesh.remeshed,
      remeshMethod: unionSurface.remeshMethod,
      voxelMm: unionSurface.voxelMm,
      requestedVoxelMm: remesh.metrics.remesh.requestedEdgeMm,
      vertices: unionMeta.vertices,
      triangles: unionMeta.triangles,
      inputShells: unionResult.inputShells,
      connectedComponents: unionMeta.connectedComponents,
      separatedParts: unionResult.separation ? unionResult.separation.shellCount : 0,
      contactFusions: unionResult.contactFusions,
      rawTopology: rawUnionTopology,
      elapsedMs: Math.round(performance.now() - before),
    }
  } else if (action === 'detail') {
    const params = request.parameters ?? {}
    const before = performance.now()
    const estructura = await meshForLayer(caseDir, state, 'estructura')
    const unionSurface = (state.layers.estructura?.metadata as { unionSurface?: Record<string, unknown> } | undefined)?.unionSurface
    const details = (Array.isArray(request.components) ? request.components : []).filter((component: { stage?: string } | null) => component?.stage === 'terminacion')
    if (details.length > 100) throw new Error('Se admiten hasta 100 componentes.')
    const teeth = await loadPonticTeeth(details)
    const toothOperands = details.filter((component: { type?: string }) => component.type === 'pontico')
      .map((component: Record<string, any>, index: number) => buildPontico(component, teeth.get(String(component.tooth)), index).mesh)
    const attachments = details.filter((component: { type?: string }) => component.type !== 'pontico')
    const result = await applyDetail(estructura, request.finishLines || [], attachments, {
      preserveSourceSurface: (state.hidden.componentParts ?? []).some(part => part.type === 'placa'),
      toothOperands,
      allowSeparatedDetail: params.allowSeparatedDetail,
      unionVoxel: params.unionVoxel,
      finalVoxel: params.finalVoxel,
      // el contrato compara la arista PEDIDA con `unionVoxel`; la aplicada (voxelMm) puede ser mayor si no cupo en el tope
      unionSurface: unionSurface ? { ...unionSurface, voxelMm: unionSurface.requestedVoxelMm ?? unionSurface.voxelMm } : unionSurface,
    })
    // Sin terminaciones y con Estructura ya remallada a la misma arista, Escultura es esa misma malla (no se remalla
    // dos veces); en cualquier otro caso se remalla el solido unido a `finalVoxel`.
    const finalVoxel = num(params.finalVoxel, 0.2)
    const structureAppliedVoxel = Number((unionSurface as { voxelMm?: unknown } | undefined)?.voxelMm)
    const structureRequestedVoxel = Number((unionSurface as { requestedVoxelMm?: unknown } | undefined)?.requestedVoxelMm ?? structureAppliedVoxel)
    const copiedFromStructure = (result.metrics.detail as Record<string, unknown>).copiedFromStructure === true
    const preservedExactDetail = (result.metrics.detail as Record<string, unknown>).preservedPalatalSurface === true
      && (result.metrics.detail as Record<string, unknown>).remeshed === false
    const structureRemeshed = ['isotropic-reproject', 'bounded-volume-union', 'engine-split'].includes(String(unionSurface?.remeshMethod))
      || (unionSurface?.remeshMethod === 'validated-surface' && unionSurface?.restoredValidatedBase === true)
    const reuseStructure = copiedFromStructure && structureRemeshed && Number.isFinite(structureAppliedVoxel) && Math.abs(structureRequestedVoxel - finalVoxel) < 1e-9
    let escultura = result.escultura
    let remeshMetrics: Record<string, unknown>
    let copiedStructureValidation: ReturnType<typeof validateIntersections> | undefined
    let appliedVoxel = finalVoxel
    const joinedRemesh = result.metrics.remesh
    let detailRemeshed = reuseStructure ? unionSurface?.remeshed === true : !!joinedRemesh
    if (joinedRemesh) {
      // applyDetail already joined and reconstructed the operands; never run
      // another subdivision/remesh or another input validation on that result.
      appliedVoxel = Number(joinedRemesh.appliedVoxelMm)
      remeshMetrics = joinedRemesh
    } else if (preservedExactDetail) {
      const exact=validateWorkSurface(escultura,finalVoxel)
      copiedStructureValidation=exact.metrics.remesh.geometryValidation
      remeshMetrics=exact.metrics.remesh as unknown as Record<string,unknown>
      detailRemeshed=false
    } else if (reuseStructure) {
      appliedVoxel = structureAppliedVoxel
      remeshMetrics = { skipped: true, reason: detailRemeshed ? 'Estructura ya esta remallada a la misma arista (finalVoxel = unionVoxel)' : 'Se conserva la Estructura exacta validada; la calidad de remallado sigue pendiente', appliedEdgeMm: detailRemeshed ? structureAppliedVoxel : 0, requestedEdgeMm: finalVoxel }
      if (!detailRemeshed) {
        copiedStructureValidation = validateIntersections(escultura, { maxPairs: 1 })
        if (!copiedStructureValidation.valid || !copiedStructureValidation.complete || copiedStructureValidation.scope !== 'full') throw new Error('La Estructura exacta no pasó la validación geométrica FULL.')
      }
    } else {
      // A plain isotropic structure can be remeshed to a different requested edge.
      // Added finishes, repaired structures and unknown provenance retain indexed
      // subdivision so refinement cannot reintroduce folds into their fitted skin.
      const preserveSurface = !copiedFromStructure || unionSurface?.remeshMethod !== 'isotropic-reproject'
      const remesh = await remeshSolid(escultura, finalVoxel, 'la Escultura', warnings, { preserveSurface })
      if (!preserveSurface) {
        copiedStructureValidation = validateIntersections(remesh.mesh, { maxPairs: 1 })
        if (!copiedStructureValidation.valid || !copiedStructureValidation.complete || copiedStructureValidation.scope !== 'full') {
          throw Object.assign(new Error('El remallado de Escultura no pasó la validación geométrica FULL.'), { geometryValidation: copiedStructureValidation })
        }
        remesh.metrics.remesh.geometryValidation = copiedStructureValidation
      }
      detailRemeshed = remesh.remeshed
      escultura = remesh.mesh
      appliedVoxel = remesh.voxelMm
      remeshMetrics = remesh.metrics.remesh as unknown as Record<string, unknown>
    }
    const beforeDensity = escultura
    let density = reuseStructure || preservedExactDetail ? null : await reduceSculptDensity(escultura, finalVoxel)
    if (density) escultura = density.mesh
    // Termination only adds material. Even a closed/manifold voxel result must
    // not introduce an opening inside a previously covered palatal plate.
    requirePalatalParts(state, request.components)
    const detailPlates: MeshData[] = []
    for (const part of state.hidden.componentParts ?? []) if (part.type === 'placa') detailPlates.push(outwardMesh(await readPprm(path.join(caseDir, part.meshFile))))
    const guardPlates = detailPlates.map((mesh, i) => {
      const part = (state.hidden.componentParts ?? []).filter(p => p.type === 'placa')[i]
      const definition = (request.components || []).find((c: Record<string, any>) => c.id === part.id && c.type === 'placa')
      if (!definition) throw new Error('Falta la definición de Grosor del palatino.')
      return {mesh, id: part.id, thicknessMm: Number(definition.thickness ?? .8)}
    })
    const detailSupport = guardPlates.length ? await meshForLayer(caseDir, state, 'alivio') : undefined
    const inspectThickness = (mesh: MeshData) => inspectPalatalThicknessGuard({source: estructura, result: mesh, plates: guardPlates, support: detailSupport, stage: 'detail'})
    let palatalThickness = guardPlates.length ? inspectThickness(escultura) : undefined
    if (palatalThickness && !palatalThickness.valid && density?.metrics.reduced) {
      const beforeReduction = inspectThickness(beforeDensity)
      if (beforeReduction.valid) {
        escultura = beforeDensity
        density = { mesh: escultura, metrics: { reduced: false, reason: 'palatal-thickness',
          inputFaces: escultura.indices.length / 3, outputFaces: escultura.indices.length / 3, elapsedMs: density.metrics.elapsedMs } }
        palatalThickness = beforeReduction
        warnings.push('Se conserva la densidad de Escultura para proteger el grosor del palatino.')
      }
    }
    if (palatalThickness && (!palatalThickness.valid || (!detailRemeshed && !reuseStructure))) {
      // Preserve the exact result INCLUDING requested finish material. If that
      // result itself loses thickness, reject the operation instead of dropping
      // the finish or publishing a surface that merely carries an old certificate.
      palatalThickness = assertPalatalThicknessGuard({source: estructura, result: result.escultura, plates: guardPlates, support: detailSupport, stage: 'detail'})
      const exact = validateWorkSurface(result.escultura, finalVoxel)
      copiedStructureValidation = exact.metrics.remesh.geometryValidation!
      if (!copiedStructureValidation.valid || !copiedStructureValidation.complete || copiedStructureValidation.scope !== 'full') throw new Error('El detalle exacto no pasó la validación geométrica FULL.')
      escultura = exact.mesh
      detailRemeshed = false
      remeshMetrics = exact.metrics.remesh as unknown as Record<string, unknown>
      density = { mesh: escultura, metrics: { reduced: false, reason: 'palatal-exact-base',
        inputFaces: escultura.indices.length / 3, outputFaces: escultura.indices.length / 3, elapsedMs: density?.metrics.elapsedMs ?? 0 } }
      warnings.push('Escultura conserva el detalle exacto validado para proteger el grosor del palatino; la calidad de remallado solicitada sigue pendiente.')
    }
    if (density?.metrics.reduced) warnings.push(`Escultura aligerada: ${density.metrics.inputFaces} → ${density.metrics.outputFaces} triángulos.`)
    const detailAngleX = num(params.insertionX, 0) * Math.PI / 180, detailAngleY = num(params.insertionY, 0) * Math.PI / 180
    const detailCoverage = detailPlates.length ? assertPalatalCutCoverage({ source: estructura, result: escultura,
      support: detailSupport!, plates: detailPlates, offsetMm: Math.max(0, num(params.offset, .03)), stage: 'detail',
      axis: [Math.sin(detailAngleY) * Math.cos(detailAngleX), -Math.sin(detailAngleX), Math.cos(detailAngleY) * Math.cos(detailAngleX)] }) : undefined
    const sculptMeta = await exportLayer(caseDir, state, 'escultura', escultura, {
      palatalThickness,
      sculptDensity: density?.metrics,
      preserveCoincidentVertices: true,
      detailSurface: { version: 2, ready: true, remeshed: detailRemeshed, restoredValidatedBase: !detailRemeshed, qualityAchieved: !detailRemeshed ? false : remeshMetrics.qualityAchieved, voxelMm: appliedVoxel, remeshMethod: remeshMetrics.method ?? (reuseStructure ? unionSurface?.remeshMethod : undefined), geometryValidation: density?.metrics.reduced ? density.metrics.geometryValidation : copiedStructureValidation ?? remeshMetrics.geometryValidation, palatalCoverage: detailCoverage, mode: 'detail', copiedFrom: reuseStructure ? 'estructura' : undefined },
    })
    const rawDetailTopology = { ...sculptMeta }
    assertStructureTopology(sculptMeta, 'Escultura', true)
    Object.assign(metrics, result.metrics)
    if (density) metrics.sculptDensity = density.metrics
    metrics.remesh = remeshMetrics
    warnings.push(...result.warnings)
    metrics.detail = {
      ...(metrics.detail as Record<string, unknown>),
      palatalCoverage: detailCoverage,
      voxelMm: appliedVoxel,
      requestedVoxelMm: finalVoxel,
      voxelRemesh: !!joinedRemesh && detailRemeshed,
      remeshed: detailRemeshed,
      remeshBeforeSculpt: detailRemeshed,
      sourceRemeshed: unionSurface?.remeshed === true,
      remeshSkipped: reuseStructure,
      closed: sculptMeta.closed,
      vertices: sculptMeta.vertices,
      triangles: sculptMeta.triangles,
      connectedComponents: sculptMeta.connectedComponents,
      elapsedMs: Math.round(performance.now() - before),
      rawTopology: rawDetailTopology,
    }
  } else if (action === 'sculpt') {
    const params = request.parameters ?? {}
    const before = performance.now()
    const meta = await applySculptFile(caseDir, state, 'escultura', String(request.inputFile || ''), 'Escultura', {
      detailSurface: { version: 1, ready: true, remeshed: true, voxelMm: num((state.layers.escultura?.metadata as { detailSurface?: { voxelMm?: unknown } } | undefined)?.detailSurface?.voxelMm, num(params.finalVoxel, 0.2)), mode: 'sculpt' },
    }, warnings, request.components || [])
    metrics.sculpt = {
      layer: 'escultura',
      vertices: meta.vertices,
      triangles: meta.triangles,
      connectedComponents: meta.connectedComponents,
      elapsedMs: Math.round(performance.now() - before),
    }
  } else if (action === 'structure_sculpt') {
    const params = request.parameters ?? {}
    const before = performance.now()
    const meta = await applySculptFile(caseDir, state, 'estructura', String(request.inputFile || ''), 'Estructura', {
      unionSurface: {
        version: 1,
        ready: true,
        remeshed: true,
        // Mantener la calidad previa en guardados normales; la recuperación legada la actualiza.
        voxelMm: num((state.layers.estructura?.metadata as { unionSurface?: { voxelMm?: unknown } } | undefined)?.unionSurface?.voxelMm, num(params.unionVoxel, 0.2)),
        requestedVoxelMm: num((state.layers.estructura?.metadata as { unionSurface?: { requestedVoxelMm?: unknown } } | undefined)?.unionSurface?.requestedVoxelMm, num(params.unionVoxel, 0.2)),
        remeshMethod: (state.layers.estructura?.metadata as { unionSurface?: { remeshMethod?: unknown } } | undefined)?.unionSurface?.remeshMethod,
        mode: 'sculpt',
      },
    }, warnings, request.components || [])
    metrics.structureSculpt = {
      layer: 'estructura',
      vertices: meta.vertices,
      triangles: meta.triangles,
      connectedComponents: meta.connectedComponents,
      elapsedMs: Math.round(performance.now() - before),
    }
  } else if (action === 'model_sculpt') {
    const before = performance.now()
    const builtWith = state.layers.original?.builtWith ?? state.preparation
    const sculpt = await applyModelSculptFile(caseDir, state, String(request.inputFile || ''), builtWith ? { builtWith } : {})
    const meta = sculpt.meta
    metrics.modelSculpt = {
      layer: 'original',
      vertices: meta.vertices,
      triangles: meta.triangles,
      connectedComponents: meta.connectedComponents,
      changedVertices: sculpt.changedVertices,
      maximumDisplacementMm: sculpt.maximumDisplacementMm,
      remesh: false,
      sourceUpdated: true,
      boundaryEdges: meta.boundaryEdges,
      closedBefore: sculpt.beforeTopology.closed,
      closedAfter: meta.closed,
      elapsedMs: Math.round(performance.now() - before),
    }
  } else if (action === 'model_fragments') {
    const before = performance.now(), spec = request.fragments
    if (!spec || !['exclude', 'restore'].includes(spec.operation)) throw new Error('Fragmentos: operación inválida.')
    const seeds = spec.componentSeeds ?? []
    if (!Array.isArray(seeds) || (spec.operation === 'restore' && seeds.length)) throw new Error('Fragmentos: selección inválida para restaurar.')
    const entry = state.layers.original
    if (!entry) throw new Error('Fragmentos: importa primero Original.')
    const original = await meshForLayer(caseDir, state, 'original')
    if (request.sourceVertices !== undefined && request.sourceVertices !== original.positions.length / 3) throw new Error('Original cambió antes de limpiar fragmentos.')
    const digest = async (file: string): Promise<string> => {
      const bytes = await fs.readFile(file), hash = await globalThis.crypto.subtle.digest('SHA-256', bytes)
      return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
    }
    const sourceHash = await digest(path.join(caseDir, entry.meshFile))
    let removedFaces = 0, removedVertices = 0, removedAreaMm2 = 0, remainingComponents = 0
    if (spec.operation === 'exclude') {
      const result = excludeMeshFragments(original, seeds)
      if (!state.hidden.fragmentsOriginal) {
        const meshFile = 'fragments-original.pprm', stlFile = 'fragments-original.stl'
        await fs.copyFile(path.join(caseDir, entry.meshFile), path.join(caseDir, meshFile))
        await fs.copyFile(path.join(caseDir, entry.stlFile), path.join(caseDir, stlFile))
        state.hidden.fragmentsOriginal = { meshFile, stlFile, sourceHash, metadata: structuredClone(entry.metadata), history: [], ...(entry.builtWith ? { builtWith: entry.builtWith } : {}) }
      }
      await exportLayer(caseDir, state, 'original', result.mesh, { preserveCoincidentVertices: true, preserveWinding: true })
      removedFaces = result.removedFaces; removedVertices = result.removedVertices; removedAreaMm2 = result.removedAreaMm2; remainingComponents = result.remainingComponents
    } else {
      const backup = state.hidden.fragmentsOriginal
      if (!backup) throw new Error('Fragmentos: no existe un respaldo para restaurar.')
      if (await digest(path.join(caseDir, backup.meshFile)) !== backup.sourceHash) throw new Error('Fragmentos: el respaldo no coincide con el original guardado; no se modificó la malla.')
      const restored = await readPprm(path.join(caseDir, backup.meshFile))
      remainingComponents = analyzeMeshFragments(restored).components.length
      await fs.copyFile(path.join(caseDir, backup.meshFile), path.join(caseDir, 'original.pprm'))
      await fs.copyFile(path.join(caseDir, backup.stlFile), path.join(caseDir, 'original.stl'))
      state.layers.original = { meshFile: 'original.pprm', stlFile: 'original.stl', metadata: structuredClone(backup.metadata), ...(backup.builtWith ? { builtWith: backup.builtWith } : {}) }
    }
    // Whole-component filtering cannot introduce intersections. It intentionally
    // does not certify or repair any defect of the retained scan; Bloqueo still
    // requires its normal FULL validation. Keep exact indices in the source too.
    await fs.copyFile(path.join(caseDir, 'original.pprm'), path.join(caseDir, 'source.pprm'))
    await fs.copyFile(path.join(caseDir, 'original.stl'), path.join(caseDir, 'source.stl'))
    state.hidden.source = { meshFile: 'source.pprm', stlFile: 'source.stl', metadata: structuredClone(state.layers.original!.metadata) }
    for (const name of LAYERS) if (name !== 'original' && name !== 'referencia') delete state.layers[name]
    delete state.hidden.blockoutReference; delete state.hidden.waxBase; delete state.hidden.componentParts
    const resultHash = await digest(path.join(caseDir, 'original.pprm')), backup = state.hidden.fragmentsOriginal!
    const record = { operation: spec.operation, componentSeeds: [...seeds], sourceHash, resultHash, removedFaces, removedVertices, removedAreaMm2, remainingComponents, at: state.updated }
    backup.operations = (backup.operations ?? backup.history?.length ?? 0) + 1
    backup.history = [...(backup.history ?? []), record].slice(-50)
    metrics.model_fragments = { ...record, sourceUpdated: true, verticesMoved: 0, coordinatesPreserved: true, backupSourceHash: backup.sourceHash, elapsedMs: Math.round(performance.now() - before) }
  } else if (action === 'model_trim') {
    const before = performance.now()
    let lapAt = before
    const workerTimings: Record<string, number> = {}
    const mark = (label: string): void => {
      const now = performance.now()
      workerTimings[label] = Math.round((now - lapAt) * 10) / 10
      lapAt = now
    }
    const payload = parseJsonText(await fs.readFile(String(request.inputFile || ''), 'utf8'))
    const original = await meshForLayer(caseDir, state, 'original')
    mark('worker.leerOriginal')
    const builtWith = state.layers.original?.builtWith ?? state.preparation
    const result = await trimOriginal(original, payload.cut, payload.sourceVertices)
    mark('worker.trimOriginal')
    await exportLayer(caseDir, state, 'original', result.original, builtWith ? { builtWith } : {})
    mark('worker.exportarOriginal')
    await exportHiddenSource(caseDir, state, result.source)
    mark('worker.exportarFuente')
    Object.assign(metrics, result.metrics)
    warnings.push(...result.warnings)
    const trimMetrics = metrics.model_trim as Record<string, unknown>
    metrics.model_trim = {
      ...trimMetrics,
      elapsedMs: Math.round(performance.now() - before),
      timings: { ...((trimMetrics.timings as Record<string, number> | undefined) ?? {}), ...workerTimings },
    }
  } else if (action === 'model_repair') {
    const before = performance.now()
    const payload = parseJsonText(await fs.readFile(String(request.inputFile || ''), 'utf8'))
    const original = await meshForLayer(caseDir, state, 'original')
    const builtWith = state.layers.original?.builtWith ?? state.preparation
    // Validate the view the user acted on before resolving the preserved scan.
    // Preparation's skirt is a derived surface, not an editable scan boundary.
    if (payload.sourceVertices !== undefined && payload.sourceVertices !== original.positions.length / 3) throw new Error('Original cambió antes de reparar.')
    const preserveIndexed = payload.repair?.kind === 'regularize_edges'
    let repairSource = original, recoveredOpenSource = false
    if (preserveIndexed && state.layers.original?.metadata.closed && state.layers.original?.metadata.closure && state.hidden.source) {
      const preserved = await readPprm(path.join(caseDir, state.hidden.source.meshFile))
      if (!topology(preserved).closed) { repairSource = preserved; recoveredOpenSource = true }
    }
    const result = await repairOriginal(repairSource, payload.repair, repairSource.positions.length / 3)
    if (recoveredOpenSource) {
      warnings.push('Bordes recuperó el escaneo abierto preservado. Se regularizó su contorno; vuelve a generar el modelo y Bloqueo con esta revisión.')
      Object.assign(result.metrics.model_repair, { recoveredOpenSource: true, preparedModelInvalidated: true })
      delete state.preparation
      delete state.layers.original!.builtWith
      for (const layer of ['bloqueo', 'alivio', 'corte', 'componentes', 'estructura', 'escultura', 'textura', 'ppr', 'colado'] as LayerName[]) delete state.layers[layer]
      delete state.hidden.componentParts
      delete state.hidden.waxBase
      delete state.hidden.blockoutReference
    }
    await exportLayer(caseDir, state, 'original', result.original, { ...(!recoveredOpenSource && builtWith ? { builtWith } : {}), ...(preserveIndexed ? { preserveCoincidentVertices: true, preserveWinding: true } : {}) })
    await exportHiddenSource(caseDir, state, result.source, preserveIndexed)
    Object.assign(metrics, result.metrics)
    warnings.push(...result.warnings)
    metrics.model_repair = { ...(metrics.model_repair as Record<string, unknown>), elapsedMs: Math.round(performance.now() - before) }
  } else if (action === 'texture') {
    const before = performance.now()
    const escultura = await meshForLayer(caseDir, state, 'escultura')
    const result = await applyTexture(escultura, request.texture || {}, request.components || [])
    const meta = await exportLayer(caseDir, state, 'textura', result.textura, { preserveCoincidentVertices: true })
    Object.assign(metrics, result.metrics)
    warnings.push(...result.warnings)
    metrics.texture = {
      ...(metrics.texture as Record<string, unknown>),
      vertices: meta.vertices,
      triangles: meta.triangles,
      elapsedMs: Math.round(performance.now() - before),
    }
  } else if (action === 'relief_sculpt') {
    const params = request.parameters ?? {}
    const before = performance.now()
    const stepTimings: Record<string, number> = {}
    let lap = before
    const stepMark = (label: string): void => {
      const now = performance.now()
      stepTimings[label] = Math.round(now - lap)
      lap = now
    }
    const payload = parseJsonText(await fs.readFile(String(request.inputFile || ''), 'utf8'))
    const sourceLayer = payload.sourceLayer === 'bloqueo' ? 'bloqueo' : 'alivio'
    const source = await meshForLayer(caseDir, state, sourceLayer)
    const positions = await readSculptVertices(String(request.inputFile || ''), source.positions.length / 3, sourceLayer === 'bloqueo' ? 'Bloqueo' : 'Trabajo')
    const edited = outwardMesh({ positions, indices: new Uint32Array(source.indices) })
    const editedMeta = topology(edited)
    assertFinalSolid(editedMeta, sourceLayer === 'bloqueo' ? 'Bloqueo esculpido' : 'Trabajo esculpido', Number(topology(source).connectedComponents))
    const movement = countMovedVertices(source.positions, positions)
    stepMark('cargaYComprobaciones')
    const unchanged = movement.changed === 0 && sourceLayer === 'alivio'
    const baseInfo: WorkSurfaceInfo = {
      version: 4,
      originalIncluded: true,
      blockoutIncluded: true,
      mode: 'sculpt',
      sourceLayer,
      legacyZonesBaked: 0,
      changedVertices: movement.changed,
      maximumDisplacementMm: movement.maxDistance,
    }
    // Certify the submitted vertices, including actual sculpt edits. Wax and
    // relief zones still require their normal processing path.
    const unmodifiedInputs = !(request.zones?.length || request.waxContours?.length)
    const reference = unchanged ? null : await reliefOriginal(caseDir, state,
      await meshForLayer(caseDir, state, 'original'), edited, params, warnings, unmodifiedInputs)
    const coveredOriginal = reference?.coveredOriginal
    const prepared = unchanged
      ? await prepareWorkWithWax(caseDir, state, edited, params, request.waxContours, baseInfo, warnings)
      : await prepareJoinedRelief(caseDir, state, reference!.original, edited, params, request.waxContours, baseInfo, warnings, coveredOriginal)
    const { remesh, workSurface } = prepared
    stepMark('validacionTrabajo')
    const work = remesh.mesh
    if (prepared.wax) metrics.wax = { ...prepared.wax.metrics.wax, beforeFirstWorkRemesh: unchanged, afterJoinedWorkRemesh: !unchanged, remesh: remesh.remeshed }
    const reliefMeta = await exportLayer(caseDir, state, 'alivio', work, { workSurface, preserveCoincidentVertices: true })
    assertFinalSolid(reliefMeta, 'Trabajo esculpido', Number(topology(source).connectedComponents))
    stepMark('exportar')
    metrics.remesh = remesh.metrics.remesh
    metrics.reliefSculpt = {
      sourceLayer,
      operation: unchanged ? `${sourceLayer} directo sin cambios` : coveredOriginal?.exact
        ? `${sourceLayer} esculpido certificado` : coveredOriginal
        ? `${sourceLayer} esculpido con Original cubierto` : `${sourceLayer} esculpido union original`,
      fusion: unchanged ? 'none' : coveredOriginal?.exact ? 'certified-containment' : 'voxel-union',
      voxelRemesh: !unchanged && remesh.remeshed,
      remeshed: remesh.remeshed,
      remeshMethod: remesh.metrics.remesh.method,
      voxelMm: remesh.voxelMm,
      requestedVoxelMm: remesh.metrics.remesh.requestedEdgeMm,
      changedVertices: movement.changed,
      maximumDisplacementMm: movement.maxDistance,
      skippedRedundantUnion: unchanged || Boolean(coveredOriginal),
      originalRepresentation: unchanged ? 'unchanged-work' : coveredOriginal ? 'covered-original' : 'volumetric-operand',
      originalOperandIncluded: !unchanged && !coveredOriginal,
      originalCoverageBeforeRemesh: coveredOriginal?.certificate,
      vertices: reliefMeta.vertices,
      triangles: reliefMeta.triangles,
      connectedComponents: reliefMeta.connectedComponents,
      elapsedMs: Math.round(performance.now() - before),
      stepTimingsMs: stepTimings,
    }
  } else if (action === 'finalize') {
    const params = request.parameters ?? {}
    const before = performance.now()
    const sculptLayer: LayerName = state.layers.textura ? 'textura' : 'escultura'
    const sculpture = outwardMesh(await meshForLayer(caseDir, state, sculptLayer))
    const work = outwardMesh(await meshForLayer(caseDir, state, 'alivio'))
    if (Math.abs(signedVolume(sculpture)) <= 0) throw new Error(`${sculptLayer === 'textura' ? 'Textura' : 'Escultura'} no tiene volumen positivo.`)
    if (Math.abs(signedVolume(work)) <= 0) throw new Error('Trabajo no tiene volumen positivo.')
    const offset = Math.max(0, num(params.offset, 0.03))
    let cutter = offsetByVertexNormals(work, offset)
    let healedCutter = false
    // Se conservan las piezas independientes de Escultura. Si el corte produce mas partes,
    // se rechaza una fractura nueva; no se descartan cuerpos por su tamaño.
    const sculptureParts = Number(topology(sculpture).connectedComponents)
    const finalMaxParts = Math.max(1, sculptureParts)
    const dustVolumeMm3 = sculptureParts > 1 ? 0 : undefined
    // Cut each input body separately: equal totals cannot hide one lost body
    // and another split body. No retry can diagnose a failed operand reliably.
    const inventory = analyzeMeshFragments(sculpture)
    const cuts = []
    for (const part of inventory.components) {
      const piece = inventory.components.length === 1 ? sculpture : excludeMeshFragments(sculpture,
        inventory.components.filter(other => other.seed !== part.seed).map(other => other.seed)).mesh
      try {
        cuts.push(await subtractIndexed(piece, cutter, dustVolumeMm3, 1))
      } catch (error) {
        throw new Error(`El corte de la pieza ${part.seed} fallo; puede desaparecer o partirse. Escultura traía ${sculptureParts} piezas. ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const cut = { mesh: mergeMeshes(cuts.map(item => item.mesh)),
      droppedShells: cuts.flatMap(item => item.droppedShells), genus: cuts.reduce((n, item) => n + item.genus, 0) }
    for (const dropped of cut.droppedShells) {
      warnings.push(`Corte final: se descarto una cascara de polvo de ${dropped.volume.toFixed(4)} mm3 (${dropped.triangles} triangulos).`)
    }
    const cleanup = await prepareFinalCut(outwardMesh(cut.mesh), sculpture)
    const ppr = cleanup.mesh
    if (cleanup.repairedDegenerates) warnings.push(`Corte final: se repararon ${cleanup.repairedDegenerates} triángulos degenerados; ${cleanup.collapses} colapsos de aristas diminutas y ${cleanup.movedVertices} vértices regularizados, conservando cierre y volumen dentro de tolerancia.`)
    const finalHealth = analyzeTopology(ppr)
    const finalValidation = validateIntersections(ppr)
    if (!finalHealth.closed || finalHealth.inconsistentEdges || finalHealth.nonManifoldVertices || !finalValidation.valid || !finalValidation.complete) {
      throw new Error(`Corte final rechazado: aristas abiertas ${finalHealth.openEdges}, aristas no-variedad ${finalHealth.nonManifoldEdges}, vértices no-variedad ${finalHealth.nonManifoldVertices}, orientación ${finalHealth.inconsistentEdges}, cruces ${finalValidation.pairs}, degenerados ${finalValidation.degenerateTriangles}, caras inválidas ${finalHealth.invalidFaces}, validación completa ${finalValidation.complete ? 'sí' : 'no'}.`)
    }
    requirePalatalParts(state, request.components)

    const plates: MeshData[] = []
    for (const part of state.hidden.componentParts ?? []) if (part.type === 'placa') plates.push(outwardMesh(await readPprm(path.join(caseDir, part.meshFile))))
    // Check before writing files: manifold tunnels are still closed solids,
    // but must not silently replace a previously covered palatal surface.
    const angleX = num(params.insertionX, 0) * Math.PI / 180, angleY = num(params.insertionY, 0) * Math.PI / 180
    const palatalCoverage = assertPalatalCutCoverage({ source: sculpture, result: ppr, support: work, plates, offsetMm: offset,
      axis: [Math.sin(angleY) * Math.cos(angleX), -Math.sin(angleX), Math.cos(angleY) * Math.cos(angleX)] })
    const meta = await exportLayer(caseDir, state, 'ppr', ppr, {
      finalSurface: {
        version: 1,
        ready: true,
        offsetMm: offset,
        sourceLayer: sculptLayer,
        cutterLayer: 'alivio',
        cutterHealed: healedCutter,
        conversion: 'manifold-index',
        palatalCoverage,
        geometryValidation:finalValidation,
      },
      geometryValidation:finalValidation,
    })
    const rawFinalTopology = { ...meta }
    assertFinalSolid(meta, 'PPR final', finalMaxParts)
    metrics.finalize = {
      repairedDegenerates: cleanup.repairedDegenerates,
      repairCollapses: cleanup.collapses,
      repairMovedVertices: cleanup.movedVertices,
      repairVolumeDeltaMm3: cleanup.volumeDeltaMm3,
      repairMaxDisplacementMm: cleanup.maxDisplacementMm,
      numericalRepair:'numericalRepair' in cleanup?cleanup.numericalRepair:null,
      operation: `${sculptLayer} difference alivio offset`,
      solver: 'manifold-3d',
      offsetMm: offset,
      conversion: 'manifold-index',
      cutterHealed: healedCutter,
      sourceLayer: sculptLayer,
      vertices: meta.vertices,
      triangles: meta.triangles,
      connectedComponents: meta.connectedComponents,
      inputConnectedComponents: sculptureParts,
      allowSeparatedDetail: true,
      volume: meta.volume,
      duplicateVertices: meta.duplicateVertices,
      genus: cut.genus,
      droppedShells: cut.droppedShells,
      rawTopology: rawFinalTopology,
      palatalCoverage,
      elapsedMs: Math.round(performance.now() - before),
    }
  } else if (action === 'sprues_assembly') {
    if (state.mode !== 'sprues-only' || Object.keys(state.layers).some(name => name !== 'colado' && !ASSEMBLY_LAYER.test(name))) {
      throw new Error('Sólo cueles necesita su propio proyecto de estructuras.')
    }
    const placed = assemblyPlacements(request.sprueAssembly, state)
    const pieces: SprueAssemblyPiece[] = []
    for (const piece of placed) pieces.push({ id: piece.id, mesh: await meshForLayer(caseDir, state, piece.layerId), translation: piece.translation, quaternion: piece.quaternion })
    const result = await buildSpruesAssembly(pieces, request.sprues, { onProgress: progress => {
      try { writeFileSync(path.join(caseDir, 'progress.json'), JSON.stringify(progress), 'utf8') } catch {}
    } })
    const meta = await exportLayer(caseDir, state, 'colado', result.colado, { preserveCoincidentVertices: true, geometryValidation: result.validation, mode: 'sprues-only' })
    state.sprueAssembly = { pieces: placed }
    Object.assign(metrics, result.metrics)
    warnings.push(...result.warnings)
    metrics.sprues = { ...(metrics.sprues as Record<string, unknown>), vertices: meta.vertices, triangles: meta.triangles,
      geometryValidation: result.validation, inputValidation: result.inputValidation }
  } else if (action === 'sprues') {
    const before = performance.now()
    const ppr = await meshForLayer(caseDir, state, 'ppr')
    const result = await buildCueles(ppr, request.sprues || {})
    const checked = validateSpruesOutput(result.colado, ppr)
    if (!checked.validation.valid || !checked.validation.complete || checked.validation.scope !== 'full') {
      throw new Error('El árbol de cueles no pasó la comprobación de cruces y caras degeneradas. Revisa las llegadas.')
    }
    const meta = await exportLayer(caseDir, state, 'colado', checked.mesh, {
      preserveCoincidentVertices: true, geometryValidation: checked.validation,
    })
    Object.assign(metrics, result.metrics)
    warnings.push(...result.warnings)
    metrics.sprues = {
      ...(metrics.sprues as Record<string, unknown>),
      vertices: meta.vertices,
      triangles: meta.triangles,
      geometryValidation: checked.validation,
      numericalRepair: checked.numericalRepair,
      elapsedMs: Math.round(performance.now() - before),
    }
  } else {
    throw new Error(`El motor nativo todavia no implementa "${action}"`)
  }

  await fs.writeFile(path.join(caseDir, 'nativo-state.json'), JSON.stringify(state, null, 2), 'utf8')
  await fs.writeFile(path.join(caseDir, 'project.blend'), 'PPR nativo: estado real en nativo-state.json\n', 'utf8')
  const layers: Record<string, unknown> = {}
  for (const name of Object.keys(state.layers).filter(isLayerName)) {
    const entry = state.layers[name]
    if (entry) layers[name] = entry.metadata
  }
  const result = { layers, metrics, warnings }
  await fs.writeFile(path.join(caseDir, 'result.json'), JSON.stringify(result, null, 2), 'utf8')
}

main().catch(async (err) => {
  const requestPath = process.argv[2]
  if (requestPath === '--library-tooth') {
    process.stdout.write(JSON.stringify({ error: userFacingError(err) }) + '\n')
    process.exitCode = 1
    return
  }
  let caseDir = requestPath ? path.dirname(requestPath) : process.cwd()
  try {
    const request = requestPath ? parseJsonText(await fs.readFile(requestPath, 'utf8')) : null
    if (request?.caseDir) caseDir = String(request.caseDir)
  } catch {}
  await fs.writeFile(path.join(caseDir, 'result.json'), JSON.stringify({ error: userFacingError(err) }, null, 2), 'utf8')
  process.exitCode = 0
})
