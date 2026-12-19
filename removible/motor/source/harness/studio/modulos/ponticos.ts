// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/**
 * Pónticos y aditamentos en `components`.
 *
 * Módulo autónomo. Sin disco, sin estado global, sin remallado por vóxel.
 * Rotación: THREE.Euler(x, y, z, 'XYZ') + Matrix4.compose (lo que se ve es lo que se fabrica).
 * Aditamento: public/design-geometry.js::attachmentGeometry; y/v/stacked se unen con manifold-3d.
 * Póntico: dientes de la biblioteca PROCA (soldar, tapar, orientar).
 */
import * as THREE from 'three'
import { unionMeshes } from '../../../core/src/geometry/manifold'
import { analyzeTopology } from './orientacion-topologica'
import { validateIntersections, type IntersectionReport } from './geometry-validator'
import { attachmentGeometry } from '../../../../../public/design-geometry.js'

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

export type ToothMesh = {
  tooth: string
  library: 'proca'
  positions: number[][]
  faces: number[][]
  size: Vec3
}

export type ClosedToothMesh = ToothMesh & {
  closed: true
  topology: TopologyReport
  geometryValidation: IntersectionReport
}

export type PonticoComponent = {
  id: string
  type: 'pontico'
  tooth: string
  library: 'proca'
  stage?: 'diseno' | 'terminacion'
  points: Vec3[]
  elevation: number
  scale: Vec3
  rotation: Vec3
}

export type AditamentoShape = 'cylinder' | 'y' | 'v' | 'stacked'

export type AditamentoComponent = {
  id: string
  type: 'aditamento'
  shape: AditamentoShape
  stage?: 'diseno' | 'terminacion'
  points: Vec3[]
  radius: number
  height: number
  branchLength: number
  scale: Vec3
  rotation: Vec3
  discRadius?: number
  levels?: number
  discHeight?: number
}

export type DesignPiece = {
  id: string
  type: 'pontico' | 'aditamento'
  shape?: AditamentoShape
  tooth?: string
  mesh: MeshData
  topology: TopologyReport
}

export type PonticosResult = {
  pieces: DesignPiece[]
  metrics: { components: Record<string, unknown> }
  warnings: string[]
}

/** Ruta que el worker debe leer. El módulo no toca el disco. */

const WELD_INV = 1e5
const VOLUME_MIN = 1e-8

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
  const turned = ((n % 360) + 360) % 360
  return (turned + 180) % 360 - 180
}

function asVec3(value: unknown, label = 'Coordenada'): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new Error('Cada punto requiere tres coordenadas.')
  }
  return [
    numberInRange(value[0], -10000, 10000, label),
    numberInRange(value[1], -10000, 10000, label),
    numberInRange(value[2], -10000, 10000, label),
  ]
}

function scaleVec(value: unknown): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new Error('scale: se requieren tres valores.')
  }
  const scale: Vec3 = [
    numberInRange(value[0], 0.05, 20, 'scale'),
    numberInRange(value[1], 0.05, 20, 'scale'),
    numberInRange(value[2], 0.05, 20, 'scale'),
  ]
  return scale
}

function rotationVec(value: unknown): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new Error('rotation: se requieren tres valores.')
  }
  return [wrapAngle(value[0], 'rotation'), wrapAngle(value[1], 'rotation'), wrapAngle(value[2], 'rotation')]
}

function cloneVec(p: Vec3): Vec3 {
  return [p[0], p[1], p[2]]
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

type BoundaryHealth = {
  openEdges: number
  nonManifoldEdges: number
  loops: number[][]
}

function boundaryLoops(mesh: MeshData): BoundaryHealth {
  const edgeCounts = new Map<string, number>()
  const edgeRep = new Map<string, [number, number]>()
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const a = mesh.indices[i]
    const b = mesh.indices[i + 1]
    const c = mesh.indices[i + 2]
    for (const [u, v] of [[a, b], [b, c], [c, a]] as [number, number][]) {
      const key = edgeKey(u, v)
      edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1)
      if (!edgeRep.has(key)) edgeRep.set(key, [u, v])
    }
  }
  let openEdges = 0
  let nonManifoldEdges = 0
  const outEdges = new Map<number, number[]>()
  const borderEdges: [number, number][] = []
  for (const [key, count] of edgeCounts) {
    if (count > 2) nonManifoldEdges++
    if (count !== 1) continue
    const [u, v] = edgeRep.get(key)!
    openEdges++
    borderEdges.push([u, v])
    let out = outEdges.get(u)
    if (!out) outEdges.set(u, (out = []))
    out.push(v)
  }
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
  return { openEdges, nonManifoldEdges, loops }
}

