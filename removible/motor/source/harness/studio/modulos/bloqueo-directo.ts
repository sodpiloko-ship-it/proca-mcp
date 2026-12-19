// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { continuousEnvelope, containEnvelope, envelopeSolid, type EnvelopeField } from './envolvente-bloqueo'
import { analyzeTopology, type MeshData } from './orientacion-topologica'
import { validateIntersections } from './geometry-validator'
import { edgeLengthStats } from './remallado'
import { meshTopology } from './cera'

export type DirectBlockoutOptions = {
  insertionX?: number
  insertionY?: number
  direction?: number
  draftAngle?: number
  /** Legacy API name for the fixed XYZ reconstruction spacing, not 3D voxels. */
  voxelMm?: number
}

const VOXEL_MM = .3
const MAX_ENVELOPE_NODES = 1_200_000
const DEGREES = 180 / Math.PI

function parameter(value: number | undefined, fallback: number, name: string): number {
  const result = value ?? fallback
  if (!Number.isFinite(result)) throw new Error(`Bloqueo directo: ${name} no es finito.`)
  return result
}

/** The same RY(y) RX(x) convention as the legacy insertion frame. */
function insertionFrame(xDegrees: number, yDegrees: number): number[] {
  const x = xDegrees / DEGREES, y = yDegrees / DEGREES
  const cx = Math.cos(x), sx = Math.sin(x), cy = Math.cos(y), sy = Math.sin(y)
  return [cy, sy * sx, sy * cx, 0, cx, -sx, -sy, cy * sx, cy * cx]
}

/** Zero draft is the vertical upper-height envelope, without an infinite
 * cone slope or an invented positive angle. Outside samples stay on the
 * closing plane. The same nodal triangulation gives a single-valued roof. */
function verticalEnvelope(mesh: MeshData, base: number, minX: number, minY: number, maxX: number, maxY: number): EnvelopeField {
  const step = VOXEL_MM, pad = 2 * step
  minX -= pad; minY -= pad; maxX += pad; maxY += pad
  const nx = Math.ceil((maxX - minX) / step) + 1, ny = Math.ceil((maxY - minY) / step) + 1
  const heights = new Float64Array(nx * ny).fill(base), occupied = new Uint8Array(nx * ny)
  const p = mesh.positions, ix = mesh.indices
  for (let f = 0; f < ix.length; f += 3) {
    const a = ix[f] * 3, b = ix[f + 1] * 3, c = ix[f + 2] * 3
    const ax = p[a], ay = p[a + 1], bx = p[b], by = p[b + 1], cx = p[c], cy = p[c + 1]
    const determinant = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    if (determinant === 0) continue
    const x0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - minX) / step))
    const x1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - minX) / step))
    const y0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - minY) / step))
    const y1 = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - minY) / step))
    for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
      const x = minX + i * step, y = minY + j * step
      const u = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / determinant
      const v = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / determinant
      if (u < 0 || v < 0 || u + v > 1) continue
      const k = j * nx + i, height = p[a + 2] + u * (p[b + 2] - p[a + 2]) + v * (p[c + 2] - p[a + 2])
      if (height > heights[k]) { heights[k] = height; occupied[k] = 1 }
    }
  }
  return { nodal: true, minX, minY, nx, ny, step, heights, occupied }
}

/** Measure the actual two affine triangles used by envelopeSolid, BEFORE
 * Float32 export. A clipped triangle has exactly its parent's gradient. */
function measureFieldDraft(field: EnvelopeField, base: number) {
  let maximumGradient = 0, activeTriangles = 0
  const h = field.heights, { nx, ny, step } = field
  const triangle = (a: number, b: number, c: number, dx: number, dy: number) => {
    if (Math.max(h[a], h[b], h[c]) <= base) return
    if (![h[a], h[b], h[c], dx, dy].every(Number.isFinite)) {
      throw new Error('La envolvente de Bloqueo no tiene un campo finito en su contorno activo.')
    }
    activeTriangles++
    maximumGradient = Math.max(maximumGradient, Math.hypot(dx, dy) / step)
  }
  for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) {
    const a = j * nx + i, b = a + 1, d = a + nx, c = d + 1
    triangle(a, b, c, h[b] - h[a], h[c] - h[b])
    triangle(a, c, d, h[c] - h[d], h[d] - h[a])
  }
  if (!activeTriangles) throw new Error('La envolvente de Bloqueo no contiene superficie sobre su base.')
  return { activeTriangles, maximumGradient, minimumDraftAngleDegrees: Math.atan2(1, maximumGradient) * DEGREES }
}

