// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'

export type MeshData = { positions: Float32Array; indices: Uint32Array }
export type IntersectionOptions = {
  /** Absolute geometric tolerance in model units (mm). */
  tolerance?: number
  /** Examine pairs with at least one triangle >= this ORIGINAL triangle index.
   * Only valid as a complete incremental check when earlier triangles are unchanged and validated. */
  firstNewTriangle?: number
  /** Check pairs touching these ORIGINAL face IDs. Includes affected-affected pairs.
   * This is a local candidate check, never a whole-mesh certificate. Cannot be
   * combined with firstNewTriangle or context. Every call builds fresh BVHs. */
  affectedFaces?: Uint32Array
  /** Stop after this many invalid pairs. Report.complete then becomes false. */
  maxPairs?: number
  maxExamples?: number
  /** Operation-scoped immutable scan BVH. Dispose after the candidate search. */
  context?: IntersectionContext
}
export type IntersectionExample = { faces: [number, number]; kind: 'coplanar-area' | 'noncoplanar' | 'contact'; sharedVertices: number }
export type IntersectionReport = {
  /** `valid` is always false for affected-face checks; callers must reconcile
   * unchanged conflicts and run a full validation before accepting a mesh. */
  scope: 'full' | 'appended' | 'affected'
  valid: boolean; complete: boolean; pairs: number; coplanarPairs: number; contactPairs: number
  degenerateTriangles: number; invalidTriangles: number; examples: IntersectionExample[]
  testedPairs: number; tolerance: number; firstNewTriangle: number; ms: number
}

type V = THREE.Vector3
type P2 = [number, number]
const cross2 = (a: P2, b: P2, p: P2): number => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])

/** Convex intersection polygon, including lower dimensional contact. Coordinates are
 * projected along the dominant normal component; clipping uses exact halfspaces,
 * while the final geometric decision uses the declared tolerance. */
function coplanarIntersection(a: V[], b: V[], nx: number, ny: number, nz: number): { polygon: P2[]; axis: number; area: number } {
  const axis = Math.abs(nx) >= Math.abs(ny) && Math.abs(nx) >= Math.abs(nz) ? 0 : Math.abs(ny) >= Math.abs(nz) ? 1 : 2
  const project = (p: V): P2 => axis === 0 ? [p.y, p.z] : axis === 1 ? [p.x, p.z] : [p.x, p.y]
  let polygon = a.map(project)
  const clip = b.map(project), sign = cross2(clip[0], clip[1], clip[2]) >= 0 ? 1 : -1
  for (let e = 0; e < 3 && polygon.length; e++) {
    const result: P2[] = [], u = clip[e], v = clip[(e + 1) % 3]
    for (let i = 0; i < polygon.length; i++) {
      const p = polygon[i], q = polygon[(i + 1) % polygon.length]
      const dp = sign * cross2(u, v, p), dq = sign * cross2(u, v, q)
      if (dp >= 0) result.push(p)
      if ((dp < 0 && dq > 0) || (dp > 0 && dq < 0)) {
        const t = dp / (dp - dq)
        result.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t])
      }
    }
    polygon = result
  }
  let twiceArea = 0
  if (polygon.length >= 3) for (let i = 1; i < polygon.length - 1; i++) twiceArea += cross2(polygon[0], polygon[i], polygon[i + 1])
  const normalComponent = Math.abs(axis === 0 ? nx : axis === 1 ? ny : nz)
  return { polygon, axis, area: Math.abs(twiceArea) / (2 * normalComponent) }
}

function pointSegmentDistanceSq(p: V, a: V, b: V): number {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z
  const l2 = dx * dx + dy * dy + dz * dz
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy + (p.z - a.z) * dz) / l2)) : 0
  return (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2 + (p.z - a.z - t * dz) ** 2
}

/** Returns the interval where a triangle meets a plane, parameterized on direction.
 * The first cut point also locates the actual 3D intersection line. */
