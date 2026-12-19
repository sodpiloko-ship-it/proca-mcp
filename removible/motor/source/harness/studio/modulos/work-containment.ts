// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { enforceContainment, insideByFaceNormal } from './remallado'
import { analyzeTopology, type MeshData } from './orientacion-topologica'
import { validateIntersections } from './geometry-validator'
import { analyzeMeshFragments } from '../../../../../public/mesh-fragments-core.js'

const TOLERANCE_MM = .01
const ROUND_SLACK_MM = 1e-6
const MAX_QUERIES = 1_000_000
const MAX_CERTIFICATE_QUERIES = 8_000_000
const MAX_PAIRS = 20_000_000
const MAX_DEPTH = 40
type Point = [number, number, number]

/** Bound the number of faces held by the proposal planner independently of the
 * mandatory source vertices and of the final whole-surface certificate. */
export function containmentProposalStride(sourceFaces: number) {
  return Math.max(1, Math.ceil(sourceFaces / Math.floor(MAX_QUERIES / 3)))
}

const geometryOf = (mesh: MeshData) => new THREE.BufferGeometry()
  .setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3))
  .setIndex(new THREE.BufferAttribute(mesh.indices, 1))

function coordinateScale(work: MeshData, source: MeshData) {
  let scale = 1
  for (const mesh of [work, source]) for (const value of mesh.positions) scale = Math.max(scale, Math.abs(value))
  return scale
}

function triangleSeparation(scale: number) {
  const rounding = 1024 * Number.EPSILON * scale
  const a = new Float64Array(9), b = new Float64Array(9), ae = new Float64Array(9), be = new Float64Array(9)
  const an = new Float64Array(3), bn = new Float64Array(3)
  const load = (mesh: MeshData, face: number, target: Float64Array) => {
    for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) target[k * 3 + c] = mesh.positions[mesh.indices[face * 3 + k] * 3 + c]
  }
  const axis = (x: number, y: number, z: number) => {
    const length = Math.hypot(x, y, z)
    if (!Number.isFinite(length) || length === 0) return false
    let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity
    for (let k = 0; k < 9; k += 3) {
      const av = (a[k] - a[0]) * x + (a[k + 1] - a[1]) * y + (a[k + 2] - a[2]) * z
      const bv = (b[k] - a[0]) * x + (b[k + 1] - a[1]) * y + (b[k + 2] - a[2]) * z
      minA = Math.min(minA, av); maxA = Math.max(maxA, av); minB = Math.min(minB, bv); maxB = Math.max(maxB, bv)
    }
    const margin = ROUND_SLACK_MM * length + rounding * (Math.abs(x) + Math.abs(y) + Math.abs(z))
    return minB - maxA > margin || minA - maxB > margin
  }
  const cross = (u: Float64Array, i: number, v: Float64Array, j: number) => axis(
    u[i + 1] * v[j + 2] - u[i + 2] * v[j + 1], u[i + 2] * v[j] - u[i] * v[j + 2], u[i] * v[j + 1] - u[i + 1] * v[j])
  const edges = (v: Float64Array, e: Float64Array, n: Float64Array) => {
    for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) e[k * 3 + c] = v[((k + 1) % 3) * 3 + c] - v[k * 3 + c]
    n[0] = e[1] * e[5] - e[2] * e[4]; n[1] = e[2] * e[3] - e[0] * e[5]; n[2] = e[0] * e[4] - e[1] * e[3]
  }
  const separated = () => {
    // Coordinate axes need only min/max. Avoid nine dot products for each
    // such axis on the millions of broad-phase pairs for dense scans.
    for (let k = 0; k < 3; k++) {
      const minA = Math.min(a[k], a[k+3], a[k+6]), maxA = Math.max(a[k], a[k+3], a[k+6])
      const minB = Math.min(b[k], b[k+3], b[k+6]), maxB = Math.max(b[k], b[k+3], b[k+6])
      if (minB-maxA > ROUND_SLACK_MM + rounding || minA-maxB > ROUND_SLACK_MM + rounding) return true
    }
    return obliqueAxesSeparated()
  }
  const obliqueAxesSeparated = () => {
    edges(a, ae, an); edges(b, be, bn)
    if (axis(...an as unknown as Point) || axis(...bn as unknown as Point)) return true
    for (let i = 0; i < 9; i += 3) for (let j = 0; j < 9; j += 3) if (cross(ae, i, be, j)) return true
    for (let i = 0; i < 9; i += 3) if (cross(an, 0, ae, i) || cross(bn, 0, be, i)) return true
    return false
  }
  return { a, b, load, separated, obliqueAxesSeparated }
}

