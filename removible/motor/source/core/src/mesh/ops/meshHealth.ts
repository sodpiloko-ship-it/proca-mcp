// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Chequeo de "salud" de malla (puro, headless): manifold / estanqueidad / NaN.
// Convierte la verificación clínica de "que el usuario lo mire" en aserciones: una
// pieza imprimible/fresable debe ser CERRADA (toda arista compartida por exactamente
// 2 triángulos) y sin valores no finitos. Reutilizable como gate previo a
// export/booleano y en tests de interface/crown/ppr.

import { findSelfIntersectionsBvh, type SelfIntersectionBvhReport } from './selfIntersectionBvh'

export interface ManifoldReport {
  triangles: number
  /** Aristas en UN solo triángulo = borde abierto (malla no estanca). */
  openEdges: number
  /** Aristas en MÁS de 2 triángulos = no-variedad (geometría sucia). */
  nonManifoldEdges: number
  hasNonFinite: boolean
  /** Indices que no apuntan a un vertice real: NaN, fraccionarios, negativos o fuera de rango. */
  invalidIndices: number
  /** Cerrada y limpia: sin bordes abiertos, sin no-variedad, sin NaN/Inf. */
  watertight: boolean
}

export interface PrintableModelExportGate {
  ok: boolean
  report: ManifoldReport
  orientability: OrientabilityReport
  bbox: { width: number; depth: number; height: number }
  signedVolume: number
  volume: number
  degenerateTriangles: number
  openBoundaryLoops: number
  bottomDrainageLoops: number
  /** Fraccion de caras que atraviesan una arista interna en el MISMO sentido que su vecina (winding
   *  local INCONSISTENTE = normal invertida respecto al vecino). Complementa el signo del volumen
   *  firmado (orientacion GLOBAL): esta mide la orientacion LOCAL cara-a-cara. */
  invertedWindingFraction: number
  /** Resultado del check BVH de auto-interseccion; solo presente si se pidio (opts.selfIntersection). */
  selfIntersection?: SelfIntersectionBvhReport
  reasons: string[]
  message: string
}

export interface PrintableModelSelfIntersectionOptions {
  /** Correr el check BVH triangulo-triangulo (~5-6 s en 688k tris): SOLO camino de EXPORT, nunca preview. */
  check?: boolean
  /** Reporte precomputado (p.ej. de un worker); si viene, no se recalcula aunque check sea true. */
  report?: SelfIntersectionBvhReport
  /** Umbral de segmento GRAVE en mm (default 0.5, mismo criterio del gate O(n^2) previo). */
  severeSegmentMm?: number
  /**
   * 'block' (default): pares graves > 0 bloquean el export — vara para el camino SWEPT, que debe
   * salir limpio por construccion. 'warn': degrada a advertencia con conteo — CALIBRACION HONESTA
   * para el fallback VOLUMETRICO, que hoy mide 1,898 pares >0.5 mm en la arcada real; con vara
   * 'block' bloquearia SIEMPRE, asi que se reporta sin silenciar el dato mientras exista.
   */
  mode?: 'block' | 'warn'
  /**
   * Origen del modo 'warn' para redactar el detalle sin mentir: 'volumetric' = fallback voxel (los
   * pares son cruces reales del pipeline volumetrico); 'csg-seam' = commit CSG certificado por Manifold
   * (los pares son slivers de costura del boolean, no interpenetracion). Solo afecta el TEXTO; la
   * severidad la sigue fijando `mode`. Default 'volumetric' (retrocompat con el unico caller previo).
   */
  warnReason?: 'volumetric' | 'csg-seam'
}

export interface PrintableModelExportGateOptions {
  /** Los modelos huecos con fondo abierto llevan una boca de drenaje intencional; no es falla de export. */
  allowOpenDrainage?: boolean
  /** ItemSize original del atributo position de Three.js; MODELOS debe exportar ternas XYZ reales. */
  positionItemSize?: number
  /** ItemSize original del indice de Three.js; MODELOS debe exportar una lista escalar de vertices. */
  indexItemSize?: number
  /** Normales de vertice opcionales; si vienen corruptas, el STL/subida debe avisar antes de manufactura. */
  normals?: ArrayLike<number>
  /** MODELOS exporta mallas de manufactura con normales; si faltan, debe avisar antes de enviar a slicer/Ops. */
  requireNormals?: boolean
  /** ItemSize original del atributo normal de Three.js; MODELOS debe tratar normales como ternas XYZ. */
  normalItemSize?: number
  /** Colores de vertice opcionales; si vienen corruptos, el modelo visual puede esconder un error antes de manufactura. */
  colors?: ArrayLike<number> | { values: ArrayLike<number>; itemSize?: number }
  /** Check BVH de auto-interseccion (caro): opt-in explicito del camino de EXPORT. */
  selfIntersection?: PrintableModelSelfIntersectionOptions
}

