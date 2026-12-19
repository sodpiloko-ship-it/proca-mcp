// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/**
 * Limpieza de Original: recorte (model_trim) y reparación (model_repair).
 *
 * Módulo autónomo para el worker nativo. Sin disco, sin estado global.
 * Geometría de recorte alineada con public/model-trim.js (lo que se ve es lo que se fabrica).
 * Huecos y Curita alineados con engine/model_repair.py; Curita usa repairPaintedRegion.
 *
 * planeCut de PROCA D tapa el corte (addPlaneCap + healCutGeometry cierra lazos ≤20).
 * El contrato deja el margen ABIERTO, así que el recorte recorta sin tapa.
 */
import * as THREE from 'three'
import { compileTrimRegion } from '../../../../../public/model-trim.js'
import { triangulateLoopZipper } from '../../../core/src/mesh/ops/holes'
import { repairPaintedRegion } from '../../../core/src/mesh/ops/repairRegion'
import { unionMeshes } from '../../../core/src/geometry/manifold'
import { buildEdgeTable, countDuplicatePositions } from './topologia-rapida'
import { smoothOpenEdges } from './edge-smoothing'
import { regularizeOpenBoundaries, boundaryRegularizationOptions } from './boundary-regularization'
import { validateIntersections } from './geometry-validator'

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

export type LimpiezaResult = {
  original: MeshData
  source: MeshData
  metrics: Record<string, unknown>
  warnings: string[]
  topology: TopologyReport
}

export type PlaneCut = {
  kind: 'plane'
  normal: [number, number, number]
  constant: number
  remove: 'positive' | 'negative'
  cap: false
}

export type PolygonCut = {
  kind: 'polygon'
  points: [number, number][]
  viewProjection: number[]
  remove: 'inside' | 'outside'
  cap: false
}

export type BatchCut = { kind: 'batch'; cuts: Array<PlaneCut | PolygonCut>; cap: false }
export type ValidatedCut = PlaneCut | PolygonCut | BatchCut

export type HolesRepair = { kind: 'holes'; diameter: number }
export type PatchTrianglesRepair = { kind: 'patch'; triangles: number[][]; voxel: number }
export type PatchSphereRepair = {
  kind: 'patch'
  center: [number, number, number]
  radius: number
  voxel: number
}
export type ValidatedRepair = HolesRepair | PatchTrianglesRepair | PatchSphereRepair | { kind: 'smooth_edges'; passes: number } | { kind: 'regularize_edges'; maxDeviation: number; featureSize: number }

/** Tiempos por paso en ms (se acumulan; viajan en metrics.model_trim.timings). */
export type Timings = Record<string, number>

function lap(timings: Timings | undefined, label: string, since: number): number {
  const now = performance.now()
  if (timings) timings[label] = Math.round(((timings[label] ?? 0) + (now - since)) * 10) / 10
  return now
}

const EPS = 1e-8
const PLANE_EPS = 1e-8
const WELD_INV = 1e7

function finite(value: unknown, label: string, limit = 1e9): number {
  if (typeof value === 'boolean' || typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > limit) {
    throw new Error('Coordenada no válida para ' + label + '.')
  }
  return value
}

function orient2(a: [number, number], b: [number, number], c: [number, number]): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

function onSegment2(a: [number, number], b: [number, number], p: [number, number], epsilon = 1e-9): boolean {
  return (
    Math.abs(orient2(a, b, p)) <= epsilon &&
    Math.min(a[0], b[0]) - epsilon <= p[0] &&
    p[0] <= Math.max(a[0], b[0]) + epsilon &&
    Math.min(a[1], b[1]) - epsilon <= p[1] &&
    p[1] <= Math.max(a[1], b[1]) + epsilon
  )
}

function crossing(a: [number, number], b: [number, number], c: [number, number], d: [number, number]): boolean {
  const abC = orient2(a, b, c)
  const abD = orient2(a, b, d)
  const cdA = orient2(c, d, a)
  const cdB = orient2(c, d, b)
  return (
    (abC * abD < 0 && cdA * cdB < 0) ||
    onSegment2(a, b, c) ||
    onSegment2(a, b, d) ||
    onSegment2(c, d, a) ||
    onSegment2(c, d, b)
  )
}

function numberInRange(value: unknown, low: number, high: number): number {
  if (typeof value === 'boolean' || typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high) {
    throw new Error('Medida de reparación no válida.')
  }
  return value
}

function cameraIsValid(matrix: number[]): boolean {
  const rows = [
    [matrix[0], matrix[4], matrix[8], matrix[12]],
    [matrix[1], matrix[5], matrix[9], matrix[13]],
    [matrix[2], matrix[6], matrix[10], matrix[14]],
    [matrix[3], matrix[7], matrix[11], matrix[15]],
  ]
  for (let column = 0; column < 4; column++) {
    let pivot = column
    for (let r = column + 1; r < 4; r++) if (Math.abs(rows[r][column]) > Math.abs(rows[pivot][column])) pivot = r
    if (Math.abs(rows[pivot][column]) < 1e-12) return false
    if (pivot !== column) {
      const tmp = rows[column]
      rows[column] = rows[pivot]
      rows[pivot] = tmp
    }
    for (let r = column + 1; r < 4; r++) {
      const scale = rows[r][column] / rows[column][column]
      for (let c = column; c < 4; c++) rows[r][c] -= scale * rows[column][c]
    }
  }
  return true
}