/** Prove separation with projection intervals, including coplanar triangles.
 * A missing useful axis can only leave a pair unresolved, never certify it.
 * Float32 BVH bounds are expanded outward before the broad phase. */
function unresolvedFaces(work: MeshData, source: MeshData, tree: MeshBVH, sourceTree: MeshBVH, checkBudget: () => void) {
  const scale = coordinateScale(work, source)
  const rounding = 1024 * Number.EPSILON * scale
  sourceTree.traverse((_depth, _leaf, data) => {
    const bounds = data as unknown as Float32Array
    for (let k = 0; k < 3; k++) {
      bounds[k] -= ROUND_SLACK_MM + rounding + Math.abs(bounds[k]) * 2 ** -23
      bounds[k + 3] += ROUND_SLACK_MM + rounding + Math.abs(bounds[k + 3]) * 2 ** -23
    }
    return false
  })
  const { a, b, load, obliqueAxesSeparated } = triangleSeparation(scale)
  // The three Cartesian separating axes dominate scan BVH leaf pairs.
  // Store exact Float32 coordinate extrema in traversal order so rejecting a
  // pair needs no triangle gathers or allocations. The rounding margin is
  // identical to the general SAT at a unit axis.
  const faceBounds = new Float32Array(work.indices.length / 3 * 6), margin = ROUND_SLACK_MM + rounding
  for (let i = 0; i < work.indices.length / 3; i++) {
    load(work, tree.resolveTriangleIndex(i), a)
    for (let k = 0; k < 3; k++) {
      faceBounds[6*i+k] = Math.min(a[k], a[k+3], a[k+6])
      faceBounds[6*i+k+3] = Math.max(a[k], a[k+3], a[k+6])
    }
  }
  const unresolved = new Set<number>()
  let pairSlots = 0, testedPairs = 0, exhausted = false, budgetError: unknown
  // No throwing/reentrant BVH call inside bvhcast: it owns shared traversal state.
  tree.bvhcast(sourceTree, new THREE.Matrix4(), { intersectsRanges(o1, n1, o2, n2) {
    try { checkBudget() } catch (error) { budgetError = error; return true }
    if (pairSlots + n1 * n2 > MAX_PAIRS) { exhausted = true; return true }
    pairSlots += n1 * n2
    for (let j = o2; j < o2 + n2; j++) {
      const sourceFace = sourceTree.resolveTriangleIndex(j)
      if (unresolved.has(sourceFace)) continue
      load(source, sourceFace, b)
      const minX = Math.min(b[0], b[3], b[6]), maxX = Math.max(b[0], b[3], b[6])
      const minY = Math.min(b[1], b[4], b[7]), maxY = Math.max(b[1], b[4], b[7])
      const minZ = Math.min(b[2], b[5], b[8]), maxZ = Math.max(b[2], b[5], b[8])
      for (let i = o1; i < o1 + n1; i++) {
        testedPairs++
        const f = 6*i
        if (minX-faceBounds[f+3] > margin || faceBounds[f]-maxX > margin ||
            minY-faceBounds[f+4] > margin || faceBounds[f+1]-maxY > margin ||
            minZ-faceBounds[f+5] > margin || faceBounds[f+2]-maxZ > margin) continue
        load(work, tree.resolveTriangleIndex(i), a)
        if (!obliqueAxesSeparated()) { unresolved.add(sourceFace); break }
      }
    }
    return false
  } })
  if (budgetError) throw budgetError
  if (exhausted) throw Object.assign(new Error('La comprobación de contención agotó el presupuesto de pares.'), { pairSlots, testedPairs })
  return { unresolved, pairSlots, testedPairs }
}

const RAY_DIRECTIONS = [[.367, .531, .763], [-.719, .413, .558], [.619, -.741, .263], [.281, .899, -.337], [-.471, -.317, -.823]]
  .map(v => new THREE.Vector3(...v as Point).normalize())
/** Only transverse ray hits in triangle interiors may establish a sign.
 * Ambiguous edge/coplanar rays are discarded; accepted rays must agree. */