function fillBoundaryLoops(mesh: MeshData): MeshData {
  const health = boundaryLoops(mesh)
  if (health.loops.length === 0) return mesh
  const positions = Array.from(mesh.positions)
  const indices = Array.from(mesh.indices)
  // Cervical contours are nonplanar: zipper diagonals can cut through the
  // original anatomy. Add one interior cap point, preserving every source
  // vertex and face. FULL validation below rejects any unsuitable contour.
  for (const loop of health.loops) {
    const center = [0, 0, 0]
    for (const v of loop) for (let k = 0; k < 3; k++) center[k] += mesh.positions[v * 3 + k] / loop.length
    const vertex = positions.length / 3
    positions.push(...center)
    for (let i = 0; i < loop.length; i++) indices.push(loop[(i + 1) % loop.length], loop[i], vertex)
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) }
}

function meshFromGeometry(geo: THREE.BufferGeometry): MeshData {
  const pos = geo.getAttribute('position')
  if (!pos) throw new Error('Componente produjo una malla vacía. Revisa posición y dimensiones.')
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

function requireSolid(mesh: MeshData, openMessage: string): TopologyReport {
  const vertices = mesh.positions.length / 3
  const triangles = mesh.indices.length / 3
  if (vertices < 4 || triangles < 4) {
    throw new Error('Componente produjo una malla vacía. Revisa posición y dimensiones.')
  }
  const topo = meshTopology(mesh)
  if (!topo.closed || topo.nonManifoldEdges !== 0 || topo.volume <= VOLUME_MIN) {
    throw new Error(openMessage)
  }
  return topo
}

/**
 * Misma matriz que public/design-geometry.js::attachmentGeometry y public/app.js::ponticGeometry:
 * T * R(Euler XYZ) * S. No uses el Euler de Blender: componía en otro orden.
 */
export function threeComposeMatrix(position: Vec3, rotationDeg: Vec3, scale: Vec3): THREE.Matrix4 {
  const euler = new THREE.Euler(
    THREE.MathUtils.degToRad(rotationDeg[0]),
    THREE.MathUtils.degToRad(rotationDeg[1]),
    THREE.MathUtils.degToRad(rotationDeg[2]),
    'XYZ',
  )
  return new THREE.Matrix4().compose(
    new THREE.Vector3(position[0], position[1], position[2]),
    new THREE.Quaternion().setFromEuler(euler),
    new THREE.Vector3(scale[0], scale[1], scale[2]),
  )
}

export function applyThreeTransform(positions: ArrayLike<number>, matrix: THREE.Matrix4): Float32Array {
  const out = new Float32Array(positions.length)
  const v = new THREE.Vector3()
  for (let i = 0; i + 2 < positions.length; i += 3) {
    v.set(positions[i], positions[i + 1], positions[i + 2]).applyMatrix4(matrix)
    out[i] = v.x
    out[i + 1] = v.y
    out[i + 2] = v.z
  }
  return out
}

export function validateToothId(value: unknown): string {
  const id = String(value ?? '')
  if (id.length !== 2 || !'1234'.includes(id[0]) || !'12345678'.includes(id[1])) {
    throw new Error('Selecciona un diente permanente por número FDI.')
  }
  return id
}

/** Diente de la biblioteca PROCA: STL en el marco de su arcada y la pose `filas4x4` (local M, V, O → arcada). */
export function parseProcaTooth(data: Uint8Array, pose: readonly number[] | readonly (readonly number[])[], toothId: string): ToothMesh {
  const id = validateToothId(toothId)
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const nf = data.byteLength >= 84 ? view.getUint32(80, true) : 0
  if (nf < 4 || nf > 1000000 || 84 + 50 * nf > data.byteLength) throw new Error('El archivo de la pieza dental está incompleto.')
  const m = (pose as unknown[]).flat() as number[]
  if (m.length !== 16 || !m.every(Number.isFinite)) throw new Error('La biblioteca contiene coordenadas no válidas.')
  const [a, b, c, tx, d, e, f, ty, g, h, i, tz] = m
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
  if (Math.abs(det) < 1e-9) throw new Error('La biblioteca contiene coordenadas no válidas.')
  const inv = [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d].map((x) => x / det)
  // mesial mira hacia la línea media: +X en los cuadrantes 1 y 4, -X en los 2 y 3
  const side = id[0] === '2' || id[0] === '3' ? -1 : 1
  const index = new Map<string, number>()
  const local: number[][] = []
  const faces: number[][] = []
  for (let k = 0; k < nf; k++) {
    const tri: number[] = []
    for (let v = 0; v < 3; v++) {
      const at = 84 + 50 * k + 12 + 12 * v
      const x = view.getFloat32(at, true) - tx, y = view.getFloat32(at + 4, true) - ty, z = view.getFloat32(at + 8, true) - tz
      if (!Number.isFinite(x + y + z)) throw new Error('La biblioteca contiene coordenadas no válidas.')
      const p = [side * (inv[0] * x + inv[1] * y + inv[2] * z), inv[3] * x + inv[4] * y + inv[5] * z, inv[6] * x + inv[7] * y + inv[8] * z]
      const key = p.map((q) => Math.round(q * 1e4)).join(',')
      let n = index.get(key)
      if (n === undefined) { n = local.push(p) - 1; index.set(key, n) }
      tri.push(n)
    }
    if (tri[0] !== tri[1] && tri[1] !== tri[2] && tri[0] !== tri[2]) faces.push(tri)
  }
  const lo = [0, 1, 2].map((q) => local.reduce((s, p) => Math.min(s, p[q]), Infinity))
  const hi = [0, 1, 2].map((q) => local.reduce((s, p) => Math.max(s, p[q]), -Infinity))
  const positions = local.map((p) => [p[0] - (lo[0] + hi[0]) / 2, p[1] - (lo[1] + hi[1]) / 2, p[2] - lo[2]])
  let volume = 0
  for (const [u, v, w] of faces) {
    const [p, q, r] = [positions[u], positions[v], positions[w]]
    volume += p[0] * (q[1] * r[2] - q[2] * r[1]) - p[1] * (q[0] * r[2] - q[2] * r[0]) + p[2] * (q[0] * r[1] - q[1] * r[0])
  }
  return {
    tooth: id,
    library: 'proca',
    positions,
    faces: volume < 0 ? faces.map(([u, v, w]) => [u, w, v]) : faces,
    size: [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]],
  }
}