function planeCut(points: V[], distances: number[], direction: V, tolerance: number): { lo: number; hi: number; anchor: V } | null {
  let lo = Infinity, hi = -Infinity, anchor: V | null = null
  const add = (p: V): void => { const t = p.dot(direction); lo = Math.min(lo, t); hi = Math.max(hi, t); if (!anchor) anchor = p }
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3, da = distances[i], db = distances[j]
    // Broad geometric tolerance must NOT widen this cut: a nearly coplanar vertex
    // is not on the intersection line and can invent long segments in skinny faces.
    if (Math.abs(da) <= tolerance * 1e-6) add(points[i])
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) add(points[i].clone().lerp(points[j], da / (da - db)))
  }
  return anchor ? { lo, hi, anchor } : null
}

type TreeData = { geometry: THREE.BufferGeometry; bvh: MeshBVH; boundsPadding: number }
function padBounds(tree: TreeData, tolerance: number): void {
  if (tolerance <= tree.boundsPadding) return
  const delta = tolerance - tree.boundsPadding
  // Narrow-phase contact/coplanarity uses tolerance, so broad-phase bounds must
  // include it too. Otherwise a new partition can prune a near-coplanar pair
  // that the same-leaf full traversal examined. The float32 margin rounds OUT.
  tree.bvh.traverse((_depth, _leaf, data) => {
    // Pinned three-mesh-bvh 0.7.8 passes a live Float32Array; its declaration
    // incorrectly calls that view an ArrayBuffer.
    const bounds = data as unknown as Float32Array
    for (let axis = 0; axis < 3; axis++) {
      bounds[axis] -= delta + Math.abs(bounds[axis]) * 2 ** -23
      bounds[axis + 3] += delta + Math.abs(bounds[axis + 3]) * 2 ** -23
    }
    return false
  })
  tree.boundsPadding = tolerance
}

type ExactV = [bigint, bigint, bigint]
const exactBits = new DataView(new ArrayBuffer(8))
/** Float32 coordinates are dyadic: multiplying by 2^149 is an exact integer,
 * including subnormals. Used only for ambiguous, nearly coplanar adjacency. */
function exactCoordinate(value: number): bigint {
  exactBits.setFloat32(0, value)
  const bits = exactBits.getUint32(0), exponent = (bits >>> 23) & 255, fraction = bits & 0x7fffff
  const magnitude = exponent ? BigInt(fraction | 0x800000) << BigInt(exponent - 1) : BigInt(fraction)
  return bits >>> 31 ? -magnitude : magnitude
}
const exactPoint = (p: V): ExactV => [exactCoordinate(p.x), exactCoordinate(p.y), exactCoordinate(p.z)]
const exactSub = (a: ExactV, b: ExactV): ExactV => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const exactCross = (a: ExactV, b: ExactV): ExactV => [a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]]
const exactDot = (a: ExactV, b: ExactV): bigint => a[0]*b[0] + a[1]*b[1] + a[2]*b[2]

/** Distinct planes through a shared vertex cut each triangle into a ray from
 * that vertex. Exact determinants decide its direction and rational endpoint;
 * no small-angle normalization or approximate plane cuts are needed. */
