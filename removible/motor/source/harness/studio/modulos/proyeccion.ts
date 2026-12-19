// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Proyeccion de Trabajo: curvas 3D, marcos de palatino y muestreo vertical de piezas planas.
//
// El muestreo vertical legado pide `projectZ(x, y)` (altura del soporte en esa vertical).
// El palatino usa ahora un marco ligado a su contorno 3D compartido con la vista previa. La ruta anterior lanzaba un rayo contra el
// BVH por llamada (~6 us con acierto) y, cuando el rayo falla, un `closestPointToPoint` completo
// (~30 us). Aqui:
//   * ACIERTO: rejilla XY de los triangulos "de cara arriba" (los unicos que el rayo con
//     FrontSide puede tocar) -> z maxima por interpolacion plana; mismo valor que el rayo.
//   * FALLA (el contorno sale de Trabajo): el mismo punto mas cercano que antes, pero acotado
//     por la cota de Lipschitz del punto previo (|D(q) - D(p)| <= |q - p|, ambos en el mismo
//     plano z = zmedio), de modo que el BVH poda casi todo. El resultado es identico.
// La implementacion anterior se conserva como `modo: 'referencia'` para las pruebas.
import * as THREE from 'three'
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh'
import { palatalGeometry } from '../../../../../public/design-geometry.js'
import { buildPalatalInSurfaceFrame } from '../../../../../public/palatal-frame.js'
import { projectSurfacePoint, smoothNormal } from '../../../../../public/surface-projection.js'

;(THREE.BufferGeometry.prototype as any).computeBoundsTree = computeBoundsTree
;(THREE.BufferGeometry.prototype as any).disposeBoundsTree = disposeBoundsTree
;(THREE.Mesh.prototype as any).raycast = acceleratedRaycast

export type MeshData = { positions: Float32Array; indices: Uint32Array }
export type ProjectZ = ((x: number, y: number) => number) & { normal?: (x: number, y: number) => THREE.Vector3 }
export type ProjectorStats = {
  mode: 'rejilla' | 'referencia'
  zCalls: number
  zRayMisses: number
  zMs: number
  zFallbackMs: number
  normalCalls: number
  normalMs: number
  gridCells: number
  gridTriangles: number
  gridBuildMs: number
  bvhBuildMs: number
}
export type WorkProjector = {
  surfaceMesh: () => THREE.Mesh
  project: (p: THREE.Vector3, offset?: number) => THREE.Vector3
  projectZ: ProjectZ
  stats: ProjectorStats
}

const PROJECTION_FALLBACK_MM = 20.0
// Tolerancia barycentrica: dos triangulos que comparten arista deben cubrir el borde sin hueco
// aunque el redondeo los separe 1e-16. En la arista ambos dan la misma z.
const BARY_EPS = 1e-9

type HeightGrid = {
  originX: number
  originY: number
  invCell: number
  nx: number
  ny: number
  cellStart: Uint32Array
  cellTris: Uint32Array
  // por triangulo: ax, ay, e1x, e1y, e2x, e2y, 1/det, za, dzb, dzc
  tri: Float64Array
  triangles: number
}