/** Report the exported roof independently from the double-precision field.
 * The floor is identified by its geometric plane, not by a normal threshold. */
function measureExportedRoof(mesh: MeshData, base: number) {
  const p = mesh.positions, ix = mesh.indices, floor = Math.fround(base)
  let minimumDraftAngleDegrees = 90, examinedTriangles = 0, invalidRoofTriangles = 0
  for (let f = 0; f < ix.length; f += 3) {
    const a = ix[f] * 3, b = ix[f + 1] * 3, c = ix[f + 2] * 3
    if (p[a + 2] === floor && p[b + 2] === floor && p[c + 2] === floor) continue
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    if (!(nz > 0)) invalidRoofTriangles++
    examinedTriangles++
    minimumDraftAngleDegrees = Math.min(minimumDraftAngleDegrees, Math.atan2(nz, Math.hypot(nx, ny)) * DEGREES)
  }
  return { minimumDraftAngleDegrees, examinedTriangles, invalidRoofTriangles }
}

/** Construct one derived, closed envelope. Original is only sampled: its
 * winding, intersections and open borders do not require a Boolean repair.
 * The sole floor is the minimum coordinate in the insertion frame; no base
 * extrusion, internal shell or copy of Original is appended. */
function buildDirectBlockoutField(original: MeshData, options: DirectBlockoutOptions = {}) {
  const started = performance.now()
  const insertionX = parameter(options.insertionX, 0, 'inclinación X')
  const insertionY = parameter(options.insertionY, 0, 'inclinación Y')
  const direction = parameter(options.direction, -1, 'dirección')
  const requestedDraftAngleDegrees = parameter(options.draftAngle, 3, 'ángulo de salida')
  if (parameter(options.voxelMm, VOXEL_MM, 'voxel') !== VOXEL_MM) throw new Error('Bloqueo directo utiliza un voxel fijo de 0.3 mm.')
  if (direction !== -1 && direction !== 1) throw new Error('Bloqueo directo requiere dirección -1 o +1.')
  if (!(requestedDraftAngleDegrees >= 0 && requestedDraftAngleDegrees < 90)) {
    throw new Error('Bloqueo directo requiere un ángulo de salida entre 0 y menos de 90 grados.')
  }
  if (!(original.positions instanceof Float32Array) || !(original.indices instanceof Uint32Array) ||
      !original.positions.length || !original.indices.length || original.positions.length % 3 || original.indices.length % 3 ||
      original.indices.length > 12_000_000) throw new Error('Bloqueo directo: buffers de Original inválidos o fuera de presupuesto.')
  const vertices = original.positions.length / 3
  for (const index of original.indices) if (index >= vertices) throw new Error('Bloqueo directo: índice de Original fuera de rango.')
  const frame = insertionFrame(insertionX, insertionY), sign = direction > 0 ? -1 : 1
  const positions = new Float32Array(original.positions.length)
  let minX = Infinity, minY = Infinity, base = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let i = 0; i < positions.length; i += 3) {
    const x = original.positions[i], y = original.positions[i + 1], z = original.positions[i + 2]
    if (![x, y, z].every(Number.isFinite)) throw new Error('Bloqueo directo: coordenada no finita en Original.')
    positions[i] = frame[0] * x + frame[3] * y + frame[6] * z
    positions[i + 1] = frame[1] * x + frame[4] * y + frame[7] * z
    positions[i + 2] = sign * (frame[2] * x + frame[5] * y + frame[8] * z)
    minX = Math.min(minX, positions[i]); maxX = Math.max(maxX, positions[i])
    minY = Math.min(minY, positions[i + 1]); maxY = Math.max(maxY, positions[i + 1])
    base = Math.min(base, positions[i + 2]); maxZ = Math.max(maxZ, positions[i + 2])
  }
  if (!(maxZ > base)) throw new Error('Bloqueo directo requiere una superficie con altura en el eje de inserción.')
  // The continuous cone field is L-Lipschitz. Each right grid triangle has
  // two coordinate slopes <= L, hence |gradient| <= sqrt(2)*L. Compensate the
  // construction cone to certify the REQUESTED angle on the affine field.
  const constructionConeAngleDegrees = Math.atan(Math.SQRT2 * Math.tan(requestedDraftAngleDegrees / DEGREES)) * DEGREES
  const pad = (maxZ - base) * Math.tan(constructionConeAngleDegrees / DEGREES) + 2 * VOXEL_MM
  const estimatedNodes = (Math.ceil((maxX - minX + 2 * pad) / VOXEL_MM) + 1) * (Math.ceil((maxY - minY + 2 * pad) / VOXEL_MM) + 1)
  if (!Number.isSafeInteger(estimatedNodes) || estimatedNodes > MAX_ENVELOPE_NODES) {
    throw Object.assign(new Error('La envolvente de Bloqueo excede el presupuesto de celdas; se conserva la resolución de 0.3 mm.'), { estimatedNodes, maxEnvelopeNodes: MAX_ENVELOPE_NODES })
  }
  const frameMs = performance.now() - started, warnings: string[] = [], fieldStarted = performance.now()
  const local = { positions, indices: original.indices }
  const field = requestedDraftAngleDegrees === 0 ? verticalEnvelope(local, base, minX, minY, maxX, maxY)
    : continuousEnvelope(local, VOXEL_MM, MAX_ENVELOPE_NODES, constructionConeAngleDegrees, base, warnings)
  const containment = containEnvelope(field, local, base, constructionConeAngleDegrees)
  warnings.push(`Bloqueo conservador: contenci?n entre nodos de 0.300 mm; elevaci?n m?xima ${containment.maxLiftMm.toFixed(3)} mm. La certificaci?n de ?ngulo s?lo corresponde a Bloqueo, no a Trabajo remallado.`)
  if (field.step !== VOXEL_MM) throw new Error('La envolvente de Bloqueo no conservó su resolución de 0.3 mm.')
  const fieldDraft = measureFieldDraft(field, base)
  if (fieldDraft.minimumDraftAngleDegrees < requestedDraftAngleDegrees - 1e-9) {
    throw Object.assign(new Error('El campo de Bloqueo no cumple el ángulo de salida solicitado.'), { requestedDraftAngleDegrees, fieldDraft })
  }
  return { field, base, frame, sign, maxZ, warnings, metrics: {
    method: 'direct-conical-envelope' as const, originalIncluded: false as const, originalModified: false as const,
    inputBooleanPerformed: false as const, originalTriangles: original.indices.length / 3,
    insertionX, insertionY, direction, insertionAxis: [frame[2], frame[5], frame[8]],
    requestedDraftAngleDegrees, constructionConeAngleDegrees, draftVerificationStage: 'affine-envelope-field-before-voxel' as const,
    fieldKind: requestedDraftAngleDegrees === 0 ? 'vertical-height-sampling' as const : 'continuous-cone-max-envelope' as const,
    fieldDraft, finalDraftAngleCertified: false as const,
    containment, containmentCertifiedFor: 'source-triangles-in-affine-envelope', draftCertifiedFor: 'blockout-only',
    basePlane: 'minimum-insertion-coordinate' as const, baseCoordinateMm: base, baseExtrusionMm: 0,
    cellMm: field.step, grid: [field.nx, field.ny],
    timingsMs: { frame: frameMs, field: performance.now() - fieldStarted }, elapsedMs: performance.now() - started,
  } }
}