export function validateCut(value: unknown): ValidatedCut {
  if (!value || typeof value !== 'object' || !('kind' in value)) {
    throw new Error('Selecciona corte por plano o lazo.')
  }
  const raw = value as Record<string, unknown>
  if (raw.kind !== 'plane' && raw.kind !== 'polygon' && raw.kind !== 'batch') {
    throw new Error('Selecciona corte por plano o lazo.')
  }
  if (raw.cap !== undefined && raw.cap !== null && raw.cap !== false) {
    throw new Error('El recorte deja el margen abierto; ciérralo después en Original.')
  }
  if (raw.kind === 'batch') {
    const cuts = raw.cuts
    if (!Array.isArray(cuts) || cuts.length < 1 || cuts.length > 64) {
      throw new Error('Selecciona entre 1 y 64 zonas de corte.')
    }
    if (cuts.some((c) => !c || typeof c !== 'object' || (c as { kind?: string }).kind === 'batch')) {
      throw new Error('Las zonas de corte deben ser planos o lazos.')
    }
    return { kind: 'batch', cuts: cuts.map((c) => validateCut(c) as PlaneCut | PolygonCut), cap: false }
  }
  if (raw.kind === 'plane') {
    const remove = raw.remove
    if (remove !== 'positive' && remove !== 'negative') throw new Error('Selecciona el lado que deseas quitar.')
    const nraw = raw.normal
    if (!Array.isArray(nraw) || nraw.length !== 3) throw new Error('El plano necesita una normal XYZ.')
    const normal = [finite(nraw[0], 'normal'), finite(nraw[1], 'normal'), finite(nraw[2], 'normal')] as [number, number, number]
    const length = Math.hypot(normal[0], normal[1], normal[2])
    if (length < 1e-9) throw new Error('El plano de corte no tiene dirección.')
    return {
      kind: 'plane',
      normal: [normal[0] / length, normal[1] / length, normal[2] / length],
      constant: finite(raw.constant, 'plano') / length,
      remove,
      cap: false,
    }
  }
  const remove = raw.remove
  if (remove !== 'inside' && remove !== 'outside') throw new Error('Selecciona interior o exterior del lazo.')
  const praw = raw.points
  if (!Array.isArray(praw) || praw.length < 3 || praw.length > 65) {
    throw new Error('El lazo requiere entre 3 y 64 puntos.')
  }
  const points: [number, number][] = []
  for (const point of praw) {
    if (!Array.isArray(point) || point.length !== 2) throw new Error('El lazo necesita puntos de pantalla XY.')
    points.push([finite(point[0], 'lazo', 4), finite(point[1], 'lazo', 4)])
  }
  if (points[0][0] === points[points.length - 1][0] && points[0][1] === points[points.length - 1][1]) points.pop()
  if (points.length < 3 || points.length > 64) throw new Error('El lazo requiere entre 3 y 64 puntos.')
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-7) throw new Error('Separa los puntos consecutivos del lazo.')
    for (let j = i + 2; j < points.length; j++) {
      if (i === 0 && j === points.length - 1) continue
      if (crossing(a, b, points[j], points[(j + 1) % points.length])) {
        throw new Error('El lazo se cruza; dibuja un contorno simple.')
      }
    }
  }
  let area = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    area += a[0] * b[1] - a[1] * b[0]
  }
  if (Math.abs(area) < 1e-8) throw new Error('El lazo debe encerrar una superficie.')
  const matrix = raw.viewProjection
  if (!Array.isArray(matrix) || matrix.length !== 16) throw new Error('Falta la cámara del lazo.')
  const viewProjection = matrix.map((v) => finite(v, 'cámara'))
  if (!cameraIsValid(viewProjection)) throw new Error('La cámara del lazo no es válida.')
  return { kind: 'polygon', points, viewProjection, remove, cap: false }
}

export function validateRepair(value: unknown): ValidatedRepair {
  if (!value || typeof value !== 'object' || !('kind' in value)) {
    throw new Error('Selecciona Huecos o Curita.')
  }
  const raw = value as Record<string, unknown>
  if (raw.kind === 'regularize_edges') return { kind: 'regularize_edges', ...boundaryRegularizationOptions(raw) }
  if (raw.kind === 'smooth_edges') {
    const passes = numberInRange(raw.passes ?? 8, 1, 24)
    if (!Number.isInteger(passes)) throw new Error('Pasadas de borde no válidas.')
    return { kind: 'smooth_edges', passes }
  }
  if (raw.kind !== 'holes' && raw.kind !== 'patch') throw new Error('Selecciona Huecos, Curita o Suavizado de bordes.')
  if (raw.kind === 'holes') return { kind: 'holes', diameter: numberInRange(raw.diameter ?? 5, 0.1, 200) }
  if ('triangles' in raw) {
    const triangles = raw.triangles
    if (!Array.isArray(triangles) || triangles.length === 0 || triangles.length > 1_500_000) {
      throw new Error('Pinta un área de Curita antes de aceptar.')
    }
    const clean: number[][] = []
    const seen = new Set<string>()
    for (const triangle of triangles) {
      if (
        !Array.isArray(triangle) ||
        triangle.length !== 3 ||
        triangle.some((index) => typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 4294967295) ||
        new Set(triangle).size !== 3
      ) {
        throw new Error('La máscara de Curita contiene un triángulo no válido.')
      }
      const key = [triangle[0], triangle[1], triangle[2]].sort((a, b) => a - b).join(':')
      if (!seen.has(key)) {
        seen.add(key)
        clean.push([triangle[0], triangle[1], triangle[2]])
      }
    }
    return { kind: 'patch', triangles: clean, voxel: numberInRange(raw.voxel ?? 0.2, 0.05, 1) }
  }
  const center = raw.center
  if (!Array.isArray(center) || center.length !== 3) throw new Error('Marca un punto sobre Original.')
  return {
    kind: 'patch',
    center: [numberInRange(center[0], -2000, 2000), numberInRange(center[1], -2000, 2000), numberInRange(center[2], -2000, 2000)],
    radius: numberInRange(raw.radius, 0.1, 30),
    voxel: numberInRange(raw.voxel ?? 0.2, 0.05, 1),
  }
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

function weldKey3(x: number, y: number, z: number): string {
  return `${Math.round(x * WELD_INV)}:${Math.round(y * WELD_INV)}:${Math.round(z * WELD_INV)}`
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
  const usedVertices = new Uint8Array(vertexCount)
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const a = mesh.indices[i]
    const b = mesh.indices[i + 1]
    const c = mesh.indices[i + 2]
    if (a < vertexCount) usedVertices[a] = 1
    if (b < vertexCount) usedVertices[b] = 1
    if (c < vertexCount) usedVertices[c] = 1
  }
  const edges = buildEdgeTable(mesh.indices, false)
  let openEdges = 0
  let nonManifoldEdges = 0
  for (let e = 0; e < edges.size; e++) {
    const count = edges.count[e]
    if (count === 1) openEdges++
    else if (count > 2) nonManifoldEdges++
  }
  const duplicatePositions = countDuplicatePositions(mesh.positions)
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

function cloneMesh(mesh: MeshData): MeshData {
  return { positions: new Float32Array(mesh.positions), indices: new Uint32Array(mesh.indices) }
}

function surfaceArea(mesh: MeshData): number {
  const p = mesh.positions
  const idx = mesh.indices
  let area = 0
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
    area += 0.5 * Math.sqrt(nx * nx + ny * ny + nz * nz)
  }
  return area
}

/** Clave numerica de arista no dirigida (ids < 2^26): sustituye a las claves de texto `${a}:${b}`. */
const EDGE_KEY_BASE = 67108864

function numericEdgeKey(a: number, b: number): number {
  return a < b ? a * EDGE_KEY_BASE + b : b * EDGE_KEY_BASE + a
}

/**
 * Compacta una lista de caras sobre `positions` (ids < vertexCount) + `extra` (ids >= vertexCount,
 * coordenadas en doble precision). Orden de vertices = primera aparicion; descarta caras degeneradas.
 */
