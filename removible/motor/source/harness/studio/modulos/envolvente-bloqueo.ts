// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Envolvente cónica continua: evita extruir la escalera de una máscara XY. */
type Mesh = { positions: Float32Array; indices: Uint32Array }
export type EnvelopeField = { nodal: true; minX: number; minY: number; step: number; nx: number; ny: number; heights: Float64Array; occupied: Uint8Array }

/** Correct only deficits of the actual affine roof, then propagate its slope.
 * Source faces are clipped to the same two triangles used by envelopeSolid.
 * On each clipped polygon both Z functions are affine: its vertices suffice
 * to certify containment, including vertical source faces and cell edges. */
export function containEnvelope(field: EnvelopeField, mesh: Mesh, base: number, angle: number) {
  const {nx,ny,step,minX,minY,heights}=field, before=heights.slice(),heap:Array<[number,number]>=[]
  const rawDrop=angle>0?step/Math.tan(angle*Math.PI/180):Infinity
  // Containment needs an upward majorant, not a whole 0.3 mm layer added to
  // otherwise non-retentive anatomy. Keep rounding at one tenth of the XY
  // cell, and reduce it further for steep requested draft angles. A small
  // slope margin protects the final WORLD Float32 roof after layer slicing;
  // the unchanged final-angle and FULL checks still decide acceptance.
  const roundingLimit=step/10, slopeSafetyFactor=angle>0?.98:1
  const quantum=angle>0?roundingLimit*Math.min(1,2**Math.floor(Math.log2(rawDrop*slopeSafetyFactor/roundingLimit))):roundingLimit
  const drop=angle>0?Math.max(quantum,Math.floor(rawDrop*slopeSafetyFactor/quantum-1e-6)*quantum):Infinity
  const push=(id:number,h:number)=>{let i=heap.length;heap.push([id,h]);while(i){const p=(i-1)>>1;if(heap[p][1]>=h)break;heap[i]=heap[p];i=p}heap[i]=[id,h]}
  const roundUp = (h: number) => base + Math.ceil((h - base) / quantum) * quantum
  const raise = (id: number, h: number) => {
    if (h <= heights[id] + 1e-12) return
    heights[id] = h
    // At zero draft there is no propagation pass consuming this heap.
    if (angle > 0) push(id, h)
  }
  // Retain the continuous field instead of replacing every crossed cell by
  // its highest source point. Seed every finite node: the stricter Float32
  // slope margin must also cover edges that needed no containment correction.
  for (let i = 0; i < heights.length; i++) {
    heights[i] = Number.isFinite(heights[i]) ? roundUp(Math.max(base, heights[i])) : base
    if (angle > 0) push(i, heights[i])
  }
  // Clip in the same order and precision as the affine construction. Buffers
  // are local to this operation. Each of five clips can at most double the
  // incoming vertex count, including points repeated on a cell boundary.
  const triangle = new Float64Array(9)
  const first = new Float64Array(3 * 3 * 2 ** 5), second = new Float64Array(first.length)
  const clip = (input: Float64Array, count: number, axis: number, edge: number, sign: number, output: Float64Array) => {
    let cursor = 0
    for (let i = 0; i < count; i++) {
      const a = 3 * i, b = 3 * ((i + 1) % count)
      const inside = sign * (input[a + axis] - edge) >= -1e-12
      const next = sign * (input[b + axis] - edge) >= -1e-12
      if (inside) {
        output[cursor++] = input[a]; output[cursor++] = input[a + 1]; output[cursor++] = input[a + 2]
      }
      if (inside !== next) {
        const t = (edge - input[a + axis]) / (input[b + axis] - input[a + axis])
        for (let k = 0; k < 3; k++) output[cursor++] = input[a + k] + t * (input[b + k] - input[a + k])
      }
    }
    return cursor / 3
  }
  const diagonalClip = (count: number, edge: number, sign: number) => {
    let cursor = 0
    for (let i = 0; i < count; i++) {
      const a = 3 * i, b = 3 * ((i + 1) % count)
      const da = sign * (second[a] - second[a + 1] - edge)
      const db = sign * (second[b] - second[b + 1] - edge)
      const inside = da >= -1e-12, next = db >= -1e-12
      if (inside) {
        first[cursor++] = second[a]; first[cursor++] = second[a + 1]; first[cursor++] = second[a + 2]
      }
      if (inside !== next) {
        const t = da / (da - db)
        for (let k = 0; k < 3; k++) first[cursor++] = second[a + k] + t * (second[b + k] - second[a + k])
      }
    }
    return cursor / 3
  }
  const containPoint = (ids: number[], weights: number[], z: number, ceiling: number) => {
    // Equal increments give a small local correction, but a node already on
    // the source roof must not be lifted again to compensate for an outside
    // corner. Saturate at this polygon's highest Z and redistribute the
    // remaining barycentric deficit among the other (at most three) nodes.
    for (let pass = 0; pass < 3; pass++) {
      let roof = 0, weight = 0, room = Infinity
      for (let k = 0; k < 3; k++) {
        const h = heights[ids[k]]
        roof += weights[k] * h
        if (weights[k] > 0 && h < ceiling) {
          weight += weights[k]; room = Math.min(room, ceiling - h)
        }
      }
      const deficit = z - roof
      if (deficit <= 1e-12) return
      if (!(weight > 0)) break
      const increment = Math.min(room, deficit / weight)
      for (let k = 0; k < 3; k++) if (weights[k] > 0 && heights[ids[k]] < ceiling) {
        raise(ids[k], Math.min(ceiling, roundUp(heights[ids[k]] + increment)))
      }
    }
    const roof = weights.reduce((sum, weight, k) => sum + weight * heights[ids[k]], 0)
    if (z - roof > 1e-10) throw new Error('La contención afín de Bloqueo no pudo cubrir una cara fuente.')
  }
  let cells = 0
  for (let f = 0; f < mesh.indices.length; f += 3) {
    for (let k = 0; k < 3; k++) {
      const v = 3 * mesh.indices[f + k]
      for (let axis = 0; axis < 3; axis++) triangle[k * 3 + axis] = mesh.positions[v + axis]
    }
    const x0 = Math.max(0, Math.floor((Math.min(triangle[0], triangle[3], triangle[6]) - minX) / step))
    const x1 = Math.min(nx - 2, Math.floor((Math.max(triangle[0], triangle[3], triangle[6]) - minX) / step))
    const y0 = Math.max(0, Math.floor((Math.min(triangle[1], triangle[4], triangle[7]) - minY) / step))
    const y1 = Math.min(ny - 2, Math.floor((Math.max(triangle[1], triangle[4], triangle[7]) - minY) / step))
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if (++cells > 30_000_000) throw new Error('La contención continua de Bloqueo excede el presupuesto de celdas.')
      let n = clip(triangle, 3, 0, minX + x * step, 1, first)
      n = clip(first, n, 0, minX + (x + 1) * step, -1, second)
      n = clip(second, n, 1, minY + y * step, 1, first)
      n = clip(first, n, 1, minY + (y + 1) * step, -1, second)
      if (!n) continue
      const cellX = minX + x * step, cellY = minY + y * step, a = y * nx + x
      for (const upper of [true, false]) {
        const count = diagonalClip(n, cellX - cellY, upper ? 1 : -1)
        if (!count) continue
        let highest = base
        for (let i = 0; i < count; i++) highest = Math.max(highest, first[i * 3 + 2])
        const ceiling = roundUp(highest), ids = upper ? [a, a + 1, a + nx + 1] : [a, a + nx + 1, a + nx]
        for (let i = 0; i < count; i++) {
          const u = (first[i * 3] - cellX) / step, v = (first[i * 3 + 1] - cellY) / step
          // Clip tolerances can leave a coordinate a few ULP beyond an edge.
          // Nonnegative normalized weights keep every later raise monotone.
          const weights = (upper ? [1 - u, u - v, v] : [1 - v, u, v - u]).map(value => Math.max(0, value))
          const sum = weights[0] + weights[1] + weights[2]
          for (let k = 0; k < 3; k++) weights[k] /= sum
          containPoint(ids, weights, first[i * 3 + 2], ceiling)
        }
      }
    }
  }
  if(angle>0){
    while(heap.length){
      const [id,h]=heap[0],last=heap.pop()!;
      if(heap.length){let i=0;while(2*i+1<heap.length){let c=2*i+1;if(c+1<heap.length&&heap[c+1][1]>heap[c][1])c++;if(heap[c][1]<=last[1])break;heap[i]=heap[c];i=c}heap[i]=last}
      if(h<heights[id])continue
      const x=id%nx,y=Math.floor(id/nx)
      for(const next of [x? id-1:-1,x+1<nx?id+1:-1,y?id-nx:-1,y+1<ny?id+nx:-1])if(next>=0)raise(next,h-drop)
    }
  }
  let maxLiftMm=0
  for(let i=0;i<heights.length;i++){
    maxLiftMm=Math.max(maxLiftMm,heights[i]-Math.max(base,before[i]));field.occupied[i]=heights[i]>base?1:0
    if((i<nx||i>=nx*(ny-1)||i%nx===0||i%nx===nx-1)&&heights[i]>base)throw new Error('La contención de Bloqueo alcanza el límite de la rejilla.')
  }
  return {method:'clipped-triangle-affine-deficit',maxLiftMm,examinedCells:cells,sourceContained:true,
    upwardRoundingMm:quantum,slopeSafetyFactor,maximumNeighborDropMm:angle>0?drop:null}
}

