// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { analyzeMeshFragments } from '../../../../../public/mesh-fragments-core.js'
import { analyzeTopology } from './orientacion-topologica'
import { validateIntersections, type MeshData } from './geometry-validator'
import { repairSolidUnion, type BooleanUnionRepair } from './boolean-union-repair'

const MARGIN_MM = 1e-6
const MAX_QUERIES = 100_000
const MAX_DEPTH = 20
const MAX_SEPARATION_PAIRS = 20_000_000
type Point = [number, number, number]
type Part = { seed: number; faces: number; volume: number; compensation: number; magnitude: number; origin: number[]; faceIds: number[] }

export type BlockoutCavityFill = {
  operation: 'fill-derived-internal-voids'
  sourceValidated: true
  positiveComponents: 1
  cavities: number
  removedTriangles: number
  /** Algebraic sum of removed inward-shell volumes; not a physical union volume. */
  signedCavityVolumeMm3: number
  distanceQueries: number
  separationPairs: number
  separationPairSlots: number
  separationRanges: number
  separationAxisTests: number
  fallbackTriangles: number
  maxSeparationPairs: number
  parityRays: number
  maxDepthReached: number
  marginMm: number
  maxQueries: number
  maxDepth: number
  elapsedMs: number
  certificationMs: number
}
export type BlockoutCavityResult = BooleanUnionRepair & { cavityFill: BlockoutCavityFill }
export type BlockoutCavityOptions = { maxQueries?: number; maxDepth?: number; maxSeparationPairs?: number }
function failureExplanation(reason: string): string {
  if (reason === 'invalid-budget') return 'el límite de cálculo solicitado no es válido'
  if (reason.endsWith('-budget')) return 'se alcanzó el límite de cálculo antes de comprobar todas las cavidades'
  if (reason === 'cavity-touches-exterior') return 'una cavidad toca o se aproxima demasiado a la superficie exterior'
  if (reason === 'cavity-outside-exterior') return 'una cavidad se encuentra fuera de la superficie exterior'
  if (reason === 'ambiguous-parity' || reason === 'invalid-distance') return 'no se pudo comprobar la posición de una cavidad'
  if (reason === 'source-has-cavities-or-components') return 'Original contiene cavidades o varios cuerpos'
  if (reason === 'unsupported-components') return 'la unión contiene cuerpos que este relleno no puede conservar'
  if (reason === 'source-geometry') return 'Original presenta un defecto geométrico'
  if (reason === 'final-geometry') return 'la superficie exterior aún presenta un defecto geométrico'
  if (reason === 'ambiguous-volume') return 'no se pudo determinar la orientación de una cavidad'
  return 'la unión no forma una superficie cerrada y consistente'
}
export class BlockoutCavityError extends Error {
  constructor(public readonly reason: string, public readonly diagnostics: Record<string, unknown> = {}) {
    super(`No se pudo certificar el relleno de cavidades internas de Bloqueo (${failureExplanation(reason)}); se conserva la malla anterior.`)
    this.name = 'BlockoutCavityError'
  }
}

function snapshot(mesh: MeshData): MeshData {
  if (mesh.positions.length / 3 > 600_000 || mesh.indices.length / 3 > 1_000_000) throw new BlockoutCavityError('mesh-budget')
  return { positions: mesh.positions.slice(), indices: mesh.indices.slice() }
}
function strictTopology(mesh: MeshData, stage: 'source' | 'union' | 'final'): void {
  const h = analyzeTopology(mesh)
  if (!h.closed || h.nonManifoldEdges || h.nonManifoldVertices || h.inconsistentEdges || h.invalidFaces ||
      h.invalidVertices || h.looseVertices || h.branchedVertices) throw new BlockoutCavityError('topology', { stage, topology: h })
}
/** Raw Boolean facets may be geometrically collinear. Check the actual indexed
 * two-manifold here, including every face, without silently dropping those
 * segments from edge or vertex-link incidence. Source/final gates stay strict. */