function compactTyped(
  positions: ArrayLike<number>,
  vertexCount: number,
  extra: number[],
  faces: ArrayLike<number>,
  faceIndexCount: number,
): MeshData {
  const total = vertexCount + extra.length / 3
  const remap = new Int32Array(total).fill(-1)
  const outPositions = new Float32Array(total * 3)
  const outIndices = new Uint32Array(faceIndexCount)
  let vertices = 0
  let written = 0
  for (let i = 0; i + 2 < faceIndexCount; i += 3) {
    const a = faces[i]
    const b = faces[i + 1]
    const c = faces[i + 2]
    if (a === b || b === c || c === a) continue
    for (let k = 0; k < 3; k++) {
      const id = k === 0 ? a : k === 1 ? b : c
      let mapped = remap[id]
      if (mapped < 0) {
        mapped = vertices++
        remap[id] = mapped
        if (id < vertexCount) {
          outPositions[mapped * 3] = positions[id * 3]
          outPositions[mapped * 3 + 1] = positions[id * 3 + 1]
          outPositions[mapped * 3 + 2] = positions[id * 3 + 2]
        } else {
          const base = (id - vertexCount) * 3
          outPositions[mapped * 3] = extra[base]
          outPositions[mapped * 3 + 1] = extra[base + 1]
          outPositions[mapped * 3 + 2] = extra[base + 2]
        }
      }
      outIndices[written + k] = mapped
    }
    written += 3
  }
  return { positions: outPositions.slice(0, vertices * 3), indices: outIndices.slice(0, written) }
}