function certifiedInside(tree: MeshBVH, mesh: MeshData, q: THREE.Vector3, ray: THREE.Ray): boolean | undefined {
  let answer: boolean | undefined, accepted = 0
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), triangle = new THREE.Triangle(a, b, c)
  const bary = new THREE.Vector3(), normal = new THREE.Vector3()
  for (const direction of RAY_DIRECTIONS) {
    ray.origin.copy(q); ray.direction.copy(direction)
    const hits = tree.raycast(ray, THREE.DoubleSide).sort((a, b) => a.distance - b.distance)
    let good = true, previous = -Infinity
    for (const hit of hits) {
      if (hit.faceIndex === undefined || hit.distance <= ROUND_SLACK_MM || hit.distance - previous <= ROUND_SLACK_MM) { good = false; break }
      previous = hit.distance
      const face = hit.faceIndex
      a.fromArray(mesh.positions, mesh.indices[face * 3] * 3); b.fromArray(mesh.positions, mesh.indices[face * 3 + 1] * 3); c.fromArray(mesh.positions, mesh.indices[face * 3 + 2] * 3)
      triangle.getNormal(normal); triangle.getBarycoord(hit.point, bary)
      const doubleArea = 2 * triangle.getArea()
      if (Math.min(bary.x * doubleArea / b.distanceTo(c), bary.y * doubleArea / c.distanceTo(a), bary.z * doubleArea / a.distanceTo(b)) <= ROUND_SLACK_MM || Math.abs(normal.dot(direction)) <= 1e-8) { good = false; break }
    }
    if (!good) continue
    const inside = hits.length % 2 === 1
    if (answer !== undefined && answer !== inside) return undefined
    answer = inside; accepted++
  }
  return accepted >= 2 ? answer : undefined
}

function requirePositiveComponents(mesh: MeshData) {
  const fragments = analyzeMeshFragments(mesh)
  const parts = new Map(fragments.components.map(part => [part.seed, { origin: part.bounds[0], faces: part.faces, sum: 0, compensation: 0, magnitude: 0 }]))
  for (let face = 0; face < mesh.indices.length / 3; face++) {
    const part = parts.get(fragments.faceSeeds[face])!, o = part.origin, p = mesh.positions, ix = mesh.indices
    const a = ix[face * 3] * 3, b = ix[face * 3 + 1] * 3, c = ix[face * 3 + 2] * 3
    const ax = p[a] - o[0], ay = p[a + 1] - o[1], az = p[a + 2] - o[2]
    const bx = p[b] - o[0], by = p[b + 1] - o[1], bz = p[b + 2] - o[2]
    const cx = p[c] - o[0], cy = p[c + 1] - o[1], cz = p[c + 2] - o[2]
    const terms = [ax * by * cz, ay * bz * cx, az * bx * cy, -ax * bz * cy, -ay * bx * cz, -az * by * cx]
    const adjusted = terms.reduce((sum, term) => sum + term, 0) / 6 - part.compensation, next = part.sum + adjusted
    part.compensation = (next - part.sum) - adjusted; part.sum = next
    part.magnitude += terms.reduce((sum, term) => sum + Math.abs(term), 0) / 6
  }
  for (const part of parts.values()) if (!Number.isFinite(part.sum) || part.sum <= (32 * part.faces + 64) * Number.EPSILON * part.magnitude) {
    throw new Error('La piel de Trabajo no tiene orientación exterior positiva en todos sus cuerpos.')
  }
}

/** A closed FULL skin has a 1-Lipschitz signed distance (positive outside).
 * Each accepted covering ball proves an ENTIRE subtriangle, not its samples.
 * Separated triangles with an interior witness need no subdivision. */