function toWorld(mesh: MeshData, frame: number[], sign: number): MeshData {
  const world = new Float32Array(mesh.positions.length), p = mesh.positions
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = sign * p[i + 2]
    world[i] = frame[0] * x + frame[1] * y + frame[2] * z
    world[i + 1] = frame[3] * x + frame[4] * y + frame[5] * z
    world[i + 2] = frame[6] * x + frame[7] * y + frame[8] * z
  }
  const indices = mesh.indices.slice()
  if (sign < 0) for (let i = 0; i < indices.length; i += 3) { const b = indices[i + 1]; indices[i + 1] = indices[i + 2]; indices[i + 2] = b }
  return { positions: world, indices }
}

/** Diagnostic/export utility. The production remesher reads the affine field
 * directly and does not round-trip this roof through raycasts or another SDF. */
export function buildDirectBlockoutEnvelope(original: MeshData, options: DirectBlockoutOptions = {}) {
  const envelope = buildDirectBlockoutField(original, options)
  const local = envelopeSolid(envelope.field, envelope.base)
  const exportedRoof = measureExportedRoof(local, envelope.base)
  if (exportedRoof.invalidRoofTriangles) throw Object.assign(new Error('La envolvente de Bloqueo pierde precisión al exportar su contorno.'), { exportedRoof })
  return { mesh: toWorld(local, envelope.frame, envelope.sign), warnings: envelope.warnings,
    metrics: { ...envelope.metrics, exportedRoof, envelopeTriangles: local.indices.length / 3 } }
}