function clipOpenByPlane(mesh: MeshData, plane: THREE.Plane, keepPositive: boolean): MeshData {
  const pos = mesh.positions
  const idx = mesh.indices
  const V = Math.floor(pos.length / 3)
  const nx = plane.normal.x
  const ny = plane.normal.y
  const nz = plane.normal.z
  const constant = plane.constant
  const dist = new Float64Array(V)
  let hasStrictPositive = false
  let hasStrictNegative = false
  for (let v = 0; v < V; v++) {
    const d = nx * pos[v * 3] + ny * pos[v * 3 + 1] + nz * pos[v * 3 + 2] + constant
    dist[v] = d
    if (d > PLANE_EPS) hasStrictPositive = true
    else if (d < -PLANE_EPS) hasStrictNegative = true
  }
  if ((keepPositive && !hasStrictPositive) || (!keepPositive && !hasStrictNegative)) {
    return { positions: new Float32Array(0), indices: new Uint32Array(0) }
  }
  const out = new Uint32Array(idx.length * 2)
  let written = 0
  const extra: number[] = []
  const weld = new Map<string, number>()
  const weldPoint = (x: number, y: number, z: number): number => {
    const key = weldKey3(x, y, z)
    const found = weld.get(key)
    if (found !== undefined) return found
    const id = V + extra.length / 3
    weld.set(key, id)
    extra.push(x, y, z)
    return id
  }
  const ids = new Int32Array(3)
  const cx = new Float64Array(3)
  const cy = new Float64Array(3)
  const cz = new Float64Array(3)
  const cd = new Float64Array(3)
  const poly = new Int32Array(4)
  const px = new Float64Array(4)
  const py = new Float64Array(4)
  const pz = new Float64Array(4)
  for (let i = 0; i + 2 < idx.length; i += 3) {
    ids[0] = idx[i]
    ids[1] = idx[i + 1]
    ids[2] = idx[i + 2]
    for (let k = 0; k < 3; k++) {
      cd[k] = dist[ids[k]]
      cx[k] = pos[ids[k] * 3]
      cy[k] = pos[ids[k] * 3 + 1]
      cz[k] = pos[ids[k] * 3 + 2]
    }
    if (Math.abs(cd[0]) <= PLANE_EPS && Math.abs(cd[1]) <= PLANE_EPS && Math.abs(cd[2]) <= PLANE_EPS) {
      const ux = cx[1] - cx[0]
      const uy = cy[1] - cy[0]
      const uz = cz[1] - cz[0]
      const vx = cx[2] - cx[0]
      const vy = cy[2] - cy[0]
      const vz = cz[2] - cz[0]
      const dot = (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz
      if (Math.abs(dot) > 1e-12 && (keepPositive ? dot > 0 : dot < 0)) {
        if (ids[0] !== ids[1] && ids[1] !== ids[2] && ids[2] !== ids[0]) {
          out[written++] = ids[0]
          out[written++] = ids[1]
          out[written++] = ids[2]
        }
      }
      continue
    }
    let inside = 0
    for (let k = 0; k < 3; k++) if (keepPositive ? cd[k] >= -PLANE_EPS : cd[k] <= PLANE_EPS) inside++
    if (inside === 0) continue
    if (inside === 3) {
      if (ids[0] !== ids[1] && ids[1] !== ids[2] && ids[2] !== ids[0]) {
        out[written++] = ids[0]
        out[written++] = ids[1]
        out[written++] = ids[2]
      }
      continue
    }
    // Un punto de corte puede caer (dentro de 1e-7) sobre un vertice del propio triangulo cuando este
    // casi toca el plano: se registra primero para soldarlo con ese vertice y no duplicarlo.
    for (let k = 0; k < 3; k++) {
      const key = weldKey3(cx[k], cy[k], cz[k])
      if (!weld.has(key)) weld.set(key, ids[k])
    }
    let count = 0
    for (let a = 2, b = 0; b < 3; a = b++) {
      const da = cd[a]
      const db = cd[b]
      const ina = keepPositive ? da >= -PLANE_EPS : da <= PLANE_EPS
      const inb = keepPositive ? db >= -PLANE_EPS : db <= PLANE_EPS
      if (ina && inb) {
        poly[count] = ids[b]
        count++
      } else if (ina !== inb) {
        const t = da / (da - db)
        const k = count++
        poly[k] = -1
        px[k] = cx[a] + (cx[b] - cx[a]) * t
        py[k] = cy[a] + (cy[b] - cy[a]) * t
        pz[k] = cz[a] + (cz[b] - cz[a]) * t
        if (inb) {
          poly[count] = ids[b]
          count++
        }
      }
    }
    if (count < 3) continue
    for (let k = 0; k < count; k++) if (poly[k] < 0) poly[k] = weldPoint(px[k], py[k], pz[k])
    for (let k = 1; k + 1 < count; k++) {
      const a = poly[0]
      const b = poly[k]
      const c = poly[k + 1]
      if (a === b || b === c || c === a) continue
      out[written++] = a
      out[written++] = b
      out[written++] = c
    }
  }
  return compactTyped(pos, V, extra, out, written)
}

function lassoEdgePlane(a: [number, number], b: [number, number], viewProjection: THREE.Matrix4): THREE.Plane {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const equation = new THREE.Vector4(-dy, dx, 0, dy * a[0] - dx * a[1]).applyMatrix4(viewProjection.clone().transpose())
  const length = Math.hypot(equation.x, equation.y, equation.z)
  if (length < 1e-10) throw new Error('Un borde del lazo no define un plano válido.')
  return new THREE.Plane(new THREE.Vector3(equation.x / length, equation.y / length, equation.z / length), equation.w / length)
}

function pointOnSegment3(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): number | null {
  const ux = bx - ax
  const uy = by - ay
  const uz = bz - az
  const vx = px - ax
  const vy = py - ay
  const vz = pz - az
  const denom = ux * ux + uy * uy + uz * uz
  if (denom < 1e-20) return null
  const t = (ux * vx + uy * vy + uz * vz) / denom
  if (t <= 1e-6 || t >= 1 - 1e-6) return null
  const dx = ax + ux * t - px
  const dy = ay + uy * t - py
  const dz = az + uz * t - pz
  if (dx * dx + dy * dy + dz * dz > 1e-10) return null
  return t
}

/**
 * Recorte por lazo de pantalla, margen abierto.
 *
 * Mismo resultado geometrico que la version original (partir las caras que cruza el lazo con los
 * planos de sus segmentos, clasificar por centroide, coser las uniones en T contra las caras
 * conservadas), pero en O(caras + frontera x segmentos):
 *  - NDC y cajas en Float64Array; las caras fuera de la caja del lazo no tocan ningun segmento;
 *  - solo se parten y se sueldan los vertices de las caras de frontera (miles, no cientos de miles);
 *  - cada vertice nuevo se asigna a la arista ORIGINAL de la cara que lo creo (arista anfitriona) y
 *    solo se cose la cara conservada que comparte esa arista (nada de buscar en todas las caras);
 *  - claves numericas en lugar de texto.
 * A diferencia de la original, la costura parte la cara conservada por TODAS sus aristas con vertices
 * nuevos (antes solo por la primera, dejando una union en T).
 */
function trimLasso(mesh: MeshData, cut: PolygonCut, timings?: Timings): MeshData {
  let t0 = performance.now()
  const matrix = new THREE.Matrix4().fromArray(cut.viewProjection)
  const m = matrix.elements
  const P = mesh.positions
  const I = mesh.indices
  const V = Math.floor(P.length / 3)
  const F = Math.floor(I.length / 3)
  if (V + 1 >= EDGE_KEY_BASE) throw new Error('La malla es demasiado grande para recortar.')
  const ndcX = new Float64Array(V)
  const ndcY = new Float64Array(V)
  for (let v = 0; v < V; v++) {
    const x = P[v * 3]
    const y = P[v * 3 + 1]
    const z = P[v * 3 + 2]
    const w = m[3] * x + m[7] * y + m[11] * z + m[15]
    if (w <= 1e-8) throw new Error('Coloca todo el modelo delante de la cámara antes de recortar.')
    ndcX[v] = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w
    ndcY[v] = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w
  }
  t0 = lap(timings, 'lazo.proyectar', t0)

  // Lazo en arreglos tipados + cajas por segmento (misma tolerancia que triangleCrossesSegment).
  const n = cut.points.length
  const lx = new Float64Array(n)
  const ly = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    lx[i] = cut.points[i][0]
    ly[i] = cut.points[i][1]
  }
  const segLeft = new Float64Array(n)
  const segRight = new Float64Array(n)
  const segBottom = new Float64Array(n)
  const segTop = new Float64Array(n)
  const segDx = new Float64Array(n)
  const segDy = new Float64Array(n)
  let boxMinX = Infinity
  let boxMaxX = -Infinity
  let boxMinY = Infinity
  let boxMaxY = -Infinity
  for (let i = 0; i < n; i++) {
    const j = i + 1 === n ? 0 : i + 1
    segLeft[i] = Math.min(lx[i], lx[j]) - 1e-9
    segRight[i] = Math.max(lx[i], lx[j]) + 1e-9
    segBottom[i] = Math.min(ly[i], ly[j]) - 1e-9
    segTop[i] = Math.max(ly[i], ly[j]) + 1e-9
    segDx[i] = lx[j] - lx[i]
    segDy[i] = ly[j] - ly[i]
    if (lx[i] < boxMinX) boxMinX = lx[i]
    if (lx[i] > boxMaxX) boxMaxX = lx[i]
    if (ly[i] < boxMinY) boxMinY = ly[i]
    if (ly[i] > boxMaxY) boxMaxY = ly[i]
  }
  // Margen 1e-7 = la tolerancia de pointInPolygon sobre el borde.
  boxMinX -= 1e-7
  boxMaxX += 1e-7
  boxMinY -= 1e-7
  boxMaxY += 1e-7
  // Idem pointInPolygon de core/mesh/ops/cut.ts (borde incluido) con arreglos tipados.
  const pointInside = (x: number, y: number): boolean => {
    let inside = false
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = lx[i]
      const yi = ly[i]
      const xj = lx[j]
      const yj = ly[j]
      const cross = (xi - xj) * (y - yj) - (yi - yj) * (x - xj)
      if (
        Math.abs(cross) <= 1e-7 &&
        x >= Math.min(xj, xi) - 1e-7 &&
        x <= Math.max(xj, xi) + 1e-7 &&
        y >= Math.min(yj, yi) - 1e-7 &&
        y <= Math.max(yj, yi) + 1e-7
      ) {
        return true
      }
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
    }
    return inside
  }

  // 0 = descartar · 1 = conservar · 2 = frontera (el lazo la cruza)
  const state = new Uint8Array(F)
  const removeInterior = cut.remove === 'inside'
  let keepCount = 0
  for (let f = 0; f < F; f++) {
    const ia = I[f * 3]
    const ib = I[f * 3 + 1]
    const ic = I[f * 3 + 2]
    const ax = ndcX[ia]
    const ay = ndcY[ia]
    const bx = ndcX[ib]
    const by = ndcY[ib]
    const cx = ndcX[ic]
    const cy = ndcY[ic]
    const fMinX = Math.min(ax, bx, cx)
    const fMaxX = Math.max(ax, bx, cx)
    const fMinY = Math.min(ay, by, cy)
    const fMaxY = Math.max(ay, by, cy)
    let interior = false
    if (fMaxX >= boxMinX && fMinX <= boxMaxX && fMaxY >= boxMinY && fMinY <= boxMaxY) {
      let crosses = false
      for (let i = 0; i < n; i++) {
        if (fMaxX < segLeft[i] || fMinX > segRight[i]) continue
        if (fMaxY < segBottom[i] || fMinY > segTop[i]) continue
        const px = lx[i]
        const py = ly[i]
        const sa = segDx[i] * (ay - py) - segDy[i] * (ax - px)
        const sb = segDx[i] * (by - py) - segDy[i] * (bx - px)
        const sc = segDx[i] * (cy - py) - segDy[i] * (cx - px)
        const minSide = Math.min(sa, sb, sc)
        const maxSide = Math.max(sa, sb, sc)
        if (minSide <= 1e-9 && maxSide >= -1e-9) {
          crosses = true
          break
        }
      }
      if (crosses) {
        state[f] = 2
        continue
      }
      interior = pointInside((ax + bx + cx) / 3, (ay + by + cy) / 3)
    }
    if (interior === removeInterior) continue
    state[f] = 1
    keepCount++
  }
  t0 = lap(timings, 'lazo.clasificar', t0)

  // Soldadura solo con los vertices de las caras de frontera (las demas no se parten).
  const seed = new Uint8Array(V)
  let localFaces: number[] = []
  let localParent: number[] = []
  for (let f = 0; f < F; f++) {
    if (state[f] !== 2) continue
    const ia = I[f * 3]
    const ib = I[f * 3 + 1]
    const ic = I[f * 3 + 2]
    seed[ia] = 1
    seed[ib] = 1
    seed[ic] = 1
    localFaces.push(ia, ib, ic)
    localParent.push(f)
  }
  const weld = new Map<string, number>()
  for (let v = 0; v < V; v++) {
    if (seed[v]) weld.set(weldKey3(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]), v)
  }
  const extra: number[] = [] // coordenadas de los vertices nuevos (id = V + k)
  const coordX = (id: number): number => (id < V ? P[id * 3] : extra[(id - V) * 3])
  const coordY = (id: number): number => (id < V ? P[id * 3 + 1] : extra[(id - V) * 3 + 1])
  const coordZ = (id: number): number => (id < V ? P[id * 3 + 2] : extra[(id - V) * 3 + 2])
  const weldPoint = (x: number, y: number, z: number): number => {
    const key = weldKey3(x, y, z)
    const found = weld.get(key)
    if (found !== undefined) return found
    const id = V + extra.length / 3
    weld.set(key, id)
    extra.push(x, y, z)
    return id
  }

  const planes = cut.points.map((p, i) => lassoEdgePlane(p, cut.points[(i + 1) % n], matrix))
  const tri = new Int32Array(3)
  const tx = new Float64Array(3)
  const ty = new Float64Array(3)
  const tz = new Float64Array(3)
  const td = new Float64Array(3)
  const poly = new Int32Array(4)
  const polyX = new Float64Array(4)
  const polyY = new Float64Array(4)
  const polyZ = new Float64Array(4)
  // Recorta el triangulo cargado en tri/tx/ty/tz/td contra un semiespacio; deja el poligono en poly*.
  const clipHalf = (keepPositive: boolean): number => {
    let count = 0
    for (let a = 2, b = 0; b < 3; a = b++) {
      const da = td[a]
      const db = td[b]
      const ina = keepPositive ? da >= -PLANE_EPS : da <= PLANE_EPS
      const inb = keepPositive ? db >= -PLANE_EPS : db <= PLANE_EPS
      if (ina && inb) {
        poly[count] = tri[b]
        count++
      } else if (ina !== inb) {
        const t = da / (da - db)
        const k = count++
        poly[k] = -1
        polyX[k] = tx[a] + (tx[b] - tx[a]) * t
        polyY[k] = ty[a] + (ty[b] - ty[a]) * t
        polyZ[k] = tz[a] + (tz[b] - tz[a]) * t
        if (inb) {
          poly[count] = tri[b]
          count++
        }
      }
    }
    return count
  }
  const fan = (count: number, parent: number, outFaces: number[], outParent: number[]): void => {
    if (count < 3) return
    for (let k = 0; k < count; k++) if (poly[k] < 0) poly[k] = weldPoint(polyX[k], polyY[k], polyZ[k])
    for (let k = 1; k + 1 < count; k++) {
      const a = poly[0]
      const b = poly[k]
      const c = poly[k + 1]
      if (a === b || b === c || c === a) continue
      outFaces.push(a, b, c)
      outParent.push(parent)
    }
  }
  for (const plane of planes) {
    const nextFaces: number[] = []
    const nextParent: number[] = []
    const pnx = plane.normal.x
    const pny = plane.normal.y
    const pnz = plane.normal.z
    const pc = plane.constant
    for (let i = 0; i + 2 < localFaces.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const id = localFaces[i + k]
        tri[k] = id
        tx[k] = coordX(id)
        ty[k] = coordY(id)
        tz[k] = coordZ(id)
        td[k] = pnx * tx[k] + pny * ty[k] + pnz * tz[k] + pc
      }
      const parent = localParent[i / 3]
      if (
        (td[0] >= -PLANE_EPS && td[1] >= -PLANE_EPS && td[2] >= -PLANE_EPS) ||
        (td[0] <= PLANE_EPS && td[1] <= PLANE_EPS && td[2] <= PLANE_EPS)
      ) {
        nextFaces.push(tri[0], tri[1], tri[2])
        nextParent.push(parent)
        continue
      }
      const before = nextFaces.length
      fan(clipHalf(true), parent, nextFaces, nextParent)
      fan(clipHalf(false), parent, nextFaces, nextParent)
      if (nextFaces.length === before) {
        nextFaces.push(tri[0], tri[1], tri[2])
        nextParent.push(parent)
      }
    }
    localFaces = nextFaces
    localParent = nextParent
    if (V + extra.length / 3 + localFaces.length / 3 > 3_000_000) {
      throw new Error('El lazo genera demasiadas caras. Usa menos puntos.')
    }
  }
  t0 = lap(timings, 'lazo.partir', t0)

  const shouldRemove = compileTrimRegion(cut) as (p: { x: number; y: number; z: number }) => boolean
  const keptLocal: number[] = []
  const keptLocalParent: number[] = []
  const center = { x: 0, y: 0, z: 0 }
  for (let i = 0; i + 2 < localFaces.length; i += 3) {
    const ia = localFaces[i]
    const ib = localFaces[i + 1]
    const ic = localFaces[i + 2]
    center.x = (coordX(ia) + coordX(ib) + coordX(ic)) / 3
    center.y = (coordY(ia) + coordY(ib) + coordY(ic)) / 3
    center.z = (coordZ(ia) + coordZ(ib) + coordZ(ic)) / 3
    if (!shouldRemove(center)) {
      keptLocal.push(ia, ib, ic)
      keptLocalParent.push(localParent[i / 3])
    }
  }
  t0 = lap(timings, 'lazo.clasificarLocales', t0)

  // Arista anfitriona: cada vertice nuevo de una subcara conservada que cae sobre una arista ORIGINAL
  // de su cara de frontera. Solo esas aristas pueden dejar una union en T con una cara conservada.
  const midsByEdge = new Map<number, number[]>()
  const hostVertex = new Uint8Array(V)
  if (extra.length > 0) {
    for (let i = 0; i + 2 < keptLocal.length; i += 3) {
      const parent = keptLocalParent[i / 3]
      for (let k = 0; k < 3; k++) {
        const vtx = keptLocal[i + k]
        if (vtx < V) continue
        for (let e = 0; e < 3; e++) {
          const u = I[parent * 3 + e]
          const w = I[parent * 3 + ((e + 1) % 3)]
          const t = pointOnSegment3(
            coordX(vtx), coordY(vtx), coordZ(vtx),
            P[u * 3], P[u * 3 + 1], P[u * 3 + 2],
            P[w * 3], P[w * 3 + 1], P[w * 3 + 2],
          )
          if (t === null) continue
          const key = numericEdgeKey(u, w)
          const list = midsByEdge.get(key)
          if (!list) midsByEdge.set(key, [vtx])
          else if (!list.includes(vtx)) list.push(vtx)
          hostVertex[u] = 1
          hostVertex[w] = 1
        }
      }
    }
  }
  t0 = lap(timings, 'lazo.buscarUniones', t0)

  let extraFaces = 0
  for (const list of midsByEdge.values()) extraFaces += list.length
  const out = new Uint32Array((keepCount + extraFaces) * 3 + keptLocal.length)
  let written = 0
  const pending: number[] = []
  const corner = [0, 0, 0]
  // Parte una cara conservada por cada una de sus aristas que tenga vertices nuevos encima.
  const stitchFace = (a0: number, b0: number, c0: number): void => {
    pending.push(a0, b0, c0)
    while (pending.length) {
      corner[2] = pending.pop() as number
      corner[1] = pending.pop() as number
      corner[0] = pending.pop() as number
      let split = false
      for (let e = 0; e < 3 && !split; e++) {
        const u = corner[e]
        const v = corner[(e + 1) % 3]
        const mids = midsByEdge.get(numericEdgeKey(u, v))
        if (!mids || mids.length === 0) continue
        const w = corner[(e + 2) % 3]
        const ux = coordX(u)
        const uy = coordY(u)
        const uz = coordZ(u)
        const dx = coordX(v) - ux
        const dy = coordY(v) - uy
        const dz = coordZ(v) - uz
        const along = (id: number): number => (coordX(id) - ux) * dx + (coordY(id) - uy) * dy + (coordZ(id) - uz) * dz
        const chain = [u, ...[...mids].sort((p, q) => along(p) - along(q)), v]
        for (let i = 0; i + 1 < chain.length; i++) {
          const p = chain[i]
          const q = chain[i + 1]
          if (p === q || q === w || w === p) continue
          pending.push(p, q, w)
        }
        split = true
      }
      if (!split) {
        out[written++] = corner[0]
        out[written++] = corner[1]
        out[written++] = corner[2]
      }
    }
  }
  for (let f = 0; f < F; f++) {
    if (state[f] !== 1) continue
    const a = I[f * 3]
    const b = I[f * 3 + 1]
    const c = I[f * 3 + 2]
    if (midsByEdge.size > 0 && ((hostVertex[a] & hostVertex[b]) | (hostVertex[b] & hostVertex[c]) | (hostVertex[c] & hostVertex[a]))) {
      stitchFace(a, b, c)
    } else {
      out[written++] = a
      out[written++] = b
      out[written++] = c
    }
  }
  for (let i = 0; i < keptLocal.length; i++) out[written++] = keptLocal[i]
  t0 = lap(timings, 'lazo.coser', t0)
  const compacted = compactTyped(P, V, extra, out, written)
  lap(timings, 'lazo.compactar', t0)
  return compacted
}