function indexedUnionTopology(mesh: MeshData): void {
  const p = mesh.positions, idx = mesh.indices, vertices = p.length / 3
  if (!Number.isSafeInteger(vertices) || idx.length % 3 || !idx.length || p.some(value => !Number.isFinite(value))) throw new BlockoutCavityError('union-invalid-input')
  for (let f = 0; f < idx.length; f += 3) {
    const a = idx[f], b = idx[f + 1], c = idx[f + 2]
    if (a >= vertices || b >= vertices || c >= vertices || a === b || b === c || c === a) throw new BlockoutCavityError('union-invalid-indices')
  }
  let slots = 16
  while (slots < idx.length * 2) slots *= 2
  const table = new Int32Array(slots), twin = new Int32Array(idx.length).fill(-1)
  const next = (h: number) => h % 3 === 2 ? h - 2 : h + 1
  const previous = (h: number) => h % 3 === 0 ? h + 2 : h - 1
  for (let h = 0; h < idx.length; h++) {
    const a = idx[h], b = idx[next(h)], lo = Math.min(a, b), hi = Math.max(a, b)
    let hash = (Math.imul(lo, 0x9e3779b1) ^ Math.imul(hi, 0x85ebca6b)) >>> 0
    hash ^= hash >>> 15; hash = Math.imul(hash, 0x2c1b3c6d) >>> 0; hash ^= hash >>> 12
    let slot = hash & (slots - 1)
    while (table[slot]) {
      const first = table[slot] - 1, x = idx[first], y = idx[next(first)]
      if (x === a && y === b || x === b && y === a) break
      slot = (slot + 1) & (slots - 1)
    }
    if (!table[slot]) table[slot] = h + 1
    else {
      const first = table[slot] - 1
      if (twin[first] !== -1 || idx[first] === a) throw new BlockoutCavityError('union-edge-incidence')
      twin[first] = h; twin[h] = first
    }
  }
  if (twin.some(h => h < 0)) throw new BlockoutCavityError('union-open-boundary')
  const visited = new Uint8Array(idx.length), fanSeen = new Uint8Array(vertices)
  for (let seed = 0; seed < idx.length; seed++) {
    if (visited[seed]) continue
    const vertex = idx[seed]
    if (fanSeen[vertex]) throw new BlockoutCavityError('union-vertex-link', { vertex })
    fanSeen[vertex] = 1
    let h = seed
    do {
      if (visited[h] || idx[h] !== vertex) throw new BlockoutCavityError('union-vertex-link', { vertex })
      visited[h] = 1; h = twin[previous(h)]
    } while (h !== seed)
  }
  if (fanSeen.some(value => !value)) throw new BlockoutCavityError('union-loose-vertices')
}
function inventory(mesh: MeshData) {
  const report = analyzeMeshFragments(mesh)
  const parts: Part[] = report.components.map(part => ({ seed: part.seed, faces: part.faces,
    volume: 0, compensation: 0, magnitude: 0, origin: part.bounds[0], faceIds: [] }))
  const bySeed = new Map(parts.map(part => [part.seed, part])), p = mesh.positions, idx = mesh.indices
  for (let f = 0; f < idx.length / 3; f++) {
    const part = bySeed.get(report.faceSeeds[f])!, o = part.origin, a = idx[f * 3] * 3, b = idx[f * 3 + 1] * 3, c = idx[f * 3 + 2] * 3
    const ax = p[a] - o[0], ay = p[a + 1] - o[1], az = p[a + 2] - o[2]
    const bx = p[b] - o[0], by = p[b + 1] - o[1], bz = p[b + 2] - o[2]
    const cx = p[c] - o[0], cy = p[c + 1] - o[1], cz = p[c + 2] - o[2]
    const t0 = ax * by * cz, t1 = ay * bz * cx, t2 = az * bx * cy
    const t3 = ax * bz * cy, t4 = ay * bx * cz, t5 = az * by * cx
    const term = (t0 + t1 + t2 - t3 - t4 - t5) / 6
    const adjusted = term - part.compensation, next = part.volume + adjusted
    part.compensation = (next - part.volume) - adjusted; part.volume = next
    part.magnitude += (Math.abs(t0) + Math.abs(t1) + Math.abs(t2) + Math.abs(t3) + Math.abs(t4) + Math.abs(t5)) / 6
  }
  for (const part of parts) {
    // Local origins and compensated sums avoid world-origin cancellation. A
    // conservative Float64 error bound makes a numerically unclear sign fail.
    const error = (32 * part.faces + 64) * Number.EPSILON * part.magnitude
    if (!Number.isFinite(part.volume) || Math.abs(part.volume) <= error) throw new BlockoutCavityError('ambiguous-volume', { seed: part.seed })
  }
  const negatives = parts.filter(part => part.volume < 0)
  const negativeSeeds = new Map(negatives.map(part => [part.seed, part]))
  for (let f = 0; f < idx.length / 3; f++) negativeSeeds.get(report.faceSeeds[f])?.faceIds.push(f)
  return { parts, negatives, faceSeeds: report.faceSeeds }
}
function extractPositive(mesh: MeshData, faceSeeds: Uint32Array, positive: Part): MeshData {
  const used = new Uint8Array(mesh.positions.length / 3), remap = new Uint32Array(used.length)
  for (let f = 0; f < faceSeeds.length; f++) if (faceSeeds[f] === positive.seed) {
    used[mesh.indices[f * 3]] = used[mesh.indices[f * 3 + 1]] = used[mesh.indices[f * 3 + 2]] = 1
  }
  let count = 0
  for (const bit of used) count += bit
  const positions = new Float32Array(count * 3), indices = new Uint32Array(positive.faces * 3)
  let vertex = 0, cursor = 0
  for (let v = 0; v < used.length; v++) if (used[v]) {
    remap[v] = vertex; positions.set(mesh.positions.subarray(v * 3, v * 3 + 3), vertex++ * 3)
  }
  for (let f = 0; f < faceSeeds.length; f++) if (faceSeeds[f] === positive.seed) {
    for (let k = 0; k < 3; k++) indices[cursor++] = remap[mesh.indices[f * 3 + k]]
  }
  return { positions, indices }
}

