// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { getManifold, fromManifoldIndexed } from '../../../core/src/geometry/manifold'
import { analyzeTopology, type MeshData } from './orientacion-topologica'
import { validateIntersections } from './geometry-validator'
import { edgeLengthStats } from './remallado'
import { meshTopology } from './cera'
import { firstCoincidentVertices } from './topologia-rapida'
import { preserveWorkContainment } from './work-containment'

export type VolumetricRemeshOptions = {
  voxelMm?: number
  maxCells?: number
  maxTriangles?: number
  timeBudgetMs?: number
  /** Explicit Work-only preservation; other remesh/finalization paths stay unchanged. */
  containmentOperand?: number
  /** Surface reference only; may be open and never becomes a volume operand. */
  containmentSource?: MeshData
}
type Vec3 = [number, number, number]

const projectionBits = new DataView(new ArrayBuffer(8))
/** All finite doubles are integers after scaling by 2^1074. Only uncertain
 * determinants take this exact path; no geometric epsilon changes ownership. */
function projectionInteger(value: number): bigint {
  projectionBits.setFloat64(0, value)
  const hi = projectionBits.getUint32(0), lo = projectionBits.getUint32(4), exponent = (hi >>> 20) & 2047
  const fraction = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo)
  const magnitude = exponent ? (fraction | (1n << 52n)) << BigInt(exponent - 1) : fraction
  return hi >>> 31 ? -magnitude : magnitude
}
function projectionSide(ax: number, ay: number, bx: number, by: number, x: number, y: number): number {
  const left = (bx - ax) * (y - ay), right = (by - ay) * (x - ax), cross = left - right
  if (Math.abs(cross) > 16 * Number.EPSILON * (Math.abs(left) + Math.abs(right))) return Math.sign(cross)
  // Products that are both exactly zero have no cancellation or underflow here:
  // the mesh coordinates are Float32 and supported voxel sizes are macroscopic.
  if (left === 0 && right === 0) return 0
  const iax = projectionInteger(ax), iay = projectionInteger(ay)
  const determinant = (projectionInteger(bx) - iax) * (projectionInteger(y) - iay) -
    (projectionInteger(by) - iay) * (projectionInteger(x) - iax)
  return determinant > 0n ? 1 : determinant < 0n ? -1 : 0
}

/** Intersect a vertical column using projected, half-open triangle ownership.
 * Generic ray/triangle tests can miss BOTH faces along a shared edge through
 * rounding. Query their AABBs instead, then use the same exact boundary rule for
 * every candidate. Adjacent faces own that edge once, without shifting samples. */
function projectedColumnHit(mesh: MeshData, face: number, x: number, y: number): { z: number; delta: number } | undefined {
  const p = mesh.positions, ix = mesh.indices
  const a = ix[face * 3] * 3
  let b = ix[face * 3 + 1] * 3, c = ix[face * 3 + 2] * 3
  const orientation = projectionSide(p[a], p[a + 1], p[b], p[b + 1], p[c], p[c + 1])
  if (orientation === 0) return undefined
  if (orientation < 0) { const swap = b; b = c; c = swap }
  const edge = (u: number, v: number): number | undefined => {
    const dx = p[v] - p[u], dy = p[v + 1] - p[u + 1]
    const side = projectionSide(p[u], p[u + 1], p[v], p[v + 1], x, y)
    if (side < 0 || side === 0 && !(dy > 0 || dy === 0 && dx < 0)) return undefined
    return side === 0 ? 0 : Math.abs(dx * (y - p[u + 1]) - dy * (x - p[u]))
  }
  const wc = edge(a, b); if (wc === undefined) return undefined
  const wa = edge(b, c); if (wa === undefined) return undefined
  const wb = edge(c, a); if (wb === undefined) return undefined
  const total = wa + wb + wc
  const z = p[a + 2] + (wb * (p[b + 2] - p[a + 2]) + wc * (p[c + 2] - p[a + 2])) / total
  if (!Number.isFinite(z) || !(total > 0)) throw new Error('No se pudo calcular una intersección proyectada del remallado volumétrico.')
  return { z, delta: -orientation }
}

/** Numerical repair of a NEW Float32 reconstruction only. Preserve every face
 * and index; separate coincident vertex fans by at most 0.1 micrometre. Each
 * contact has two normal-direction proposals, checked against its complete
 * spatial neighborhood with the unchanged geometry validator. These local
 * checks are never a certificate: the caller must still obtain a fresh FULL. */
