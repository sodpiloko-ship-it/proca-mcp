// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/**
 * Remallado uniforme para esculpir (Trabajo, Estructura, Escultura).
 *
 * Modulo autonomo. Sin disco, sin estado global, sin remallado por voxel.
 * Metodo: isotropico Botsch-Kobbelt (partir / colapsar / voltear / relajar) + reproyeccion por BVH sobre
 * la superficie de entrada. Todo sobre arreglos tipados (adyacencia CSR + medias aristas), sin Map/Set por
 * vertice: una malla de 600 mil triangulos cabe en decenas de MB y tarda segundos, no minutos.
 *
 * Contrato de entrada: malla CERRADA POR INDICE (cada arista en exactamente 2 caras). NO se suelda por
 * posicion: la salida de Manifold trae vertices coincidentes con indices distintos (aletas de area cero,
 * contactos entre laminas) y soldarlos abre la malla. La soldadura es controlada: se hace por colapso de
 * arista con condicion de enlace (solo donde es topologicamente valido); las coincidencias que quedan
 * (laminas que se tocan) se separan 0.2 micras en la direccion de la normal. La salida es 2-variedad,
 * cerrada y con un vertice por posicion.
 *
 * Varias cascaras: cada una se remalla por separado (su propio BVH) y se vuelven a juntar; el numero de
 * cascaras de salida es el de entrada (si no, error).
 */
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { getManifold } from '../../../core/src/geometry/manifold'
import { buildEdgeTable, quantizedVertexIds } from './topologia-rapida'
import { meshTopology as indexedMeshTopology } from './cera'
import { validateIntersections, type IntersectionReport } from './geometry-validator'
import { splitIndexedSurface } from './remallado-superficie'
import { consumeBlockoutRemeshCertificate, type BlockoutRemeshCertificate } from './bloqueo-certificado'
import { analyzeTopology } from './orientacion-topologica'
import { validateCertifiedPartition, type CertifiedPartition, type CertifiedPartitionReport } from './cierre'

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

export type RemeshRegion = {
  center: Vec3
  radius: number
}

export type RemeshMethod = 'isotropic' | 'engine-split' | 'manifold-refine'

export type RemeshForSculptOptions = {
  /** Stop indexed refinement once its existing p95 quality criterion is met. */
  stopAtQuality?: boolean
  /** One-use, exact-buffer proof issued by the immediate Bloqueo operation. */
  blockoutCertificate?: BlockoutRemeshCertificate
  /** Upper split threshold relative to target edge (standard 4/3 for adaptive refinement). */
  splitThresholdRatio?: number
  /** Scan preparation: no global volume displacement or coincident-position repair. */
  preserveAnatomy?: boolean
  /** Internal local remesh mask: 1 editable, 0 fixed. Indexed input must have no loose vertices. */
  editableVertices?: Uint8Array
  /** Fresh in-memory closure proof; never loaded from project metadata. */
  certifiedPartition?: CertifiedPartition
  /** Conserva la proyección XY de un campo de alturas: sólo operaciones topológicas protegidas. */
  preserveHeightField?: boolean
  /** Longitud de arista objetivo en mm. Contrato: voxel/unionVoxel/finalVoxel. */
  targetEdgeMm?: unknown
  /** Tope de triangulos. Si no cabe, se sube la arista y se avisa. */
  maxTriangles?: unknown
  /** Presupuesto de tiempo en ms. Si se agota, se para y se avisa. */
  timeBudgetMs?: unknown
  /** Iteraciones split->collapse->flip->relax. */
  iterations?: unknown
  /** Remallar solo una esfera, dejando el resto intacto. */
  region?: RemeshRegion | null
  /** Forzar un candidato (por omision el isotropico con reproyeccion). */
  method?: RemeshMethod
  /** Diagnostico: recibe una linea por iteracion (operaciones y aristas). */
  trace?: (line: string) => void
  /**
   * Superficie que debe quedar DENTRO del resultado (p. ej. Original dentro de Trabajo). Un remallado
   * reproyectado corta las cuerdas por dentro de las zonas convexas: tras remallar se empuja la malla hacia
   * afuera, solo donde hace falta, hasta que ningun vertice de esta superficie quede fuera (tolerancia 5 micras).
   */
  contain?: MeshData | null
}

export type ContainmentReport = {
  checked: number
  outsideBefore: number
  maxOutsideBeforeMm: number
  outsideAfter: number
  maxOutsideAfterMm: number
  rounds: number
  movedVertices: number
  maxPushMm: number
}

export type EdgeLengthReport = {
  count: number
  p5: number
  median: number
  p95: number
  mean: number
  min: number
  max: number
}

export type RemeshMetrics = {
  inputValidationReused?: boolean
  refinementError?: { code: string; message: string }
  scope?: 'added-base'
  skippedReason?: 'no-added-base-vertices' | 'fixed-region'
  operations?: { split: number; collapse: number; flip: number }
  sampledBaseDeviation?: { sample: 'vertices-and-centroids'; limitMm: number; forwardMaxMm: number; reverseMaxMm: number }
  geometryValidation?: IntersectionReport | CertifiedPartitionReport
  rejectedRefinement?: IntersectionReport
  restoredExactBase?: boolean
  qualityAchieved?: boolean
  surfacePreserved?: boolean
  subdivision?: { splitEdges: number; passes: number; budgetLimited: boolean; timeBudgetExceeded: boolean; precisionLimited: boolean; protectedEdges: number }
  method: RemeshMethod | 'isotropic-reproject' | 'isotropic-heightfield' | 'validated-surface'
  requestedEdgeMm: number
  appliedEdgeMm: number
  budgetRaised: boolean
  local: boolean
  trianglesIn: number
  trianglesOut: number
  verticesOut: number
  shells: number
  edges: EdgeLengthReport
  /** Desviacion maxima de los centros de triangulo de la salida a la superficie de entrada (error de cuerda). */
  maxDeviationMm: number
  meanDeviationMm: number
  volumeBefore: number
  volumeAfter: number
  volumeDeltaPct: number
  elapsedMs: number
  peakHeapMb: number
  peakRssMb: number
  closed: boolean
  nonManifoldEdges: number
  connectedComponents: number
  /** Vertices coincidentes separados 0.2 micras (laminas que se tocan en la entrada). */
  separatedContacts: number
  timingsMs: Record<string, number>
  containment: ContainmentReport | null
}

export type RemeshResult = {
  mesh: MeshData
  topology: TopologyReport
  metrics: { remesh: RemeshMetrics }
  warnings: string[]
  remeshed: boolean
  voxelMm: number
}

export class PreparationRefinementError extends Error {
  constructor(public readonly code: 'prepare_refinement_geometry' | 'prepare_refinement_deviation' | 'prepare_refinement_topology', message: string) {
    super(message); this.name='PreparationRefinementError'
  }
}

/** Only classified candidate failures may restore a freshly revalidated base.
 * Proof, source-identity, programming and I/O errors must still fail the job. */
export function preservePreparedBaseAfterRefinement(mesh: MeshData, edgeMm: number, error: PreparationRefinementError, certifiedPartition?: CertifiedPartition): RemeshResult {
  if (!(error instanceof PreparationRefinementError)) throw error
  assertPreparedBaseTopology(mesh)
  const result=validateWorkSurface(mesh,edgeMm,certifiedPartition)
  result.metrics.remesh.scope='added-base';result.metrics.remesh.refinementError={code:error.code,message:error.message}
  result.warnings=[`La base quedó cerrada y validada. No se aplicó el refinado: ${error.message} La calidad de remallado sigue pendiente.`]
  return result
}

function assertPreparedBaseTopology(mesh: MeshData): void {
  const health = analyzeTopology(mesh)
  if (!health.closed || health.openEdges || health.nonManifoldEdges || health.nonManifoldVertices ||
      health.branchedVertices || health.looseVertices || health.invalidFaces || health.invalidVertices || health.inconsistentEdges) {
    throw new Error('La base requiere una superficie cerrada, manifold y orientada antes del remallado.')
  }
}

export type CandidateMeasurement = {
  method: RemeshMethod | 'engine-isotropic'
  elapsedMs: number
  triangles: number
  closed: boolean
  nonManifoldEdges: number
  connectedComponents: number
  maxDeviationMm: number
  volumeDeltaPct: number
  edges: EdgeLengthReport
  error?: string
}

export const DEFAULT_TARGET_EDGE_MM = 0.2
export const DEFAULT_MAX_TRIANGLES = 600_000
export const DEFAULT_TIME_BUDGET_MS = 25_000
export const TARGET_EDGE_MIN_MM = 0.04
export const TARGET_EDGE_MAX_MM = 0.6

const MIN_TRIS = 4
const EQUILATERAL_AREA = Math.sqrt(3) / 4
/** Separacion (mm) entre vertices coincidentes que no se pueden soldar (laminas en contacto). */
const CONTACT_SEPARATION_MM = 0.0002

/** Norma euclidiana de 3 componentes. Math.hypot es varias veces mas lento y aqui se llama millones de veces. */
function norm3(x: number, y: number, z: number): number {
  return Math.sqrt(x * x + y * y + z * z)
}

