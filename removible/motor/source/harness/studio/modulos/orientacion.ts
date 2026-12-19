// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/**
 * Auto-orientación al importar, antagonista con la misma rotación, aviso de unidades.
 *
 * Módulo autónomo. Sin disco, sin estado global, sin remallado por vóxel.
 * Geometría: `engine/preparation.py::align_open_scan` (plano del borde + masa dental → +Z).
 * El antagonista aplica la matriz que el Original sí recibió; en Blender no se aplicaba.
 */
import * as THREE from 'three'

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

export type Mat4Rows = [number, number, number, number][]

/** Métricas de `align_open_scan` (P:45-70). `autoaligned` en minúscula, como Python. */
export type ImportOrientationMetrics = {
  autoaligned: boolean
  matrix: Mat4Rows
  method: 'main boundary plane; dental mass points toward +Z'
  reason?: string
  boundaryVertices?: number
  boundaryPlaneRmsMm?: number
  planeCondition?: number
  dentalSideMm?: number
  sourceAxis?: number[]
}

/**
 * Lo que el worker debe guardar en `nativo-state.json` (equivalente a
 * `ppr_import_rotation`: 16 floats fila por fila).
 */
export type ImportOrientationState = {
  applied: boolean
  autoaligned: boolean
  matrix: Mat4Rows
  rotation: number[]
  method: ImportOrientationMetrics['method']
  reason?: string
  boundaryVertices?: number
  boundaryPlaneRmsMm?: number
  planeCondition?: number
  dentalSideMm?: number
  sourceAxis?: number[]
}

export type AlignOpenScanResult = {
  mesh: MeshData
  importOrientation: ImportOrientationMetrics
  state: ImportOrientationState
  metrics: { importOrientation: ImportOrientationMetrics }
  warnings: string[]
  topology: TopologyReport
}

export type ImportReferenceMetrics = {
  preservedCase: true
  autoAligned: boolean
  matrix: Mat4Rows
  units: 'mm'
  vertices: number
  triangles: number
  closed: boolean
  boundaryEdges: number
  nonManifoldEdges: number
  volume: number
  bounds: number[][]
}

export type ImportReferenceResult = {
  mesh: MeshData
  metrics: { importReference: ImportReferenceMetrics }
  warnings: string[]
  topology: TopologyReport
}

export const ALIGN_METHOD = 'main boundary plane; dental mass points toward +Z' as const
export const ALIGN_WARNING =
  'La copia importada se orientó según su borde y la masa dental para trabajar sobre Z.'

const IDENTITY_ROWS: Mat4Rows = [
  [1, 0, 0, 0],
  [0, 1, 0, 0],
  [0, 0, 1, 0],
  [0, 0, 0, 1],
]

const ALIGN_DOT = 0.99999
const MIN_BOUNDARY_VERTS = 12
const MIN_SPREAD_MM = 1
const MAX_PLANE_CONDITION = 0.35
const MIN_SEPARATION_MM = 0.5
const UNITS_MIN_MM = 15
const UNITS_MAX_MM = 200
const NONEMPTY_VERTS = 4
const NONEMPTY_TRIS = 4

function cloneMesh(mesh: MeshData): MeshData {
  return { positions: new Float32Array(mesh.positions), indices: new Uint32Array(mesh.indices) }
}

function identityMetrics(): ImportOrientationMetrics {
  return {
    autoaligned: false,
    matrix: IDENTITY_ROWS.map((row) => [...row]) as Mat4Rows,
    method: ALIGN_METHOD,
  }
}

function flattenRows(rows: Mat4Rows): number[] {
  const out: number[] = []
  for (const row of rows) out.push(row[0], row[1], row[2], row[3])
  return out
}

export function persistableImportOrientation(metrics: ImportOrientationMetrics): ImportOrientationState {
  return {
    applied: metrics.autoaligned,
    autoaligned: metrics.autoaligned,
    matrix: metrics.matrix.map((row) => [...row]) as Mat4Rows,
    rotation: flattenRows(metrics.matrix),
    method: metrics.method,
    reason: metrics.reason,
    boundaryVertices: metrics.boundaryVertices,
    boundaryPlaneRmsMm: metrics.boundaryPlaneRmsMm,
    planeCondition: metrics.planeCondition,
    dentalSideMm: metrics.dentalSideMm,
    sourceAxis: metrics.sourceAxis ? [...metrics.sourceAxis] : undefined,
  }
}