export function repairVolumetricFanContacts(input: MeshData, checkBudget: () => void = () => {}) {
  const started = performance.now(), maxDisplacementMm = .0001, proposedDisplacementMm = .00005
  const maxContacts = 128, maxNeighborhoodFaces = 20_000
  const firstAtPosition = firstCoincidentVertices(input.positions), groups = new Map<number, number[]>()
  const original = input.positions, ix = input.indices
  for (let vertex = 0; vertex < firstAtPosition.length; vertex++) {
    const first = firstAtPosition[vertex]
    if (first === vertex) continue
    if (!groups.has(first)) groups.set(first, [first])
    groups.get(first)!.push(vertex)
    if (groups.size > maxContacts || groups.get(first)!.length > 8) throw new Error('El remallado excede el límite de contactos numéricos reparables.')
  }
  const choices: Array<{ vertices: number[]; direction: number; affectedFaces: number; neighborhoodFaces: number;
    shifts: Array<{ vertex: number; before: number[]; after: number[]; displacementMm: number }> }> = []
  let candidateValidations = 0, measuredMaxDisplacementMm = 0
  const metrics = () => ({ method: 'bounded-coincident-fan-separation' as const, contacts: groups.size,
    maxContacts, maxDisplacementMm, proposedDisplacementMm, measuredMaxDisplacementMm,
    candidateValidations, choices, elapsedMs: performance.now() - started })
  if (!groups.size) return { mesh: input, metrics: metrics() }
  const mesh = { positions: input.positions.slice(), indices: input.indices }, p = mesh.positions
  const incidences = new Map<number, number[]>(), normals = new Map<number, Vec3>()
  for (const group of groups.values()) for (const vertex of group) { incidences.set(vertex, []); normals.set(vertex, [0, 0, 0]) }
  const normal = (face: number): Vec3 => {
    const a = ix[face * 3] * 3, b = ix[face * 3 + 1] * 3, c = ix[face * 3 + 2] * 3
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
  }
  for (let face = 0; face < ix.length / 3; face++) {
    const vertices = [ix[face * 3], ix[face * 3 + 1], ix[face * 3 + 2]]
    if (!vertices.some(vertex => incidences.has(vertex))) continue
    const n = normal(face)
    for (const vertex of vertices) {
      const list = incidences.get(vertex), sum = normals.get(vertex)
      if (list && sum) { list.push(face); for (let axis = 0; axis < 3; axis++) sum[axis] += n[axis] }
    }
  }
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(original, 3))
  geometry.setIndex(new THREE.BufferAttribute(ix, 1))
  try {
    const bvh = new MeshBVH(geometry, { indirect: true }), point = new THREE.Vector3()
    for (const group of groups.values()) {
      checkBudget()
      const affected = new Set(group.flatMap(vertex => incidences.get(vertex)!)), bounds = new THREE.Box3()
      const beforeNormals = new Map<number, Vec3>()
      for (const face of affected) {
        beforeNormals.set(face, normal(face))
        for (let corner = 0; corner < 3; corner++) bounds.expandByPoint(point.fromArray(p, ix[face * 3 + corner] * 3))
      }
      // The global BVH is immutable. Cover both candidate motion and every
      // previously accepted neighbor displacement without rebuilding it.
      bounds.expandByScalar(2 * maxDisplacementMm + 1e-6)
      const neighbors = new Set(affected)
      bvh.shapecast({ intersectsBounds: box => box.intersectsBox(bounds), intersectsTriangle: (_triangle, face) => {
        neighbors.add(face); return neighbors.size > maxNeighborhoodFaces
      } })
      if (neighbors.size > maxNeighborhoodFaces) throw new Error('La vecindad del contacto excede el presupuesto de reparación numérica.')
      const vertexMap = new Map<number, number>(), coordinates: number[] = [], faces: number[] = [], affectedLocal: number[] = []
      for (const face of neighbors) {
        if (affected.has(face)) affectedLocal.push(faces.length / 3)
        for (let corner = 0; corner < 3; corner++) {
          const vertex = ix[face * 3 + corner]
          if (!vertexMap.has(vertex)) { vertexMap.set(vertex, coordinates.length / 3); coordinates.push(p[vertex * 3], p[vertex * 3 + 1], p[vertex * 3 + 2]) }
          faces.push(vertexMap.get(vertex)!)
        }
      }
      const local = { positions: new Float32Array(coordinates), indices: new Uint32Array(faces) }
      const before = group.map(vertex => Array.from(p.subarray(vertex * 3, vertex * 3 + 3)))
      let accepted = false
      for (const direction of [1, -1]) {
        let admissible = true, candidateMax = 0
        const shifts = group.map((vertex, i) => {
          const n = normals.get(vertex)!, length = Math.hypot(...n)
          if (!(length > 1e-15)) admissible = false
          for (let axis = 0; axis < 3; axis++) p[vertex * 3 + axis] = before[i][axis] + direction * proposedDisplacementMm * n[axis] / length
          const after = Array.from(p.subarray(vertex * 3, vertex * 3 + 3))
          local.positions.set(after, vertexMap.get(vertex)! * 3)
          const displacementMm = Math.hypot(...after.map((value, axis) => value - before[i][axis]))
          if (!Number.isFinite(displacementMm) || displacementMm > maxDisplacementMm) admissible = false
          candidateMax = Math.max(candidateMax, displacementMm)
          return { vertex, before: before[i], after, displacementMm }
        })
        for (const [face, oldNormal] of beforeNormals) {
          const n = normal(face)
          if (n[0] * oldNormal[0] + n[1] * oldNormal[1] + n[2] * oldNormal[2] <= 0) admissible = false
        }
        if (!admissible) continue
        candidateValidations++
        const report = validateIntersections(local, { affectedFaces: new Uint32Array(affectedLocal), maxPairs: 1 })
        if (!report.complete || report.pairs || report.degenerateTriangles || report.invalidTriangles) continue
        measuredMaxDisplacementMm = Math.max(measuredMaxDisplacementMm, candidateMax)
        choices.push({ vertices: group, direction, affectedFaces: affected.size, neighborhoodFaces: neighbors.size, shifts })
        accepted = true; break
      }
      if (!accepted) throw Object.assign(new Error('El contacto del volumen no admite separación numérica acotada.'), { contactVertices: group, fanRepair: metrics() })
    }
  } finally { geometry.dispose() }
  return { mesh, metrics: metrics() }
}

/** Real volume reconstruction of intersecting, closed, consistently oriented
 * operands. No Boolean, welding, smoothing or subdivision of input faces runs
 * first. Each operand is sampled using positive oriented winding; occupancy is
 * ORed between operands (so another operand may fill an existing cavity).
 * Enclosed sampled air is filled to produce a solid exterior; this operation is
 * deliberately unsuitable for retaining hollow interior cavities. Concavities
 * connected to exterior air remain open at the sampled voxel resolution.
 * Input folds/intersections are allowed. Sampling may remove details below the
 * requested voxel size; this is not an exact surface-preserving operation.
 */