function separateNegativeFaces(bvh: MeshBVH, outer: MeshData, union: MeshData, faceIds: number[], maxPairs: number) {
  const geometry = new THREE.BufferGeometry(), indices = new Uint32Array(faceIds.length * 3)
  for (let i = 0; i < faceIds.length; i++) indices.set(union.indices.subarray(faceIds[i] * 3, faceIds[i] * 3 + 3), i * 3)
  geometry.setAttribute('position', new THREE.BufferAttribute(union.positions, 3))
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  let pairs = 0, pairSlots = 0, ranges = 0, axisTests = 0, budget = false
  const unresolved = new Set<number>()
  try {
    const inner = new MeshBVH(geometry, { indirect: true, maxLeafTris: 8 })
    let scale = 1
    for (const value of outer.positions) scale = Math.max(scale, Math.abs(value))
    for (const value of union.positions) scale = Math.max(scale, Math.abs(value))
    // All axes are merely candidates: acceptance requires positively separated
    // projection intervals, including physical margin and conservative Float64
    // dot-product/subtraction error. An approximate normal may miss a useful
    // axis, but cannot establish separation without proving its own projections.
    const roundSlack = 1024 * Number.EPSILON * scale
    // Pinned BVH 0.7.8 exposes live Float32 bounds through traverse. Expand all
    // negative nodes and round outward so each pruned pair is also a separation
    // certificate. Zero-area faces remain included as segments or points.
    inner.traverse((_depth, _leaf, data) => {
      const bounds = data as unknown as Float32Array
      for (let k = 0; k < 3; k++) {
        bounds[k] -= MARGIN_MM + roundSlack + Math.abs(bounds[k]) * 2 ** -23
        bounds[k + 3] += MARGIN_MM + roundSlack + Math.abs(bounds[k + 3]) * 2 ** -23
      }
      return false
    })
    const a = new Float64Array(9), b = new Float64Array(9)
    const ae = new Float64Array(9), be = new Float64Array(9), an = new Float64Array(3), bn = new Float64Array(3)
    const load = (mesh: MeshData, face: number, target: Float64Array): void => {
      for (let k = 0; k < 3; k++) {
        const v = mesh.indices[face * 3 + k] * 3
        target[k * 3] = mesh.positions[v]; target[k * 3 + 1] = mesh.positions[v + 1]; target[k * 3 + 2] = mesh.positions[v + 2]
      }
    }
    const axis = (x: number, y: number, z: number): boolean => {
      axisTests++
      const length = Math.hypot(x, y, z)
      if (!Number.isFinite(length) || length === 0) return false
      let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity
      for (let k = 0; k < 9; k += 3) {
        const av = (a[k] - a[0]) * x + (a[k + 1] - a[1]) * y + (a[k + 2] - a[2]) * z
        const bv = (b[k] - a[0]) * x + (b[k + 1] - a[1]) * y + (b[k + 2] - a[2]) * z
        minA = Math.min(minA, av); maxA = Math.max(maxA, av)
        minB = Math.min(minB, bv); maxB = Math.max(maxB, bv)
      }
      const threshold = MARGIN_MM * length + roundSlack * (Math.abs(x) + Math.abs(y) + Math.abs(z))
      return minB - maxA > threshold || minA - maxB > threshold
    }
    const crossAxis = (u: Float64Array, ui: number, v: Float64Array, vi: number): boolean => axis(
      u[ui + 1] * v[vi + 2] - u[ui + 2] * v[vi + 1],
      u[ui + 2] * v[vi] - u[ui] * v[vi + 2],
      u[ui] * v[vi + 1] - u[ui + 1] * v[vi])
    const edges = (v: Float64Array, e: Float64Array, n: Float64Array): void => {
      for (let k = 0; k < 3; k++) {
        const next = (k + 1) % 3
        for (let c = 0; c < 3; c++) e[k * 3 + c] = v[next * 3 + c] - v[k * 3 + c]
      }
      n[0] = e[1] * e[5] - e[2] * e[4]
      n[1] = e[2] * e[3] - e[0] * e[5]
      n[2] = e[0] * e[4] - e[1] * e[3]
    }
    const separated = (): boolean => {
      if (axis(1, 0, 0) || axis(0, 1, 0) || axis(0, 0, 1)) return true
      edges(a, ae, an); edges(b, be, bn)
      if (axis(an[0], an[1], an[2]) || axis(bn[0], bn[1], bn[2])) return true
      for (let i = 0; i < 9; i += 3) for (let j = 0; j < 9; j += 3) if (crossAxis(ae, i, be, j)) return true
      for (let i = 0; i < 9; i += 3) if (crossAxis(an, 0, ae, i) || crossAxis(bn, 0, be, i)) return true
      return false
    }
    // Never throw inside bvhcast: the pinned library owns shared traversal state.
    // An unresolved face is subsequently proved against the ENTIRE exterior by
    // covering balls, so skipping its other pairs cannot weaken coverage.
    bvh.bvhcast(inner, new THREE.Matrix4(), {
      intersectsRanges(offset1, count1, offset2, count2) {
        ranges++
        // Charge the complete leaf product, even when an unresolved face skips
        // narrow-phase work. Otherwise repeated overlapping leaves could evade
        // the computational budget while all their faces await ball fallback.
        if (pairSlots + count1 * count2 > maxPairs) { budget = true; return true }
        pairSlots += count1 * count2
        for (let j = offset2; j < offset2 + count2; j++) {
          const negativeId = faceIds[inner.resolveTriangleIndex(j)]
          if (unresolved.has(negativeId)) continue
          load(union, negativeId, b)
          for (let i = offset1; i < offset1 + count1; i++) {
            pairs++; load(outer, bvh.resolveTriangleIndex(i), a)
            if (!separated()) { unresolved.add(negativeId); break }
          }
        }
        return false
      },
    })
  } finally { geometry.dispose() }
  return { pairs, pairSlots, ranges, axisTests, budget, unresolved: [...unresolved] }
}