function buildHeightGrid(work: MeshData): HeightGrid | null {
  const pos = work.positions
  const idx = work.indices
  const total = idx.length / 3
  const tri = new Float64Array(total * 10)
  let count = 0
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let extentSum = 0
  for (let t = 0; t < total; t++) {
    const ia = idx[t * 3] * 3
    const ib = idx[t * 3 + 1] * 3
    const ic = idx[t * 3 + 2] * 3
    const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2]
    const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2]
    const cx = pos[ic], cy = pos[ic + 1], cz = pos[ic + 2]
    const e1x = bx - ax, e1y = by - ay, e2x = cx - ax, e2y = cy - ay
    // (b-a) x (c-a) . z > 0: la cara mira hacia arriba (la unica que un rayo hacia -z toca con FrontSide).
    const det = e1x * e2y - e1y * e2x
    if (!(det > 1e-18)) continue
    const o = count * 10
    tri[o] = ax; tri[o + 1] = ay; tri[o + 2] = e1x; tri[o + 3] = e1y; tri[o + 4] = e2x; tri[o + 5] = e2y
    tri[o + 6] = 1 / det; tri[o + 7] = az; tri[o + 8] = bz - az; tri[o + 9] = cz - az
    const tMinX = Math.min(ax, bx, cx), tMaxX = Math.max(ax, bx, cx)
    const tMinY = Math.min(ay, by, cy), tMaxY = Math.max(ay, by, cy)
    if (tMinX < minX) minX = tMinX
    if (tMaxX > maxX) maxX = tMaxX
    if (tMinY < minY) minY = tMinY
    if (tMaxY > maxY) maxY = tMaxY
    extentSum += Math.max(tMaxX - tMinX, tMaxY - tMinY)
    count++
  }
  if (!count) return null
  // Celda ~ 2.5 veces el tamano medio de triangulo: pocos candidatos por celda y pocas celdas por triangulo.
  const mean = extentSum / count
  let cell = Math.max(0.05, mean * 2.5)
  const spanX = maxX - minX, spanY = maxY - minY
  while ((spanX / cell + 2) * (spanY / cell + 2) > 4_000_000) cell *= 1.5
  const invCell = 1 / cell
  const nx = Math.floor(spanX * invCell) + 3
  const ny = Math.floor(spanY * invCell) + 3
  const originX = minX - cell
  const originY = minY - cell
  const cellStart = new Uint32Array(nx * ny + 1)
  const range = (o: number): [number, number, number, number] => {
    const ax = tri[o], ay = tri[o + 1]
    const bx = ax + tri[o + 2], by = ay + tri[o + 3]
    const cx = ax + tri[o + 4], cy = ay + tri[o + 5]
    const lx = Math.min(ax, bx, cx), hx = Math.max(ax, bx, cx)
    const ly = Math.min(ay, by, cy), hy = Math.max(ay, by, cy)
    return [Math.floor((lx - originX) * invCell), Math.floor((hx - originX) * invCell), Math.floor((ly - originY) * invCell), Math.floor((hy - originY) * invCell)]
  }
  for (let t = 0; t < count; t++) {
    const [i0, i1, j0, j1] = range(t * 10)
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) cellStart[j * nx + i + 1]++
  }
  for (let c = 0; c < nx * ny; c++) cellStart[c + 1] += cellStart[c]
  const cellTris = new Uint32Array(cellStart[nx * ny])
  const fill = new Uint32Array(nx * ny)
  for (let t = 0; t < count; t++) {
    const [i0, i1, j0, j1] = range(t * 10)
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const c = j * nx + i
      cellTris[cellStart[c] + fill[c]++] = t
    }
  }
  return { originX, originY, invCell, nx, ny, cellStart, cellTris, tri, triangles: count }
}

/** Altura maxima de las caras que miran hacia arriba en (x, y); null si ninguna cubre ese punto. */
function gridHeight(grid: HeightGrid, x: number, y: number): number | null {
  const i = Math.floor((x - grid.originX) * grid.invCell)
  const j = Math.floor((y - grid.originY) * grid.invCell)
  if (i < 0 || j < 0 || i >= grid.nx || j >= grid.ny) return null
  const c = j * grid.nx + i
  const end = grid.cellStart[c + 1]
  const tri = grid.tri
  let best = -Infinity
  for (let k = grid.cellStart[c]; k < end; k++) {
    const o = grid.cellTris[k] * 10
    const dx = x - tri[o], dy = y - tri[o + 1]
    const inv = tri[o + 6]
    const u = (dx * tri[o + 5] - dy * tri[o + 4]) * inv
    if (u < -BARY_EPS) continue
    const v = (tri[o + 2] * dy - tri[o + 3] * dx) * inv
    if (v < -BARY_EPS || u + v > 1 + BARY_EPS) continue
    const z = tri[o + 7] + u * tri[o + 8] + v * tri[o + 9]
    if (z > best) best = z
  }
  return best === -Infinity ? null : best
}

function geometryFromWork(mesh: MeshData): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3))
  geo.setIndex(new THREE.BufferAttribute(mesh.indices, 1))
  geo.computeVertexNormals()
  geo.computeBoundingBox()
  return geo
}

