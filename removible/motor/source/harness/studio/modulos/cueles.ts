// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/**
 * Cueles y colado: PPR + centro/hub + ramas + peras → capa `colado`.
 *
 * Módulo autónomo para el worker nativo. Sin disco, sin estado global.
 * Geometría del centro y del iman: public/sprue-hub.js y public/sprue-snap.js
 * (lo que se ve es lo que se fabrica). Ramas: public/design-geometry.js::tubeGeometry.
 * Unión validada del árbol antes del PPR. Sólo ramas/peras pueden reconstruirse;
 * la anatomía y los detalles del centro no se remallan. Pieza suelta = error.
 */
import * as THREE from 'three'
import { buildSprueSolid } from './sprue-solid'
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh'
import { unionIndexed, unionMeshes, booleanMesh } from '../../../core/src/geometry/manifold'
import { sprueRadialSegments } from '../../../../../public/sprue-quality.js'
import { tubeGeometry } from '../../../../../public/design-geometry.js'
import {
  sprueBranchPoints,
  sprueHubLayout,
  sprueHubSolid,
  sprueLabelLayout,
} from '../../../../../public/sprue-hub.js'
import { createSprueControls, sharedSprueSpans } from '../../../../../public/sprue-snap.js'
import { projectSurfacePoint } from '../../../../../public/surface-projection.js'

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

export type SprueDefinition = {
  id: string
  type: 'cuele'
  closed: false
  free: true
  elevation: 0
  points: Vec3[]
  radius: number
  tipRadius: number
  trapRadius: number
  pointRadii?: number[]
  segments?: number
}

export type SprueConfig = {
  feeder: Vec3 | null
  branches: number
  radius: number
  tipRadius: number
  hubRadius: number
  hubHeight?: number
  neckRadius?: number
  wallThickness?: number
  perforations?: boolean
  stemLength: number
  trapRadius: number
  definitions: SprueDefinition[]
}

export type GasTrap = {
  branchId: string | undefined
  branchIds: Array<string | undefined>
  center: Vec3
  radius: number
}

export type CuelesResult = {
  ppr: MeshData
  colado: MeshData
  metrics: { sprues: Record<string, unknown> }
  warnings: string[]
  topology: TopologyReport
}

const WELD_INV = 1e5
const VOLUME_MIN = 1e-8