/** Fills only bounded internal voids in a derived blockout. It never selects a
 * largest shell: multiple positive bodies or a cavity-bearing Original reject.
 * The exterior first receives its normal bounded repair and fresh FULL. Every
 * original negative triangle (including degenerate segments/points) must then
 * be separated from that final exterior by proven projection intervals or a
 * covering-ball fallback. A reliable
 * parity witness selects the interior region for its connected component.
 * Extraction preserves every positive face/coordinate. Only the existing
 * bounded union repair may adjust the returned exterior; caller buffers stay
 * untouched throughout. No claim about negative-negative intersections is
 * needed for material containment, so reported cavity volume is algebraic.
 */
export async function fillDerivedBlockoutCavities(input: MeshData, originalSource: MeshData | (() => MeshData), options: BlockoutCavityOptions = {}): Promise<BlockoutCavityResult> {
  const started = performance.now(), maxQueries = options.maxQueries ?? MAX_QUERIES, maxDepth = options.maxDepth ?? MAX_DEPTH, maxSeparationPairs = options.maxSeparationPairs ?? MAX_SEPARATION_PAIRS
  if (!Number.isSafeInteger(maxQueries) || maxQueries < 1 || maxQueries > MAX_QUERIES ||
      !Number.isSafeInteger(maxDepth) || maxDepth < 0 || maxDepth > MAX_DEPTH ||
      !Number.isSafeInteger(maxSeparationPairs) || maxSeparationPairs < 1 || maxSeparationPairs > MAX_SEPARATION_PAIRS) throw new BlockoutCavityError('invalid-budget')
  const source = snapshot(typeof originalSource === 'function' ? originalSource() : originalSource), union = snapshot(input)
  strictTopology(source, 'source'); indexedUnionTopology(union)
  const originalParts = inventory(source).parts
  if (originalParts.length !== 1 || originalParts[0].volume <= 0) throw new BlockoutCavityError('source-has-cavities-or-components')
  const classified = inventory(union), positives = classified.parts.filter(part => part.volume > 0), negatives = classified.negatives
  if (positives.length !== 1 || !negatives.length) throw new BlockoutCavityError('unsupported-components', { positive: positives.length, negative: negatives.length })
  const negativeFaces = negatives.reduce((sum, part) => sum + part.faces, 0)
  if (negatives.length * 3 > maxQueries) throw new BlockoutCavityError('query-budget')
  const positive = extractPositive(union, classified.faceSeeds, positives[0])
  const checked = await repairSolidUnion(positive, source, true)
  if (!checked.validation.valid || !checked.validation.complete || checked.validation.scope !== 'full') throw new BlockoutCavityError('final-geometry')
  strictTopology(checked.mesh, 'final')
  // This is the live result of the internal repair on the same private source
  // snapshot, never a caller or persisted validity flag. Exceptional repair
  // already includes its fresh source FULL in fullValidations.
  let sourceFullValidations = 0
  if (checked.numericalRepair?.sourceValidated !== true) {
    const sourceValidation = validateIntersections(source, { maxPairs: 1 })
    sourceFullValidations++
    if (!sourceValidation.valid || !sourceValidation.complete || sourceValidation.scope !== 'full') throw new BlockoutCavityError('source-geometry', { validation: sourceValidation })
  }

  const certificationStarted = performance.now(), geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(checked.mesh.positions, 3))
  geometry.setIndex(new THREE.BufferAttribute(checked.mesh.indices, 1))
  let distanceQueries = 0, parityRays = 0, maxDepthReached = 0
  let separationPairs = 0, separationPairSlots = 0, separationRanges = 0, separationAxisTests = 0, fallbackTriangles = 0
  const requireQuery = (): void => {
    if (distanceQueries + parityRays >= maxQueries) throw new BlockoutCavityError('query-budget', { distanceQueries, parityRays })
  }
  const p = union.positions, idx = union.indices
  const vertex = (id: number): Point => [p[id * 3], p[id * 3 + 1], p[id * 3 + 2]]
  const distance = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  const midpoint = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
  try {
    const bvh = new MeshBVH(geometry, { indirect: true }), point = new THREE.Vector3()
    const nearest = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }
    const proveTriangle = (a: Point, b: Point, c: Point, depth: number, face: number): void => {
      requireQuery(); distanceQueries++; maxDepthReached = Math.max(maxDepthReached, depth)
      const centre: Point = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3]
      const radius = Math.max(distance(a, centre), distance(b, centre), distance(c, centre))
      const scale = Math.max(1, Math.abs(a[0]), Math.abs(a[1]), Math.abs(a[2]), Math.abs(b[0]), Math.abs(b[1]), Math.abs(b[2]), Math.abs(c[0]), Math.abs(c[1]), Math.abs(c[2]), radius)
      // Account for centre/radius arithmetic and inherited midpoint error. The
      // fixed physical margin dominates Float64 rounding at dental dimensions.
      const slack = (depth + 1) * 1024 * Number.EPSILON * scale
      point.set(...centre)
      if (!bvh.closestPointToPoint(point, nearest, 0, Infinity) || !Number.isFinite(nearest.distance)) throw new BlockoutCavityError('invalid-distance')
      if (nearest.distance > radius + MARGIN_MM + slack) return
      if (nearest.distance <= MARGIN_MM + slack) throw new BlockoutCavityError('cavity-touches-exterior', { face, depth, distance: nearest.distance })
      if (depth === maxDepth) throw new BlockoutCavityError('depth-budget', { face, depth, distance: nearest.distance, radius })
      const ab = distance(a, b), bc = distance(b, c), ca = distance(c, a)
      if (ab >= bc && ab >= ca) { const m = midpoint(a, b); proveTriangle(a, m, c, depth + 1, face); proveTriangle(m, b, c, depth + 1, face) }
      else if (bc >= ca) { const m = midpoint(b, c); proveTriangle(a, b, m, depth + 1, face); proveTriangle(a, m, c, depth + 1, face) }
      else { const m = midpoint(c, a); proveTriangle(a, b, m, depth + 1, face); proveTriangle(m, b, c, depth + 1, face) }
    }
    const separation = separateNegativeFaces(bvh, checked.mesh, union, negatives.flatMap(part => part.faceIds), maxSeparationPairs)
    separationPairs = separation.pairs; separationPairSlots = separation.pairSlots; separationRanges = separation.ranges; separationAxisTests = separation.axisTests; fallbackTriangles = separation.unresolved.length
    if (separation.budget) throw new BlockoutCavityError('separation-budget', { separationPairs, separationPairSlots, maxSeparationPairs })
    for (const face of separation.unresolved) proveTriangle(vertex(idx[face * 3]), vertex(idx[face * 3 + 1]), vertex(idx[face * 3 + 2]), 0, face)
    const directions = [[1, .317, .791], [-.63, 1, .177], [.177, -.391, 1], [1, -.733, .431], [-.193, -.577, 1], [.739, 1, -.283], [1, .113, -.947]].map(v => new THREE.Vector3(...v).normalize())
    const triangle = new THREE.Triangle(), bary = new THREE.Vector3(), normal = new THREE.Vector3()
    for (const part of negatives) {
      // This point belongs to a certified-separated connected negative shell.
      const witness = new THREE.Vector3(...vertex(idx[part.faceIds[0] * 3]))
      let reliable = 0
      for (const direction of directions) {
        requireQuery(); parityRays++
        const hits = bvh.raycast(new THREE.Ray(witness, direction), THREE.DoubleSide).sort((a, b) => a.distance - b.distance)
        let ambiguous = false, previous = -Infinity
        for (const hit of hits) {
          const faceIndex = hit.faceIndex
          if (faceIndex === undefined || !Number.isSafeInteger(faceIndex) || faceIndex < 0 || faceIndex >= checked.mesh.indices.length / 3 ||
              !Number.isFinite(hit.distance) || hit.distance <= MARGIN_MM || hit.distance - previous <= MARGIN_MM) { ambiguous = true; break }
          previous = hit.distance
          const f = faceIndex * 3, positions = checked.mesh.positions, indices = checked.mesh.indices
          triangle.a.fromArray(positions, indices[f] * 3); triangle.b.fromArray(positions, indices[f + 1] * 3); triangle.c.fromArray(positions, indices[f + 2] * 3)
          triangle.getNormal(normal); triangle.getBarycoord(hit.point, bary)
          const twiceArea = triangle.getArea() * 2
          const edgeDistance = Math.min(bary.x * twiceArea / triangle.b.distanceTo(triangle.c), bary.y * twiceArea / triangle.c.distanceTo(triangle.a), bary.z * twiceArea / triangle.a.distanceTo(triangle.b))
          if (!Number.isFinite(edgeDistance) || edgeDistance <= MARGIN_MM * .01 || Math.abs(normal.dot(direction)) <= 1e-10) { ambiguous = true; break }
        }
        if (ambiguous) continue
        if (hits.length % 2 !== 1) throw new BlockoutCavityError('cavity-outside-exterior', { seed: part.seed })
        if (++reliable === 3) break
      }
      if (reliable < 3) throw new BlockoutCavityError('ambiguous-parity', { seed: part.seed })
    }
  } finally { geometry.dispose() }
  return { ...checked, fullValidations: checked.fullValidations + sourceFullValidations, cavityFill: {
    operation: 'fill-derived-internal-voids', sourceValidated: true, positiveComponents: 1,
    cavities: negatives.length, removedTriangles: negativeFaces,
    signedCavityVolumeMm3: negatives.reduce((sum, part) => sum + part.volume, 0),
    distanceQueries, separationPairs, separationPairSlots, separationRanges, separationAxisTests, fallbackTriangles, maxSeparationPairs,
    parityRays, maxDepthReached, marginMm: MARGIN_MM, maxQueries, maxDepth,
    elapsedMs: performance.now() - started, certificationMs: performance.now() - certificationStarted,
  } }
}