function exactAdjacentIntersection(ap: V[], bp: V[], shared: V[], sharedCount: number, tolerance: number): 'coplanar' | 'clear' | 'crossing' {
  // Common axis-aligned planes are exactly coplanar without any BigInt work.
  for (const axis of ['x', 'y', 'z'] as const) {
    if (ap.every(v => v[axis] === ap[0][axis]) && bp.every(v => v[axis] === ap[0][axis])) return 'coplanar'
  }
  const origin = exactPoint(shared[0]), a = ap.map(p => exactSub(exactPoint(p), origin)), b = bp.map(p => exactSub(exactPoint(p), origin))
  const na = exactCross(exactSub(a[1], a[0]), exactSub(a[2], a[0]))
  const nb = exactCross(exactSub(b[1], b[0]), exactSub(b[2], b[0])), direction = exactCross(na, nb)
  if (direction.every(v => v === 0n)) return 'coplanar'
  // Distinct planes sharing an edge meet only on that edge's supporting line.
  if (sharedCount === 2) return 'clear'
  const ray = (points: ExactV[], normal: ExactV): { numerator: ExactV; denominator: bigint } | null => {
    const other = points.filter(p => p.some(v => v !== 0n)), u = other[0], v = other[1]
    const du = exactDot(u, normal), dv = exactDot(v, normal)
    if ((du > 0n && dv > 0n) || (du < 0n && dv < 0n)) return null
    if (du === 0n) return { numerator: u, denominator: 1n }
    if (dv === 0n) return { numerator: v, denominator: 1n }
    const sign = dv - du > 0n ? 1n : -1n
    return { numerator: u.map((value, k) => sign * (dv * value - du * v[k])) as ExactV, denominator: sign * (dv - du) }
  }
  const ra = ray(a, nb), rb = ray(b, na)
  if (!ra || !rb) return 'clear'
  if (exactDot(ra.numerator, direction) * exactDot(rb.numerator, direction) <= 0n) return 'clear'
  // Keep the existing shared-vertex tolerance. Compare rational squared lengths
  // to the EXACT binary64 tolerance, in the same 2^-149 coordinate units.
  exactBits.setFloat64(0, tolerance)
  const hi = exactBits.getUint32(0), lo = exactBits.getUint32(4), exponent = (hi >>> 20) & 2047
  const fraction = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo)
  const significand = exponent ? fraction | (1n << 52n) : fraction
  const shift = 2 * ((exponent ? exponent - 1075 : -1074) + 149)
  const beyondTolerance = (r: NonNullable<ReturnType<typeof ray>>): boolean => {
    const lengthSquared = exactDot(r.numerator, r.numerator), radius = r.denominator * significand
    return shift >= 0 ? lengthSquared > (radius * radius << BigInt(shift)) :
      (lengthSquared << BigInt(-shift)) > radius * radius
  }
  return beyondTolerance(ra) && beyondTolerance(rb) ? 'crossing' : 'clear'
}
function makeTree(positions: Float32Array, indices: Uint32Array, tolerance = 0): TreeData {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  const tree = { geometry, bvh: new MeshBVH(geometry, { indirect: true, maxLeafTris: 8 }), boundsPadding: 0 }
  padBounds(tree, tolerance)
  return tree
}

type FaceAnalysis = { normals: Float64Array; bad: Uint8Array; degenerateTriangles: number; invalidTriangles: number }
/** Keep exactly the same face predicate for fresh meshes and cached prefixes. */
function analyzeFaces(mesh: MeshData, tolerance: number, normals: Float64Array, bad: Uint8Array, first = 0): Pick<FaceAnalysis, 'degenerateTriangles' | 'invalidTriangles'> {
  const { positions, indices } = mesh, count = Math.floor(indices.length / 3), vertexCount = positions.length / 3
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), ab = new THREE.Vector3(), ac = new THREE.Vector3()
  let degenerateTriangles = 0, invalidTriangles = 0
  for (let f = first; f < count; f++) {
    const ids = [indices[f * 3], indices[f * 3 + 1], indices[f * 3 + 2]]
    if (ids.some(id => id >= vertexCount || !Number.isFinite(positions[id * 3]) || !Number.isFinite(positions[id * 3 + 1]) || !Number.isFinite(positions[id * 3 + 2]))) {
      invalidTriangles++; bad[f] = 1; continue
    }
    a.fromArray(positions, ids[0] * 3); b.fromArray(positions, ids[1] * 3); c.fromArray(positions, ids[2] * 3)
    ab.subVectors(b, a); ac.subVectors(c, a)
    const longest = Math.sqrt(Math.max(ab.lengthSq(), ac.lengthSq(), b.distanceToSquared(c)))
    ab.cross(ac)
    if (longest <= tolerance || ab.length() <= tolerance * longest) { degenerateTriangles++; bad[f] = 1; continue }
    ab.normalize().toArray(normals, f * 3)
  }
  return { degenerateTriangles, invalidTriangles }
}

/** Snapshot scoped to a single operation. No global cache or live source references.
 * Candidate calls compare the prefix to this snapshot, so edits cannot reuse a stale BVH. */