export function certifyWorkContainment(work: MeshData, source: MeshData, checkBudget: () => void = () => {}, collectProjectionConflicts = false) {
  const topology = analyzeTopology(work)
  const geometryValidation = validateIntersections(work, { maxPairs: collectProjectionConflicts ? 33 : 1, maxExamples: collectProjectionConflicts ? 32 : 1 })
  if (!topology.closed || topology.nonManifoldEdges || topology.nonManifoldVertices || topology.inconsistentEdges || topology.invalidFaces || topology.invalidVertices || topology.looseVertices ||
    !geometryValidation.valid || !geometryValidation.complete || geometryValidation.scope !== 'full') {
    const cause = !topology.closed ? 'La superficie quedó abierta.' : geometryValidation.pairs
      ? 'Se cruzan caras de la superficie corregida.' : 'La superficie tiene caras o conexiones inválidas.'
    throw Object.assign(new Error('La corrección de contención no pasó FULL. ' + cause), { topology, geometryValidation })
  }
  requirePositiveComponents(work)
  checkBudget()
  const started = performance.now(), geometry = geometryOf(work), sourceGeometry = geometryOf(source)
  const witnesses: number[] = []
  let queries = 0, maxObservedOutsideMm = 0, certifiedMaxOutsideMm = 0, coveredFaces = 0, separatedFaces = 0, maxDepthReached = 0, facetCovers = 0
  let currentFace = -1, faceStartQueries = 0, ambiguousSignQueries = 0, maxAmbiguousDistanceUpperMm = 0
  try {
    const tree = new MeshBVH(geometry, { indirect: true }), sourceTree = new MeshBVH(sourceGeometry, { indirect: true })
    const separation = unresolvedFaces(work, source, tree, sourceTree, checkBudget)
    checkBudget()
    const q = new THREE.Vector3(), ray = new THREE.Ray(), hit = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }
    const nearTriangle = new THREE.Triangle(), nearPoint = new THREE.Vector3(), nearVertex = new THREE.Vector3()
    const signedDistance = (p: Point) => {
      if (++queries > MAX_CERTIFICATE_QUERIES) throw Object.assign(new Error('La comprobación de contención agotó el presupuesto de distancias.'), {
        queries, coveredFaces, separatedFaces, unresolvedFaces: separation.unresolved.size,
        sourceFaces: source.indices.length / 3, currentFace, faceQueries: queries - faceStartQueries,
        maxObservedOutsideMm, maxDepthReached, elapsedMs: performance.now() - started })
      if ((queries & 8191) === 0) checkBudget()
      q.set(...p)
      if (!tree.closestPointToPoint(q, hit, 0, Infinity) || !Number.isFinite(hit.distance)) throw new Error('Distancia de contención no válida.')
      // Unsigned distance alone already bounds any sufficiently small ball.
      let inside = insideByFaceNormal(work.positions, work.indices, hit.faceIndex,
        hit.point.x, hit.point.y, hit.point.z, q.x, q.y, q.z)
      if (inside === null) inside = certifiedInside(tree, work, q, ray) ?? null
      // An unknown sign uses the unsigned upper bound, never an assumed inside.
      const distance = inside ? -hit.distance : hit.distance
      if (inside === null) { ambiguousSignQueries++; maxAmbiguousDistanceUpperMm = Math.max(maxAmbiguousDistanceUpperMm, distance) }
      if (inside === false) maxObservedOutsideMm = Math.max(maxObservedOutsideMm, distance)
      return distance
    }
    // If a translated subtriangle lies wholly inside the solid, every point
    // of its unshifted counterpart is at most the translation distance outside.
    // This handles long, nearly coplanar base facets without millions of tiny
    // covering balls. The SAT uses the same conservative axes as the broad pass.
    const scale = coordinateScale(work, source)
    const sat = triangleSeparation(scale), box = new THREE.Box3()
    const offsetNormal = new THREE.Vector3(), side = new THREE.Vector3(), corner = new THREE.Vector3()
    let translatedCovers = 0, translatedPairTests = 0
    const translatedInside = (p: Point, q: Point, r: Point) => {
      const delta = [offsetNormal.x, offsetNormal.y, offsetNormal.z]
      box.makeEmpty()
      for (const [i, vertex] of [p, q, r].entries()) {
        for (let k = 0; k < 3; k++) sat.b[3*i+k] = vertex[k] + delta[k]
        box.expandByPoint(corner.fromArray(sat.b, 3*i))
        // Bound the actual rounded displacement at each corner. Convex
        // interpolation gives the same bound throughout the triangle.
        if (Math.hypot(corner.x-vertex[0], corner.y-vertex[1], corner.z-vertex[2]) +
            ROUND_SLACK_MM + 32 * Number.EPSILON * scale > TOLERANCE_MM) return false
      }
      // BVH node boxes are Float32. Include their outward uncertainty and
      // the separation predicate's slack before rejecting a whole subtree.
      box.expandByScalar(ROUND_SLACK_MM + scale * 2 ** -22)
      const hitSurface = tree.shapecast({
        intersectsBounds: bounds => bounds.intersectsBox(box),
        intersectsTriangle: (_triangle, face) => {
          if (++translatedPairTests > MAX_PAIRS) return true
          sat.load(work, face, sat.a)
          return !sat.separated()
        },
      })
      return !hitSurface && signedDistance([sat.b[0], sat.b[1], sat.b[2]]) < -ROUND_SLACK_MM
    }
    const read = (vertex: number): Point => [source.positions[vertex * 3], source.positions[vertex * 3 + 1], source.positions[vertex * 3 + 2]]
    const midpoint = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
    // The separation proof excludes the complete closed target surface from
    // each of these source triangles. Adjacent separated triangles therefore
    // have the same inside/outside classification. One verified interior
    // witness classifies their whole connected region (including its edges).
    const regions = new Int32Array(source.positions.length / 3).fill(-1)
    const root = (v: number): number => {
      let r = v
      while (regions[r] >= 0) r = regions[r]
      while (v !== r) { const p = regions[v]; regions[v] = r; v = p }
      return r
    }
    const join = (a: number, b: number): void => {
      let r = root(a), s = root(b)
      if (r === s) return
      if (regions[r] > regions[s]) [r, s] = [s, r]
      regions[r] += regions[s]; regions[s] = r
    }
    for (let face = 0; face < source.indices.length / 3; face++) {
      if ((face & 8191) === 0) checkBudget()
      if (separation.unresolved.has(face)) continue
      const offset = face * 3, v = source.indices[offset]
      join(v, source.indices[offset + 1]); join(v, source.indices[offset + 2])
    }
    const interiorRegions = new Set<number>(), cached = new Map<number, number>()
    for (let face = 0; face < source.indices.length / 3; face++) {
      currentFace = face; faceStartQueries = queries
      if ((face & 8191) === 0) checkBudget()
      const vertex = source.indices[face * 3], a = read(vertex), b = read(source.indices[face * 3 + 1]), c = read(source.indices[face * 3 + 2])
      if (!separation.unresolved.has(face)) {
        const region = root(vertex)
        if (interiorRegions.has(region)) { separatedFaces++; coveredFaces++; continue }
        let distance = cached.get(vertex)
        if (distance === undefined) { distance = signedDistance(a); cached.set(vertex, distance) }
        if (distance >= -ROUND_SLACK_MM) distance = signedDistance([(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3])
        if (distance < -ROUND_SLACK_MM) { interiorRegions.add(region); separatedFaces++; coveredFaces++; continue }
      }
      offsetNormal.set(b[0]-a[0], b[1]-a[1], b[2]-a[2])
        .cross(side.set(c[0]-a[0], c[1]-a[1], c[2]-a[2])).normalize().multiplyScalar(-(TOLERANCE_MM - 2 * ROUND_SLACK_MM))
      const stack: Array<{ a: Point; b: Point; c: Point; depth: number }> = [{ a, b, c, depth: 0 }]
      let complete = true
      const witnessStart = witnesses.length
      while (stack.length) {
        const item = stack.pop()!, { a, b, c, depth } = item
        maxDepthReached = Math.max(maxDepthReached, depth)
        const center: Point = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3]
        const radius = Math.max(...[a, b, c].map(p => Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2])))
        const distance = signedDistance(center), upper = distance + radius + ROUND_SLACK_MM
        if (upper <= TOLERANCE_MM) { certifiedMaxOutsideMm = Math.max(certifiedMaxOutsideMm, upper); continue }
        // Distance to ONE fixed triangle is convex. If it bounds all three
        // source vertices, it bounds their entire convex hull. This preserves
        // continuous coverage across planar facets without micrometre grids.
        const nearestFace = hit.faceIndex, ix = work.indices, wp = work.positions
        nearTriangle.a.fromArray(wp, ix[nearestFace * 3] * 3)
        nearTriangle.b.fromArray(wp, ix[nearestFace * 3 + 1] * 3)
        nearTriangle.c.fromArray(wp, ix[nearestFace * 3 + 2] * 3)
        let facetUpper = 0
        for (const vertex of [a, b, c]) {
          nearVertex.set(...vertex); nearTriangle.closestPointToPoint(nearVertex, nearPoint)
          facetUpper = Math.max(facetUpper, nearVertex.distanceTo(nearPoint) + ROUND_SLACK_MM)
        }
        if (facetUpper <= TOLERANCE_MM) { facetCovers++; certifiedMaxOutsideMm = Math.max(certifiedMaxOutsideMm, facetUpper); continue }
        if (radius > .08 && translatedPairTests < MAX_PAIRS && translatedInside(a, b, c)) {
          translatedCovers++; certifiedMaxOutsideMm = Math.max(certifiedMaxOutsideMm, TOLERANCE_MM); continue
        }
        // Ask for correction before approaching the certification threshold.
        // This does NOT accept a weaker bound: the face stays incomplete, and
        // the next candidate must still pass every covering/separation proof.
        if (distance > TOLERANCE_MM / 2 || depth >= MAX_DEPTH) {
          witnesses.push(...center); complete = false
          if (witnesses.length - witnessStart >= 64 * 3) break
          continue
        }
        // Bisect the longest edge. Four-way subdivision wastes O(length²)
        // balls on thin caps even when their area is tiny. Both children still
        // cover the complete parent triangle, with no sampled-face shortcut.
        const points = [a, b, c], lengths = points.map((p, i) => Math.hypot(...p.map((value, axis) => value - points[(i + 1) % 3][axis])))
        const edge = lengths.indexOf(Math.max(...lengths)), p = points[edge], q = points[(edge + 1) % 3], opposite = points[(edge + 2) % 3]
        const mid = midpoint(p, q)
        stack.push({ a: p, b: mid, c: opposite, depth: depth + 1 }, { a: mid, b: q, c: opposite, depth: depth + 1 })
      }
      if (complete) coveredFaces++
    }
    return { witnesses: new Float32Array(witnesses), geometryValidation, metrics: { method: 'separation-and-signed-distance-covering-balls' as const,
      complete: coveredFaces === source.indices.length / 3, sourceFaces: source.indices.length / 3, coveredFaces, separatedFaces,
      unresolvedFaces: separation.unresolved.size, facetCovers, translatedCovers, translatedPairTests, toleranceMm: TOLERANCE_MM, certifiedMaxOutsideMm,
      maxObservedOutsideMm, ambiguousSignQueries, maxAmbiguousDistanceUpperMm,
      queries, maxQueries: MAX_CERTIFICATE_QUERIES, maxDepthReached, maxDepth: MAX_DEPTH,
      pairSlots: separation.pairSlots, testedPairs: separation.testedPairs, maxPairs: MAX_PAIRS,
      roundingSlackMm: ROUND_SLACK_MM, elapsedMs: performance.now() - started } }
  } finally { geometry.dispose(); sourceGeometry.dispose() }
}