function finiteNumber(value: unknown, label: string): number {
  if (typeof value === 'boolean' || typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label}: introduce un número entre los límites del contrato.`)
  }
  return value
}

function numberInRange(value: unknown, low: number, high: number, label: string, fallback: number): number {
  if (value === undefined || value === null) return fallback
  const n = finiteNumber(value, label)
  if (n < low || n > high) {
    throw new Error(`${label}: introduce un número entre ${low} y ${high}.`)
  }
  return n
}

function integerInRange(value: unknown, low: number, high: number, label: string, fallback: number): number {
  if (value === undefined || value === null) return fallback
  const n = finiteNumber(value, label)
  if (!Number.isInteger(n) || n < low || n > high) {
    throw new Error(`${label}: introduce un número entero entre ${low} y ${high}.`)
  }
  return n
}

function cloneMesh(mesh: MeshData): MeshData {
  return { positions: new Float32Array(mesh.positions), indices: new Uint32Array(mesh.indices) }
}

function nextPow2(n: number): number {
  let p = 16
  while (p < n) p *= 2
  return p
}

function connectedComponents(indices: ArrayLike<number>, vertexCount: number): number {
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

/** Topologia por indice (aristas) + vertices coincidentes a 1e-5. `closed` exige un vertice por posicion. */
export function meshTopology(mesh: MeshData): TopologyReport {
  const vertexCount = mesh.positions.length / 3
  const table = buildEdgeTable(mesh.indices, false)
  let openEdges = 0
  let nonManifoldEdges = 0
  for (let i = 0; i < table.size; i++) {
    const c = table.count[i]
    if (c === 1) openEdges++
    else if (c > 2) nonManifoldEdges++
  }
  const usedVertices = new Uint8Array(vertexCount)
  for (let i = 0; i < mesh.indices.length; i++) {
    const v = mesh.indices[i]
    if (v < vertexCount) usedVertices[v] = 1
  }
  let looseVertices = 0
  for (let v = 0; v < vertexCount; v++) if (!usedVertices[v]) looseVertices++
  const duplicatePositions = vertexCount - quantizedVertexIds(mesh.positions, 1e5).count
  return {
    vertices: vertexCount,
    triangles: mesh.indices.length / 3,
    closed: openEdges === 0 && nonManifoldEdges === 0 && looseVertices === 0 && duplicatePositions === 0 && mesh.indices.length >= 12,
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

function compactUnused(mesh: MeshData): MeshData {
  const n = mesh.positions.length / 3
  const used = new Uint8Array(n)
  for (let i = 0; i < mesh.indices.length; i++) used[mesh.indices[i]] = 1
  const remap = new Int32Array(n)
  let next = 0
  for (let v = 0; v < n; v++) remap[v] = used[v] ? next++ : -1
  const positions = new Float32Array(next * 3)
  for (let v = 0; v < n; v++) {
    const r = remap[v]
    if (r < 0) continue
    positions[r * 3] = mesh.positions[v * 3]
    positions[r * 3 + 1] = mesh.positions[v * 3 + 1]
    positions[r * 3 + 2] = mesh.positions[v * 3 + 2]
  }
  const indices = new Uint32Array(mesh.indices.length)
  for (let i = 0; i < mesh.indices.length; i++) indices[i] = remap[mesh.indices[i]]
  return { positions, indices }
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
    area += 0.5 * norm3(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
  }
  return area
}

export function edgeLengthStats(mesh: MeshData): EdgeLengthReport {
  const p = mesh.positions
  const table = buildEdgeTable(mesh.indices, true)
  const n = table.size
  if (n === 0) return { count: 0, p5: 0, median: 0, p95: 0, mean: 0, min: 0, max: 0 }
  const lengths = new Float64Array(n)
  let sum = 0
  for (let i = 0; i < n; i++) {
    const u = table.u[i] * 3
    const v = table.v[i] * 3
    const L = norm3(p[u] - p[v], p[u + 1] - p[v + 1], p[u + 2] - p[v + 2])
    lengths[i] = L
    sum += L
  }
  lengths.sort()
  const at = (q: number): number => lengths[Math.min(n - 1, Math.max(0, Math.floor(q * (n - 1))))]
  return { count: n, p5: at(0.05), median: at(0.5), p95: at(0.95), mean: sum / n, min: lengths[0], max: lengths[n - 1] }
}

function meshToGeometry(mesh: MeshData): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(mesh.positions), 3))
  geo.setIndex(new THREE.BufferAttribute(new Uint32Array(mesh.indices), 1))
  geo.computeBoundingBox()
  geo.computeBoundingSphere()
  return geo
}

function meshFromGeometry(geo: THREE.BufferGeometry): MeshData {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  const idx = geo.getIndex()
  if (!idx) throw new Error('El remallado perdió el índice de la malla.')
  return compactUnused({
    positions: new Float32Array(pos.array as ArrayLike<number>),
    indices: Uint32Array.from(idx.array as ArrayLike<number>),
  })
}

function heapMb(): number {
  const proc = (globalThis as { process?: { memoryUsage?: () => { heapUsed: number } } }).process
  if (!proc?.memoryUsage) return 0
  return proc.memoryUsage().heapUsed / (1024 * 1024)
}

function rssMb(): number {
  const proc = (globalThis as { process?: { memoryUsage?: () => { rss: number } } }).process
  if (!proc?.memoryUsage) return 0
  return proc.memoryUsage().rss / (1024 * 1024)
}

/**
 * Distancia de los vertices de `target` a la superficie de `source`. Util para comparar dos mallas;
 * NO mide el error de cuerda de un remallado reproyectado (sus vertices estan sobre la superficie por
 * construccion): para eso `chordDeviation`.
 */
export function surfaceDeviation(source: MeshData, target: MeshData, sampleCap = 80_000): { maxMm: number; meanMm: number } {
  const geo = meshToGeometry(source)
  const bvh = new MeshBVH(geo)
  const p = new THREE.Vector3()
  const hit = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }
  const n = target.positions.length / 3
  const stride = n > sampleCap ? Math.ceil(n / sampleCap) : 1
  let max = 0
  let sum = 0
  let count = 0
  for (let v = 0; v < n; v += stride) {
    p.set(target.positions[v * 3], target.positions[v * 3 + 1], target.positions[v * 3 + 2])
    if (!bvh.closestPointToPoint(p, hit)) continue
    const d = hit.distance
    if (d > max) max = d
    sum += d
    count++
  }
  geo.dispose()
  return { maxMm: max, meanMm: count ? sum / count : 0 }
}

/** Error de cuerda: distancia de los centros de triangulo de `out` (y de sus puntos medios de arista) al BVH de la entrada. */
function chordDeviation(bvh: MeshBVH, out: MeshData, sampleCap = 25_000): { maxMm: number; sumMm: number; count: number } {
  const p = new THREE.Vector3()
  const hit = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }
  const tris = out.indices.length / 3
  const stride = tris > sampleCap ? Math.ceil(tris / sampleCap) : 1
  let max = 0
  let sum = 0
  let count = 0
  const pos = out.positions
  for (let f = 0; f < tris; f += stride) {
    const a = out.indices[f * 3] * 3
    const b = out.indices[f * 3 + 1] * 3
    const c = out.indices[f * 3 + 2] * 3
    p.set((pos[a] + pos[b] + pos[c]) / 3, (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3, (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3)
    if (!bvh.closestPointToPoint(p, hit)) continue
    if (hit.distance > max) max = hit.distance
    sum += hit.distance
    count++
  }
  return { maxMm: max, sumMm: sum, count }
}

/**
 * Triangulos esperados para una arista L: area / (area del equilatero) x 1.5. El 1.5 es medido: sobre el Trabajo
 * real (area 9.7 mil mm2) un remallado a 0.26 mm dejo 510 mil triangulos contra 330 mil del equilatero ideal
 * (creases, laminas finas y triangulos no equilateros).
 */
const TRIANGLE_OVERHEAD = 1.5

function estimateTrianglesForEdge(area: number, edgeMm: number): number {
  const L = Math.max(1e-4, edgeMm)
  return Math.ceil((TRIANGLE_OVERHEAD * area) / (EQUILATERAL_AREA * L * L))
}

function raiseEdgeToBudget(area: number, requested: number, maxTriangles: number): { edge: number; raised: boolean } {
  const estimated = estimateTrianglesForEdge(area, requested)
  if (estimated <= maxTriangles) return { edge: requested, raised: false }
  const edge = Math.min(TARGET_EDGE_MAX_MM, Math.sqrt((TRIANGLE_OVERHEAD * area) / (EQUILATERAL_AREA * maxTriangles)))
  return { edge: Math.max(requested, edge), raised: edge > requested + 1e-6 }
}

/** Entrada: cerrada POR INDICE (cada arista en 2 caras). No se suelda por posicion. Quita vertices sueltos. */
function validateInput(mesh: MeshData): MeshData {
  if (!mesh?.positions || !mesh?.indices) {
    throw new Error('Remesh produjo una malla vacía. Revisa posición y dimensiones.')
  }
  if (mesh.positions.length < 12 || mesh.indices.length < MIN_TRIS * 3) {
    throw new Error('Remesh produjo una malla vacía. Revisa posición y dimensiones.')
  }
  for (let i = 0; i < mesh.positions.length; i++) {
    if (!Number.isFinite(mesh.positions[i])) throw new Error('La malla tiene coordenadas no finitas. Repárala antes de remallar para esculpir.')
  }
  const vertexCount = mesh.positions.length / 3
  for (let i = 0; i < mesh.indices.length; i++) {
    if (mesh.indices[i] >= vertexCount) throw new Error('La malla tiene índices fuera de rango. Repárala antes de remallar para esculpir.')
  }
  const table = buildEdgeTable(mesh.indices, true)
  let open = 0
  let nonManifold = 0
  for (let i = 0; i < table.size; i++) {
    const c = table.count[i]
    if (c === 1) open++
    else if (c > 2) nonManifold++
  }
  if (open > 0) throw new Error('La malla debe estar cerrada (2-variedad) antes de remallar para esculpir.')
  if (nonManifold > 0) throw new Error('La malla tiene aristas no-variedad. Repárala antes de remallar para esculpir.')
  return compactUnused(cloneMesh(mesh))
}

function parseRegion(region: RemeshRegion | null | undefined, warnings: string[]): RemeshRegion | null {
  if (!region) return null
  const c = region.center
  if (!Array.isArray(c) || c.length !== 3) throw new Error('La región de remallado necesita un centro XYZ.')
  const center: Vec3 = [
    finiteNumber(c[0], 'Centro X de la región'),
    finiteNumber(c[1], 'Centro Y de la región'),
    finiteNumber(c[2], 'Centro Z de la región'),
  ]
  const radius = finiteNumber(region.radius, 'Radio de la región')
  if (radius <= 0 || radius > 80) {
    throw new Error('El radio de la región: introduce un número entre 0.1 y 80.')
  }
  if (radius < 0.1) warnings.push('El radio de la región es menor que 0.1 mm; puede no tocar triángulos.')
  return { center, radius }
}

function markRegion(mesh: MeshData, region: RemeshRegion | null): Uint8Array | null {
  if (!region) return null
  const n = mesh.positions.length / 3
  const inside = new Uint8Array(n)
  const [cx, cy, cz] = region.center
  const r2 = region.radius * region.radius
  for (let v = 0; v < n; v++) {
    const dx = mesh.positions[v * 3] - cx
    const dy = mesh.positions[v * 3 + 1] - cy
    const dz = mesh.positions[v * 3 + 2] - cz
    if (dx * dx + dy * dy + dz * dz <= r2) inside[v] = 1
  }
  const grown = new Uint8Array(inside)
  const idx = mesh.indices
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const a = idx[i]
    const b = idx[i + 1]
    const c = idx[i + 2]
    if (inside[a] || inside[b] || inside[c]) {
      grown[a] = 1
      grown[b] = 1
      grown[c] = 1
    }
  }
  return grown
}

// ---------------------------------------------------------------------------------------------------------------
// Remallado isotropico sobre arreglos tipados
// ---------------------------------------------------------------------------------------------------------------

/** Malla de trabajo: posiciones en doble precision, caras `tri[3f..3f+2]` (-1 = borrada), candado por vertice. */
class Soup {
  nv: number
  nf: number
  pos: Float64Array
  tri: Int32Array
  lock: Uint8Array

  constructor(mesh: MeshData, lockMask: Uint8Array | null, private readonly stableIndexOrder = false) {
    this.nv = mesh.positions.length / 3
    this.nf = mesh.indices.length / 3
    this.pos = new Float64Array(this.nv * 3)
    for (let i = 0; i < this.pos.length; i++) this.pos[i] = mesh.positions[i]
    this.tri = new Int32Array(mesh.indices)
    this.lock = new Uint8Array(this.nv)
    if (lockMask) for (let v = 0; v < this.nv; v++) this.lock[v] = lockMask[v] ? 0 : 1
  }

  addVertex(x: number, y: number, z: number, locked: number): number {
    if ((this.nv + 1) * 3 > this.pos.length) {
      const grown = new Float64Array(Math.max(this.pos.length * 2, 3072))
      grown.set(this.pos)
      this.pos = grown
      const lock = new Uint8Array(grown.length / 3)
      lock.set(this.lock)
      this.lock = lock
    }
    const id = this.nv++
    this.pos[id * 3] = x
    this.pos[id * 3 + 1] = y
    this.pos[id * 3 + 2] = z
    this.lock[id] = locked
    return id
  }

  len(a: number, b: number): number {
    const p = this.pos
    return norm3(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2])
  }

  /** Quita caras borradas/degeneradas y vertices sin uso (renumera). */
  compact(): void {
    const keep: number[] = []
    for (let f = 0; f < this.nf; f++) {
      const a = this.tri[f * 3]
      const b = this.tri[f * 3 + 1]
      const c = this.tri[f * 3 + 2]
      if (a < 0 || a === b || b === c || c === a) continue
      keep.push(f)
    }
    const used = new Int32Array(this.nv).fill(-1)
    let nv = 0
    for (const f of keep) {
      for (let k = 0; k < 3; k++) {
        const v = this.tri[f * 3 + k]
        if (used[v] < 0) used[v] = nv++
      }
    }
    if (this.stableIndexOrder) {
      nv = 0
      for (let v = 0; v < this.nv; v++) if (used[v] >= 0) used[v] = nv++
    }
    const pos = new Float64Array(Math.max(nv * 3, 3))
    const lock = new Uint8Array(Math.max(nv, 1))
    for (let v = 0; v < this.nv; v++) {
      const r = used[v]
      if (r < 0) continue
      pos[r * 3] = this.pos[v * 3]
      pos[r * 3 + 1] = this.pos[v * 3 + 1]
      pos[r * 3 + 2] = this.pos[v * 3 + 2]
      lock[r] = this.lock[v]
    }
    const tri = new Int32Array(keep.length * 3)
    for (let i = 0; i < keep.length; i++) {
      const f = keep[i]
      tri[i * 3] = used[this.tri[f * 3]]
      tri[i * 3 + 1] = used[this.tri[f * 3 + 1]]
      tri[i * 3 + 2] = used[this.tri[f * 3 + 2]]
    }
    this.pos = pos
    this.lock = lock
    this.tri = tri
    this.nv = nv
    this.nf = keep.length
  }

  toMesh(): MeshData {
    const positions = new Float32Array(this.nv * 3)
    for (let i = 0; i < positions.length; i++) positions[i] = this.pos[i]
    const indices = new Uint32Array(this.nf * 3)
    for (let i = 0; i < indices.length; i++) indices[i] = this.tri[i]
    return { positions, indices }
  }
}

type Adjacency = {
  /** Caras por vertice (CSR). */
  vfStart: Int32Array
  vf: Int32Array
  /** Media arista gemela de cada media arista h = 3f + e (-1 borde, -2 no-variedad). */
  twin: Int32Array
}

/** Media arista h: de tri[h] a tri[siguiente de la cara]. */
function halfEdgeEnd(w: Soup, h: number): number {
  const f = (h / 3) | 0
  const e = h - f * 3
  return w.tri[f * 3 + (e === 2 ? 0 : e + 1)]
}

function buildTwin(w: Soup): Int32Array {
  const twin = new Int32Array(w.nf * 3).fill(-1)
  const slots = nextPow2(w.nf * 6)
  const mask = slots - 1
  const table = new Int32Array(slots)
  for (let f = 0; f < w.nf; f++) {
    if (w.tri[f * 3] < 0) {
      twin[f * 3] = twin[f * 3 + 1] = twin[f * 3 + 2] = -2
      continue
    }
    for (let e = 0; e < 3; e++) {
      const h = f * 3 + e
      const a = w.tri[h]
      const b = w.tri[f * 3 + (e === 2 ? 0 : e + 1)]
      if (a === b) {
        twin[h] = -2
        continue
      }
      const lo = a < b ? a : b
      const hi = a < b ? b : a
      let slot = (Math.imul(lo, 0x9e3779b1) ^ Math.imul(hi, 0x85ebca6b)) >>> 0
      slot = (slot ^ (slot >>> 15)) & mask
      for (;;) {
        const entry = table[slot]
        if (entry === 0) {
          table[slot] = h + 1
          break
        }
        const h2 = entry - 1
        const a2 = w.tri[h2]
        const b2 = halfEdgeEnd(w, h2)
        if ((a2 === lo && b2 === hi) || (a2 === hi && b2 === lo)) {
          if (twin[h2] === -1 && a2 === b && b2 === a) {
            twin[h] = h2
            twin[h2] = h
          } else {
            const partner = twin[h2]
            if (partner >= 0) twin[partner] = -2
            twin[h] = -2
            twin[h2] = -2
          }
          break
        }
        slot = (slot + 1) & mask
      }
    }
  }
  return twin
}

function buildVertexFaces(w: Soup): { vfStart: Int32Array; vf: Int32Array } {
  const vfStart = new Int32Array(w.nv + 1)
  for (let f = 0; f < w.nf; f++) {
    if (w.tri[f * 3] < 0) continue
    vfStart[w.tri[f * 3] + 1]++
    vfStart[w.tri[f * 3 + 1] + 1]++
    vfStart[w.tri[f * 3 + 2] + 1]++
  }
  for (let v = 0; v < w.nv; v++) vfStart[v + 1] += vfStart[v]
  const fill = vfStart.slice(0, w.nv)
  const vf = new Int32Array(vfStart[w.nv])
  for (let f = 0; f < w.nf; f++) {
    if (w.tri[f * 3] < 0) continue
    for (let k = 0; k < 3; k++) vf[fill[w.tri[f * 3 + k]]++] = f
  }
  return { vfStart, vf }
}

function buildAdjacency(w: Soup): Adjacency {
  const { vfStart, vf } = buildVertexFaces(w)
  return { vfStart, vf, twin: buildTwin(w) }
}

type RemeshContext = {
  preserveHeightField?: boolean
  low: number
  high: number
  maxTriangles: number
  /** |producto vectorial| minimo para fiarse de la normal de una cara (las astillas dan normales basura). */
  minCross: number
  /** Ultimas cifras del colapso (solo diagnostico). */
  lastCollapse?: CollapseStats
  /** Vertices de rasgo calculados por el ultimo volteo: la relajacion los reutiliza (los volteos no tocan pliegues). */
  lastFeat?: Uint8Array
}

/** Pliegue = diedro mayor de 45 grados entre las normales de dos caras sanas. */
const CREASE_COS = 0.707

/** Un techo/base no puede cruzar una cara vertical ni invertir su área XY. */
function sameProjectedOrientation(before: number, after: number): boolean {
  return Number.isFinite(before) && Number.isFinite(after) &&
    (before === 0 ? after === 0 : before > 0 ? after > 0 : after < 0)
}

/**
 * Aristas de pliegue y vertices de rasgo (sobre un pliegue). Se recalculan en cada pasada con la geometria
 * actual. Los rasgos se conservan: no se relajan, no se voltean sus aristas de pliegue y solo se colapsan a lo
 * largo del pliegue o hacia el vertice de rasgo (asi el borde de una tapa o la cresta de un muro no se redondean).
 */
function computeFeatures(w: Soup, twin: Int32Array, minCross: number): { crease: Uint8Array; feat: Uint8Array } {
  const fn = new Float32Array(w.nf * 3)
  for (let f = 0; f < w.nf; f++) {
    if (w.tri[f * 3] < 0) continue
    const n = crossArea(w.pos, w.tri[f * 3], w.tri[f * 3 + 1], w.tri[f * 3 + 2])
    const l = norm3(n[0], n[1], n[2])
    if (l > minCross) {
      fn[f * 3] = n[0] / l
      fn[f * 3 + 1] = n[1] / l
      fn[f * 3 + 2] = n[2] / l
    }
  }
  const crease = new Uint8Array(w.nf * 3)
  const feat = new Uint8Array(w.nv)
  for (let f = 0; f < w.nf; f++) {
    if (w.tri[f * 3] < 0) continue
    for (let e = 0; e < 3; e++) {
      const h = f * 3 + e
      const t = twin[h]
      if (t < 0 || t < h) continue
      const g = (t / 3) | 0
      const l0 = fn[f * 3] !== 0 || fn[f * 3 + 1] !== 0 || fn[f * 3 + 2] !== 0
      const l1 = fn[g * 3] !== 0 || fn[g * 3 + 1] !== 0 || fn[g * 3 + 2] !== 0
      if (!l0 || !l1) continue
      const dot = fn[f * 3] * fn[g * 3] + fn[f * 3 + 1] * fn[g * 3 + 1] + fn[f * 3 + 2] * fn[g * 3 + 2]
      if (dot < CREASE_COS) {
        crease[h] = 1
        crease[t] = 1
        feat[w.tri[h]] = 1
        feat[w.tri[f * 3 + (e === 2 ? 0 : e + 1)]] = 1
      }
    }
  }
  return { crease, feat }
}

/** Parte aristas > high por su punto medio. Devuelve cuantas partio. */
function splitLongEdges(w: Soup, ctx: RemeshContext): number {
  const twin = buildTwin(w)
  const mid = new Int32Array(w.nf * 3).fill(-1)
  let splits = 0
  let alive = 0
  const pending: number[] = []
  for (let f = 0; f < w.nf; f++) {
    if (w.tri[f * 3] < 0) continue
    alive++
    for (let e = 0; e < 3; e++) {
      const h = f * 3 + e
      const t = twin[h]
      if (t === -2) continue
      if (t >= 0 && t < h) continue
      const a = w.tri[h]
      const b = w.tri[f * 3 + (e === 2 ? 0 : e + 1)]
      if (w.lock[a] && w.lock[b]) continue
      if (w.len(a, b) > ctx.high) pending.push(h)
    }
  }
  if (!pending.length) return 0
  let addTris = pending.reduce((sum, h) => sum + (twin[h] >= 0 ? 2 : 1), 0)
  if (alive + addTris > ctx.maxTriangles) {
    // no cabe todo: se parten solo las mas largas hasta llenar el tope
    const lens = pending.map((h) => {
      const f = (h / 3) | 0
      const e = h - f * 3
      return w.len(w.tri[h], w.tri[f * 3 + (e === 2 ? 0 : e + 1)])
    })
    const order = pending.map((_, i) => i).sort((x, y) => lens[y] - lens[x])
    const chosen: number[] = []
    let room = ctx.maxTriangles - alive
    for (const i of order) {
      const cost = twin[pending[i]] >= 0 ? 2 : 1
      if (cost > room) break
      room -= cost
      chosen.push(pending[i])
    }
    if (!chosen.length) return 0
    pending.length = 0
    for (const h of chosen) pending.push(h)
    addTris = chosen.reduce((sum, h) => sum + (twin[h] >= 0 ? 2 : 1), 0)
  }
  for (const h of pending) {
    const f = (h / 3) | 0
    const e = h - f * 3
    const a = w.tri[h]
    const b = w.tri[f * 3 + (e === 2 ? 0 : e + 1)]
    const p = w.pos
    const m = w.addVertex((p[a * 3] + p[b * 3]) / 2, (p[a * 3 + 1] + p[b * 3 + 1]) / 2, (p[a * 3 + 2] + p[b * 3 + 2]) / 2, w.lock[a] && w.lock[b] ? 1 : 0)
    mid[h] = m
    if (twin[h] >= 0) mid[twin[h]] = m
    splits++
  }
  const out = new Int32Array((w.nf + addTris) * 3)
  let n = 0
  const push = (a: number, b: number, c: number): void => {
    out[n++] = a
    out[n++] = b
    out[n++] = c
  }
  for (let f = 0; f < w.nf; f++) {
    const v0 = w.tri[f * 3]
    if (v0 < 0) continue
    const v1 = w.tri[f * 3 + 1]
    const v2 = w.tri[f * 3 + 2]
    const m0 = mid[f * 3]
    const m1 = mid[f * 3 + 1]
    const m2 = mid[f * 3 + 2]
    const count = (m0 >= 0 ? 1 : 0) + (m1 >= 0 ? 1 : 0) + (m2 >= 0 ? 1 : 0)
    if (count === 0) {
      push(v0, v1, v2)
    } else if (count === 3) {
      push(v0, m0, m2)
      push(m0, v1, m1)
      push(m2, m1, v2)
      push(m0, m1, m2)
    } else if (count === 1) {
      if (m0 >= 0) {
        push(v0, m0, v2)
        push(m0, v1, v2)
      } else if (m1 >= 0) {
        push(v1, m1, v0)
        push(m1, v2, v0)
      } else {
        push(v2, m2, v1)
        push(m2, v0, v1)
      }
    } else {
      // dos aristas partidas: la tercera (sin partir) es la de indice u
      const u = m0 < 0 ? 0 : m1 < 0 ? 1 : 2
      const A = w.tri[f * 3 + u]
      const B = w.tri[f * 3 + (u + 1) % 3]
      const C = w.tri[f * 3 + (u + 2) % 3]
      const mBC = mid[f * 3 + (u + 1) % 3]
      const mCA = mid[f * 3 + (u + 2) % 3]
      push(mBC, C, mCA)
      const d1 = w.len(A, mBC)
      const d2 = w.len(B, mCA)
      if (d1 <= d2) {
        push(A, B, mBC)
        push(A, mBC, mCA)
      } else {
        push(A, B, mCA)
        push(B, mBC, mCA)
      }
    }
  }
  w.tri = out.slice(0, n)
  w.nf = n / 3
  return splits
}

function crossArea(p: Float64Array, a: number, b: number, c: number): [number, number, number] {
  const ux = p[b * 3] - p[a * 3]
  const uy = p[b * 3 + 1] - p[a * 3 + 1]
  const uz = p[b * 3 + 2] - p[a * 3 + 2]
  const vx = p[c * 3] - p[a * 3]
  const vy = p[c * 3 + 1] - p[a * 3 + 1]
  const vz = p[c * 3 + 2] - p[a * 3 + 2]
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
}

/**
 * Colapsa aristas < `low` (conjunto independiente, de la mas corta a la mas larga) sobre su punto medio.
 * Legal solo si: arista interior de variedad, condicion de enlace (los unicos vecinos comunes son los dos
 * vertices opuestos), valencia de los opuestos > 3, ninguna cara superviviente se voltea y no aparece
 * ninguna arista nueva mas larga que `high` (salvo que ya fuera asi). Es la soldadura controlada: los
 * vertices coincidentes unidos por una arista de longitud 0 se funden solo si el resultado es valido.
 */
type CollapseStats = { candidates: number; touched: number; apex: number; valence: number; link: number; geometry: number; done: number }

function collapseShortEdges(w: Soup, ctx: RemeshContext, threshold: number, flipCos = 0.3): number {
  const stats: CollapseStats = { candidates: 0, touched: 0, apex: 0, valence: 0, link: 0, geometry: 0, done: 0 }
  ctx.lastCollapse = stats
  const { vfStart, vf, twin } = buildAdjacency(w)
  const { crease, feat } = computeFeatures(w, twin, ctx.minCross)
  const touched = new Uint8Array(w.nv)
  const mark = new Int32Array(w.nv)
  let stamp = 0
  // candidatos: clave = longitud cuantizada (1e-5 mm) * 2^24 + indice de cara-arista (ordena con el sort nativo de Float64Array)
  const IDX_BITS = 16777216
  let keys = new Float64Array(1024)
  let nKeys = 0
  const pw = w.pos
  for (let f = 0; f < w.nf; f++) {
    if (w.tri[f * 3] < 0) continue
    for (let e = 0; e < 3; e++) {
      const h = f * 3 + e
      const t = twin[h]
      if (t < 0 || t < h) continue
      const a = w.tri[h]
      const b = w.tri[f * 3 + (e === 2 ? 0 : e + 1)]
      if (w.lock[a] || w.lock[b]) continue
      const dxl = pw[a * 3] - pw[b * 3]
      const dyl = pw[a * 3 + 1] - pw[b * 3 + 1]
      const dzl = pw[a * 3 + 2] - pw[b * 3 + 2]
      const L = Math.sqrt(dxl * dxl + dyl * dyl + dzl * dzl)
      if (L < threshold) {
        if (nKeys === keys.length) {
          const grown = new Float64Array(keys.length * 2)
          grown.set(keys)
          keys = grown
        }
        keys[nKeys++] = Math.floor(L * 1e5) * IDX_BITS + (h % IDX_BITS)
      }
    }
  }
  stats.candidates = nKeys
  if (!nKeys) return 0
  const sorted = keys.subarray(0, nKeys)
  sorted.sort()
  const p = w.pos
  let done = 0
  for (let ci = 0; ci < nKeys; ci++) {
    const h = sorted[ci] % IDX_BITS
    const f0 = (h / 3) | 0
    const e0 = h - f0 * 3
    let u = w.tri[h]
    let v = w.tri[f0 * 3 + (e0 === 2 ? 0 : e0 + 1)]
    // rasgos: dos vertices de rasgo solo se unen a lo largo del pliegue; si solo uno lo es, se conserva el de rasgo
    if (feat[u] && feat[v] && !crease[h]) continue
    if (feat[v] && !feat[u]) {
      const swap = u
      u = v
      v = swap
    }
    if (touched[u] || touched[v]) {
      stats.touched++
      continue
    }
    const t = twin[h]
    const f1 = (t / 3) | 0
    const e1 = t - f1 * 3
    const apex0 = w.tri[f0 * 3 + (e0 + 2) % 3]
    const apex1 = w.tri[f1 * 3 + (e1 + 2) % 3]
    if (apex0 === apex1 || touched[apex0] || touched[apex1]) {
      stats.apex++
      continue
    }
    const valenceU = vfStart[u + 1] - vfStart[u]
    const valenceV = vfStart[v + 1] - vfStart[v]
    const valence0 = vfStart[apex0 + 1] - vfStart[apex0]
    const valence1 = vfStart[apex1 + 1] - vfStart[apex1]
    if (valence0 <= 3 || valence1 <= 3 || valenceU + valenceV < 8) {
      stats.valence++
      continue
    }
    // condicion de enlace
    stamp++
    for (let i = vfStart[u]; i < vfStart[u + 1]; i++) {
      const g = vf[i]
      for (let k = 0; k < 3; k++) mark[w.tri[g * 3 + k]] = stamp
    }
    let linkOk = true
    for (let i = vfStart[v]; i < vfStart[v + 1] && linkOk; i++) {
      const g = vf[i]
      for (let k = 0; k < 3; k++) {
        const x = w.tri[g * 3 + k]
        if (x !== u && x !== v && x !== apex0 && x !== apex1 && mark[x] === stamp) {
          linkOk = false
          break
        }
      }
    }
    if (!linkOk) {
      stats.link++
      continue
    }
    const keepU = feat[u] && !feat[v]
    const mx = keepU ? p[u * 3] : (p[u * 3] + p[v * 3]) / 2
    const my = keepU ? p[u * 3 + 1] : (p[u * 3 + 1] + p[v * 3 + 1]) / 2
    const mz = keepU ? p[u * 3 + 2] : (p[u * 3 + 2] + p[v * 3 + 2]) / 2
    // caras supervivientes alrededor de u y de v
    let ok = true
    for (let side = 0; side < 2 && ok; side++) {
      const end = side === 0 ? u : v
      for (let i = vfStart[end]; i < vfStart[end + 1] && ok; i++) {
        const g = vf[i]
        if (g === f0 || g === f1) continue
        const a = w.tri[g * 3]
        const b = w.tri[g * 3 + 1]
        const c = w.tri[g * 3 + 2]
        const old = crossArea(p, a, b, c)
        const oldArea = norm3(old[0], old[1], old[2])
        const q = (x: number, axis: number): number => (x === u || x === v ? (axis === 0 ? mx : axis === 1 ? my : mz) : p[x * 3 + axis])
        const ux = q(b, 0) - q(a, 0)
        const uy = q(b, 1) - q(a, 1)
        const uz = q(b, 2) - q(a, 2)
        const vx = q(c, 0) - q(a, 0)
        const vy = q(c, 1) - q(a, 1)
        const vz = q(c, 2) - q(a, 2)
        const nn: [number, number, number] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
        if (ctx.preserveHeightField && !sameProjectedOrientation(old[2], nn[2])) { ok = false; break }
        const newArea = norm3(nn[0], nn[1], nn[2])
        if (oldArea > 1e-9) {
          // cara sana: no se voltea ni se aplasta
          if (newArea < 1e-12) {
            ok = false
            break
          }
          const dot = (nn[0] * old[0] + nn[1] * old[1] + nn[2] * old[2]) / (newArea * oldArea)
          if (dot < flipCos) {
            ok = false
            break
          }
        }
        // aristas nuevas desde el punto medio: no mas largas que `high`, salvo que ya lo fueran
        for (const x of [a, b, c]) {
          if (x === u || x === v) continue
          const newLen = norm3(mx - p[x * 3], my - p[x * 3 + 1], mz - p[x * 3 + 2])
          if (newLen > ctx.high) {
            // solo importa si la arista cruza el umbral por culpa del colapso (las que ya eran largas siguen siendolo)
            const oldLen = w.len(end, x)
            if (oldLen <= ctx.high) {
              ok = false
              break
            }
          }
        }
      }
    }
    if (!ok) {
      stats.geometry++
      continue
    }
    // aplicar: u pasa al punto medio, v se reemplaza por u, las dos caras de la arista se borran
    p[u * 3] = mx
    p[u * 3 + 1] = my
    p[u * 3 + 2] = mz
    for (let i = vfStart[v]; i < vfStart[v + 1]; i++) {
      const g = vf[i]
      if (g === f0 || g === f1) continue
      for (let k = 0; k < 3; k++) if (w.tri[g * 3 + k] === v) w.tri[g * 3 + k] = u
    }
    w.tri[f0 * 3] = w.tri[f0 * 3 + 1] = w.tri[f0 * 3 + 2] = -1
    w.tri[f1 * 3] = w.tri[f1 * 3 + 1] = w.tri[f1 * 3 + 2] = -1
    touched[u] = 1
    touched[v] = 1
    for (let side = 0; side < 2; side++) {
      const end = side === 0 ? u : v
      for (let i = vfStart[end]; i < vfStart[end + 1]; i++) {
        const g = vf[i]
        // las caras ya modificadas conservan sus indices antiguos en vf: se marcan los vertices actuales
        for (let k = 0; k < 3; k++) {
          const x = w.tri[g * 3 + k]
          if (x >= 0) touched[x] = 1
        }
      }
    }
    done++
    stats.done++
  }
  return done
}

/** Voltea aristas para acercar las valencias a 6. Conjunto independiente. Respeta pliegues (>~35 grados). */
function flipEdges(w: Soup, ctx: RemeshContext): number {
  const { vfStart, vf, twin } = buildAdjacency(w)
  const { crease, feat } = computeFeatures(w, twin, ctx.minCross)
  ctx.lastFeat = feat
  const valence = new Int32Array(w.nv)
  for (let v = 0; v < w.nv; v++) valence[v] = vfStart[v + 1] - vfStart[v]
  const flipped = new Uint8Array(w.nv)
  const p = w.pos
  let done = 0
  for (let f = 0; f < w.nf; f++) {
    if (w.tri[f * 3] < 0) continue
    for (let e = 0; e < 3; e++) {
      const h = f * 3 + e
      const t = twin[h]
      if (t < 0 || t < h) continue
      if (crease[h]) continue
      const u = w.tri[h]
      const v = w.tri[f * 3 + (e === 2 ? 0 : e + 1)]
      const a = w.tri[f * 3 + (e + 2) % 3]
      const f1 = (t / 3) | 0
      const e1 = t - f1 * 3
      const b = w.tri[f1 * 3 + (e1 + 2) % 3]
      if (a === b || flipped[u] || flipped[v] || flipped[a] || flipped[b]) continue
      if (w.lock[u] || w.lock[v] || w.lock[a] || w.lock[b]) continue
      const dev0 = Math.abs(valence[u] - 6) + Math.abs(valence[v] - 6) + Math.abs(valence[a] - 6) + Math.abs(valence[b] - 6)
      const dev1 = Math.abs(valence[u] - 1 - 6) + Math.abs(valence[v] - 1 - 6) + Math.abs(valence[a] + 1 - 6) + Math.abs(valence[b] + 1 - 6)
      const oldLen = w.len(u, v)
      const newLen = w.len(a, b)
      // regularidad de valencias, o diagonal claramente mas corta en una arista larga (agujas)
      const shorterDiagonal = oldLen > 0.9 * ctx.low * 2 && newLen < 0.8 * oldLen
      if (dev1 >= dev0 && !shorterDiagonal) continue
      if (valence[u] <= 3 || valence[v] <= 3 || valence[a] >= 9 || valence[b] >= 9) continue
      // a y b ya conectados: la arista nueva duplicaria otra
      let connected = false
      for (let i = vfStart[a]; i < vfStart[a + 1] && !connected; i++) {
        const g = vf[i]
        if (w.tri[g * 3] === b || w.tri[g * 3 + 1] === b || w.tri[g * 3 + 2] === b) connected = true
      }
      if (connected) continue
      if (newLen > ctx.high && newLen >= oldLen) continue
      const n0 = crossArea(p, u, v, a)
      const n1 = crossArea(p, v, u, b)
      const l0 = norm3(n0[0], n0[1], n0[2])
      const l1 = norm3(n1[0], n1[1], n1[2])
      if (l0 < 1e-12 || l1 < 1e-12) continue
      if ((n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2]) / (l0 * l1) < 0.8) continue
      const m0 = crossArea(p, u, b, a)
      const m1 = crossArea(p, b, v, a)
      if (ctx.preserveHeightField && (
        !sameProjectedOrientation(n0[2], n1[2]) ||
        !sameProjectedOrientation(n0[2], m0[2]) ||
        !sameProjectedOrientation(n1[2], m1[2])
      )) continue
      const k0 = norm3(m0[0], m0[1], m0[2])
      const k1 = norm3(m1[0], m1[1], m1[2])
      if (k0 < 1e-10 || k1 < 1e-10) continue
      if ((m0[0] * n0[0] + m0[1] * n0[1] + m0[2] * n0[2]) / (k0 * l0) < 0.5) continue
      if ((m1[0] * n1[0] + m1[1] * n1[1] + m1[2] * n1[2]) / (k1 * l1) < 0.5) continue
      // (u,v,a) y (v,u,b) -> (u,b,a) y (b,v,a)
      w.tri[f * 3] = u
      w.tri[f * 3 + 1] = b
      w.tri[f * 3 + 2] = a
      w.tri[f1 * 3] = b
      w.tri[f1 * 3 + 1] = v
      w.tri[f1 * 3 + 2] = a
      valence[u]--
      valence[v]--
      valence[a]++
      valence[b]++
      flipped[u] = flipped[v] = flipped[a] = flipped[b] = 1
      done++
      break
    }
  }
  return done
}

/** Relajacion tangencial (Laplaciano proyectado al plano de la normal). */
function relaxTangential(w: Soup, ctx: RemeshContext, lambda = 0.35): void {
  const { vfStart, vf } = buildVertexFaces(w)
  // Los volteos no tocan pliegues ni cambian los vertices (solo reconectan), asi que los rasgos del volteo valen
  // aqui: se ahorra reconstruir la tabla de gemelas y las normales de cara (~0.2 s por iteracion en 540 mil tris).
  const feat = ctx.lastFeat && ctx.lastFeat.length === w.nv ? ctx.lastFeat : computeFeatures(w, buildTwin(w), ctx.minCross).feat
  ctx.lastFeat = undefined
  const p = w.pos
  const normals = new Float64Array(w.nv * 3)
  for (let f = 0; f < w.nf; f++) {
    if (w.tri[f * 3] < 0) continue
    const a = w.tri[f * 3]
    const b = w.tri[f * 3 + 1]
    const c = w.tri[f * 3 + 2]
    const n = crossArea(p, a, b, c)
    for (const x of [a, b, c]) {
      normals[x * 3] += n[0]
      normals[x * 3 + 1] += n[1]
      normals[x * 3 + 2] += n[2]
    }
  }
  const next = new Float64Array(p)
  for (let v = 0; v < w.nv; v++) {
    if (w.lock[v] || feat[v]) continue
    const start = vfStart[v]
    const end = vfStart[v + 1]
    if (end - start < 3) continue
    let cx = 0
    let cy = 0
    let cz = 0
    let count = 0
    for (let i = start; i < end; i++) {
      const g = vf[i]
      for (let k = 0; k < 3; k++) {
        const x = w.tri[g * 3 + k]
        if (x === v) continue
        cx += p[x * 3]
        cy += p[x * 3 + 1]
        cz += p[x * 3 + 2]
        count++
      }
    }
    if (!count) continue
    cx /= count
    cy /= count
    cz /= count
    const nl = norm3(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2])
    if (nl < 1e-12) continue
    const nx = normals[v * 3] / nl
    const ny = normals[v * 3 + 1] / nl
    const nz = normals[v * 3 + 2] / nl
    let dx = cx - p[v * 3]
    let dy = cy - p[v * 3 + 1]
    let dz = cz - p[v * 3 + 2]
    const dn = dx * nx + dy * ny + dz * nz
    dx -= dn * nx
    dy -= dn * ny
    dz -= dn * nz
    next[v * 3] = p[v * 3] + lambda * dx
    next[v * 3 + 1] = p[v * 3 + 1] + lambda * dy
    next[v * 3 + 2] = p[v * 3 + 2] + lambda * dz
  }
  w.pos = next
}

/** Ajusta cada vertice libre al punto mas cercano de la superficie de entrada. */
function reprojectOnto(bvh: MeshBVH, w: Soup, maxDistance: number): void {
  const q = new THREE.Vector3()
  const hit = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }
  for (let v = 0; v < w.nv; v++) {
    if (w.lock[v]) continue
    q.set(w.pos[v * 3], w.pos[v * 3 + 1], w.pos[v * 3 + 2])
    if (!bvh.closestPointToPoint(q, hit, 0, maxDistance)) continue
    w.pos[v * 3] = hit.point.x
    w.pos[v * 3 + 1] = hit.point.y
    w.pos[v * 3 + 2] = hit.point.z
  }
}

const VOLUME_FIX_MAX_OFFSET_MM = 0.02

/**
 * Compensa la contraccion del remallado (las cuerdas cortan las esquinas de una malla facetada): desplaza todos
 * los vertices por su normal una distancia uniforme delta = (V0 - V) / A, que es la correccion de volumen de
 * primer orden. Para un gancho de 0.8 mm son ~0.6 micras; para una arcada, menos de una micra.
 */
function restoreVolume(w: Soup, targetVolume: number): number {
  let applied = 0
  for (let pass = 0; pass < 2; pass++) {
    const p = w.pos
    let volume = 0
    let area = 0
    const normals = new Float64Array(w.nv * 3)
    for (let f = 0; f < w.nf; f++) {
      if (w.tri[f * 3] < 0) continue
      const a = w.tri[f * 3]
      const b = w.tri[f * 3 + 1]
      const c = w.tri[f * 3 + 2]
      const n = crossArea(p, a, b, c)
      area += 0.5 * norm3(n[0], n[1], n[2])
      volume +=
        (p[a * 3] * (p[b * 3 + 1] * p[c * 3 + 2] - p[b * 3 + 2] * p[c * 3 + 1]) -
          p[a * 3 + 1] * (p[b * 3] * p[c * 3 + 2] - p[b * 3 + 2] * p[c * 3]) +
          p[a * 3 + 2] * (p[b * 3] * p[c * 3 + 1] - p[b * 3 + 1] * p[c * 3])) /
        6
      for (const x of [a, b, c]) {
        normals[x * 3] += n[0]
        normals[x * 3 + 1] += n[1]
        normals[x * 3 + 2] += n[2]
      }
    }
    const current = Math.abs(volume)
    if (area < 1e-12 || targetVolume < 1e-12 || Math.abs(current - targetVolume) / targetVolume < 0.0005) break
    const sign = volume < 0 ? -1 : 1
    const delta = Math.max(-VOLUME_FIX_MAX_OFFSET_MM, Math.min(VOLUME_FIX_MAX_OFFSET_MM, (targetVolume - current) / area)) * sign
    for (let v = 0; v < w.nv; v++) {
      if (w.lock[v]) continue
      const l = norm3(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2])
      if (l < 1e-12) continue
      p[v * 3] += (normals[v * 3] / l) * delta
      p[v * 3 + 1] += (normals[v * 3 + 1] / l) * delta
      p[v * 3 + 2] += (normals[v * 3 + 2] / l) * delta
    }
    applied += Math.abs(delta)
  }
  return applied
}

/**
 * Tras reproyectar, vertices distintos pueden caer en la misma posicion (a 1e-5). Los unidos por una arista
 * se sueldan por colapso (legal); los demas son laminas que se tocan: se separan 0.2 micras en la normal.
 * Devuelve cuantos vertices se separaron.
 */
function resolveCoincidentVertices(w: Soup, ctx: RemeshContext): number {
  // 1) soldadura controlada: aristas de longitud ~0 (colapso con condicion de enlace)
  for (let pass = 0; pass < 3; pass++) {
    if (collapseShortEdges(w, ctx, 2e-5, 0.0) === 0) break
    w.compact()
  }
  // 2) lo que sigue coincidiendo son laminas en contacto: separar
  return separateCoincidentVertices(w)
}

/** Separa únicamente coincidencias cuantizadas del techo sin cambiar XY.
 * La base y las costuras con normales mixtas quedan intactas. */
function separateHeightFieldRoof(w: Soup): number {
  const { vfStart, vf } = buildVertexFaces(w)
  const key = (x: number, y: number, z: number) => `${Math.round(Math.fround(x) * 1e5)}:${Math.round(Math.fround(y) * 1e5)}:${Math.round(Math.fround(z) * 1e5)}`
  const occupied = new Set<string>()
  let separated = 0
  for (let v = 0; v < w.nv; v++) {
    const x = w.pos[v * 3], y = w.pos[v * 3 + 1], z = w.pos[v * 3 + 2]
    const currentKey = key(x, y, z)
    if (!occupied.has(currentKey)) { occupied.add(currentKey); continue }
    const start = vfStart[v], end = vfStart[v + 1]
    if (start === end) continue
    let roof = true
    for (let i = start; i < end; i++) {
      const t = vf[i] * 3
      if (!(crossArea(w.pos, w.tri[t], w.tri[t + 1], w.tri[t + 2])[2] > 0)) { roof = false; break }
    }
    if (!roof) continue
    // Un paso de cuantización más margen: no se desplaza por la normal.
    const nextZ = Math.fround(z + 2e-5)
    if (!(nextZ > z) || nextZ - z > 3e-5 || occupied.has(key(x, y, nextZ))) continue
    let safe = true
    for (let i = start; i < end; i++) {
      const t = vf[i] * 3, a = w.tri[t], b = w.tri[t + 1], c = w.tri[t + 2]
      const before = crossArea(w.pos, a, b, c)
      w.pos[v * 3 + 2] = nextZ
      const after = crossArea(w.pos, a, b, c)
      w.pos[v * 3 + 2] = z
      const beforeLength = norm3(before[0], before[1], before[2]), afterLength = norm3(after[0], after[1], after[2])
      if (!Number.isFinite(afterLength) || afterLength < 1e-12 ||
        before[0] * after[0] + before[1] * after[1] + before[2] * after[2] < .3 * beforeLength * afterLength) { safe = false; break }
    }
    if (safe) {
      w.pos[v * 3 + 2] = nextZ
      occupied.add(key(x, y, nextZ))
      separated++
    }
  }
  return separated
}

/**
 * Vertices distintos en la misma posicion (a 1e-5) que no se pueden soldar: se separan 0.2 micras por la
 * normal. La coincidencia se mide sobre las posiciones tal como se exportan (Float32) y se repite hasta que no
 * quede ninguna. Devuelve cuantos vertices se movieron.
 */
function separateCoincidentVertices(w: Soup): number {
  let separated = 0
  for (let round = 0; round < 5; round++) {
    const exported = new Float32Array(w.nv * 3)
    for (let i = 0; i < exported.length; i++) exported[i] = w.pos[i]
    const ids = quantizedVertexIds(exported, 1e5)
    if (ids.count === w.nv) break
    const groups = new Map<number, number[]>()
    for (let v = 0; v < w.nv; v++) {
      const id = ids.remap[v]
      if (ids.first[id] === v) continue
      let g = groups.get(id)
      if (!g) groups.set(id, (g = [ids.first[id]]))
      g.push(v)
    }
    const { vfStart, vf } = buildVertexFaces(w)
    const normalOf = (v: number): [number, number, number] => {
      let nx = 0
      let ny = 0
      let nz = 0
      for (let i = vfStart[v]; i < vfStart[v + 1]; i++) {
        const g = vf[i]
        const n = crossArea(w.pos, w.tri[g * 3], w.tri[g * 3 + 1], w.tri[g * 3 + 2])
        nx += n[0]
        ny += n[1]
        nz += n[2]
      }
      const l = norm3(nx, ny, nz)
      return l > 1e-12 ? [nx / l, ny / l, nz / l] : [0, 0, 1]
    }
    for (const group of groups.values()) {
      // el primero se queda; el i-esimo sube i*0.2 micras por SU normal: dos laminas que se tocan (normales
      // opuestas) quedan separadas, y nunca dos vertices del grupo vuelven a coincidir
      for (let i = 1; i < group.length; i++) {
        const v = group[i]
        const n = normalOf(v)
        const amount = i * CONTACT_SEPARATION_MM * (round + 1)
        w.pos[v * 3] += n[0] * amount
        w.pos[v * 3 + 1] += n[1] * amount
        w.pos[v * 3 + 2] += n[2] * amount
        separated++
      }
    }
  }
  return separated
}

const CONTAIN_TOLERANCE_MM = 0.005
const CONTAIN_MAX_PUSH_MM = 0.25
const CONTAIN_MAX_ROUNDS = 12
/** Por debajo de esto (10 micras) lo que sobresale queda en las metricas pero no se avisa al usuario. */
const CONTAIN_WARN_MM = 0.01
const ON_FEATURE_MM = 1e-5

const PARITY_DIRECTIONS = [
  new THREE.Vector3(0.577, 0.5771, 0.5769).normalize(),
  new THREE.Vector3(-0.3, 0.81, -0.5).normalize(),
  new THREE.Vector3(0.2, -0.4, 0.89).normalize(),
]

/**
 * Dentro/fuera por paridad de rayos (mayoria de 2 de 3 direcciones). Se usa en vez de la normal de cara o de
 * pseudo-normales porque el punto mas cercano casi siempre cae en una arista o un vertice (las cumbres que el
 * remallado redondea) y ahi esas normales dan un signo aleatorio sobre las laminas finas de Trabajo.
 */
export function insideByParity(bvh: MeshBVH, ray: THREE.Ray, q: THREE.Vector3): boolean {
  let inside = 0
  let outside = 0
  for (const d of PARITY_DIRECTIONS) {
    ray.origin.copy(q)
    ray.direction.copy(d)
    const hits = bvh.raycast(ray, THREE.DoubleSide) as unknown as THREE.Intersection[]
    const ts = hits.map((h) => h.distance).sort((x, y) => x - y)
    let count = 0
    let last = -1
    for (const t of ts) {
      if (last < 0 || t - last > 1e-6) count++
      last = t
    }
    if (count % 2 === 1) inside++
    else outside++
    if (inside >= 2 || outside >= 2) break
  }
  return inside >= 2
}


/**
 * Signo exacto sin rayos cuando el punto mas cercano cae en el INTERIOR de una cara: nada esta mas cerca que esa
 * cara, asi que el segmento punto-cara no cruza la superficie y el punto esta detras de la cara (dentro) si
 * dot(q - hit, n) < 0. En aristas y vertices (donde la normal de una sola cara engana) y en astillas, devuelve null
 * y quien llama cae a la paridad de rayos.
 */
export function insideByFaceNormal(
  pos: ArrayLike<number>,
  idx: ArrayLike<number>,
  faceIndex: number,
  hx: number,
  hy: number,
  hz: number,
  qx: number,
  qy: number,
  qz: number,
): boolean | null {
  const a = idx[faceIndex * 3] * 3
  const b = idx[faceIndex * 3 + 1] * 3
  const c = idx[faceIndex * 3 + 2] * 3
  const ux = pos[b] - pos[a]
  const uy = pos[b + 1] - pos[a + 1]
  const uz = pos[b + 2] - pos[a + 2]
  const vx = pos[c] - pos[a]
  const vy = pos[c + 1] - pos[a + 1]
  const vz = pos[c + 2] - pos[a + 2]
  const nx = uy * vz - uz * vy
  const ny = uz * vx - ux * vz
  const nz = ux * vy - uy * vx
  const nl = norm3(nx, ny, nz)
  if (nl < 1e-12) return null
  // distancia del punto mas cercano a cada arista (dentro de la cara: todas > margen)
  const margin = 2e-6
  const edgeDist = (p0: number, p1: number): number => {
    const ex = pos[p1] - pos[p0]
    const ey = pos[p1 + 1] - pos[p0 + 1]
    const ez = pos[p1 + 2] - pos[p0 + 2]
    const l2 = ex * ex + ey * ey + ez * ez
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((hx - pos[p0]) * ex + (hy - pos[p0 + 1]) * ey + (hz - pos[p0 + 2]) * ez) / l2)) : 0
    return norm3(hx - (pos[p0] + t * ex), hy - (pos[p0 + 1] + t * ey), hz - (pos[p0 + 2] + t * ez))
  }
  if (edgeDist(a, b) < margin || edgeDist(b, c) < margin || edgeDist(c, a) < margin) return null
  const side = ((qx - hx) * nx + (qy - hy) * ny + (qz - hz) * nz) / nl
  if (Math.abs(side) < 1e-9) return null
  return side < 0
}

export type OutsidePointsReport = {
  /** Indices (de `points`, por punto) de los que quedan FUERA de la superficie por mas de `toleranceMm`. */
  outside: number[]
  checked: number
  maxOutsideMm: number
}

/**
 * Puntos de `points` que quedan fuera de la superficie cerrada `surface` por mas de `toleranceMm`. Solo mira los
 * que estan a <= `maxDistanceMm` de la superficie (los demas se tienen por dentro: quien llama debe cubrir por
 * otro medio lo que este mas lejos). Sin rayos salvo en aristas/vertices.
 */
export function pointsOutsideSurface(surface: MeshData, points: ArrayLike<number>, toleranceMm: number, maxDistanceMm: number): OutsidePointsReport {
  const geo = meshToGeometry(surface)
  const bvh = new MeshBVH(geo, { indirect: true } as unknown as ConstructorParameters<typeof MeshBVH>[1])
  const ray = new THREE.Ray()
  const q = new THREE.Vector3()
  const hit = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }
  const outside: number[] = []
  let maxOutside = 0
  const n = points.length / 3
  for (let i = 0; i < n; i++) {
    q.set(points[i * 3], points[i * 3 + 1], points[i * 3 + 2])
    if (!bvh.closestPointToPoint(q, hit, 0, maxDistanceMm)) continue
    if (hit.distance <= toleranceMm) continue
    let inside = insideByFaceNormal(surface.positions, surface.indices, hit.faceIndex, hit.point.x, hit.point.y, hit.point.z, q.x, q.y, q.z)
    if (inside === null) inside = insideByParity(bvh, ray, q)
    if (inside) continue
    outside.push(i)
    if (hit.distance > maxOutside) maxOutside = hit.distance
  }
  geo.dispose()
  return { outside, checked: n, maxOutsideMm: maxOutside }
}

/**
 * Hace que todo punto de `points` quede dentro de `out`: donde un punto sobresale, los vertices del
 * elemento mas cercano (cara, arista o vertice) se trasladan lo justo hacia el punto. El signo es exacto
 * (pseudo-normales). Solo se reconsultan los puntos que seguian fuera tras la ronda anterior.
 */
export function enforceContainment(out: MeshData, points: Float32Array, warnings: string[], trace?: (line: string) => void,
  options: { toleranceMm?: number; maxDistanceMm?: number; paddingMm?: number; useFaceNormal?: boolean; checkBudget?: () => void } = {}): ContainmentReport {
  const toleranceMm = options.toleranceMm ?? CONTAIN_TOLERANCE_MM
  const maxDistanceMm = options.maxDistanceMm ?? CONTAIN_MAX_PUSH_MM
  const paddingMm = options.paddingMm ?? toleranceMm
  const report: ContainmentReport = {
    checked: points.length / 3,
    outsideBefore: 0,
    maxOutsideBeforeMm: 0,
    outsideAfter: 0,
    maxOutsideAfterMm: 0,
    rounds: 0,
    movedVertices: 0,
    maxPushMm: 0,
  }
  const n = points.length / 3
  const nv = out.positions.length / 3
  const ray = new THREE.Ray()
  const q = new THREE.Vector3()
  const hit = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }
  const moved = new Uint8Array(nv)
  let active: number[] | null = null // null = todos
  // cara mas cercana de cada punto en su ultima consulta: al mover vertices solo se reconsultan los puntos cuya
  // cara cambio (o que seguian fuera). Trasladar un vertice puede destapar un punto vecino, por eso no basta con los fuera
  const faceOf = new Int32Array(n).fill(-1)
  let geo: THREE.BufferGeometry | null = null
  let bvh: MeshBVH | null = null
  const roundsStart = performance.now()
  for (let round = 0; round < CONTAIN_MAX_ROUNDS; round++) {
    options.checkBudget?.()
    const pos = out.positions
    const idx = out.indices
    if (!geo || !bvh) {
      geo = meshToGeometry(out)
      // indirect: el BVH NO reordena el indice y `faceIndex` corresponde a `out.indices` (el modo por omision lo reordena)
      bvh = new MeshBVH(geo, { indirect: true } as unknown as ConstructorParameters<typeof MeshBVH>[1])
    } else {
      // misma topologia, vertices movidos: refit (mucho mas barato que reconstruir)
      const attr = geo.getAttribute('position') as THREE.BufferAttribute
      ;(attr.array as Float32Array).set(pos)
      attr.needsUpdate = true
      bvh.refit()
    }
    const bvhNow = bvh
    // Restricciones de empuje por vertice: d . u >= req (u = direccion del punto fuera, req = lo que sobresale + margen).
    // Dos puntos que tiran del mismo vertice en direcciones distintas se resuelven JUNTOS (proyecciones sucesivas)
    // en vez de quedarse con el mayor: asi no se deshace en una ronda lo que se hizo en la anterior.
    const cv: number[] = []
    // Each outside sample has one displacement constraint even when it acts
    // on several vertices. Keep the values once, and store their indices.
    const constraintIds: number[] = []
    const cu: number[] = []
    const stillOutside: number[] = []
    let maxOutside = 0
    const visit = (i: number): void => {
      q.set(points[i * 3], points[i * 3 + 1], points[i * 3 + 2])
      if ((i & 8191) === 0) options.checkBudget?.()
      if (!bvhNow.closestPointToPoint(q, hit, 0, maxDistanceMm)) {
        faceOf[i] = -1
        return
      }
      faceOf[i] = hit.faceIndex
      const dist = hit.distance
      if (dist <= toleranceMm) return
      const f = hit.faceIndex
      const a = idx[f * 3]
      const b = idx[f * 3 + 1]
      const c = idx[f * 3 + 2]
      // elemento mas cercano por distancia (las baricentricas explotan en caras-aguja): vertice, arista o interior
      const hx = hit.point.x
      const hy = hit.point.y
      const hz = hit.point.z
      const faceInside = options.useFaceNormal ? insideByFaceNormal(pos, idx, f, hx, hy, hz, q.x, q.y, q.z) : null
      if (faceInside ?? insideByParity(bvhNow, ray, q)) return
      const vd = (v: number): number => norm3(hx - pos[v * 3], hy - pos[v * 3 + 1], hz - pos[v * 3 + 2])
      const segd = (u: number, v: number): number => {
        const ex = pos[v * 3] - pos[u * 3]
        const ey = pos[v * 3 + 1] - pos[u * 3 + 1]
        const ez = pos[v * 3 + 2] - pos[u * 3 + 2]
        const l2 = ex * ex + ey * ey + ez * ez
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((hx - pos[u * 3]) * ex + (hy - pos[u * 3 + 1]) * ey + (hz - pos[u * 3 + 2]) * ez) / l2)) : 0
        return norm3(hx - (pos[u * 3] + t * ex), hy - (pos[u * 3 + 1] + t * ey), hz - (pos[u * 3 + 2] + t * ez))
      }
      let onA = true
      let onB = true
      let onC = true
      const nearA = vd(a) < ON_FEATURE_MM
      const nearB = vd(b) < ON_FEATURE_MM
      const nearC = vd(c) < ON_FEATURE_MM
      if (nearA || nearB || nearC) {
        onA = nearA
        onB = nearB
        onC = nearC
      } else if (segd(a, b) < ON_FEATURE_MM) {
        onC = false
      } else if (segd(b, c) < ON_FEATURE_MM) {
        onA = false
      } else if (segd(c, a) < ON_FEATURE_MM) {
        onB = false
      }
      const ox = q.x - hit.point.x
      const oy = q.y - hit.point.y
      const oz = q.z - hit.point.z
      if (dist > maxOutside) maxOutside = dist
      stillOutside.push(i)
      // trasladar el elemento mas cercano hacia el punto (con 5 micras de margen)
      const req = dist + paddingMm
      const ux = ox / dist
      const uy = oy / dist
      const uz = oz / dist
      const constraintOffset = cu.length
      cu.push(ux, uy, uz, req)
      if (onA) { cv.push(a); constraintIds.push(constraintOffset) }
      if (onB) { cv.push(b); constraintIds.push(constraintOffset) }
      if (onC) { cv.push(c); constraintIds.push(constraintOffset) }
    }
    if (active === null) for (let i = 0; i < n; i++) visit(i)
    else for (const i of active) visit(i)
    if (round === 0) {
      report.outsideBefore = stillOutside.length
      report.maxOutsideBeforeMm = maxOutside
    }
    report.outsideAfter = stillOutside.length
    report.maxOutsideAfterMm = maxOutside
    trace?.(`contencion ronda ${round}: fuera=${stillOutside.length} max=${maxOutside.toFixed(3)} t=${Math.round(performance.now() - roundsStart)}ms activos=${active === null ? n : active.length}`)
    if (!stillOutside.length) break
    if (round === CONTAIN_MAX_ROUNDS - 1) break
    const next = new Float32Array(pos)
    const dlen = new Float32Array(nv)
    {
      // Contiguous per-vertex lists preserve the original visit and sweep
      // order. All displacements are computed against the same old positions.
      const ends = new Uint32Array(nv)
      for (const v of cv) ends[v]++
      let size = 0
      for (let v = 0; v < nv; v++) { size += ends[v]; ends[v] = size }
      const ordered = new Uint32Array(cv.length)
      for (let k = cv.length - 1; k >= 0; k--) ordered[--ends[cv[k]]] = constraintIds[k]
      for (let v = 0; v < nv; v++) {
        const start = ends[v], end = v + 1 < nv ? ends[v + 1] : ordered.length
        if (start === end) continue
        let px = 0
        let py = 0
        let pz = 0
        // proyecciones sucesivas sobre los semiespacios d . u >= req (converge en pocas pasadas: u casi paralelas)
        for (let sweep = 0; sweep < 4; sweep++) {
          let changed = false
          for (let slot = start; slot < end; slot++) {
            const offset = ordered[slot]
            const ux = cu[offset]
            const uy = cu[offset + 1]
            const uz = cu[offset + 2]
            const have = px * ux + py * uy + pz * uz
            const need = cu[offset + 3]
            if (have < need) {
              const gap = need - have
              px += gap * ux
              py += gap * uy
              pz += gap * uz
              changed = true
            }
          }
          if (!changed) break
        }
        next[v * 3] += px
        next[v * 3 + 1] += py
        next[v * 3 + 2] += pz
        const len = norm3(px, py, pz)
        dlen[v] = len
        if (!moved[v]) {
          moved[v] = 1
          report.movedVertices++
        }
        if (len > report.maxPushMm) report.maxPushMm = len
      }
    }
    out.positions = next
    report.rounds = round + 1
    // proxima ronda: los que seguian fuera + los puntos cuya cara cercana tiene un vertice movido
    const movedFace = new Uint8Array(idx.length / 3)
    for (let f = 0; f < movedFace.length; f++) {
      if (dlen[idx[f * 3]] > 0 || dlen[idx[f * 3 + 1]] > 0 || dlen[idx[f * 3 + 2]] > 0) movedFace[f] = 1
    }
    const flagged = new Uint8Array(n)
    for (const i of stillOutside) flagged[i] = 1
    for (let i = 0; i < n; i++) if (faceOf[i] >= 0 && movedFace[faceOf[i]]) flagged[i] = 1
    active = []
    for (let i = 0; i < n; i++) if (flagged[i]) active.push(i)
  }
  geo?.dispose()
  if (report.outsideAfter > 0 && report.maxOutsideAfterMm > CONTAIN_WARN_MM) {
    warnings.push(
      `Tras remallar, ${report.outsideAfter} puntos de la superficie contenida siguen fuera por hasta ${report.maxOutsideAfterMm.toFixed(3)} mm.`,
    )
  }
  return report
}

type ShellResult = {
  operations: { split: number; collapse: number; flip: number }
  mesh: MeshData
  separated: number
  chordMax: number
  chordSum: number
  chordCount: number
  timings: Record<string, number>
}

function remeshShell(
  input: MeshData,
  edgeMm: number,
  iterations: number,
  maxTriangles: number,
  timeBudgetMs: number,
  regionMask: Uint8Array | null,
  warnings: string[],
  startedAt: number,
  stopFlag: { stopped: boolean },
  trace?: (line: string) => void,
  preserveHeightField = false,
  preserveAnatomy = false,
): ShellResult {
  const operations = { split: 0, collapse: 0, flip: 0 }
  const timings: Record<string, number> = {}
  const tick = (label: string, since: number): number => {
    const now = performance.now()
    timings[label] = (timings[label] ?? 0) + (now - since)
    return now
  }
  const L = Math.max(1e-3, edgeMm)
  const ctx: RemeshContext = { low: 0.55 * L, high: 1.6 * L, maxTriangles, minCross: 2e-4 * L * L, preserveHeightField }
  let t = performance.now()
  const w = new Soup(input, regionMask, preserveAnatomy)
  const geo = meshToGeometry(input)
  const bvh = new MeshBVH(geo)
  // Project local edits onto the added region, never onto nearby teeth.
  const projectionIndices = preserveAnatomy && regionMask ? input.indices.filter((_, index) => {
    const f = index - index % 3
    return Boolean(regionMask[input.indices[f]] || regionMask[input.indices[f + 1]] || regionMask[input.indices[f + 2]])
  }) : null
  const projectionGeo = projectionIndices?.length ? meshToGeometry({ positions: input.positions, indices: projectionIndices }) : null
  const projectionBvh = projectionGeo ? new MeshBVH(projectionGeo) : bvh
  t = tick('bvh', t)
  try {
    // limpieza previa: colapsa lo diminuto (y suelda de forma controlada las aletas de longitud 0) para liberar
    // presupuesto de triangulos antes de partir
    for (let pre = 0; pre < 4; pre++) {
      const n = collapseShortEdges(w, ctx, 0.3 * L)
      operations.collapse += n
      w.compact()
      trace?.(`pre${pre} colapsos=${n} tris=${w.nf} ${JSON.stringify(ctx.lastCollapse)}`)
      if (n < Math.max(50, w.nf * 0.004)) break
      if (performance.now() - startedAt > timeBudgetMs * 0.5) break
    }
    t = tick('collapse', t)
    for (let it = 0; it < iterations; it++) {
      if (performance.now() - startedAt > timeBudgetMs) {
        if (!stopFlag.stopped) {
          warnings.push(
            `El remallado se detuvo al agotar el presupuesto de tiempo (${timeBudgetMs} ms); la malla queda cerrada con arista aplicada ${edgeMm.toFixed(2)} mm.`,
          )
        }
        stopFlag.stopped = true
        break
      }
      // varias pasadas de partido: una arista de 10 mm necesita ~5 mitades para llegar a la arista objetivo
      let nSplit = 0
      for (let pass = 0; pass < 5; pass++) {
        const n = splitLongEdges(w, ctx)
        nSplit += n
        if (n < Math.max(50, w.nf * 0.01)) break
      }
      t = tick('split', t)
      let nCollapse = 0
      for (let pass = 0; pass < 2; pass++) {
        const n = collapseShortEdges(w, ctx, ctx.low)
        nCollapse += n
        w.compact()
        if (n < Math.max(50, w.nf * 0.01)) break
      }
      t = tick('collapse', t)
      const nFlip = flipEdges(w, ctx)
      operations.split += nSplit; operations.collapse += nCollapse; operations.flip += nFlip
      t = tick('flip', t)
      if (!preserveHeightField && !preserveAnatomy) relaxTangential(w, ctx)
      t = tick('relax', t)
      w.compact()
      t = tick('compact', t)
      // Keep each iteration on the reference surface. Delaying projection lets
      // later collapses/relaxation remove thin extrema that a final vertex-only
      // projection cannot recover, even when the total volume is restored.
      if (!preserveHeightField) {
        reprojectOnto(projectionBvh, w, 3 * L)
        t = tick('reproject', t)
      }
      if (trace) {
        const m = w.toMesh()
        const e = edgeLengthStats(m)
        trace(`it${it} partidas=${nSplit} colapsos=${nCollapse} volteos=${nFlip} ${JSON.stringify(ctx.lastCollapse)} tris=${w.nf} area=${Math.round(surfaceArea(m))} p5=${e.p5.toFixed(3)} med=${e.median.toFixed(3)} p95=${e.p95.toFixed(3)} max=${e.max.toFixed(2)}`)
      }
    }
    w.compact()
    if (!preserveHeightField) reprojectOnto(projectionBvh, w, 3 * L)
    t = tick('reproject', t)
    if (!regionMask && !preserveHeightField && !preserveAnatomy) restoreVolume(w, Math.abs(signedVolume(input)))
    t = tick('volume', t)
    const separated = preserveAnatomy ? 0 : preserveHeightField ? separateHeightFieldRoof(w) : resolveCoincidentVertices(w, ctx)
    w.compact()
    t = tick('weld', t)
    const mesh = w.toMesh()
    const chord = chordDeviation(bvh, mesh)
    t = tick('deviation', t)
    return { mesh, separated, chordMax: chord.maxMm, chordSum: chord.sumMm, chordCount: chord.count, timings, operations }
  } finally {
    geo.dispose()
    projectionGeo?.dispose()
  }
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
    const r = find(idx[i])
    const r1 = find(idx[i + 1])
    if (r1 !== r) parent[r1] = r
    const r2 = find(idx[i + 2])
    if (r2 !== find(idx[i])) parent[r2] = find(idx[i])
  }
  const roots = new Map<number, number>()
  const shellOfFace = new Int32Array(idx.length / 3)
  for (let f = 0; f < shellOfFace.length; f++) {
    const r = find(idx[f * 3])
    let s = roots.get(r)
    if (s === undefined) {
      s = roots.size
      roots.set(r, s)
    }
    shellOfFace[f] = s
  }
  if (roots.size <= 1) return [mesh]
  const buckets: number[][] = Array.from({ length: roots.size }, () => [])
  for (let f = 0; f < shellOfFace.length; f++) buckets[shellOfFace[f]].push(f)
  return buckets.map((faces) => {
    const indices = new Uint32Array(faces.length * 3)
    for (let i = 0; i < faces.length; i++) {
      indices[i * 3] = idx[faces[i] * 3]
      indices[i * 3 + 1] = idx[faces[i] * 3 + 1]
      indices[i * 3 + 2] = idx[faces[i] * 3 + 2]
    }
    return compactUnused({ positions: mesh.positions, indices })
  })
}

function mergeShells(shells: MeshData[]): MeshData {
  let vertexCount = 0
  let indexCount = 0
  for (const s of shells) {
    vertexCount += s.positions.length / 3
    indexCount += s.indices.length
  }
  const positions = new Float32Array(vertexCount * 3)
  const indices = new Uint32Array(indexCount)
  let vOff = 0
  let iOff = 0
  for (const s of shells) {
    positions.set(s.positions, vOff * 3)
    for (let i = 0; i < s.indices.length; i++) indices[iOff + i] = s.indices[i] + vOff
    vOff += s.positions.length / 3
    iOff += s.indices.length
  }
  return { positions, indices }
}

function engineSplitRemesh(mesh: MeshData, edgeMm: number, iterations: number, maxTriangles: number): MeshData {
  return splitIndexedSurface(mesh, {targetEdgeMm:edgeMm,maxPasses:iterations,maxTriangles}).mesh
}

async function manifoldRefineRemesh(mesh: MeshData, edgeMm: number, maxTriangles: number): Promise<MeshData> {
  const wasm = await getManifold()
  const gl = new wasm.Mesh({
    numProp: 3,
    vertProperties: new Float32Array(mesh.positions),
    triVerts: new Uint32Array(mesh.indices),
  })
  gl.merge()
  const solid = wasm.Manifold.ofMesh(gl)
  try {
    const refined = solid.refineToLength(edgeMm)
    try {
      const simplified = refined.simplify(0.02)
      try {
        const outMesh = simplified.getMesh()
        const stride = outMesh.numProp
        const n = outMesh.numVert
        const vp = outMesh.vertProperties
        const positions = new Float32Array(n * 3)
        for (let v = 0; v < n; v++) {
          positions[v * 3] = vp[v * stride]
          positions[v * 3 + 1] = vp[v * stride + 1]
          positions[v * 3 + 2] = vp[v * stride + 2]
        }
        const out = compactUnused({ positions, indices: new Uint32Array(outMesh.triVerts) })
        if (out.indices.length / 3 > maxTriangles) {
          throw new Error(`Manifold.refineToLength produjo ${out.indices.length / 3} triángulos, por encima del tope de ${maxTriangles}.`)
        }
        return out
      } finally {
        simplified.delete()
      }
    } finally {
      refined.delete()
    }
  } finally {
    solid.delete()
  }
}

function assertClosedSculpt(mesh: MeshData, label: string): TopologyReport {
  const topo = meshTopology(mesh)
  if (!topo.closed || topo.nonManifoldEdges > 0) {
    throw new Error(
      `${label} no produjo una malla cerrada (aberturas=${topo.boundaryEdges}, no-variedad=${topo.nonManifoldEdges}, coincidentes=${topo.duplicateVertices}). Revisa que la entrada sea una 2-variedad.`,
    )
  }
  return topo
}

function pickIterations(triangleCount: number, requested: number, alreadyUniform: boolean): number {
  void triangleCount
  if (alreadyUniform) return Math.min(requested, 1)
  return requested
}

function edgesAlreadyUniform(mesh: MeshData, edgeMm: number): boolean {
  const edges = edgeLengthStats(mesh)
  if (edges.count < 12) return false
  return edges.p5 >= 0.5 * edgeMm && edges.p95 <= 2 * edgeMm && edges.median >= 0.55 * edgeMm && edges.median <= 1.8 * edgeMm
}

/** Indexed subdivision never welds or smooths a valid surface. A failed or
 * exhausted refinement preserves its FULL-validated input exactly. */
function remeshIndexedSurface(mesh: MeshData, edgeMm: number, maxTriangles: number, maxPasses: number, timeBudgetMs: number, splitThresholdRatio = 1, stopAtQuality = false, certificate?: BlockoutRemeshCertificate): RemeshResult {
  const started = performance.now(), inputTopology = indexedMeshTopology(mesh)
  const certified = consumeBlockoutRemeshCertificate(mesh, certificate)
  const inputValidation = certified ?? validateIntersections(mesh, { maxPairs: 1 })
  if (!inputTopology.closed || !inputValidation.valid) throw new Error('Trabajo presenta cruces, contactos o caras degeneradas; se conserva la malla anterior.')
  const split = splitIndexedSurface(mesh, { targetEdgeMm: edgeMm * splitThresholdRatio, maxTriangles, maxPasses, timeBudgetMs,
    maxP95EdgeMm: stopAtQuality ? 1.6 * edgeMm : undefined })
  let out = split.mesh, topology = indexedMeshTopology(out)
  let validation = split.splitEdges ? validateIntersections(out, { maxPairs: 1 }) : inputValidation
  let rejectedRefinement: IntersectionReport | undefined
  const warnings: string[] = []
  if (!topology.closed || topology.connectedComponents !== inputTopology.connectedComponents || !validation.valid) {
    rejectedRefinement = validation
    out = mesh; topology = inputTopology; validation = inputValidation
    warnings.push('El refinado no pasó la comprobación geométrica. Se conserva exactamente la base validada; la calidad de subdivisión sigue pendiente.')
  }
  const restoredExactBase = out === mesh || !split.splitEdges
  const edges = edgeLengthStats(out), qualityAchieved = edges.p95 <= 1.6 * edgeMm
  if (!qualityAchieved && !rejectedRefinement) warnings.push(restoredExactBase
    ? 'No se pudo refinar dentro de los límites seguros. Se conserva exactamente la base validada; la calidad solicitada sigue pendiente.'
    : 'La subdivisión conservó la superficie y es válida; algunas aristas siguen por encima de la calidad solicitada.')
  const deviation = restoredExactBase ? { maxMm: 0, meanMm: 0 } : surfaceDeviation(mesh, out)
  return {
    mesh: out, topology, warnings, remeshed: !restoredExactBase, voxelMm: edgeMm,
    metrics: { remesh: {
      method: 'engine-split', requestedEdgeMm: edgeMm, appliedEdgeMm: edgeMm, budgetRaised: false, local: false,
      trianglesIn: mesh.indices.length / 3, trianglesOut: out.indices.length / 3, verticesOut: out.positions.length / 3,
      shells: topology.connectedComponents, edges, maxDeviationMm: deviation.maxMm, meanDeviationMm: deviation.meanMm,
      volumeBefore: inputTopology.volume, volumeAfter: topology.volume,
      volumeDeltaPct: inputTopology.volume > 1e-12 ? (topology.volume / inputTopology.volume - 1) * 100 : 0,
      elapsedMs: Math.round(performance.now() - started), peakHeapMb: heapMb(), peakRssMb: rssMb(),
      closed: topology.closed, nonManifoldEdges: topology.nonManifoldEdges, connectedComponents: topology.connectedComponents,
      separatedContacts: 0, timingsMs: {}, containment: null, geometryValidation: validation, rejectedRefinement,
      restoredExactBase, qualityAchieved, surfacePreserved: true, inputValidationReused: certified !== null,
      subdivision: { splitEdges: split.splitEdges, passes: split.passes, budgetLimited: split.budgetLimited, timeBudgetExceeded: split.timeBudgetExceeded, precisionLimited: split.precisionLimited, protectedEdges: split.protectedEdges },
    } },
  }
}

/** Trabajo can reuse an exact valid surface for design. Do not spend a large
 * subdivision budget only to reject the same Float32 shoulders afterwards.
 * This is validation, not a claim that requested remesh quality was achieved. */
export function validateWorkSurface(mesh: MeshData, targetEdgeMm: unknown, certifiedPartition?: CertifiedPartition): RemeshResult {
  const started = performance.now()
  const edgeMm = numberInRange(targetEdgeMm, TARGET_EDGE_MIN_MM, TARGET_EDGE_MAX_MM, 'Calidad', DEFAULT_TARGET_EDGE_MM)
  const topology = indexedMeshTopology(mesh), validation = certifiedPartition ? validateCertifiedPartition(certifiedPartition,mesh) : validateIntersections(mesh, { maxPairs: 1 })
  if (!topology.closed || !validation.valid) throw new Error('Trabajo presenta cruces, contactos o caras degeneradas; se conserva la malla anterior.')
  const edges = edgeLengthStats(mesh)
  return {
    mesh, topology, remeshed: false, voxelMm: edgeMm,
    warnings: ['Trabajo conserva la superficie exacta validada. No se aplicó refinado; la calidad de remallado solicitada sigue pendiente.'],
    metrics: { remesh: {
      method: 'validated-surface', requestedEdgeMm: edgeMm, appliedEdgeMm: 0, budgetRaised: false, local: false,
      trianglesIn: topology.triangles, trianglesOut: topology.triangles, verticesOut: topology.vertices,
      shells: topology.connectedComponents, edges, maxDeviationMm: 0, meanDeviationMm: 0,
      volumeBefore: topology.volume, volumeAfter: topology.volume, volumeDeltaPct: 0,
      elapsedMs: Math.round(performance.now() - started), peakHeapMb: heapMb(), peakRssMb: rssMb(),
      closed: true, nonManifoldEdges: topology.nonManifoldEdges, connectedComponents: topology.connectedComponents,
      separatedContacts: 0, timingsMs: { validation: validation.ms }, containment: null,
      geometryValidation: validation, restoredExactBase: true, qualityAchieved: false, surfacePreserved: true,
    } },
  }
}

/** Remesh only newly added base vertices. The scan and its boundary are fixed.
 * Thin facets remain fixed too: rounded midpoint arithmetic cannot safely refine
 * arbitrarily thin valid strips. Quality is measured on the actual added region. */
export async function remeshAddedBase(mesh: MeshData, sourceVertices: number, targetEdgeMm = .3, certifiedPartition?: CertifiedPartition): Promise<RemeshResult> {
  const started = performance.now(), count = mesh.positions.length / 3
  if (!Number.isSafeInteger(sourceVertices) || sourceVertices < 3 || sourceVertices > count) throw new Error('Falta la base nueva para remallarla.')
  if (sourceVertices === count) {
    assertPreparedBaseTopology(mesh)
    const result = validateWorkSurface(mesh, targetEdgeMm)
    result.metrics.remesh.scope='added-base';result.metrics.remesh.skippedReason='no-added-base-vertices'
    result.warnings=['El cierre quedó validado sin vértices nuevos de base. Se conserva la superficie; el remallado de base no se aplicó.']
    return result
  }
  const health = analyzeTopology(mesh)
  if (!health.closed || health.looseVertices || health.nonManifoldVertices || health.inconsistentEdges) throw new Error('La base requiere una superficie cerrada y orientada antes del remallado.')
  const mask = new Uint8Array(count).fill(1, sourceVertices), p = mesh.positions, idx = mesh.indices
  for (let f = 0; f < idx.length; f += 3) {
    const a = idx[f], b = idx[f + 1], c = idx[f + 2]
    if (a < sourceVertices && b < sourceVertices && c < sourceVertices) continue
    const ab = [p[b*3]-p[a*3],p[b*3+1]-p[a*3+1],p[b*3+2]-p[a*3+2]]
    const ac = [p[c*3]-p[a*3],p[c*3+1]-p[a*3+1],p[c*3+2]-p[a*3+2]]
    const cross = Math.hypot(ab[1]*ac[2]-ab[2]*ac[1],ab[2]*ac[0]-ab[0]*ac[2],ab[0]*ac[1]-ab[1]*ac[0])
    const longest = Math.max(Math.hypot(...ab),Math.hypot(...ac),Math.hypot(p[c*3]-p[b*3],p[c*3+1]-p[b*3+1],p[c*3+2]-p[b*3+2]))
    if (cross <= longest * .02 || cross <= longest * longest * .01) mask[a]=mask[b]=mask[c]=0
  }
  const result = await remeshForSculpt(mesh, { targetEdgeMm, iterations: 1, maxTriangles: Math.min(2_000_000,Math.max(1000,idx.length/3+100000)), timeBudgetMs: 4000, preserveAnatomy: true, editableVertices: mask, certifiedPartition })
  for (let i=0;i<sourceVertices*3;i++) if (!Object.is(mesh.positions[i],result.mesh.positions[i])) throw new Error('El remallado alteró un vértice anatómico fijo.')
  // Fixed faces retain both their indices and winding, in the same relative order.
  const fixed = (m: MeshData) => m.indices.filter((_, i) => {const f=i-i%3;return m.indices[f]<sourceVertices&&m.indices[f+1]<sourceVertices&&m.indices[f+2]<sourceVertices})
  const before=fixed(mesh), after=fixed(result.mesh)
  if (before.length!==after.length || before.some((v,i)=>v!==after[i])) throw new Error('El remallado alteró una cara anatómica fija.')
  const originalShells=splitShells(mesh), finalShells=splitShells(result.mesh)
  if(originalShells.length!==finalShells.length || originalShells.some((shell,i)=>Math.sign(signedVolume(shell))!==Math.sign(signedVolume(finalShells[i])))) throw new PreparationRefinementError('prepare_refinement_topology','El remallado alteró la orientación de una pieza.')
  const base = (m: MeshData) => compactUnused({positions:m.positions,indices:m.indices.filter((_,i)=>{const f=i-i%3;return m.indices[f]>=sourceVertices||m.indices[f+1]>=sourceVertices||m.indices[f+2]>=sourceVertices})})
  const originalBase=base(mesh), finalBase=base(result.mesh)
  const samples = (m: MeshData): MeshData => {
    const positions=new Float32Array(m.positions.length+m.indices.length);positions.set(m.positions)
    for(let f=0;f<m.indices.length;f+=3)for(let k=0;k<3;k++)positions[m.positions.length+f+k]=(m.positions[m.indices[f]*3+k]+m.positions[m.indices[f+1]*3+k]+m.positions[m.indices[f+2]*3+k])/3
    return {positions,indices:new Uint32Array()}
  }
  const forward=surfaceDeviation(originalBase,samples(finalBase),Infinity),reverse=surfaceDeviation(finalBase,samples(originalBase),Infinity)
  if(Math.max(forward.maxMm,reverse.maxMm)>.05) throw new PreparationRefinementError('prepare_refinement_deviation','El remallado supera el límite geométrico de conservación de la base (0.05 mm).')
  const metrics=result.metrics.remesh, edges=edgeLengthStats(finalBase), operations=metrics.operations!
  metrics.scope='added-base';metrics.edges=edges;metrics.qualityAchieved=!metrics.budgetRaised&&edges.p95<=1.6*targetEdgeMm
  result.remeshed=Boolean(operations.split||operations.collapse||operations.flip)
  if (!result.remeshed) metrics.skippedReason='fixed-region'
  metrics.sampledBaseDeviation={sample:'vertices-and-centroids',limitMm:.05,forwardMaxMm:forward.maxMm,reverseMaxMm:reverse.maxMm}
  metrics.elapsedMs=Math.round(performance.now()-started)
  if(!metrics.qualityAchieved)result.warnings.push(`${result.remeshed ? 'La base se remalló conservando la anatomía' : 'La base validada se conserva sin remallar'}; no se alcanzó la uniformidad objetivo de ${targetEdgeMm.toFixed(2)} mm (percentil 95 de aristas: ${edges.p95.toFixed(2)} mm). El borde anatómico permanece fijo.`)
  return result
}

/**
 * Remalla una 2-variedad cerrada (por indice) a arista uniforme, apta para el pincel de esculpido.
 * Si el presupuesto de triangulos o de tiempo no alcanza, sube la arista y avisa.
 */
export async function remeshForSculpt(mesh: MeshData, options: RemeshForSculptOptions = {}): Promise<RemeshResult> {
  const warnings: string[] = []
  const requestedEdge = numberInRange(options.targetEdgeMm, TARGET_EDGE_MIN_MM, TARGET_EDGE_MAX_MM, 'La arista objetivo', DEFAULT_TARGET_EDGE_MM)
  const maxTriangles = integerInRange(options.maxTriangles, 1_000, 2_000_000, 'El tope de triángulos', DEFAULT_MAX_TRIANGLES)
  const timeBudgetMs = integerInRange(options.timeBudgetMs, 250, 120_000, 'El presupuesto de tiempo', DEFAULT_TIME_BUDGET_MS)
  const requestedIters = integerInRange(options.iterations, 1, 12, 'Las iteraciones de remallado', 5)
  const method = options.method ?? 'isotropic'
  if (method !== 'isotropic' && method !== 'engine-split' && method !== 'manifold-refine') {
    throw new Error('El método de remallado debe ser isotropic, engine-split o manifold-refine.')
  }

  if (options.preserveHeightField && (options.contain || method !== 'isotropic')) {
    throw new Error('La protección de campo de alturas requiere remallado isotrópico sin empuje de contención.')
  }
  if (options.editableVertices && (!options.preserveAnatomy || options.contain || options.region || method !== 'isotropic' ||
      options.editableVertices.some(value => value !== 0 && value !== 1))) throw new Error('La máscara anatómica requiere remallado isotrópico protegido sin contención ni región adicional.')
  if (options.certifiedPartition && (!options.preserveAnatomy || method !== 'isotropic')) throw new Error('La prueba de cierre requiere remallado anatómico isotrópico.')
  const splitThresholdRatio = options.splitThresholdRatio ?? 1
  if (!Number.isFinite(splitThresholdRatio) || splitThresholdRatio < 1 || splitThresholdRatio > 4 / 3) throw new Error('Umbral de subdivisión fuera de rango.')
  if (method === 'engine-split') return remeshIndexedSurface(mesh, requestedEdge, maxTriangles, requestedIters, timeBudgetMs, splitThresholdRatio, options.stopAtQuality, options.blockoutCertificate)
  const input = validateInput(mesh)
  const region = parseRegion(options.region, warnings)
  if (options.editableVertices && (region || options.editableVertices.length !== input.positions.length / 3 || input.positions.length !== mesh.positions.length)) {
    throw new Error('La máscara de remallado no coincide con los vértices de la superficie.')
  }
  const regionMask = options.editableVertices ?? markRegion(input, region)
  const inputTopology = meshTopology(input)
  if (region && regionMask && regionMask.indexOf(1) < 0) {
    warnings.push('La región local no tocó ningún triángulo; se devolvió la malla de entrada.')
    return {
      mesh: input,
      topology: inputTopology,
      metrics: {
        remesh: {
          method: options.preserveHeightField ? 'isotropic-heightfield' : 'isotropic-reproject',
          requestedEdgeMm: requestedEdge,
          appliedEdgeMm: requestedEdge,
          budgetRaised: false,
          local: true,
          trianglesIn: inputTopology.triangles,
          trianglesOut: inputTopology.triangles,
          verticesOut: inputTopology.vertices,
          shells: inputTopology.connectedComponents,
          edges: edgeLengthStats(input),
          maxDeviationMm: 0,
          meanDeviationMm: 0,
          volumeBefore: inputTopology.volume,
          volumeAfter: inputTopology.volume,
          volumeDeltaPct: 0,
          elapsedMs: 0,
          peakHeapMb: heapMb(),
          peakRssMb: rssMb(),
          closed: inputTopology.closed,
          nonManifoldEdges: inputTopology.nonManifoldEdges,
          connectedComponents: inputTopology.connectedComponents,
          separatedContacts: 0,
          timingsMs: {},
          containment: null,
        },
      },
      warnings,
      remeshed: true,
      voxelMm: requestedEdge,
    }
  }

  const editableFaces = options.editableVertices ? input.indices.filter((_, index) => {
    const f = index - index % 3
    return Boolean(regionMask![input.indices[f]] || regionMask![input.indices[f + 1]] || regionMask![input.indices[f + 2]])
  }) : null
  const area = surfaceArea(editableFaces ? { positions: input.positions, indices: editableFaces } : input)
  const frozenFaces = editableFaces ? (input.indices.length - editableFaces.length) / 3 : 0
  const budget = raiseEdgeToBudget(area, requestedEdge, Math.max(1, maxTriangles - frozenFaces))
  const appliedEdge = budget.edge
  if (budget.raised) {
    warnings.push(
      `La arista objetivo subió de ${requestedEdge.toFixed(2)} mm a ${appliedEdge.toFixed(2)} mm para caber en el tope de ${maxTriangles} triángulos.`,
    )
  }

  const startedAt = performance.now()
  const heapBefore = heapMb()
  let peakRss = rssMb()
  let out: MeshData
  let usedMethod: RemeshMetrics['method'] = options.preserveHeightField ? 'isotropic-heightfield' : 'isotropic-reproject'
  const volumeBefore = Math.abs(signedVolume(input))
  let separatedContacts = 0
  let containment: ContainmentReport | null = null
  let chordMax = 0
  let chordSum = 0
  let chordCount = 0
  const timings: Record<string, number> = {}
  const operations = { split: 0, collapse: 0, flip: 0 }
  const shellsIn = splitShells(input)

  if (method === 'manifold-refine') {
    usedMethod = 'manifold-refine'
    out = await manifoldRefineRemesh(input, appliedEdge, maxTriangles)
  } else {
    const alreadyUniform = edgesAlreadyUniform(input, appliedEdge)
    const iterations = pickIterations(input.indices.length / 3, requestedIters, alreadyUniform)
    const stopFlag = { stopped: false }
    const results: MeshData[] = []
    // con region local todo va en una sola pasada (el candado depende de los indices de la entrada)
    const parts = regionMask ? [input] : shellsIn
    for (const part of parts) {
      const mask = regionMask && part === input ? regionMask : null
      const r = remeshShell(part, appliedEdge, iterations, maxTriangles, timeBudgetMs, mask, warnings, startedAt, stopFlag, options.trace, options.preserveHeightField, options.preserveAnatomy)
      results.push(r.mesh)
      operations.split += r.operations.split; operations.collapse += r.operations.collapse; operations.flip += r.operations.flip
      separatedContacts += r.separated
      chordMax = Math.max(chordMax, r.chordMax)
      chordSum += r.chordSum
      chordCount += r.chordCount
      for (const [k, v] of Object.entries(r.timings)) timings[k] = (timings[k] ?? 0) + v
      peakRss = Math.max(peakRss, rssMb())
    }
    out = results.length === 1 ? results[0] : mergeShells(results)
    if (options.contain?.positions?.length) {
      const tc = performance.now()
      containment = enforceContainment(out, options.contain.positions, warnings, options.trace)
      timings.containment = performance.now() - tc
    }
    // Red final: laminas de cascaras distintas que se tocan, o vertices que el empuje de contencion dejo coincidentes
    if (!options.preserveHeightField && !options.preserveAnatomy) {
      const sw = new Soup(out, null)
      const extra = separateCoincidentVertices(sw)
      if (extra > 0) {
        out = sw.toMesh()
        separatedContacts += extra
      }
    }
  }

  let geometryValidation: IntersectionReport | CertifiedPartitionReport | undefined
  let topo: TopologyReport
  if (options.preserveAnatomy) {
    // Quantized position coincidences are not a geometric diagnosis. Do not
    // move a certified scan to remove them: judge the actual indexed surface.
    geometryValidation = options.certifiedPartition ? validateCertifiedPartition(options.certifiedPartition, out) : validateIntersections(out, { maxPairs: 1 })
    const health = geometryValidation.scope === 'composed' ? geometryValidation.topology : analyzeTopology(out)
    if (!health.closed || health.nonManifoldVertices || health.inconsistentEdges ||
        health.invalidFaces || health.invalidVertices || health.looseVertices || !geometryValidation.valid) {
      throw Object.assign(new PreparationRefinementError('prepare_refinement_geometry','El remallado anatómico contiene cruces o topología inválida.'), { geometryValidation, topology: health })
    }
    topo = { ...meshTopology(out), closed: true }
  } else topo = assertClosedSculpt(out, 'El remallado')
  if ((usedMethod === 'isotropic-reproject' || usedMethod === 'isotropic-heightfield') && topo.connectedComponents !== shellsIn.length) {
    if(options.preserveAnatomy)throw new PreparationRefinementError('prepare_refinement_topology','El remallado cambió el número de piezas.')
    throw new Error(
      `El remallado cambió el número de partes (${shellsIn.length} → ${topo.connectedComponents}). No se guarda un resultado que pierde o funde piezas.`,
    )
  }
  const volumeAfter = topo.volume
  const volumeDeltaPct = volumeBefore > 1e-12 ? ((volumeAfter - volumeBefore) / volumeBefore) * 100 : 0
  const elapsedMs = Math.round(performance.now() - startedAt)
  const peakHeapMb = Math.max(heapBefore, heapMb())
  peakRss = Math.max(peakRss, rssMb())
  const deviation = (usedMethod === 'isotropic-reproject' || usedMethod === 'isotropic-heightfield') && chordCount
    ? { maxMm: chordMax, meanMm: chordSum / chordCount }
    : surfaceDeviation(input, out)

  if (Math.abs(volumeDeltaPct) > 0.5) {
    warnings.push(`El volumen cambió ${volumeDeltaPct.toFixed(2)} % (objetivo ±0.5 %). Revisa puntas finas si el pincel las adelgaza.`)
  }
  // con `contain` el error de cuerda ya no deja salir nada de la superficie contenida; sin el, avisa si pasa de 0.35 L
  if (!containment && deviation.maxMm > Math.max(0.05, 0.35 * appliedEdge)) {
    warnings.push(`La desviación máxima respecto a la superficie original es ${deviation.maxMm.toFixed(3)} mm (arista ${appliedEdge.toFixed(2)} mm).`)
  }

  const edges = edgeLengthStats(out)
  if (usedMethod === 'engine-split' && edges.p95 > 1.6 * appliedEdge) {
    warnings.push('El refinado conservó la superficie y alcanzó su límite de subdivisión; algunas aristas siguen por encima de la calidad solicitada.')
  }
  const roundedTimings: Record<string, number> = {}
  for (const [k, v] of Object.entries(timings)) roundedTimings[k] = Math.round(v)
  return {
    mesh: out,
    topology: topo,
    metrics: {
      remesh: {
        method: usedMethod,
        requestedEdgeMm: requestedEdge,
        appliedEdgeMm: appliedEdge,
        budgetRaised: budget.raised,
        local: Boolean(regionMask),
        trianglesIn: input.indices.length / 3,
        trianglesOut: topo.triangles,
        verticesOut: topo.vertices,
        shells: shellsIn.length,
        edges,
        maxDeviationMm: deviation.maxMm,
        meanDeviationMm: deviation.meanMm,
        volumeBefore,
        volumeAfter,
        volumeDeltaPct,
        elapsedMs,
        peakHeapMb,
        peakRssMb: peakRss,
        closed: topo.closed,
        nonManifoldEdges: topo.nonManifoldEdges,
        connectedComponents: topo.connectedComponents,
        separatedContacts,
        timingsMs: roundedTimings,
        containment,
        geometryValidation,
        operations,
      },
    },
    warnings,
    remeshed: true,
    voxelMm: appliedEdge,
  }
}

/**
 * Mide cuatro candidatos sobre una copia para el reporte de integración.
 * El comparador isotrópico histórico se carga sólo para esta sonda; no forma
 * parte del camino de Trabajo ni añade meshoptimizer al bundle de producción.
 */
export async function measureRemeshCandidates(mesh: MeshData, targetEdgeMm = DEFAULT_TARGET_EDGE_MM): Promise<CandidateMeasurement[]> {
  const input = validateInput(mesh)
  const reports: CandidateMeasurement[] = []

  const run = async (method: RemeshMethod | 'engine-isotropic', exec: () => Promise<MeshData> | MeshData): Promise<void> => {
    const t0 = performance.now()
    try {
      const out = await exec()
      const topo = meshTopology(out)
      const deviation = surfaceDeviation(input, out)
      const volumeDeltaPct = ((topo.volume - Math.abs(signedVolume(input))) / Math.max(1e-12, Math.abs(signedVolume(input)))) * 100
      reports.push({
        method,
        elapsedMs: Math.round(performance.now() - t0),
        triangles: topo.triangles,
        closed: topo.closed,
        nonManifoldEdges: topo.nonManifoldEdges,
        connectedComponents: topo.connectedComponents,
        maxDeviationMm: deviation.maxMm,
        volumeDeltaPct,
        edges: edgeLengthStats(out),
      })
    } catch (err) {
      reports.push({
        method,
        elapsedMs: Math.round(performance.now() - t0),
        triangles: 0,
        closed: false,
        nonManifoldEdges: -1,
        connectedComponents: 0,
        maxDeviationMm: Infinity,
        volumeDeltaPct: Infinity,
        edges: { count: 0, p5: 0, median: 0, p95: 0, mean: 0, min: 0, max: 0 },
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  await run('engine-split', () => engineSplitRemesh(input, targetEdgeMm, 4, DEFAULT_MAX_TRIANGLES))
  await run('engine-isotropic', async () => {
    const { remeshIsotropicBlockout } = await import('../../../core/src/mesh/ops/remesh')
    const geo = meshToGeometry(input)
    geo.computeVertexNormals()
    remeshIsotropicBlockout(geo, {
      targetEdge: targetEdgeMm,
      iterations: 4,
      maxTriangles: DEFAULT_MAX_TRIANGLES,
      taubinIterations: 0,
      collapse: true,
      flip: true,
      relax: true,
    })
    const out = meshFromGeometry(geo)
    geo.dispose()
    return out
  })
  await run('isotropic', async () => {
    const result = await remeshForSculpt(input, { targetEdgeMm, iterations: 4, method: 'isotropic', maxTriangles: DEFAULT_MAX_TRIANGLES })
    return result.mesh
  })
  await run('manifold-refine', () => manifoldRefineRemesh(input, targetEdgeMm, DEFAULT_MAX_TRIANGLES))
  return reports
}
