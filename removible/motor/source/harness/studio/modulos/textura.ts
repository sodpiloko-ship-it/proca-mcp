// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/**
 * Textura final: corrugado de `escultura` → capa `textura`.
 *
 * Módulo autónomo. Sin disco, sin estado global, sin remallado por vóxel.
 * Ondas y máscara: engine/final_texture.py + engine/corrugation.py.
 * Muestreo de la máscara: public/corrugation.js (lo que se ve es lo que se fabrica).
 * Relieve solo en +Z sobre la piel exterior visible; la cara de asiento no se mueve.
 */
import * as THREE from 'three'
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh'
import { unionMeshes } from '../../../core/src/geometry/manifold'
import { sampleCorrugationMask, validateCorrugationMask } from '../../../../../public/corrugation.js'
import defaultMaskJson from '../../../../../public/assets/corrugation-mask.json'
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

export type CorrugationMask = {
  width: 128
  height: 128
  values: number[]
  name: string
}

export type TextureSettings = {
  corrugation: 'none' | 'waves' | 'mask'
  corrugationDepth: number
  corrugationPitch: number
  corrugationScale: number
  corrugationAngle: number
  corrugationEdge: number
  scope: 'palatino' | 'estructura'
  corrugationMask?: CorrugationMask
}

export type TextureComponent = {
  type?: string
  points?: unknown
}

export type TexturaResult = {
  escultura: MeshData
  textura: MeshData
  metrics: { texture: Record<string, unknown> }
  warnings: string[]
  topology: TopologyReport
}

type Vec2 = [number, number]
type Vec3 = [number, number, number]

const WELD_INV = 1e5
const VOLUME_MIN = 1e-8
const MASK_SIZE = 128
const DEFAULT_MASK = validateCorrugationMask(defaultMaskJson) as CorrugationMask

