// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { projectTorusPatch } from '../../../../../public/torus-dimensions.js'
/**
 * Retenciones, rejillas y torus: acción `components` sobre Trabajo (`alivio`).
 *
 * Módulo autónomo. Sin disco, sin estado global, sin remallado por vóxel.
 * Rejilla y aro: public/app.js::retentionFlatMesh + extrusión Z (lo que se ve es lo que se fabrica).
 * Contorno superior / aros tangentes: public/design-geometry.js::retentionCurveGeometry
 * y public/lower-retention.js. Unión plana de torus: prismas XY + manifold-3d, como
 * engine/flat_retention.py (boolean exacta, sin vóxel).
 */
import * as THREE from 'three'
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh'
import { unionMeshes } from '../../../core/src/geometry/manifold'
import { retentionCurveGeometry, retentionSurfaceGeometry, torusSurfaceGeometry } from '../../../../../public/design-geometry.js'
import { lowerRetentionPlan } from '../../../../../public/lower-retention.js'
import { validateIntersections } from './geometry-validator'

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
export type Vec2 = [number, number]
export type RetentionType = 'torus' | 'retencion' | 'retencion_inferior' | 'retencion_superior'
export type RetentionPattern = 'huecos' | 'hexagonos' | 'aros' | 'cuadrados'
export type TorusLayout = 'surface' | 'flat'

export type RetentionComponent = {
  id: string
  type: RetentionType
  points: Vec3[]
  elevation: number
  thickness: number
  closed?: boolean
  pattern?: RetentionPattern
  rows?: number
  columns?: number
  cellSize?: number
  barWidth?: number
  borderWidth?: number
  rotation?: number
  outerRadius?: number
  innerRadius?: number
  ringScale?: number
  layout?: TorusLayout
  groupId?: string
  fillInner?: boolean
  spacing?: number
  retentionVersion?: number
  length?: number
  width?: number
}

export type RetentionPiece = {
  id: string
  type: RetentionType
  mesh: MeshData
  topology: TopologyReport
  layout: 'surface' | 'flat' | 'open_spline' | 'closed_spline'
  holes: number
  rings: number
  groupId?: string
  fillInner?: boolean
  pattern?: RetentionPattern
  thickness: number
  elevation: number
  holeCenters: Vec2[]
  union?: 'EXACT_XY_BEFORE_PROJECTION' | 'JOIN_TANGENT' | 'EXACT_3D_AFTER_PROJECTION'
}

export type RetencionesResult = {
  pieces: RetentionPiece[]
  metrics: {
    components: Record<string, unknown>
    contourRetentions: Record<string, unknown>[]
    flatRetentions: Record<string, unknown>[]
  }
  warnings: string[]
}

const WELD_INV = 1e5
const VOLUME_MIN = 1e-8
const POINT_EPS = 1e-5
const RETENTION_TYPES = new Set<RetentionType>(['torus', 'retencion', 'retencion_inferior', 'retencion_superior'])
const GROUP_ID = /^[A-Za-z0-9_-]{1,80}$/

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

function integerInRange(value: unknown, low: number, high: number, label: string): number {
  const n = numberInRange(value, low, high, label)
  if (!Number.isInteger(n)) throw new Error(`${label}: introduce un número entero entre ${low} y ${high}.`)
  return n
}