export async function remeshVolumetricUnion(operands: readonly MeshData[], options: VolumetricRemeshOptions = {}) {
  const started = performance.now(), voxelMm = options.voxelMm ?? .3
  const maxCells = options.maxCells ?? 16_000_000, maxTriangles = options.maxTriangles ?? 2_000_000
  const timeBudgetMs = options.timeBudgetMs ?? 120_000
  if (!operands.length || !Number.isFinite(voxelMm) || voxelMm <= 0 ||
      !Number.isSafeInteger(maxCells) || maxCells < 125 || !Number.isSafeInteger(maxTriangles) || maxTriangles < 4 ||
      !Number.isFinite(timeBudgetMs) || timeBudgetMs < 0) throw new Error('Remallado volumétrico: parámetros inválidos.')
  if (options.containmentOperand !== undefined && (!Number.isInteger(options.containmentOperand) || options.containmentOperand < 0 || options.containmentOperand >= operands.length)) {
    throw new Error('Remallado volumétrico: operando de contención inválido.')
  }
  if (options.containmentOperand !== undefined && options.containmentSource !== undefined) {
    throw new Error('Remallado volumétrico: elige una sola referencia de contención.')
  }
  const containmentSource = options.containmentSource ?? (options.containmentOperand === undefined ? undefined : operands[options.containmentOperand])
  const checkTime = (stage: string) => {
    if (performance.now() - started >= timeBudgetMs) throw Object.assign(
      new Error('El remallado volumétrico agotó su tiempo; no se aumentó el tamaño de voxel.'), { stage, voxelMm })
  }
  const boundsMin: Vec3 = [Infinity, Infinity, Infinity], boundsMax: Vec3 = [-Infinity, -Infinity, -Infinity]
  let trianglesIn = 0, verticesIn = 0
  for (const mesh of operands) {
    if (!(mesh.positions instanceof Float32Array) || !(mesh.indices instanceof Uint32Array) ||
        !mesh.indices.length || !mesh.positions.length || mesh.indices.length % 3 || mesh.positions.length % 3) {
      throw new Error('Remallado volumétrico: buffers de entrada inválidos.')
    }
    trianglesIn += mesh.indices.length / 3; verticesIn += mesh.positions.length / 3
    if (trianglesIn > 4_000_000) throw new Error('El remallado volumétrico excede el presupuesto de caras de entrada.')
    for (let i = 0; i < mesh.positions.length; i++) {
      const value = mesh.positions[i], axis = i % 3
      if (!Number.isFinite(value)) throw new Error('Remallado volumétrico: coordenada no finita.')
      boundsMin[axis] = Math.min(boundsMin[axis], value); boundsMax[axis] = Math.max(boundsMax[axis], value)
    }
  }
  // An external surface is not sampled as a volume, but still needs bounded,
  // finite indexed input before any grid/BVH allocation. Open scans are allowed.
  if (options.containmentSource !== undefined) {
    const source = options.containmentSource
    checkTime('containment-source')
    if (!(source.positions instanceof Float32Array) || !(source.indices instanceof Uint32Array) ||
        !source.positions.length || !source.indices.length || source.positions.length % 3 || source.indices.length % 3) {
      throw new Error('Remallado volumétrico: buffers de referencia de contención inválidos.')
    }
    const vertices = source.positions.length / 3
    if (trianglesIn + source.indices.length / 3 > 4_000_000 || vertices > 12_000_000) {
      throw new Error('El remallado volumétrico excede el presupuesto de la referencia de contención.')
    }
    for (let i = 0; i < source.positions.length; i++) {
      if ((i & 16383) === 0) checkTime('containment-source')
      if (!Number.isFinite(source.positions[i])) throw new Error('Remallado volumétrico: coordenada de contención no finita.')
    }
    for (let i = 0; i < source.indices.length; i += 3) {
      if (i % 49152 === 0) checkTime('containment-source')
      const a = source.indices[i], b = source.indices[i + 1], c = source.indices[i + 2]
      if (a >= vertices || b >= vertices || c >= vertices) throw new Error('Remallado volumétrico: índice de contención inválido.')
      const p = source.positions, ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2]
      const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2]
      if (uy * vz - uz * vy === 0 && uz * vx - ux * vz === 0 && ux * vy - uy * vx === 0) {
        throw new Error('Remallado volumétrico: cara de contención degenerada.')
      }
    }
  }
  const min = boundsMin.map(value => value - 2 * voxelMm) as Vec3
  const size = boundsMax.map((value, axis) => Math.ceil((value - min[axis]) / voxelMm) + 3) as Vec3
  const [nx, ny, nz] = size, cells = nx * ny * nz
  if (!Number.isSafeInteger(cells) || cells > maxCells) throw Object.assign(
    new Error('El remallado volumétrico excede el presupuesto de celdas; se conserva el voxel solicitado.'),
    { voxelMm, cells, maxCells, grid: size })
  // Bound every scalar-grid allocation, including the worst-case frontier list.
  // Input geometry / native reconstruction have separate face-count budgets.
  const operandBitsetBytes = Math.ceil(cells / 8), gridStorageBudgetBytes = 192 * 1024 * 1024
  const estimatedGridStorageBytes = cells * 9 + operandBitsetBytes * operands.length
  if (estimatedGridStorageBytes > gridStorageBudgetBytes) throw Object.assign(
    new Error('El remallado volumétrico excede el presupuesto de memoria del campo; se conserva el voxel solicitado.'),
    { estimatedGridStorageBytes, gridStorageBudgetBytes, voxelMm })
  const max = min.map((value, axis) => value + (size[axis] - 1) * voxelMm) as Vec3
  // The sampled trilinear field has creases at integer grid planes. BCC uses
  // integer and half-integer planes; aligning them creates systematic tiny
  // sheets/contact fans at those creases. Keep the SAME field and spacing,
  // but sample it at a fixed quarter-cell phase. Two padding cells already
  // surround the operands, so both reconstruction bounds remain exterior.
  const reconstructionGridPhaseMm = voxelMm / 4
  const reconstructionBounds = {
    min: min.map(value => value + reconstructionGridPhaseMm) as Vec3,
    max: max.map(value => value + reconstructionGridPhaseMm) as Vec3,
  }
  // Z-contiguous storage makes each filled interval a single typed-array fill.
  let occupancy = new Int8Array(cells).fill(-1)
  const operandInside: Uint8Array[] = []
  const occupancyBytes = occupancy.byteLength, strideX = nz, strideY = nx * nz
  let rayColumns = 0, rayHits = 0, negativeWindingIntervals = 0, occupiedNodes = 0
  const timingsMs: Record<string, number> = {}, samplingStarted = performance.now()
  for (let operand = 0; operand < operands.length; operand++) {
    checkTime('input-topology')
    const mesh = operands[operand], topology = analyzeTopology(mesh)
    // Closed indexed topology is required to define volume; FULL is deliberately
    // NOT used here because crossed operands/folded scans are the input contract.
    if (!topology.closed || topology.invalidFaces || topology.invalidVertices || topology.nonManifoldEdges ||
        topology.nonManifoldVertices || topology.inconsistentEdges || topology.looseVertices || topology.branchedVertices) {
      throw Object.assign(new Error('El remallado volumétrico necesita entradas cerradas y orientadas; los cruces geométricos sí están permitidos.'), { operand, topology })
    }
    const inside = new Uint8Array(operandBitsetBytes)
    operandInside.push(inside)
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3))
    geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1))
    try {
      const bvh = new MeshBVH(geometry, { indirect: true })
      for (let y = 1; y < ny - 1; y++) {
        checkTime('volume-sampling')
        const py = min[1] + y * voxelMm
        for (let x = 1; x < nx - 1; x++) {
          const px = min[0] + x * voxelMm
          rayColumns++
          const hits: Array<{ z: number; delta: number }> = []
          bvh.shapecast({
            intersectsBounds: box => px >= box.min.x && px <= box.max.x && py >= box.min.y && py <= box.max.y,
            intersectsTriangle: (_triangle, face) => {
              const hit = projectedColumnHit(mesh, face, px, py)
              if (hit) hits.push(hit)
              return false
            },
          })
          hits.sort((a, b) => a.z - b.z)
          rayHits += hits.length
          let winding = 0, intervalStart = min[2]
          const column = y * strideY + x * strideX
          for (const hit of hits) {
            const z = hit.z
            if (winding > 0 && z > intervalStart) {
              const first = Math.max(1, Math.ceil((intervalStart - min[2]) / voxelMm))
              const end = Math.min(nz - 1, Math.ceil((z - min[2]) / voxelMm))
              if (end > first) {
                occupancy.fill(1, column + first, column + end)
                for (let node = column + first; node < column + end; node++) inside[node >> 3] |= 1 << (node & 7)
              }
            } else if (winding < 0 && z > intervalStart) negativeWindingIntervals++
            winding += hit.delta
            intervalStart = z
          }
          if (winding !== 0) throw Object.assign(new Error('No se pudo certificar una columna de ocupación del remallado volumétrico.'), { operand, x, y, winding, hits: hits.length })
        }
      }
    } finally { geometry.dispose() }
  }
  timingsMs.sampling = performance.now() - samplingStarted
  // An exterior solid has no sealed internal air. Flood only face-connected air:
  // a diagonal/point contact does not provide an open passage through a voxel
  // face. Preserve the surrounding air and all concavities it reaches. Mark
  // derived filled nodes with 2 so original-operand distances cannot turn them
  // back into air in the signed union field below.
  const cavityStarted = performance.now()
  let cavityQueue = new Uint32Array(cells)
  const floodAir = (seed: number, marker: number): number => {
    let head = 0, tail = 1
    cavityQueue[0] = seed; occupancy[seed] = marker
    const visit = (node: number) => {
      if (occupancy[node] === -1) { occupancy[node] = marker; cavityQueue[tail++] = node }
    }
    while (head < tail) {
      if ((head & 131071) === 0) checkTime('enclosed-air')
      const node = cavityQueue[head++], y = Math.floor(node / strideY), rest = node - y * strideY
      const x = Math.floor(rest / strideX), z = rest - x * strideX
      if (z > 0) visit(node - 1)
      if (z + 1 < nz) visit(node + 1)
      if (x > 0) visit(node - strideX)
      if (x + 1 < nx) visit(node + strideX)
      if (y > 0) visit(node - strideY)
      if (y + 1 < ny) visit(node + strideY)
    }
    return tail
  }
  const exteriorAirNodes = floodAir(0, -2)
  let filledCavityCount = 0, filledCavityNodes = 0, largestCavityNodes = 0
  for (let node = 0; node < cells; node++) if (occupancy[node] === -1) {
    const count = floodAir(node, 2)
    filledCavityCount++; filledCavityNodes += count; largestCavityNodes = Math.max(largestCavityNodes, count)
  }
  cavityQueue = new Uint32Array(0)
  for (let node = 0; node < cells; node++) {
    if (occupancy[node] === -2) occupancy[node] = -1
    else if (occupancy[node] > 0) occupiedNodes++
  }
  timingsMs.enclosedAir = performance.now() - cavityStarted
  if (!occupiedNodes) throw new Error('Ningún volumen de entrada quedó representado al voxel solicitado; no se genera una malla vacía.')
  // Distances are needed at all eight corners of sign-changing grid cells;
  // using only six-neighbor boundary nodes distorts oblique planes because a
  // diagonal corner also participates in trilinear interpolation. The positive-inside
  // max of per-operand signed distances represents the union boundary, unlike
  // unsigned nearest distance, which can select an interior operand surface.
  // This is a truncated implicit union field, not an exact interior union SDF.
  const distanceStarted = performance.now()
  let fieldSamples = new Float32Array(cells)
  let frontier = new Uint32Array(cells), frontierNodes = 0, distanceQueries = 0
  const cellOffsets = [0, 1, strideX, strideX + 1, strideY, strideY + 1, strideY + strideX, strideY + strideX + 1]
  for (let y = 0; y < ny - 1; y++) for (let x = 0; x < nx - 1; x++) for (let z = 0; z < nz - 1; z++) {
    const node = y * strideY + x * strideX + z, sign = occupancy[node]
    if (cellOffsets.some(offset => (occupancy[node + offset] > 0) !== (sign > 0))) {
      for (const offset of cellOffsets) frontier[node + offset] = 1
    }
  }
  // Compact the temporary marker in place: every write is at or behind its read.
  for (let node = 0; node < cells; node++) if (frontier[node]) frontier[frontierNodes++] = node
  const normalizedDistanceCap = Math.sqrt(3)
  for (let node = 0; node < cells; node++) fieldSamples[node] = (occupancy[node] > 0 ? 1 : -1) * normalizedDistanceCap
  for (let i = 0; i < frontierNodes; i++) {
    const node = frontier[i]
    if (occupancy[node] !== 2) fieldSamples[node] = -normalizedDistanceCap
  }
  const point = new THREE.Vector3(), closest = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }
  const minimumNormalizedDistance = 1e-4
  for (let operand = 0; operand < operands.length; operand++) {
    checkTime('boundary-distance')
    const mesh = operands[operand], inside = operandInside[operand]
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3))
    geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1))
    try {
      const bvh = new MeshBVH(geometry, { indirect: true })
      for (let i = 0; i < frontierNodes; i++) {
        if ((i & 8191) === 0) checkTime('boundary-distance')
        const node = frontier[i]
        if (occupancy[node] === 2) continue
        const y = Math.floor(node / strideY), rest = node - y * strideY
        const x = Math.floor(rest / strideX), z = rest - x * strideX
        point.set(min[0] + x * voxelMm, min[1] + y * voxelMm, min[2] + z * voxelMm)
        const hit = bvh.closestPointToPoint(point, closest, 0, voxelMm * normalizedDistanceCap)
        distanceQueries++
        const magnitude = Math.max(minimumNormalizedDistance, Math.min(normalizedDistanceCap, (hit?.distance ?? voxelMm * normalizedDistanceCap) / voxelMm))
        const signed = (inside[node >> 3] & 1 << (node & 7)) ? magnitude : -magnitude
        fieldSamples[node] = Math.max(fieldSamples[node], signed)
      }
    } finally { geometry.dispose() }
    operandInside[operand] = new Uint8Array(0)
  }
  frontier = new Uint32Array(0)
  timingsMs.boundaryDistance = performance.now() - distanceStarted
  checkTime('level-set')
  const wasm = await getManifold()
  let fieldEvaluations = 0
  const field = (point: Vec3): number => {
    if ((++fieldEvaluations & 8191) === 0) checkTime('level-set')
    const gx = (point[0] - min[0]) / voxelMm, gy = (point[1] - min[1]) / voxelMm, gz = (point[2] - min[2]) / voxelMm
    if (gx < 0 || gy < 0 || gz < 0 || gx > nx - 1 || gy > ny - 1 || gz > nz - 1) return -1
    const x = Math.min(nx - 2, Math.floor(gx)), y = Math.min(ny - 2, Math.floor(gy)), z = Math.min(nz - 2, Math.floor(gz))
    const u = gx - x, v = gy - y, w = gz - z, a = y * strideY + x * strideX + z, b = a + strideY
    const lower = (fieldSamples[a] * (1 - w) + fieldSamples[a + 1] * w) * (1 - u) +
      (fieldSamples[a + strideX] * (1 - w) + fieldSamples[a + strideX + 1] * w) * u
    const upper = (fieldSamples[b] * (1 - w) + fieldSamples[b + 1] * w) * (1 - u) +
      (fieldSamples[b + strideX] * (1 - w) + fieldSamples[b + strideX + 1] * w) * u
    return lower * (1 - v) + upper * v
  }
  // Manifold 3.5.1: positive field values are INSIDE. Its BCC marching
  // tetrahedra sample only this array; there is no BVH query per callback.
  // A sampled trilinear field can have exactly-zero saddles where separate sheets
  // touch geometrically. Resolve those ties toward material before meshing.
  // This is a normalized field threshold, NOT a distance tolerance or
  // an exact displacement bound (gradients vanish at saddles).
  const isoLevel = -1 / 1024
  // Tiny marching-tetrahedra faces can collapse only when exported to Float32.
  // Clean the newly reconstructed volume, never either input, before rounding.
  // This is bounded numerical cleanup, not a larger voxel or validator tolerance.
  const numericalToleranceMm = Math.min(.00001, voxelMm / 30000)
  const maxRegularizationCellsPerPass = 128, regularizationBoundaryUlps = 2
  const localRegularization: Array<{ pass: number; contactPoints: Vec3[]; cells: Vec3[]; filledNodes: number;
    scalarOverrideNodes: number; scalarOverrideMinimumNormalized: number; scalarOverrideMinimumMm: number;
    filledNodeVolumeProxyMm3: number; influenceVolumeUpperBoundMm3: number }> = []
  const regularizeContacts = (mesh: MeshData, pass: number): boolean => {
    const firstAtPosition = firstCoincidentVertices(mesh.positions), selected = new Map<number, Vec3>(), contactPoints: Vec3[] = []
    for (let vertex = 0; vertex < firstAtPosition.length; vertex++) {
      if (firstAtPosition[vertex] === vertex) continue
      const p = mesh.positions, a = vertex * 3
      const point: Vec3 = [p[a], p[a + 1], p[a + 2]]
      const axes = point.map((value, axis) => {
        const coordinate = (value - min[axis]) / voxelMm, nearest = Math.round(coordinate), plane = min[axis] + nearest * voxelMm
        const roundingBound = regularizationBoundaryUlps * Math.max(1, Math.abs(value), Math.abs(plane)) * 2 ** -23
        return Math.abs(value - plane) <= roundingBound ? [nearest - 1, nearest] : [Math.floor(coordinate)]
      })
      for (const x of axes[0]) for (const y of axes[1]) for (const z of axes[2]) {
        const cell: Vec3 = [x, y, z]
        if (cell.some((value, axis) => value < 1 || value >= size[axis] - 2)) throw new Error('Un contacto numérico alcanzó el límite del campo volumétrico.')
        const key = y * strideY + x * strideX + z
        if (!selected.has(key)) { selected.set(key, cell); contactPoints.push(point) }
        if (selected.size > maxRegularizationCellsPerPass) throw new Error('El volumen excede el presupuesto de celdas de regularización localizada.')
      }
    }
    if (!selected.size) return false
    const topology = analyzeTopology(mesh)
    if (!topology.closed || topology.nonManifoldEdges || topology.nonManifoldVertices || topology.invalidFaces || topology.invalidVertices || topology.inconsistentEdges || topology.looseVertices) {
      throw Object.assign(new Error('La reconstrucción no admite regularización localizada de contactos.'), { topology })
    }
    let filledNodes = 0, scalarOverrideNodes = 0
    for (const key of selected.keys()) for (const dy of [0, strideY]) for (const dx of [0, strideX]) for (const dz of [0, 1]) {
      const node = key + dy + dx + dz
      if (occupancy[node] < 0) { occupancy[node] = 1; filledNodes++ }
      if (fieldSamples[node] < 1) { fieldSamples[node] = 1; scalarOverrideNodes++ }
    }
    if (!scalarOverrideNodes) return false
    occupiedNodes += filledNodes
    localRegularization.push({ pass, contactPoints, cells: [...selected.values()], filledNodes, scalarOverrideNodes,
      scalarOverrideMinimumNormalized: 1, scalarOverrideMinimumMm: voxelMm,
      filledNodeVolumeProxyMm3: filledNodes * voxelMm ** 3, influenceVolumeUpperBoundMm3: scalarOverrideNodes * 8 * voxelMm ** 3 })
    return true
  }
  let mesh: MeshData
  timingsMs.reconstruction = 0
  for (let pass = 0; pass <= 2; pass++) {
    checkTime('level-set')
    const reconstructionStarted = performance.now()
    const solid = wasm.Manifold.levelSet(field, reconstructionBounds, voxelMm, isoLevel, -1)
    let cleaned: typeof solid | undefined
    try {
      if (solid.status() !== 'NoError' || solid.isEmpty()) throw new Error('El remallado volumétrico no produjo un sólido válido.')
      cleaned = solid.simplify(numericalToleranceMm)
      if (cleaned.status() !== 'NoError' || cleaned.isEmpty()) throw new Error('No se pudo limpiar la precisión numérica del volumen remallado.')
      const triangles = cleaned.numTri()
      if (triangles > maxTriangles) throw Object.assign(new Error('El remallado volumétrico excede el presupuesto de caras; no se redujo su calidad.'), { triangles, maxTriangles, voxelMm })
      mesh = fromManifoldIndexed(cleaned)
    } finally { cleaned?.delete(); solid.delete() }
    timingsMs.reconstruction += performance.now() - reconstructionStarted
    // Exact coincident, distinct vertex fans are already a contact witness.
    // No repeated global FULL is needed to select their bounded field cells;
    // only the final geometry can earn a complete FULL certificate.
    if (pass === 2 || !regularizeContacts(mesh, pass + 1)) break
  }
  occupancy = new Int8Array(0)
  fieldSamples = new Float32Array(0)
  const fanRepair = repairVolumetricFanContacts(mesh, () => checkTime('fan-repair'))
  mesh = fanRepair.mesh
  timingsMs.fanRepair = fanRepair.metrics.elapsedMs
  const exterior = removeEnclosedNegativeShells(mesh)
  mesh = exterior.mesh
  timingsMs.exteriorShells = exterior.metrics.elapsedMs
  checkTime('final-validation')
  const validationStarted = performance.now(), topology = analyzeTopology(mesh)
  let geometryValidation = validateIntersections(mesh, { maxPairs: 1 })
  timingsMs.validation = performance.now() - validationStarted
  checkTime('final-validation')
  const healthy = topology.closed && !topology.nonManifoldEdges && !topology.nonManifoldVertices && !topology.inconsistentEdges &&
    !topology.invalidFaces && !topology.invalidVertices && !topology.looseVertices
  if (!healthy || !geometryValidation.valid || !geometryValidation.complete || geometryValidation.scope !== 'full') {
    throw Object.assign(new Error('El remallado volumétrico no pasó la validación geométrica final.'), { geometryValidation, topology, fanRepair: fanRepair.metrics })
  }
  let workContainment: ReturnType<typeof preserveWorkContainment>['metrics'] | undefined
  if (containmentSource !== undefined) {
    const contained = preserveWorkContainment(mesh, containmentSource, voxelMm, () => checkTime('work-containment'))
    mesh = contained.mesh; geometryValidation = contained.geometryValidation; workContainment = contained.metrics
    timingsMs.workContainment = contained.metrics.elapsedMs
  }
  const measured = meshTopology(mesh), edges = edgeLengthStats(mesh)
  checkTime('final-metrics')
  const memory = typeof process !== 'undefined' && typeof process.memoryUsage === 'function' ? process.memoryUsage() : undefined
  return {
    mesh, voxelMm, remeshed: true as const, warnings: [] as string[],
    metrics: { remesh: {
      method: 'voxel-union' as const, operation: 'oriented-occupancy-union' as const,
      requestedEdgeMm: voxelMm, appliedVoxelMm: voxelMm, qualityAchieved: true,
      qualityCriterion: 'requested-voxel-spacing-and-full-validation' as const,
      surfacePreserved: false, inputSelfIntersectionsAllowed: true, inputBooleanPerformed: false,
      trianglesIn, verticesIn, trianglesOut: mesh.indices.length / 3, verticesOut: mesh.positions.length / 3,
      operands: operands.length, grid: size, gridNodes: cells, occupancyBytes, occupiedNodes,
      fieldSamplingOrigin: min, reconstructionGridPhaseMm, reconstructionBounds,
      enclosedAir: { connectivity: 6, exteriorAirNodes, filledCavityCount, filledCavityNodes, largestCavityNodes,
        filledNodeVolumeProxyMm3: filledCavityNodes * voxelMm ** 3 },
      fieldKind: 'max-per-operand-signed-distance-at-union-frontier' as const,
      fieldNormalizationMm: voxelMm, minimumNormalizedDistance, normalizedDistanceCap, frontierNodes, distanceQueries,
      operandBitsetBytes: operandBitsetBytes * operands.length, estimatedGridStorageBytes, gridStorageBudgetBytes,
      rayColumns, rayHits, fieldEvaluations, negativeWindingIntervals, isoLevel,
      columnSampling: 'projected-half-open-exact-boundary' as const,
      numericalCleanup: { method: 'manifold-simplify-new-volume' as const, toleranceMm: numericalToleranceMm },
      localRegularization, maxRegularizationCellsPerPass, regularizationBoundaryUlps,
      fanRepair: fanRepair.metrics, exteriorShells: exterior.metrics, workContainment,
      closed: true, connectedComponents: measured.connectedComponents, volumeAfter: measured.volume,
      bounds: measured.bounds, edges, geometryValidation, timingsMs, elapsedMs: performance.now() - started,
      heapMb: memory ? memory.heapUsed / 1048576 : undefined, rssMb: memory ? memory.rss / 1048576 : undefined,
    } },
  }
}

