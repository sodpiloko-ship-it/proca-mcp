// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/**
 * Bloqueo nativo por campo de alturas.
 *
 * En el marco de inserción (eje = +Z local) el Bloqueo con ángulo de salida 0
 * es todo lo que queda bajo la envolvente superior vista a lo largo del eje,
 * hasta la base. Con θ > 0 el techo se abre hacia abajo (max-plus con cono).
 * θ > 0: envolvente euclídea continua y unión regularizada con Original.
 * Sólo el derivado se separa de contactos coplanares, hacia dentro ≤0.005 mm;
 * Original permanece intacto y es operando completo de la unión.
 * θ = 0 completa sólo la franja de muestreo del contorno y une por índice
 * con Original. Ninguna ruta de unión elimina cáscaras para aparentar cierre.
 */
import * as THREE from 'three'
import { extendZeroDraftCoverage } from './zero-draft-coverage'
import { continuousEnvelope, envelopeSolid } from './envolvente-bloqueo'
import type { LocalUnionMetrics } from './union-local'
import type { RemeshMetrics } from './remallado'
import { MeshBVH } from 'three-mesh-bvh'
import { GeneralizedWindingNumber } from '../../../core/src/geometry/gwn'
import { unionIndexed } from '../../../core/src/geometry/manifold'
import { separateEnvelopeContacts, scaleEnvelopeSeparation } from './contactos-envolvente'
import { repairBlockoutUnion, type BooleanUnionRepair } from './boolean-union-repair'
import { inspectDerivedCavities } from './derived-cavities'
import { fillDerivedBlockoutCavities, type BlockoutCavityFill } from './blockout-cavities'
import type { IntersectionReport } from './geometry-validator'
import { buildEdgeTable } from './topologia-rapida'

export type MeshData = { positions: Float32Array; indices: Uint32Array }

export type BlockoutParams = {
  insertionX?: number
  insertionY?: number
  direction?: number
  normalThreshold?: number
  extrusion?: number
  draftAngle?: number
  undercutDeg?: number
  cellMm?: number
  clearanceMm?: number
  exactUnion?: boolean
  blockoutVoxel?: number
}

export type BlockoutTimings = {
  frameMs: number
  rasterMs: number
  coneMs: number
  solidMs: number
  unionMs: number
  reprojectMs: number
  selectMs: number
  remeshMs?: number
  validationMs?: number
}

export type BlockoutMethod = 'heightfield+reproject' | 'heightfield+local-union' | 'heightfield+union' | 'heightfield+regularized-union' | 'copy'

export type BlockoutResult = {
    contactRegularization?: {maxOffsetMm:number;affectedVertices:number;searchMm:number;sliverCollapses:number;maxSliverDisplacementMm:number;candidateValidations?:number;fullValidations?:number;numericalRepair?:BooleanUnionRepair['numericalRepair'];cavityPrevention?:{inspection:ReturnType<typeof inspectDerivedCavities>;attempts:number;scale:number;initialMaxOffsetMm:number;removedComponents:0};cavityFill?:BlockoutCavityFill;validation:IntersectionReport|null}
  geometryValidation: IntersectionReport
  zeroDraftCoverage?: ReturnType<typeof extendZeroDraftCoverage>
  localDeduplication?: { toleranceMm: number; componentsBefore: number; componentsAfter: number; volumeDeltaMm3: number }
  localUnion?: LocalUnionMetrics
  /** Remallado de la envolvente, antes de recuperar las cumbres de Original. */
  remesh?: RemeshMetrics
  mesh: MeshData
  selectedFaces: number
  patches: number
  draftDistance: number
  insertionAxis: number[]
  copiedOriginal: boolean
  method: BlockoutMethod
  addedVolumeMm3: number
  maxUndercutDepthMm: number
  /** Alias histórico de envelopeGapZMm; no certifica ausencia de obstrucciones. */
  residualUndercutMm: number
  /** Diferencia vertical al campo previo: incluye el error de aproximación. */
  envelopeGapZMm: number
  sampledObstructionZMm: number
  cellMm: number
  grid: [number, number]
  reprojectedVertices: number
  raisedVertices: number
  maxOriginalProtrusionMm: number
  occlusalErrorP95Mm: number
  elapsedMs: number
  timings: BlockoutTimings
  warnings: string[]
}

const TARGET_CELL_MM = 0.3
const MAX_CELLS = 1_200_000
const DEFAULT_CLEARANCE_MM = 0.02

function num(value: unknown, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function cloneMesh(mesh: MeshData): MeshData {
  return { positions: new Float32Array(mesh.positions), indices: new Uint32Array(mesh.indices) }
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

export function meshTopology(mesh: MeshData): {
  closed: boolean
  boundaryEdges: number
  nonManifoldEdges: number
  connectedComponents: number
  volume: number
  triangles: number
  vertices: number
} {
  const vertexCount = mesh.positions.length / 3
  const edgeCounts = buildEdgeTable(mesh.indices, true)
  const used = new Uint8Array(vertexCount)
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const a = mesh.indices[i], b = mesh.indices[i + 1], c = mesh.indices[i + 2]
    if (a < vertexCount) used[a] = 1
    if (b < vertexCount) used[b] = 1
    if (c < vertexCount) used[c] = 1
  }
  let boundaryEdges = 0
  let nonManifoldEdges = 0
  let looseVertices = 0
  for (let e = 0; e < edgeCounts.size; e++) {
    const count = edgeCounts.count[e]
    if (count === 1) boundaryEdges++
    else if (count > 2) nonManifoldEdges++
  }
  for (let v = 0; v < vertexCount; v++) if (!used[v]) looseVertices++
  return {
    closed: boundaryEdges === 0 && nonManifoldEdges === 0 && looseVertices === 0,
    boundaryEdges,
    nonManifoldEdges,
    connectedComponents: connectedComponents(mesh.indices, vertexCount),
    volume: Math.abs(signedVolume(mesh)),
    triangles: mesh.indices.length / 3,
    vertices: vertexCount,
  }
}

function isClosedSolid(mesh: MeshData): boolean {
  const topo = meshTopology(mesh)
  return topo.closed && topo.boundaryEdges === 0 && topo.nonManifoldEdges === 0 && topo.connectedComponents === 1 && topo.volume > 0
}

/** R = RY(insertionY) · RX(insertionX), row-major. Local +Z → eje de inserción en mundo. */
function insertionFrame(insertionX: number, insertionY: number): number[] {
  const x = insertionX * Math.PI / 180
  const y = insertionY * Math.PI / 180
  const cx = Math.cos(x), sx = Math.sin(x), cy = Math.cos(y), sy = Math.sin(y)
  return [
    cy, sy * sx, sy * cx,
    0, cx, -sx,
    -sy, cy * sx, cy * cx,
  ]
}

function transpose3(m: number[]): number[] {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]
}

function applyMat(m: number[], x: number, y: number, z: number): [number, number, number] {
  return [
    m[0] * x + m[1] * y + m[2] * z,
    m[3] * x + m[4] * y + m[5] * z,
    m[6] * x + m[7] * y + m[8] * z,
  ]
}

function transformMesh(mesh: MeshData, m: number[]): MeshData {
  const p = new Float32Array(mesh.positions.length)
  for (let i = 0; i + 2 < p.length; i += 3) {
    const [x, y, z] = applyMat(m, mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2])
    p[i] = x
    p[i + 1] = y
    p[i + 2] = z
  }
  return { positions: p, indices: mesh.indices }
}

function negateZ(mesh: MeshData): MeshData {
  const p = new Float32Array(mesh.positions)
  for (let i = 2; i < p.length; i += 3) p[i] = -p[i]
  return flipMesh({ positions: p, indices: new Uint32Array(mesh.indices) })
}