function wrapAngle(value: unknown, label: string): number {
  const n = finiteNumber(value, label)
  return ((((n % 360) + 360) % 360 + 180) % 360) - 180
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

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

function positionKey(positions: ArrayLike<number>, vertex: number, inv = WELD_INV): string {
  const base = vertex * 3
  return `${Math.round(positions[base] * inv)}:${Math.round(positions[base + 1] * inv)}:${Math.round(positions[base + 2] * inv)}`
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
    closed: openEdges === 0 && nonManifoldEdges === 0 && mesh.indices.length >= 12,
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

function weldMesh(mesh: MeshData, inv = WELD_INV): MeshData {
  const remap = new Uint32Array(mesh.positions.length / 3)
  const seen = new Map<string, number>()
  const positions: number[] = []
  for (let v = 0; v < mesh.positions.length / 3; v++) {
    const key = positionKey(mesh.positions, v, inv)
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

function meshFromGeometry(geo: THREE.BufferGeometry, emptyLabel: string): MeshData {
  const pos = geo.getAttribute('position')
  if (!pos) throw new Error(emptyLabel)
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

function planarSplinePoints(points: Vec3[], kind: string, closed: boolean): Vec3[] {
  const clean: Vec3[] = []
  for (const point of points) {
    if (!clean.length || dist3(point, clean[clean.length - 1]) > POINT_EPS) {
      clean.push([point[0], point[1], point[2]])
    }
  }
  if ((closed || kind === 'retencion_superior') && clean.length > 1 && dist3(clean[0], clean[clean.length - 1]) <= POINT_EPS) {
    clean.pop()
  }
  const minimum = closed || kind === 'retencion_superior' ? 3 : 2
  const distinct: Vec3[] = []
  for (const point of clean) {
    if (distinct.every((other) => dist3(point, other) > POINT_EPS)) distinct.push(point)
  }
  if (distinct.length < minimum) {
    throw new Error(`Añade ${minimum === 3 ? 'tres' : 'dos'} puntos a la retención.`)
  }
  return clean
}

function requireBand(outer: number, inner: number): void {
  if (outer - inner < 0.2 - 1e-8) throw new Error('El aro necesita una banda de al menos 0.2 mm.')
}

export function validateRetentionComponent(value: unknown, index = 0): RetentionComponent {
  if (!value || typeof value !== 'object') throw new Error('Componente no válido.')
  const raw = value as Record<string, unknown>
  const type = raw.type
  if (type !== 'torus' && type !== 'retencion' && type !== 'retencion_inferior' && type !== 'retencion_superior') {
    throw new Error(`Tipo de componente desconocido: ${String(type)}.`)
  }
  const rawPoints = raw.points
  const minimum = type === 'retencion_superior' || (type === 'retencion_inferior' && raw.closed) ? 3 : type === 'retencion_inferior' ? 2 : 1
  if (!Array.isArray(rawPoints) || rawPoints.length < minimum || rawPoints.length > 200) {
    throw new Error(`${type}: se requieren entre ${minimum} y 200 puntos.`)
  }
  let points = rawPoints.map(asVec3)
  if (type === 'retencion_inferior' || type === 'retencion_superior') {
    points = planarSplinePoints(points, type, type === 'retencion_superior' || Boolean(raw.closed))
  }
  if ((type === 'torus' || type === 'retencion') && points.length !== 1) {
    throw new Error('El elemento necesita un único punto central.')
  }
  const id = String(raw.id ?? `c${index}`).slice(0, 80)
  const clean: RetentionComponent = {
    id,
    type,
    points: points.map(cloneVec),
    elevation: numberInRange(raw.elevation ?? 0.8, 0, 5, 'Elevación'),
    thickness: numberInRange(raw.thickness ?? 0.8, 0.15, 5, 'Grosor'),
  }
  if (type === 'torus' || type === 'retencion_inferior') {
    const outerDefault = type === 'retencion_inferior' ? 2.4 : 6
    const innerDefault = type === 'retencion_inferior' ? 1.4 : 3.8
    clean.outerRadius = numberInRange(raw.outerRadius ?? outerDefault, 0.5, 20, 'Radio exterior')
    clean.innerRadius = numberInRange(raw.innerRadius ?? innerDefault, 0.1, 19, 'Radio interior')
    requireBand(clean.outerRadius, clean.innerRadius)
    if (type === 'torus') {
      clean.ringScale = numberInRange(raw.ringScale ?? 1, 0.05, 20, 'Escalar')
      const layout = raw.layout ?? 'surface'
      if (layout !== 'surface' && layout !== 'flat') {
        throw new Error('La disposición del torus debe ser plana o adaptada.')
      }
      clean.layout = layout
      if(layout === 'flat'){clean.groupId=String(raw.groupId ?? 'retention-1').slice(0,80);clean.points[0][2]=0;}

    } else {
      clean.closed = Boolean(raw.closed)
      clean.fillInner = Boolean(raw.fillInner)
      clean.ringScale = numberInRange(raw.ringScale ?? 1, 0.25, 4, 'Escalar')
      clean.spacing = numberInRange(raw.spacing ?? 2 * clean.outerRadius, 0.2, 40, 'Separación')
      if((raw.retentionVersion===2||raw.retentionVersion===3)||clean.closed||raw.pattern==='cuadrados'){
        clean.retentionVersion=raw.retentionVersion===3?3:2
        const pattern=raw.pattern??'aros'
        if(pattern!=='aros'&&pattern!=='cuadrados')throw new Error('Selecciona aros o cuadrados redondeados.')
        clean.pattern=pattern
        clean.length=numberInRange(raw.length??2*clean.outerRadius,.6,12,'Largo')
        clean.width=numberInRange(raw.width??2*clean.outerRadius,.6,12,'Ancho')
        clean.borderWidth=numberInRange(raw.borderWidth??.8,0,6,'Borde')
      }
    }
  } else {
    const pattern = raw.pattern ?? 'huecos'
    if (pattern !== 'huecos' && pattern !== 'hexagonos') {
      throw new Error('Selecciona un patrón de huecos o hexágonos.')
    }
    clean.pattern = pattern
    if (type === 'retencion') {
      clean.rows = integerInRange(raw.rows ?? 2, 1, 8, 'Filas')
      clean.columns = integerInRange(raw.columns ?? 3, 1, 8, 'Columnas')
    } else {
      clean.closed = true
      clean.borderWidth = numberInRange(raw.borderWidth ?? 1, 0.2, 5, 'Borde')
    }
    clean.cellSize = numberInRange(raw.cellSize ?? 3.2, 0.8, 12, 'Tamaño del hueco')
    clean.barWidth = numberInRange(raw.barWidth ?? 0.8, 0.3, 3, 'Ancho de barra')
    clean.rotation = wrapAngle(raw.rotation ?? 0, 'Giro en Z')
  }
  return clean
}

export function validateRetentionComponents(value: unknown): RetentionComponent[] {
  if (!Array.isArray(value) || value.length > 100) {
    throw new Error('Añade al menos un componente para construir el diseño.')
  }
  const result: RetentionComponent[] = []
  const ids = new Set<string>()
  const groups = new Map<string, [number, number]>()
  for (let i = 0; i < value.length; i++) {
    const item = value[i]
    if (!item || typeof item !== 'object' || !RETENTION_TYPES.has((item as { type?: RetentionType }).type as RetentionType)) {
      continue
    }
    const clean = validateRetentionComponent(item, i)
    if (ids.has(clean.id)) throw new Error('Los identificadores de componentes deben ser únicos.')
    ids.add(clean.id)
    if (clean.layout === 'flat' && clean.groupId) {
      const dimensions: [number, number] = [clean.thickness, clean.elevation]
      const previous = groups.get(clean.groupId)
      if (previous && (previous[0] !== dimensions[0] || previous[1] !== dimensions[1])) {
        throw new Error('Los torus de un grupo deben compartir grosor y elevación.')
      }
      groups.set(clean.groupId, dimensions)
    }
    result.push(clean)
  }
  return result
}

type FlatPatch = { vertices: Vec2[]; faces: number[][]; centers: Vec2[] }

/** Huella XY soldada. Misma muestreo que public/app.js::retentionFlatMesh. */
export function retentionFlatMesh(component: RetentionComponent): FlatPatch {
  const vertices: Vec2[] = []
  const faces: number[][] = []
  const weld = new Map<string, number>()
  const vertex = (x: number, y: number): number => {
    const key = `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`
    const existing = weld.get(key)
    if (existing !== undefined) return existing
    const id = vertices.length
    vertices.push([x, y])
    weld.set(key, id)
    return id
  }
  const ring = (inner: Vec2[], outer: Vec2[], radial: number, cx = 0, cy = 0): void => {
    const rows: number[][] = []
    const count = inner.length
    for (let k = 0; k <= radial; k++) {
      const t = k / radial
      rows.push(
        inner.map((p, i) => vertex(cx + p[0] + (outer[i][0] - p[0]) * t, cy + p[1] + (outer[i][1] - p[1]) * t)),
      )
    }
    for (let k = 0; k < radial; k++) {
      for (let i = 0; i < count; i++) {
        const j = (i + 1) % count
        const a = rows[k][i]
        const b = rows[k + 1][i]
        const c = rows[k + 1][j]
        const d = rows[k][j]
        faces.push([a, b, c], [a, c, d])
      }
    }
  }
  const centers: Vec2[] = []
  if (component.type === 'torus') {
    const outer = component.outerRadius!
    const innerR = component.innerRadius!
    const count = Math.max(48, Math.ceil((2 * Math.PI * outer) / 0.35 / 4) * 4)
    const inner: Vec2[] = []
    const outerRing: Vec2[] = []
    for (let i = 0; i < count; i++) {
      const a = (2 * Math.PI * i) / count
      inner.push([innerR * Math.cos(a), innerR * Math.sin(a)])
      outerRing.push([outer * Math.cos(a), outer * Math.sin(a)])
    }
    ring(inner, outerRing, Math.max(3, Math.ceil((outer - innerR) / 0.35)))
    centers.push([0, 0])
  } else {
    const r = component.cellSize! / 2
    const cellCenters: Vec2[] = []
    const inner: Vec2[] = []
    const outer: Vec2[] = []
    let radial: number
    const rows = component.rows ?? 1
    const columns = component.columns ?? 1
    if (component.pattern === 'hexagonos') {
      const R = r + component.barWidth! / Math.sqrt(3)
      const sideSegments = Math.max(2, Math.ceil(R / 0.35))
      radial = Math.max(2, Math.ceil((R - r) / 0.35))
      for (let edge = 0; edge < 6; edge++) {
        for (let j = 0; j < sideSegments; j++) {
          const a = (edge * Math.PI) / 3
          const b = ((edge + 1) * Math.PI) / 3
          const t = j / sideSegments
          const x = Math.cos(a) + (Math.cos(b) - Math.cos(a)) * t
          const y = Math.sin(a) + (Math.sin(b) - Math.sin(a)) * t
          inner.push([r * x, r * y])
          outer.push([R * x, R * y])
        }
      }
      for (let col = 0; col < columns; col++) {
        for (let row = 0; row < rows; row++) {
          cellCenters.push([1.5 * R * col, Math.sqrt(3) * R * (row + 0.5 * (col % 2))])
        }
      }
    } else {
      const pitch = component.cellSize! + component.barWidth!
      const half = pitch / 2
      const count = Math.max(48, Math.ceil((2 * Math.PI * half) / 0.35 / 24) * 24)
      radial = Math.max(3, Math.ceil((Math.SQRT2 * half - r) / 0.35))
      for (let i = 0; i < count; i++) {
        const a = (2 * Math.PI * i) / count
        const x = Math.cos(a)
        const y = Math.sin(a)
        const scale = half / Math.max(Math.abs(x), Math.abs(y))
        inner.push([r * x, r * y])
        outer.push([scale * x, scale * y])
      }
      for (let col = 0; col < columns; col++) {
        for (let row = 0; row < rows; row++) cellCenters.push([col * pitch, row * pitch])
      }
    }
    const xs = cellCenters.map((p) => p[0])
    const ys = cellCenters.map((p) => p[1])
    const midX = (Math.min(...xs) + Math.max(...xs)) / 2
    const midY = (Math.min(...ys) + Math.max(...ys)) / 2
    for (const [x, y] of cellCenters) {
      const cx = x - midX
      const cy = y - midY
      ring(inner, outer, radial, cx, cy)
      centers.push([cx, cy])
    }
  }
  const angle = ((component.rotation ?? 0) * Math.PI) / 180
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  const [ox, oy] = component.points[0]
  return {
    vertices: vertices.map(([x, y]) => [ox + x * c - y * s, oy + x * s + y * c]),
    faces,
    centers: centers.map(([x, y]) => [ox + x * c - y * s, oy + x * s + y * c]),
  }
}

function attachSurface(mesh: MeshData): { object: THREE.Mesh; dispose: () => void } {
  const geometry = geometryFromMesh(mesh)
  ;(geometry as any).computeBoundsTree({ targetLeafSize: 10, indirect: true })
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

function projectZFactory(surface: THREE.Mesh, missMessage: string): (x: number, y: number) => number {
  const geometry = surface.geometry
  if (!geometry.boundingBox) geometry.computeBoundingBox()
  const box = geometry.boundingBox!
  const ray = new THREE.Raycaster(
    new THREE.Vector3(0, 0, box.max.z + 1),
    new THREE.Vector3(0, 0, -1),
    0,
    box.max.z - box.min.z + 4,
  )
  ray.firstHitOnly = true
  return (x: number, y: number) => {
    ray.ray.origin.set(x, y, box.max.z + 1)
    const hit = ray.intersectObject(surface, false)[0]
    if (!hit) throw new Error(missMessage)
    return hit.point.z
  }
}

function extrudeProjected(points: Vec2[], triangles: number[][], projectZ: (x: number, y: number) => number, thickness: number, elevation: number, missMessage: string): MeshData {
  try { projectTorusPatch(points, triangles, projectZ) } catch(error) {
    throw new Error(`La retención alcanza una pendiente o salto de superficie. Muévela hacia el reborde. ${error instanceof Error ? error.message : error}`)
  }
  const base: number[] = []
  for (const [x, y] of points) {
    let z: number
    try {
      z = projectZ(x, y) + elevation
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err)
      if (/sale de Trabajo|contorno sale/.test(raw)) throw new Error(missMessage)
      throw err
    }
    if (!Number.isFinite(z)) throw new Error(missMessage)
    base.push(x, y, z)
  }
  const count = points.length
  const vertices = new Float32Array(count * 6)
  vertices.set(base)
  for (let i = 0; i < count; i++) {
    vertices[(count + i) * 3] = base[i * 3]
    vertices[(count + i) * 3 + 1] = base[i * 3 + 1]
    vertices[(count + i) * 3 + 2] = base[i * 3 + 2] + thickness
  }
  const indices: number[] = []
  const edges = new Map<string, { a: number; b: number; count: number }>()
  for (let [a, b, c] of triangles) {
    const pa = points[a]
    const pb = points[b]
    const pc = points[c]
    if ((pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0]) < 0) [b, c] = [c, b]
    indices.push(c, b, a, a + count, b + count, c + count)
    for (const [u, v] of [[a, b], [b, c], [c, a]] as [number, number][]) {
      const key = u < v ? `${u}:${v}` : `${v}:${u}`
      const edge = edges.get(key)
      if (edge) edge.count++
      else edges.set(key, { a: u, b: v, count: 1 })
    }
  }
  for (const edge of edges.values()) {
    if (edge.count !== 1) continue
    const { a, b } = edge
    indices.push(a, b, b + count, a, b + count, a + count)
  }
  return { positions: vertices, indices: new Uint32Array(indices) }
}

function extrudeFlatPatch(patch: FlatPatch, projectZ: (x: number, y: number) => number, thickness: number, elevation: number): MeshData {
  return extrudeProjected(
    patch.vertices,
    patch.faces,
    projectZ,
    thickness,
    elevation,
    'La retención se sale de Trabajo al proyectar en Z. Muévela hacia dentro, reduce su tamaño o gira el patrón.',
  )
}

function spanishFromGeometry(err: unknown): Error {
  const raw = err instanceof Error ? err.message : String(err)
  if (err instanceof Error) return new Error(raw)
  return new Error(raw)
}

function requirePiece(id: string, mesh: MeshData): TopologyReport {
  const welded = mesh
  if (welded.positions.length / 3 < 4 || welded.indices.length / 3 < 4) {
    throw new Error('Componente produjo una malla vacía. Revisa posición y dimensiones.')
  }
  const topo = meshTopology(welded)
  if (!topo.closed || topo.nonManifoldEdges !== 0) {
    throw new Error(`El componente ${id} no está cerrado. Revisa su contorno.`)
  }
  if (topo.volume <= VOLUME_MIN) {
    throw new Error(`El componente ${id} no está cerrado. Revisa su contorno.`)
  }
  return topo
}

async function assertManifold(mesh: MeshData, id: string): Promise<void> {
  try {
    await unionMeshes([mesh])
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err)
    if (/not\s*manifold|notmanifold|2-variedad/i.test(raw)) {
      throw new Error(`El componente ${id} no está cerrado. Revisa su contorno.`)
    }
    throw new Error(`El componente ${id} no está cerrado. Revisa su contorno.`)
  }
}

function finishSolid(mesh: MeshData, weld = true): MeshData {
  const prepared = weld ? weldMesh(mesh) : mesh
  return outwardMesh(prepared)
}

function annulusPrism(component: RetentionComponent): MeshData {
  const patch = retentionFlatMesh(component)
  const n = patch.vertices.length
  const positions = new Float32Array(n * 6)
  for (let i = 0; i < n; i++) {
    const x = patch.vertices[i][0]
    const y = patch.vertices[i][1]
    positions[i * 3] = x
    positions[i * 3 + 1] = y
    positions[i * 3 + 2] = -0.1
    positions[(i + n) * 3] = x
    positions[(i + n) * 3 + 1] = y
    positions[(i + n) * 3 + 2] = 0.1
  }
  const indices: number[] = []
  const edges = new Map<string, { a: number; b: number; count: number }>()
  for (const [a, b, c] of patch.faces) {
    indices.push(c, b, a, a + n, b + n, c + n)
    for (const [u, v] of [[a, b], [b, c], [c, a]] as [number, number][]) {
      const key = edgeKey(u, v)
      const edge = edges.get(key)
      if (edge) edge.count++
      else edges.set(key, { a: u, b: v, count: 1 })
    }
  }
  for (const edge of edges.values()) {
    if (edge.count !== 1) continue
    indices.push(edge.a, edge.b, edge.b + n, edge.a, edge.b + n, edge.a + n)
  }
  return outwardMesh(weldMesh({ positions, indices: new Uint32Array(indices) }))
}

function extractPlanarTop(mesh: MeshData): { patch: MeshData; islands: number; holes: number } {
  const p = mesh.positions
  const keep: number[] = []
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const a = mesh.indices[i]
    const b = mesh.indices[i + 1]
    const c = mesh.indices[i + 2]
    if (p[a * 3 + 2] > 0.02 && p[b * 3 + 2] > 0.02 && p[c * 3 + 2] > 0.02) keep.push(a, b, c)
  }
  if (!keep.length) throw new Error('La unión plana de los torus produjo una superficie vacía.')
  const used = new Map<number, number>()
  const positions: number[] = []
  const indices: number[] = []
  for (let i = 0; i < keep.length; i++) {
    const old = keep[i]
    let id = used.get(old)
    if (id === undefined) {
      id = positions.length / 3
      used.set(old, id)
      positions.push(p[old * 3], p[old * 3 + 1], 0)
    }
    indices.push(id)
  }
  const planar = weldMesh({ positions: new Float32Array(positions), indices: new Uint32Array(indices) }, 1e6)
  const vertexCount = planar.positions.length / 3
  const edgeCounts = new Map<string, number>()
  const vertexBoundary = new Uint8Array(vertexCount)
  let faces = 0
  for (let i = 0; i + 2 < planar.indices.length; i += 3) {
    const a = planar.indices[i]
    const b = planar.indices[i + 1]
    const c = planar.indices[i + 2]
    const abx = planar.positions[b * 3] - planar.positions[a * 3]
    const aby = planar.positions[b * 3 + 1] - planar.positions[a * 3 + 1]
    const acx = planar.positions[c * 3] - planar.positions[a * 3]
    const acy = planar.positions[c * 3 + 1] - planar.positions[a * 3 + 1]
    if (Math.abs(abx * acy - aby * acx) < 1e-14) continue
    faces++
    for (const [u, v] of [[a, b], [b, c], [c, a]] as [number, number][]) {
      const key = edgeKey(u, v)
      edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1)
    }
  }
  for (const [key, count] of edgeCounts) {
    if (count !== 1 && count !== 2) {
      throw new Error('Los torus se tocan en un punto. Solápalos o sepáralos para formar una retención válida.')
    }
    if (count === 1) {
      const [a, b] = key.split(':').map(Number)
      vertexBoundary[a]++
      vertexBoundary[b]++
    }
  }
  for (let v = 0; v < vertexCount; v++) {
    if (vertexBoundary[v] !== 0 && vertexBoundary[v] !== 2) {
      throw new Error('Los torus se tocan en un punto. Solápalos o sepáralos para formar una retención válida.')
    }
  }
  const islands = connectedComponents(planar.indices, vertexCount)
  const holes = islands - (vertexCount - edgeCounts.size + planar.indices.length / 3)
  return { patch: planar, islands, holes: Math.max(0, Math.round(holes)) }
}

function patchToFlat(patch: MeshData): FlatPatch {
  const vertices: Vec2[] = []
  for (let i = 0; i < patch.positions.length; i += 3) vertices.push([patch.positions[i], patch.positions[i + 1]])
  const faces: number[][] = []
  for (let i = 0; i + 2 < patch.indices.length; i += 3) {
    faces.push([patch.indices[i], patch.indices[i + 1], patch.indices[i + 2]])
  }
  return { vertices, faces, centers: [] }
}

function holeCentersFromPlan(plan: { centers?: Vec2[]; rings?: Vec2[] } | null | undefined): Vec2[] {
  if (!plan) return []
  if (Array.isArray(plan.centers) && plan.centers.length) return plan.centers.map((p) => [p[0], p[1]])
  if (Array.isArray(plan.rings) && plan.rings.length) return plan.rings.map((p) => [p[0], p[1]])
  return []
}

async function buildTangentRings(component: RetentionComponent, projectZ: (x: number, y: number) => number): Promise<{
  mesh: MeshData
  holes: number
  rings: number
  holeCenters: Vec2[]
  fillInner: boolean
}> {
  let plan: ReturnType<typeof lowerRetentionPlan>
  try {
    plan = lowerRetentionPlan(component)
  } catch (err) {
    throw spanishFromGeometry(err)
  }
  if (!plan) throw new Error('Añade dos puntos a la retención.')
  if (plan.fillInner) {
    return buildContourSolidFromGeometry(component, projectZ)
  }
  const radial = Math.max(3, Math.ceil((plan.outerRadius - plan.innerRadius) / 0.35))
  const rings: MeshData[] = []
  for (let i = 0; i < plan.rings.length; i++) {
    const [cx, cy] = plan.rings[i]
    const angles = plan.angles[i]
    const around = angles.length
    const points: Vec2[] = []
    const triangles: number[][] = []
    for (let row = 0; row <= radial; row++) {
      const radius = plan.innerRadius + (plan.outerRadius - plan.innerRadius) * (row / radial)
      for (const angle of angles) points.push([cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)])
    }
    for (let row = 0; row < radial; row++) {
      for (let j = 0; j < around; j++) {
        const next = (j + 1) % around
        const a = row * around + j
        const b = (row + 1) * around + j
        const d = row * around + next
        const e = (row + 1) * around + next
        triangles.push([a, b, e], [a, e, d])
      }
    }
    rings.push(
      finishSolid(
        extrudeProjected(points, triangles, projectZ, component.thickness, component.elevation, 'El contorno sale de Trabajo.'),
      ),
    )
  }
  return {
    mesh: mergeMeshes(rings),
    holes: rings.length,
    rings: rings.length,
    holeCenters: plan.rings.map((p: number[]) => [p[0], p[1]] as Vec2),
    fillInner: false,
  }
}