export type VolumetricRemeshResult = Awaited<ReturnType<typeof remeshVolumetricUnion>>

type Component = { id: number; faces: number; first: number; volume: number; origin: THREE.Vector3; box: THREE.Box3 }

/** Only for a newly reconstructed, closed indexed volume whose requested output
 * is its solid exterior. Never apply to Original or a cavity-preserving design.
 * This is NOT a FULL certificate: the caller must validate the final result.
 * No input vertex, index, winding or positive component is modified. */
export function removeEnclosedNegativeShells(mesh: MeshData) {
  const started = performance.now(), p = mesh.positions, ix = mesh.indices
  const vertexCount = p.length / 3, faceCount = ix.length / 3
  if (!Number.isInteger(vertexCount) || !Number.isInteger(faceCount) || !faceCount) throw new Error('Exterior: buffers inválidos.')
  const parent = Uint32Array.from({ length: vertexCount }, (_, i) => i), ranks = new Uint8Array(vertexCount)
  const find = (v: number): number => { while (parent[v] !== v) { parent[v] = parent[parent[v]]; v = parent[v] } return v }
  const unite = (a: number, b: number): void => {
    a = find(a); b = find(b); if (a === b) return
    if (ranks[a] < ranks[b]) parent[a] = b
    else { parent[b] = a; if (ranks[a] === ranks[b]) ranks[a]++ }
  }
  for (const value of p) if (!Number.isFinite(value)) throw new Error('Exterior: coordenada no finita.')
  for (let i = 0; i < ix.length; i += 3) {
    if (ix[i] >= vertexCount || ix[i + 1] >= vertexCount || ix[i + 2] >= vertexCount) throw new Error('Exterior: índice inválido.')
    unite(ix[i], ix[i + 1]); unite(ix[i], ix[i + 2])
  }
  const components = new Map<number, Component>(), byId: Component[] = [], faceComponent = new Uint32Array(faceCount)
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), cross = new THREE.Vector3()
  for (let face = 0; face < faceCount; face++) {
    const root = find(ix[face * 3]); let component = components.get(root)
    if (!component) {
      component = { id: byId.length, faces: 0, first: face, volume: 0, origin: new THREE.Vector3().fromArray(p, ix[face * 3] * 3), box: new THREE.Box3() }
      components.set(root, component); byId.push(component)
    }
    faceComponent[face] = component.id; component.faces++
    a.fromArray(p, ix[face * 3] * 3); b.fromArray(p, ix[face * 3 + 1] * 3); c.fromArray(p, ix[face * 3 + 2] * 3)
    component.box.expandByPoint(a).expandByPoint(b).expandByPoint(c)
    a.sub(component.origin); b.sub(component.origin); c.sub(component.origin)
    component.volume += a.dot(cross.crossVectors(b, c)) / 6
  }
  if (byId.some(component => !Number.isFinite(component.volume) || component.volume === 0)) throw new Error('Exterior: componente de volumen ambiguo.')
  const negatives = byId.filter(component => component.volume < 0), positiveCount = byId.length - negatives.length
  const records: Array<{ component: number; triangles: number; signedVolumeMm3: number; volumeFilledMm3: number; neighborhoodTriangles: number; containmentWinding: number; intersectionPairs: number }> = []
  const metrics = () => ({ method: 'certified-enclosed-negative-shell-removal' as const, componentsBefore: byId.length,
    positiveComponentsPreserved: positiveCount, shellsRemoved: records.length, trianglesRemoved: records.reduce((sum, item) => sum + item.triangles, 0),
    volumeFilledMm3: records.reduce((sum, item) => sum + item.volumeFilledMm3, 0), shells: records,
    scope: 'negative-shells-only' as const, fullValidationRequired: true, elapsedMs: performance.now() - started })
  if (!negatives.length) return { mesh, metrics: metrics() }
  if (!positiveCount) throw new Error('Exterior: no existe una envolvente positiva.')

  // Local compaction preserves original vertex identity, including distinct
  // indices at coincident positions, so contacts are not hidden by welding.
  const compact = (faces: readonly number[]) => {
    const ids = new Map<number, number>(), positions: number[] = [], indices = new Uint32Array(faces.length * 3)
    for (let f = 0; f < faces.length; f++) for (let corner = 0; corner < 3; corner++) {
      const source = ix[faces[f] * 3 + corner]; let target = ids.get(source)
      if (target === undefined) { target = ids.size; ids.set(source, target); positions.push(p[source * 3], p[source * 3 + 1], p[source * 3 + 2]) }
      indices[f * 3 + corner] = target
    }
    return { positions: new Float32Array(positions), indices }
  }
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(p, 3))
  geometry.setIndex(new THREE.BufferAttribute(ix, 1))
  try {
    const bvh = new MeshBVH(geometry, { indirect: true }), tolerance = 1e-6
    const directions = [new THREE.Vector3(1, .371, .173), new THREE.Vector3(.217, 1, .413), new THREE.Vector3(.319, .127, 1)].map(v => v.normalize())
    const ray = new THREE.Ray(), barycentric = new THREE.Vector3(), triangle = new THREE.Triangle()
    for (const component of negatives) {
      const nearby: number[] = [], shellFaces: number[] = [], box = component.box.clone().expandByScalar(tolerance)
      bvh.shapecast({ intersectsBounds: bounds => box.intersectsBox(bounds), intersectsTriangle: (_triangle, face) => {
        // Indirect shapecast supplies ORIGINAL triangle IDs (locked BVH API).
        nearby.push(face)
        if (faceComponent[face] === component.id) shellFaces.push(face)
        if (nearby.length > 250_000) throw new Error('Exterior: la vecindad de la cavidad excede el presupuesto local.')
        return false
      } })
      if (shellFaces.length !== component.faces) throw new Error('Exterior: vecindad incompleta.')
      const shell = compact(shellFaces), topology = analyzeTopology(shell)
      if (!topology.closed || topology.looseVertices) throw new Error('Exterior: cascarón negativo no cerrado.')
      const neighborhood = compact(nearby), affectedFaces = Uint32Array.from(nearby.flatMap((face, local) => faceComponent[face] === component.id ? [local] : []))
      const checked = validateIntersections(neighborhood, { affectedFaces, maxPairs: 1 })
      // affected.valid is intentionally false. Degenerates in this neighborhood
      // also reject removal; the global FULL remains the caller's responsibility.
      if (!checked.complete || checked.pairs || checked.degenerateTriangles || checked.invalidTriangles) throw Object.assign(new Error('Exterior: la cavidad cruza o toca otra superficie.'), { component: component.id, validation: checked })
      const witness = component.origin, windings: number[] = []
      for (const direction of directions) {
        ray.origin.copy(witness); ray.direction.copy(direction)
        const hits = bvh.raycast(ray, THREE.DoubleSide).filter(hit => byId[faceComponent[hit.faceIndex!]].volume > 0).sort((u, v) => u.distance - v.distance)
        let winding = 0, ambiguous = false, previousDistance = -Infinity
        for (const hit of hits) {
          const face = hit.faceIndex!, dot = hit.face!.normal.dot(direction)
          triangle.a.fromArray(p, ix[face * 3] * 3); triangle.b.fromArray(p, ix[face * 3 + 1] * 3); triangle.c.fromArray(p, ix[face * 3 + 2] * 3)
          triangle.getBarycoord(hit.point, barycentric)
          if (hit.distance <= tolerance || hit.distance - previousDistance <= tolerance || Math.abs(dot) < 1e-10 || Math.min(barycentric.x, barycentric.y, barycentric.z) <= 1e-9) { ambiguous = true; break }
          previousDistance = hit.distance; winding += dot > 0 ? 1 : -1
        }
        if (!ambiguous) windings.push(winding)
      }
      if (windings.length < 2 || windings.some(value => value <= 0 || value !== windings[0])) throw Object.assign(new Error('Exterior: no se certificó la contención de la cavidad.'), { component: component.id, windings })
      records.push({ component: component.id, triangles: component.faces, signedVolumeMm3: component.volume, volumeFilledMm3: -component.volume,
        neighborhoodTriangles: nearby.length, containmentWinding: windings[0], intersectionPairs: checked.pairs })
    }
  } finally { geometry.dispose() }
  // Compact in typed buffers; do not create million-element boxed arrays for
  // the retained exterior. Positive component topology and Float32 stay exact.
  const keep = new Uint8Array(vertexCount)
  let retainedFaces = 0
  for (let face = 0; face < faceCount; face++) if (byId[faceComponent[face]].volume > 0) {
    retainedFaces++; for (let corner = 0; corner < 3; corner++) keep[ix[face * 3 + corner]] = 1
  }
  let retainedVertices = 0
  for (const retained of keep) retainedVertices += retained
  const remap = new Uint32Array(vertexCount), positions = new Float32Array(retainedVertices * 3), indices = new Uint32Array(retainedFaces * 3)
  let target = 0
  for (let vertex = 0; vertex < vertexCount; vertex++) if (keep[vertex]) { remap[vertex] = target; positions.set(p.subarray(vertex * 3, vertex * 3 + 3), target++ * 3) }
  target = 0
  for (let face = 0; face < faceCount; face++) if (byId[faceComponent[face]].volume > 0) for (let corner = 0; corner < 3; corner++) indices[target++] = remap[ix[face * 3 + corner]]
  return { mesh: { positions, indices }, metrics: metrics() }
}