/** The base clip can produce distinct endpoints only a few Float32 ULPs
 * apart. Slicing their long roof triangle rounds both sides onto the same
 * line. Contract those floor edges once, shared by roof and floor, rather than
 * dragging many Z cuts along the full height. Original is never an operand. */
function regularizeFloorPrecision(input: MeshData, base: number) {
  const p = input.positions, ix = input.indices, floor = Math.fround(base)
  const parent = Int32Array.from({ length: p.length / 3 }, (_, i) => i)
  const root = (v: number): number => {
    while (parent[v] !== v) { parent[v] = parent[parent[v]]; v = parent[v] }
    return v
  }
  const members = new Map<number, number[]>()
  let collapsedFloorEdges = 0, maxDisplacementMm = 0
  const distance = (a: number, b: number) => Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1])
  for (let f = 0; f < ix.length; f += 3) for (let e = 0; e < 3; e++) {
    const originalA = ix[f + e], originalB = ix[f + (e + 1) % 3]
    if (p[originalA * 3 + 2] !== floor || p[originalB * 3 + 2] !== floor) continue
    const a = root(originalA), b = root(originalB)
    if (a === b) continue
    const tolerance = 8 * 2 ** -23 * Math.max(1, Math.abs(p[a * 3]), Math.abs(p[a * 3 + 1]), Math.abs(p[b * 3]), Math.abs(p[b * 3 + 1]))
    if (distance(a, b) > tolerance) continue
    // Keep the earlier endpoint; bound displacement of all contracted members
    // so a chain of short edges cannot accumulate an unbounded displacement.
    const keep = Math.min(a, b), drop = Math.max(a, b)
    const keptMembers = members.get(keep) ?? [keep], droppedMembers = members.get(drop) ?? [drop]
    let maximum = 0
    for (const v of [...keptMembers, ...droppedMembers]) maximum = Math.max(maximum, distance(v, keep))
    if (maximum > tolerance) continue
    parent[drop] = keep; members.set(keep, [...keptMembers, ...droppedMembers]); members.delete(drop)
    collapsedFloorEdges++; maxDisplacementMm = Math.max(maxDisplacementMm, maximum)
  }
  if (!collapsedFloorEdges) return { mesh: input, metrics: { collapsedFloorEdges, maxDisplacementMm, collapsedFaces: 0 } }
  const out: number[] = []
  let collapsedFaces = 0
  for (let f = 0; f < ix.length; f += 3) {
    const a = root(ix[f]), b = root(ix[f + 1]), c = root(ix[f + 2])
    if (a === b || b === c || c === a) { collapsedFaces++; continue }
    out.push(a, b, c)
  }
  return { mesh: { positions: p, indices: new Uint32Array(out) }, metrics: { collapsedFloorEdges, maxDisplacementMm, collapsedFaces } }
}

/** Reconstruct the affine roof on regular Z layers as well as its existing XY
 * grid. Every cut belongs to an original edge and a plane, so adjacent faces
 * share exactly one vertex. The precision-regularized floor is already sampled in XY.
 * No face is projected or smoothed, and no volume marcher can fold the roof. */