function faceNormalsAndRetentive(
  mesh: MeshData,
  axis: [number, number, number],
  direction: number,
  normalThreshold: number,
  baseZ: number,
): { retentiveFaces: number; maxOverhangZ: number } {
  const p = mesh.positions
  const idx = mesh.indices
  const sign = -direction
  let retentiveFaces = 0
  let maxOverhangZ = -Infinity
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const ia = idx[i] * 3, ib = idx[i + 1] * 3, ic = idx[i + 2] * 3
    const ax = p[ia], ay = p[ia + 1], az = p[ia + 2]
    const ux = p[ib] - ax, uy = p[ib + 1] - ay, uz = p[ib + 2] - az
    const vx = p[ic] - ax, vy = p[ic + 1] - ay, vz = p[ic + 2] - az
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz) || 1
    const nd = (nx * axis[0] + ny * axis[1] + nz * axis[2]) / len
    const cz = (az + p[ib + 2] + p[ic + 2]) / 3
    if (cz <= baseZ + 0.5) continue
    if (nd * sign < normalThreshold) {
      retentiveFaces++
      if (nd < -0.2 && cz > maxOverhangZ) maxOverhangZ = cz
    }
  }
  return { retentiveFaces, maxOverhangZ }
}

type HeightField = {
  nodal?: boolean
  minX: number
  minY: number
  step: number
  nx: number
  ny: number
  heights: Float64Array
  occupied: Uint8Array
}

function rasterizeMaxHeight(mesh: MeshData, step: number, maxCells: number, warnings: string[]): HeightField {
  const p = mesh.positions
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (let i = 0; i + 2 < p.length; i += 3) {
    if (p[i] < minX) minX = p[i]
    if (p[i] > maxX) maxX = p[i]
    if (p[i + 1] < minY) minY = p[i + 1]
    if (p[i + 1] > maxY) maxY = p[i + 1]
  }
  if (!Number.isFinite(minX)) throw new Error('La malla no contiene vertices.')
  let cell = step
  minX -= cell * 2
  minY -= cell * 2
  maxX += cell * 2
  maxY += cell * 2
  let nx = Math.max(2, Math.ceil((maxX - minX) / cell) + 1)
  let ny = Math.max(2, Math.ceil((maxY - minY) / cell) + 1)
  if (nx * ny > maxCells) {
    cell = Math.sqrt(((maxX - minX) * (maxY - minY)) / maxCells)
    minX -= cell
    minY -= cell
    nx = Math.max(2, Math.ceil((maxX - minX) / cell) + 1)
    ny = Math.max(2, Math.ceil((maxY - minY) / cell) + 1)
    warnings.push(`Celda agrandada a ${cell.toFixed(3)} mm (tope ${maxCells} celdas).`)
  }
  const nCells = nx * ny
  const heights = new Float64Array(nCells)
  heights.fill(Number.NEGATIVE_INFINITY)
  const idx = mesh.indices
  const invCell = 1 / cell
  for (let f = 0; f + 2 < idx.length; f += 3) {
    const a = idx[f] * 3, b = idx[f + 1] * 3, c = idx[f + 2] * 3
    const ax = (p[a] - minX) * invCell, ay = (p[a + 1] - minY) * invCell, az = p[a + 2]
    const bx = (p[b] - minX) * invCell, by = (p[b + 1] - minY) * invCell, bz = p[b + 2]
    const cx = (p[c] - minX) * invCell, cy = (p[c + 1] - minY) * invCell, cz = p[c + 2]
    const denom = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
    if (Math.abs(denom) < 1e-18) continue
    const inv = 1 / denom
    const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 1e-9))
    const x1 = Math.min(nx - 1, Math.floor(Math.max(ax, bx, cx) + 1e-9))
    const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 1e-9))
    const y1 = Math.min(ny - 1, Math.floor(Math.max(ay, by, cy) + 1e-9))
    const e0x = by - cy, e0y = cx - bx
    const e1x = cy - ay, e1y = ax - cx
    for (let y = y0; y <= y1; y++) {
      const row = y * nx
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx, dy = y - cy
        const u = (e0x * dx + e0y * dy) * inv
        const v = (e1x * dx + e1y * dy) * inv
        const w = 1 - u - v
        if (u < -1e-7 || v < -1e-7 || w < -1e-7) continue
        const z = u * az + v * bz + w * cz
        const k = row + x
        if (z > heights[k]) heights[k] = z
      }
    }
  }
  const occupied = new Uint8Array(nCells)
  for (let k = 0; k < nCells; k++) if (Number.isFinite(heights[k])) occupied[k] = 1
  return { minX, minY, step: cell, nx, ny, heights, occupied }
}

function applyDraftCone(field: HeightField, draftAngleDeg: number, baseZ: number): void {
  const theta = draftAngleDeg * Math.PI / 180
  if (!(theta > 1e-8)) return
  const cot = 1 / Math.tan(theta)
  const { nx, ny, step, heights, occupied } = field
  const dOrth = step * cot
  const dDiag = step * Math.SQRT2 * cot
  const relax = (k: number, kn: number, cost: number): boolean => {
    const src = heights[kn]
    if (!Number.isFinite(src)) return false
    const cand = src - cost
    if (cand > heights[k]) {
      heights[k] = cand
      occupied[k] = 1
      return true
    }
    return false
  }
  for (let iter = 0; iter < 4; iter++) {
    let changed = false
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i
        if (i > 0) changed = relax(k, k - 1, dOrth) || changed
        if (j > 0) {
          changed = relax(k, k - nx, dOrth) || changed
          if (i > 0) changed = relax(k, k - nx - 1, dDiag) || changed
          if (i < nx - 1) changed = relax(k, k - nx + 1, dDiag) || changed
        }
      }
    }
    for (let j = ny - 1; j >= 0; j--) {
      for (let i = nx - 1; i >= 0; i--) {
        const k = j * nx + i
        if (i < nx - 1) changed = relax(k, k + 1, dOrth) || changed
        if (j < ny - 1) {
          changed = relax(k, k + nx, dOrth) || changed
          if (i < nx - 1) changed = relax(k, k + nx + 1, dDiag) || changed
          if (i > 0) changed = relax(k, k + nx - 1, dDiag) || changed
        }
      }
    }
    if (!changed) break
  }
  for (let k = 0; k < heights.length; k++) {
    if (occupied[k] && heights[k] <= baseZ) {
      occupied[k] = 0
      heights[k] = Number.NEGATIVE_INFINITY
    }
  }
}

function fillDiagonalGaps(field: HeightField): void {
  const { nx, ny, heights, occupied } = field
  let changed = true
  let guard = 0
  while (changed && guard++ < 8) {
    changed = false
    const fill = (i: number, j: number, h: number): void => {
      if (i < 0 || j < 0 || i >= nx || j >= ny) return
      const k = j * nx + i
      if (occupied[k]) {
        if (h > heights[k]) heights[k] = h
        return
      }
      occupied[k] = 1
      heights[k] = h
      changed = true
    }
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const a = occupied[j * nx + i]
        const b = occupied[j * nx + i + 1]
        const c = occupied[(j + 1) * nx + i]
        const d = occupied[(j + 1) * nx + i + 1]
        if (a && d && !b && !c) {
          const h = Math.max(heights[j * nx + i], heights[(j + 1) * nx + i + 1])
          fill(i + 1, j, h)
          fill(i, j + 1, h)
        } else if (b && c && !a && !d) {
          const h = Math.max(heights[j * nx + i + 1], heights[(j + 1) * nx + i])
          fill(i, j, h)
          fill(i + 1, j + 1, h)
        }
      }
    }
  }
}