export function toothMeshFromLibrary(payload: unknown, expectedTooth?: string): ToothMesh {
  if (payload == null) {
    throw new Error('Este diente no está disponible en la biblioteca local.')
  }
  if (typeof payload === 'object' && 'positions' in (payload as object) && 'faces' in (payload as object)) {
    const raw = payload as {
      tooth?: unknown
      library?: unknown
      positions: unknown
      faces: unknown
      size?: unknown
    }
    const tooth = validateToothId(raw.tooth ?? expectedTooth)
    if (expectedTooth && tooth !== validateToothId(expectedTooth)) {
      throw new Error('Este diente no está disponible en la biblioteca local.')
    }
    if (raw.library != null && raw.library !== 'proca') {
      throw new Error('La pieza debe usar la biblioteca PROCA.')
    }
    if (!Array.isArray(raw.positions) || !Array.isArray(raw.faces) || raw.positions.length < 3 || raw.faces.length < 1) {
      throw new Error('La pieza dental excede el tamaño permitido.')
    }
    const positions: number[][] = []
    for (const point of raw.positions) {
      if (!Array.isArray(point) || point.length !== 3) throw new Error('La biblioteca contiene coordenadas no válidas.')
      const x = Number(point[0])
      const y = Number(point[1])
      const z = Number(point[2])
      if (![x, y, z].every(Number.isFinite)) throw new Error('La biblioteca contiene coordenadas no válidas.')
      positions.push([x, y, z])
    }
    const faces: number[][] = []
    for (const face of raw.faces) {
      if (!Array.isArray(face) || face.length < 3) throw new Error('Cara dental no válida.')
      const tri = face.slice(0, 3).map((index) => Number(index))
      if (!tri.every((index) => Number.isInteger(index) && index >= 0 && index < positions.length)) {
        throw new Error('Índice dental fuera de rango.')
      }
      faces.push([tri[0], tri[1], tri[2]])
    }
    let size: Vec3 = [0, 0, 0]
    if (Array.isArray(raw.size) && raw.size.length === 3 && raw.size.every((v) => typeof v === 'number' && Number.isFinite(v))) {
      size = [raw.size[0], raw.size[1], raw.size[2]]
    } else {
      const box = boundsOf(positions.flat())
      size = [box[1][0] - box[0][0], box[1][1] - box[0][1], box[1][2] - box[0][2]]
    }
    return { tooth, library: 'proca', positions, faces, size }
  }
  throw new Error('Este diente no está disponible en la biblioteca local.')
}