const MIN_PRINTABLE_MODEL_EXTENT_MM = 0.25 // [DATO] debajo de esto el STL parece degenerado, no una pieza dental imprimible.
const MAX_PRINTABLE_MODEL_EXTENT_MM = 250 // [DATO] encima de esto suele ser escala/unidades corruptas para un modelo dental imprimible.
const MIN_PRINTABLE_MODEL_VOLUME_MM3 = 0.01 // [DATO] volumen numerico minimo para descartar sopas planas/vacias.
const MIN_PRINTABLE_MODEL_TRIANGLE_AREA_MM2 = 1e-8 // [DATO] debajo de esto el triangulo no aporta manufactura y suele romper slicers.
const MIN_NORMAL_LENGTH_SQ = 1e-12 // Normales casi cero no describen orientacion util para manufactura/export.

function isValidIndex(index: number, vertexCount: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < vertexCount
}

function countInvalidIndices(positions: Float32Array, indices: ArrayLike<number>): number {
  const vertexCount = Math.floor(positions.length / 3)
  let invalid = 0
  for (let i = 0; i < indices.length; i++) {
    if (!isValidIndex(indices[i], vertexCount)) invalid++
  }
  return invalid
}

function diagnoseVertexAttribute(values: ArrayLike<number> | undefined, vertexCount: number, itemSize: number): { nonFinite: number; incompleteScalars: number; countMismatch: number } {
  if (!values) return { nonFinite: 0, incompleteScalars: 0, countMismatch: 0 }
  const stride = Number.isInteger(itemSize) && itemSize > 0 ? itemSize : 3
  let nonFinite = 0
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(values[i])) nonFinite++
  }
  const incompleteScalars = values.length % stride
  const itemCount = Math.floor(values.length / stride)
  const countMismatch = itemCount === vertexCount ? 0 : Math.abs(itemCount - vertexCount)
  return { nonFinite, incompleteScalars, countMismatch }
}

function countDegenerateNormalVectors(values: ArrayLike<number> | undefined, itemSize: number): number {
  if (!values) return 0
  const stride = Number.isInteger(itemSize) && itemSize > 0 ? itemSize : 3
  let degenerate = 0
  for (let i = 0; i + stride - 1 < values.length; i += stride) {
    const x = values[i]
    const y = values[i + 1]
    const z = values[i + 2]
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
    if (x * x + y * y + z * z <= MIN_NORMAL_LENGTH_SQ) degenerate += 1
  }
  return degenerate
}

function diagnoseVertexColors(colors: PrintableModelExportGateOptions['colors'], vertexCount: number): { nonFinite: number; incompleteScalars: number; countMismatch: number; invalidItemSize: number } {
  if (!colors) return { nonFinite: 0, incompleteScalars: 0, countMismatch: 0, invalidItemSize: 0 }
  const maybeWrapped = colors as { values?: unknown; itemSize?: number }
  if (maybeWrapped.values !== undefined && typeof maybeWrapped.values !== 'function') {
    const itemSize = maybeWrapped.itemSize ?? 3
    return {
      ...diagnoseVertexAttribute(maybeWrapped.values as ArrayLike<number>, vertexCount, itemSize),
      invalidItemSize: itemSize === 3 || itemSize === 4 ? 0 : itemSize
    }
  }
  return { ...diagnoseVertexAttribute(colors as ArrayLike<number>, vertexCount, 3), invalidItemSize: 0 }
}

function countDegenerateTriangles(positions: Float32Array, indices: ArrayLike<number>): number {
  const vertexCount = Math.floor(positions.length / 3)
  let degenerate = 0
  const minAreaSq = MIN_PRINTABLE_MODEL_TRIANGLE_AREA_MM2 * MIN_PRINTABLE_MODEL_TRIANGLE_AREA_MM2
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i]
    const b = indices[i + 1]
    const c = indices[i + 2]
    if (!isValidIndex(a, vertexCount) || !isValidIndex(b, vertexCount) || !isValidIndex(c, vertexCount)) continue
    if (a === b || b === c || a === c) {
      degenerate += 1
      continue
    }
    const ia = a * 3
    const ib = b * 3
    const ic = c * 3
    const ax = positions[ia], ay = positions[ia + 1], az = positions[ia + 2]
    const bx = positions[ib], by = positions[ib + 1], bz = positions[ib + 2]
    const cx = positions[ic], cy = positions[ic + 1], cz = positions[ic + 2]
    if (
      !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
      !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz) ||
      !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)
    ) {
      continue
    }
    const abx = bx - ax
    const aby = by - ay
    const abz = bz - az
    const acx = cx - ax
    const acy = cy - ay
    const acz = cz - az
    const crossX = aby * acz - abz * acy
    const crossY = abz * acx - abx * acz
    const crossZ = abx * acy - aby * acx
    const areaSq = (crossX * crossX + crossY * crossY + crossZ * crossZ) * 0.25
    if (areaSq <= minAreaSq) degenerate += 1
  }
  return degenerate
}