function isClosedManifold(mesh: MeshData): boolean {
  const topo = meshTopology(mesh)
  return topo.closed && topo.boundaryEdges === 0 && topo.nonManifoldEdges === 0 && topo.volume > 0
}

function buildHeightSolid(
  field: HeightField,
  baseZ: number,
  clearanceMm: number,
  clip: { minX: number; maxX: number; minY: number; maxY: number },
): MeshData {
  const { minX, minY, step, nx, ny, heights, occupied } = field
  const gx = nx + 1
  const gy = ny + 1
  const topOf = new Int32Array(gx * gy).fill(-1)
  const botOf = new Int32Array(gx * gy).fill(-1)
  const positions: number[] = []
  const addVert = (x: number, y: number, z: number): number => {
    const id = positions.length / 3
    positions.push(x, y, z)
    return id
  }
  const clampX = (x: number): number => Math.min(clip.maxX, Math.max(clip.minX, x))
  const clampY = (y: number): number => Math.min(clip.maxY, Math.max(clip.minY, y))
  const cornerH = (i: number, j: number): number => {
    let h = Number.NEGATIVE_INFINITY
    for (const [ci, cj] of [[i - 1, j - 1], [i, j - 1], [i - 1, j], [i, j]] as [number, number][]) {
      if (ci < 0 || cj < 0 || ci >= nx || cj >= ny) continue
      if (!occupied[cj * nx + ci]) continue
      const v = heights[cj * nx + ci]
      if (v > h) h = v
    }
    return h
  }
  const usedCorner = (i: number, j: number): boolean => {
    for (const [ci, cj] of [[i - 1, j - 1], [i, j - 1], [i - 1, j], [i, j]] as [number, number][]) {
      if (ci < 0 || cj < 0 || ci >= nx || cj >= ny) continue
      if (occupied[cj * nx + ci]) return true
    }
    return false
  }
  for (let j = 0; j < gy; j++) {
    for (let i = 0; i < gx; i++) {
      if (!usedCorner(i, j)) continue
      const h = cornerH(i, j) - clearanceMm
      if (!(h > baseZ + 1e-8)) continue
      const x = clampX(minX + (i - 0.5) * step)
      const y = clampY(minY + (j - 0.5) * step)
      const k = j * gx + i
      topOf[k] = addVert(x, y, h)
      botOf[k] = addVert(x, y, baseZ)
    }
  }
  const indices: number[] = []
  const push = (a: number, b: number, c: number): void => {
    if (a < 0 || b < 0 || c < 0 || a === b || b === c || c === a) return
    indices.push(a, b, c)
  }
  const occ = (i: number, j: number): boolean => i >= 0 && j >= 0 && i < nx && j < ny && occupied[j * nx + i] === 1
  const top = (i: number, j: number): number => topOf[j * gx + i]
  const bot = (i: number, j: number): number => botOf[j * gx + i]
  const wall = (i0: number, j0: number, i1: number, j1: number): void => {
    const t0 = top(i0, j0), t1 = top(i1, j1), b0 = bot(i0, j0), b1 = bot(i1, j1)
    push(b0, t1, t0)
    push(b0, b1, t1)
  }
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      if (!occ(i, j)) continue
      const t00 = top(i, j), t10 = top(i + 1, j), t11 = top(i + 1, j + 1), t01 = top(i, j + 1)
      const b00 = bot(i, j), b10 = bot(i + 1, j), b11 = bot(i + 1, j + 1), b01 = bot(i, j + 1)
      if (t00 < 0 || t10 < 0 || t11 < 0 || t01 < 0) continue
      push(t00, t10, t11)
      push(t00, t11, t01)
      push(b00, b11, b10)
      push(b00, b01, b11)
      if (!occ(i, j - 1)) wall(i, j, i + 1, j)
      if (!occ(i + 1, j)) wall(i + 1, j, i + 1, j + 1)
      if (!occ(i, j + 1)) wall(i + 1, j + 1, i, j + 1)
      if (!occ(i - 1, j)) wall(i, j + 1, i, j)
    }
  }
  if (indices.length < 12) throw new Error('El campo de alturas no produjo un solido.')
  return outwardMesh({ positions: new Float32Array(positions), indices: new Uint32Array(indices) })
}

function splitShells(mesh: MeshData): MeshData[] {
  const vertexCount = mesh.positions.length / 3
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
  const idx = mesh.indices
  for (let i = 0; i + 2 < idx.length; i += 3) {
    parent[find(idx[i + 1])] = find(idx[i])
    parent[find(idx[i + 2])] = find(idx[i])
  }
  const groups = new Map<number, number[]>()
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const r = find(idx[i])
    let list = groups.get(r)
    if (!list) groups.set(r, (list = []))
    list.push(idx[i], idx[i + 1], idx[i + 2])
  }
  const shells: MeshData[] = []
  for (const tris of groups.values()) {
    const remap = new Map<number, number>()
    const positions: number[] = []
    const indices: number[] = []
    for (const v of tris) {
      let id = remap.get(v)
      if (id === undefined) {
        id = positions.length / 3
        remap.set(v, id)
        const b = v * 3
        positions.push(mesh.positions[b], mesh.positions[b + 1], mesh.positions[b + 2])
      }
      indices.push(id)
    }
    shells.push({ positions: new Float32Array(positions), indices: new Uint32Array(indices) })
  }
  return shells
}

export function keepLargestShell(mesh: MeshData, warnings: string[], etiqueta = 'Union del campo de alturas'): MeshData {
  const shells = splitShells(mesh).map(outwardMesh)
  if (shells.length <= 1) return mesh
  shells.sort((a, b) => Math.abs(signedVolume(b)) - Math.abs(signedVolume(a)))
  const kept = shells[0]
  const dropped = shells.slice(1).filter((shell) => Math.abs(signedVolume(shell)) > 1e-4)
  if (dropped.length) {
    warnings.push(`${etiqueta} dejo ${dropped.length} cascaras extra; se conserva la de mayor volumen.`)
  }
  return kept
}


function sampleHeight(field: HeightField, x: number, y: number): number {
  const gx = (x - field.minX) / field.step
  const gy = (y - field.minY) / field.step
  if (field.nodal) {
    const i = Math.floor(gx), j = Math.floor(gy), u = gx - i, v = gy - j
    if (i < 0 || j < 0 || i + 1 >= field.nx || j + 1 >= field.ny) return -Infinity
    const a = j * field.nx + i, b = a + 1, d = a + field.nx, c = d + 1
    const h = field.heights
    const terms = u >= v ? [[1 - u, h[a]], [u - v, h[b]], [v, h[c]]] : [[1 - v, h[a]], [u, h[c]], [v - u, h[d]]]
    let height = 0
    for (const [weight, value] of terms) if (weight > 0) height += weight * value
    return height
  }
  const i = Math.round(gx)
  const j = Math.round(gy)
  if (i < 0 || j < 0 || i >= field.nx || j >= field.ny) return Number.NEGATIVE_INFINITY
  return field.heights[j * field.nx + i]
}