export function validatePontico(value: unknown, index = 0): PonticoComponent {
  if (!value || typeof value !== 'object') throw new Error('Componente no válido.')
  const raw = value as Record<string, unknown>
  if (raw.type !== 'pontico') throw new Error(`Tipo de componente desconocido: ${String(raw.type)}`)
  const pointsRaw = raw.points
  if (!Array.isArray(pointsRaw) || pointsRaw.length !== 1) {
    throw new Error('El elemento necesita un único punto central.')
  }
  const library = raw.library ?? 'proca'
  if (library !== 'proca') throw new Error('La pieza debe usar la biblioteca PROCA.')
  const stage = raw.stage ?? 'diseno'
  if (stage !== 'diseno' && stage !== 'terminacion') throw new Error('Etapa de diente no válida.')
  return {
    id: String(raw.id ?? `c${index}`).slice(0, 80),
    type: 'pontico',
    tooth: validateToothId(raw.tooth),
    library: 'proca',
    ...(stage === 'terminacion' ? { stage } : {}),
    points: [asVec3(pointsRaw[0])],
    elevation: numberInRange(raw.elevation ?? 0, 0, 5, 'Elevación'),
    scale: scaleVec(raw.scale ?? [1, 1, 1]),
    rotation: rotationVec(raw.rotation ?? [0, 0, 0]),
  }
}