export function continuousEnvelope(mesh: Mesh, requestedCell: number, maxCells: number, angle: number, base: number, warnings: string[]): EnvelopeField {
  const p = mesh.positions, idx = mesh.indices, tangent = Math.tan(angle * Math.PI / 180), cot = 1 / tangent
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = base
  for (let i = 0; i < p.length; i += 3) {
    minX = Math.min(minX, p[i]); maxX = Math.max(maxX, p[i])
    minY = Math.min(minY, p[i + 1]); maxY = Math.max(maxY, p[i + 1]); maxZ = Math.max(maxZ, p[i + 2])
  }
  const pad = (maxZ - base) * tangent + requestedCell * 2
  minX -= pad; minY -= pad; maxX += pad; maxY += pad
  let step = requestedCell
  const dimensions = () => [Math.ceil((maxX - minX) / step) + 1, Math.ceil((maxY - minY) / step) + 1]
  let [nx, ny] = dimensions()
  while (nx * ny > maxCells) { step *= Math.max(1.01, Math.sqrt(nx * ny / maxCells)); [nx, ny] = dimensions() }
  if (step > requestedCell) warnings.push(`Celda agrandada a ${step.toFixed(3)} mm (tope ${maxCells} celdas).`)
  const heights = new Float64Array(nx * ny).fill(-Infinity), occupied = new Uint8Array(nx * ny)
  const faces = Array.from({ length: idx.length / 3 }, (_, i) => i * 3)
  const faceZ = new Float32Array(faces.length)
  for (const t of faces) faceZ[t / 3] = Math.max(p[idx[t] * 3 + 2], p[idx[t + 1] * 3 + 2], p[idx[t + 2] * 3 + 2])
  faces.sort((a, b) => faceZ[b / 3] - faceZ[a / 3])
  for (const t of faces) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3
    const ax = p[a], ay = p[a + 1], az = p[a + 2], bx = p[b], by = p[b + 1], bz = p[b + 2], cx = p[c], cy = p[c + 1], cz = p[c + 2]
    const high = Math.max(az, bz, cz), radius = Math.max(0, high - base) * tangent + step * 2
    const faceMinX = Math.min(ax, bx, cx), faceMaxX = Math.max(ax, bx, cx), faceMinY = Math.min(ay, by, cy), faceMaxY = Math.max(ay, by, cy)
    const x0 = Math.max(0, Math.floor((faceMinX - radius - minX) / step)), x1 = Math.min(nx - 1, Math.ceil((faceMaxX + radius - minX) / step))
    const y0 = Math.max(0, Math.floor((faceMinY - radius - minY) / step)), y1 = Math.min(ny - 1, Math.ceil((faceMaxY + radius - minY) / step))
    // Every point on this triangle is at most `high`, and at least as far in
    // XY as its bounding rectangle. Its cone cannot improve a cell beyond
    // (high - currentHeight) * tan(angle). Expand that reach generously for
    // double rounding, translated coordinates and the edge projection below;
    // ties and cells with no finite value still follow the unchanged evaluator.
    const boundSlack = 512 * Number.EPSILON * Math.max(1, Math.abs(ax), Math.abs(ay), Math.abs(az), Math.abs(bx), Math.abs(by), Math.abs(bz), Math.abs(cx), Math.abs(cy), Math.abs(cz), Math.abs(base), radius, step) * Math.max(1, Math.abs(tangent))
    const canBound = tangent > 0 && Number.isFinite(cot) && Number.isFinite(boundSlack)
    const det = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    const edges = [[ax, ay, az, bx, by, bz], [bx, by, bz, cx, cy, cz], [cx, cy, cz, ax, ay, az]].map(([x, y, z, ex, ey, ez]) => {
      const length = Math.hypot(ex - x, ey - y), ux = length ? (ex - x) / length : 0, uy = length ? (ey - y) / length : 0
      const slope = length ? (ez - z) / length : Infinity
      return { x, y, z, ex, ey, ez, length, ux, uy, slope, factor: Math.abs(slope) < cot ? slope / Math.sqrt(cot * cot - slope * slope) : NaN }
    })
    for (let j = y0; j <= y1; j++) {
      const y = minY + j * step
      const dyBox = y < faceMinY ? faceMinY - y : y > faceMaxY ? y - faceMaxY : 0
      const dyBoxSquared = dyBox * dyBox
      for (let i = x0; i <= x1; i++) {
        const k = j * nx + i
        if (heights[k] >= high) continue
        const x = minX + i * step
        if (canBound) {
          const dxBox = x < faceMinX ? faceMinX - x : x > faceMaxX ? x - faceMaxX : 0
          const reach = (high - heights[k]) * tangent + boundSlack
          if (dxBox * dxBox + dyBoxSquared > reach * reach) continue
        }
        let h = -Infinity
        if (Math.abs(det) > 1e-18) {
          const u = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / det
          const v = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / det
          if (u >= 0 && v >= 0 && u + v <= 1) h = az + u * (bz - az) + v * (cz - az)
        }
        for (const e of edges) {
          if (!Number.isFinite(e.factor)) {
            h = Math.max(h, e.z - cot * Math.hypot(x - e.x, y - e.y), e.ez - cot * Math.hypot(x - e.ex, y - e.ey))
          } else {
            const dx = x - e.x, dy = y - e.y, along = dx * e.ux + dy * e.uy, perpendicular = Math.abs(dx * e.uy - dy * e.ux)
            const s = Math.max(0, Math.min(e.length, along + perpendicular * e.factor))
            h = Math.max(h, e.z + s * e.slope - cot * Math.hypot(along - s, perpendicular))
          }
        }
        if (h > heights[k]) heights[k] = h
      }
    }
  }
  for (let k = 0; k < heights.length; k++) if (heights[k] > base) occupied[k] = 1
  return { nodal: true, minX, minY, step, nx, ny, heights, occupied }
}