function envelopeGapZMmOn(mesh: MeshData, field: HeightField, baseZ: number, draftAngleDeg: number): number {
  const p = mesh.positions
  const idx = mesh.indices
  const theta = Math.max(0, draftAngleDeg) * Math.PI / 180
  const wallDot = Math.sin(theta + 2 * Math.PI / 180)
  let worst = 0
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const ia = idx[t] * 3, ib = idx[t + 1] * 3, ic = idx[t + 2] * 3
    const ax = p[ia], ay = p[ia + 1], az = p[ia + 2]
    const ux = p[ib] - ax, uy = p[ib + 1] - ay, uz = p[ib + 2] - az
    const vx = p[ic] - ax, vy = p[ic + 1] - ay, vz = p[ic + 2] - az
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz) || 1
    const nd = nz / len
    const cx = (ax + p[ib] + p[ic]) / 3
    const cy = (ay + p[ib + 1] + p[ic + 1]) / 3
    const cz = (az + p[ib + 2] + p[ic + 2]) / 3
    if (cz <= baseZ + 0.5) continue
    if (Math.abs(nd) <= wallDot + 0.08) continue
    if (nd < 0.15) continue
    const H = sampleHeight(field, cx, cy)
    if (!Number.isFinite(H)) continue
    const drop = H - cz
    if (drop > worst) worst = drop
  }
  return worst
}

/** Obstrucción real en +Z sobre los centros de las caras de la malla final.
 * Excluye la banda de la base y las caras verticales (rayos tangentes).
 * Mide socavado geométrico; el ángulo de salida se comprueba por separado. */
export function measureResidualUndercut(mesh: MeshData, baseZ: number): number {
  const { geo, bvh } = makeBvh(mesh)
  const p = mesh.positions, idx = geo.getIndex()!.array
  const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, 0, 1))
  const offsetMm = .001
  let worst = 0
  try {
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3
      const cz = (p[a + 2] + p[b + 2] + p[c + 2]) / 3
      if (cz <= baseZ + .5) continue
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
      const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
      const nz = ux * vy - uy * vx
      const length = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, nz)
      if (Math.abs(nz) <= length * 1e-6) continue
      ray.origin.set((p[a] + p[b] + p[c]) / 3, (p[a + 1] + p[b + 1] + p[c + 1]) / 3, cz + offsetMm)
      for (const hit of bvh.raycast(ray, THREE.DoubleSide)) {
        if (hit.faceIndex !== t / 3 && hit.distance > offsetMm && hit.distance + offsetMm > worst) {
          worst = hit.distance + offsetMm
        }
      }
    }
    return worst
  } finally { geo.dispose() }
}

const CONTAIN_MM = 0.005
// Coincidencia de superficies generadas: 1 micra, por debajo de contención.
const UNION_DUPLICATE_TOL_MM = 0.001
const OCCLUSAL_NZ = Math.cos(30 * Math.PI / 180)

function makeBvh(mesh: MeshData): { geo: THREE.BufferGeometry; bvh: MeshBVH } {
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(mesh.positions), 3))
  geo.setIndex(new THREE.BufferAttribute(new Uint32Array(mesh.indices), 1))
  return { geo, bvh: new MeshBVH(geo) }
}

/** Sólo para la unión generada de una entrada conexa. No filtra por volumen:
 * certifica que TODA cara secundaria coincide con la superficie conservada.
 * Distancia a un triángulo finito es convexa: basta acotar sus tres vértices
 * contra la MISMA cara, subdividiendo si cruza varias caras. */
export function deduplicateBlockoutShells(mesh: MeshData): MeshData {
  const shells = splitShells(mesh)
  if (shells.length <= 1) return mesh
  shells.sort((a, b) => Math.abs(signedVolume(b)) - Math.abs(signedVolume(a)))
  const main = shells[0]
  if (!isClosedSolid(main)) return mesh
  const { geo, bvh } = makeBvh(main), positions = geo.getAttribute('position'), index = geo.getIndex()!
  const safeTolerance = UNION_DUPLICATE_TOL_MM * .99
  const face = new THREE.Triangle(), center = new THREE.Vector3(), projected = new THREE.Vector3()
  const hit = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }
  let budget = 100_000
  const covered = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, depth: number): boolean => {
    if (--budget < 0) return false
    center.copy(a).add(b).add(c).multiplyScalar(1 / 3)
    if (!bvh.closestPointToPoint(center, hit, 0, safeTolerance)) return false
    // La distancia a cualquier superficie es 1-Lipschitz. Este límite también
    // certifica triángulos pequeños que cruzan una arista del teselado.
    if (hit.distance + Math.max(center.distanceTo(a), center.distanceTo(b), center.distanceTo(c)) <= safeTolerance) return true
    face.a.fromBufferAttribute(positions, index.getX(hit.faceIndex * 3))
    face.b.fromBufferAttribute(positions, index.getX(hit.faceIndex * 3 + 1))
    face.c.fromBufferAttribute(positions, index.getX(hit.faceIndex * 3 + 2))
    if ([a, b, c].every(v => {
      face.closestPointToPoint(v, projected)
      const distance = projected.distanceTo(v)
      return Number.isFinite(distance) && distance <= safeTolerance
    })) return true
    // Una cara estrecha puede ser la más cercana aunque otra cara coplanar
    // cubra el triángulo completo. Busca esas candidatas antes de subdividir.
    let candidates = 128
    if (bvh.shapecast({
      intersectsBounds: bounds => bounds.distanceToPoint(center) <= safeTolerance,
      intersectsTriangle: candidate => {
        if (--candidates < 0) return false
        return [a, b, c].every(v => {
          candidate.closestPointToPoint(v, projected)
          const distance = projected.distanceTo(v)
          return Number.isFinite(distance) && distance <= safeTolerance
        })
      },
    })) return true
    if (depth >= 32) return false
    // Biseca la arista mayor: cubre todo el triángulo con dos hijos.
    const ab = a.distanceToSquared(b), bc = b.distanceToSquared(c), ca = c.distanceToSquared(a)
    if (ab >= bc && ab >= ca) {
      const m = a.clone().add(b).multiplyScalar(.5)
      return covered(a, m, c, depth + 1) && covered(m, b, c, depth + 1)
    }
    if (bc >= ca) {
      const m = b.clone().add(c).multiplyScalar(.5)
      return covered(a, b, m, depth + 1) && covered(a, m, c, depth + 1)
    }
    const m = c.clone().add(a).multiplyScalar(.5)
    return covered(a, b, m, depth + 1) && covered(m, b, c, depth + 1)
  }
  try {
    for (const shell of shells.slice(1)) {
      for (let t = 0; t < shell.indices.length; t += 3) {
        const a = new THREE.Vector3().fromArray(shell.positions, shell.indices[t] * 3)
        const b = new THREE.Vector3().fromArray(shell.positions, shell.indices[t + 1] * 3)
        const c = new THREE.Vector3().fromArray(shell.positions, shell.indices[t + 2] * 3)
        // Una cara exactamente colineal tampoco aporta superficie de sólido.
        if (b.clone().sub(a).cross(c.clone().sub(a)).lengthSq() === 0) continue
        if (!covered(a, b, c, 0)) return mesh
      }
    }
    return main
  } finally { geo.dispose() }
}

function triNormal(
  p: Float32Array,
  ia: number,
  ib: number,
  ic: number,
  replace?: { v: number; x: number; y: number; z: number },
): { nx: number; ny: number; nz: number; mag: number } {
  const pick = (i: number): [number, number, number] => {
    if (replace && i === replace.v) return [replace.x, replace.y, replace.z]
    const o = i * 3
    return [p[o], p[o + 1], p[o + 2]]
  }
  const [ax, ay, az] = pick(ia)
  const [bx, by, bz] = pick(ib)
  const [cx, cy, cz] = pick(ic)
  const ux = bx - ax, uy = by - ay, uz = bz - az
  const vx = cx - ax, vy = cy - ay, vz = cz - az
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
  const mag = Math.hypot(nx, ny, nz)
  return { nx, ny, nz, mag }
}