export function validateAditamento(value: unknown, index = 0): AditamentoComponent {
  if (!value || typeof value !== 'object') throw new Error('Componente no válido.')
  const raw = value as Record<string, unknown>
  if (raw.type !== 'aditamento') throw new Error(`Tipo de componente desconocido: ${String(raw.type)}`)
  const shape = (raw.shape ?? 'cylinder') as AditamentoShape
  if (shape !== 'cylinder' && shape !== 'y' && shape !== 'v' && shape !== 'stacked') {
    throw new Error('Forma de aditamento desconocida.')
  }
  const pointsRaw = raw.points
  if (!Array.isArray(pointsRaw) || pointsRaw.length !== 1) {
    throw new Error('El aditamento requiere un centro.')
  }
  const stage = raw.stage ?? 'diseno'
  if (stage !== 'diseno' && stage !== 'terminacion') {
    throw new Error('Terminación admite los pivotes V y Apilados.')
  }
  if (stage === 'terminacion' && shape !== 'v' && shape !== 'stacked') {
    throw new Error('Terminación admite los pivotes V y Apilados.')
  }
  const radius = numberInRange(raw.radius ?? 1, 0.1, 8, 'Radio del aditamento')
  const height = numberInRange(raw.height ?? 4, 0.3, 30, 'Altura del aditamento')
  const clean: AditamentoComponent = {
    id: String(raw.id ?? `c${index}`).slice(0, 80),
    type: 'aditamento',
    shape,
    points: [asVec3(pointsRaw[0], 'centro del aditamento')],
    radius,
    height,
    branchLength: numberInRange(raw.branchLength ?? 4, 0.5, 20, 'Longitud de ramas'),
    scale: scaleVec(raw.scale ?? [1, 1, 1]),
    rotation: rotationVec(raw.rotation ?? [0, 0, 0]),
  }
  if (stage === 'terminacion') clean.stage = 'terminacion'
  if (shape === 'stacked') {
    const levels = integerInRange(raw.levels ?? 3, 2, 8, 'Discos')
    const discHeight = numberInRange(raw.discHeight ?? 0.4, 0.15, 3, 'Grosor de discos')
    if (discHeight > height / (levels * 1.5)) {
      throw new Error('Reduce el grosor o la cantidad de discos, o aumenta la altura.')
    }
    clean.discRadius = numberInRange(raw.discRadius ?? 1.5, radius + 0.1, 10, 'Radio de discos')
    clean.levels = levels
    clean.discHeight = discHeight
  }
  return clean
}

function toothToMesh(tooth: ToothMesh): MeshData {
  const positions = new Float32Array(tooth.positions.length * 3)
  for (let i = 0; i < tooth.positions.length; i++) {
    const p = tooth.positions[i]
    positions[i * 3] = p[0]
    positions[i * 3 + 1] = p[1]
    positions[i * 3 + 2] = p[2]
  }
  const indices = new Uint32Array(tooth.faces.length * 3)
  for (let i = 0; i < tooth.faces.length; i++) {
    const f = tooth.faces[i]
    indices[i * 3] = f[0]
    indices[i * 3 + 1] = f[1]
    indices[i * 3 + 2] = f[2]
  }
  return { positions, indices }
}

function finishPiece(mesh: MeshData, openMessage: string): { mesh: MeshData; topology: TopologyReport } {
  const solid = outwardMesh(weldMesh(mesh))
  const topology = requireSolid(solid, openMessage)
  if (topology.connectedComponents !== 1) {
    throw new Error(openMessage)
  }
  return { mesh: solid, topology }
}

/** Shared preview/generation closure. Serialized flags are never certificates. */
export function closeLibraryTooth(tooth: ToothMesh): ClosedToothMesh {
  const source = toothMeshFromLibrary(tooth, tooth.tooth)
  const mesh = outwardMesh(fillBoundaryLoops(toothToMesh(source)))
  const health = analyzeTopology(mesh)
  const topology = meshTopology(mesh)
  if (!health.closed || health.inconsistentEdges || health.nonManifoldVertices ||
      health.invalidFaces || health.invalidVertices || !topology.closed ||
      topology.connectedComponents !== 1 || topology.volume <= VOLUME_MIN) {
    throw new Error('La pieza de biblioteca no pudo cerrarse para generar geometría.')
  }
  const geometryValidation = validateIntersections(mesh)
  if (!geometryValidation.valid || !geometryValidation.complete || geometryValidation.scope !== 'full') {
    throw new Error('La pieza de biblioteca contiene cruces o caras inválidas; no se pudo cerrar conservando su anatomía.')
  }
  const positions: number[][] = [], faces: number[][] = []
  for (let i = 0; i < mesh.positions.length; i += 3) positions.push(Array.from(mesh.positions.subarray(i, i + 3)))
  for (let i = 0; i < mesh.indices.length; i += 3) faces.push(Array.from(mesh.indices.subarray(i, i + 3)))
  return { tooth: source.tooth, library: 'proca', positions, faces, size: source.size, closed: true, topology, geometryValidation }
}