export class IntersectionContext {
  private data: (TreeData & MeshData) | null
  private faceAnalysis: (FaceAnalysis & { tolerance: number }) | null = null
  constructor(source: MeshData) {
    const positions = source.positions.slice(), indices = source.indices.slice()
    if (!indices.length || indices.length % 3 || positions.length % 3 ||
      indices.some(id => id >= positions.length / 3 || !Number.isFinite(positions[id * 3]) ||
        !Number.isFinite(positions[id * 3 + 1]) || !Number.isFinite(positions[id * 3 + 2]))) {
      throw new Error('Invalid intersection context source')
    }
    this.data = { positions, indices, ...makeTree(positions, indices) }
  }
  /** Internal checked access. Prefix identity is checked by content, never by buffer identity. */
  checked(mesh: MeshData, firstNewTriangle: number): TreeData {
    const data = this.data
    if (!data) throw new Error('Intersection context has been disposed')
    if (firstNewTriangle * 3 !== data.indices.length || mesh.indices.length < data.indices.length ||
      mesh.positions.length < data.positions.length) throw new Error('Intersection context prefix mismatch')
    for (let i = 0; i < data.indices.length; i++) if (mesh.indices[i] !== data.indices[i]) throw new Error('Intersection context indices changed')
    for (let i = 0; i < data.positions.length; i++) if (!Object.is(mesh.positions[i], data.positions[i])) throw new Error('Intersection context positions changed')
    return data
  }
  /** Copy private face data only after checking the complete immutable prefix.
   * Retain one tolerance entry; changing tolerance replaces it rather than growing a cache. */
  checkedAnalysis(mesh: MeshData, firstNewTriangle: number, tolerance: number, normals: Float64Array, bad: Uint8Array):
    { tree: TreeData; degenerateTriangles: number; invalidTriangles: number } {
    const tree = this.checked(mesh, firstNewTriangle)
    if (!this.faceAnalysis || this.faceAnalysis.tolerance !== tolerance) {
      const source = this.data!, prefixNormals = new Float64Array(source.indices.length), prefixBad = new Uint8Array(source.indices.length / 3)
      this.faceAnalysis = { tolerance, normals: prefixNormals, bad: prefixBad, ...analyzeFaces(source, tolerance, prefixNormals, prefixBad) }
    }
    const cached = this.faceAnalysis
    normals.set(cached.normals); bad.set(cached.bad)
    return { tree, degenerateTriangles: cached.degenerateTriangles, invalidTriangles: cached.invalidTriangles }
  }
  dispose(): void {
    this.data?.geometry.dispose()
    this.data = null
    this.faceAnalysis = null
  }
}

export function createIntersectionContext(source: MeshData): IntersectionContext {
  return new IntersectionContext(source)
}

/** BVH broad phase; does not skip shared vertices or coplanar overlaps. Input buffers
 * remain untouched (indirect BVH preserves triangle order). This is a floating point
 * geometric validator with explicit tolerance, not an exact arithmetic certificate. */
