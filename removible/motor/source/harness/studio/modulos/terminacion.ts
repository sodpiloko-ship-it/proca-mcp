// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/**
 * Líneas de terminación en `detail`: Estructura + rampas → Escultura.
 *
 * Módulo autónomo. Sin disco ni estado global. Unión y remallado volumétrico en una operación.
 * Rampa: public/design-geometry.js::terminationGeometry (lo que se ve es lo que se fabrica).
 * Adaptación a la cara exterior: public/finish-surface.js::finishSurfaceProjector.
 * Ocupación conjunta de rampas, pivotes y Estructura; FULL sólo en la salida.
 */
import * as THREE from 'three'
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh'
import { tubeGeometry } from '../../../../../public/design-geometry.js'
import { buildTerminationPivotOperands } from './termination-pivot-operands'
import { finishSurfaceProjector } from '../../../../../public/finish-surface.js'
import { remeshVolumetricUnion, removeEnclosedNegativeShells } from './remallado-volumetrico'
import { analyzeTopology } from './orientacion-topologica'
import { validateIntersections, type IntersectionReport } from './geometry-validator'
import { unionIndexed } from '../../../core/src/geometry/manifold'
import { repairBooleanSlivers } from './boolean-slivers'
import { repairSolidUnion, shellSigns, type BooleanUnionRepair } from './boolean-union-repair'
import { unionPositiveFinishCells, type FinishRibbonGrid } from './finish-ribbon-union'

;(THREE.BufferGeometry.prototype as any).computeBoundsTree = computeBoundsTree
;(THREE.BufferGeometry.prototype as any).disposeBoundsTree = disposeBoundsTree
;(THREE.Mesh.prototype as any).raycast = acceleratedRaycast

/** Misma forma que `MeshData` en harness/studio/worker.ts. */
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

export type Vec3 = [number, number, number]

export type FinishLine = {
  id: string
  type: 'terminacion'
  points: Vec3[]
  closed: boolean
  elevation: number
  segments: number
  radius: number
  tipRadius: number
  profile: 'ramp'
  width: number
  height: number
  flip: boolean
  pointRadii?: number[]
  pointWidths?: number[]
  pointHeights?: number[]
}

export type TerminationPivot = {
  id: string
  type: 'aditamento'
  stage: 'terminacion'
  shape: 'v' | 'stacked' | 'rectangular'
  points: Vec3[]
  radius: number
  height: number
  branchLength: number
  scale: Vec3
  rotation: Vec3
  discRadius?: number
  levels?: number
  discHeight?: number
  rectWidth?: number
  rectDepth?: number
  bifurcated?: boolean
  branchSeparation?: number
}

export type UnionSurfaceInfo = {
  version?: number
  remeshed?: boolean
  ready?: boolean
  voxelMm?: number
  restoredValidatedBase?: boolean
  remeshMethod?: string
  geometryValidation?: Pick<IntersectionReport, 'valid' | 'complete' | 'scope'>
  protectedPalatalSurfaces?: number
  source?: string
  [key: string]: unknown
}

export type ApplyDetailOptions = {
  preserveSourceSurface?: boolean
  /** Already placed, closed library teeth from the shared pontic builder. */
  toothOperands?: MeshData[]
  allowSeparatedDetail?: unknown
  unionVoxel?: unknown
  finalVoxel?: unknown
  unionSurface?: UnionSurfaceInfo | null
}

export type RampBuild = {
  grid:FinishRibbonGrid
  mesh: MeshData
  topology: TopologyReport
  width: number
  height: number
  embed: number
  endRamp: number
  rings: number
  flip: boolean
  effectiveWidthMin: number
  adaptedSections: number
}

export type TerminacionResult = {
  escultura: MeshData
  ramps: MeshData[]
  pivots: MeshData[]
  teeth: MeshData[]
  metrics: { detail: Record<string, unknown>; remesh?: Record<string, unknown> }
  warnings: string[]
  topology: TopologyReport
}

const WELD_INV = 1e5
const VOLUME_MIN = 1e-8
const POINT_EPS = 1e-5
const DEFAULT_UNION_VOXEL = 0.2
const DEFAULT_FINAL_VOXEL = 0.2
const EMBED_MM = 0.08

