// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/**
 * Cera adicional sobre Trabajo: `waxContours` → capa `alivio` + respaldo `wax-base`.
 *
 * Módulo autónomo. Sin disco, sin estado global, sin remallado por vóxel.
 * Parche: public/design-geometry.js::waxGeometry (lo que se ve es lo que se fabrica).
 * Unión Manifold del parche cerrado con la base previa (PPR_alivio_base).
 * Cada re-aplicación parte de esa base; quitar todos los contornos la restaura exacta.
 */
import * as THREE from 'three'
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh'
import { unionIndexed } from '../../../core/src/geometry/manifold'
import { validateIntersections } from './geometry-validator'
import { buildEdgeTable, countDuplicatePositions } from './topologia-rapida'
import { waxGeometry } from '../../../../../public/design-geometry.js'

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

export type WaxContour = {
  id: string
  points: Vec3[]
  closed: true
  thickness: number
  edgeRamp: number
}

export type WorkSurfaceInfo = {
  version?: number
  ready?: boolean
  remeshed?: boolean
  /** Exact indexed pre-wax backup, geometrically validated, without remesh quality claims. */
  restoredValidatedBase?: boolean
  mode?: string
  voxelMm?: number
  originalIncluded?: boolean
  blockoutIncluded?: boolean
  reliefZoneCount?: number
  sourceLayer?: string
  legacyZonesBaked?: number
  waxContours?: WaxContour[]
  waxApplied?: boolean
  waxBasePreserved?: boolean
  waxSurfaceVersion?: number
  waxRemeshed?: boolean
  waxBaseFile?: string
  [key: string]: unknown
}

export type ApplyWaxOptions = {
  waxBase?: MeshData | null
  workSurface?: WorkSurfaceInfo | null
  baseWorkSurface?: WorkSurfaceInfo | null
  voxel?: number
}

export type CeraResult = {
  alivio: MeshData
  waxBase: MeshData
  /** workSurface de la base previa a la cera; persistir en `hidden.waxBase`. */
  baseWorkSurface: WorkSurfaceInfo
  workSurface: WorkSurfaceInfo
  metrics: { workSurface: WorkSurfaceInfo; wax: Record<string, unknown> }
  warnings: string[]
  topology: TopologyReport
}

const WELD_INV = 1e5
const VOLUME_MIN = 1e-8
const DEFAULT_VOXEL = 0.2
const XY_EPS = 1e-5

const WAX_KEYS = new Set([
  'waxContours',
  'waxApplied',
  'waxBasePreserved',
  'waxSurfaceVersion',
  'waxRemeshed',
  'waxBaseFile',
  'waxBaseUrl',
])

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