function buildIncident(indices: Uint32Array, nv: number): number[][] {
  const inc: number[][] = new Array(nv)
  for (let i = 0; i < nv; i++) inc[i] = []
  for (let t = 0; t < indices.length; t += 3) {
    inc[indices[t]].push(t)
    inc[indices[t + 1]].push(t)
    inc[indices[t + 2]].push(t)
  }
  return inc
}

function wouldInvert(
  p: Float32Array,
  indices: Uint32Array,
  v: number,
  x: number,
  y: number,
  z: number,
  incident: number[],
): boolean {
  const replace = { v, x, y, z }
  for (const t of incident) {
    const ia = indices[t], ib = indices[t + 1], ic = indices[t + 2]
    const oldN = triNormal(p, ia, ib, ic)
    if (oldN.mag < 1e-16) continue
    const newN = triNormal(p, ia, ib, ic, replace)
    if (newN.mag < 1e-16) return true
    if (oldN.nx * newN.nx + oldN.ny * newN.ny + oldN.nz * newN.nz < 0) return true
  }
  return false
}

function applyVertexMove(
  p: Float32Array,
  indices: Uint32Array,
  v: number,
  x: number,
  y: number,
  z: number,
  incident: number[][],
): boolean {
  if (wouldInvert(p, indices, v, x, y, z, incident[v])) return false
  const o = v * 3
  p[o] = x
  p[o + 1] = y
  p[o + 2] = z
  return true
}

function markRoofVertices(mesh: MeshData, baseZ: number): Uint8Array {
  const p = mesh.positions
  const idx = mesh.indices
  const nv = p.length / 3
  const minNz = new Float32Array(nv)
  const maxNz = new Float32Array(nv)
  minNz.fill(2)
  maxNz.fill(-2)
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const n = triNormal(p, idx[t], idx[t + 1], idx[t + 2])
    if (n.mag < 1e-16) continue
    const nz = n.nz / n.mag
    const cz = (p[idx[t] * 3 + 2] + p[idx[t + 1] * 3 + 2] + p[idx[t + 2] * 3 + 2]) / 3
    if (cz <= baseZ + 0.5) continue
    for (const v of [idx[t], idx[t + 1], idx[t + 2]]) {
      if (nz < minNz[v]) minNz[v] = nz
      if (nz > maxNz[v]) maxNz[v] = nz
    }
  }
  const roof = new Uint8Array(nv)
  for (let v = 0; v < nv; v++) {
    if (p[v * 3 + 2] <= baseZ + 1e-4) continue
    if (maxNz[v] > 0.5 && minNz[v] > 0.25) roof[v] = 2
    else roof[v] = 1
  }
  return roof
}

function hashXY(x: number, y: number, originX: number, originY: number, step: number, nx: number): number {
  const i = Math.floor((x - originX) / step)
  const j = Math.floor((y - originY) / step)
  return j * nx + i
}

function signedOutside(
  bvh: MeshBVH,
  geo: THREE.BufferGeometry,
  x: number,
  y: number,
  z: number,
  query: THREE.Vector3,
  hit: { point: THREE.Vector3; distance: number; faceIndex: number },
): number {
  query.set(x, y, z)
  if (!bvh.closestPointToPoint(query, hit)) return 0
  if (!(hit.distance > 1e-9)) return 0
  const idx = geo.getIndex()!.array as Uint32Array | Uint16Array
  const pos = (geo.getAttribute('position') as THREE.BufferAttribute).array as Float32Array
  const t = hit.faceIndex * 3
  const ia = idx[t] * 3, ib = idx[t + 1] * 3, ic = idx[t + 2] * 3
  const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2]
  const ux = pos[ib] - ax, uy = pos[ib + 1] - ay, uz = pos[ib + 2] - az
  const vx = pos[ic] - ax, vy = pos[ic + 1] - ay, vz = pos[ic + 2] - az
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
  const mag = Math.hypot(nx, ny, nz) || 1
  const sx = x - hit.point.x, sy = y - hit.point.y, sz = z - hit.point.z
  if ((nx * sx + ny * sy + nz * sz) / mag <= 0) return 0
  return hit.distance
}

function weightedP95(samples: { d: number; a: number }[]): number {
  if (!samples.length) return 0
  samples.sort((u, v) => u.d - v.d)
  let area = 0
  for (const s of samples) area += s.a
  if (!(area > 0)) return samples[samples.length - 1].d
  const target = 0.95 * area
  let c = 0
  for (const s of samples) {
    c += s.a
    if (c >= target) return s.d
  }
  return samples[samples.length - 1].d
}

export function measureQuality(original: MeshData, blocked: MeshData, baseZ: number): {
  maxOriginalProtrusionMm: number
  occlusalErrorP95Mm: number
} {
  const blockedBvh = makeBvh(blocked)
  const origBvh = makeBvh(original)
  const query = new THREE.Vector3()
  const hit = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }
  const op = original.positions
  const nOrig = op.length / 3
  let maxZ = baseZ
  for (let i = 2; i < op.length; i += 3) if (op[i] > maxZ) maxZ = op[i]
  const gwn = new GeneralizedWindingNumber(blocked.positions, blocked.indices)
  const gwnQ = new THREE.Vector3()
  let maxOut = 0
  const stride = nOrig > 40_000 ? Math.ceil(nOrig / 40_000) : 1
  for (let v = 0; v < nOrig; v += stride) {
    const z = op[v * 3 + 2]
    if (z <= baseZ + 0.5) continue
    const d = signedOutside(blockedBvh.bvh, blockedBvh.geo, op[v * 3], op[v * 3 + 1], z, query, hit)
    // A distance that cannot increase the running maximum needs no inside
    // classification. Keep every sample and the same winding predicate for
    // all possible contributors; neither geometry nor quality limits change.
    if (!(d > maxOut)) continue
    gwnQ.set(op[v * 3], op[v * 3 + 1], z)
    if (Math.abs(gwn.windingNumber(gwnQ)) >= 0.45) continue
    maxOut = d
  }
  const oidx = original.indices
  const occlusal: { d: number; a: number }[] = []
  const ray = new THREE.Ray()
  ray.direction.set(0, 0, -1)
  for (let t = 0; t + 2 < oidx.length; t += 3) {
    const n = triNormal(op, oidx[t], oidx[t + 1], oidx[t + 2])
    if (n.mag < 1e-16 || n.nz / n.mag < OCCLUSAL_NZ) continue
    const cx = (op[oidx[t] * 3] + op[oidx[t + 1] * 3] + op[oidx[t + 2] * 3]) / 3
    const cy = (op[oidx[t] * 3 + 1] + op[oidx[t + 1] * 3 + 1] + op[oidx[t + 2] * 3 + 1]) / 3
    const cz = (op[oidx[t] * 3 + 2] + op[oidx[t + 1] * 3 + 2] + op[oidx[t + 2] * 3 + 2]) / 3
    if (cz <= baseZ + 0.25 * (maxZ - baseZ)) continue
    ray.origin.set(cx, cy, maxZ + 4)
    let first = origBvh.bvh.raycastFirst(ray, THREE.FrontSide)
    if (!first) first = origBvh.bvh.raycastFirst(ray, THREE.DoubleSide)
    if (!first) continue
    const hz = first.point?.z ?? (maxZ + 4 - first.distance)
    if (Math.abs(hz - cz) > 0.12) continue
    query.set(cx, cy, cz)
    if (!blockedBvh.bvh.closestPointToPoint(query, hit)) continue
    occlusal.push({ d: hit.distance, a: 0.5 * n.mag })
  }
  blockedBvh.geo.dispose()
  origBvh.geo.dispose()
  return {
    maxOriginalProtrusionMm: maxOut,
    occlusalErrorP95Mm: weightedP95(occlusal),
  }
}