export function buildPontico(definition: unknown, tooth: ToothMesh | null | undefined, index = 0): DesignPiece {
  const component = validatePontico(definition, index)
  if (!tooth) {
    throw new Error('Este diente no está disponible en la biblioteca local.')
  }
  const source = closeLibraryTooth(toothMeshFromLibrary(tooth, component.tooth))
  const local = toothToMesh(source)
  const position: Vec3 = [component.points[0][0], component.points[0][1], component.points[0][2] + component.elevation]
  const matrix = threeComposeMatrix(position, component.rotation, component.scale)
  const transformed: MeshData = {
    positions: applyThreeTransform(local.positions, matrix),
    indices: new Uint32Array(local.indices),
  }
  try {
    // Preserve the exact preview indices; welding after placement could merge
    // distinct cervical vertices at small scales or large translations.
    const topology = requireSolid(transformed, 'La pieza de biblioteca no pudo cerrarse para generar geometría.')
    const health = analyzeTopology(transformed)
    if (!health.closed || health.inconsistentEdges || health.nonManifoldVertices || topology.connectedComponents !== 1) throw new Error('Diente inválido tras colocarlo.')
    return {
      id: component.id,
      type: 'pontico',
      tooth: component.tooth,
      mesh: transformed,
      topology,
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (message.includes('vacía')) throw err
    throw new Error('La pieza de biblioteca no pudo cerrarse para generar geometría.')
  }
}

function geometryFromLocalAttachment(component: AditamentoComponent): THREE.BufferGeometry {
  return attachmentGeometry({
    shape: component.shape,
    points: [[0, 0, 0]],
    radius: component.radius,
    height: component.height,
    branchLength: component.branchLength,
    scale: [1, 1, 1],
    rotation: [0, 0, 0],
    discRadius: component.discRadius,
    levels: component.levels,
    discHeight: component.discHeight,
  })
}

function cylinderLocal(component: AditamentoComponent): MeshData {
  const geo = new THREE.CylinderGeometry(component.radius, component.radius, component.height, 32, 1, false)
  geo.rotateX(Math.PI / 2)
  const mesh = weldMesh(meshFromGeometry(geo))
  geo.dispose()
  return mesh
}

function stackedLocals(component: AditamentoComponent): MeshData[] {
  const levels = component.levels ?? 3
  const height = component.height
  const discHeight = Math.min(component.discHeight ?? 0.4, height / (levels * 1.5))
  const discRadius = component.discRadius ?? 1.5
  const parts = [cylinderLocal(component)]
  for (let i = 0; i < levels; i++) {
    const z = -height / 2 + discHeight / 2 + (height - discHeight) * i / (levels - 1)
    const disc = new THREE.CylinderGeometry(discRadius, discRadius, discHeight, 32, 1, false)
    disc.rotateX(Math.PI / 2)
    disc.translate(0, 0, z)
    parts.push(weldMesh(meshFromGeometry(disc)))
    disc.dispose()
  }
  return parts
}

function branchLocals(component: AditamentoComponent): MeshData[] {
  const geo = geometryFromLocalAttachment(component)
  const merged = weldMesh(meshFromGeometry(geo))
  geo.dispose()
  const vertexCount = merged.positions.length / 3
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
  for (let i = 0; i + 2 < merged.indices.length; i += 3) {
    unite(merged.indices[i], merged.indices[i + 1])
    unite(merged.indices[i + 1], merged.indices[i + 2])
  }
  const groups = new Map<number, number[]>()
  for (let i = 0; i + 2 < merged.indices.length; i += 3) {
    const root = find(merged.indices[i])
    let faces = groups.get(root)
    if (!faces) {
      faces = []
      groups.set(root, faces)
    }
    faces.push(merged.indices[i], merged.indices[i + 1], merged.indices[i + 2])
  }
  const shells: MeshData[] = []
  for (const faces of groups.values()) {
    const remap = new Map<number, number>()
    const positions: number[] = []
    const indices: number[] = []
    for (const vertex of faces) {
      let id = remap.get(vertex)
      if (id === undefined) {
        id = positions.length / 3
        remap.set(vertex, id)
        const base = vertex * 3
        positions.push(merged.positions[base], merged.positions[base + 1], merged.positions[base + 2])
      }
      indices.push(id)
    }
    shells.push(outwardMesh(weldMesh({ positions: new Float32Array(positions), indices: new Uint32Array(indices) })))
  }
  return shells
}

async function unionAttachment(parts: MeshData[], id: string): Promise<MeshData> {
  if (parts.length === 1) return parts[0]
  try {
    return outwardMesh(await unionMeshes(parts.map((part) => outwardMesh(part))))
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new Error(
      `El componente ${id} no está cerrado. Revisa su contorno. Detalle: la unión Manifold del aditamento falló (${detail}).`,
    )
  }
}

function placeAttachment(local: MeshData, component: AditamentoComponent): MeshData {
  const matrix = threeComposeMatrix(component.points[0], component.rotation, component.scale)
  return {
    positions: applyThreeTransform(local.positions, matrix),
    indices: new Uint32Array(local.indices),
  }
}

export async function buildAditamento(definition: unknown, index = 0): Promise<DesignPiece> {
  const component = validateAditamento(definition, index)
  const openMessage = `El componente ${component.id} no está cerrado. Revisa su contorno.`
  let local: MeshData
  if (component.shape === 'cylinder') {
    local = cylinderLocal(component)
  } else if (component.shape === 'stacked') {
    local = await unionAttachment(stackedLocals(component), component.id)
  } else {
    local = await unionAttachment(branchLocals(component), component.id)
  }
  const placed = placeAttachment(local, component)
  const finished = finishPiece(placed, openMessage)
  return {
    id: component.id,
    type: 'aditamento',
    shape: component.shape,
    mesh: finished.mesh,
    topology: finished.topology,
  }
}

function toothCatalogGet(
  catalog: ReadonlyMap<string, ToothMesh> | Record<string, ToothMesh> | undefined,
  tooth: string,
): ToothMesh | undefined {
  if (!catalog) return undefined
  if (catalog instanceof Map) return catalog.get(tooth)
  return catalog[tooth]
}

export async function buildPonticosYAditamentos(
  components: unknown[],
  teeth?: ReadonlyMap<string, ToothMesh> | Record<string, ToothMesh>,
): Promise<PonticosResult> {
  if (!Array.isArray(components) || components.length > 100) {
    throw new Error('Se admiten hasta 100 componentes.')
  }
  const pieces: DesignPiece[] = []
  const ids = new Set<string>()
  const warnings: string[] = []
  let pontics = 0
  let attachments = 0
  for (let i = 0; i < components.length; i++) {
    const raw = components[i]
    if (!raw || typeof raw !== 'object') continue
    const type = (raw as { type?: unknown }).type
    const stage = (raw as { stage?: unknown }).stage
    if (type !== 'pontico' && type !== 'aditamento') continue
    if (stage === 'terminacion') continue
    if (type === 'pontico') {
      const component = validatePontico(raw, i)
      if (ids.has(component.id)) throw new Error('Los identificadores de componentes deben ser únicos.')
      ids.add(component.id)
      pieces.push(buildPontico(component, toothCatalogGet(teeth, component.tooth), i))
      pontics++
    } else {
      const component = validateAditamento(raw, i)
      if (ids.has(component.id)) throw new Error('Los identificadores de componentes deben ser únicos.')
      ids.add(component.id)
      pieces.push(await buildAditamento(component, i))
      attachments++
    }
  }
  return {
    pieces,
    warnings,
    metrics: {
      components: {
        count: pieces.length,
        pieces: pieces.length,
        pontics,
        attachments,
        surface: 'alivio',
        millimetres: true,
        remesh: false,
        solver: 'manifold-3d',
        rotation: "THREE.Euler(x,y,z,'XYZ')",
        voxelRemesh: false,
      },
    },
  }
}

export function mergeDesignPieces(pieces: DesignPiece[]): MeshData {
  if (!pieces.length) throw new Error('Añade al menos un componente para construir el diseño.')
  return mergeMeshes(pieces.map((piece) => cloneMesh(piece.mesh)))
}