async function buildContourSolidFromGeometry(component: RetentionComponent, projectZ: (x: number, y: number) => number, support?: THREE.Mesh): Promise<{
  mesh: MeshData
  holes: number
  rings: number
  holeCenters: Vec2[]
  fillInner: boolean
  surfaceProjected?: boolean
}> {
  let geometry: THREE.BufferGeometry | null = null
  try {
    geometry = support ? retentionSurfaceGeometry({ ...component, interactive: false }, support, projectZ) : retentionCurveGeometry({ ...component, interactive: false }, projectZ)
  } catch (err) {
    throw spanishFromGeometry(err)
  }
  if (!geometry) {
    throw new Error(component.type === 'retencion_superior' ? 'Añade tres puntos a la retención.' : 'Añade dos puntos a la retención.')
  }
  try {
    const plan = (geometry.userData?.retention ?? null) as {
      closed?: boolean
      fillInner?: boolean
      holes?: Vec2[][]
      rings?: Vec2[]
      centers?: Vec2[]
    } | null
    const mesh = geometry.userData.surfacePieces ? finishSolid(await unionMeshes(geometry.userData.surfacePieces.map((piece: MeshData) => finishSolid(piece)))) : finishSolid(
      meshFromGeometry(geometry, 'Componente produjo una malla vacía. Revisa posición y dimensiones.'),
    )
    const holeCenters = holeCentersFromPlan(plan)
    const holes = plan?.holes?.length ?? holeCenters.length
    const rings = plan?.rings?.length ?? (component.type === 'retencion_inferior' ? holeCenters.length : 0)
    return {
      mesh,
      holes: component.type === 'retencion_inferior' && (component.retentionVersion!==2&&component.retentionVersion!==3) ? rings : holes,
      rings: component.type === 'retencion_inferior' ? rings : 0,
      holeCenters,
      fillInner: Boolean(plan?.fillInner),
      surfaceProjected: Boolean(geometry.userData.surfacePieces),
    }
  } finally {
    geometry.dispose()
  }
}

