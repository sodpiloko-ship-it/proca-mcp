// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import type { MeshData } from './union-piezas'

export type PalatalCutCoverageInput = {
  source: MeshData
  result: MeshData
  support: MeshData
  plates: MeshData[]
  offsetMm?: number
  /** Insertion/design direction in model coordinates; legacy cases use Z. */
  axis?: [number, number, number]
  /** Fine sampling is used only where the pre-cut metal approaches the cutter. */
  spacingMm?: number
  maxProbes?: number
  stage?: 'cut' | 'detail'
}

export type PalatalCutCoverageReport = {
  valid: boolean
  complete: boolean
  reason: 'covered' | 'missing-material' | 'probe-budget'
  plates: number
  coarseProbes: number
  fineProbes: number
  atRiskTriangles: number
  checkedInteriorColumns: number
  missingColumns: number
  /** Surface samples are a bounded check, not an analytic proof of all thicknesses. */
  spacingMm: number
  missingPoints: [number, number, number][]
  elapsedMs: number
}

export class PalatalCutCoverageError extends Error {
  readonly code = 'palatal_cut_coverage'
  constructor(readonly report: PalatalCutCoverageReport, stage: 'cut' | 'detail' = 'cut') {
    super(report.complete
      ? stage === 'detail'
        ? 'El remallado de Terminación abriría una zona del palatino. Se conserva Estructura; recupera grosor antes de continuar.'
        : 'El corte eliminaría todo el grosor de una zona del palatino. Se conserva la estructura anterior; restaura el grosor en Esculpido antes de finalizar.'
      : 'No se pudo completar la comprobación de grosor del palatino dentro del presupuesto local. Se conserva la estructura anterior.')
    this.name = 'PalatalCutCoverageError'
  }
}

function makeTree(mesh: MeshData) {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3))
  geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1))
  // The guard must not reorder persisted triangle indices or modify any input.
  return { geometry, bvh: new MeshBVH(geometry, { indirect: true }) }
}

/** Compare local columns of authored solid palatal plates before/after cutting.
 * Watertight topology alone is insufficient: a Boolean can create a perforation
 * (or connect it to an existing opening) while keeping every edge manifold.
 *
 * We sample the outward skin of each authored plate along the insertion/design
 * direction, without assuming any vertex ordering. Following only the local
 * face normal can miss a through-hole by striking its sloped side wall instead.
 * Current sculpture must still cover the sampled column and a small
 * surrounding disk, so intentional removals already present before Finalizar
 * are not filled or rejected. Source metal below Trabajo is NOT skipped: that
 * is precisely the case in which subtraction can remove its full thickness.
 *
 * Coarse probes use <=0.5 mm triangular edge intervals; risky triangles, where
 * the source comes within 0.3 mm of the cutter, use <=0.08 mm intervals. The
 * budget fails closed. This is a sampled coverage guard, not a replacement for
 * topology, intersection or manufacturing-thickness checks.
 */