function finiteNumber(value: unknown, label: string): number {
  if (typeof value === 'boolean' || typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label} debe ser un número finito.`)
  }
  return value
}

function numberInRange(value: unknown, low: number, high: number, label: string): number {
  const n = finiteNumber(value, label)
  if (n < low || n > high) throw new Error(`${label} debe estar entre ${low} y ${high}.`)
  return n
}

function asVec3(value: unknown, label: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new Error(`Se esperaba xyz para ${label}.`)
  }
  const x = finiteNumber(value[0], label)
  const y = finiteNumber(value[1], label)
  const z = finiteNumber(value[2], label)
  if (Math.abs(x) > 100000 || Math.abs(y) > 100000 || Math.abs(z) > 100000) {
    throw new Error(`Coordenadas inválidas para ${label}.`)
  }
  return [x, y, z]
}

function cloneVec(p: Vec3): Vec3 {
  return [p[0], p[1], p[2]]
}

function dist(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function lerpVec(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

function subVec(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function addScaled(a: Vec3, b: Vec3, s: number): Vec3 {
  return [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s]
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

function boundsOf(positions: Float32Array): number[][] {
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
    closed: openEdges === 0 && nonManifoldEdges === 0 && looseVertices === 0 && duplicatePositions === 0 && mesh.indices.length >= 3,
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

function vertexNormals(mesh: MeshData): Float32Array {
  const normals = new Float32Array(mesh.positions.length)
  const p = mesh.positions
  const idx = mesh.indices
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const a = idx[i] * 3
    const b = idx[i + 1] * 3
    const c = idx[i + 2] * 3
    const ux = p[b] - p[a]
    const uy = p[b + 1] - p[a + 1]
    const uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a]
    const vy = p[c + 1] - p[a + 1]
    const vz = p[c + 2] - p[a + 2]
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
    const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1
    normals[i] /= len
    normals[i + 1] /= len
    normals[i + 2] /= len
  }
  return normals
}

function separateDuplicatePositions(mesh: MeshData, stepMm = 0.0002): MeshData {
  const groups = new Map<string, number[]>()
  for (let v = 0; v < mesh.positions.length / 3; v++) {
    const key = positionKey(mesh.positions, v)
    let group = groups.get(key)
    if (!group) groups.set(key, (group = []))
    group.push(v)
  }
  if (![...groups.values()].some((group) => group.length > 1)) return cloneMesh(mesh)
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
  if (!pos) throw new Error('La malla no contiene vértices.')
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

function triangulateFaces(vertices: number[][], faces: number[][]): MeshData {
  const positions = new Float32Array(vertices.length * 3)
  for (let i = 0; i < vertices.length; i++) {
    positions[i * 3] = vertices[i][0]
    positions[i * 3 + 1] = vertices[i][1]
    positions[i * 3 + 2] = vertices[i][2]
  }
  const indices: number[] = []
  for (const face of faces) {
    for (let i = 1; i < face.length - 1; i++) indices.push(face[0], face[i], face[i + 1])
  }
  return outwardMesh(weldMesh({ positions, indices: new Uint32Array(indices) }))
}

function translateMesh(mesh: MeshData, offset: Vec3): MeshData {
  const positions = new Float32Array(mesh.positions)
  for (let i = 0; i + 2 < positions.length; i += 3) {
    positions[i] += offset[0]
    positions[i + 1] += offset[1]
    positions[i + 2] += offset[2]
  }
  return { positions, indices: mesh.indices }
}

function hubConfigOf(config: SprueConfig, feeder: Vec3): Record<string, unknown> {
  return {
    feeder,
    hubRadius: config.hubRadius,
    hubHeight: config.hubHeight,
    neckRadius: config.neckRadius,
    wallThickness: config.wallThickness,
    perforations: config.perforations,
    stemLength: config.stemLength,
    radius: config.radius,
  }
}

function plainHubSolid(config: Record<string, unknown>): { vertices: number[][]; faces: number[][] } {
  const solid = sprueHubSolid(config)
  // Perforations are structural: never replace them with a filled fallback.
  return {vertices:solid.vertices, faces:solid.faces}
}

/**
 * Centro: media esfera con tapa plana, cuello en −Z y relieve PROCA en bajo relieve.
 * Si Manifold rechaza el relieve, se entrega la tapa plana (anotado en warnings).
 */
export function buildHubMesh(config: SprueConfig, feeder: Vec3): { mesh: MeshData; engraved: boolean; layout: ReturnType<typeof sprueHubLayout> } {
  const hubCfg = hubConfigOf(config, feeder)
  const layout = sprueHubLayout(hubCfg)
  const top: Vec3 = [layout.top.x, layout.top.y, layout.top.z]
  const solid = sprueHubSolid(hubCfg)
  const engraved = triangulateFaces(solid.vertices, solid.faces)
  return { mesh: translateMesh(engraved, top), engraved: true, layout }
}

function buildHubMeshPlain(config: SprueConfig, feeder: Vec3): { mesh: MeshData; engraved: boolean; layout: ReturnType<typeof sprueHubLayout> } {
  const hubCfg = hubConfigOf(config, feeder)
  const layout = sprueHubLayout(hubCfg)
  const top: Vec3 = [layout.top.x, layout.top.y, layout.top.z]
  const plain = plainHubSolid(hubCfg)
  return { mesh: translateMesh(triangulateFaces(plain.vertices, plain.faces), top), engraved: false, layout }
}

function sphereMesh(center: Vec3, radius: number): MeshData {
  const sides = sprueRadialSegments(radius, { tolerance: .01 })
  const geo = new THREE.SphereGeometry(radius, sides, sides / 2)
  geo.translate(center[0], center[1], center[2])
  const mesh = outwardMesh(weldMesh(meshFromGeometry(geo)))
  geo.dispose()
  return mesh
}

function tubeMesh(definition: Record<string, unknown>): MeshData {
  const geometry = tubeGeometry(definition, (p: THREE.Vector3) => p.clone())
  if (!geometry) {
    const id = String(definition.id || '').trim()
    throw new Error(id ? `El cuel ${id} no se pudo generar. Revisa sus puntos.` : 'El cuel no se pudo generar. Revisa sus puntos.')
  }
  try {
    return outwardMesh(weldMesh(meshFromGeometry(geometry)))
  } finally {
    geometry.dispose()
  }
}

function attachSurface(mesh: MeshData): THREE.Mesh {
  const geometry = geometryFromMesh(mesh)
  ;(geometry as any).computeBoundsTree({ targetLeafSize: 10 })
  const object = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())
  object.updateMatrixWorld(true)
  return object
}

function nearestOnPpr(surface: THREE.Mesh, point: Vec3): { location: Vec3; normal: Vec3 } {
  const raw = new THREE.Vector3(point[0], point[1], point[2])
  const location = projectSurfacePoint(surface, raw.clone(), 0, [])
  const lifted = projectSurfacePoint(surface, raw.clone(), 1, [])
  const normal = lifted.sub(location)
  if (normal.lengthSq() < 1e-12) normal.set(0, 0, 1)
  else normal.normalize()
  return { location: [location.x, location.y, location.z], normal: [normal.x, normal.y, normal.z] }
}

type Sample = { center: Vec3; normal: Vec3; area: number }

function surfaceSamples(mesh: MeshData): Sample[] {
  const p = mesh.positions
  const idx = mesh.indices
  const samples: Sample[] = []
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const a = idx[i] * 3
    const b = idx[i + 1] * 3
    const c = idx[i + 2] * 3
    const ax = p[a]
    const ay = p[a + 1]
    const az = p[a + 2]
    const bx = p[b]
    const by = p[b + 1]
    const bz = p[b + 2]
    const cx = p[c]
    const cy = p[c + 1]
    const cz = p[c + 2]
    const ux = bx - ax
    const uy = by - ay
    const uz = bz - az
    const vx = cx - ax
    const vy = cy - ay
    const vz = cz - az
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const twice = Math.hypot(nx, ny, nz)
    const area = twice * 0.5
    if (area <= 1e-10) continue
    const inv = 1 / twice
    samples.push({
      center: [(ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3],
      normal: [nx * inv, ny * inv, nz * inv],
      area,
    })
  }
  return samples
}

const DENSE_WEIGHTS: Array<[number, number, number]> = [
  [1 / 3, 1 / 3, 1 / 3],
  [0.6, 0.2, 0.2],
  [0.2, 0.6, 0.2],
  [0.2, 0.2, 0.6],
  [0.1, 0.45, 0.45],
  [0.45, 0.1, 0.45],
  [0.45, 0.45, 0.1],
]

function densifySamples(mesh: MeshData, keep: number[]): Sample[] {
  const p = mesh.positions
  const idx = mesh.indices
  const samples: Sample[] = []
  for (const face of keep) {
    const a = idx[face * 3] * 3
    const b = idx[face * 3 + 1] * 3
    const c = idx[face * 3 + 2] * 3
    const ax = p[a]
    const ay = p[a + 1]
    const az = p[a + 2]
    const bx = p[b]
    const by = p[b + 1]
    const bz = p[b + 2]
    const cx = p[c]
    const cy = p[c + 1]
    const cz = p[c + 2]
    const ux = bx - ax
    const uy = by - ay
    const uz = bz - az
    const vx = cx - ax
    const vy = cy - ay
    const vz = cz - az
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const twice = Math.hypot(nx, ny, nz)
    const area = twice * 0.5
    if (area <= 1e-10) continue
    const inv = 1 / twice
    const normal: Vec3 = [nx * inv, ny * inv, nz * inv]
    for (const [x, y, z] of DENSE_WEIGHTS) {
      samples.push({
        center: [ax * x + bx * y + cx * z, ay * x + by * y + cy * z, az * x + bz * y + cz * z],
        normal,
        area: area / DENSE_WEIGHTS.length,
      })
    }
  }
  return samples
}

function facingSamples(mesh: MeshData, feeder: Vec3, branches: number): Sample[] {
  const all = surfaceSamples(mesh)
  if (!all.length) throw new Error('La estructura no tiene suficientes caras para distribuir los cueles.')
  const facing: Sample[] = []
  const facingFaces: number[] = []
  const p = mesh.positions
  const idx = mesh.indices
  let face = 0
  for (let i = 0; i + 2 < idx.length; i += 3, face++) {
    const a = idx[i] * 3
    const b = idx[i + 1] * 3
    const c = idx[i + 2] * 3
    const cx = (p[a] + p[b] + p[c]) / 3
    const cy = (p[a + 1] + p[b + 1] + p[c + 1]) / 3
    const cz = (p[a + 2] + p[b + 2] + p[c + 2]) / 3
    const ux = p[b] - p[a]
    const uy = p[b + 1] - p[a + 1]
    const uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a]
    const vy = p[c + 1] - p[a + 1]
    const vz = p[c + 2] - p[a + 2]
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const twice = Math.hypot(nx, ny, nz)
    if (twice <= 2e-10) continue
    const towardX = feeder[0] - cx
    const towardY = feeder[1] - cy
    const towardZ = feeder[2] - cz
    if (nx * towardX + ny * towardY + nz * towardZ > 0) {
      facing.push({
        center: [cx, cy, cz],
        normal: [nx / twice, ny / twice, nz / twice],
        area: twice * 0.5,
      })
      facingFaces.push(face)
    }
  }
  let samples = facing.length ? facing : all
  if (samples.length < branches) {
    samples = densifySamples(mesh, facingFaces.length ? facingFaces : [...Array(idx.length / 3).keys()])
  }
  if (samples.length < branches) {
    throw new Error('La estructura no tiene suficientes caras para distribuir los cueles.')
  }
  if (samples.length > 24000) {
    const order = samples.map((s, i) => ({ i, a: s.area }))
    const cumulative: number[] = []
    let acc = 0
    for (const item of order) {
      acc += item.a
      cumulative.push(acc)
    }
    const keep = new Set<number>()
    const last = cumulative[cumulative.length - 1] * 0.999999
    for (let k = 0; k < 24000; k++) {
      const t = (last * k) / 23999
      let lo = 0
      let hi = cumulative.length - 1
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (cumulative[mid] < t) lo = mid + 1
        else hi = mid
      }
      keep.add(lo)
    }
    samples = [...keep].sort((a, b) => a - b).map((i) => samples[i])
  }
  return samples
}

function localThickness(surface: THREE.Mesh, target: Vec3, normal: Vec3): number {
  const inward = new THREE.Vector3(...normal).negate()
  const origin = new THREE.Vector3(...target).addScaledVector(inward, -1e-4)
  const hits = (surface.geometry as any).boundsTree.raycast(new THREE.Ray(origin, inward), THREE.DoubleSide)
  let thickness = Infinity
  for (const hit of hits) {
    if (hit.distance > 1e-4 + 1e-8) thickness = Math.min(thickness, hit.distance - 1e-4)
  }
  return thickness
}

function penetrationMm(tip: number): number {
  return Math.min(0.15, tip * 0.25) + tip
}

function autoTargets(mesh: MeshData, feeder: Vec3, branches: number, surface: THREE.Mesh, tip: number) {
  const samples = facingSamples(mesh, feeder, branches)
  const totalArea = samples.reduce((s, x) => s + x.area, 0)
  const centroid: Vec3 = [0, 0, 0]
  for (const s of samples) {
    const w = s.area / totalArea
    centroid[0] += s.center[0] * w
    centroid[1] += s.center[1] * w
    centroid[2] += s.center[2] * w
  }
  let farthest = 0
  let farthestD = -1
  for (let i = 0; i < samples.length; i++) {
    const d = dist(samples[i].center, centroid)
    if (d > farthestD) {
      farthestD = d
      farthest = i
    }
  }
  const seeds = [farthest]
  while (seeds.length < branches) {
    let best = 0
    let bestD = -1
    for (let i = 0; i < samples.length; i++) {
      let nearest = Infinity
      for (const s of seeds) nearest = Math.min(nearest, dist(samples[i].center, samples[s].center))
      if (nearest > bestD) {
        bestD = nearest
        best = i
      }
    }
    seeds.push(best)
  }
  const means = seeds.map((i) => cloneVec(samples[i].center))
  for (let iter = 0; iter < 6; iter++) {
    const members: number[][] = Array.from({ length: branches }, () => [])
    for (let i = 0; i < samples.length; i++) {
      let best = 0
      let bestD = Infinity
      for (let k = 0; k < branches; k++) {
        const d = dist(samples[i].center, means[k])
        if (d < bestD) {
          bestD = d
          best = k
        }
      }
      members[best].push(i)
    }
    for (let k = 0; k < branches; k++) {
      if (!members[k].length) continue
      let area = 0
      const acc: Vec3 = [0, 0, 0]
      for (const i of members[k]) {
        area += samples[i].area
        acc[0] += samples[i].center[0] * samples[i].area
        acc[1] += samples[i].center[1] * samples[i].area
        acc[2] += samples[i].center[2] * samples[i].area
      }
      means[k] = [acc[0] / area, acc[1] / area, acc[2] / area]
    }
  }
  // Keep each branch in its own group. Try the closest face first, then
  // its neighbours if this tip would cross the opposite wall at the centroid.
  const groups: Array<Array<{ sample: Sample; distance: number; routeCost: number }>> = means.map(() => [])
  for (const sample of samples) {
    let group = 0
    let distance = dist(sample.center, means[0])
    for (let i = 1; i < means.length; i++) {
      const d = dist(sample.center, means[i])
      if (d < distance) { group = i; distance = d }
    }
    const dx = feeder[0] - sample.center[0], dy = feeder[1] - sample.center[1], dz = feeder[2] - sample.center[2]
    // Penalize oblique alternatives that run across adjacent portions of the PPR.
    const obliqueness = Math.max(0, Math.hypot(dx, dy, dz) - (dx * sample.normal[0] + dy * sample.normal[1] + dz * sample.normal[2]))
    groups[group].push({ sample, distance, routeCost: distance + obliqueness })
  }
  function viableAnchor(sample: Sample) {
    const anchor = nearestOnPpr(surface, sample.center)
    const thickness = localThickness(surface, anchor.location, anchor.normal)
    return Number.isFinite(thickness) && penetrationMm(tip) <= thickness - .2 ? anchor : null
  }
  return groups.map((group, index) => {
    if (group.length) {
      const nearest = group.reduce((best, entry) => entry.distance < best.distance ? entry : best)
      const first = viableAnchor(nearest.sample)
      if (first) return first
      group.sort((a, b) => a.routeCost - b.routeCost)
      for (const entry of group) {
        if (entry === nearest) continue
        const candidate = viableAnchor(entry.sample)
        if (candidate) return candidate
      }
    }
    throw new Error(`Cuel cuel-${index + 1}: no se encontró grosor local suficiente para la punta de ${tip.toFixed(3)} mm y el margen de 0.200 mm en su zona. Reduce la punta o mueve la llegada.`)
  })
}

function distinctPoints(points: Vec3[]): Vec3[] {
  const distinct: Vec3[] = []
  for (const point of points) {
    if (distinct.every((other) => dist(point, other) > 1e-5)) distinct.push(point)
  }
  return distinct
}

function parseDefinition(raw: unknown, index: number, defaults: SprueConfig): SprueDefinition {
  if (!raw || typeof raw !== 'object') throw new Error('Cada cuel necesita puntos de control.')
  const def = raw as Record<string, unknown>
  if (def.type !== undefined && def.type !== 'cuele') {
    throw new Error(`Tipo de componente desconocido: ${String(def.type)}.`)
  }
  if (def.closed === true) {
    throw new Error('Los cueles deben tener recorridos abiertos entre el bebedero y la estructura.')
  }
  const rawPoints = def.points
  if (!Array.isArray(rawPoints) || rawPoints.length < 2) {
    throw new Error('Cada cuel necesita al menos dos puntos de control.')
  }
  const points = rawPoints.map((p, i) => asVec3(p, `punto de cuel ${i + 1}`))
  if (distinctPoints(points).length < 2) {
    throw new Error('La curva necesita al menos 2 puntos distintos.')
  }
  const radius = numberInRange(def.radius ?? defaults.radius, 0.15, 8, 'radio del bebedero')
  const tipRadius = numberInRange(def.tipRadius ?? defaults.tipRadius, 0.15, 8, 'radio de los cueles')
  const trapRadius = numberInRange(def.trapRadius ?? defaults.trapRadius, 0, 8, 'radio de pera')
  let pointRadii: number[] | undefined
  if (Array.isArray(def.pointRadii) && def.pointRadii.length) {
    if (def.pointRadii.length !== points.length) {
      throw new Error('Cada punto de la curva necesita su propio radio.')
    }
    pointRadii = def.pointRadii.map((r) => numberInRange(r, 0.05, 8, 'radio por punto'))
  }
  let segments: number | undefined
  if (def.segments !== undefined && def.segments !== null) {
    const s = numberInRange(def.segments, 8, 64, 'Segmentos')
    if (!Number.isInteger(s)) throw new Error('Segmentos debe ser un entero.')
    segments = s
  }
  return {
    id: String(def.id ?? `cuel-${index + 1}`).slice(0, 80),
    type: 'cuele',
    closed: false,
    free: true,
    elevation: 0,
    points,
    radius,
    tipRadius,
    trapRadius,
    ...(pointRadii ? { pointRadii } : {}),
    ...(segments ? { segments } : {}),
  }
}

export function validateSprues(value: unknown): SprueConfig {
  if (!value || typeof value !== 'object') throw new Error('Configuración de cueles no válida.')
  const raw = value as Record<string, unknown>
  const radius = numberInRange(raw.radius ?? 1.5, 0.15, 8, 'radio del bebedero')
  const tipRadius = numberInRange(raw.tipRadius ?? 1, 0.15, 8, 'radio de los cueles')
  const hubRadius = numberInRange(raw.hubRadius ?? 4, 1, 12, 'Radio del centro')
  const hubHeight=numberInRange(raw.hubHeight??6,2,30,'Altura del cono')
  const neckRadius=numberInRange(raw.neckRadius??Math.min(hubRadius*.65,radius),.3,hubRadius-.05,'Radio del cuello')
  const wallThickness=numberInRange(raw.wallThickness??Math.min(.6,Math.max(.2,neckRadius*.5)),.2,neckRadius*.79,'Pared del cono')
  const perforations=raw.perforations!==false
  const stemLength = numberInRange(raw.stemLength ?? 3, 0.5, 20, 'Cuello')
  const trapRadius = numberInRange(raw.trapRadius ?? 2, 0, 8, 'radio de pera')
  const branchesRaw = raw.branches ?? 4
  const branchesNum = finiteNumber(branchesRaw, 'La distribución')
  if (!Number.isInteger(branchesNum) || branchesNum < 1 || branchesNum > 12) {
    throw new Error('La distribución debe tener entre 1 y 12 cueles.')
  }
  const feeder = raw.feeder == null ? null : asVec3(raw.feeder, 'punto del bebedero')
  const definitionsRaw = Array.isArray(raw.definitions) ? raw.definitions : []
  const defaults: SprueConfig = {
    feeder,
    branches: branchesNum,
    radius,
    tipRadius,
    hubRadius,
    hubHeight,neckRadius,wallThickness,perforations,
    stemLength,
    trapRadius,
    definitions: [],
  }
  const definitions = definitionsRaw.map((d, i) => parseDefinition(d, i, defaults))
  const ids = new Set<string>()
  for (const def of definitions) {
    if (ids.has(def.id)) throw new Error('Los identificadores de componentes deben ser únicos.')
    ids.add(def.id)
  }
  return { ...defaults, definitions }
}

function autoDefinitions(ppr: MeshData, config: SprueConfig): SprueDefinition[] {
  if (!config.feeder) throw new Error('Se esperaba xyz para punto del bebedero.')
  const feeder = config.feeder
  const surface = attachSurface(ppr)
  try {
    const targets = autoTargets(ppr, feeder, config.branches, surface, config.tipRadius)
    return targets.map((anchor, index) => {
      const target = { point: anchor.location, normal: anchor.normal }
      const distance = dist(target.point, feeder)
      if (distance <= config.radius + config.tipRadius) {
        throw new Error('Coloca el bebedero más separado de la estructura para distribuir los cueles.')
      }
      let lift = Math.min(Math.max(3, config.tipRadius * 3), distance * 0.35)
      const clearance = Math.max(config.trapRadius, config.radius, config.tipRadius) + .2
      const step = Math.max(.25, config.tipRadius * .5, config.trapRadius * .25)
      let approach = addScaled(target.point, target.normal, lift)
      // Clear the local trap/arrival from the whole PPR surface. This does not
      // certify the route: exact intersections below still reject any contact.
      for (;;) {
        const nearest = nearestOnPpr(surface, approach)
        const delta = new THREE.Vector3(...approach).sub(new THREE.Vector3(...nearest.location))
        if (delta.length() >= clearance && delta.dot(new THREE.Vector3(...nearest.normal)) > 0) break
        lift += step
        if (lift > distance) throw new Error('No hay espacio para una llegada automática sin contacto. Mueve el bebedero o define la ruta del cuel.')
        approach = addScaled(target.point, target.normal, lift)
      }
      // Align the last two spans with the surface normal. A single normal-offset
      // control still lets the incoming Catmull-Rom tangent bend the arrival into
      // adjacent PPR material, particularly on corrugated lateral faces.
      const lead = addScaled(target.point, target.normal, lift * 2)
      return {
        id: `cuel-${index + 1}`,
        type: 'cuele' as const,
        closed: false as const,
        free: true as const,
        elevation: 0 as const,
        points: [...createSprueControls(config, lead, approach), cloneVec(target.point)],
        radius: config.radius,
        tipRadius: config.tipRadius,
        trapRadius: config.trapRadius,
      }
    })
  } finally {
    ;(surface.geometry as THREE.BufferGeometry & { disposeBoundsTree?: () => void }).disposeBoundsTree?.()
    surface.geometry.dispose()
    ;(surface.material as THREE.Material).dispose()
  }
}

function trapGroups(lines: Array<{ id: string; points: Vec3[]; trapRadius: number }>, defaultRadius: number): GasTrap[] {
  const groups = new Map<string, GasTrap>()
  for (const line of lines) {
    if (line.points.length < 3) continue
    const radius = line.trapRadius
    if (radius <= 0) continue
    const point = line.points[line.points.length - 2]
    const key = point.map((n) => Math.round(n * 1e6)).join(',')
    const group = groups.get(key) ?? { branchId: line.id, branchIds: [], center: cloneVec(point), radius: 0 }
    group.radius = Math.max(group.radius, radius)
    group.branchIds.push(line.id)
    groups.set(key, group)
  }
  void defaultRadius
  return [...groups.values()]
}

function assertClosedSolid(mesh: MeshData, label: string): TopologyReport {
  if (mesh.positions.length < 12 || mesh.indices.length < 12) {
    throw new Error(`${label} produjo una malla vacía. Revisa posición y dimensiones.`)
  }
  const topo = meshTopology(mesh)
  if (!topo.closed || topo.volume <= VOLUME_MIN) {
    throw new Error(`${label} no produjo una malla cerrada con volumen; se conserva la malla anterior.`)
  }
  return topo
}

function detailOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function sealMesh(mesh: MeshData, label: string): Promise<MeshData> {
  const welded = outwardMesh(weldMesh(mesh))
  try {
    const sealed = outwardMesh(weldMesh(await unionMeshes([welded])))
    assertClosedSolid(sealed, label)
    return sealed
  } catch (err) {
    throw new Error(`${label} no está cerrado. Revisa su contorno. Detalle: ${detailOf(err)}`)
  }
}

function arrivalRadius(def: SprueDefinition): number {
  if (def.pointRadii?.length) return def.pointRadii[def.pointRadii.length - 1]
  return def.tipRadius
}

function publicDefinition(def: SprueDefinition): Record<string, unknown> {
  const result: Record<string, unknown> = {
    id: def.id,
    type: 'cuele',
    points: def.points,
    elevation: 0,
    trapRadius: def.trapRadius,
    segments: def.segments ?? 32,
    closed: false,
    radius: def.radius,
    tipRadius: def.tipRadius,
    profile: 'round',
    width: 1.8,
    height: 3,
  }
  if (def.pointRadii?.length) result.pointRadii = def.pointRadii
  return result
}

function isIndexClosedSolid(topo: TopologyReport): boolean {
  return topo.boundaryEdges === 0
    && topo.nonManifoldEdges === 0
    && topo.looseVertices === 0
    && topo.volume > VOLUME_MIN
}

export type CuelesPart = { id: string; kind: 'hub' | 'branch' | 'trap'; mesh: MeshData; branchIds: string[] }
export type CuelesPartsResult = {
  ppr: MeshData
  constructionStructure: MeshData
  parts: CuelesPart[]
  metrics: { sprues: Record<string, unknown> }
  warnings: string[]
}

/** Independent sealed primitives, before any union between parts or with the PPR. */
export async function buildCuelesParts(pprIn: MeshData, spruesValue: unknown, options: { preserveStructure?: boolean } = {}): Promise<CuelesPartsResult> {
  const pprKept = cloneMesh(pprIn)
  const config = validateSprues(spruesValue)
  const rawPpr = outwardMesh(cloneMesh(pprIn))
  const rawPprTopo = meshTopology(rawPpr)
  if (!isIndexClosedSolid(rawPprTopo)) {
    throw new Error('El PPR debe estar cerrado antes de construir los cueles.')
  }
  // Standalone assemblies validate exact source surfaces before calling this.
  // Do not perturb legitimate thin features that share a quantization bucket.
  const weldedPprTopo = options.preserveStructure ? null : meshTopology(outwardMesh(weldMesh(cloneMesh(pprIn))))
  const preservePprIndexing = weldedPprTopo !== null && !weldedPprTopo.closed && rawPprTopo.boundaryEdges === 0 && rawPprTopo.nonManifoldEdges === 0
  const working = preservePprIndexing ? outwardMesh(separateDuplicatePositions(rawPpr)) : rawPpr

  const automatic = config.definitions.length === 0
  const authored = automatic ? autoDefinitions(working, config) : config.definitions
  if (!authored.length) throw new Error('Añade al menos un cuel antes de construir el colado.')

  const feeder = config.feeder ?? authored[0].points[0]
  if (!feeder) throw new Error('Se esperaba xyz para punto del bebedero.')
  const hub = cloneVec(feeder)
  const hubCfg = { ...config, feeder: hub }

  const surface = attachSurface(working)
  const warnings: string[] = []
  const anchored: SprueDefinition[] = []
  const solidLines: Array<SprueDefinition & { routeSpans?: Record<string, Vec3[]> }> = []
  const arrivals: Array<{id:string; target:Vec3; normal:Vec3; thickness:number; tip:number}> = []

  try {
    for (const definition of authored) {
      if (!definition.points.length) throw new Error('Cada cuel necesita puntos de control.')
      const points = definition.points.map(cloneVec)
      if (points.length < 2) throw new Error('Cada cuel necesita al menos dos puntos de control.')
      points[0] = cloneVec(hub)
      const authoredTip = cloneVec(points[points.length - 1])
      const { location: target, normal } = nearestOnPpr(surface, authoredTip)
      points[points.length - 1] = target
      const tip = arrivalRadius(definition)
      const thickness = localThickness(surface, target, normal)
      const penetration = penetrationMm(tip)
      if (!Number.isFinite(thickness) || penetration > thickness - .2) {
        throw new Error(`Cuel ${definition.id}: grosor local ${thickness.toFixed(3)} mm; la punta requiere ${penetration.toFixed(3)} mm y margen 0.200 mm. Reduce la punta o mueve la llegada.`)
      }
      arrivals.push({id:definition.id,target,normal,thickness,tip})
      if (dist(target, hub) <= tip + 0.2) {
        throw new Error('Separa el centro de las llegadas antes de calcular los cueles.')
      }
      const keptTip = dist(authoredTip, target) < 1e-6 ? authoredTip : target
      const editable: SprueDefinition = {
        ...definition,
        type: 'cuele',
        free: true,
        closed: false,
        elevation: 0,
        points: [cloneVec(hub), ...definition.points.slice(1, -1).map(cloneVec), keptTip],
      }
      anchored.push(editable)
      const inserted = sprueBranchPoints(points, hubCfg).map((p: number[]) => [p[0], p[1], p[2]] as Vec3)
      inserted[inserted.length - 1] = addScaled(target, normal, -Math.min(0.15, tip * 0.25))
      solidLines.push({ ...editable, type: 'cuele', points: inserted })
    }
  } finally {
    const geo = surface.geometry as THREE.BufferGeometry & { disposeBoundsTree?: () => void }
    geo.disposeBoundsTree?.()
    geo.dispose()
  }

  const spans = sharedSprueSpans(solidLines)
  for (let i = 0; i < solidLines.length; i++) solidLines[i].routeSpans = spans[i]

  let hubBuilt = buildHubMesh(hubCfg, hub)
  let hubMesh: MeshData
  try {
    hubMesh = await sealMesh(hubBuilt.mesh, 'Centro de cueles')
  } catch {
    hubBuilt = buildHubMeshPlain(hubCfg, hub)
    hubMesh = await sealMesh(hubBuilt.mesh, 'Centro de cueles')
    warnings.push('El relieve PROCA del centro no se pudo integrar en el sólido; se usó una tapa plana para el centro.')
  }

  const parts: CuelesPart[] = [{ id: 'hub', kind: 'hub', mesh: hubMesh, branchIds: [] }]
  for (const line of solidLines) {
    const mesh = tubeMesh({
      ...line,
      type: 'cuele',
      free: true,
      closed: false,
      elevation: 0,
      profile: 'round',
      segments: line.segments ?? 32,
      routeSpans: line.routeSpans,
    })
    parts.push({ id: `branch:${line.id}`, kind: 'branch', mesh: await sealMesh(mesh, `Cuel ${line.id}`), branchIds: [line.id] })
  }

  const traps = trapGroups(solidLines, config.trapRadius)
  for (const [index, trap] of traps.entries()) {
    parts.push({ id: `trap:${index}`, kind: 'trap', mesh: await sealMesh(sphereMesh(trap.center, trap.radius), 'Pera de gas'), branchIds: (trap.branchIds.length ? trap.branchIds : [trap.branchId]).filter((id): id is string => typeof id === 'string') })
  }

  const junction: Vec3 = [hubBuilt.layout.junction.x, hubBuilt.layout.junction.y, hubBuilt.layout.junction.z]
  // Exact solid intersection also detects a part completely buried in the PPR.
  // A convex arrival ball contains a triangle iff it contains its vertices.
  for (const part of parts) {
    const overlap = await booleanMesh(working, part.mesh, 'intersect')
    const allowed = part.kind === 'branch' ? arrivals.filter(a=>part.branchIds.includes(a.id)) : []
    for (let i=0;i<overlap.positions.length;i+=3) {
      const p = new THREE.Vector3(...Array.from(overlap.positions.slice(i,i+3)))
      if (!allowed.some(a=>p.distanceTo(new THREE.Vector3(...a.target)) <= a.tip+.5 &&
        p.clone().sub(new THREE.Vector3(...a.target)).dot(new THREE.Vector3(...a.normal)) >= -a.thickness+.2)) {
        throw new Error(`Intersección: contacto no previsto de ${part.id} con el PPR en ${p.toArray().map(v=>v.toFixed(3)).join(', ')} mm. Mueve el centro, la rama o la pera.`)
      }
    }
  }
  const label = sprueLabelLayout(hubCfg)
  const metrics = {
    sprues: {
      automatic,
      branches: anchored.length,
      definitions: anchored.map(publicDefinition),
      remesh: false,
      structurePreserved: options.preserveStructure === true,
      feederHubs: [
        {
          center: hub,
          radius: config.hubRadius,
          shape: 'perforated-cone',
          height: config.hubHeight,
          neckRadius: config.neckRadius,
          wallThickness: config.wallThickness,
          perforations: config.perforations,
          holes: config.perforations ? 8 : 0,
          flatTop: true,
          stemLength: config.stemLength,
          junction,
          label,
        },
      ],
      feeder: hub,
      sharedHub: true,
      surfaceAnchors: true,
      arrivalThicknessMm: arrivals.map(a=>({id:a.id,thicknessMm:a.thickness,marginMm:.2})),
      unintendedContactsChecked: true,
      gasTraps: traps,
      engravedLabel: hubBuilt.engraved,
      solver: 'manifold-3d',
    },
  }

  return { ppr: pprKept, constructionStructure: working, parts, metrics, warnings }
}

export async function buildCueles(pprIn: MeshData, spruesValue: unknown, options: { preserveStructure?: boolean } = {}): Promise<CuelesResult> {
  const prepared = await buildCuelesParts(pprIn, spruesValue, options)
  const working = prepared.constructionStructure
  const tree = await buildSprueSolid(prepared.parts)
  // The tree is already one validated volume before the exact dental union.
  // Do not simplify or voxelize the structures, or retry with intersecting parts.
  const colado = (await unionIndexed([working, tree.mesh], false)).mesh
  const topo = meshTopology(colado)
  if (topo.connectedComponents !== 1) {
    throw new Error('El colado contiene piezas separadas. Ajusta las puntas de los cueles hasta que entren en la estructura.')
  }
  if (topo.boundaryEdges !== 0 || topo.nonManifoldEdges !== 0 || topo.looseVertices !== 0 || topo.volume <= VOLUME_MIN) {
    throw new Error('La triangulación del colado deja bordes abiertos o caras superpuestas. Ajusta las rutas coincidentes de los cueles.')
  }

  const metrics = { sprues: { ...prepared.metrics.sprues,
    connectedComponents: topo.connectedComponents,
    exportTriangulation: { cancelledInternalFaces: 0, closed: true },
    castingFallback: tree.metrics.fallback,
    treeUnion: tree.metrics,
    remesh: tree.metrics.fallback,
    remeshScope: tree.metrics.fallback ? 'branches-and-traps-only' : null,
  } }
  return { ppr: prepared.ppr, colado, metrics, warnings: prepared.warnings, topology: topo }
}