function trimRegion(mesh: MeshData, cut: PlaneCut | PolygonCut, timings?: Timings): { mesh: MeshData; changed: boolean } {
  let t0 = performance.now()
  const before = surfaceArea(mesh)
  t0 = lap(timings, 'region.areaAntes', t0)
  let next: MeshData
  if (cut.kind === 'plane') {
    const plane = new THREE.Plane(
      new THREE.Vector3(cut.normal[0], cut.normal[1], cut.normal[2]),
      cut.constant,
    )
    next = clipOpenByPlane(mesh, plane, cut.remove === 'negative')
    t0 = lap(timings, 'plano.recortar', t0)
  } else {
    next = trimLasso(mesh, cut, timings)
    t0 = performance.now()
  }
  const after = surfaceArea(next)
  lap(timings, 'region.areaDespues', t0)
  return { mesh: next, changed: Math.abs(after - before) >= 1e-8 }
}

function assertNotEmpty(mesh: MeshData): void {
  if (mesh.indices.length < 3 || mesh.positions.length < 9) {
    throw new Error('El recorte eliminaría todo el modelo. Invierte el lado o mueve el corte.')
  }
}

async function assertSealsIfClosed(mesh: MeshData, closed: boolean, openMessage: string): Promise<void> {
  if (!closed) return
  try {
    const sealed = await unionMeshes([mesh])
    void sealed
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new Error(`${openMessage} Detalle: ${detail}`)
  }
}