export function validateIntersections(mesh: MeshData, options: IntersectionOptions = {}): IntersectionReport {
  const start = performance.now(), tolerance = options.tolerance ?? 1e-6
  if (!(tolerance > 0) || !Number.isFinite(tolerance)) throw new Error('Invalid geometric tolerance')
  const affectedMode = options.affectedFaces !== undefined
  if (affectedMode && (options.firstNewTriangle !== undefined || options.context !== undefined)) {
    throw new Error('Affected faces cannot be combined with appended-triangle validation or its context')
  }
  const firstNewTriangle = Math.max(0, Math.floor(options.firstNewTriangle ?? 0)), maxPairs = Math.max(1, options.maxPairs ?? Infinity)
  const report: IntersectionReport = { scope: affectedMode ? 'affected' : firstNewTriangle > 0 ? 'appended' : 'full', valid: false, complete: true, pairs: 0, coplanarPairs: 0, contactPairs: 0, degenerateTriangles: 0,
    invalidTriangles: 0, examples: [], testedPairs: 0, tolerance, firstNewTriangle, ms: 0 }
  const { positions, indices } = mesh, count = Math.floor(indices.length / 3)
  let affected: Uint8Array | undefined
  if (affectedMode) {
    affected = new Uint8Array(count)
    for (const face of options.affectedFaces!) {
      if (!Number.isInteger(face) || face < 0 || face >= count) throw new Error('Invalid affected face index')
      affected[face] = 1
    }
  }
  const normals = new Float64Array(count * 3), bad = new Uint8Array(count)
  if (indices.length % 3 || positions.length % 3) report.invalidTriangles++
  const prefix = options.context?.checkedAnalysis(mesh, firstNewTriangle, tolerance, normals, bad)
  const suffix = analyzeFaces(mesh, tolerance, normals, bad, prefix ? firstNewTriangle : 0)
  report.degenerateTriangles = (prefix?.degenerateTriangles ?? 0) + suffix.degenerateTriangles
  report.invalidTriangles += (prefix?.invalidTriangles ?? 0) + suffix.invalidTriangles
  if (report.invalidTriangles) { report.ms = performance.now() - start; return report }
  // Each limit selects an existing Float32 coordinate, so storing it as Float32
  // is exact. Keep tolerance OUT of this array: max + tolerance must still be
  // evaluated in Number precision, exactly as the former per-pair predicate.
  // Invocation-local data cannot outlive a candidate or reuse edited positions.
  const bounds = new Float32Array(count * 6)
  for (let face = 0; face < count; face++) {
    if (bad[face]) continue
    const a = indices[face * 3] * 3, b = indices[face * 3 + 1] * 3, c = indices[face * 3 + 2] * 3
    for (let axis = 0; axis < 3; axis++) {
      bounds[face * 6 + axis] = Math.min(positions[a + axis], positions[b + axis], positions[c + axis])
      bounds[face * 6 + axis + 3] = Math.max(positions[a + axis], positions[b + axis], positions[c + axis])
    }
  }
  const separated = (a: number, b: number): boolean =>
    bounds[a + 3] + tolerance < bounds[b] || bounds[b + 3] + tolerance < bounds[a] ||
    bounds[a + 4] + tolerance < bounds[b + 1] || bounds[b + 4] + tolerance < bounds[a + 1] ||
    bounds[a + 5] + tolerance < bounds[b + 2] || bounds[b + 5] + tolerance < bounds[a + 2]
  // A context is never assumed valid merely because its buffers look similar.
  const cachedScan = prefix?.tree
  if (cachedScan) padBounds(cachedScan, tolerance)
  const n1 = new THREE.Vector3(), n2 = new THREE.Vector3(), direction = new THREE.Vector3(), p = new THREE.Vector3()
  const ap: V[] = [], bp: V[] = [], shared: V[] = [p, p, p]
  let sharedCount = 0
  const d1 = [0, 0, 0], d2 = [0, 0, 0]
  const allowed = (point: V): boolean => sharedCount === 1 ? point.distanceToSquared(shared[0]) <= tolerance ** 2
    : sharedCount === 2 ? pointSegmentDistanceSq(point, shared[0], shared[1]) <= tolerance ** 2 : false
  const invalid = (i: number, j: number, kind: IntersectionExample['kind'], shared: number): boolean => {
    report.pairs++; if (kind === 'coplanar-area') report.coplanarPairs++; if (kind === 'contact') report.contactPairs++
    if (report.examples.length < (options.maxExamples ?? 20)) report.examples.push({ faces: [i, j], kind, sharedVertices: shared })
    if (report.pairs >= maxPairs) { report.complete = false; return true }
    return false
  }
  // Keep the narrow-phase predicate identical for full and incremental validation.
  const testPair = (t1: THREE.Triangle, t2: THREE.Triangle, i: number, j: number): boolean => {
    // Tree partitions can visit a pair in either order. A canonical input order
    // keeps near-coplanar floating-point decisions identical for every scope.
    if (i > j) return testPair(t2, t1, j, i)
    // Only this synchronous invocation owns the scratch arrays. Canonical pair
    // recursion above happens before filling them; geometric helpers consume
    // their values synchronously and do not retain the arrays between pairs.
    ap[0] = t1.a; ap[1] = t1.b; ap[2] = t1.c
    bp[0] = t2.a; bp[1] = t2.b; bp[2] = t2.c
    report.testedPairs++
    sharedCount = 0
    for (let u = 0; u < 3; u++) for (let v = 0; v < 3; v++) if (indices[i * 3 + u] === indices[j * 3 + v]) shared[sharedCount++] = ap[u]
    n1.fromArray(normals, i * 3); n2.fromArray(normals, j * 3)
    for (let vertex = 0; vertex < 3; vertex++) {
      const v = bp[vertex]
      d1[vertex] = n1.x * (v.x - ap[0].x) + n1.y * (v.y - ap[0].y) + n1.z * (v.z - ap[0].z)
    }
    for (let vertex = 0; vertex < 3; vertex++) {
      const v = ap[vertex]
      d2[vertex] = n2.x * (v.x - bp[0].x) + n2.y * (v.y - bp[0].y) + n2.z * (v.z - bp[0].z)
    }
    if ((d1[0] > tolerance && d1[1] > tolerance && d1[2] > tolerance) ||
        (d1[0] < -tolerance && d1[1] < -tolerance && d1[2] < -tolerance) ||
        (d2[0] > tolerance && d2[1] > tolerance && d2[2] > tolerance) ||
        (d2[0] < -tolerance && d2[1] < -tolerance && d2[2] < -tolerance)) return false
    direction.crossVectors(n1, n2)
    if (direction.lengthSq() < 1e-14 &&
        Math.abs(d1[0]) <= tolerance && Math.abs(d1[1]) <= tolerance && Math.abs(d1[2]) <= tolerance &&
        Math.abs(d2[0]) <= tolerance && Math.abs(d2[1]) <= tolerance && Math.abs(d2[2]) <= tolerance) {
      if (sharedCount === 1 || sharedCount === 2) {
        const exact = exactAdjacentIntersection(ap, bp, shared, sharedCount, tolerance)
        if (exact === 'clear') return false
        if (exact === 'crossing') return invalid(i, j, 'noncoplanar', sharedCount)
      }
      const result = coplanarIntersection(ap, bp, n1.x, n1.y, n1.z)
      if (result.area > tolerance * tolerance) return invalid(i, j, 'coplanar-area', sharedCount)
      for (const point of result.polygon) {
        if (result.axis === 0) p.set(ap[0].x - (n1.y * (point[0] - ap[0].y) + n1.z * (point[1] - ap[0].z)) / n1.x, point[0], point[1])
        else if (result.axis === 1) p.set(point[0], ap[0].y - (n1.x * (point[0] - ap[0].x) + n1.z * (point[1] - ap[0].z)) / n1.y, point[1])
        else p.set(point[0], point[1], ap[0].z - (n1.x * (point[0] - ap[0].x) + n1.y * (point[1] - ap[0].y)) / n1.z)
        if (!allowed(p)) return invalid(i, j, 'contact', sharedCount)
      }
      return false
    }
    if (direction.lengthSq() < 1e-24) return false // separated parallel planes
    // Two distinct planes intersect on their common edge's supporting line.
    // Nondegenerate triangles restrict that line to precisely the shared edge.
    if (sharedCount === 2) return false
    direction.normalize()
    const cut1 = planeCut(ap, d2, direction, tolerance), cut2 = planeCut(bp, d1, direction, tolerance)
    if (!cut1 || !cut2) return false
    const lo = Math.max(cut1.lo, cut2.lo), hi = Math.min(cut1.hi, cut2.hi)
    if (hi < lo) return false
    // A shared vertex locates the exact intersection line more accurately than an
    // independently interpolated cut of two almost parallel triangle planes.
    const anchor = sharedCount === 1 ? shared[0] : cut1.anchor
    const origin = anchor.dot(direction)
    p.copy(anchor).addScaledVector(direction, lo - origin)
    if (!allowed(p)) return invalid(i, j, hi - lo > tolerance ? 'noncoplanar' : 'contact', sharedCount)
    p.copy(anchor).addScaledVector(direction, hi - origin)
    if (!allowed(p)) return invalid(i, j, hi - lo > tolerance ? 'noncoplanar' : 'contact', sharedCount)
    return false
  }
  const split = Number.isNaN(firstNewTriangle) ? 0 : Math.min(firstNewTriangle, count)
  const identity = new THREE.Matrix4()
  const triangle1 = new THREE.Triangle(), triangle2 = new THREE.Triangle()
  const loadTriangle = (triangle: THREE.Triangle, face: number): void => {
    triangle.a.fromArray(positions, indices[face * 3] * 3)
    triangle.b.fromArray(positions, indices[face * 3 + 1] * 3)
    triangle.c.fromArray(positions, indices[face * 3 + 2] * 3)
  }
  // Preserve bvhcast's leaf and pair order, but reject self/mirrored pairs
  // before loading their triangles. All trees already use these same model
  // coordinates, so the per-triangle identity transform is unnecessary.
  // Range callbacks alone are intentional: returning false means continue,
  // without the library falling back to its duplicate triangle iteration.
  const castPairs = (left: TreeData, right: TreeData, leftFace: (id: number) => number,
    rightFace: (id: number) => number, self = false): boolean => left.bvh.bvhcast(right.bvh, identity, {
      intersectsRanges(offset1, count1, offset2, count2) {
        for (let treeJ = offset2; treeJ < offset2 + count2; treeJ++) {
          const end = self ? Math.min(offset1 + count1, treeJ) : offset1 + count1
          if (end <= offset1) continue
          const j = rightFace(treeJ)
          if (bad[j]) continue
          let loadedRight = false
          for (let treeI = offset1; treeI < end; treeI++) {
            const i = leftFace(treeI)
            // Same rejection and pair order as testPair, before loading points.
            if ((i < firstNewTriangle && j < firstNewTriangle) || bad[i] || separated(i * 6, j * 6)) continue
            if (!loadedRight) { loadTriangle(triangle2, j); loadedRight = true }
            loadTriangle(triangle1, i)
            if (testPair(triangle1, triangle2, i, j)) return true
          }
        }
        return false
      },
    })
  if (affected) {
    let affectedCount = 0
    for (const flag of affected) affectedCount += flag
    const affectedIds = new Uint32Array(affectedCount), staticIds = new Uint32Array(count - affectedCount)
    for (let f = 0, movingId = 0, fixedId = 0; f < count; f++) {
      if (affected[f]) affectedIds[movingId++] = f
      else staticIds[fixedId++] = f
    }
    if (affectedIds.length) {
      const partitionIndices = (faces: Uint32Array): Uint32Array => {
        const result = new Uint32Array(faces.length * 3)
        for (let i = 0; i < faces.length; i++) for (let j = 0; j < 3; j++) result[i * 3 + j] = indices[faces[i] * 3 + j]
        return result
      }
      // Trees share only this call's candidate positions. No cross-candidate cache
      // can retain coordinates from a previous accepted or rejected movement.
      const moving = makeTree(positions, partitionIndices(affectedIds), tolerance)
      let fixed: TreeData | undefined
      try {
        fixed = staticIds.length ? makeTree(positions, partitionIndices(staticIds), tolerance) : undefined
        const movingFace = (id: number) => affectedIds[moving.bvh.resolveTriangleIndex(id)]
        const stopped = fixed && castPairs(fixed, moving, id => staticIds[fixed!.bvh.resolveTriangleIndex(id)], movingFace)
        if (!stopped) castPairs(moving, moving, movingFace, movingFace, true)
      } finally {
        fixed?.geometry.dispose()
        moving.geometry.dispose()
      }
    }
  } else if (split === 0) {
    const tree = makeTree(positions, indices, tolerance)
    try {
      const face = (id: number) => tree.bvh.resolveTriangleIndex(id)
      castPairs(tree, tree, face, face, true)
    } finally { tree.geometry.dispose() }
  } else if (split < count) {
    const scan = cachedScan ?? makeTree(positions, indices.subarray(0, split * 3), tolerance)
    const added = makeTree(positions, indices.subarray(split * 3), tolerance)
    try {
      // No scan-scan BVH traversal: these pairs are excluded by the incremental contract.
      const addedFace = (id: number) => split + added.bvh.resolveTriangleIndex(id)
      const stopped = castPairs(scan, added, id => scan.bvh.resolveTriangleIndex(id), addedFace)
      if (!stopped) castPairs(added, added, addedFace, addedFace, true)
    } finally {
      added.geometry.dispose()
      if (!cachedScan) scan.geometry.dispose()
    }
  }
  report.valid = !affectedMode && report.complete && report.pairs === 0 && report.degenerateTriangles === 0 && report.invalidTriangles === 0
  report.ms = performance.now() - start
  return report
}