/** Recorta cada triángulo de la envolvente contra la base; comparte todas las
 * intersecciones y cose el fondo reutilizando los vértices del contorno. */
export function envelopeSolid(field: Omit<EnvelopeField, 'nodal'>, base: number): Mesh {
  const { nx, ny, minX, minY, step } = field
  // Un nodo de base puede quedar unas ULP por encima del plano al evaluar
  // el cono. Reutilizar su vértice evita una lámina de espesor numérico.
  const heights = new Float64Array(field.heights)
  for (let k = 0; k < heights.length; k++) {
    const h = heights[k]
    const roundoff = 32 * Number.EPSILON * Math.max(1, Math.abs(base), Math.abs(h), step)
    if (Number.isFinite(h) && Math.abs(h - base) <= roundoff) heights[k] = base
  }
  const positions: number[] = [], indices: number[] = [], top = new Map<number, number>(), bottom = new Map<number, number>(), cuts = new Map<string, number>()
  const vertex = (k: number) => {
    let id = top.get(k)
    if (id === undefined) { id = positions.length / 3; positions.push(minX + (k % nx) * step, minY + Math.floor(k / nx) * step, heights[k]); top.set(k, id) }
    return id
  }
  const cut = (a: number, b: number) => {
    if (heights[a] === base) return vertex(a)
    if (heights[b] === base) return vertex(b)
    const lo = Math.min(a, b), hi = Math.max(a, b), key = `${lo}:${hi}`
    let id = cuts.get(key)
    if (id === undefined) {
      const ha = heights[lo], hb = heights[hi]
      if (!Number.isFinite(ha) || !Number.isFinite(hb)) throw new Error('La envolvente de Bloqueo no cubre el contorno de la base.')
      const ratio = (base - ha) / (hb - ha)
      id = positions.length / 3; positions.push(minX + ((lo % nx) + ((hi % nx) - (lo % nx)) * ratio) * step, minY + (Math.floor(lo / nx) + (Math.floor(hi / nx) - Math.floor(lo / nx)) * ratio) * step, base); cuts.set(key, id)
    }
    return id
  }
  const floor = (id: number) => {
    if (positions[id * 3 + 2] === base) return id
    let f = bottom.get(id)
    if (f === undefined) { f = positions.length / 3; positions.push(positions[id * 3], positions[id * 3 + 1], base); bottom.set(id, f) }
    return f
  }
  const triangle = (a: number, b: number, c: number) => {
    const vertices = [a, b, c], poly: number[] = []
    for (let q = 0; q < 3; q++) {
      const u = vertices[q], v = vertices[(q + 1) % 3], inside = heights[u] > base, next = heights[v] > base
      if (inside) poly.push(vertex(u))
      if (inside !== next) poly.push(cut(u, v))
    }
    const unique = [...new Set(poly)]
    for (let q = 1; q + 1 < unique.length; q++) {
      const [u, v, w] = [unique[0], unique[q], unique[q + 1]]
      indices.push(u, v, w, floor(u), floor(w), floor(v))
    }
  }
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = j * nx + i, b = a + 1, d = a + nx, c = d + 1
    triangle(a, b, c); triangle(a, c, d)
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) }
}