export function inspectPalatalCutCoverage(input: PalatalCutCoverageInput): PalatalCutCoverageReport {
  const started = performance.now()
  const spacing = input.spacingMm ?? .08, maxProbes = input.maxProbes ?? 300_000
  if (!(spacing > 0 && spacing <= .1) || !Number.isInteger(maxProbes) || maxProbes < 1) {
    throw new Error('Parámetros de comprobación palatina inválidos.')
  }
  const report: PalatalCutCoverageReport = {
    valid: true, complete: true, reason: 'covered', plates: input.plates.length,
    coarseProbes: 0, fineProbes: 0, atRiskTriangles: 0,
    checkedInteriorColumns: 0, missingColumns: 0, spacingMm: spacing,
    missingPoints: [], elapsedMs: 0,
  }
  if (!input.plates.length) return report
  const trees: ReturnType<typeof makeTree>[] = []
  const addTree = (mesh: MeshData) => { const tree = makeTree(mesh); trees.push(tree); return tree.bvh }
  try {
    const source = addTree(input.source), result = addTree(input.result), support = addTree(input.support)
    const axis = new THREE.Vector3(...(input.axis ?? [0, 0, 1]))
    if (!axis.toArray().every(Number.isFinite) || axis.lengthSq() < 1e-12) throw new Error('Eje de comprobación palatina inválido.')
    axis.normalize()
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
    const ab = new THREE.Vector3(), ac = new THREE.Vector3(), faceNormal = new THREE.Vector3()
    const center = new THREE.Vector3(), point = new THREE.Vector3(), neighbor = new THREE.Vector3()
    const supportA = new THREE.Vector3(), supportB = new THREE.Vector3(), supportC = new THREE.Vector3()
    const supportNormal = new THREE.Vector3(), tangent = new THREE.Vector3(), bitangent = new THREE.Vector3(), columnAxis = new THREE.Vector3()
    const nearSupport = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }
    const ray = new THREE.Ray(), reach = 3, diskRadius = .12
    const totalProbes = () => report.coarseProbes + report.fineProbes
    const first = (tree: MeshBVH, p: THREE.Vector3, n: THREE.Vector3) => {
      ray.origin.copy(p).addScaledVector(n, reach)
      ray.direction.copy(n).negate()
      return tree.raycastFirst(ray, THREE.DoubleSide, 0, reach * 2)
    }
    const probes = new Map<string, boolean>()
    let exhausted = false
    const probe = (p: THREE.Vector3, n: THREE.Vector3, plate: MeshBVH, fine: boolean): boolean => {
      // Only identical columns may share work. Quantization is much finer than
      // the fine grid and all probes share the same explicit design direction.
      const key = `${Math.round(p.x * 10000)},${Math.round(p.y * 10000)},${Math.round(p.z * 10000)}:${Math.sign(n.dot(axis))}`
      const previous = probes.get(key)
      if (previous !== undefined) return previous
      if (totalProbes() >= maxProbes) { exhausted = true; return false }
      if (fine) report.fineProbes++; else report.coarseProbes++
      const sourceHit = first(source, p, n)
      if (!sourceHit) { probes.set(key, false); return false }
      const supportHit = first(support, p, n)
      const atRisk = Boolean(supportHit && sourceHit.distance >= supportHit.distance - (input.offsetMm ?? .03) - .3)
      probes.set(key, atRisk)
      if (first(result, p, n)) return atRisk
      // A margin trimmed by the offset is allowed; an interior covered disk
      // disappearing is not. Use all eight directions, on both the authored
      // solid and the *current* source, without requiring it above the cutter.
      tangent.set(Math.abs(n.z) < .9 ? 0 : 1, 0, Math.abs(n.z) < .9 ? 1 : 0).cross(n).normalize()
      bitangent.crossVectors(n, tangent).normalize()
      for (let k = 0; k < 8; k++) {
        const angle = k * Math.PI / 4
        neighbor.copy(p).addScaledVector(tangent, Math.cos(angle) * diskRadius).addScaledVector(bitangent, Math.sin(angle) * diskRadius)
        if (!first(plate, neighbor, n) || !first(source, neighbor, n)) return atRisk
      }
      report.checkedInteriorColumns++
      report.missingColumns++
      if (report.missingPoints.length < 16) report.missingPoints.push(p.toArray() as [number, number, number])
      return atRisk
    }
    for (const mesh of input.plates) {
      const plate = addTree(mesh)
      // A separate mesh has its own authored footprint even if it overlaps
      // another plate. Do not let deduplication bypass that footprint check.
      probes.clear()
      for (let f = 0; f < mesh.indices.length; f += 3) {
        a.fromArray(mesh.positions, mesh.indices[f] * 3)
        b.fromArray(mesh.positions, mesh.indices[f + 1] * 3)
        c.fromArray(mesh.positions, mesh.indices[f + 2] * 3)
        ab.subVectors(b, a); ac.subVectors(c, a)
        faceNormal.crossVectors(ab, ac)
        if (faceNormal.lengthSq() < 1e-18) continue
        faceNormal.normalize()
        if (Math.abs(faceNormal.dot(axis)) < .05) continue
        center.copy(a).add(b).add(c).multiplyScalar(1 / 3)
        if (!support.closestPointToPoint(center, nearSupport)) continue
        const sf = nearSupport.faceIndex * 3
        supportA.fromArray(input.support.positions, input.support.indices[sf] * 3)
        supportB.fromArray(input.support.positions, input.support.indices[sf + 1] * 3)
        supportC.fromArray(input.support.positions, input.support.indices[sf + 2] * 3)
        supportNormal.crossVectors(supportB.sub(supportA), supportC.sub(supportA)).normalize()
        if (faceNormal.dot(supportNormal) < .35) continue
        columnAxis.copy(axis).multiplyScalar(faceNormal.dot(axis) < 0 ? -1 : 1)
        const edge = Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a))
        let atRisk = probe(center, columnAxis, plate, false)
        const sampleTriangle = (step: number, fine: boolean) => {
          const divisions = Math.max(1, Math.ceil(edge / step))
          for (let u = 0; u <= divisions && !exhausted && !report.missingColumns; u++) {
            for (let v = 0; v <= divisions - u && !exhausted && !report.missingColumns; v++) {
              point.copy(a).addScaledVector(ab, u / divisions).addScaledVector(ac, v / divisions)
              atRisk = probe(point, columnAxis, plate, fine) || atRisk
            }
          }
        }
        sampleTriangle(.5, false)
        if (atRisk && !exhausted && !report.missingColumns) { report.atRiskTriangles++; sampleTriangle(spacing, true) }
        // A single confirmed lost interior column is enough to reject. No
        // reason to inspect the remaining patient geometry on the failure path.
        if (exhausted || report.missingColumns) break
      }
      if (exhausted || report.missingColumns) break
    }
    report.complete = !exhausted
    report.valid = !exhausted && report.missingColumns === 0
    report.reason = exhausted ? 'probe-budget' : report.missingColumns ? 'missing-material' : 'covered'
    return report
  } finally {
    for (const tree of trees) tree.geometry.dispose()
    report.elapsedMs = Math.round(performance.now() - started)
  }
}

export function assertPalatalCutCoverage(input: PalatalCutCoverageInput): PalatalCutCoverageReport {
  const report = inspectPalatalCutCoverage(input)
  if (!report.valid) throw new PalatalCutCoverageError(report, input.stage)
  return report
}