function matrix4ToRows(matrix: THREE.Matrix4): Mat4Rows {
  const e = matrix.elements
  return [
    [e[0], e[4], e[8], e[12]],
    [e[1], e[5], e[9], e[13]],
    [e[2], e[6], e[10], e[14]],
    [e[3], e[7], e[11], e[15]],
  ]
}

function rowsToMatrix4(rows: Mat4Rows): THREE.Matrix4 {
  const m = new THREE.Matrix4()
  m.set(
    rows[0][0], rows[0][1], rows[0][2], rows[0][3],
    rows[1][0], rows[1][1], rows[1][2], rows[1][3],
    rows[2][0], rows[2][1], rows[2][2], rows[2][3],
    rows[3][0], rows[3][1], rows[3][2], rows[3][3],
  )
  return m
}

function transformPositions(positions: Float32Array, matrix: THREE.Matrix4): Float32Array {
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

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

function positionKey(positions: ArrayLike<number>, vertex: number): string {
  const base = vertex * 3
  return `${Math.round(positions[base] * 1e5)}:${Math.round(positions[base + 1] * 1e5)}:${Math.round(positions[base + 2] * 1e5)}`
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
  return [
    [minX, minY, minZ],
    [maxX, maxY, maxZ],
  ]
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
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ] as [number, number][]) {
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

function maxSideMm(bounds: number[][]): number {
  return Math.max(bounds[1][0] - bounds[0][0], bounds[1][1] - bounds[0][1], bounds[1][2] - bounds[0][2])
}

export function unitsWarningForBounds(bounds: number[][]): string | null {
  const side = maxSideMm(bounds)
  if (!Number.isFinite(side)) return null
  const shown = Number(side.toFixed(1))
  if (side < UNITS_MIN_MM) {
    return `La caja del modelo mide ${shown} mm en su lado mayor. No parece una arcada en milímetros; si el archivo está en pulgadas, reexpórtalo en mm.`
  }
  if (side > UNITS_MAX_MM) {
    return `La caja del modelo mide ${shown} mm en su lado mayor. No parece una arcada en milímetros; si el archivo está en micras, reexpórtalo en mm.`
  }
  return null
}

function requireNonempty(mesh: MeshData, label: string): void {
  const vertices = mesh.positions.length / 3
  const triangles = mesh.indices.length / 3
  if (vertices < NONEMPTY_VERTS || triangles < NONEMPTY_TRIS) {
    throw new Error(`${label} produjo una malla vacía. Revisa posición y dimensiones.`)
  }
}

type BoundaryCluster = {
  ordered: number[]
  lengthMm: number
}

type BoundaryWalk = {
  nonManifoldInterior: boolean
  loops: BoundaryCluster[]
}

function walkBoundaryLoops(mesh: MeshData): BoundaryWalk {
  const vertexCount = mesh.positions.length / 3
  const edgeCounts = new Map<string, number>()
  const edgeRep = new Map<string, [number, number]>()
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const a = mesh.indices[i]
    const b = mesh.indices[i + 1]
    const c = mesh.indices[i + 2]
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ] as [number, number][]) {
      if (u === v || u >= vertexCount || v >= vertexCount) continue
      const key = edgeKey(u, v)
      edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1)
      if (!edgeRep.has(key)) edgeRep.set(key, [u, v])
    }
  }

  let nonManifoldInterior = false
  const remaining = new Set<string>()
  const undirected = new Map<number, number[]>()
  for (const [key, count] of edgeCounts) {
    if (count > 2) nonManifoldInterior = true
    if (count !== 1) continue
    remaining.add(key)
    const [u, v] = edgeRep.get(key)!
    let nu = undirected.get(u)
    if (!nu) undirected.set(u, (nu = []))
    nu.push(v)
    let nv = undirected.get(v)
    if (!nv) undirected.set(v, (nv = []))
    nv.push(u)
  }

  const loops: BoundaryCluster[] = []
  while (remaining.size) {
    const seedKey = remaining.values().next().value as string
    const cluster = new Set<string>()
    const pending = [seedKey]
    while (pending.length) {
      const key = pending.pop()!
      if (!remaining.has(key)) continue
      remaining.delete(key)
      cluster.add(key)
      const [u, v] = edgeRep.get(key)!
      for (const vert of [u, v]) {
        for (const other of undirected.get(vert) ?? []) {
          const next = edgeKey(vert, other)
          if (remaining.has(next)) pending.push(next)
        }
      }
    }

    const degree = new Map<number, number>()
    for (const key of cluster) {
      const [u, v] = edgeRep.get(key)!
      degree.set(u, (degree.get(u) ?? 0) + 1)
      degree.set(v, (degree.get(v) ?? 0) + 1)
    }
    for (const count of degree.values()) {
      if (count !== 2) {
        throw Object.assign(new Error('El borde tiene ramificaciones. Repara ese contorno antes de cerrarlo.'), {code:'branched-boundary',nonManifoldInterior})
      }
    }

    const [seedU, seedV] = edgeRep.get(seedKey)!
    const ordered = [seedU]
    let previous = seedU
    let current = seedV
    const used = new Set<string>([seedKey])
    while (current !== seedU) {
      ordered.push(current)
      const neighbors = undirected.get(current) ?? []
      let next: number | undefined
      for (const cand of neighbors) {
        const key = edgeKey(current, cand)
        if (cluster.has(key) && !used.has(key) && cand !== previous) {
          next = cand
          used.add(key)
          break
        }
      }
      if (next === undefined) throw new Error('No se pudo recorrer el contorno abierto.')
      previous = current
      current = next
      if (ordered.length > degree.size) throw new Error('No se pudo recorrer el contorno abierto.')
    }

    let lengthMm = 0
    const p = mesh.positions
    for (let i = 0; i < ordered.length; i++) {
      const a = ordered[i] * 3
      const b = ordered[(i + 1) % ordered.length] * 3
      lengthMm += Math.hypot(p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2])
    }
    loops.push({ ordered, lengthMm })
  }

  loops.sort((a, b) => b.lengthMm - a.lengthMm)
  return { nonManifoldInterior, loops }
}