function finiteNumber(value: unknown, label: string): number {
  if (typeof value === 'boolean' || typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label}: introduce un número entre los límites del contrato.`)
  }
  return value
}

function numberInRange(value: unknown, low: number, high: number, label: string): number {
  const n = finiteNumber(value, label)
  if (n < low || n > high) throw new Error(`${label}: introduce un número entre ${low} y ${high}.`)
  return n
}

function asVec3(value: unknown): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new Error('Cada punto requiere tres coordenadas.')
  }
  return [
    numberInRange(value[0], -10000, 10000, 'Coordenada'),
    numberInRange(value[1], -10000, 10000, 'Coordenada'),
    numberInRange(value[2], -10000, 10000, 'Coordenada'),
  ]
}

function cloneVec(p: Vec3): Vec3 {
  return [p[0], p[1], p[2]]
}

function dist3(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function cloneMesh(mesh: MeshData): MeshData {
  return { positions: new Float32Array(mesh.positions), indices: new Uint32Array(mesh.indices) }
}

function meshesEqual(a: MeshData, b: MeshData): boolean {
  if (a.positions.length !== b.positions.length || a.indices.length !== b.indices.length) return false
  for (let i = 0; i < a.positions.length; i++) if (a.positions[i] !== b.positions[i]) return false
  for (let i = 0; i < a.indices.length; i++) if (a.indices[i] !== b.indices[i]) return false
  return true
}

export function meshesBitEqual(a: MeshData, b: MeshData): boolean {
  return meshesEqual(a, b)
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

function positionKey(positions: ArrayLike<number>, vertex: number): string {
  const base = vertex * 3
  return `${Math.round(positions[base] * WELD_INV)}:${Math.round(positions[base + 1] * WELD_INV)}:${Math.round(positions[base + 2] * WELD_INV)}`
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
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[rb] = ra
  }
  const used = new Uint8Array(vertexCount)
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i]
    const b = indices[i + 1]
    const c = indices[i + 2]
    if (a >= vertexCount || b >= vertexCount || c >= vertexCount) continue
    used[a] = 1
    used[b] = 1
    used[c] = 1
    unite(a, b)
    unite(b, c)
  }
  const roots = new Set<number>()
  for (let i = 0; i < vertexCount; i++) if (used[i]) roots.add(find(i))
  return roots.size
}

function signedVolume(mesh: MeshData): number {
  const p = mesh.positions
  const idx = mesh.indices
  let volume = 0
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const a = idx[i] * 3
    const b = idx[i + 1] * 3
    const c = idx[i + 2] * 3
    volume +=
      (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
        p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
        p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) /
      6
  }
  return volume
}

function boundsOf(positions: ArrayLike<number>): number[][] {
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i]
    const y = positions[i + 1]
    const z = positions[i + 2]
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

/**
 * Cerrada POR INDICE (sin aberturas, sin aristas no-variedad, sin vertices sueltos). La salida de Manifold trae
 * vertices coincidentes con indices distintos; soldarla por posicion abre la malla, asi que tras una booleana el
 * cierre se juzga por indice y la soldadura la hace el remallado (que exporta un vertice por posicion).
 */
function closedByIndex(topo: TopologyReport): boolean {
  return topo.boundaryEdges === 0 && topo.nonManifoldEdges === 0 && topo.looseVertices === 0
}

export function meshTopology(mesh: MeshData): TopologyReport {
  const vertexCount = mesh.positions.length / 3
  const edgeCounts = new Map<string, number>()
  const usedVertices = new Uint8Array(vertexCount)
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const a = mesh.indices[i]
    const b = mesh.indices[i + 1]
    const c = mesh.indices[i + 2]
    for (const v of [a, b, c]) if (v < vertexCount) usedVertices[v] = 1
    for (const [u, v] of [[a, b], [b, c], [c, a]] as [number, number][]) {
      const key = edgeKey(u, v)
      edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1)
    }
  }
  let openEdges = 0
  let nonManifoldEdges = 0
  for (const count of edgeCounts.values()) {
    if (count === 1) openEdges++
    else if (count > 2) nonManifoldEdges++
  }
  const seenPositions = new Set<string>()
  let duplicatePositions = 0
  for (let v = 0; v < vertexCount; v++) {
    const key = positionKey(mesh.positions, v)
    if (seenPositions.has(key)) duplicatePositions++
    else seenPositions.add(key)
  }
  let looseVertices = 0
  for (let v = 0; v < vertexCount; v++) if (!usedVertices[v]) looseVertices++
  return {
    vertices: vertexCount,
    triangles: mesh.indices.length / 3,
    // Near positions are diagnostic only: distinct indexed vertices can bound
    // a valid short edge. Quantizing/welding them would collapse its faces.
    closed: openEdges === 0 && nonManifoldEdges === 0 && looseVertices === 0 && mesh.indices.length >= 3,
    boundaryEdges: openEdges,
    nonManifoldEdges,
    looseVertices,
    duplicateVertices: duplicatePositions,
    connectedComponents: connectedComponents(mesh.indices, vertexCount),
    volume: Math.abs(signedVolume(mesh)),
    bounds: boundsOf(mesh.positions),
    units: 'mm',
  }
}

function weldMesh(mesh: MeshData): MeshData {
  const remap = new Uint32Array(mesh.positions.length / 3)
  const seen = new Map<string, number>()
  const positions: number[] = []
  for (let v = 0; v < mesh.positions.length / 3; v++) {
    const key = positionKey(mesh.positions, v)
    let id = seen.get(key)
    if (id === undefined) {
      id = positions.length / 3
      seen.set(key, id)
      const base = v * 3
      positions.push(mesh.positions[base], mesh.positions[base + 1], mesh.positions[base + 2])
    }
    remap[v] = id
  }
  const outIndices: number[] = []
  const seenFaces = new Set<string>()
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const a = remap[mesh.indices[i]]
    const b = remap[mesh.indices[i + 1]]
    const c = remap[mesh.indices[i + 2]]
    if (a === b || b === c || c === a) continue
    const faceKey = [a, b, c].sort((u, v) => u - v).join(':')
    if (seenFaces.has(faceKey)) continue
    seenFaces.add(faceKey)
    outIndices.push(a, b, c)
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(outIndices) }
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

function meshFromGeometry(geo: THREE.BufferGeometry): MeshData {
  const pos = geo.getAttribute('position')
  if (!pos) throw new Error('La rampa de terminación no contiene vértices.')
  const idx = geo.getIndex()
  if (!idx) {
    const n = pos.count
    const indices = new Uint32Array(n)
    for (let i = 0; i < n; i++) indices[i] = i
    return { positions: new Float32Array(pos.array as ArrayLike<number>), indices }
  }
  return {
    positions: new Float32Array(pos.array as ArrayLike<number>),
    indices: idx.array instanceof Uint32Array ? new Uint32Array(idx.array) : Uint32Array.from(idx.array as ArrayLike<number>),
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

function cleanCurvePoints(raw: Vec3[], closed: boolean): Vec3[] {
  const kept: Vec3[] = []
  for (const point of raw) {
    if (!kept.length || dist3(point, kept[kept.length - 1]) > POINT_EPS) kept.push(cloneVec(point))
  }
  if ((closed || kept.length > 1) && kept.length > 1 && dist3(kept[0], kept[kept.length - 1]) <= POINT_EPS) {
    kept.pop()
  }
  const distinct: Vec3[] = []
  for (const point of kept) {
    if (distinct.every((other) => dist3(point, other) > POINT_EPS)) distinct.push(point)
  }
  const minimum = closed ? 3 : 2
  if (distinct.length < minimum) {
    throw new Error(`terminacion: se requieren al menos ${minimum} puntos distintos.`)
  }
  return kept
}

function optionalDimensionList(value: unknown, expected: number, label: string, low: number, high: number): number[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value) || (value.length !== 0 && value.length !== expected)) {
    throw new Error(label)
  }
  if (!value.length) return undefined
  return value.map((item) => numberInRange(item, low, high, label.includes('radio') ? 'Radio de sección' : 'Dimensión de sección'))
}

export function validateFinishLines(value: unknown): FinishLine[] {
  if (!Array.isArray(value)) {
    throw new Error('Las líneas de terminación deben ser una lista.')
  }
  if (value.length > 100) {
    throw new Error('Se admiten hasta 100 componentes.')
  }
  const result: FinishLine[] = []
  const ids = new Set<string>()
  for (let i = 0; i < value.length; i++) {
    const line = value[i]
    if (!line || typeof line !== 'object' || (line as { type?: unknown }).type && (line as { type?: unknown }).type !== 'terminacion') {
      throw new Error('Línea de terminación no válida.')
    }
    const raw = line as Record<string, unknown>
    if (raw.type !== undefined && raw.type !== 'terminacion') {
      throw new Error('Línea de terminación no válida.')
    }
    const closed = raw.closed ?? false
    if (typeof closed !== 'boolean') {
      throw new Error('El cierre de la curva debe ser verdadero o falso.')
    }
    const rawPoints = raw.points
    const minimum = closed ? 3 : 2
    if (!Array.isArray(rawPoints) || rawPoints.length < minimum || rawPoints.length > 200) {
      throw new Error(`terminacion: se requieren entre ${minimum} y 200 puntos.`)
    }
    const points = cleanCurvePoints(rawPoints.map(asVec3), closed)
    const id = String(raw.id ?? `c${i}`).slice(0, 80)
    if (ids.has(id)) throw new Error('Los identificadores de componentes deben ser únicos.')
    ids.add(id)
    const segmentsRaw = raw.segments ?? 32
    const segments = numberInRange(segmentsRaw, 8, 64, 'Segmentos')
    if (!Number.isInteger(segments)) throw new Error('Segmentos debe ser un entero.')
    const radius = numberInRange(raw.radius ?? 0.4, 0.1, 5, 'Radio')
    const tip = numberInRange(raw.tipRadius ?? radius, 0.1, 5, 'Radio de punta')
    const profile = raw.profile ?? 'ramp'
    if (profile !== 'ramp') throw new Error('Perfil de curva desconocido.')
    const flip = raw.flip ?? false
    if (typeof flip !== 'boolean') throw new Error('El lado de la terminación debe ser verdadero o falso.')
    const pointRadii = optionalDimensionList(raw.pointRadii, points.length, 'Debe haber un radio por cada punto de control.', 0.1, 5)
    const pointWidths = optionalDimensionList(raw.pointWidths, points.length, 'Debe haber una dimensión por cada punto de control.', 0.2, 10)
    const pointHeights = optionalDimensionList(raw.pointHeights, points.length, 'Debe haber una dimensión por cada punto de control.', 0.2, 10)
    const clean: FinishLine = {
      id,
      type: 'terminacion',
      points: points.map(cloneVec),
      closed,
      elevation: numberInRange(raw.elevation ?? 0, 0, 5, 'Elevación'),
      segments,
      radius,
      tipRadius: closed ? radius : tip,
      profile: 'ramp',
      width: numberInRange(raw.width ?? 1.6, 0.2, 10, 'Ancho de sección'),
      height: numberInRange(raw.height ?? 0.8, 0.2, 10, 'Alto de sección'),
      flip,
    }
    if (pointRadii) clean.pointRadii = pointRadii
    if (pointWidths) clean.pointWidths = pointWidths
    if (pointHeights) clean.pointHeights = pointHeights
    result.push(clean)
  }
  return result
}

export function validateTerminationAttachments(value: unknown): TerminationPivot[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > 100) {
    throw new Error('Se admiten hasta 100 componentes.')
  }
  const result: TerminationPivot[] = []
  const ids = new Set<string>()
  for (let i = 0; i < value.length; i++) {
    const item = value[i]
    if (!item || typeof item !== 'object') throw new Error('Pivote de terminación desconocido.')
    const raw = item as Record<string, unknown>
    if (raw.type !== 'aditamento' || !['v','stacked','rectangular'].includes(String(raw.shape))) {
      throw new Error('Pivote de terminación desconocido.')
    }
    const rawPoints = raw.points
    if (!Array.isArray(rawPoints) || rawPoints.length !== 1) {
      throw new Error('El aditamento requiere un centro.')
    }
    const id = String(raw.id ?? `p${i}`).slice(0, 80)
    if (ids.has(id)) throw new Error('Los identificadores de componentes deben ser únicos.')
    ids.add(id)
    const scaleRaw = raw.scale ?? [1, 1, 1]
    const rotationRaw = raw.rotation ?? [0, 0, 0]
    if (!Array.isArray(scaleRaw) || scaleRaw.length !== 3) throw new Error('scale: se requieren tres valores.')
    if (!Array.isArray(rotationRaw) || rotationRaw.length !== 3) throw new Error('rotation: se requieren tres valores.')
    const scale: Vec3 = [
      numberInRange(scaleRaw[0], 0.05, 20, 'scale'),
      numberInRange(scaleRaw[1], 0.05, 20, 'scale'),
      numberInRange(scaleRaw[2], 0.05, 20, 'scale'),
    ]
    const rotation: Vec3 = [
      finiteNumber(rotationRaw[0], 'rotation'),
      finiteNumber(rotationRaw[1], 'rotation'),
      finiteNumber(rotationRaw[2], 'rotation'),
    ]
    const radius = numberInRange(raw.radius ?? 1, 0.1, 8, 'Radio del aditamento')
    const height = numberInRange(raw.height ?? 4, 0.3, 30, 'Altura del aditamento')
    const pivot: TerminationPivot = {
      id,
      type: 'aditamento',
      stage: 'terminacion',
      shape: raw.shape as TerminationPivot['shape'],
      points: [asVec3(rawPoints[0])],
      radius,
      height,
      branchLength: numberInRange(raw.branchLength ?? 4, 0.5, 20, 'Longitud de ramas'),
      scale,
      rotation,
    }
    if (raw.shape === 'stacked' || raw.shape === 'rectangular') {
      const levels = numberInRange(raw.levels ?? 3, 2, 8, 'Discos')
      if (!Number.isInteger(levels)) throw new Error('El número de discos debe ser entero.')
      const discHeight = numberInRange(raw.discHeight ?? 0.4, 0.15, 3, 'Grosor de discos')
      if (discHeight > height / (levels * 1.5)) {
        throw new Error('Reduce el grosor o la cantidad de discos, o aumenta la altura.')
      }
      if(raw.shape==='stacked')pivot.discRadius = numberInRange(raw.discRadius ?? 1.5, radius + 0.1, 10, 'Radio de discos')
      pivot.levels = levels
      pivot.discHeight = discHeight
    }
    if(raw.shape==='rectangular'){
      pivot.rectWidth=numberInRange(raw.rectWidth??3,.4,20,'Ancho X')
      pivot.rectDepth=numberInRange(raw.rectDepth??1,.2,6,'Grosor Y')
      if(raw.bifurcated!==undefined&&typeof raw.bifurcated!=='boolean')throw new Error('Bifurcación debe ser verdadero o falso.')
      pivot.bifurcated=(raw.bifurcated as boolean)??false
      pivot.branchSeparation=numberInRange(raw.branchSeparation??3,0,20,'Separación Y')
    }
    result.push(pivot)
  }
  return result
}

function voxelInRange(value: unknown, fallback: number, low: number, high: number, label: string): number {
  if (value === undefined || value === null) return fallback
  return numberInRange(value, low, high, label)
}

function requireUnionSurface(unionSurface: UnionSurfaceInfo | null | undefined, unionVoxel: number): UnionSurfaceInfo {
  const info = unionSurface || {}
  const voxel = info.voxelMm
  // A protected surface may be retained when refinement would remove material.
  // This explicit state is ready for detail, without claiming remesh quality.
  // Its persisted report describes provenance only; applyDetail rechecks buffers.
  const restored = info.remeshed === false && info.ready === true && info.restoredValidatedBase === true &&
    info.remeshMethod === 'validated-surface' && info.geometryValidation?.valid === true &&
    info.geometryValidation.complete === true && info.geometryValidation.scope === 'full'
  if (
    info.version !== 1 ||
    (!info.remeshed && !restored) ||
    typeof voxel !== 'number' ||
    !Number.isFinite(voxel) ||
    Math.abs(voxel - unionVoxel) >= 1e-9
  ) {
    throw new Error('Unifica de nuevo para remallar la Estructura antes de colocar terminaciones y generar el detalle.')
  }
  return info
}

function requireClosedStructure(estructura: MeshData): TopologyReport {
  const topo = meshTopology(estructura)
  if (!topo.closed || topo.volume <= VOLUME_MIN) {
    throw new Error('La estructura contiene una pieza abierta. Revisa sus componentes antes de remallar.')
  }
  return topo
}

function attachSurface(mesh: MeshData): { object: THREE.Mesh; dispose: () => void } {
  const geometry = geometryFromMesh(mesh)
  ;(geometry as any).computeBoundsTree({ targetLeafSize: 10 })
  const object = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())
  object.updateMatrixWorld(true)
  return {
    object,
    dispose() {
      ;(geometry as any).disposeBoundsTree?.()
      geometry.dispose()
      ;(object.material as THREE.Material).dispose()
    },
  }
}

function translateGeometryError(err: unknown): Error {
  const raw = err instanceof Error ? err.message : String(err)
  if (/sale de Estructura|sale de Trabajo|No se encontró Estructura/.test(raw)) {
    return new Error('La terminación sale de Estructura. Acerca el trazo o reduce su ancho.')
  }
  if (/cruza un borde o una ventana/.test(raw)) {
    return new Error('La terminación cruza un borde o una ventana. Acerca sus puntos a la estructura.')
  }
  if (/cara exterior/.test(raw)) {
    return new Error('La terminación necesita una cara exterior de Estructura.')
  }
  if (/Prepara Estructura/.test(raw)) {
    return new Error('Prepara Estructura antes de colocar la terminación.')
  }
  if (/concentra la curva/.test(raw)) {
    return new Error('La proyección concentra la curva en un punto. Separa sus puntos.')
  }
  if (err instanceof Error) return err
  return new Error(raw)
}

function detailOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function lineForGeometry(line: FinishLine): Record<string, unknown> {
  return {
    ...line,
    type: 'terminacion',
    profile: 'ramp',
    free: false,
    tipRadius: line.tipRadius,
    elevation: line.elevation,
  }
}

export function buildTerminationRamp(
  line: FinishLine,
  project: ((p: THREE.Vector3, offset?: number) => THREE.Vector3) & { directed?: unknown },
  options: { extraEmbedMm?: number } = {},
): RampBuild {
  let geometry: THREE.BufferGeometry | null = null
  try {
    geometry = tubeGeometry(lineForGeometry(line), project, options)
  } catch (err) {
    throw translateGeometryError(err)
  }
  if (!geometry) throw new Error('Revisa los puntos de la terminación.')
  try {
    const mesh = outwardMesh(weldMesh(meshFromGeometry(geometry)))
    const topo = meshTopology(mesh)
    const meta = (geometry.userData?.termination || {}) as {
      width?: number
      height?: number
      embed?: number
      endRamp?: number
      rings?: number
      flip?: boolean
      effectiveWidthMin?: number
      adaptedSections?: number
    }
    if (topo.vertices < 4 || topo.triangles < 4) {
      throw new Error('Componente produjo una malla vacía. Revisa posición y dimensiones.')
    }
    return {
      grid:{positions:new Float32Array(geometry.attributes.position.array as ArrayLike<number>),rings:meta.rings??0,sides:Number(geometry.userData.termination?.sides),closed:line.closed},
      mesh,
      topology: topo,
      width: meta.width ?? line.width,
      height: meta.height ?? line.height,
      embed: meta.embed ?? EMBED_MM,
      endRamp: meta.endRamp ?? 0,
      rings: meta.rings ?? 0,
      flip: Boolean(meta.flip ?? line.flip),
      effectiveWidthMin: meta.effectiveWidthMin??line.width,
      adaptedSections: meta.adaptedSections??0,
    }
  } finally {
    geometry.dispose()
  }
}

/**
 * Une rampas de terminación (y pivotes de etapa terminación) a Estructura.
 * Sin finishLines ni pivotes: copia indexada de Estructura, mismos vértices.
 */
export async function applyDetail(
  estructura: MeshData,
  finishLinesValue: unknown = [],
  attachmentsValue: unknown = [],
  options: ApplyDetailOptions = {},
): Promise<TerminacionResult> {
  // El campo antiguo se acepta para abrir casos guardados, pero ya no restringe las piezas del diseño.
  if (options.allowSeparatedDetail != null && typeof options.allowSeparatedDetail !== 'boolean') {
    throw new Error('Separadas debe ser verdadero o falso.')
  }
  const unionVoxel = voxelInRange(options.unionVoxel, DEFAULT_UNION_VOXEL, 0.04, 0.5, 'voxel de unión')
  const finalVoxel = voxelInRange(options.finalVoxel, DEFAULT_FINAL_VOXEL, 0.04, 0.3, 'voxel de detalle')
  const unionSurface = requireUnionSurface(options.unionSurface, unionVoxel)

  const source = cloneMesh(estructura)
  const sourceTopo = requireClosedStructure(source)
  // A JSON certificate cannot authorize even a boolean input after restoring a
  // protected base. Validate its actual current surface before either route.
  const restoredSourceValidation = unionSurface.remeshed === false ? validateIntersections(source) : undefined
  if (restoredSourceValidation && (!restoredSourceValidation.valid || !restoredSourceValidation.complete || restoredSourceValidation.scope !== 'full')) {
    throw new Error('La estructura contiene cruces, contactos o caras degeneradas. Se conserva la malla anterior.')
  }
  const finishLines = validateFinishLines(finishLinesValue)
  const attachments = validateTerminationAttachments(attachmentsValue)
  const teeth = (options.toothOperands ?? []).map(cloneMesh)
  if (teeth.length + attachments.length > 100) throw new Error('Se admiten hasta 100 componentes.')
  for (const tooth of teeth) {
    const health = analyzeTopology(tooth), topo = meshTopology(tooth)
    if (!health.closed || health.inconsistentEdges || health.nonManifoldVertices || !topo.closed || topo.connectedComponents !== 1 || topo.volume <= VOLUME_MIN) {
      throw new Error('El diente de terminación debe ser una anatomía cerrada.')
    }
    const validation = validateIntersections(tooth)
    if (!validation.valid || !validation.complete) throw new Error('El diente de terminación contiene cruces o caras inválidas.')
  }
  const warnings: string[] = []
  const boolean = finishLines.length > 0 || attachments.length > 0 || teeth.length > 0

  if (!boolean) {
    // This branch copies the surface without reconstruction, so it must not
    // bypass the geometric check performed on the union/remesh output below.
    const validation = restoredSourceValidation ?? validateIntersections(source)
    if (!validation.valid || !validation.complete) {
      throw new Error('La estructura contiene cruces, contactos o caras degeneradas. Se conserva la malla anterior.')
    }
    return {
      escultura: source,
      ramps: [],
      pivots: [],
      teeth: [],
      metrics: {
        detail: {
          finishLines: 0,
          pivots: 0,
          teeth: 0,
          voxelMm: finalVoxel,
          boolean: false,
          unionBeforeRemesh: true,
          connectedComponents: sourceTopo.connectedComponents,
          allowSeparatedDetail: true,
          inputConnectedComponents: sourceTopo.connectedComponents,
          source: 'estructura',
          remeshBeforeSculpt: false,
          sourceRemeshed: unionSurface.remeshed === true,
          sourceRestoredValidatedBase: unionSurface.remeshed === false,
          unionVoxelMm: unionSurface.voxelMm,
          method: 'SOLID UNION',
          vertices: sourceTopo.vertices,
          triangles: sourceTopo.triangles,
          closed: sourceTopo.closed,
          solver: 'manifold-3d',
          voxelRemesh: false,
          copiedFromStructure: true,
          embedMm: EMBED_MM,
        },
      },
      warnings,
      topology: sourceTopo,
    }
  }

  const attached = attachSurface(source)
  const ramps: MeshData[] = []
  const ribbonGrids:FinishRibbonGrid[]=[]
  const pivots: MeshData[] = []
  try {
    const project = finishSurfaceProjector(attached.object)
    for (const line of finishLines) {
      let ramp: RampBuild
      try {
        ramp = buildTerminationRamp(line, project)
      } catch (err) {
        throw translateGeometryError(err)
      }
      // Self-crossings and overlap with Estructura are volumetric input, not
      // a reason to reject the surface before its single reconstruction.
      ramps.push(ramp.mesh)
      ribbonGrids.push(ramp.grid)
      if(ramp.adaptedSections)warnings.push(`Terminación ${line.id}: ancho solicitado ${line.width.toFixed(2)} mm; adaptado hasta ${ramp.effectiveWidthMin.toFixed(2)} mm en giros o bordes de Estructura.`)
    }
    for (const pivot of attachments) {
      try {
        pivots.push(...buildTerminationPivotOperands(pivot))
      } catch (err) {
        throw new Error(`El pivote de terminación ${pivot.id} no se pudo generar. Detalle: ${detailOf(err)}`)
      }
    }
  } finally {
    attached.dispose()
  }

  // Voxel reconstruction can erase a thin wall while remaining manifold.
  // A valid exact union lets the worker subdivide without moving that wall.
  if (options.preserveSourceSurface) {
    try {
      const exact = await unionIndexed([outwardMesh(source), ...ramps, ...pivots, ...teeth])
      const repairExact = async (mesh: MeshData): Promise<BooleanUnionRepair> => {
        try {
          return { ...repairBooleanSlivers(mesh, { maxDistanceMm: .0001 }), numericalRepair: null }
        } catch (error) {
          if (!(error instanceof Error) || !error.message.includes('no admiten reparación localizada')) throw error
          // Float32 cut facets can be nearly collinear without a short edge to
          // contract. Try the bounded numerical repair before voxel reconstruction
          // can erase a thin plate. Keep the existing contraction limit; kernel
          // reconstruction and local movements retain their own explicit budgets.
          return repairSolidUnion(mesh, source, false, { maxDistanceMm: .0001 })
        }
      }
      let repaired: BooleanUnionRepair | undefined, newCavityRetry = false
      const sourceSigns = shellSigns(source).split(',').map(Number)
      const exactSigns = shellSigns(exact.mesh).split(',').map(Number)
      if (unionSurface.remeshed === false && unionSurface.restoredValidatedBase === true &&
          ramps.length && !pivots.length && !teeth.length && exactSigns[0] > sourceSigns[0] &&
          exactSigns[1] === 0 && exactSigns[2] === sourceSigns[2]) {
        // A preserved curved plate can leave a new closed air pocket between
        // successive buried ramp sections. One 0.01 mm base-only retry adds
        // contact material; it never deletes a shell or changes the upper skin.
        const retrySurface = attachSurface(source)
        try {
          const project = finishSurfaceProjector(retrySurface.object)
          const retryRamps = finishLines.map(line => buildTerminationRamp(line, project, { extraEmbedMm: .01 }).mesh)
          const retryUnion = await unionIndexed([outwardMesh(source), ...retryRamps])
          const candidate = await repairExact(retryUnion.mesh)
          const signs = shellSigns(candidate.mesh).split(',').map(Number)
          if (candidate.validation.valid && candidate.validation.complete && candidate.validation.scope === 'full' &&
              signs[0] === sourceSigns[0] && signs[1] === 0 && signs[2] === sourceSigns[2]) {
            repaired = candidate
            ramps.splice(0, ramps.length, ...retryRamps)
            newCavityRetry = true
          }
        } catch {
          // Keep the original exact path when the bounded contact retry fails.
        } finally { retrySurface.dispose() }
      }
      repaired ??= await repairExact(exact.mesh)
      const validation = repaired.validation
      const topo = meshTopology(repaired.mesh)
      if (validation.valid && validation.complete && closedByIndex(topo) && topo.volume > VOLUME_MIN) {
        return { escultura: repaired.mesh, ramps, pivots, teeth, warnings, topology: topo,
          metrics: { detail: { finishLines: finishLines.length, pivots: attachments.length, teeth: teeth.length,
            boolean: true, inputBooleanPerformed: true, method: 'EXACT UNION', source: 'estructura',
            preservedPalatalSurface: true, geometryValidation: validation, voxelRemesh: false,
            remeshed: false, copiedFromStructure: false, connectedComponents: topo.connectedComponents,
            vertices: topo.vertices, triangles: topo.triangles, closed: topo.closed,
            ...(newCavityRetry ? { newCavityRetry: true, extraEmbedMm: .01 } : {}),
            numericalRepairMaxMm: repaired.maxDisplacementMm,
            numericalRepair: repaired.numericalRepair } } }
      }
    } catch {
      // Overlapping ribbons may still require the existing reconstruction.
      // Final coverage validation rejects any resulting palatal perforation.
    }
    const cells=await unionPositiveFinishCells(outwardMesh(source),ribbonGrids,[...pivots,...teeth])
    const repaired=await repairSolidUnion(cells.mesh,source,false,{maxDistanceMm:.0001})
    let cavityFill
    if(!pivots.length&&!teeth.length&&shellSigns(source).split(',')[0]==='0'){
      const exterior=removeEnclosedNegativeShells(repaired.mesh)
      if(exterior.metrics.shellsRemoved){
        const validation=validateIntersections(exterior.mesh)
        if(!validation.valid||!validation.complete||validation.scope!=='full')throw new Error('El cierre de cavidades de terminación no pasó FULL.')
        repaired.mesh=exterior.mesh;repaired.validation=validation;cavityFill=exterior.metrics
      }
    }
    const topo = meshTopology(repaired.mesh)
    return {escultura:repaired.mesh,ramps,pivots,teeth,warnings,topology:topo,
      metrics:{detail:{finishLines:finishLines.length,pivots:attachments.length,teeth:teeth.length,
        boolean:true,inputBooleanPerformed:true,method:'POSITIVE RIBBON CELL UNION',source:'estructura',
        preservedPalatalSurface:true,geometryValidation:repaired.validation,voxelRemesh:false,
        ribbonCells:cells.metrics,cavityFill,remeshed:false,copiedFromStructure:false,
        connectedComponents:topo.connectedComponents,vertices:topo.vertices,triangles:topo.triangles,closed:topo.closed,
        numericalRepairMaxMm:repaired.maxDisplacementMm,numericalRepair:repaired.numericalRepair}}}
  }
  const joined = await remeshVolumetricUnion([outwardMesh(source), ...ramps, ...pivots, ...teeth], { voxelMm: finalVoxel })
  const resultMesh = joined.mesh
  warnings.push(...joined.warnings)
  const topo = meshTopology(resultMesh)
  if (!closedByIndex(topo) || topo.volume <= VOLUME_MIN) {
    throw new Error('Unión de terminación con estructura no produjo una malla cerrada con volumen; se conserva la malla anterior.')
  }
  if (topo.vertices < 4 || topo.triangles < 4) {
    throw new Error('Escultura produjo una malla vacía. Revisa posición y dimensiones.')
  }

  return {
    escultura: resultMesh,
    ramps,
    pivots,
    teeth,
    metrics: {
      remesh: joined.metrics.remesh,
      detail: {
        finishLines: finishLines.length,
        pivots: attachments.length,
        teeth: teeth.length,
        voxelMm: finalVoxel,
        boolean: false,
        inputBooleanPerformed: false,
        unionBeforeRemesh: true,
        connectedComponents: topo.connectedComponents,
        allowSeparatedDetail: true,
        inputConnectedComponents: sourceTopo.connectedComponents + ramps.reduce((n, mesh) => n + meshTopology(mesh).connectedComponents, 0) + pivots.reduce((n, mesh) => n + meshTopology(mesh).connectedComponents, 0) + teeth.length,
        source: 'estructura',
        remeshBeforeSculpt: true,
        sourceRemeshed: unionSurface.remeshed === true,
        sourceRestoredValidatedBase: unionSurface.remeshed === false,
        unionVoxelMm: unionSurface.voxelMm,
        method: 'VOLUMETRIC UNION',
        vertices: topo.vertices,
        triangles: topo.triangles,
        closed: topo.closed,
        solver: 'manifold-3d',
        voxelRemesh: true,
        copiedFromStructure: false,
        remeshed: true,
        unionReconstruction: null,
        unionRepair: null,
        geometryValidation: joined.metrics.remesh.geometryValidation,
        embedMm: EMBED_MM,
        protectedPalatalSurfaces: unionSurface.protectedPalatalSurfaces ?? 0,
      },
    },
    warnings,
    topology: topo,
  }
}
