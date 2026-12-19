// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import type { MeshData } from './union-piezas'

export type PalatalThicknessPlate = { mesh: MeshData; thicknessMm: number; id?: string }
export type PalatalThicknessGuardInput = {
  source: MeshData
  result: MeshData
  /** Classifies authored outer skins only; never supplies a thickness distance. */
  support?: MeshData
  plates: PalatalThicknessPlate[]
  spacingMm?: number
  /** Floating-point comparison tolerance, not a remeshing thickness allowance. */
  toleranceMm?: number
  maxProbes?: number
  timeBudgetMs?: number
  stage?: 'sculpt' | 'detail' | 'union'
}
export type PalatalThicknessGuardReport = {
  valid: boolean
  complete: boolean
  reason: 'preserved' | 'thickness-loss' | 'probe-budget' | 'time-budget' | 'ambiguous-section'
  plates: number
  unchanged: boolean
  probes: number
  checkedSections: number
  skippedSections: number
  reverseRayRetries: number
  perturbedSections: number
  maximumProbeShiftMm: number
  numericallyEquivalentSections: number
  maximumNormalDeviationMm: number
  checkedFaces: number
  skippedFaces: number
  thinSections: number
  spacingMm: number
  toleranceMm: number
  minMeasuredMm: number | null
  minRequiredMm: number | null
  maximumDeficitMm: number
  failurePoints: [number, number, number][]
  /** Local sampled sections; this is not a continuous minimum-wall certificate. */
  measurement: 'sampled-authored-normal-sections'
  elapsedMs: number
}

export class PalatalThicknessGuardError extends Error {
  readonly code = 'palatal_thickness_guard'
  constructor(readonly report: PalatalThicknessGuardReport) {
    super(report.complete
      ? 'La operación reduciría el grosor protegido del palatino. Se conserva la malla anterior; añade material en Esculpido antes de continuar.'
      : 'No se pudo completar la comprobación de grosor del palatino. Se conserva la malla anterior.')
    this.name = 'PalatalThicknessGuardError'
  }
}

type Interval = { start: number; end: number; startFace?:number; endFace?:number }

/** Preserve the selected palatal profile across sculpt/union/detail operations.
 * Rays follow authored outer-skin face normals, including vertical and rotated
 * plates. Support normals classify those skins; sidewalls/contact skins are not
 * wall-thickness directions and are excluded. Support distances are never used.
 * The local entry/exit pair must overlap both the authored solid and the source;
 * a remote wall or an unrelated disconnected solid cannot supply its thickness.
 * Original tapered rims and windows remain legal. Existing missing material is
 * skipped; the separate coverage guard remains responsible for new perforations.
 *
 * The floor is the smaller of the selected thickness and the current source
 * section. A source that is already thinner must not lose any more thickness;
 * restoring a thin rim increases its protection up to the selected thickness.
 * Sampling bounds both work and claims: this does not certify the continuum or
 * implement cutter clearance. Final subtraction needs its own cut-aware check.
 */