/** A concentrated projection can fold a tiny voxel triangle. First damp only
 * conflicting vertices. Subsequent witness passes need outward clearance:
 * translate the affected patch by its strongest proposed displacement, then
 * include its neighbours if the transition still folds. A rigid translation
 * preserves the shape of each patch; FULL checks its boundary on every retry. */
function certifyProjection(mesh: MeshData, source: MeshData, prior: Float32Array, pass: number, checkBudget: () => void) {
  const adjustments: Array<{ method: string; pairs: number; vertices: number; maxAdjustmentMm: number }> = []
  for (;;) {
    checkBudget()
    try {
      return { certificate: certifyWorkContainment(mesh, source, checkBudget, true), adjustments }
    } catch (error) {
      const conflicts = (error as { geometryValidation?: ReturnType<typeof validateIntersections> }).geometryValidation
      if (!conflicts?.complete || !conflicts.pairs || conflicts.degenerateTriangles || conflicts.invalidTriangles || adjustments.length >= 4) throw error
      const groups = new Map<number, number>()
      const rootOf = (vertex: number): number => {
        let root = vertex
        while (groups.get(root) !== root) root = groups.get(root)!
        return root
      }
      for (const { faces } of conflicts.examples) {
        const first = mesh.indices[faces[0]*3]
        for (const face of faces) for (let corner = 0; corner < 3; corner++) {
          const vertex = mesh.indices[face*3+corner]
          if (!groups.has(vertex)) groups.set(vertex, vertex)
          groups.set(rootOf(vertex), rootOf(first))
        }
      }
      const proposed = mesh.positions.slice()
      const displacement = (vertex: number) => {
        const i = 3*vertex
        return Math.hypot(proposed[i]-prior[i], proposed[i+1]-prior[i+1], proposed[i+2]-prior[i+2])
      }
      const strongest = new Map<number, number>()
      for (const vertex of groups.keys()) {
        const root = rootOf(vertex), best = strongest.get(root)
        if (best === undefined || displacement(vertex) > displacement(best)) strongest.set(root, vertex)
      }
      const patch = new Map<number, number>()
      for (const vertex of groups.keys()) patch.set(vertex, strongest.get(rootOf(vertex))!)
      if (pass && adjustments.length) {
        for (let f = 0; f < mesh.indices.length; f += 3) {
          const triangle = mesh.indices.subarray(f, f+3)
          for (const vertex of triangle) if (groups.has(vertex)) {
            for (const neighbor of triangle) if (!groups.has(neighbor)) patch.set(neighbor, strongest.get(rootOf(vertex))!)
          }
        }
      }
      let maxAdjustmentMm = 0
      for (const [vertex, strongestVertex] of patch) {
        const i = 3*vertex, ref = 3*strongestVertex
        for (let axis = 0; axis < 3; axis++) mesh.positions[i+axis] = pass
          ? prior[i+axis] + (proposed[ref+axis] - prior[ref+axis])
          : (proposed[i+axis] + prior[i+axis]) / 2
        maxAdjustmentMm = Math.max(maxAdjustmentMm, Math.hypot(
          mesh.positions[i]-proposed[i], mesh.positions[i+1]-proposed[i+1], mesh.positions[i+2]-proposed[i+2]))
      }
      if (!maxAdjustmentMm) throw error
      adjustments.push({ method: pass ? 'local-translation' : 'local-damping', pairs: conflicts.pairs, vertices: patch.size, maxAdjustmentMm })
    }
  }
}