async function buildContourSolid(component: RetentionComponent, projectZ: (x: number, y: number) => number): Promise<{
  mesh: MeshData
  holes: number
  rings: number
  holeCenters: Vec2[]
  fillInner: boolean
  surfaceProjected?: boolean
}> {
  if (component.type === 'retencion_inferior' && !component.fillInner && (component.retentionVersion!==2&&component.retentionVersion!==3) && !component.closed) return buildTangentRings(component, projectZ)
  return buildContourSolidFromGeometry(component, projectZ)
}

function requireClosedWork(trabajo: MeshData): TopologyReport {
  const topo = meshTopology(trabajo)
  if (!topo.closed || topo.volume <= VOLUME_MIN) {
    throw new Error('Trabajo debe estar cerrado antes de generar componentes.')
  }
  return topo
}

export async function buildFlatTorusGroup(trabajo: MeshData, components: RetentionComponent[], projectZ: (x: number, y: number) => number): Promise<{
  mesh: MeshData
  islands: number
  holes: number
  holeCenters: Vec2[]
  warning: string | null
}> {
  if (!components.length) throw new Error('Añade torus al grupo de retención.')
  const prisms = components.map(annulusPrism)
  let united: MeshData
  try {
    united = outwardMesh(await unionMeshes(prisms))
  } catch {
    throw new Error('Los torus se tocan en un punto. Solápalos o sepáralos para formar una retención válida.')
  }
  const { patch, islands, holes } = extractPlanarTop(united)
  const mesh = finishSolid(extrudeFlatPatch(patchToFlat(patch), projectZ, components[0].thickness, components[0].elevation))
  const topo = meshTopology(mesh)
  if (!topo.closed) {
    throw new Error('No se pudo cerrar la retención plana. Revisa los solapes entre sus torus.')
  }
  await assertManifold(mesh, components[0].id)
  const holeCenters = components.map((c) => [c.points[0][0], c.points[0][1]] as Vec2)
  const warning =
    islands > 1
      ? `La retención ${components[0].groupId ?? components[0].id} contiene ${islands} islas separadas. Solapa sus torus si deben formar una sola pieza.`
      : null
  return { mesh, islands, holes, holeCenters, warning }
}