/**
 * Eigensistema simétrico 3×3 (Jacobi). Valores ascendentes; `vectors[i]` es el autovector i.
 * Equivale a `np.linalg.eigh` sobre la covarianza 3×3 del lazo.
 */
function symmetricEigh3(
  a00: number,
  a01: number,
  a02: number,
  a11: number,
  a12: number,
  a22: number,
): { values: [number, number, number]; vectors: [[number, number, number], [number, number, number], [number, number, number]] } {
  const A = [
    [a00, a01, a02],
    [a01, a11, a12],
    [a02, a12, a22],
  ]
  const V = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ]
  for (let sweep = 0; sweep < 32; sweep++) {
    let p = 0
    let q = 1
    let max = Math.abs(A[0][1])
    const off02 = Math.abs(A[0][2])
    if (off02 > max) {
      max = off02
      p = 0
      q = 2
    }
    const off12 = Math.abs(A[1][2])
    if (off12 > max) {
      max = off12
      p = 1
      q = 2
    }
    if (max < 1e-18) break
    const app = A[p][p]
    const aqq = A[q][q]
    const apq = A[p][q]
    const tau = (aqq - app) / (2 * apq)
    const t = (tau >= 0 ? 1 : -1) / (Math.abs(tau) + Math.hypot(1, tau))
    const c = 1 / Math.hypot(1, t)
    const s = t * c
    for (let k = 0; k < 3; k++) {
      if (k === p || k === q) continue
      const akp = A[k][p]
      const akq = A[k][q]
      A[k][p] = A[p][k] = c * akp - s * akq
      A[k][q] = A[q][k] = s * akp + c * akq
    }
    A[p][p] = c * c * app + s * s * aqq - 2 * s * c * apq
    A[q][q] = s * s * app + c * c * aqq + 2 * s * c * apq
    A[p][q] = A[q][p] = 0
    for (let k = 0; k < 3; k++) {
      const vkp = V[k][p]
      const vkq = V[k][q]
      V[k][p] = c * vkp - s * vkq
      V[k][q] = s * vkp + c * vkq
    }
  }
  const items: { value: number; vector: [number, number, number] }[] = [0, 1, 2].map((i) => ({
    value: A[i][i],
    vector: [V[0][i], V[1][i], V[2][i]] as [number, number, number],
  }))
  items.sort((a, b) => a.value - b.value)
  return {
    values: [items[0].value, items[1].value, items[2].value],
    vectors: [items[0].vector, items[1].vector, items[2].vector],
  }
}