function reprojectRoofOntoOriginal(
  hull: MeshData,
  original: MeshData,
  field: HeightField,
  baseZ: number,
  cellMm: number,
): { mesh: MeshData; reprojectedVertices: number; raisedVertices: number } {
  const positions = new Float32Array(hull.positions)
  const indices = hull.indices
  const nv = positions.length / 3
  const roof = markRoofVertices(hull, baseZ)
  const incident = buildIncident(indices, nv)
  const origBvh = makeBvh(original)
  const query = new THREE.Vector3()
  const hit = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }
  const ray = new THREE.Ray()
  ray.direction.set(0, 0, -1)
  let reprojectedVertices = 0
  let origMaxZ = baseZ
  for (let i = 2; i < original.positions.length; i += 3) if (original.positions[i] > origMaxZ) origMaxZ = original.positions[i]
  const proposedZ = new Float64Array(nv)
  proposedZ.fill(Number.NaN)
  for (let v = 0; v < nv; v++) {
    if (roof[v] < 2) continue
    const ox = positions[v * 3], oy = positions[v * 3 + 1], oz = positions[v * 3 + 2]
    query.set(ox, oy, oz)
    if (!origBvh.bvh.closestPointToPoint(query, hit, 0, cellMm * 1.25)) continue
    ray.origin.set(ox, oy, Math.max(oz, origMaxZ) + 2)
    let first = origBvh.bvh.raycastFirst(ray, THREE.FrontSide)
    if (!first) first = origBvh.bvh.raycastFirst(ray, THREE.DoubleSide)
    if (!first) continue
    const pz = first.point?.z ?? (ray.origin.z - first.distance)
    if (Math.abs(oz - pz) > cellMm * 1.25) continue
    const envelopeZ = sampleHeight(field, ox, oy)
    if (!Number.isFinite(envelopeZ)) continue
    if (envelopeZ - pz > cellMm) continue
    proposedZ[v] = pz
  }
  origBvh.geo.dispose()
  const frozen = new Float32Array(positions)
  for (let v = 0; v < nv; v++) {
    if (!Number.isFinite(proposedZ[v])) continue
    const x = frozen[v * 3], y = frozen[v * 3 + 1], z = proposedZ[v]
    if (wouldInvert(frozen, indices, v, x, y, z, incident[v])) continue
    positions[v * 3 + 2] = z
    reprojectedVertices++
  }

  const roofIds: number[] = []
  for (let v = 0; v < nv; v++) if (positions[v * 3 + 2] > baseZ + 1e-4) roofIds.push(v)
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const v of roofIds) {
    const x = positions[v * 3], y = positions[v * 3 + 1]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  const step = cellMm
  const gx = Math.max(1, Math.ceil((maxX - minX) / step) + 3)
  const buckets = new Map<number, number[]>()
  const put = (v: number): void => {
    const key = hashXY(positions[v * 3], positions[v * 3 + 1], minX - step, minY - step, step, gx)
    let list = buckets.get(key)
    if (!list) buckets.set(key, (list = []))
    list.push(v)
  }
  for (const v of roofIds) put(v)
  const nearbyRoof = (x: number, y: number, radius: number): number[] => {
    const found: number[] = []
    const i0 = Math.floor((x - (minX - step)) / step)
    const j0 = Math.floor((y - (minY - step)) / step)
    const span = Math.max(1, Math.ceil(radius / step))
    for (let j = j0 - span; j <= j0 + span; j++) {
      for (let i = i0 - span; i <= i0 + span; i++) {
        const list = buckets.get(j * gx + i)
        if (!list) continue
        for (const v of list) {
          const dx = positions[v * 3] - x, dy = positions[v * 3 + 1] - y
          if (dx * dx + dy * dy <= radius * radius) found.push(v)
        }
      }
    }
    return found
  }

  let raisedVertices = 0
  const op = original.positions
  const nOrig = op.length / 3
  for (let iter = 0; iter < 4; iter++) {
    const hullBvh = makeBvh({ positions, indices })
    const claims = new Map<number, { x: number; y: number; z: number }>()
    for (let ov = 0; ov < nOrig; ov++) {
      const x = op[ov * 3], y = op[ov * 3 + 1], z = op[ov * 3 + 2]
      if (z <= baseZ + 0.5) continue
      const dist = signedOutside(hullBvh.bvh, hullBvh.geo, x, y, z, query, hit)
      if (dist <= CONTAIN_MM) continue
      const cand = nearbyRoof(x, y, cellMm * 2.5)
      if (!cand.length) continue
      let best = cand[0]
      let bestD = Infinity
      for (const v of cand) {
        const dx = positions[v * 3] - x, dy = positions[v * 3 + 1] - y, dz = positions[v * 3 + 2] - z
        const d = dx * dx + dy * dy + dz * dz
        const penalty = roof[v] >= 2 ? 0 : cellMm * cellMm
        if (d + penalty < bestD) {
          bestD = d + penalty
          best = v
        }
      }
      const prev = claims.get(best)
      if (!prev || z > prev.z) claims.set(best, { x, y, z })
    }
    hullBvh.geo.dispose()
    let moved = 0
    for (const [v, target] of claims) {
      const envelopeZ = sampleHeight(field, target.x, target.y)
      const newZ = Math.max(target.z, Number.isFinite(envelopeZ) ? envelopeZ : target.z)
      const curX = positions[v * 3], curY = positions[v * 3 + 1], curZ = positions[v * 3 + 2]
      const dx = target.x - curX, dy = target.y - curY
      if (dx * dx + dy * dy <= (cellMm * 2.5) * (cellMm * 2.5)
        && applyVertexMove(positions, indices, v, target.x, target.y, newZ, incident)) {
        moved++
        raisedVertices++
        continue
      }
      if (newZ > curZ && applyVertexMove(positions, indices, v, curX, curY, newZ, incident)) {
        moved++
        raisedVertices++
      }
    }
    if (!moved) break
  }

  return {
    mesh: { positions, indices: new Uint32Array(indices) },
    reprojectedVertices,
    raisedVertices,
  }
}