export function createWorkProjector(work: MeshData, modo: 'rejilla' | 'referencia' = 'rejilla'): WorkProjector {
  const stats: ProjectorStats = { mode: modo, zCalls: 0, zRayMisses: 0, zMs: 0, zFallbackMs: 0, normalCalls: 0, normalMs: 0, gridCells: 0, gridTriangles: 0, gridBuildMs: 0, bvhBuildMs: 0 }
  // BVH, geometria y normales de vertice solo cuando alguien las pide (la placa con rejilla casi no las usa).
  let built: { geometry: THREE.BufferGeometry; mesh: THREE.Mesh; box: THREE.Box3 } | null = null
  const ensure = () => {
    if (built) return built
    const t0 = performance.now()
    const geometry = geometryFromWork(work)
    ;(geometry as any).computeBoundsTree({ targetLeafSize: 10 })
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())
    mesh.updateMatrixWorld(true)
    built = { geometry, mesh, box: geometry.boundingBox! }
    stats.bvhBuildMs += performance.now() - t0
    return built
  }
  // Bounds baratos para no forzar el BVH.
  const bounds = (() => {
    let minZ = Infinity, maxZ = -Infinity
    for (let i = 2; i < work.positions.length; i += 3) {
      const z = work.positions[i]
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
    }
    return { minZ, maxZ }
  })()
  const hasPoints = work.positions.length >= 3 && Number.isFinite(bounds.minZ)
  const midZ = (bounds.minZ + bounds.maxZ) * 0.5
  const project = (point: THREE.Vector3, offset = 0): THREE.Vector3 => projectSurfacePoint(ensure().mesh, point.clone(), offset, [])
  const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, 0, -1), 0, 1)
  ray.firstHitOnly = true
  const probe = new THREE.Vector3()
  const target: { point?: THREE.Vector3; distance?: number; faceIndex?: number } = {}

  let grid: HeightGrid | null | undefined
  const heightOnGrid = (x: number, y: number): number | null => {
    if (grid === undefined) {
      const t0 = performance.now()
      grid = buildHeightGrid(work)
      stats.gridBuildMs = performance.now() - t0
      if (grid) { stats.gridCells = grid.nx * grid.ny; stats.gridTriangles = grid.triangles }
    }
    return grid ? gridHeight(grid, x, y) : null
  }

  // Cota de Lipschitz: el ultimo punto cercano acota el siguiente (misma altura de sonda).
  let prevX = NaN
  let prevY = NaN
  let prevDistance = Infinity
  const fallbackProjectZ = (x: number, y: number): number | null => {
    if (!hasPoints) return null
    const tree = (ensure().geometry as any).boundsTree
    if (!tree?.closestPointToPoint) return null
    probe.set(x, y, midZ)
    let hit: { point?: THREE.Vector3; distance?: number } | null = null
    if (Number.isFinite(prevDistance)) {
      const bound = prevDistance + Math.hypot(x - prevX, y - prevY) + 1e-6
      hit = tree.closestPointToPoint(probe, target, 0, bound)
    }
    if (!hit) hit = tree.closestPointToPoint(probe, target)
    if (!hit?.point) return null
    prevX = x
    prevY = y
    prevDistance = hit.distance as number
    const lateral = Math.hypot(hit.point.x - x, hit.point.y - y)
    return lateral <= PROJECTION_FALLBACK_MM ? hit.point.z : null
  }
  const projectZ = ((x: number, y: number): number => {
    if (!hasPoints) throw new Error('Trabajo no tiene bounds para proyectar piezas.')
    const t = performance.now()
    stats.zCalls++
    let z: number | null
    if (modo === 'referencia') {
      const { mesh, box } = ensure()
      ray.ray.origin.set(x, y, box.max.z + 1)
      ray.far = box.max.z - box.min.z + 2
      const hit = ray.intersectObject(mesh, false)[0]
      z = hit ? hit.point.z : null
    } else {
      z = heightOnGrid(x, y)
    }
    if (z === null) {
      stats.zRayMisses++
      const t1 = performance.now()
      z = modo === 'referencia' ? referenceFallback(x, y) : fallbackProjectZ(x, y)
      stats.zFallbackMs += performance.now() - t1
      if (z === null) throw new Error('El contorno sale de Trabajo.')
    }
    stats.zMs += performance.now() - t
    return z
  }) as ProjectZ
  const referenceFallback = (x: number, y: number): number | null => {
    const { geometry, box } = ensure()
    const tree = (geometry as any).boundsTree
    if (!tree?.closestPointToPoint) return null
    const hit = tree.closestPointToPoint(new THREE.Vector3(x, y, (box.min.z + box.max.z) * 0.5), {})
    if (!hit?.point) return null
    const lateral = Math.hypot(hit.point.x - x, hit.point.y - y)
    return lateral <= PROJECTION_FALLBACK_MM ? hit.point.z : null
  }
  projectZ.normal = (x: number, y: number): THREE.Vector3 => {
    const t = performance.now()
    stats.normalCalls++
    try {
      const { geometry, mesh, box } = ensure()
      ray.ray.origin.set(x, y, box.max.z + 1)
      ray.far = box.max.z - box.min.z + 2
      const hit = ray.intersectObject(mesh, false)[0]
      if (!hit) {
        const support = project(new THREE.Vector3(x, y, (box.min.z + box.max.z) * 0.5))
        if (Math.hypot(support.x - x, support.y - y) > PROJECTION_FALLBACK_MM) return new THREE.Vector3(0, 0, 1)
        return smoothNormal(mesh, support, ((geometry as any).boundsTree.closestPointToPoint(support, {})?.faceIndex) ?? 0)
      }
      return hit.face?.normal?.clone().normalize() ?? new THREE.Vector3(0, 0, 1)
    } finally {
      stats.normalMs += performance.now() - t
    }
  }
  return { project, projectZ, stats, surfaceMesh: () => ensure().mesh }
}