function meanOfVertices(positions: Float32Array, indices?: number[]): [number, number, number] {
  let sx = 0
  let sy = 0
  let sz = 0
  let n = 0
  if (indices) {
    n = indices.length
    for (const v of indices) {
      const b = v * 3
      sx += positions[b]
      sy += positions[b + 1]
      sz += positions[b + 2]
    }
  } else {
    n = positions.length / 3
    for (let i = 0; i + 2 < positions.length; i += 3) {
      sx += positions[i]
      sy += positions[i + 1]
      sz += positions[i + 2]
    }
  }
  if (n === 0) return [0, 0, 0]
  return [sx / n, sy / n, sz / n]
}

function sampleCovariance3(positions: Float32Array, indices: number[], center: [number, number, number]): {
  values: [number, number, number]
  vectors: [[number, number, number], [number, number, number], [number, number, number]]
} {
  let cxx = 0
  let cxy = 0
  let cxz = 0
  let cyy = 0
  let cyz = 0
  let czz = 0
  const n = indices.length
  for (const v of indices) {
    const b = v * 3
    const dx = positions[b] - center[0]
    const dy = positions[b + 1] - center[1]
    const dz = positions[b + 2] - center[2]
    cxx += dx * dx
    cxy += dx * dy
    cxz += dx * dz
    cyy += dy * dy
    cyz += dy * dz
    czz += dz * dz
  }
  const d = Math.max(1, n - 1)
  return symmetricEigh3(cxx / d, cxy / d, cxz / d, cyy / d, cyz / d, czz / d)
}

function rotationNormalToZ(nx: number, ny: number, nz: number): THREE.Matrix4 {
  const from = new THREE.Vector3(nx, ny, nz)
  const len = from.length()
  if (len < 1e-12) return new THREE.Matrix4()
  from.multiplyScalar(1 / len)
  const q = new THREE.Quaternion().setFromUnitVectors(from, new THREE.Vector3(0, 0, 1))
  return new THREE.Matrix4().makeRotationFromQuaternion(q)
}

function collectWarnings(bounds: number[][], aligned: boolean): string[] {
  const warnings: string[] = []
  if (aligned) warnings.push(ALIGN_WARNING)
  const units = unitsWarningForBounds(bounds)
  if (units) warnings.push(units)
  return warnings
}

/**
 * Rota rígidamente un escaneo ABIERTO con plano de borde bien condicionado
 * para que la masa dental apunte a +Z. Cerrado o ambiguo: se conserva.
 * La escala no cambia.
 */