function finiteNumber(value: unknown, label: string): number {
  if (typeof value === 'boolean' || typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label}: introduce un número entre los límites del contrato.`)
  }
  return value
}

function numberInRange(value: unknown, low: number, high: number, label: string): number {
  if (typeof value === 'boolean' || typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high) {
    throw new Error(`${label}: introduce un número entre ${low} y ${high}.`)
  }
  return value
}

function cloneMesh(mesh: MeshData): MeshData {
  return { positions: new Float32Array(mesh.positions), indices: new Uint32Array(mesh.indices) }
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
    // Closure follows indexed incidence. Two distinct valid vertices can fall
    // in the same 0.00001 mm diagnostic bucket after an exact solid union.
    // Coincidence/contact is checked geometrically, never by rounding positions.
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

function outwardMesh(mesh: MeshData): MeshData {
  if (signedVolume(mesh) >= 0) return mesh
  const indices = new Uint32Array(mesh.indices)
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const b = indices[i + 1]
    indices[i + 1] = indices[i + 2]
    indices[i + 2] = b
  }
  return { positions: mesh.positions, indices }
}

function uniqueEdges(indices: Uint32Array): Uint32Array {
  const seen = new Set<string>()
  const pairs: number[] = []
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i]
    const b = indices[i + 1]
    const c = indices[i + 2]
    for (const [u, v] of [[a, b], [b, c], [c, a]] as [number, number][]) {
      const key = edgeKey(u, v)
      if (seen.has(key)) continue
      seen.add(key)
      pairs.push(u, v)
    }
  }
  return new Uint32Array(pairs)
}

function vertexNormals(positions: Float64Array, indices: Uint32Array): Float64Array {
  const count = positions.length / 3
  const normals = new Float64Array(count * 3)
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i] * 3
    const b = indices[i + 1] * 3
    const c = indices[i + 2] * 3
    const ux = positions[b] - positions[a]
    const uy = positions[b + 1] - positions[a + 1]
    const uz = positions[b + 2] - positions[a + 2]
    const vx = positions[c] - positions[a]
    const vy = positions[c + 1] - positions[a + 1]
    const vz = positions[c + 2] - positions[a + 2]
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    normals[a] += nx
    normals[a + 1] += ny
    normals[a + 2] += nz
    normals[b] += nx
    normals[b + 1] += ny
    normals[b + 2] += nz
    normals[c] += nx
    normals[c + 1] += ny
    normals[c + 2] += nz
  }
  for (let v = 0; v < count; v++) {
    const o = v * 3
    const len = Math.hypot(normals[o], normals[o + 1], normals[o + 2])
    if (len < 1e-12) continue
    normals[o] /= len
    normals[o + 1] /= len
    normals[o + 2] /= len
  }
  return normals
}

function smooth01(value: number): number {
  const t = value < 0 ? 0 : value > 1 ? 1 : value
  return t * t * (3 - 2 * t)
}

function dist3(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  return Math.hypot(ax - bx, ay - by, az - bz)
}

function asVec3(value: unknown, label: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new Error(`Cada punto requiere tres coordenadas.`)
  }
  const x = finiteNumber(value[0], label)
  const y = finiteNumber(value[1], label)
  const z = finiteNumber(value[2], label)
  if (Math.abs(x) > 10000 || Math.abs(y) > 10000 || Math.abs(z) > 10000) {
    throw new Error('Coordenada: introduce un número entre -10000 y 10000.')
  }
  return [x, y, z]
}

function validateMask(value: unknown): CorrugationMask {
  if (!value || typeof value !== 'object') throw new Error('Máscara de corrugado no válida.')
  const mask = value as Record<string, unknown>
  if (mask.width !== MASK_SIZE || mask.height !== MASK_SIZE) {
    throw new Error('La máscara de corrugado debe medir 128 × 128 píxeles.')
  }
  const values = mask.values
  if (!Array.isArray(values) || values.length !== MASK_SIZE * MASK_SIZE) {
    throw new Error('La máscara de corrugado debe contener 16384 niveles de gris.')
  }
  for (const gray of values) {
    if (typeof gray !== 'number' || !Number.isInteger(gray) || gray < 0 || gray > 255) {
      throw new Error('Los niveles de la máscara deben ser enteros entre 0 y 255.')
    }
  }
  const name = mask.name ?? 'Máscara'
  if (typeof name !== 'string' || name.length > 60) {
    throw new Error('El nombre de la máscara admite hasta 60 caracteres.')
  }
  return { width: MASK_SIZE, height: MASK_SIZE, values: values as number[], name }
}

export function corrugationSpacing(config: TextureSettings): number {
  if (config.corrugation === 'mask') return Math.min(0.2, config.corrugationScale / 64)
  if (config.corrugation === 'waves') return Math.min(0.3, config.corrugationPitch / 6)
  return 0.3
}

export function validateTextureSettings(value: unknown): TextureSettings {
  if (value == null) value = {}
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Configuración de textura no válida.')
  }
  const definition = value as Record<string, unknown>
  const mode = definition.corrugation ?? 'none'
  if (mode !== 'none' && mode !== 'waves' && mode !== 'mask') {
    throw new Error('Textura de corrugado desconocida.')
  }
  const scope = definition.scope ?? 'palatino'
  if (scope !== 'palatino' && scope !== 'estructura') {
    throw new Error('El alcance de la textura debe ser Palatino o Estructura.')
  }
  const clean: TextureSettings = {
    corrugation: mode,
    corrugationDepth: numberInRange(definition.corrugationDepth ?? 0.12, 0, 0.6, 'Relieve de corrugado'),
    corrugationPitch: numberInRange(definition.corrugationPitch ?? 1.5, 0.5, 10, 'Paso de corrugado'),
    corrugationScale: numberInRange(definition.corrugationScale ?? 8, 2, 30, 'Escala de máscara'),
    corrugationAngle: numberInRange(definition.corrugationAngle ?? 0, -180, 180, 'Giro de máscara'),
    corrugationEdge: numberInRange(definition.corrugationEdge ?? 0.8, 0.2, 10, 'Borde sin textura'),
    scope,
  }
  if (definition.corrugationMask != null) clean.corrugationMask = validateMask(definition.corrugationMask)
  return clean
}

function catmullRomClosed(points: Vec3[], spacing: number): Vec3[] {
  const result: Vec3[] = []
  const n = points.length
  for (let i = 0; i < n; i++) {
    const a = points[(i - 1 + n) % n]
    const b = points[i]
    const c = points[(i + 1) % n]
    const d = points[(i + 2) % n]
    const len = (p: Vec3, q: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
    let dt0 = Math.sqrt(len(b, a))
    let dt1 = Math.sqrt(len(c, b))
    let dt2 = Math.sqrt(len(d, c))
    if (dt1 < 1e-4) dt1 = 1
    if (dt0 < 1e-4) dt0 = dt1
    if (dt2 < 1e-4) dt2 = dt1
    const first: Vec3 = [
      ((b[0] - a[0]) / dt0 - (c[0] - a[0]) / (dt0 + dt1) + (c[0] - b[0]) / dt1) * dt1,
      ((b[1] - a[1]) / dt0 - (c[1] - a[1]) / (dt0 + dt1) + (c[1] - b[1]) / dt1) * dt1,
      ((b[2] - a[2]) / dt0 - (c[2] - a[2]) / (dt0 + dt1) + (c[2] - b[2]) / dt1) * dt1,
    ]
    const last: Vec3 = [
      ((c[0] - b[0]) / dt1 - (d[0] - b[0]) / (dt1 + dt2) + (d[0] - c[0]) / dt2) * dt1,
      ((c[1] - b[1]) / dt1 - (d[1] - b[1]) / (dt1 + dt2) + (d[1] - c[1]) / dt2) * dt1,
      ((c[2] - b[2]) / dt1 - (d[2] - b[2]) / (dt1 + dt2) + (d[2] - c[2]) / dt2) * dt1,
    ]
    const steps = Math.max(2, Math.ceil(len(c, b) / spacing))
    for (let step = 0; step < steps; step++) {
      const t = step / steps
      const t2 = t * t
      const t3 = t2 * t
      result.push([
        b[0] + first[0] * t + (-3 * b[0] + 3 * c[0] - 2 * first[0] - last[0]) * t2 + (2 * b[0] - 2 * c[0] + first[0] + last[0]) * t3,
        b[1] + first[1] * t + (-3 * b[1] + 3 * c[1] - 2 * first[1] - last[1]) * t2 + (2 * b[1] - 2 * c[1] + first[1] + last[1]) * t3,
        b[2] + first[2] * t + (-3 * b[2] + 3 * c[2] - 2 * first[2] - last[2]) * t2 + (2 * b[2] - 2 * c[2] + first[2] + last[2]) * t3,
      ])
    }
  }
  return result
}

function palatalContours(components: TextureComponent[]): Vec2[][] {
  const contours: Vec2[][] = []
  for (const definition of components) {
    if (definition?.type !== 'placa') continue
    const raw = Array.isArray(definition.points) ? definition.points : []
    const points: Vec3[] = []
    for (const point of raw) points.push(asVec3(point, 'contorno del palatino'))
    if (points.length > 2) {
      const first = points[0]
      const last = points[points.length - 1]
      if (dist3(first[0], first[1], first[2], last[0], last[1], last[2]) < 1e-5) points.pop()
    }
    if (points.length < 3) {
      throw new Error('El palatino necesita un contorno cerrado para delimitar la máscara.')
    }
    const spline = catmullRomClosed(points, 0.2)
    contours.push(spline.map((p) => [p[0], p[1]]))
  }
  if (!contours.length) {
    throw new Error('No hay un contorno palatino para la máscara. Selecciona Estructura o crea un palatino.')
  }
  return contours
}

function polygonRegion(coords: Float64Array, count: number, polygon: Vec2[]): { inside: Uint8Array; distances: Float64Array } {
  const inside = new Uint8Array(count)
  const distances = new Float64Array(count)
  distances.fill(Infinity)
  const n = polygon.length
  for (let i = 0; i < n; i++) {
    const a = polygon[i]
    const b = polygon[(i + 1) % n]
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const length2 = dx * dx + dy * dy
    if (length2 <= 1e-14) continue
    for (let v = 0; v < count; v++) {
      const x = coords[v * 3]
      const y = coords[v * 3 + 1]
      let t = ((x - a[0]) * dx + (y - a[1]) * dy) / length2
      if (t < 0) t = 0
      else if (t > 1) t = 1
      const dist = Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy)
      if (dist < distances[v]) distances[v] = dist
      if (Math.abs(dy) > 1e-14) {
        const aAbove = a[1] > y
        const bAbove = b[1] > y
        if (aAbove !== bAbove && x < a[0] + ((y - a[1]) * dx) / dy) inside[v] ^= 1
      }
    }
  }
  for (let v = 0; v < count; v++) if (distances[v] < 1e-7) inside[v] = 1
  return { inside, distances }
}

function contourBounds(polygon: Vec2[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const [x, y] of polygon) {
    minX = Math.min(minX, x); minY = Math.min(minY, y)
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y)
  }
  return { minX, minY, maxX, maxY }
}

function regionOf(coords: Float64Array, count: number, contours: Vec2[][]): { inside: Uint8Array; distances: Float64Array } {
  const inside = new Uint8Array(count)
  const distances = new Float64Array(count)
  for (const polygon of contours) {
    const { minX, minY, maxX, maxY } = contourBounds(polygon)
    const selected: number[] = []
    for (let v = 0; v < count; v++) {
      const x = coords[v * 3]
      const y = coords[v * 3 + 1]
      if (x >= minX - 1e-7 && x <= maxX + 1e-7 && y >= minY - 1e-7 && y <= maxY + 1e-7) selected.push(v)
    }
    if (!selected.length) continue
    const packed = new Float64Array(selected.length * 3)
    for (let i = 0; i < selected.length; i++) {
      const s = selected[i] * 3
      packed[i * 3] = coords[s]
      packed[i * 3 + 1] = coords[s + 1]
      packed[i * 3 + 2] = coords[s + 2]
    }
    const local = polygonRegion(packed, selected.length, polygon)
    for (let i = 0; i < selected.length; i++) {
      if (!local.inside[i]) continue
      const v = selected[i]
      inside[v] = 1
      if (local.distances[i] > distances[v]) distances[v] = local.distances[i]
    }
  }
  return { inside, distances }
}

function edgeDistances(coords: Float64Array, edges: Uint32Array, selected: Uint8Array, indices: number[]): Float64Array {
  const border: number[] = []
  const seen = new Set<number>()
  for (let i = 0; i + 1 < edges.length; i += 2) {
    const a = edges[i]
    const b = edges[i + 1]
    if (!selected[a] === !selected[b]) continue
    const keep = selected[a] ? a : b
    if (seen.has(keep)) continue
    seen.add(keep)
    border.push(keep)
  }
  const out = new Float64Array(indices.length)
  if (!border.length) {
    out.fill(Infinity)
    return out
  }
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i] * 3
    let best = Infinity
    for (const b of border) {
      const o = b * 3
      const d = dist3(coords[v], coords[v + 1], coords[v + 2], coords[o], coords[o + 1], coords[o + 2])
      if (d < best) best = d
    }
    out[i] = best
  }
  return out
}

type DownRay = {
  hitZ: (x: number, y: number) => number | null
  dispose: () => void
}

function buildDownRay(positions: Float64Array, indices: Uint32Array): DownRay {
  const pos = new Float32Array(positions.length)
  for (let i = 0; i < positions.length; i++) pos[i] = positions[i]
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(indices), 1))
  geometry.computeBoundingBox()
  ;(geometry as any).computeBoundsTree({ targetLeafSize: 10 })
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  mesh.updateMatrixWorld(true)
  const box = geometry.boundingBox
  const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, 0, -1), 0, 1)
  ray.firstHitOnly = true
  return {
    hitZ(x: number, y: number): number | null {
      if (!box) return null
      ray.ray.origin.set(x, y, box.max.z + 1)
      ray.far = box.max.z - box.min.z + 2
      const hit = ray.intersectObject(mesh, false)[0]
      return hit ? hit.point.z : null
    },
    dispose() {
      ;(geometry as any).disposeBoundsTree?.()
      geometry.dispose()
      ;(mesh.material as THREE.Material).dispose()
    },
  }
}

type SamplingInfo = {
  addedVertices: number
  requestedEdgeMm: number
  edgeLimitMm: number
  budgetLimited: boolean
}

type RefineState = { coords: Float64Array; faces: Uint32Array }

function triangleLongestEdge(coords: Float64Array, a: number, b: number, c: number): number {
  const ao = a * 3
  const bo = b * 3
  const co = c * 3
  return Math.max(
    dist3(coords[ao], coords[ao + 1], coords[ao + 2], coords[bo], coords[bo + 1], coords[bo + 2]),
    dist3(coords[bo], coords[bo + 1], coords[bo + 2], coords[co], coords[co + 1], coords[co + 2]),
    dist3(coords[co], coords[co + 1], coords[co + 2], coords[ao], coords[ao + 1], coords[ao + 2]),
  )
}

function faceUpward(coords: Float64Array, a: number, b: number, c: number): { selected: boolean; area2: number; cx: number; cy: number; cz: number } {
  const ao = a * 3
  const bo = b * 3
  const co = c * 3
  const ux = coords[bo] - coords[ao]
  const uy = coords[bo + 1] - coords[ao + 1]
  const uz = coords[bo + 2] - coords[ao + 2]
  const vx = coords[co] - coords[ao]
  const vy = coords[co + 1] - coords[ao + 1]
  const vz = coords[co + 2] - coords[ao + 2]
  const nx = uy * vz - uz * vy
  const ny = uz * vx - ux * vz
  const nz = ux * vy - uy * vx
  const length = Math.hypot(nx, ny, nz)
  return {
    selected: nz > 0.05 * length,
    area2: length,
    cx: (coords[ao] + coords[bo] + coords[co]) / 3,
    cy: (coords[ao + 1] + coords[bo + 1] + coords[co + 1]) / 3,
    cz: (coords[ao + 2] + coords[bo + 2] + coords[co + 2]) / 3,
  }
}

function faceOverlapsContours(coords: Float64Array, a: number, b: number, c: number, boxes: ReturnType<typeof contourBounds>[]): boolean {
  const lowerX = Math.min(coords[a * 3], coords[b * 3], coords[c * 3])
  const lowerY = Math.min(coords[a * 3 + 1], coords[b * 3 + 1], coords[c * 3 + 1])
  const upperX = Math.max(coords[a * 3], coords[b * 3], coords[c * 3])
  const upperY = Math.max(coords[a * 3 + 1], coords[b * 3 + 1], coords[c * 3 + 1])
  for (const { minX, minY, maxX, maxY } of boxes) {
    if (upperX >= minX && lowerX <= maxX && upperY >= minY && lowerY <= maxY) return true
  }
  return false
}

function splitOnce(coords: Float64Array, faces: Uint32Array, selected: Uint8Array, limit: number, originalCount: number, budget: number): { coords: Float64Array; faces: Uint32Array; selected: Uint8Array; split: boolean; budgetHit: boolean } {
  const faceCount = faces.length / 3
  const limit2 = (limit + 1e-6) * (limit + 1e-6)
  const splitKeys = new Map<string, number>()
  let anySplit = false
  for (let f = 0; f < faceCount; f++) {
    if (!selected[f]) continue
    const a = faces[f * 3]
    const b = faces[f * 3 + 1]
    const c = faces[f * 3 + 2]
    for (const [u, v] of [[a, b], [b, c], [c, a]] as [number, number][]) {
      const uo = u * 3
      const vo = v * 3
      const dx = coords[vo] - coords[uo]
      const dy = coords[vo + 1] - coords[uo + 1]
      const dz = coords[vo + 2] - coords[uo + 2]
      if (dx * dx + dy * dy + dz * dz <= limit2) continue
      anySplit = true
      const lo = u < v ? u : v
      const hi = u < v ? v : u
      const key = `${lo}:${hi}`
      if (!splitKeys.has(key)) splitKeys.set(key, splitKeys.size)
    }
  }
  if (!anySplit) return { coords, faces, selected, split: false, budgetHit: false }
  if (coords.length / 3 + splitKeys.size > originalCount + budget) {
    return { coords, faces, selected, split: true, budgetHit: true }
  }
  const midIndex = new Map<string, number>()
  const grown = new Float64Array(coords.length + splitKeys.size * 3)
  grown.set(coords)
  let next = coords.length / 3
  for (const key of splitKeys.keys()) {
    const [lo, hi] = key.split(':').map(Number)
    const ao = lo * 3
    const bo = hi * 3
    const o = next * 3
    grown[o] = (coords[ao] + coords[bo]) * 0.5
    grown[o + 1] = (coords[ao + 1] + coords[bo + 1]) * 0.5
    grown[o + 2] = (coords[ao + 2] + coords[bo + 2]) * 0.5
    midIndex.set(key, next)
    next++
  }
  const refined: number[] = []
  const flags: number[] = []
  const midOf = (u: number, v: number): number => midIndex.get(u < v ? `${u}:${v}` : `${v}:${u}`) ?? -1
  for (let f = 0; f < faceCount; f++) {
    const a = faces[f * 3]
    const b = faces[f * 3 + 1]
    const c = faces[f * 3 + 2]
    const mab = midOf(a, b)
    const mbc = midOf(b, c)
    const mca = midOf(c, a)
    const mids = [mab, mbc, mca]
    let count = 0
    if (mab >= 0) count++
    if (mbc >= 0) count++
    if (mca >= 0) count++
    const push = (i: number, j: number, k: number) => {
      refined.push(i, j, k)
      flags.push(selected[f])
    }
    if (count === 0) {
      push(a, b, c)
      continue
    }
    if (count === 3) {
      push(a, mab, mca)
      push(mab, b, mbc)
      push(mca, mbc, c)
      push(mab, mbc, mca)
      continue
    }
    const verts = [a, b, c]
    for (let k = 0; k < 3; k++) {
      const m = mids[k]
      const n = mids[(k + 1) % 3]
      if (count === 1 && m >= 0) {
        const va = verts[k]
        const vb = verts[(k + 1) % 3]
        const vc = verts[(k + 2) % 3]
        push(va, m, vc)
        push(m, vb, vc)
      } else if (count === 2 && m >= 0 && n >= 0) {
        const va = verts[k]
        const vb = verts[(k + 1) % 3]
        const vc = verts[(k + 2) % 3]
        push(vb, n, m)
        push(va, m, vc)
        push(m, n, vc)
      }
    }
  }
  return {
    coords: grown,
    faces: new Uint32Array(refined),
    selected: Uint8Array.from(flags),
    split: true,
    budgetHit: false,
  }
}

function refineOuterSurface(
  coords: Float64Array,
  faces: Uint32Array,
  ray: DownRay,
  contours: Vec2[][] | null,
  config: TextureSettings,
): { mesh: RefineState; sampling: SamplingInfo } {
  const faceCount = faces.length / 3
  const boxes = contours?.map(contourBounds)
  const selected = new Uint8Array(faceCount)
  const requestedLimit = corrugationSpacing(config) * 2.5
  let anyLong = false
  for (let f = 0; f < faceCount; f++) {
    const a = faces[f * 3]
    const b = faces[f * 3 + 1]
    const c = faces[f * 3 + 2]
    const info = faceUpward(coords, a, b, c)
    if (!info.selected) continue
    if (boxes && !faceOverlapsContours(coords, a, b, c, boxes)) continue
    selected[f] = 1
    if (triangleLongestEdge(coords, a, b, c) > requestedLimit + 1e-6) anyLong = true
  }
  if (!anyLong) {
    return {
      mesh: { coords, faces },
      sampling: { addedVertices: 0, requestedEdgeMm: requestedLimit, edgeLimitMm: requestedLimit, budgetLimited: false },
    }
  }
  let absMax = 0
  for (let i = 0; i < coords.length; i++) {
    const v = Math.abs(coords[i])
    if (v > absMax) absMax = v
  }
  const tolerance = Math.max(1e-4, absMax * 2e-6)
  let area = 0
  for (let f = 0; f < faceCount; f++) {
    if (!selected[f]) continue
    const a = faces[f * 3]
    const b = faces[f * 3 + 1]
    const c = faces[f * 3 + 2]
    const info = faceUpward(coords, a, b, c)
    const hit = ray.hitZ(info.cx, info.cy)
    if (hit == null || Math.abs(hit - info.cz) > tolerance) {
      selected[f] = 0
      continue
    }
    area += info.area2 * 0.5
  }
  const originalCount = coords.length / 3
  const addedBudget = Math.max(65536, Math.min(500000, 750000 - originalCount))
  let limit = Math.max(requestedLimit, Math.sqrt((4 * area) / addedBudget))
  const baselineCoords = coords
  const baselineFaces = faces
  const baselineSelected = selected
  let currentCoords = coords
  let currentFaces = faces
  let currentSelected = selected
  let pendingSplit = false
  for (let attempt = 0; attempt < 6; attempt++) {
    currentCoords = baselineCoords
    currentFaces = baselineFaces
    currentSelected = new Uint8Array(baselineSelected)
    pendingSplit = false
    let finished = false
    for (let step = 0; step < 16; step++) {
      const next = splitOnce(currentCoords, currentFaces, currentSelected, limit, originalCount, addedBudget)
      if (!next.split) {
        currentCoords = next.coords
        currentFaces = next.faces
        currentSelected = next.selected
        finished = true
        pendingSplit = false
        break
      }
      if (next.budgetHit) {
        pendingSplit = true
        break
      }
      currentCoords = next.coords
      currentFaces = next.faces
      currentSelected = next.selected
      pendingSplit = true
    }
    if (!finished && !pendingSplit) {
      throw new Error('No se pudo preparar la superficie exterior para la textura.')
    }
    if (!pendingSplit) break
    limit *= 1.5
  }
  if (pendingSplit) {
    throw new Error('No se pudo preparar la textura dentro del presupuesto de memoria.')
  }
  return {
    mesh: { coords: currentCoords, faces: currentFaces },
    sampling: {
      addedVertices: currentCoords.length / 3 - originalCount,
      requestedEdgeMm: requestedLimit,
      edgeLimitMm: limit,
      budgetLimited: limit > requestedLimit + 1e-6,
    },
  }
}

function percentile95(values: number[]): number {
  if (!values.length) return 0
  const sorted = values.slice().sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.95 * sorted.length) - 1))
  return sorted[index]
}

function toMesh(coords: Float64Array, faces: Uint32Array): MeshData {
  return { positions: Float32Array.from(coords), indices: new Uint32Array(faces) }
}

async function assertSeals(mesh: MeshData): Promise<void> {
  try {
    const sealed = await unionMeshes([outwardMesh(mesh)])
    void sealed
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new Error(`La máscara no conservó una estructura cerrada. Reduce su relieve. Detalle: ${detail}`)
  }
}

function resolveMask(config: TextureSettings): CorrugationMask {
  return config.corrugationMask ?? DEFAULT_MASK
}

export async function applyTexture(
  escultura: MeshData,
  settings: unknown = {},
  components: TextureComponent[] = [],
): Promise<TexturaResult> {
  const started = performance.now()
  const config = validateTextureSettings(settings)
  if (escultura.positions.length < 12 || escultura.indices.length < 12) {
    throw new Error('La escultura produjo una malla vacía. Revisa posición y dimensiones.')
  }
  const sourceTopo = meshTopology(escultura)
  if (!sourceTopo.closed) {
    throw new Error('La escultura debe estar cerrada antes de aplicar la máscara.')
  }
  const inputValidation = validateIntersections(escultura)
  if (!inputValidation.valid || !inputValidation.complete) {
    throw new Error('La escultura contiene cruces, contactos o caras degeneradas; se conserva la malla anterior.')
  }
  const source = cloneMesh(escultura)
  let coords = Float64Array.from(source.positions)
  let faces = new Uint32Array(source.indices)
  let count = coords.length / 3
  let relief = new Float64Array(count)
  let visible = new Uint8Array(count)
  let sampling: SamplingInfo = { addedVertices: 0, requestedEdgeMm: 0, edgeLimitMm: 0, budgetLimited: false }
  let edgeP95 = 0
  const sourceVolume = sourceTopo.volume

  if (config.corrugation !== 'none' && config.corrugationDepth > 0) {
    const contours = config.scope === 'palatino' ? palatalContours(components) : null
    const ray = buildDownRay(coords, faces)
    try {
      const mask = resolveMask(config)
      const blackMask = config.corrugation === 'mask' && !mask.values.some((v) => v !== 0)
      if (!blackMask) {
        const refined = refineOuterSurface(coords, faces, ray, contours, config)
        sampling = refined.sampling
        coords = refined.mesh.coords
        faces = refined.mesh.faces
        count = coords.length / 3
        visible = new Uint8Array(count)
        relief = new Float64Array(count)
      }
      const normals = vertexNormals(coords, faces)
      let within: Uint8Array
      let distances: Float64Array
      if (contours) {
        const region = regionOf(coords, count, contours)
        within = region.inside
        distances = region.distances
      } else {
        within = new Uint8Array(count)
        within.fill(1)
        distances = new Float64Array(count)
        distances.fill(Infinity)
      }
      const candidates: number[] = []
      for (let v = 0; v < count; v++) {
        if (within[v] && normals[v * 3 + 2] > 0.05) candidates.push(v)
      }
      if (!candidates.length) {
        throw new Error('La máscara no encuentra superficie superior. Revisa su alcance y el palatino.')
      }
      let absMax = 0
      for (let i = 0; i < coords.length; i++) {
        const v = Math.abs(coords[i])
        if (v > absMax) absMax = v
      }
      const tolerance = Math.max(1e-4, absMax * 2e-6)
      for (const index of candidates) {
        const o = index * 3
        const hit = ray.hitZ(coords[o], coords[o + 1])
        visible[index] = hit != null && Math.abs(hit - coords[o + 2]) <= tolerance ? 1 : 0
      }
      const indices: number[] = []
      for (let v = 0; v < count; v++) if (visible[v]) indices.push(v)
      if (!indices.length) {
        throw new Error('La máscara no encuentra una superficie exterior visible desde Z.')
      }
      const edges = uniqueEdges(faces)
      const border = edgeDistances(coords, edges, visible, indices)
      for (let i = 0; i < indices.length; i++) {
        const v = indices[i]
        if (border[i] < distances[v]) distances[v] = border[i]
      }
      if (config.corrugation === 'mask') {
        const used = resolveMask(config)
        for (let i = 0; i < indices.length; i++) {
          const v = indices[i]
          const gray = sampleCorrugationMask(used, coords[v * 3], coords[v * 3 + 1], config.corrugationScale, config.corrugationAngle)
          relief[v] = config.corrugationDepth * gray * smooth01(distances[v] / config.corrugationEdge)
        }
      } else {
        const angle = (config.corrugationAngle * Math.PI) / 180
        const cosine = Math.cos(angle)
        const sine = Math.sin(angle)
        const twoPi = Math.PI * 2
        for (let i = 0; i < indices.length; i++) {
          const v = indices[i]
          const along = coords[v * 3] * cosine + coords[v * 3 + 1] * sine
          relief[v] =
            config.corrugationDepth *
            0.5 *
            (1 + Math.cos((along * twoPi) / config.corrugationPitch)) *
            smooth01(distances[v] / config.corrugationEdge)
        }
      }
      for (const v of indices) {
        relief[v] *= smooth01((normals[v * 3 + 2] - 0.05) / 0.5)
      }
      let anyRelief = false
      for (let v = 0; v < count; v++) if (relief[v] > 1e-7) anyRelief = true
      if (anyRelief) {
        const lengths: number[] = []
        for (let i = 0; i + 1 < edges.length; i += 2) {
          const a = edges[i]
          const b = edges[i + 1]
          if (!(relief[a] > 1e-7 && relief[b] > 1e-7)) continue
          const ao = a * 3
          const bo = b * 3
          lengths.push(dist3(coords[ao], coords[ao + 1], coords[ao + 2], coords[bo], coords[bo + 1], coords[bo + 2]))
        }
        edgeP95 = percentile95(lengths)
      }
      for (let v = 0; v < count; v++) coords[v * 3 + 2] += relief[v]
    } finally {
      ray.dispose()
    }
  }

  const textura = toMesh(coords, faces)
  const topo = meshTopology(textura)
  if (!topo.closed || topo.volume <= VOLUME_MIN) {
    throw new Error('La máscara no conservó una estructura cerrada. Reduce su relieve.')
  }
  if (topo.connectedComponents !== sourceTopo.connectedComponents) {
    throw new Error('La máscara cambió el número de piezas de la escultura. Reduce su relieve.')
  }
  const geometryValidation = config.corrugation === 'none' || config.corrugationDepth === 0
    ? inputValidation : validateIntersections(textura)
  if (!geometryValidation.valid || !geometryValidation.complete) {
    throw new Error('La máscara cruza o colapsa la superficie. Reduce su relieve; se conserva la escultura.')
  }
  await assertSeals(textura)
  const maxRelief = config.corrugationDepth
  const xyArea = Math.max(1e-8, (topo.bounds[1][0] - topo.bounds[0][0]) * (topo.bounds[1][1] - topo.bounds[0][1]))
  if (topo.volume > sourceVolume + maxRelief * xyArea * 4 + 1) {
    throw new Error('La máscara no conservó una estructura cerrada. Reduce su relieve.')
  }
  if (topo.volume < sourceVolume * 0.5) {
    throw new Error('La máscara no conservó una estructura cerrada. Reduce su relieve.')
  }

  let displaced = 0
  let visibleCount = 0
  let minRelief = Infinity
  let maxReliefSeen = -Infinity
  for (let v = 0; v < count; v++) {
    const d = relief[v]
    if (visible[v]) visibleCount++
    if (d > 1e-7) displaced++
    if (d < minRelief) minRelief = d
    if (d > maxReliefSeen) maxReliefSeen = d
  }
  if (!Number.isFinite(minRelief)) minRelief = 0
  if (!Number.isFinite(maxReliefSeen)) maxReliefSeen = 0

  return {
    escultura: source,
    textura,
    warnings: [],
    topology: topo,
    metrics: {
      texture: {
        inputValidation,
        geometryValidation,
        source: 'escultura',
        scope: config.scope,
        mode: config.corrugation,
        remesh: false,
        reapplyFromBaseline: true,
        axis: '+Z',
        vertices: count,
        visibleVertices: visibleCount,
        displacedVertices: displaced,
        minimumReliefMm: minRelief,
        maximumReliefMm: maxReliefSeen,
        verticesPreserved: count === source.positions.length / 3,
        facesPreserved: faces.length === source.indices.length,
        automaticSampling: sampling,
        sampleEdge95Mm: edgeP95,
        elapsedSeconds: (performance.now() - started) / 1000,
        connectedComponents: topo.connectedComponents,
        volumeMm3: topo.volume,
        sourceVolumeMm3: sourceVolume,
        units: 'mm',
        solver: 'manifold-3d',
      },
    },
  }
}