function sliceEnvelopeLayers(input: MeshData, base: number) {
  const positions = Array.from(input.positions), indices: number[] = [], roofFaces: number[] = []
  const cuts = new Map<string, number>(), step = VOXEL_MM
  let snappedCuts = 0, maxSnapDistanceMm = 0, insertedVertices = 0, coalescedLayerCuts = 0, maxCoalescedCutDistanceMm = 0
  let sourceFace: number[] = []
  const cross = (a: number, b: number, c: number) => {
    a *= 3; b *= 3; c *= 3
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2]
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2]
    return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
  }
  const cut = (a: number, b: number, plane: number): number => {
    const lo = Math.min(a, b), hi = Math.max(a, b), key = `${lo}:${hi}:${plane}`
    const prior = cuts.get(key)
    if (prior !== undefined) return prior
    const z = base + plane * step, t = (z - positions[lo * 3 + 2]) / (positions[hi * 3 + 2] - positions[lo * 3 + 2])
    const point = [0, 1, 2].map(axis => Math.fround(positions[lo * 3 + axis] + t * (positions[hi * 3 + axis] - positions[lo * 3 + axis])))
    // Reuse an existing endpoint when a cut lies within its Float32 precision
    // neighborhood. This changes only a subdivision boundary ON the same edge,
    // never the source surface. The shared cache makes the decision coherent.
    const precisionMm = 64 * 2 ** -23 * Math.max(1, ...point.map(Math.abs))
    for (const vertex of [lo, hi]) {
      const distance = Math.hypot(...point.map((value, axis) => value - positions[vertex * 3 + axis]))
      if (distance <= precisionMm) {
        cuts.set(key, vertex); snappedCuts++; maxSnapDistanceMm = Math.max(maxSnapDistanceMm, distance)
        return vertex
      }
    }
    const id = positions.length / 3; positions.push(...point); cuts.set(key, id); insertedVertices++
    return id
  }
  const emit = (polygon: number[], roof: boolean) => {
    const poly = [...new Set(polygon)]
    if (poly.length < 3) return
    // Choose a nondegenerate fan on this convex, coplanar polygon. Keeping all
    // boundary vertices prevents T junctions along the original shared edges.
    let selected = -1, best = -Infinity
    for (let anchor = 0; anchor < poly.length; anchor++) {
      let quality = Infinity
      for (let i = 1; i + 1 < poly.length; i++) {
        const a = poly[anchor], b = poly[(anchor + i) % poly.length], c = poly[(anchor + i + 1) % poly.length]
        const n = cross(a, b, c), area = Math.hypot(...n)
        const length = (u: number, v: number) => Math.hypot(positions[u * 3] - positions[v * 3], positions[u * 3 + 1] - positions[v * 3 + 1], positions[u * 3 + 2] - positions[v * 3 + 2])
        const longest = Math.max(length(a, b), length(b, c), length(c, a))
        if (longest <= 1e-6 || area <= 1e-6 * longest || (roof ? n[2] <= 0 : n[2] >= 0)) { quality = -Infinity; break }
        quality = Math.min(quality, area / (longest * longest))
      }
      if (quality > best) { best = quality; selected = anchor }
    }
    if (selected < 0) throw Object.assign(new Error('Un corte de Bloqueo no conserva triángulos válidos a precisión Float32.'), { roof, sourceFace: sourceFace.map(v => positions.slice(v * 3, v * 3 + 3)), polygon: poly.map(v => positions.slice(v * 3, v * 3 + 3)) })
    for (let i = 1; i + 1 < poly.length; i++) {
      if (roof) roofFaces.push(indices.length / 3)
      indices.push(poly[selected], poly[(selected + i) % poly.length], poly[(selected + i + 1) % poly.length])
    }
    if (indices.length / 3 > 2_000_000) throw new Error('El remallado por capas de Bloqueo excede el presupuesto de caras.')
  }
  // A perfectly valid, narrow source triangle can have its last layer less
  // than the validator's geometric precision wide. That cap cannot be
  // triangulated with BOTH cuts retained. Coalesce only its subdivision lines
  // into the existing tip: no source vertex or source surface moves. Decide
  // before emitting any face so both neighbors use the same edge/plane cache.
  // More distant cuts make larger similar tip triangles and need no change.
  for (let f = 0; f < input.indices.length; f += 3) {
    const face = [input.indices[f], input.indices[f + 1], input.indices[f + 2]]
    for (let corner = 0; corner < 3; corner++) {
      const tip = face[corner], a = face[(corner + 1) % 3], b = face[(corner + 2) % 3]
      const z = positions[tip * 3 + 2], za = positions[a * 3 + 2], zb = positions[b * 3 + 2]
      const direction = z > za && z > zb ? -1 : z < za && z < zb ? 1 : 0
      if (!direction) continue
      const end = direction < 0 ? Math.max(za, zb) : Math.min(za, zb)
      let plane = direction < 0 ? Math.ceil((z - base) / step) - 1 : Math.floor((z - base) / step) + 1
      for (; direction * (base + plane * step - end) < 0; plane += direction) {
        const u = cut(tip, a, plane), v = cut(tip, b, plane)
        if (u === tip && v === tip) continue
        const distance = (i: number, j: number) => Math.hypot(...[0, 1, 2].map(axis => positions[i * 3 + axis] - positions[j * 3 + axis]))
        const area = Math.hypot(...cross(tip, u, v)), longest = Math.max(distance(tip, u), distance(tip, v), distance(u, v))
        if (longest > 1e-6 && area > 1e-6 * longest) break
        for (const [other, cutVertex] of [[a, u], [b, v]]) {
          if (cutVertex === tip) continue
          if (cutVertex === other) throw new Error('Un corte de Bloqueo requiere fusionar dos vértices originales; se conserva la malla anterior.')
          cuts.set(`${Math.min(tip, other)}:${Math.max(tip, other)}:${plane}`, tip)
          coalescedLayerCuts++; maxCoalescedCutDistanceMm = Math.max(maxCoalescedCutDistanceMm, distance(tip, cutVertex))
        }
      }
    }
  }
  for (let f = 0; f < input.indices.length; f += 3) {
    const face = [input.indices[f], input.indices[f + 1], input.indices[f + 2]]
    sourceFace = face
    const heights = face.map(v => positions[v * 3 + 2]), low = Math.min(...heights), high = Math.max(...heights)
    const roof = !heights.every(z => z === Math.fround(base))
    if (!roof || high - low < 1e-12) { emit(face, roof); continue }
    const first = Math.floor((low - base) / step), last = Math.floor((high - base) / step)
    for (let layer = first; layer <= last; layer++) {
      const lower = base + layer * step, upper = lower + step, polygon: number[] = []
      for (let edge = 0; edge < 3; edge++) {
        const a = face[edge], b = face[(edge + 1) % 3], za = positions[a * 3 + 2], zb = positions[b * 3 + 2], dz = zb - za
        if (dz === 0) { if (za >= lower && za <= upper) polygon.push(a, b); continue }
        const entryPlane = dz > 0 ? layer : layer + 1, exitPlane = dz > 0 ? layer + 1 : layer
        const entry = Math.max(0, (base + entryPlane * step - za) / dz)
        const exit = Math.min(1, (base + exitPlane * step - za) / dz)
        if (entry > exit || entry > 1 || exit < 0) continue
        polygon.push(entry <= 0 ? a : entry >= 1 ? b : cut(a, b, entryPlane))
        polygon.push(exit >= 1 ? b : exit <= 0 ? a : cut(a, b, exitPlane))
      }
      emit(polygon, roof)
    }
  }
  // Discard unused original/cut vertices only. No face or component is removed.
  const remap = new Int32Array(positions.length / 3).fill(-1), compact: number[] = []
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i]
    if (remap[v] < 0) { remap[v] = compact.length / 3; compact.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]) }
    indices[i] = remap[v]
  }
  return { mesh: { positions: new Float32Array(compact), indices: new Uint32Array(indices) }, roofFaces: new Uint32Array(roofFaces),
    metrics: { insertedVertices, snappedCuts, coalescedLayerCuts, maxCoalescedCutDistanceMm, maxSnapDistanceMm, sourceTriangles: input.indices.length / 3 } }
}