function finishResult(
  original: MeshData,
  metrics: Record<string, unknown>,
  warnings: string[] = [],
  knownTopology?: TopologyReport,
): LimpiezaResult {
  const mesh = cloneMesh(original)
  const source = cloneMesh(original)
  // `knownTopology` ya describe esta misma malla: no se recalcula (era una tercera pasada completa).
  return { original: mesh, source, metrics, warnings, topology: knownTopology ?? meshTopology(mesh) }
}

export async function trimOriginal(mesh: MeshData, cutValue: unknown, sourceVertices?: number): Promise<LimpiezaResult> {
  if (mesh.positions.length < 9 || mesh.indices.length < 3) {
    throw new Error('Original no tiene una malla con la que recortar. Importa un modelo primero.')
  }
  if (sourceVertices !== undefined && sourceVertices !== mesh.positions.length / 3) {
    throw new Error('Original cambió antes de aplicar el recorte.')
  }
  const timings: Timings = {}
  let t0 = performance.now()
  const cut = validateCut(cutValue)
  const before = meshTopology(mesh)
  t0 = lap(timings, 'topologiaAntes', t0)
  const regions = cut.kind === 'batch' ? cut.cuts : [cut]
  // trimRegion no modifica su entrada: no hace falta clonar el Original antes de recortar.
  let current = mesh
  let changed = false
  for (const region of regions) {
    const step = trimRegion(current, region, timings)
    changed = step.changed || changed
    current = step.mesh
  }
  t0 = performance.now()
  if (!changed) throw new Error('La selección no quita ninguna parte del modelo.')
  assertNotEmpty(current)
  const after = meshTopology(current)
  t0 = lap(timings, 'topologiaDespues', t0)
  if (after.nonManifoldEdges > before.nonManifoldEdges) {
    throw new Error('El recorte creó una unión inválida. Ajusta el borde del corte.')
  }
  if (before.closed && after.closed) {
    throw new Error('El recorte debía dejar el margen abierto y lo cerró. Revisa el plano o el lazo.')
  }
  const metrics = {
    model_trim: {
      kind: cut.kind,
      remove: cut.kind === 'batch' ? 'multiple' : cut.remove,
      regions: regions.length,
      cap: false,
      remesh: false,
      sourceUpdated: true,
      verticesBefore: before.vertices,
      verticesAfter: after.vertices,
      trianglesBefore: before.triangles,
      trianglesAfter: after.triangles,
      boundaryEdges: after.boundaryEdges,
      closedBefore: before.closed,
      closedAfter: after.closed,
      connectedComponents: after.connectedComponents,
      nonManifoldEdges: after.nonManifoldEdges,
      timings,
    },
  }
  t0 = performance.now()
  const finished = finishResult(current, metrics, [], after)
  lap(timings, 'finishResult', t0)
  return finished
}