export async function buildRetentionPiece(
  trabajo: MeshData,
  component: RetentionComponent,
  projectZ?: (x: number, y: number) => number,
): Promise<RetentionPiece> {
  requireClosedWork(trabajo)
  const surface = projectZ && component.type !== 'retencion_inferior' && component.type !== 'torus' ? null : attachSurface(trabajo)
  const ownProject =
    projectZ ??
    projectZFactory(
      surface!.object,
      component.type === 'retencion_superior' || component.type === 'retencion_inferior'
        ? 'El contorno sale de Trabajo.'
        : 'La retención se sale de Trabajo al proyectar en Z. Muévela hacia dentro, reduce su tamaño o gira el patrón.',
    )
  try {
    if (component.type === 'retencion_inferior' || component.type === 'retencion_superior') {
      const built = component.type === 'retencion_inferior' && component.retentionVersion === 3 ? await buildContourSolidFromGeometry(component, ownProject, surface!.object) : await buildContourSolid(component, ownProject)
      const topo = requirePiece(component.id, built.mesh)
      if (component.type === 'retencion_inferior' && !built.fillInner && (component.retentionVersion!==2&&component.retentionVersion!==3) && !component.closed) {
        // Aros tangentes: cáscaras concatenadas, sin soldar el contacto.
      } else {
        await assertManifold(built.mesh, component.id)
      }
      if (component.type === 'retencion_inferior' && component.retentionVersion === 3) {
        const geometry = validateIntersections(built.mesh)
        if (!geometry.complete || !geometry.valid) throw new Error(`La retención ${component.id} presenta cruces o caras degeneradas. Abre el recorrido o ajusta los radios.`)
      }
      return {
        id: component.id,
        type: component.type,
        mesh: built.mesh,
        topology: topo,
        layout: component.type === 'retencion_inferior' && !component.closed ? 'open_spline' : 'closed_spline',
        holes: built.holes,
        rings: built.rings,
        fillInner: built.fillInner,
        pattern: component.pattern,
        thickness: component.thickness,
        elevation: component.elevation,
        holeCenters: built.holeCenters,
        union: built.surfaceProjected ? 'EXACT_3D_AFTER_PROJECTION' : component.type === 'retencion_inferior' && (component.retentionVersion===2||component.retentionVersion===3) ? 'EXACT_XY_BEFORE_PROJECTION' : component.type === 'retencion_inferior' && !built.fillInner ? 'JOIN_TANGENT' : undefined,
      }
    }
    if (component.type === 'torus' && component.layout !== 'flat') {
      const geometry = torusSurfaceGeometry(component, surface!.object, ownProject)
      if (geometry) {
        try {
          const mesh = finishSolid(meshFromGeometry(geometry, 'El torus no produjo geometría.'))
          const topology = requirePiece(component.id, mesh)
          await assertManifold(mesh, component.id)
          const checked = validateIntersections(mesh)
          if (!checked.complete || !checked.valid) throw new Error('El torus presenta cruces o caras degeneradas. Ajusta su posición o tamaño.')
          return { id: component.id, type: component.type, mesh, topology, layout: 'surface',
            holes: 1, rings: 1, pattern: component.pattern, thickness: component.thickness,
            elevation: component.elevation, holeCenters: [[component.points[0][0], component.points[0][1]]] }
        } finally { geometry.dispose() }
      }
    }
    const patch = retentionFlatMesh(component)
    if(component.type==='torus') projectTorusPatch(patch.vertices,patch.faces,ownProject)
    const mesh = finishSolid(extrudeFlatPatch(patch, ownProject, component.thickness, component.elevation))
    const topo = requirePiece(component.id, mesh)
    await assertManifold(mesh, component.id)
    return {
      id: component.id,
      type: component.type,
      mesh,
      topology: topo,
      layout: component.layout === 'flat' ? 'flat' : 'surface',
      holes: patch.centers.length,
      rings: component.type === 'torus' ? 1 : 0,
      groupId: component.groupId,
      pattern: component.pattern,
      thickness: component.thickness,
      elevation: component.elevation,
      holeCenters: patch.centers,
    }
  } finally {
    surface?.dispose()
  }
}