export function alignOpenScan(mesh: MeshData): AlignOpenScanResult {
  requireNonempty(mesh, 'Importar')
  const source = cloneMesh(mesh)
  const report = identityMetrics()
  let walk: ReturnType<typeof walkBoundaryLoops>
  try { walk = walkBoundaryLoops(source) } catch(error) {
    if ((error as any)?.code !== 'branched-boundary') throw error
    report.reason = (error as any).nonManifoldInterior ? 'nonmanifold edges' : 'branched boundary; orientation retained'
    const topology=meshTopology(source)
    return {mesh:source,importOrientation:report,state:persistableImportOrientation(report),metrics:{importOrientation:report},
      warnings:[...collectWarnings(topology.bounds,false),'Original conserva su orientación: el borde está ramificado; repara la malla antes de continuar.'],topology}
  }

  if (walk.nonManifoldInterior) {
    report.reason = 'nonmanifold edges'
    const topology = meshTopology(source)
    return {
      mesh: source,
      importOrientation: report,
      state: persistableImportOrientation(report),
      metrics: { importOrientation: report },
      warnings: collectWarnings(topology.bounds, false),
      topology,
    }
  }
  if (walk.loops.length === 0) {
    report.reason = 'closed source; orientation retained'
    const topology = meshTopology(source)
    return {
      mesh: source,
      importOrientation: report,
      state: persistableImportOrientation(report),
      metrics: { importOrientation: report },
      warnings: collectWarnings(topology.bounds, false),
      topology,
    }
  }

  const loop = walk.loops[0]
  const vertices = loop.ordered
  const center = meanOfVertices(source.positions, vertices)
  const { values, vectors } = sampleCovariance3(source.positions, vertices, center)
  let nx = vectors[0][0]
  let ny = vectors[0][1]
  let nz = vectors[0][2]
  const mass = meanOfVertices(source.positions)
  const mx = mass[0] - center[0]
  const my = mass[1] - center[1]
  const mz = mass[2] - center[2]
  if (nx * mx + ny * my + nz * mz < 0) {
    nx = -nx
    ny = -ny
    nz = -nz
  }
  const spread = Math.sqrt(Math.max(0, values[1]))
  const rms = Math.sqrt(Math.max(0, values[0]))
  const separation = nx * mx + ny * my + nz * mz
  report.boundaryVertices = vertices.length
  report.boundaryPlaneRmsMm = rms
  report.planeCondition = rms / Math.max(spread, 1e-9)
  report.dentalSideMm = separation
  report.sourceAxis = [nx, ny, nz]

  if (vertices.length < MIN_BOUNDARY_VERTS || spread < MIN_SPREAD_MM || rms / spread > MAX_PLANE_CONDITION || separation < MIN_SEPARATION_MM) {
    report.reason = 'ambiguous boundary plane; orientation retained'
    const topology = meshTopology(source)
    return {
      mesh: source,
      importOrientation: report,
      state: persistableImportOrientation(report),
      metrics: { importOrientation: report },
      warnings: collectWarnings(topology.bounds, false),
      topology,
    }
  }

  if (nx * 0 + ny * 0 + nz * 1 < ALIGN_DOT) {
    const rotation = rotationNormalToZ(nx, ny, nz)
    source.positions = transformPositions(source.positions, rotation)
    report.autoaligned = true
    report.matrix = matrix4ToRows(rotation)
  }

  const topology = meshTopology(source)
  return {
    mesh: source,
    importOrientation: report,
    state: persistableImportOrientation(report),
    metrics: { importOrientation: report },
    warnings: collectWarnings(topology.bounds, report.autoaligned),
    topology,
  }
}

function storedImportTransform(state: ImportOrientationState | ImportOrientationMetrics | null | undefined): Mat4Rows {
  // Never estimate another frame from the reference. Even an identity import must
  // retain the explicit work transform so a reopened case has the same contract.
  if (!state) throw new Error('Falta la transformación de importación de la malla de trabajo. Importa primero Trabajo.')
  const matrix = state.matrix
  if (!Array.isArray(matrix) || matrix.length !== 4 || matrix.some(row => !Array.isArray(row) || row.length !== 4 || row.some(x => !Number.isFinite(x))) ||
      matrix[3][0] !== 0 || matrix[3][1] !== 0 || matrix[3][2] !== 0 || matrix[3][3] !== 1) {
    throw new Error('La transformación guardada de Trabajo no es válida; no se puede preservar el registro de la referencia.')
  }
  return matrix as Mat4Rows
}

/**
 * Importa el antagonista conservando el caso y le aplica la misma rotación
 * de importación que recibió Original. En Blender `autoAligned` era siempre false.
 */
export function importReference(
  mesh: MeshData,
  importOrientation?: ImportOrientationState | ImportOrientationMetrics | null,
): ImportReferenceResult {
  requireNonempty(mesh, 'Referencia')
  const source = cloneMesh(mesh)
  const matrix = storedImportTransform(importOrientation)
  let autoAligned = false
  let used = IDENTITY_ROWS.map((row) => [...row]) as Mat4Rows
  if (matrix) {
    source.positions = transformPositions(source.positions, rowsToMatrix4(matrix))
    autoAligned = matrix.some((row, i) => row.some((value, j) => value !== IDENTITY_ROWS[i][j]))
    used = matrix.map((row) => [...row]) as Mat4Rows
  }
  const topology = meshTopology(source)
  const importReferenceMetrics: ImportReferenceMetrics = {
    preservedCase: true,
    autoAligned,
    matrix: used,
    units: 'mm',
    vertices: topology.vertices,
    triangles: topology.triangles,
    closed: topology.closed,
    boundaryEdges: topology.boundaryEdges,
    nonManifoldEdges: topology.nonManifoldEdges,
    volume: topology.volume,
    bounds: topology.bounds,
  }
  return {
    mesh: source,
    metrics: { importReference: importReferenceMetrics },
    warnings: collectWarnings(topology.bounds, false),
    topology,
  }
}