/** Shared reconstruction entry for an already derived affine envelope. */
export function reconstructDirectBlockoutLayers(source: MeshData, base: number) {
  const precision = regularizeFloorPrecision(source, base)
  const layered = sliceEnvelopeLayers(precision.mesh, base)
  return { ...layered, floorPrecisionRepair: precision.metrics }
}

function measureFinalDraft(mesh: MeshData, roofFaces: Uint32Array, axis: number[], sign: number) {
  const p = mesh.positions, ix = mesh.indices
  let minimumDraftAngleDegrees = 90, nonPositiveRoofTriangles = 0
  for (const face of roofFaces) {
    const a = ix[face * 3] * 3, b = ix[face * 3 + 1] * 3, c = ix[face * 3 + 2] * 3
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const length = Math.hypot(nx, ny, nz), vertical = sign * (nx * axis[0] + ny * axis[1] + nz * axis[2])
    if (!(vertical > 0)) nonPositiveRoofTriangles++
    minimumDraftAngleDegrees = Math.min(minimumDraftAngleDegrees, Math.asin(Math.max(-1, Math.min(1, vertical / length))) * DEGREES)
  }
  return { stage: 'final-world-float32' as const, examinedTriangles: roofFaces.length, floorExcludedByProvenance: true,
    minimumDraftAngleDegrees, nonPositiveRoofTriangles }
}

