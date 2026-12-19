// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { analyzeTopology } from './orientacion-topologica'
import { validateIntersections } from './geometry-validator'

type Mesh = { positions: Float32Array; indices: Uint32Array }
export type BoundaryOptions = { maxDeviation?: number; featureSize?: number }
export class BoundaryRegularizationError extends Error {
  constructor(public code: string, message: string, public details: Record<string, unknown> = {}) {
    super(message); this.name = 'BoundaryRegularizationError'
  }
}
export function boundaryRegularizationOptions(value: BoundaryOptions = {}) {
  const maxDeviation = value.maxDeviation ?? .3, featureSize = value.featureSize ?? 1.5
  if (typeof maxDeviation !== 'number' || !Number.isFinite(maxDeviation) || maxDeviation < .05 || maxDeviation > .5 ||
      typeof featureSize !== 'number' || !Number.isFinite(featureSize) || featureSize < .3 || featureSize > 5) {
    throw new BoundaryRegularizationError('boundary_invalid_limit', 'Bordes admite desviación de 0.05 a 0.5 mm y detalle de 0.3 a 5 mm.')
  }
  return { maxDeviation, featureSize }
}

// Integrate the actual polygon by arc length, then fit a periodic cubic B-spline.
// Averaging the support of each knot avoids sampling aliasing on dense saw teeth.
// The support is measured in millimetres, not vertex count or smoothing passes.
function fitLoop(p: Float32Array, loop: number[], featureSize: number) {
  const n = loop.length, lengths = new Float64Array(n + 1), integral = new Float64Array((n + 1) * 3)
  for (let i = 0; i < n; i++) {
    const a = loop[i] * 3, b = loop[(i + 1) % n] * 3
    const length = Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2])
    if (length <= 1e-6) throw new BoundaryRegularizationError('boundary_repeated_point', 'El borde tiene puntos coincidentes. Repara esa zona con Curita; Original se conserva.')
    lengths[i + 1] = lengths[i] + length
    for (let c = 0; c < 3; c++) integral[(i + 1) * 3 + c] = integral[i * 3 + c] + (p[a + c] + p[b + c]) * .5 * length
  }
  const perimeter = lengths[n], count = Math.max(8, Math.ceil(perimeter / featureSize)), step = perimeter / count
  if (count > 20000) throw new BoundaryRegularizationError('boundary_too_large', 'El contorno es demasiado extenso para regularizar con ese detalle.')
  const accumulated = (s: number, axis: number) => {
    const cycles = Math.floor(s / perimeter), local = s - cycles * perimeter
    let low = 0, high = n
    while (low + 1 < high) { const middle = (low + high) >>> 1; if (lengths[middle] <= local) low = middle; else high = middle }
    const a = loop[low] * 3 + axis, b = loop[(low + 1) % n] * 3 + axis, ds = local - lengths[low], edge = lengths[low + 1] - lengths[low]
    return cycles * integral[n * 3 + axis] + integral[low * 3 + axis] + p[a] * ds + (p[b] - p[a]) * ds * ds / (2 * edge)
  }
  const knots = new Float64Array(count * 3)
  for (let k = 0; k < count; k++) for (let c = 0; c < 3; c++) knots[k * 3 + c] = (accumulated((k + .5) * step, c) - accumulated((k - .5) * step, c)) / step
  const result = new Float64Array(n * 3)
  for (let i = 0; i < n; i++) {
    const at = lengths[i] / step, k = Math.floor(at), t = at - k
    const weights = [(1 - t) ** 3 / 6, (3 * t ** 3 - 6 * t * t + 4) / 6, (-3 * t ** 3 + 3 * t * t + 3 * t + 1) / 6, t ** 3 / 6]
    for (let c = 0; c < 3; c++) for (let j = 0; j < 4; j++) result[i * 3 + c] += weights[j] * knots[((k + j - 1 + count) % count) * 3 + c]
  }
  return result
}

function turning(p: Float32Array, loops: number[][]) {
  let sum = 0, count = 0
  for (const loop of loops) for (let i = 0; i < loop.length; i++) {
    const a = loop[(i + loop.length - 1) % loop.length] * 3, b = loop[i] * 3, c = loop[(i + 1) % loop.length] * 3
    const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]], v = [p[c] - p[b], p[c + 1] - p[b + 1], p[c + 2] - p[b + 2]]
    const denominator = Math.hypot(...u) * Math.hypot(...v)
    if (denominator <= 1e-16) return Infinity
    sum += Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / denominator))) ** 2; count++
  }
  return count ? sum / count : 0
}

/** Transactional boundary-only regularization. Never welds or removes fragments,
 * and accepts only a fully validated candidate with reduced contour turning.
 * Equal barycentric weights certify a displacement bound for every face point.
 */