export async function applyBlockout(originalIn: MeshData, parameters: BlockoutParams = {}): Promise<BlockoutResult> {
  const started = performance.now()
  const warnings: string[] = []
  const timings: BlockoutTimings = { frameMs: 0, rasterMs: 0, coneMs: 0, solidMs: 0, unionMs: 0, reprojectMs: 0, selectMs: 0 }
  const original = outwardMesh(cloneMesh(originalIn))
  if (!isClosedSolid(original)) throw new Error('Original debe estar cerrado. Ejecuta Preparar Original.')
  const frame = insertionFrame(num(parameters.insertionX, 0), num(parameters.insertionY, 0))
  const draftAngle = num(parameters.draftAngle, 3)
  const extrusion = num(parameters.extrusion, 18)
  const draftDistance = extrusion * Math.tan(draftAngle * Math.PI / 180)
  const direction = num(parameters.direction, -1) > 0 ? 1 : -1
  const insertionAxis = applyMat(frame, 0, 0, 1)
  const normalThreshold = num(parameters.normalThreshold, 0)
  const clearanceMm = Math.max(0, num(parameters.clearanceMm, DEFAULT_CLEARANCE_MM))
  // Quality controls the requested field sampling; it does not certify an
  // isotropic edge length. The field reports its actual step after its budget.
  const requestedCell = Math.max(0.02, Math.min(num(parameters.cellMm, TARGET_CELL_MM), num(parameters.blockoutVoxel,.3)))
  // isClosedSolid already checked topology above; this scalar does not need
  // another incidence table, connected-component walk or vertex allocation.
  const originalVolume = Math.abs(signedVolume(original))

  let t0 = performance.now()
  const toLocal = transpose3(frame)
  let local = transformMesh(original, toLocal)
  if (direction > 0) local = negateZ(local)
  local = outwardMesh(local)

  let baseZ = Infinity
  let origMinX = Infinity, origMaxX = -Infinity, origMinY = Infinity, origMaxY = -Infinity
  const lp = local.positions
  for (let i = 0; i + 2 < lp.length; i += 3) {
    if (lp[i] < origMinX) origMinX = lp[i]
    if (lp[i] > origMaxX) origMaxX = lp[i]
    if (lp[i + 1] < origMinY) origMinY = lp[i + 1]
    if (lp[i + 1] > origMaxY) origMaxY = lp[i + 1]
    if (lp[i + 2] < baseZ) baseZ = lp[i + 2]
  }
  if (!Number.isFinite(baseZ)) throw new Error('No se pudo medir la base de Original.')
  timings.frameMs = performance.now() - t0

  t0 = performance.now()
  // A zero-draft reprojected grid can fold over scan shoulders. Its exact
  // union retains Original and lets FULL judge the actual returned surface.
  const exactUnion = draftAngle <= 1e-6 || Boolean(parameters.exactUnion) || process.env.PPR_BLOQUEO_EXACTO === '1'
  const continuousDraft = draftAngle > 1e-6 && !exactUnion
  const field = continuousDraft
    ? continuousEnvelope(local, requestedCell, MAX_CELLS, draftAngle, baseZ, warnings)
    : rasterizeMaxHeight(local, requestedCell, MAX_CELLS, warnings)
  timings.rasterMs = performance.now() - t0

  t0 = performance.now()
  if (!continuousDraft) applyDraftCone(field, draftAngle, baseZ + clearanceMm)
  for (let k = 0; k < field.occupied.length; k++) {
    if (!continuousDraft && field.occupied[k] && field.heights[k] <= baseZ + clearanceMm + 1e-6) {
      field.occupied[k] = 0
      field.heights[k] = Number.NEGATIVE_INFINITY
    }
  }
  if (!continuousDraft) fillDiagonalGaps(field)
  const zeroDraftCoverage = draftAngle <= 1e-6 ? extendZeroDraftCoverage(field) : undefined
  timings.coneMs = performance.now() - t0
  let occupied = 0
  for (let k = 0; k < field.occupied.length; k++) if (field.occupied[k]) occupied++
  if (!occupied) throw new Error('El campo de alturas no cubrio ninguna celda del modelo.')

  const { retentiveFaces, maxOverhangZ } = faceNormalsAndRetentive(
    local,
    [0, 0, 1],
    -1,
    normalThreshold,
    baseZ,
  )
  const maxUndercutDepthMm = Number.isFinite(maxOverhangZ) ? Math.max(0, maxOverhangZ - baseZ) : 0

  let maxH = baseZ
  for (let k = 0; k < field.heights.length; k++) if (field.occupied[k] && field.heights[k] > maxH) maxH = field.heights[k]
  const draftPad = Math.tan(Math.max(0, draftAngle) * Math.PI / 180) * Math.max(0, maxH - baseZ)
  const clip = {
    minX: origMinX - draftPad,
    maxX: origMaxX + draftPad,
    minY: origMinY - draftPad,
    maxY: origMaxY + draftPad,
  }

  t0 = performance.now()
  const hull = continuousDraft ? envelopeSolid(field, baseZ) : buildHeightSolid(field, baseZ, 0, clip)
  if (!isClosedManifold(hull)) {
    const topo = meshTopology(hull)
    throw new Error(`El solido de campo de alturas no es 2-variedad: boundary=${topo.boundaryEdges} nm=${topo.nonManifoldEdges} cc=${topo.connectedComponents}.`)
  }
  timings.solidMs = performance.now() - t0

  t0 = performance.now()
  const hullAdded = Math.abs(signedVolume(hull)) - originalVolume
  let blocked: MeshData
  let method: BlockoutMethod
  let localDeduplication: BlockoutResult['localDeduplication']
  let localUnion: LocalUnionMetrics | undefined
  let remesh: RemeshMetrics | undefined
  let contactRegularization: BlockoutResult['contactRegularization']
  let precheckedUnion: BooleanUnionRepair | undefined, retryValidationMs = 0
  let reprojectedVertices = 0
  let raisedVertices = 0
  if (retentiveFaces === 0 && draftAngle <= 1e-8 && hullAdded < 1) {
    blocked = local
    method = 'copy'
    timings.unionMs = 0
  } else if (exactUnion) {
    const united = await unionIndexed([local, hull], true)
    blocked = outwardMesh(united.mesh)
    method = 'heightfield+union'
    timings.unionMs = performance.now() - t0
  } else {
    timings.unionMs = 0
    blocked = continuousDraft ? outwardMesh(hull) : keepLargestShell(outwardMesh(hull), warnings)
    const snap = continuousDraft
      ? { mesh: blocked, reprojectedVertices: 0, raisedVertices: 0 }
      : reprojectRoofOntoOriginal(blocked, local, field, baseZ, field.step)
    blocked = continuousDraft ? snap.mesh : keepLargestShell(outwardMesh(snap.mesh), warnings)
    reprojectedVertices = snap.reprojectedVertices
    raisedVertices = snap.raisedVertices
    method = 'heightfield+reproject'
    timings.reprojectMs = performance.now() - t0
  }
  if (continuousDraft && !exactUnion) {
    // Remeshing the already closed height field introduced slivers before the
    // boolean. Its indexed grid is a valid solid; keep it for this operation.
    // Coincident roofs also create Float32 slivers in the boolean itself.
    // Separate only that derived operand, then recover the complete Original.
    const unionStart = performance.now()
    const separated=separateEnvelopeContacts(hull,local,baseZ)
    blocked=(await unionIndexed([separated.mesh,local])).mesh
    contactRegularization={maxOffsetMm:separated.maxOffsetMm,affectedVertices:separated.affectedVertices,searchMm:separated.searchMm,sliverCollapses:0,maxSliverDisplacementMm:0,validation:null}
    if (!isClosedSolid(blocked)) {
      // A negative internal shell can be a microscopic pocket introduced by
      // lowering the derived roof near the added base. This inspection only
      // permits bounded retries; it never deletes, fills or accepts a shell.
      const inspection = inspectDerivedCavities(blocked)
      if (inspection.eligible) {
        let attempt = 0
        for (const scale of [.1, .01]) {
          attempt++
          const reduced = scaleEnvelopeSeparation(hull, separated.mesh, scale)
          const candidate = (await unionIndexed([reduced.mesh, local])).mesh
          if (!isClosedSolid(candidate)) continue
          const checkStart = performance.now()
          try {
            const candidateWorld = outwardMesh(transformMesh(direction>0?negateZ(candidate):candidate,frame))
            const checked = await repairBlockoutUnion(candidateWorld, () => outwardMesh(transformMesh(direction>0?negateZ(local):local,frame)))
            if (!checked.validation.valid || !isClosedSolid(checked.mesh)) continue
            precheckedUnion = checked; blocked = candidate
            contactRegularization.maxOffsetMm = reduced.maxOffsetMm
            contactRegularization.affectedVertices = reduced.affectedVertices
            contactRegularization.cavityPrevention = { inspection, attempts: attempt, scale, initialMaxOffsetMm: separated.maxOffsetMm, removedComponents: 0 }
            break
          } catch (error) {
            if (!(error instanceof Error) || !/no admite[n]? (?:reparación|regularización)/.test(error.message)) throw error
          } finally { retryValidationMs += performance.now() - checkStart }
        }
      }
      if (!precheckedUnion) {
        // Fill only negative derived shells proven wholly inside a validated
        // exterior. Multiple positive bodies, an Original cavity or shells
        // touching/crossing the exterior fail. No scan fragment is discarded.
        const checkStart = performance.now()
        try {
          const candidateWorld = transformMesh(direction>0?negateZ(blocked):blocked,frame)
          const filled = await fillDerivedBlockoutCavities(candidateWorld,
            () => transformMesh(direction>0?negateZ(local):local,frame))
          precheckedUnion = filled
          contactRegularization.cavityFill = filled.cavityFill
          blocked = transformMesh(filled.mesh, toLocal)
          if (direction > 0) blocked = negateZ(blocked)
          blocked = outwardMesh(blocked)
        } finally { retryValidationMs += performance.now() - checkStart }
      }
    }
    method = 'heightfield+regularized-union'
    timings.unionMs = performance.now() - unionStart - retryValidationMs
  }
  t0 = performance.now()
  if (!isClosedSolid(blocked)) {
    const topo = meshTopology(blocked)
    throw new Error(`Bloqueo no quedo cerrado: boundary=${topo.boundaryEdges} nm=${topo.nonManifoldEdges} cc=${topo.connectedComponents}.`)
  }
  // Judge the exact returned Float32 surface before expensive quality sampling.
  // Keep the local operand below for the established measurements; the checked
  // world-space mesh is separate and is transformed only once. Invalid unions
  // cannot spend tens of seconds computing statistics they will never return.
  const validationStart=performance.now()
  const world=precheckedUnion?.mesh ?? outwardMesh(transformMesh(direction>0?negateZ(blocked):blocked,frame))
  // Every derived path can acquire Float32 slivers, including zero-draft
  // reprojection and the explicit union. Preserve the same FULL-validated
  // bounded reconstruction for all of them.
  const checked = precheckedUnion ?? await repairBlockoutUnion(world,
    () => outwardMesh(transformMesh(direction>0?negateZ(local):local,frame)))
  if (!isClosedSolid(checked.mesh)) throw new Error('La unión no admite regularización geométrica: Bloqueo debe contener un solo componente cerrado.')
  timings.validationMs=retryValidationMs+performance.now()-validationStart
  // The exceptional reconstruction changes triangle connectivity. Its quality
  // measurements must describe the accepted surface, not the rejected Boolean
  // intermediate. Established direct/sliver-only results retain their metrics.
  if (checked.numericalRepair) {
    blocked = transformMesh(checked.mesh, toLocal)
    if (direction > 0) blocked = negateZ(blocked)
    blocked = outwardMesh(blocked)
  }
  t0=performance.now()
  const sampledObstructionZMm = measureResidualUndercut(blocked, baseZ)
  const envelopeGapZMm = envelopeGapZMmOn(blocked, field, baseZ, draftAngle)
  const residualUndercutMm = envelopeGapZMm
  const blockedVolume = Math.abs(signedVolume(blocked))
  const addedVolumeMm3 = blockedVolume - originalVolume
  if (addedVolumeMm3 < -Math.max(0.05, originalVolume * 1e-4)) {
    throw new Error(`Bloqueo perdio volumen respecto a Original (${addedVolumeMm3.toFixed(3)} mm3).`)
  }
  if (addedVolumeMm3 <= 0.05 && retentiveFaces > 0) {
    throw new Error(`Bloqueo no relleno socavados: volumen anadido ${addedVolumeMm3.toFixed(3)} mm3 con ${retentiveFaces} caras bajo el umbral del eje.`)
  }
  const quality = method === 'copy'
    ? { maxOriginalProtrusionMm: 0, occlusalErrorP95Mm: 0 }
    : measureQuality(local, blocked, baseZ)
  if (method !== 'copy' && quality.maxOriginalProtrusionMm > 0.02) {
    warnings.push(`Bloqueo intermedio: Original asoma hasta ${quality.maxOriginalProtrusionMm.toFixed(3)} mm; usa exactUnion si necesitas contencion exacta.`)
  }

  timings.selectMs = performance.now() - t0
  blocked=checked.mesh
  if(contactRegularization){
    contactRegularization.sliverCollapses=checked.collapses
    contactRegularization.maxSliverDisplacementMm=checked.maxDisplacementMm
    contactRegularization.candidateValidations=checked.candidateValidations
    contactRegularization.fullValidations=checked.fullValidations
    contactRegularization.numericalRepair=checked.numericalRepair
    contactRegularization.validation=checked.validation
    if(contactRegularization.affectedVertices||checked.collapses)warnings.push(`Bloqueo: contactos del derivado regularizados hasta ${contactRegularization.maxOffsetMm.toFixed(4)} mm y ${checked.collapses} aristas diminutas reparadas. Original se conserva intacto; validación geométrica completa sin defectos.`)
    if(checked.numericalRepair){
      const repair=checked.numericalRepair,altitude=repair.altitudeRepair
      const moves=repair.crossingVertices+(altitude?.movedVertices??0)
      const distance=Math.max(repair.maxCrossingDisplacementMm,altitude?.maxDisplacementMm??0)
      warnings.push(`Bloqueo: se repararon costuras numéricas del derivado y se realizaron ${moves} ajustes de puntos nuevos hasta ${distance.toFixed(7)} mm. Escaneo conservado y validación completa sin cruces ni caras degeneradas.`)
    }
    if(contactRegularization.cavityPrevention)warnings.push(`Bloqueo: se evitó una cavidad del material añadido reduciendo la separación de contacto a ${contactRegularization.maxOffsetMm.toFixed(7)} mm. No se eliminaron componentes; la unión final es un solo cuerpo cerrado con validación completa.`)
    if(contactRegularization.cavityFill)warnings.push(`Bloqueo: se rellenaron ${contactRegularization.cavityFill.cavities} cavidades internas del material derivado, certificadas dentro de su superficie exterior. Se conserva Original y la geometría final está cerrada, sin cruces ni caras degeneradas.`)
  }

  const elapsedMs = performance.now() - started
  const copiedOriginal = addedVolumeMm3 <= 0.05
  return {
    mesh: blocked,
    geometryValidation: checked.validation,
    zeroDraftCoverage,
    selectedFaces: retentiveFaces,
    patches: occupied,
    draftDistance,
    insertionAxis,
    copiedOriginal,
    localDeduplication,
    contactRegularization,
    localUnion,
    remesh,
    method,
    addedVolumeMm3: Math.max(0, addedVolumeMm3),
    maxUndercutDepthMm,
    residualUndercutMm,
    envelopeGapZMm,
    sampledObstructionZMm,
    cellMm: field.step,
    grid: [field.nx, field.ny],
    reprojectedVertices,
    raisedVertices,
    maxOriginalProtrusionMm: quality.maxOriginalProtrusionMm,
    occlusalErrorP95Mm: quality.occlusalErrorP95Mm,
    elapsedMs,
    timings: {
      frameMs: Math.round(timings.frameMs),
      rasterMs: Math.round(timings.rasterMs),
      coneMs: Math.round(timings.coneMs),
      solidMs: Math.round(timings.solidMs),
      unionMs: Math.round(timings.unionMs),
      remeshMs: Math.round(timings.remeshMs ?? 0),
      reprojectMs: Math.round(timings.reprojectMs),
      selectMs: Math.round(timings.selectMs),
      validationMs: Math.round(timings.validationMs??0),
    },
    warnings,
  }
}