export function inspectPalatalThicknessGuard(input: PalatalThicknessGuardInput): PalatalThicknessGuardReport {
  const started = performance.now(), spacing = input.spacingMm ?? .5, tolerance = input.toleranceMm ?? 1e-5
  const maxProbes = input.maxProbes ?? 100_000, timeBudgetMs = input.timeBudgetMs ?? 20_000
  if (!Number.isFinite(spacing) || spacing <= 0 || spacing > .5 || !Number.isFinite(tolerance) || tolerance < 0 || tolerance > .05 ||
      !Number.isSafeInteger(maxProbes) || maxProbes < 1 || !Number.isFinite(timeBudgetMs) || timeBudgetMs <= 0 ||
      input.plates.some(plate => !Number.isFinite(plate.thicknessMm) || plate.thicknessMm < .4 || plate.thicknessMm > 5)) {
    throw new Error('Parámetros de protección del grosor palatino inválidos.')
  }
  const report: PalatalThicknessGuardReport = {
    valid: true, complete: true, reason: 'preserved', plates: input.plates.length, unchanged: false,
    probes: 0, checkedSections: 0, skippedSections: 0, reverseRayRetries: 0, perturbedSections: 0, maximumProbeShiftMm: 0, numericallyEquivalentSections:0, maximumNormalDeviationMm:0, checkedFaces: 0, skippedFaces: 0, thinSections: 0,
    spacingMm: spacing, toleranceMm: tolerance, minMeasuredMm: null, minRequiredMm: null,
    maximumDeficitMm: 0, failurePoints: [], measurement: 'sampled-authored-normal-sections', elapsedMs: 0,
  }
  if (!input.plates.length) return report
  const equal = (left: Float32Array | Uint32Array, right: Float32Array | Uint32Array) => {
    if (left.byteLength !== right.byteLength) return false
    const a = new Uint8Array(left.buffer, left.byteOffset, left.byteLength), b = new Uint8Array(right.buffer, right.byteOffset, right.byteLength)
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
    return true
  }
  // This is a change guard, not an initial certificate. Identical already
  // validated geometry cannot introduce a new thickness loss.
  if (equal(input.source.positions, input.result.positions) && equal(input.source.indices, input.result.indices)) {
    report.unchanged = true; report.elapsedMs = Math.round(performance.now() - started); return report
  }
  if (!input.support) throw new Error('La protección del grosor palatino necesita la superficie de Trabajo para identificar su cara exterior.')
  const trees: Array<{ geometry: THREE.BufferGeometry; bvh: MeshBVH }> = []
  const bounds = new THREE.Box3(), ray = new THREE.Ray(), epsilon = 1e-5
  const makeTree = (mesh: MeshData) => {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3))
    geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1))
    geometry.computeBoundingBox()
    bounds.union(geometry.boundingBox!)
    // An indirect BVH never reorders the persisted input index buffers.
    const tree = { geometry, bvh: new MeshBVH(geometry, { indirect: true }) }
    trees.push(tree)
    return tree.bvh
  }
  const stop = (reason: PalatalThicknessGuardReport['reason']) => {
    report.valid = false; report.complete = reason === 'thickness-loss'; report.reason = reason
  }
  try {
    const source = makeTree(input.source), result = makeTree(input.result), support = makeTree(input.support)
    const references = input.plates.map(plate => ({ ...plate, tree: makeTree(plate.mesh) }))
    const reach = bounds.getSize(new THREE.Vector3()).length() + 1
    if (!Number.isFinite(reach)) throw new Error('La geometría de protección del grosor palatino no es válida.')
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
    const ab = new THREE.Vector3(), ac = new THREE.Vector3(), normal = new THREE.Vector3(), point = new THREE.Vector3()
    const center = new THREE.Vector3(), sa = new THREE.Vector3(), sb = new THREE.Vector3(), sc = new THREE.Vector3(), supportNormal = new THREE.Vector3()
    const nearSupport = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }
    const pairHits = (hits: ReturnType<MeshBVH['raycast']>): Interval[] | null => {
      hits.sort((left, right) => left.distance - right.distance)
      const pairs: Interval[] = []
      let entry: number | null = null
      let entryFace=-1
      for (let i = 0; i < hits.length;) {
        const distance = hits[i].distance
        let entering = false, exiting = false
        let enterFace=-1,exitFace=-1,enterDot=0,exitDot=0
        do {
          const alignment = hits[i].face!.normal.dot(ray.direction)
          if (alignment < -1e-7) entering = true
          if (alignment > 1e-7) exiting = true
          if(alignment<enterDot){enterDot=alignment;enterFace=hits[i].faceIndex!}
          if(alignment>exitDot){exitDot=alignment;exitFace=hits[i].faceIndex!}
          i++
        } while (i < hits.length && hits[i].distance - distance <= epsilon)
        // Coplanar triangle duplicates share an event. A tangent edge has both
        // signs and does not cross the solid; do not join intervals across it.
        if (entering && exiting) continue
        if (entering) {
          if (entry !== null) return null
          entry = distance
          entryFace=enterFace
        } else if (exiting) {
          if (entry === null) return null
          if (distance - entry > epsilon) pairs.push({ start: entry, end: distance, startFace:entryFace,endFace:exitFace })
          entry = null
        }
      }
      return entry === null ? pairs : null
    }
    const reverseRay = new THREE.Ray()
    const intervals = (tree: MeshBVH): Interval[] | null => {
      const forward = pairHits(tree.raycast(ray, THREE.DoubleSide, 0, reach * 2))
      if (forward) return forward
      // A ray through an exact shared triangle edge may miss one face because
      // of floating-point intersection arithmetic. Retry the identical line
      // from the other end, keeping event distances in the original frame.
      // The retry still must form complete oriented entry/exit pairs.
      report.reverseRayRetries++
      reverseRay.origin.copy(ray.origin).addScaledVector(ray.direction, reach * 2)
      reverseRay.direction.copy(ray.direction).negate()
      const hits = tree.raycast(reverseRay, THREE.DoubleSide, 0, reach * 2)
      for (const hit of hits) hit.distance = reach * 2 - hit.distance
      return pairHits(hits)
    }
    const overlap = (left: Interval, right: Interval) => Math.min(left.end, right.end) - Math.max(left.start, right.start)
    const matching = (pairs: Interval[], anchor: Interval) => {
      let best: Interval | undefined, bestOverlap = epsilon
      for (const pair of pairs) {
        const shared = overlap(pair, anchor)
        if (shared > bestOverlap) { best = pair; bestOverlap = shared }
      }
      return best
    }
    const probeOrigin = new THREE.Vector3()
    const triangleAt=(mesh:MeshData,face:number)=>{
      const vertices=[0,1,2].map(k=>new THREE.Vector3().fromArray(mesh.positions,mesh.indices[face*3+k]*3))
      return new THREE.Triangle(...vertices as [THREE.Vector3,THREE.Vector3,THREE.Vector3])
    }
    const localHitDistance=(mesh:MeshData,tree:MeshBVH,face:number,triangle:THREE.Triangle,point:THREE.Vector3)=>{
      const direct=triangle.closestPointToPoint(point,new THREE.Vector3()).distanceTo(point)
      if(direct<=tolerance)return direct
      // Retriangulation can move the projected endpoint across a shared edge.
      // Admit only its immediate, almost coplanar neighbor; a nearby detached
      // wall must never justify equivalence of this interval's actual hit.
      const near=tree.closestPointToPoint(point,{},0,tolerance)
      if(!near)return Infinity
      const ids=[0,1,2].map(k=>mesh.indices[face*3+k]),other=[0,1,2].map(k=>mesh.indices[near.faceIndex*3+k])
      if(ids.filter(id=>other.includes(id)).length<2)return Infinity
      if(triangle.getNormal(new THREE.Vector3()).dot(triangleAt(mesh,near.faceIndex).getNormal(new THREE.Vector3()))<Math.cos(Math.PI/180))return Infinity
      return near.distance
    }
    // Near-tangent exits amplify Float32 surface differences into long ray
    // shifts. Compare BOTH corresponding endpoint surfaces in both directions,
    // with ONE shared geometric tolerance budget. Keep the measured lengths;
    // never retry a failed ray elsewhere or count it as a skipped section.
    const equivalentTangentSection=(previous:Interval,candidate:Interval)=>{
      let geometricDeviation=0,tangent=false
      for(const key of ['start','end'] as const){
        const faceKey=key==='start'?'startFace':'endFace',beforeFace=previous[faceKey],afterFace=candidate[faceKey]
        if(beforeFace===undefined||afterFace===undefined||beforeFace<0||afterFace<0)return false
        const beforePoint=ray.at(previous[key],new THREE.Vector3()),afterPoint=ray.at(candidate[key],new THREE.Vector3())
        const beforeTriangle=triangleAt(input.source,beforeFace),afterTriangle=triangleAt(input.result,afterFace)
        const ontoResult=localHitDistance(input.result,result,afterFace,afterTriangle,beforePoint)
        const ontoSource=localHitDistance(input.source,source,beforeFace,beforeTriangle,afterPoint)
        const beforeNormal=beforeTriangle.getNormal(new THREE.Vector3()),afterNormal=afterTriangle.getNormal(new THREE.Vector3())
        if(beforeNormal.dot(afterNormal)<Math.cos(Math.PI/180))return false
        const first=beforeNormal.dot(ray.direction),second=afterNormal.dot(ray.direction)
        if(key==='start'?(first>=0||second>=0):(first<=0||second<=0))return false
        const conditioning=Math.min(Math.abs(first),Math.abs(second))
        if(conditioning<.005)return false
        if(conditioning<.05)tangent=true
        geometricDeviation+=Math.max(ontoResult,ontoSource)
        if(geometricDeviation>tolerance)return false
      }
      if(!tangent)return false
      report.numericallyEquivalentSections++
      report.maximumNormalDeviationMm=Math.max(report.maximumNormalDeviationMm,geometricDeviation)
      return true
    }
    const checkSection = (reference: typeof references[number]): boolean => {
      ray.origin.copy(point).addScaledVector(normal, reach); ray.direction.copy(normal).negate()
      const authored = intervals(reference.tree)
      if (!authored) return false
      const local = authored.find(pair => Math.abs(pair.start - reach) <= epsilon * 4)
      if (!local) return false
      const before = intervals(source)
      if (!before) return false
      const previous = matching(before, local)
      // Intentional missing regions in the pre-operation source stay missing.
      if (!previous) { report.skippedSections++; return true }
      const after = intervals(result)
      if (!after) return false
      const candidate = matching(after, { start: Math.max(previous.start, local.start), end: Math.min(previous.end, local.end) })
      const previousThickness = previous.end - previous.start
      const required = Math.min(previousThickness, reference.thicknessMm)
      const measured = candidate ? candidate.end - candidate.start : 0
      report.checkedSections++
      report.minMeasuredMm = Math.min(report.minMeasuredMm ?? Infinity, measured)
      report.minRequiredMm = Math.min(report.minRequiredMm ?? Infinity, required)
      report.maximumDeficitMm = Math.max(report.maximumDeficitMm, required - measured)
      if (measured + tolerance < required) {
        // Additive detail has no exact pre-operation alternative containing its
        // new finish line. Union/sculpt keep their strict check and exact-base
        // fallback, so numeric equivalence cannot select a different support.
        if(input.stage==='detail'&&candidate&&equivalentTangentSection(previous,candidate))return true
        report.thinSections++; report.failurePoints.push(point.toArray() as [number, number, number]); stop('thickness-loss')
      }
      return true
    }
    const probe = (reference: typeof references[number], divisions: number) => {
      probeOrigin.copy(point)
      for (let attempt = 0; attempt < 3; attempt++) {
        if (report.probes >= maxProbes) { stop('probe-budget'); return }
        if (performance.now() - started >= timeBudgetMs) { stop('time-budget'); return }
        if (attempt) {
          // Relocate only an unreadable ray, by <.001 mm within its authored
          // subtriangle. A failed thickness comparison is never retried away.
          const direction = attempt === 1 ? 1 : -1
          point.copy(probeOrigin).addScaledVector(ab, direction * .001 / divisions).addScaledVector(ac, direction * .0007 / divisions)
          report.perturbedSections++; report.maximumProbeShiftMm = Math.max(report.maximumProbeShiftMm, point.distanceTo(probeOrigin))
        }
        report.probes++
        if (checkSection(reference)) return
      }
      stop('ambiguous-section')
    }
    for (const reference of references) {
      const mesh = reference.mesh
      for (let face = 0; face < mesh.indices.length && report.valid; face += 3) {
        if (performance.now() - started >= timeBudgetMs) { stop('time-budget'); break }
        a.fromArray(mesh.positions, mesh.indices[face] * 3); b.fromArray(mesh.positions, mesh.indices[face + 1] * 3); c.fromArray(mesh.positions, mesh.indices[face + 2] * 3)
        ab.subVectors(b, a); ac.subVectors(c, a); normal.crossVectors(ab, ac)
        if (normal.lengthSq() < 1e-18) continue
        normal.normalize()
        center.copy(a).add(b).add(c).multiplyScalar(1 / 3)
        if (!support.closestPointToPoint(center, nearSupport)) { stop('ambiguous-section'); break }
        const supportFace = nearSupport.faceIndex * 3
        sa.fromArray(input.support.positions, input.support.indices[supportFace] * 3)
        sb.fromArray(input.support.positions, input.support.indices[supportFace + 1] * 3)
        sc.fromArray(input.support.positions, input.support.indices[supportFace + 2] * 3)
        supportNormal.crossVectors(sb.sub(sa), sc.sub(sa))
        if (supportNormal.lengthSq() < 1e-18) { stop('ambiguous-section'); break }
        supportNormal.normalize()
        if (normal.dot(supportNormal) <= .15) { report.skippedFaces++; continue }
        report.checkedFaces++
        const divisions = Math.max(1, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / spacing))
        // Centroids of a conforming triangular subdivision avoid vertex/edge
        // tangencies without skipping triangle interiors on coarse input.
        for (let u = 0; u < divisions && report.valid; u++) for (let v = 0; v < divisions - u && report.valid; v++) {
          point.copy(a).addScaledVector(ab, (u + 1 / 3) / divisions).addScaledVector(ac, (v + 1 / 3) / divisions); probe(reference, divisions)
          if (u + v < divisions - 1 && report.valid) {
            point.copy(a).addScaledVector(ab, (u + 2 / 3) / divisions).addScaledVector(ac, (v + 2 / 3) / divisions); probe(reference, divisions)
          }
        }
      }
      if (!report.valid) break
    }
    if (report.valid && !report.checkedFaces) stop('ambiguous-section')
    return report
  } finally {
    for (const tree of trees) tree.geometry.dispose()
    report.elapsedMs = Math.round(performance.now() - started)
  }
}

export function assertPalatalThicknessGuard(input: PalatalThicknessGuardInput): PalatalThicknessGuardReport {
  const report = inspectPalatalThicknessGuard(input)
  if (!report.valid) throw new PalatalThicknessGuardError(report)
  return report
}