function signedMeshVolumeMm3(positions: Float32Array, indices: ArrayLike<number>): number {
  const vertexCount = Math.floor(positions.length / 3)
  let volume = 0
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i]
    const b = indices[i + 1]
    const c = indices[i + 2]
    if (!isValidIndex(a, vertexCount) || !isValidIndex(b, vertexCount) || !isValidIndex(c, vertexCount)) return NaN
    const ia = a * 3
    const ib = b * 3
    const ic = c * 3
    const ax = positions[ia], ay = positions[ia + 1], az = positions[ia + 2]
    const bx = positions[ib], by = positions[ib + 1], bz = positions[ib + 2]
    const cx = positions[ic], cy = positions[ic + 1], cz = positions[ic + 2]
    volume += (
      ax * (by * cz - bz * cy) -
      ay * (bx * cz - bz * cx) +
      az * (bx * cy - by * cx)
    ) / 6
  }
  return volume
}

function analyzeOpenBoundaryLoops(positions: Float32Array, indices: ArrayLike<number>, weldEps = 1e-5): { loopCount: number; bottomDrainageLoops: number } {
  const vertexCount = Math.floor(positions.length / 3)
  const canon = new Map<string, number>()
  const canonPos: number[] = []
  let minY = Infinity
  let maxY = -Infinity
  const inv = weldEps > 0 ? 1 / weldEps : 1
  const idOf = (i: number): number => {
    const x = positions[i * 3]
    const y = positions[i * 3 + 1]
    const z = positions[i * 3 + 2]
    const k =
      Math.round(x * inv) +
      '_' +
      Math.round(y * inv) +
      '_' +
      Math.round(z * inv)
    let c = canon.get(k)
    if (c === undefined) {
      c = canon.size
      canon.set(k, c)
      canonPos[c * 3] = x
      canonPos[c * 3 + 1] = y
      canonPos[c * 3 + 2] = z
      if (Number.isFinite(y)) {
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
    return c
  }
  const edgeCounts = new Map<string, number>()
  const bump = (a: number, b: number): void => {
    if (a === b) return
    const k = a < b ? `${a}:${b}` : `${b}:${a}`
    edgeCounts.set(k, (edgeCounts.get(k) ?? 0) + 1)
  }
  for (let i = 0; i + 2 < indices.length; i += 3) {
    if (!isValidIndex(indices[i], vertexCount) || !isValidIndex(indices[i + 1], vertexCount) || !isValidIndex(indices[i + 2], vertexCount)) continue
    const a = idOf(indices[i])
    const b = idOf(indices[i + 1])
    const c = idOf(indices[i + 2])
    bump(a, b)
    bump(b, c)
    bump(c, a)
  }
  const adjacency = new Map<number, Set<number>>()
  for (const [key, count] of edgeCounts) {
    if (count !== 1) continue
    const [aRaw, bRaw] = key.split(':')
    const a = Number(aRaw)
    const b = Number(bRaw)
    if (!Number.isInteger(a) || !Number.isInteger(b)) continue
    if (!adjacency.has(a)) adjacency.set(a, new Set())
    if (!adjacency.has(b)) adjacency.set(b, new Set())
    adjacency.get(a)!.add(b)
    adjacency.get(b)!.add(a)
  }
  let loopCount = 0
  let bottomDrainageLoops = 0
  const seen = new Set<number>()
  const height = Number.isFinite(maxY - minY) ? Math.max(0, maxY - minY) : 0
  const bottomTolerance = Math.max(weldEps * 4, height * 0.05, MIN_PRINTABLE_MODEL_EXTENT_MM)
  for (const start of adjacency.keys()) {
    if (seen.has(start)) continue
    loopCount += 1
    const stack = [start]
    seen.add(start)
    let vertices = 0
    let nearBottom = 0
    while (stack.length) {
      const v = stack.pop()!
      vertices += 1
      const y = canonPos[v * 3 + 1]
      if (Number.isFinite(y) && Math.abs(y - minY) <= bottomTolerance) nearBottom += 1
      for (const next of adjacency.get(v) ?? []) {
        if (seen.has(next)) continue
        seen.add(next)
        stack.push(next)
      }
    }
    if (vertices > 0 && nearBottom === vertices) bottomDrainageLoops += 1
  }
  return { loopCount, bottomDrainageLoops }
}

/**
 * Fraccion de caras con winding LOCAL inconsistente respecto a sus vecinas. Suelda por POSICION
 * (weldEps, como manifoldReport). Para cada arista interior compartida por EXACTAMENTE 2 triangulos,
 * un winding consistente las hace recorrer la arista (a→b) en sentidos OPUESTOS; si la recorren en
 * el MISMO sentido, una de las dos esta volteada. Cuenta cada cara implicada en >=1 arista
 * inconsistente y divide entre el total. THREE-free y barato — mide orientacion LOCAL (la global la
 * da el signo del volumen firmado). NO usa GWN, asi que NO se confunde con las laminas dobles del
 * escaner (que dan senal |GWN|>0.5 sin ser winding invertido). Aristas de borde o no-variedad se
 * ignoran (las cubren openEdges/nonManifoldEdges). Devuelve 0 si no hay aristas interiores.
 */
export function invertedWindingFraction(positions: Float32Array, indices: ArrayLike<number>, weldEps = 1e-5): number {
  const vertexCount = Math.floor(positions.length / 3)
  const canon = new Map<string, number>()
  const inv = weldEps > 0 ? 1 / weldEps : 1
  const idOf = (i: number): number => {
    const k = Math.round(positions[i * 3] * inv) + '_' + Math.round(positions[i * 3 + 1] * inv) + '_' + Math.round(positions[i * 3 + 2] * inv)
    let c = canon.get(k)
    if (c === undefined) { c = canon.size; canon.set(k, c) }
    return c
  }
  // Por cada arista DIRIGIDA (a→b) guarda las caras que la recorren en ese sentido.
  const dir = new Map<string, number[]>()
  const push = (a: number, b: number, t: number): void => {
    if (a === b) return
    const k = a + ':' + b
    let arr = dir.get(k)
    if (!arr) dir.set(k, (arr = []))
    arr.push(t)
  }
  const tcount = Math.floor(indices.length / 3)
  const faceA: number[] = new Array(tcount)
  const faceB: number[] = new Array(tcount)
  const faceC: number[] = new Array(tcount)
  for (let t = 0; t < tcount; t++) {
    const ia = indices[t * 3], ib = indices[t * 3 + 1], ic = indices[t * 3 + 2]
    if (!isValidIndex(ia, vertexCount) || !isValidIndex(ib, vertexCount) || !isValidIndex(ic, vertexCount)) { faceA[t] = -1; continue }
    const a = idOf(ia), b = idOf(ib), c = idOf(ic)
    faceA[t] = a; faceB[t] = b; faceC[t] = c
    push(a, b, t); push(b, c, t); push(c, a, t)
  }
  const badFaces = new Set<number>()
  const markPair = (a: number, b: number): void => {
    // Arista NO dirigida {a,b}: cuenta cuantas caras la recorren a→b vs b→a. Compartida por 2
    // triangulos con winding consistente ⇒ una a→b y otra b→a (1 y 1). Si van 2-y-0 en un sentido,
    // el par es inconsistente (misma direccion) ⇒ marca ambas caras.
    const fwd = dir.get(a + ':' + b) ?? []
    const bwd = dir.get(b + ':' + a) ?? []
    if (fwd.length + bwd.length !== 2) return // borde (1) o no-variedad (>2): fuera de alcance
    if (fwd.length === 2) { badFaces.add(fwd[0]); badFaces.add(fwd[1]) }
    else if (bwd.length === 2) { badFaces.add(bwd[0]); badFaces.add(bwd[1]) }
  }
  const seen = new Set<string>()
  for (let t = 0; t < tcount; t++) {
    if (faceA[t] < 0) continue
    const tri: Array<[number, number]> = [[faceA[t], faceB[t]], [faceB[t], faceC[t]], [faceC[t], faceA[t]]]
    for (const [a, b] of tri) {
      const uk = a < b ? a + ':' + b : b + ':' + a
      if (seen.has(uk)) continue
      seen.add(uk)
      markPair(a, b)
    }
  }
  let valid = 0
  for (let t = 0; t < tcount; t++) if (faceA[t] >= 0) valid++
  return valid > 0 ? badFaces.size / valid : 0
}

/** Gate previo a exportar/subir MODELOS: no bloquea por si el usuario insiste, pero genera
 *  un mensaje duro y testeable cuando la pieza no parece lista para manufactura. */
export function validatePrintableModelForExport(
  positions: Float32Array,
  indices: ArrayLike<number>,
  opts: PrintableModelExportGateOptions = {}
): PrintableModelExportGate {
  const report = manifoldReport(positions, indices)
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2]
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  const bbox = {
    width: Number.isFinite(maxX - minX) ? maxX - minX : 0,
    depth: Number.isFinite(maxZ - minZ) ? maxZ - minZ : 0,
    height: Number.isFinite(maxY - minY) ? maxY - minY : 0
  }
  const invalidIndices = countInvalidIndices(positions, indices)
  const incompleteVertexScalars = positions.length % 3
  const incompleteIndexScalars = indices.length % 3
  const invalidPositionItemSize = opts.positionItemSize !== undefined && opts.positionItemSize !== 3
  const invalidIndexItemSize = opts.indexItemSize !== undefined && opts.indexItemSize !== 1
  const invalidNormalItemSize = opts.normalItemSize !== undefined && opts.normalItemSize !== 3
  const normalItemSizeForDiag = opts.normalItemSize ?? 3
  const normalDiag = diagnoseVertexAttribute(opts.normals, Math.floor(positions.length / 3), normalItemSizeForDiag)
  const degenerateNormals = invalidNormalItemSize ? 0 : countDegenerateNormalVectors(opts.normals, normalItemSizeForDiag)
  const colorDiag = diagnoseVertexColors(opts.colors, Math.floor(positions.length / 3))
  const degenerateTriangles = countDegenerateTriangles(positions, indices)
  const signedVolume = signedMeshVolumeMm3(positions, indices)
  const volume = Math.abs(signedVolume)
  const invWindingFraction = invertedWindingFraction(positions, indices)
  const orientability = orientabilityReport(positions, indices)
  const reasons: string[] = []
  const boundary = report.openEdges > 0 ? analyzeOpenBoundaryLoops(positions, indices) : { loopCount: 0, bottomDrainageLoops: 0 }
  const openBoundaryLoops = boundary.loopCount
  const bottomDrainageLoops = boundary.bottomDrainageLoops
  const openDrainageOnly =
    !!opts.allowOpenDrainage &&
    report.openEdges > 0 &&
    openBoundaryLoops > 0 &&
    bottomDrainageLoops === openBoundaryLoops &&
    report.nonManifoldEdges === 0 &&
    !report.hasNonFinite
  if (!report.watertight && !openDrainageOnly) reasons.push(`no es estanco: openEdges=${report.openEdges}, nonManifoldEdges=${report.nonManifoldEdges}`)
  if (opts.allowOpenDrainage && report.openEdges > 0 && openBoundaryLoops > 1 && bottomDrainageLoops !== openBoundaryLoops) {
    reasons.push(`drenaje abierto ambiguo: loops abiertos=${openBoundaryLoops}, loops inferiores=${bottomDrainageLoops}`)
  }
  if (opts.allowOpenDrainage && report.openEdges > 0 && openBoundaryLoops === 1 && bottomDrainageLoops !== openBoundaryLoops) {
    reasons.push('drenaje abierto fuera de la base inferior')
  }
  if (invalidIndices > 0) reasons.push(`indices fuera de rango: ${invalidIndices}`)
  if (invalidPositionItemSize) reasons.push(`atributo de vertices no es XYZ: itemSize=${opts.positionItemSize}`)
  if (opts.requireNormals && !opts.normals) reasons.push('faltan normales de vertice')
  if (invalidNormalItemSize) reasons.push(`atributo de normales no es XYZ: itemSize=${opts.normalItemSize}`)
  if (incompleteVertexScalars > 0) reasons.push(`buffer de vertices incompleto: sobran ${incompleteVertexScalars} coordenada(s)`)
  if (invalidIndexItemSize) reasons.push(`atributo de indices no es escalar: itemSize=${opts.indexItemSize}`)
  if (incompleteIndexScalars > 0) reasons.push(`buffer de indices incompleto: sobran ${incompleteIndexScalars} indice(s)`)
  if (normalDiag.countMismatch > 0) reasons.push(`buffer de normales no coincide con vertices: diferencia ${normalDiag.countMismatch}`)
  if (normalDiag.incompleteScalars > 0) reasons.push(`buffer de normales incompleto: sobran ${normalDiag.incompleteScalars} coordenada(s)`)
  if (normalDiag.nonFinite > 0) reasons.push(`normales NaN/Inf: ${normalDiag.nonFinite}`)
  if (degenerateNormals > 0) reasons.push(`normales degeneradas: ${degenerateNormals}`)
  if (colorDiag.countMismatch > 0) reasons.push(`buffer de colores no coincide con vertices: diferencia ${colorDiag.countMismatch}`)
  if (colorDiag.invalidItemSize > 0) reasons.push(`atributo de colores no es RGB/RGBA: itemSize=${colorDiag.invalidItemSize}`)
  if (colorDiag.incompleteScalars > 0) reasons.push(`buffer de colores incompleto: sobran ${colorDiag.incompleteScalars} valor(es)`)
  if (colorDiag.nonFinite > 0) reasons.push(`colores NaN/Inf: ${colorDiag.nonFinite}`)
  if (report.hasNonFinite) reasons.push('tiene coordenadas NaN/Inf')
  if (report.triangles <= 0) reasons.push('no tiene triangulos')
  if (degenerateTriangles > 0) reasons.push(`triangulos degenerados: ${degenerateTriangles}`)
  if ((report.watertight || openDrainageOnly) && Number.isFinite(signedVolume) && signedVolume < -MIN_PRINTABLE_MODEL_VOLUME_MM3) {
    reasons.push(`orientacion invertida: volumen firmado ${signedVolume.toFixed(4)} mm3`)
  }
  // ORIENTACION LOCAL: aun con volumen firmado positivo (orientacion global correcta), un cascaron
  // con caras locales volteadas rompe el slicer/normales de manufactura. El volumen firmado NO lo
  // ve (brecha #3: el gate no medía orientacion cara-a-cara). Umbral 5%: una piel sana tras
  // repairNormals lee ~0; el bug del hueco fragmentado (cupula interna al material) supera el 25%.
  if ((report.watertight || openDrainageOnly) && invWindingFraction > 0.05) {
    reasons.push(`orientacion local invertida: ${(invWindingFraction * 100).toFixed(1)}% de caras con winding inconsistente`)
  }
  if ((report.watertight || openDrainageOnly) && !orientability.orientable) {
    reasons.push(`malla no orientable: nonOrientableEdges=${orientability.nonOrientableEdges}`)
  }
  // AUTO-INTERSECCION real (BVH): opt-in del camino de EXPORT — a 688k tris cuesta ~5-6 s, asi que
  // el preview nunca lo pide. Solo corre sobre buffers sanos (indices validos, sin NaN): sobre
  // buffers rotos el BVH no es confiable y las razones de arriba ya bloquean.
  let selfIntersection: SelfIntersectionBvhReport | undefined
  const siOpts = opts.selfIntersection
  if (siOpts && (siOpts.report !== undefined || siOpts.check)) {
    const buffersSanos =
      report.triangles > 0 &&
      report.invalidIndices === 0 &&
      !report.hasNonFinite &&
      incompleteVertexScalars === 0 &&
      incompleteIndexScalars === 0
    if (siOpts.report !== undefined) {
      selfIntersection = siOpts.report
    } else if (buffersSanos) {
      selfIntersection = findSelfIntersectionsBvh(positions, indices, { severeSegmentMm: siOpts.severeSegmentMm })
    }
    if (selfIntersection && selfIntersection.severePairs > 0) {
      const zone = selfIntersection.severeZone
      const zoneTxt = zone
        ? `, zona x[${zone.min[0].toFixed(1)}..${zone.max[0].toFixed(1)}] y[${zone.min[1].toFixed(1)}..${zone.max[1].toFixed(1)}] z[${zone.min[2].toFixed(1)}..${zone.max[2].toFixed(1)}]`
        : ''
      // El prefijo "tolerada" decide la severidad rio abajo (manufacturingMeshContract): el modo 'warn'
      // degrada a warning con conteo (ver PrintableModelSelfIntersectionOptions.mode). El texto es honesto
      // sobre POR QUE se tolera: 'csg-seam' = costura de un boolean certificado por Manifold (no es
      // interpenetracion); 'volumetric' = fallback voxel (cruces reales tolerados mientras exista).
      const prefix =
        siOpts.mode === 'warn'
          ? siOpts.warnReason === 'csg-seam'
            ? 'auto-interseccion tolerada (costura CSG certificada por Manifold, no interpenetracion)'
            : 'auto-interseccion tolerada (fallback volumetrico)'
          : 'auto-interseccion'
      reasons.push(
        `${prefix}: ${selfIntersection.severePairs} par(es) graves (>${selfIntersection.severeSegmentMm.toFixed(2)} mm), peor ${selfIntersection.maxSegmentMm.toFixed(2)} mm${zoneTxt}`
      )
    }
  }
  if (
    Math.min(bbox.width, bbox.depth, bbox.height) < MIN_PRINTABLE_MODEL_EXTENT_MM ||
    Math.max(bbox.width, bbox.depth, bbox.height) > MAX_PRINTABLE_MODEL_EXTENT_MM
  ) {
    reasons.push(`dimensiones sospechosas: ${bbox.width.toFixed(2)} x ${bbox.depth.toFixed(2)} x ${bbox.height.toFixed(2)} mm`)
  }
  if (!Number.isFinite(volume) || volume < MIN_PRINTABLE_MODEL_VOLUME_MM3) {
    reasons.push(`volumen degenerado: ${Number.isFinite(volume) ? volume.toFixed(4) : 'NaN'} mm3`)
  }
  return {
    ok: reasons.length === 0,
    report,
    orientability,
    bbox,
    signedVolume,
    volume,
    degenerateTriangles,
    openBoundaryLoops,
    bottomDrainageLoops,
    invertedWindingFraction: invWindingFraction,
    ...(selfIntersection !== undefined ? { selfIntersection } : {}),
    reasons,
    message: reasons.length ? `El modelo ${reasons.join('; ')}` : 'Modelo listo para exportar'
  }
}

/**
 * Topología POR ÍNDICE: cuenta aristas usando los ids de vértice TAL CUAL, sin soldar por
 * posición. Es la verificación HONESTA de una malla que YA viene indexada y soldada (p.ej. la
 * salida de `Manifold.union` vía `fromManifold`, que es 2-variedad GARANTIZADA con cada vértice
 * único): cada arista debe estar compartida por exactamente 2 triángulos. A diferencia de
 * `manifoldReport`, NO hay grid-snap por épsilon, así que es ROBUSTA a épsilon — no inventa
 * no-variedad falsa colisionando vértices distintos que casualmente caen a <eps mm (seams
 * booleanos finos). Úsala SOLO cuando la malla ya está indexada por una fuente 2-variedad; para
 * mallas con costuras de índice crudas (las nuestras), usa `manifoldReport` (que sí suelda).
 */
export function indexManifoldReport(positions: Float32Array, indices: ArrayLike<number>): ManifoldReport {
  let hasNonFinite = false
  for (let i = 0; i < positions.length; i++) {
    if (!Number.isFinite(positions[i])) {
      hasNonFinite = true
      break
    }
  }
  const vertexCount = Math.floor(positions.length / 3)
  const invalidIndices = countInvalidIndices(positions, indices)
  const edges = new Map<string, number>()
  const bump = (a: number, b: number): void => {
    if (a === b) return // arista degenerada (área cero) → no es borde
    const k = a < b ? a + ':' + b : b + ':' + a
    edges.set(k, (edges.get(k) ?? 0) + 1)
  }
  const tcount = Math.floor(indices.length / 3)
  for (let t = 0; t < tcount; t++) {
    const a = indices[t * 3]
    const b = indices[t * 3 + 1]
    const c = indices[t * 3 + 2]
    if (!isValidIndex(a, vertexCount) || !isValidIndex(b, vertexCount) || !isValidIndex(c, vertexCount)) continue
    bump(a, b)
    bump(b, c)
    bump(c, a)
  }
  let openEdges = 0
  let nonManifoldEdges = 0
  for (const cnt of edges.values()) {
    if (cnt === 1) openEdges++
    else if (cnt > 2) nonManifoldEdges++
  }
  return {
    triangles: tcount,
    openEdges,
    nonManifoldEdges,
    hasNonFinite,
    invalidIndices,
    watertight: tcount > 0 && invalidIndices === 0 && openEdges === 0 && nonManifoldEdges === 0 && !hasNonFinite
  }
}

export interface OrientabilityReport {
  /** Aristas 2-variedad (compartidas por 2 triángulos) que AMBOS recorren en el MISMO sentido =
   *  medias-aristas duplicadas → superficie NO ORIENTABLE. `manifoldReport`/`indexManifoldReport`
   *  cuentan aristas NO dirigidas (clave a<b) y son CIEGOS a esto: una malla puede reportar
   *  "watertight" (open=0, nm=0) y AUN ASÍ no ser un 2-manifold ORIENTADO → `Manifold.ofMesh` la
   *  RECHAZA con "Not manifold". Este contador expone esa dimensión que faltaba en el gate. */
  nonOrientableEdges: number
  /** true = cada arista compartida se recorre en sentidos OPUESTOS por sus dos caras (winding
   *  consistente). Condición NECESARIA para que `ofMesh` selle (junto a open=0, nm=0). */
  orientable: boolean
}

/**
 * ORIENTABILIDAD por POSICIÓN: suelda por epsilon (como `manifoldReport`) y cuenta las medias-aristas
 * dirigidas. Una arista compartida por exactamente 2 caras es ORIENTABLE si una la recorre a→b y la
 * otra b→a; es NO ORIENTABLE si ambas la recorren en el MISMO sentido (a→b y a→b). El conteo NO
 * dirigido (a<b, count==2) de `manifoldReport` no distingue estos casos → es ciego al winding. Esta
 * es la verificación que le faltaba al gate: una malla `watertight` por conteo puede fallar `ofMesh`.
 */
export function orientabilityReport(positions: Float32Array, indices: ArrayLike<number>, weldEps = 1e-5): OrientabilityReport {
  const vertexCount = Math.floor(positions.length / 3)
  const canon = new Map<string, number>()
  const inv = weldEps > 0 ? 1 / weldEps : 1
  const idOf = (i: number): number => {
    const k =
      Math.round(positions[i * 3] * inv) + '_' + Math.round(positions[i * 3 + 1] * inv) + '_' + Math.round(positions[i * 3 + 2] * inv)
    let c = canon.get(k)
    if (c === undefined) { c = canon.size; canon.set(k, c) }
    return c
  }
  const dir = new Map<string, number>() // media-arista dirigida a>b → conteo
  const undirected = new Map<string, number>() // arista a:b (a<b) → conteo total
  const tcount = Math.floor(indices.length / 3)
  const add = (a: number, b: number): void => {
    if (a === b) return // arista degenerada (área cero) → no es borde
    dir.set(a + '>' + b, (dir.get(a + '>' + b) ?? 0) + 1)
    const k = a < b ? a + ':' + b : b + ':' + a
    undirected.set(k, (undirected.get(k) ?? 0) + 1)
  }
  for (let t = 0; t < tcount; t++) {
    const ia = indices[t * 3]
    const ib = indices[t * 3 + 1]
    const ic = indices[t * 3 + 2]
    if (!isValidIndex(ia, vertexCount) || !isValidIndex(ib, vertexCount) || !isValidIndex(ic, vertexCount)) continue
    const a = idOf(ia)
    const b = idOf(ib)
    const c = idOf(ic)
    add(a, b); add(b, c); add(c, a)
  }
  let nonOrientableEdges = 0
  for (const [k, tot] of undirected) {
    if (tot !== 2) continue // solo aristas 2-variedad; open/nm se reportan aparte
    const sep = k.indexOf(':')
    const a = k.slice(0, sep)
    const b = k.slice(sep + 1)
    const f = dir.get(a + '>' + b) ?? 0
    const g = dir.get(b + '>' + a) ?? 0
    if (f === 2 || g === 2) nonOrientableEdges++ // ambas caras recorren la arista en el MISMO sentido
  }
  return { nonOrientableEdges, orientable: nonOrientableEdges === 0 }
}

/**
 * Analiza la topología soldando vértices por POSICIÓN (epsilon) para ignorar costuras
 * de índice (mismo punto físico con distinto id). Las aristas degeneradas (extremos
 * coincidentes, p.ej. el ápice de un abanico) se omiten: no son bordes reales.
 */
export function manifoldReport(positions: Float32Array, indices: ArrayLike<number>, weldEps = 1e-5): ManifoldReport {
  let hasNonFinite = false
  for (let i = 0; i < positions.length; i++) {
    if (!Number.isFinite(positions[i])) {
      hasNonFinite = true
      break
    }
  }

  const vertexCount = Math.floor(positions.length / 3)
  const invalidIndices = countInvalidIndices(positions, indices)

  // Vértices canónicos por posición (rejilla de paso weldEps).
  const canon = new Map<string, number>()
  const inv = weldEps > 0 ? 1 / weldEps : 1
  const idOf = (i: number): number => {
    const k =
      Math.round(positions[i * 3] * inv) +
      '_' +
      Math.round(positions[i * 3 + 1] * inv) +
      '_' +
      Math.round(positions[i * 3 + 2] * inv)
    let c = canon.get(k)
    if (c === undefined) {
      c = canon.size
      canon.set(k, c)
    }
    return c
  }

  const edges = new Map<string, number>()
  const bump = (a: number, b: number): void => {
    if (a === b) return // arista degenerada (triángulo de área cero) → no es borde
    const k = a < b ? a + ':' + b : b + ':' + a
    edges.set(k, (edges.get(k) ?? 0) + 1)
  }

  const tcount = Math.floor(indices.length / 3)
  for (let t = 0; t < tcount; t++) {
    const ia = indices[t * 3]
    const ib = indices[t * 3 + 1]
    const ic = indices[t * 3 + 2]
    if (!isValidIndex(ia, vertexCount) || !isValidIndex(ib, vertexCount) || !isValidIndex(ic, vertexCount)) continue
    const a = idOf(ia)
    const b = idOf(ib)
    const c = idOf(ic)
    bump(a, b)
    bump(b, c)
    bump(c, a)
  }

  let openEdges = 0
  let nonManifoldEdges = 0
  for (const cnt of edges.values()) {
    if (cnt === 1) openEdges++
    else if (cnt > 2) nonManifoldEdges++
  }

  return {
    triangles: tcount,
    openEdges,
    nonManifoldEdges,
    hasNonFinite,
    invalidIndices,
    watertight: tcount > 0 && invalidIndices === 0 && openEdges === 0 && nonManifoldEdges === 0 && !hasNonFinite
  }
}