function collectBoundaryLoops(mesh: MeshData): number[][] {
  const idx = mesh.indices
  const V = mesh.positions.length / 3
  const key = (a: number, b: number): number => a * V + b
  const present = new Set<number>()
  for (let i = 0; i + 2 < idx.length; i += 3) {
    present.add(key(idx[i], idx[i + 1]))
    present.add(key(idx[i + 1], idx[i + 2]))
    present.add(key(idx[i + 2], idx[i]))
  }
  const outEdges = new Map<number, number[]>()
  const borderList: [number, number][] = []
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const edges: [number, number][] = [[idx[i], idx[i + 1]], [idx[i + 1], idx[i + 2]], [idx[i + 2], idx[i]]]
    for (const [u, v] of edges) {
      if (present.has(key(v, u))) continue
      let arr = outEdges.get(u)
      if (!arr) outEdges.set(u, (arr = []))
      arr.push(v)
      borderList.push([u, v])
    }
  }
  const used = new Set<number>()
  const loops: number[][] = []
  for (const [su, sv] of borderList) {
    if (used.has(key(su, sv))) continue
    const loop = [su]
    used.add(key(su, sv))
    let cur = sv
    let closed = false
    let guard = 0
    while (guard++ <= borderList.length) {
      if (cur === su) {
        closed = true
        break
      }
      loop.push(cur)
      const outs = outEdges.get(cur) ?? []
      const next = outs.find((cand) => !used.has(key(cur, cand)))
      if (next === undefined) break
      used.add(key(cur, next))
      cur = next
    }
    if (!closed || loop.length < 3) continue
    if (new Set(loop).size !== loop.length) continue
    loops.push(loop)
  }
  return loops
}

function loopDiameterMm(positions: Float32Array, loop: number[]): number {
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (const v of loop) {
    const x = positions[v * 3]
    const y = positions[v * 3 + 1]
    const z = positions[v * 3 + 2]
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  return Math.hypot(maxX - minX, maxY - minY, maxZ - minZ)
}

function fillHolesByDiameter(mesh: MeshData, diameterMm: number): { mesh: MeshData; filled: number } {
  const loops = collectBoundaryLoops(mesh)
  const indices = Array.from(mesh.indices)
  let filled = 0
  for (const loop of loops) {
    if (loopDiameterMm(mesh.positions, loop) > diameterMm) continue
    triangulateLoopZipper(loop, indices)
    filled++
  }
  return { mesh: { positions: new Float32Array(mesh.positions), indices: new Uint32Array(indices) }, filled }
}

function geometryFromMesh(mesh: MeshData): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(mesh.positions), 3))
  geo.setIndex(new THREE.BufferAttribute(new Uint32Array(mesh.indices), 1))
  geo.computeVertexNormals()
  geo.computeBoundingBox()
  return geo
}

function meshFromGeometry(geo: THREE.BufferGeometry): MeshData {
  const pos = geo.getAttribute('position')
  const idx = geo.getIndex()
  if (!pos || !idx) throw new Error('La reparación no produjo una malla indexada.')
  const indices = idx.array instanceof Uint32Array ? new Uint32Array(idx.array) : Uint32Array.from(idx.array as ArrayLike<number>)
  return { positions: new Float32Array(pos.array as ArrayLike<number>), indices }
}

function paintedFaceSet(mesh: MeshData, triangles: number[][]): Set<number> {
  const wanted = new Set(triangles.map((t) => [...t].sort((a, b) => a - b).join(':')))
  const found = new Set<string>()
  const selected = new Set<number>()
  const idx = mesh.indices
  for (let f = 0; f < idx.length / 3; f++) {
    const tri = [idx[f * 3], idx[f * 3 + 1], idx[f * 3 + 2]]
    const key = [...tri].sort((a, b) => a - b).join(':')
    if (!wanted.has(key)) continue
    found.add(key)
    selected.add(f)
  }
  if (found.size !== wanted.size) {
    throw new Error('Original cambió antes de aceptar Curita. Vuelve a pintar el área.')
  }
  return selected
}

function verticesOfFaces(mesh: MeshData, faces: Iterable<number>): Set<number> {
  const verts = new Set<number>()
  for (const f of faces) {
    verts.add(mesh.indices[f * 3])
    verts.add(mesh.indices[f * 3 + 1])
    verts.add(mesh.indices[f * 3 + 2])
  }
  return verts
}