// ---------------------------------------------------------------------------------------------
// Prediccion barata de "el palatino adaptado va a fallar".
//
// `palatalGeometry` primero intenta una malla adaptada al soporte (`refinePalatalSurface`) y, si el
// soporte tiene un salto (`demasiada subdivisión`, `cambia de superficie`, `cruza un salto`), el
// worker reintenta SIN adaptar. Cuando el contorno sale de Trabajo el soporte es el punto mas
// cercano 3D (pared lateral): hay un acantilado entre la cara superior y la pared, el refinado
// nunca converge y se gastan 1.9 millones de proyecciones (>100 s) para terminar en la misma placa
// plana. Con los puntos base ya proyectados (2-3 mil, unos ms) se ve el acantilado: una arista
// de la malla base con un extremo fuera de Trabajo y un salto de altura enorme.
// Solo se dispara con soporte FUERA de Trabajo; sobre la cara superior (donde las pendientes son
// legitimas) nunca. Si no dispara, se ejecuta el intento adaptado completo como siempre.
export const SUPPORT_CLIFF_MM = 1.0

export type SupportCliff = { baseVertices: number; outsideVertices: number; edges: number; cliffEdges: number; maxJumpMm: number; predictedFailure: boolean }

export function inspectPalatalSupport(
  component: Record<string, any>,
  projectZ: ProjectZ,
  stats: ProjectorStats,
  buildFlat: (component: Record<string, any>, recorder: ProjectZ) => THREE.BufferGeometry,
): { flat: THREE.BufferGeometry; report: SupportCliff } {
  const zs: number[] = []
  const outside: boolean[] = []
  const recorder = ((x: number, y: number): number => {
    const before = stats.zRayMisses
    const z = projectZ(x, y)
    zs.push(z)
    outside.push(stats.zRayMisses !== before)
    return z
  }) as ProjectZ
  if (projectZ.normal) recorder.normal = projectZ.normal
  const flat = buildFlat({ ...component, adaptSurface: false }, recorder)
  const n = Math.min((flat.userData?.palatal?.baseVertices as number | undefined) ?? zs.length, zs.length)
  const index = flat.getIndex()
  let edges = 0
  let cliffEdges = 0
  let maxJump = 0
  if (index) {
    const ids = index.array
    for (let t = 0; t + 2 < ids.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const a = ids[t + k], b = ids[t + (k + 1) % 3]
        if (a >= n || b >= n || a === b) continue
        edges++
        if (!outside[a] && !outside[b]) continue
        const jump = Math.abs(zs[a] - zs[b])
        if (jump > maxJump) maxJump = jump
        if (jump > SUPPORT_CLIFF_MM) cliffEdges++
      }
    }
  }
  const outsideVertices = outside.slice(0, n).filter(Boolean).length
  return { flat, report: { baseVertices: n, outsideVertices, edges, cliffEdges, maxJumpMm: Math.round(maxJump * 1000) / 1000, predictedFailure: cliffEdges > 0 } }
}

export type PalatalNote = { support?: SupportCliff; adaptSurface?: string; surfaceFrame?: Record<string, unknown> }

/** Shared surface frame for both browser preview and native generation. */
export function buildPalatalPlate(component: Record<string, any>, projector: WorkProjector, note: PalatalNote = {}, sourceMesh: THREE.Mesh | null = null): THREE.BufferGeometry {
  // The browser and worker must use the same support sheet and frame. Never
  // flatten a failed adaptation into an unrelated vertical roof projection.
  const geometry = buildPalatalInSurfaceFrame(component, projector.surfaceMesh(), palatalGeometry, sourceMesh)
  note.adaptSurface = 'marco de superficie compartido'
  note.surfaceFrame = geometry.userData.palatal?.frame
  return geometry
}