/** One XYZ reconstruction of the affine envelope, with a closed
 * floor regularized only at Float32 precision. No Boolean, marching voxels, iterative edge splitter or input FULL. */
export async function applyDirectBlockoutEnvelope(original: MeshData, options: DirectBlockoutOptions = {}) {
  const started = performance.now(), envelope = buildDirectBlockoutField(original, options)
  const reconstructionStarted = performance.now(), source = envelopeSolid(envelope.field, envelope.base)
  const layered = reconstructDirectBlockoutLayers(source, envelope.base), mesh = toWorld(layered.mesh, envelope.frame, envelope.sign)
  const reconstructionMs = performance.now() - reconstructionStarted
  const finalDraft = measureFinalDraft(mesh, layered.roofFaces, envelope.metrics.insertionAxis, envelope.sign)
  if (finalDraft.nonPositiveRoofTriangles || !Number.isFinite(finalDraft.minimumDraftAngleDegrees) ||
      finalDraft.minimumDraftAngleDegrees < envelope.metrics.requestedDraftAngleDegrees) {
    throw Object.assign(new Error('La superficie final de Bloqueo no conserva el ángulo de salida solicitado.'), { finalDraft, requestedDraftAngleDegrees: envelope.metrics.requestedDraftAngleDegrees })
  }
  const validationStarted = performance.now(), topology = analyzeTopology(mesh)
  const geometryValidation = validateIntersections(mesh, { maxPairs: 1 }), validationMs = performance.now() - validationStarted
  if (!topology.closed || topology.invalidFaces || topology.invalidVertices || topology.nonManifoldEdges || topology.nonManifoldVertices ||
      topology.inconsistentEdges || topology.looseVertices || !geometryValidation.valid || !geometryValidation.complete || geometryValidation.scope !== 'full') {
    throw Object.assign(new Error('El Bloqueo remallado no pasó la validación geométrica final.'), { topology, geometryValidation })
  }
  const measured = meshTopology(mesh), edges = edgeLengthStats(mesh)
  const maxEdgeBoundMm = Math.sqrt(3) * VOXEL_MM + 2 * layered.metrics.maxSnapDistanceMm + .0001
  if (edges.max > maxEdgeBoundMm) throw Object.assign(new Error('La reconstrucción de Bloqueo no cumple su espaciamiento XYZ.'), { edges, maxEdgeBoundMm })
  if (performance.now() - started > 120_000) throw new Error('El remallado de Bloqueo agotó su tiempo; se conserva la malla anterior.')
  const memory = typeof process !== 'undefined' && typeof process.memoryUsage === 'function' ? process.memoryUsage() : undefined
  return { mesh, voxelMm: VOXEL_MM, remeshed: true as const, geometryValidation, warnings: envelope.warnings,
    metrics: { blockout: { ...envelope.metrics, finalDraft, finalDraftAngleCertified: true as const, elapsedMs: performance.now() - started }, remesh: {
      method: 'layered-envelope-remesh' as const, operation: 'affine-envelope-z-slicing' as const, voxelRemesh: false as const,
      requestedEdgeMm: VOXEL_MM, gridSpacingMm: VOXEL_MM, qualityAchieved: true,
      qualityCriterion: 'xyz-spacing-final-draft-and-full-validation' as const, surfacePreserved: layered.floorPrecisionRepair.collapsedFloorEdges === 0,
      floorPrecisionRepair: layered.floorPrecisionRepair,
      surfaceReference: 'affine-envelope-before-remesh' as const, originalSurfacePreserved: false,
      inputBooleanPerformed: false, operands: 1, grid: envelope.metrics.grid, fieldKind: 'affine-roof-and-base' as const,
      layered: layered.metrics, maxEdgeBoundMm, closed: true, connectedComponents: measured.connectedComponents, volumeAfter: measured.volume,
      verticesIn: original.positions.length / 3, trianglesIn: original.indices.length / 3,
      verticesOut: mesh.positions.length / 3, trianglesOut: mesh.indices.length / 3, bounds: measured.bounds, edges, geometryValidation,
      timingsMs: { reconstruction: reconstructionMs, validation: validationMs }, elapsedMs: performance.now() - started,
      heapMb: memory ? memory.heapUsed / 1048576 : undefined, rssMb: memory ? memory.rss / 1048576 : undefined,
    } },
  }
}

export type DirectBlockoutResult = Awaited<ReturnType<typeof applyDirectBlockoutEnvelope>>