function distXY(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1])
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
  // Preserve indexed incidence (including degenerate edges), without allocating
  // one string per triangle edge. Position quantization is diagnostic only.
  const edgeCounts = buildEdgeTable(mesh.indices, false)
  const usedVertices = new Uint8Array(vertexCount)
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const a = mesh.indices[i]
    const b = mesh.indices[i + 1]
    const c = mesh.indices[i + 2]
    if (a < vertexCount) usedVertices[a] = 1
    if (b < vertexCount) usedVertices[b] = 1
    if (c < vertexCount) usedVertices[c] = 1
  }
  let openEdges = 0
  let nonManifoldEdges = 0
  for (let e = 0; e < edgeCounts.size; e++) {
    const count = edgeCounts.count[e]
    if (count === 1) openEdges++
    else if (count > 2) nonManifoldEdges++
  }
  const duplicatePositions = countDuplicatePositions(mesh.positions)
  let looseVertices = 0
  for (let v = 0; v < vertexCount; v++) if (!usedVertices[v]) looseVertices++
  return {
    vertices: vertexCount,
    triangles: mesh.indices.length / 3,
    // Closure is indexed topology. Quantized positions alone cannot distinguish
    // a legitimate thin wall from a contact; the geometric judge below does.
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

function preserveClosedMesh(mesh: MeshData): MeshData {
  const indexed = outwardMesh(mesh)
  return meshTopology(indexed).closed ? indexed : outwardMesh(weldMesh(indexed))
}

function meshFromGeometry(geo: THREE.BufferGeometry): MeshData {
  const pos = geo.getAttribute('position')
  if (!pos) throw new Error('El parche de cera no contiene vértices.')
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

function planarSplinePoints(points: Vec3[]): Vec3[] {
  const clean: Vec3[] = []
  for (const point of points) {
    if (!clean.length || distXY(point, clean[clean.length - 1]) > XY_EPS) clean.push(point)
  }
  if (clean.length > 1 && distXY(clean[0], clean[clean.length - 1]) <= XY_EPS) clean.pop()
  const distinct: Vec3[] = []
  for (const point of clean) {
    if (distinct.every((other) => distXY(point, other) > XY_EPS)) distinct.push(point)
  }
  if (distinct.length < 3) throw new Error('Cera: se requieren al menos 3 puntos distintos en XY.')
  let area = 0
  for (let i = 0; i < clean.length; i++) {
    const a = clean[i]
    const b = clean[(i + 1) % clean.length]
    area += a[0] * b[1] - b[0] * a[1]
  }
  if (Math.abs(area) * 0.5 < 0.01) throw new Error('Cera: el contorno necesita una superficie en XY.')
  return clean
}

export function validateWaxContours(value: unknown): WaxContour[] {
  if (!Array.isArray(value) || value.length > 100) {
    throw new Error('La cera debe contener hasta 100 contornos.')
  }
  const result: WaxContour[] = []
  const ids = new Set<string>()
  for (let i = 0; i < value.length; i++) {
    const contour = value[i]
    if (!contour || typeof contour !== 'object') throw new Error('Contorno de cera no válido.')
    const raw = contour as Record<string, unknown>
    const rawPoints = raw.points
    if (!Array.isArray(rawPoints) || rawPoints.length < 3 || rawPoints.length > 200) {
      throw new Error('La cera requiere entre 3 y 200 puntos.')
    }
    const points = planarSplinePoints(rawPoints.map(asVec3))
    const id = String(raw.id ?? `wax-${i}`).slice(0, 80)
    if (ids.has(id)) throw new Error('Los contornos de cera deben tener identificadores únicos.')
    ids.add(id)
    result.push({
      id,
      points: points.map(cloneVec),
      closed: true,
      thickness: numberInRange(raw.thickness ?? 1, 0.1, 8, 'Grosor de cera'),
      edgeRamp: numberInRange(raw.edgeRamp ?? 0.5, 0, 5, 'Borde de cera'),
    })
  }
  return result
}

function stripWaxFields(info: WorkSurfaceInfo): WorkSurfaceInfo {
  const rest: WorkSurfaceInfo = {}
  for (const [key, value] of Object.entries(info)) {
    if (!WAX_KEYS.has(key)) rest[key] = value
  }
  return rest
}

function cloneWorkSurface(info: WorkSurfaceInfo): WorkSurfaceInfo {
  return JSON.parse(JSON.stringify(info)) as WorkSurfaceInfo
}

function voxelOf(value: unknown): number {
  if (value === undefined || value === null) return DEFAULT_VOXEL
  return numberInRange(value, 0.08, 0.6, 'voxel')
}

function requireReadyWork(alivio: MeshData, workSurface: WorkSurfaceInfo | null | undefined): TopologyReport {
  const topo = meshTopology(alivio)
  const info = workSurface || {}
  if (!info.ready || !(info.remeshed || info.restoredValidatedBase === true) || !topo.closed) {
    throw new Error('Genera una malla Trabajo cerrada y remallada antes de colocar cera.')
  }
  if (topo.volume <= VOLUME_MIN) {
    throw new Error('Genera una malla Trabajo cerrada y remallada antes de colocar cera.')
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

function projectZFactory(surface: THREE.Mesh, embed: number): (x: number, y: number) => number {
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
    if (!hit) throw new Error('La cera sale de Trabajo.')
    return hit.point.z - embed
  }
}

function translatePalatalError(err: unknown): Error {
  const raw = err instanceof Error ? err.message : String(err)
  if (/sale de Trabajo/.test(raw)) return new Error('La cera sale de Trabajo.')
  if (/contorno con superficie/.test(raw)) return new Error('Cera: el contorno necesita una superficie en XY.')
  if (/se cruza/.test(raw)) {
    return new Error('El contorno de cera se cruza o se toca a sí mismo. Ordena los puntos alrededor del borde.')
  }
  if (/sólido continuo|demasiada subdivisión|cambia de superficie|cruza un salto/.test(raw)) {
    return new Error('La cera produjo una malla abierta; revisa los contornos y su grosor.')
  }
  if (err instanceof Error) return err
  return new Error(raw)
}

export function buildWaxPatch(contour: WaxContour, projectZ: (x: number, y: number) => number, extraThickness = 0): MeshData {
  let geometry: THREE.BufferGeometry | null = null
  try {
    geometry = waxGeometry(
      {
        ...contour,
        type: 'cera',
        closed: true,
        adaptSurface: false,
        thickness: contour.thickness + extraThickness,
        reinforcement: 0,
        elevation: 0,
        edgeRamp: contour.edgeRamp,
      },
      projectZ,
    )
  } catch (err) {
    throw translatePalatalError(err)
  }
  if (!geometry) throw new Error('La cera requiere entre 3 y 200 puntos.')
  try {
    return outwardMesh(weldMesh(meshFromGeometry(geometry)))
  } finally {
    geometry.dispose()
  }
}

function detailOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function sealMesh(mesh: MeshData, label: string): Promise<MeshData> {
  const welded = preserveClosedMesh(mesh)
  const first = meshTopology(welded)
  if (first.closed && first.volume > VOLUME_MIN) {
    try {
      return outwardMesh((await unionIndexed([welded])).mesh)
    } catch {
      return welded
    }
  }
  try {
    const sealed = outwardMesh((await unionIndexed([welded])).mesh)
    const topo = meshTopology(sealed)
    if (!topo.closed || topo.volume <= VOLUME_MIN) {
      throw new Error(`${label} no produjo una malla cerrada con volumen; se conserva la malla anterior.`)
    }
    return sealed
  } catch (err) {
    throw new Error(`${label} no está cerrado. Revisa su contorno. Detalle: ${detailOf(err)}`)
  }
}

async function unionWithBase(base: MeshData, patches: MeshData[]): Promise<MeshData> {
  const oriented = [preserveClosedMesh(base), ...patches.map(preserveClosedMesh)]
  try {
    return outwardMesh((await unionIndexed(oriented)).mesh)
  } catch (err) {
    let current = oriented[0]
    for (let i = 1; i < oriented.length; i++) {
      try {
        current = outwardMesh((await unionIndexed([current, oriented[i]])).mesh)
      } catch (inner) {
        throw new Error(
          `PPR Cera sobre Trabajo no produjo una malla cerrada con volumen; se conserva la malla anterior. Detalle: ${detailOf(inner)}`,
        )
      }
    }
    try {
      return outwardMesh((await unionIndexed([current])).mesh)
    } catch {
      throw new Error(
        `PPR Cera sobre Trabajo no produjo una malla cerrada con volumen; se conserva la malla anterior. Detalle: ${detailOf(err)}`,
      )
    }
  }
}

function assertClosedWork(mesh: MeshData): TopologyReport {
  const topo = meshTopology(mesh)
  if (!topo.closed || topo.volume <= VOLUME_MIN) {
    throw new Error('La cera produjo una malla abierta; revisa los contornos y su grosor.')
  }
  if (topo.connectedComponents < 1) {
    throw new Error('La cera produjo una malla vacía. Revisa posición y dimensiones.')
  }
  return topo
}

export function meshesBitEqual(a: MeshData, b: MeshData): boolean {
  return meshesEqual(a, b)
}

/**
 * Aplica (o retira) cera sobre Trabajo. No toca Original ni Bloqueo.
 * `alivio` es la malla actual; si ya hay cera, hay que pasar `waxBase`.
 */
export async function applyWax(alivio: MeshData, contoursValue: unknown, options: ApplyWaxOptions = {}): Promise<CeraResult> {
  return applyWaxToSolid(alivio, contoursValue, options, false)
}

/** Fuse draft wax with the closed blockout before its first work remesh.
 * This result is deliberately NOT advertised as ready/remeshed. The caller
 * must remesh it and retain the unmodified waxBase for edits/removal. */
export async function prepareWaxForRemesh(base: MeshData, contoursValue: unknown, options: ApplyWaxOptions = {}): Promise<CeraResult> {
  return applyWaxToSolid(base, contoursValue, options, true)
}

async function applyWaxToSolid(alivio: MeshData, contoursValue: unknown, options: ApplyWaxOptions, beforeRemesh: boolean): Promise<CeraResult> {
  const workSurface = options.workSurface ? cloneWorkSurface(options.workSurface) : {}
  const current = preserveClosedMesh(cloneMesh(alivio))
  if (beforeRemesh) assertClosedWork(current)
  else requireReadyWork(current, workSurface)

  const contours = validateWaxContours(contoursValue)
  const voxel = voxelOf(options.voxel)
  const embed = Math.max(0.2, voxel * 0.75)
  const warnings: string[] = []

  const hadWax = Boolean(workSurface.waxContours && (workSurface.waxContours as unknown[]).length)
  let waxBase: MeshData
  let baseInfo: WorkSurfaceInfo
  if (options.waxBase) {
    waxBase = cloneMesh(options.waxBase)
    baseInfo = stripWaxFields(options.baseWorkSurface ? cloneWorkSurface(options.baseWorkSurface) : workSurface)
  } else if (hadWax) {
    throw new Error('Falta el respaldo anterior a Cera. Regenera Trabajo para continuar.')
  } else {
    // Preserve exact input topology: welding coincident blockout vertices may
    // alter a valid indexed shell even when its geometric surface is unchanged.
    waxBase = cloneMesh(beforeRemesh ? alivio : current)
    baseInfo = stripWaxFields(workSurface)
  }

  const baseSolid = preserveClosedMesh(cloneMesh(waxBase))
  const baseTopo = meshTopology(baseSolid)
  if (!baseTopo.closed || baseTopo.volume <= VOLUME_MIN) {
    throw new Error('Falta el respaldo anterior a Cera. Regenera Trabajo para continuar.')
  }

  let resultMesh: MeshData
  let remeshed = false
  if (!contours.length) {
    resultMesh = cloneMesh(waxBase)
  } else {
    const attached = attachSurface(baseSolid)
    try {
      const projectZ = projectZFactory(attached.object, embed)
      const patches: MeshData[] = []
      for (const contour of contours) {
        let patch: MeshData
        try {
          patch = buildWaxPatch(contour, projectZ, embed)
        } catch (err) {
          throw translatePalatalError(err)
        }
        const sealed = await sealMesh(patch, 'PPR Cera sobre Trabajo')
        patches.push(sealed)
      }
      resultMesh = await unionWithBase(baseSolid, patches)
      remeshed = true
    } finally {
      attached.dispose()
    }
  }

  const topo = assertClosedWork(resultMesh)
  if (!validateIntersections(resultMesh, { maxPairs: 1 }).valid) {
    throw new Error('La unión de cera con Trabajo presenta cruces o caras degeneradas. Revisa sus contornos; se conserva la malla anterior.')
  }
  if (topo.volume + 1e-4 < baseTopo.volume) {
    throw new Error('La cera no puede reducir el volumen de Trabajo.')
  }
  if (topo.connectedComponents > baseTopo.connectedComponents) {
    throw new Error('La cera separo una pieza de Trabajo; revisa los contornos y su grosor.')
  }

  const ready = !beforeRemesh && baseInfo.ready === true && baseInfo.remeshed === true
  const restoredValidatedBase = !beforeRemesh && !contours.length && baseInfo.ready === true && baseInfo.restoredValidatedBase === true
  const marker: WorkSurfaceInfo = {
    ...baseInfo,
    ready: ready || restoredValidatedBase,
    remeshed: ready,
    restoredValidatedBase,
    waxContours: contours,
    waxApplied: contours.length > 0,
    waxBasePreserved: true,
    waxSurfaceVersion: 2,
    waxRemeshed: ready && remeshed,
    voxelMm: contours.length ? voxel : (typeof baseInfo.voxelMm === 'number' ? baseInfo.voxelMm : voxel),
  }
  if (contours.length) marker.waxBaseFile = 'wax-base.pprm'

  const waxMetrics = {
    contours: contours.length,
    basePreserved: true,
    surface: 'alivio',
    accumulated: false,
    remesh: remeshed,
    voxelMm: contours.length ? voxel : null,
    surfaceVersion: 2,
    solver: 'manifold-3d',
    embedMm: contours.length ? embed : 0,
    restoredExactBase: !contours.length && meshesEqual(resultMesh, baseSolid),
  }

  return {
    alivio: resultMesh,
    waxBase: cloneMesh(waxBase),
    baseWorkSurface: cloneWorkSurface(baseInfo),
    workSurface: marker,
    metrics: { workSurface: marker, wax: waxMetrics },
    warnings,
    topology: topo,
  }
}