/** Adjust only the NEW voxel mesh. Connectivity is unchanged, and each vertex
 * may move by at most one voxel-cell diagonal from its initial reconstruction.
 * Thus corresponding points on every output face have the same displacement
 * bound. Original is never changed and no exact Boolean introduces sliver faces.
 * Sampling proposes corrections; only FULL + whole-surface coverage accept. */
export function preserveWorkContainment(input: MeshData, source: MeshData, voxelMm: number, checkBudget: () => void) {
  const started = performance.now(), mesh = { positions: input.positions.slice(), indices: input.indices }
  const maxDisplacementMm = Math.sqrt(3) * voxelMm, passes: Array<Record<string, unknown>> = []
  // Correction proposals follow triangle shape. A barycentric n*n grid is
  // suitable for ordinary facets, but catastrophically oversamples long, thin
  // caps; those use rows sized by physical altitude and row length instead.
  // The bounded proposal list may stop; ALL original vertices and ALL source
  // faces in the independent certificate remain mandatory.
  const sourceVertices = source.positions.length / 3
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), cross = new THREE.Vector3()
  const proposalFaceStride = containmentProposalStride(source.indices.length / 3)
  const faceShapes: Array<{ face: number; longest: number; altitude: number }> = []
  for (let face = 0; face < source.indices.length; face += 3 * proposalFaceStride) {
    if ((face & 8191) === 0) checkBudget()
    a.fromArray(source.positions, source.indices[face] * 3); b.fromArray(source.positions, source.indices[face + 1] * 3); c.fromArray(source.positions, source.indices[face + 2] * 3)
    const longest = Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a))
    const altitude = cross.copy(b).sub(a).cross(new THREE.Vector3().copy(c).sub(a)).length() / longest
    faceShapes.push({ face, longest, altitude })
  }
  // Every original vertex is already mandatory in baseSamples. Repeating its
  // three face corners wastes the proposal budget on densely tessellated scans,
  // starving the long cap interiors that actually need correction.
  const countProposals = (spacing: number) => faceShapes.reduce((total, { longest, altitude }) => {
    if (altitude / longest >= .1) { const steps = Math.max(1, Math.ceil(longest / spacing)); return total + (steps + 1) * (steps + 2) / 2 - 3 }
    const rows = Math.max(1, Math.ceil(altitude / spacing))
    let count = 1 // apex, once
    for (let row = 0; row < rows; row++) count += Math.max(1, Math.ceil(longest * (1 - row / rows) / spacing)) + 1
    return total + count - 3
  }, 0)
  let proposalSpacingMm = voxelMm / 2, estimatedProposals = countProposals(proposalSpacingMm)
  while (estimatedProposals > MAX_QUERIES) {
    checkBudget()
    proposalSpacingMm *= Math.max(1.1, Math.sqrt(estimatedProposals / MAX_QUERIES))
    estimatedProposals = countProposals(proposalSpacingMm)
  }
  // Write directly to the Float32 array consumed by the BVH. The planner
  // already counts the points, so neither a growing JS array nor a copy is needed.
  const sampleStorage = new Float32Array(3 * estimatedProposals + source.positions.length)
  let proposedCoordinates = 0
  let thinFaces = 0, proposalBudgetReached = false
  const add = (x: number, y: number, z: number) => {
    if (proposedCoordinates >= 3 * estimatedProposals) { proposalBudgetReached = true; return false }
    sampleStorage[proposedCoordinates++] = x
    sampleStorage[proposedCoordinates++] = y
    sampleStorage[proposedCoordinates++] = z
    return true
  }
  for (const { face } of faceShapes) {
    if ((face & 8191) === 0) checkBudget()
    a.fromArray(source.positions, source.indices[face] * 3); b.fromArray(source.positions, source.indices[face + 1] * 3); c.fromArray(source.positions, source.indices[face + 2] * 3)
    const lengths = [a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)], longest = Math.max(...lengths)
    const doubleArea = cross.copy(b).sub(a).cross(new THREE.Vector3().copy(c).sub(a)).length()
    const altitude = doubleArea / longest, spacing = proposalSpacingMm
    if (altitude / longest >= .1) {
      const steps = Math.max(1, Math.ceil(longest / spacing))
      for (let i = 0; i <= steps && !proposalBudgetReached; i++) for (let j = 0; j <= steps - i; j++) {
        if ((i === 0 && (j === 0 || j === steps)) || i === steps) continue
        const u = i / steps, v = j / steps, w = 1 - u - v
        if (!add(a.x * u + b.x * v + c.x * w, a.y * u + b.y * v + c.y * w, a.z * u + b.z * v + c.z * w)) break
      }
    } else {
      thinFaces++
      const points = [a, b, c], edge = lengths.indexOf(longest), p = points[edge], q = points[(edge + 1) % 3], apex = points[(edge + 2) % 3]
      const rows = Math.max(1, Math.ceil(altitude / spacing))
      for (let row = 0; row <= rows && !proposalBudgetReached; row++) {
        if (row === rows) break // the apex is already a mandatory source vertex
        const v = row / rows, columns = Math.max(1, Math.ceil(longest * (1 - v) / spacing))
        for (let col = 0; col <= columns; col++) {
          if (row === 0 && (col === 0 || col === columns)) continue
          const u = col / columns
          if (!add((1-v)*((1-u)*p.x+u*q.x)+v*apex.x, (1-v)*((1-u)*p.y+u*q.y)+v*apex.y, (1-v)*((1-u)*p.z+u*q.z)+v*apex.z)) break
        }
      }
    }
  }
  const baseSamples = sampleStorage.subarray(0, proposedCoordinates + source.positions.length)
  baseSamples.set(source.positions, proposedCoordinates)
  const proposalsMs = performance.now() - started
  let samples = baseSamples, measuredMaxDisplacementMm = 0
  for (let pass = 0; pass < 4; pass++) {
    checkBudget()
    const beforeProjection = mesh.positions.slice()
    const projectionStarted = performance.now()
    const projection = enforceContainment(mesh, samples, [], undefined,
      { toleranceMm: ROUND_SLACK_MM, maxDistanceMm: Infinity, paddingMm: .005, useFaceNormal: true, checkBudget })
    const projectionMs = performance.now() - projectionStarted
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const distance = Math.hypot(mesh.positions[i] - input.positions[i], mesh.positions[i + 1] - input.positions[i + 1], mesh.positions[i + 2] - input.positions[i + 2])
      measuredMaxDisplacementMm = Math.max(measuredMaxDisplacementMm, distance)
    }
    if (measuredMaxDisplacementMm > maxDisplacementMm) throw Object.assign(new Error('La corrección de contención supera una diagonal de voxel.'), { measuredMaxDisplacementMm, maxDisplacementMm, passes })
    const { certificate, adjustments } = certifyProjection(mesh, source, beforeProjection, pass, checkBudget)
    for (let i = 0; i < mesh.positions.length; i += 3) {
      measuredMaxDisplacementMm = Math.max(measuredMaxDisplacementMm, Math.hypot(
        mesh.positions[i] - input.positions[i], mesh.positions[i+1] - input.positions[i+1], mesh.positions[i+2] - input.positions[i+2]))
    }
    if (measuredMaxDisplacementMm > maxDisplacementMm) throw new Error('La corrección de contención supera una diagonal de voxel.')
    passes.push({ projection, projectionMs, adjustments, certificate: certificate.metrics })
    if (certificate.metrics.complete) return { mesh, geometryValidation: certificate.geometryValidation, metrics: { method: 'bounded-voxel-vertex-projection' as const,
      connectivityPreserved: true, inputBooleanPerformed: false, maxDisplacementMm, measuredMaxDisplacementMm,
      proposals: { sourceVertices, thinFaces, proposalBudgetReached, additionalPoints: proposedCoordinates / 3,
        initialPoints: baseSamples.length / 3, maxAdditionalPoints: MAX_QUERIES, proposalFaceStride, proposalSpacingMm, estimatedProposals, elapsedMs: proposalsMs },
      passes, certificate: certificate.metrics, elapsedMs: performance.now() - started } }
    // Retry only the uncovered witnesses. Initial proposals are not evidence of
    // coverage, and moving these vertices may affect previously covered faces:
    // the next FULL + whole-source certificate still rechecks every triangle.
    samples = certificate.witnesses
  }
  throw Object.assign(new Error('No se pudo certificar la contención completa de Original en Trabajo.'), { passes })
}