export async function buildRetenciones(trabajo: MeshData, components: unknown[]): Promise<RetencionesResult> {
  requireClosedWork(trabajo)
  const definitions = validateRetentionComponents(components)
  if (!definitions.length) throw new Error('Añade al menos un componente para construir el diseño.')
  const surface = attachSurface(trabajo)
  const projectZ = projectZFactory(
    surface.object,
    'La retención se sale de Trabajo al proyectar en Z. Muévela hacia dentro, reduce su tamaño o gira el patrón.',
  )
  const contourProjectZ = projectZFactory(surface.object, 'El contorno sale de Trabajo.')
  const pieces: RetentionPiece[] = []
  const warnings: string[] = []
  const contourRetentions: Record<string, unknown>[] = []
  const flatRetentions: Record<string, unknown>[] = []
  const builtGroups = new Set<string>()
  try {
    for (const definition of definitions) {
      if (definition.type === 'torus' && definition.layout === 'flat') {
        const groupId = definition.groupId ?? 'retention-1'
        if (builtGroups.has(groupId)) continue
        builtGroups.add(groupId)
        const group = definitions.filter((item) => item.type === 'torus' && item.layout === 'flat' && (item.groupId ?? 'retention-1') === groupId)
        const built = await buildFlatTorusGroup(trabajo, group, projectZ)
        const topo = requirePiece(definition.id, built.mesh)
        pieces.push({
          id: definition.id,
          type: 'torus',
          mesh: built.mesh,
          topology: topo,
          layout: 'flat',
          holes: built.holes,
          rings: group.length,
          groupId,
          thickness: definition.thickness,
          elevation: definition.elevation,
          holeCenters: built.holeCenters,
          union: 'EXACT_XY_BEFORE_PROJECTION',
        })
        if (built.warning) warnings.push(built.warning)
        flatRetentions.push({
          groupId,
          rings: group.length,
          islands: built.islands,
          holes: built.holes,
          union: 'EXACT_XY_BEFORE_PROJECTION',
          remesh: false,
          thicknessZ: definition.thickness,
          elevationZ: definition.elevation,
        })
        continue
      }
      const piece = await buildRetentionPiece(
        trabajo,
        definition,
        definition.type === 'retencion_inferior' || definition.type === 'retencion_superior' ? contourProjectZ : projectZ,
      )
      pieces.push(piece)
      if (definition.type === 'retencion_inferior' || definition.type === 'retencion_superior') {
        contourRetentions.push({
          id: definition.id,
          holes: piece.holes,
          tangent: definition.type === 'retencion_inferior' && (definition.retentionVersion!==2&&definition.retentionVersion!==3),
          innerBorder: Boolean(piece.fillInner),
          borderWidth: definition.borderWidth,
          remesh: false,
        })
      }
    }
  } finally {
    surface.dispose()
  }
  return {
    pieces,
    metrics: {
      components: {
        count: definitions.length,
        pieces: pieces.length,
        flatRetentionGroups: builtGroups.size,
        surface: 'alivio',
        millimetres: true,
        remesh: false,
        solver: 'manifold-3d',
      },
      contourRetentions,
      flatRetentions,
    },
    warnings,
  }
}

export function mergeRetentionPieces(pieces: RetentionPiece[]): MeshData {
  if (!pieces.length) throw new Error('Añade al menos un componente para construir el diseño.')
  return mergeMeshes(pieces.map((piece) => piece.mesh))
}