export function regularizeOpenBoundaries(source: Mesh, options: BoundaryOptions = {}) {
  const { maxDeviation, featureSize } = boundaryRegularizationOptions(options), started = performance.now(), topology = analyzeTopology(source)
  const topologyMs = performance.now() - started
  if (topology.invalidFaces || topology.invalidVertices || topology.looseVertices || topology.inconsistentEdges) throw new BoundaryRegularizationError('boundary_invalid_source', 'Original contiene caras inválidas o una orientación inconsistente. Repara la zona antes de regularizar Bordes.', { topology })
  if (topology.nonManifoldEdges || topology.nonManifoldVertices || topology.branchedVertices) throw new BoundaryRegularizationError('boundary_branched', 'El borde se ramifica o une fragmentos de forma inválida. Usa Curita; Original se conserva.', { topology })
  if (!topology.openEdges) throw new BoundaryRegularizationError('boundary_closed', 'Original ya está cerrado; no tiene un contorno abierto que regularizar.')
  const loops = topology.loops.filter(loop => loop.length >= 4)
  if (!loops.length) throw new BoundaryRegularizationError('boundary_too_short', 'Los contornos abiertos son demasiado pequeños para regularizar. No se eliminó ningún fragmento.')
  const boundaryIds = loops.flat(), delta = new Float64Array(boundaryIds.length * 3), boundary = new Uint8Array(source.positions.length / 3)
  let offset = 0
  let proposedMovement = 0
  for (const loop of loops) {
    const fitted = fitLoop(source.positions, loop, featureSize)
    for (let j = 0; j < loop.length; j++) {
      const id = loop[j]; boundary[id] = 1
      for (let c = 0; c < 3; c++) delta[offset * 3 + c] = fitted[j * 3 + c] - source.positions[id * 3 + c]
      proposedMovement = Math.max(proposedMovement, Math.hypot(delta[offset * 3], delta[offset * 3 + 1], delta[offset * 3 + 2]))
      offset++
    }
  }
  if (proposedMovement < 1e-6) throw new BoundaryRegularizationError('boundary_unchanged', 'El contorno ya es regular a este detalle; no se modificó Original.')
  const affected: number[] = []
  for (let f = 0; f < source.indices.length; f += 3) if (boundary[source.indices[f]] || boundary[source.indices[f + 1]] || boundary[source.indices[f + 2]]) affected.push(f)
  const normals = (p: Float32Array, f: number) => {
    const a = source.indices[f] * 3, b = source.indices[f + 1] * 3, c = source.indices[f + 2] * 3
    const x = p[b] - p[a], y = p[b + 1] - p[a + 1], z = p[b + 2] - p[a + 2], u = p[c] - p[a], v = p[c + 1] - p[a + 1], w = p[c + 2] - p[a + 2]
    return [y * w - z * v, z * u - x * w, x * v - y * u]
  }
  const referenceNormals = affected.map(f => normals(source.positions, f)), turningBefore = turning(source.positions, loops)
  const initialBlend = Math.min(1, (maxDeviation - 1e-6) / proposedMovement)
  const fitMs = performance.now() - started - topologyMs, positions = source.positions.slice()
  let fullValidationMs = 0
  let diagnostic: Record<string, unknown> = {}
  for (let attempt = 0; attempt < 5; attempt++) {
    const blend = initialBlend / 2 ** attempt
    let maxMovement = 0, movedVertices = 0
    for (let j = 0; j < boundaryIds.length; j++) {
      const v = boundaryIds[j]
      for (let c = 0; c < 3; c++) positions[v * 3 + c] = source.positions[v * 3 + c] + delta[j * 3 + c] * blend
      const movement = Math.hypot(positions[v * 3] - source.positions[v * 3], positions[v * 3 + 1] - source.positions[v * 3 + 1], positions[v * 3 + 2] - source.positions[v * 3 + 2])
      maxMovement = Math.max(maxMovement, movement); if (movement > 0) movedVertices++
    }
    if (maxMovement > maxDeviation || !movedVertices) { diagnostic = { cause: 'movement_limit', maxMovement }; continue }
    const turningAfter = turning(positions, loops)
    if (!Number.isFinite(turningAfter) || turningAfter >= turningBefore * (1 - 1e-5)) { diagnostic = { cause: 'no_improvement', turningBefore, turningAfter }; continue }
    const oriented = affected.every((f, i) => { const n = referenceNormals[i], m = normals(positions, f); return n[0] * m[0] + n[1] * m[1] + n[2] * m[2] > .05 * (n[0] ** 2 + n[1] ** 2 + n[2] ** 2) })
    if (!oriented) { diagnostic = { cause: 'folded_faces' }; continue }
    const mesh = { positions, indices: source.indices }, validationStarted = performance.now(), validation = validateIntersections(mesh, { maxPairs: 1 })
    fullValidationMs += performance.now() - validationStarted
    if (!validation.valid) { diagnostic = { cause: 'invalid_geometry', validation }; continue }
    return { mesh, loops: loops.length, unchangedSmallLoops: topology.loops.length - loops.length, movedVertices, maxMovementMm: maxMovement,
      maxDeviationMm: maxDeviation, certifiedHausdorffBound: maxMovement, featureSizeMm: featureSize, proposedMovementMm: proposedMovement,
      limited: initialBlend < 1 || attempt > 0, attempts: attempt + 1, turningBefore, turningAfter, removedFaces: 0, remesh: false,
      selfIntersections: 0, validationComplete: true, interiorVerticesMoved: 0, boundaryEdges: topology.openEdges, elapsedMs: performance.now() - started,
      timings: { topologyMs, fitMs, fullValidationMs }, deltaBytes: delta.byteLength }
  }
  throw new BoundaryRegularizationError('boundary_no_safe_candidate', `No se pudo regularizar el contorno dentro de ${maxDeviation} mm sin cruces o caras inválidas. Usa Curita en la zona; Original se conserva.`, { maxDeviation, featureSize, ...diagnostic })
}