function connectedPatchFromCenter(mesh: MeshData, center: [number, number, number], radius: number): Set<number> {
  const idx = mesh.indices
  const p = mesh.positions
  const cx = center[0]
  const cy = center[1]
  const cz = center[2]
  let seed = 0
  let best = Infinity
  const faceCount = idx.length / 3
  const centers: number[] = new Array(faceCount * 3)
  const normals: number[] = new Array(faceCount * 3)
  for (let f = 0; f < faceCount; f++) {
    const a = idx[f * 3] * 3
    const b = idx[f * 3 + 1] * 3
    const c = idx[f * 3 + 2] * 3
    const x = (p[a] + p[b] + p[c]) / 3
    const y = (p[a + 1] + p[b + 1] + p[c + 1]) / 3
    const z = (p[a + 2] + p[b + 2] + p[c + 2]) / 3
    centers[f * 3] = x
    centers[f * 3 + 1] = y
    centers[f * 3 + 2] = z
    const ux = p[b] - p[a]
    const uy = p[b + 1] - p[a + 1]
    const uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a]
    const vy = p[c + 1] - p[a + 1]
    const vz = p[c + 2] - p[a + 2]
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz) || 1
    normals[f * 3] = nx / len
    normals[f * 3 + 1] = ny / len
    normals[f * 3 + 2] = nz / len
    const d = (x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2
    if (d < best) {
      best = d
      seed = f
    }
  }
  let nearestVert = Infinity
  for (let k = 0; k < 3; k++) {
    const v = idx[seed * 3 + k] * 3
    nearestVert = Math.min(nearestVert, Math.hypot(p[v] - cx, p[v + 1] - cy, p[v + 2] - cz))
  }
  if (nearestVert > radius) throw new Error('Marca Curita sobre la superficie del modelo.')
  const neighbors = new Map<number, number[]>()
  const edgeFaces = new Map<string, number[]>()
  for (let f = 0; f < faceCount; f++) {
    const a = idx[f * 3]
    const b = idx[f * 3 + 1]
    const c = idx[f * 3 + 2]
    for (const [u, v] of [[a, b], [b, c], [c, a]] as [number, number][]) {
      const key = edgeKey(u, v)
      const list = edgeFaces.get(key) ?? []
      list.push(f)
      edgeFaces.set(key, list)
    }
  }
  for (const faces of edgeFaces.values()) {
    for (const f of faces) {
      const arr = neighbors.get(f) ?? []
      for (const g of faces) if (g !== f && !arr.includes(g)) arr.push(g)
      neighbors.set(f, arr)
    }
  }
  const snx = normals[seed * 3]
  const sny = normals[seed * 3 + 1]
  const snz = normals[seed * 3 + 2]
  const selected = new Set<number>([seed])
  const stack = [seed]
  while (stack.length) {
    const f = stack.pop()!
    for (const g of neighbors.get(f) ?? []) {
      if (selected.has(g)) continue
      const dx = centers[g * 3] - cx
      const dy = centers[g * 3 + 1] - cy
      const dz = centers[g * 3 + 2] - cz
      if (dx * dx + dy * dy + dz * dz > radius * radius) continue
      if (normals[g * 3] * snx + normals[g * 3 + 1] * sny + normals[g * 3 + 2] * snz <= -0.1) continue
      selected.add(g)
      stack.push(g)
    }
  }
  return selected
}

function applyPaintedRepair(mesh: MeshData, maskVertices: Set<number>, voxel: number): {
  mesh: MeshData
  holesFilled: number
  localFacesBefore: number
  localFacesAfter: number
  pinnedVertices: number
} {
  if (maskVertices.size === 0) throw new Error('Pinta un área de Curita antes de aceptar.')
  const geo = geometryFromMesh(mesh)
  const beforeFaces = mesh.indices.length / 3
  const report = repairPaintedRegion(geo, maskVertices, {
    targetEdgeMm: voxel,
    fillHoles: true,
    maxHoleEdges: 64,
    remesh: true,
    iterations: 3,
    minRegionFaces: 1,
  })
  if (!report.ok) {
    throw new Error(
      report.cause
        ? `No se pudo reparar el área pintada (${report.cause}). Pinta un parche más pequeño o sube el diámetro de hueco.`
        : 'No se pudo reparar el área pintada. Pinta un parche conexo sobre Original.',
    )
  }
  const repaired = meshFromGeometry(geo)
  return {
    mesh: repaired,
    holesFilled: report.holesFilled,
    localFacesBefore: report.before.tris || beforeFaces,
    localFacesAfter: report.after.tris,
    pinnedVertices: report.boundaryVertsTotal,
  }
}

export async function repairOriginal(mesh: MeshData, repairValue: unknown, sourceVertices?: number): Promise<LimpiezaResult> {
  if (mesh.positions.length < 9 || mesh.indices.length < 3) {
    throw new Error('Original no tiene una malla con la que reparar. Importa un modelo primero.')
  }
  if (sourceVertices !== undefined && sourceVertices !== mesh.positions.length / 3) {
    throw new Error('Original cambió antes de reparar.')
  }
  const spec = validateRepair(repairValue)
  const before = meshTopology(mesh)
  let current: MeshData
  let extra: Record<string, unknown>
  const warnings: string[] = []
  if (spec.kind === 'regularize_edges') {
    const { mesh: regularized, ...report } = regularizeOpenBoundaries(mesh, spec)
    current = regularized
    extra = report
    if (report.limited) warnings.push(`Bordes regularizados con movimiento limitado a ${spec.maxDeviation} mm; pueden quedar irregularidades locales.`)
    if (report.unchangedSmallLoops) warnings.push('Se conservaron contornos pequeños sin regularizar; no se eliminó ningún fragmento.')
  } else if (spec.kind === 'smooth_edges') {
    const { mesh: smoothed, ...report } = smoothOpenEdges(mesh, spec.passes)
    if (!report.smoothedVertices && !report.removedSpikes) {
      throw new Error(report.skippedBranches ? 'El borde se ramifica; repara esa zona con Curita antes de suavizar.' : 'No hay bordes abiertos que suavizar.')
    }
    const intersection = validateIntersections(smoothed, { maxPairs: 1 })
    if (!intersection.valid) throw new Error('El suavizado de bordes conserva cruces o caras inválidas. Repara la zona con Curita; Original no se modificó.')
    current = smoothed
    extra = { ...report, selfIntersections: 0, validationComplete: true }
  } else if (spec.kind === 'holes') {
    const filled = fillHolesByDiameter(mesh, spec.diameter)
    if (!filled.filled) throw new Error('No hay huecos dentro del diámetro indicado.')
    current = filled.mesh
    extra = { holesFilled: filled.filled, diameterMm: spec.diameter, remesh: false }
  } else {
    const painted = 'triangles' in spec
    const selected = painted
      ? paintedFaceSet(mesh, spec.triangles)
      : connectedPatchFromCenter(mesh, spec.center, spec.radius)
    const mask = verticesOfFaces(mesh, selected)
    const patched = applyPaintedRepair(mesh, mask, spec.voxel)
    current = patched.mesh
    extra = {
      holesFilled: patched.holesFilled,
      localFacesBefore: patched.localFacesBefore,
      localFacesAfter: patched.localFacesAfter,
      remesh: true,
      local: true,
      painted,
      paintedTriangles: painted ? spec.triangles.length : 0,
      resolutionMm: spec.voxel,
      pinnedVertices: patched.pinnedVertices,
    }
  }
  const after = meshTopology(current)
  if (after.nonManifoldEdges > before.nonManifoldEdges) {
    throw new Error('La reparación generó una unión inválida; se conserva Original.')
  }
  if (before.closed && !after.closed) {
    throw new Error('La reparación abrió la malla; se conserva Original.')
  }
  await assertSealsIfClosed(
    current,
    after.closed,
    'La reparación no produjo una malla 2-variedad cerrada; se conserva Original.',
  )
  const metrics = {
    model_repair: {
      kind: spec.kind,
      sourceUpdated: true,
      ...extra,
      boundaryEdges: after.boundaryEdges,
      closedAfter: after.closed,
      connectedComponents: after.connectedComponents,
      nonManifoldEdges: after.nonManifoldEdges,
      vertices: after.vertices,
      triangles: after.triangles,
    },
  }
  return finishResult(current, metrics, warnings, after)
}
