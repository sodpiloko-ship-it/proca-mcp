// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Auto-interseccion triangulo-triangulo REAL por BVH (three-mesh-bvh `bvhcast`): la malla se
// castea contra si misma y solo se visitan pares cuyas cajas del arbol se solapan. Reemplaza al
// O(n^2) `hasTriangleSelfIntersection` (selfIntersection.ts) para mallas de MANUFACTURA grandes:
// a 688k triangulos el gate viejo es inutilizable (horas) y este corre en ~5-6 s medidos sobre la
// arcada real. Sigue siendo CARO para interaccion: solo debe correr en el camino de EXPORT
// (validatePrintableModelForExport con opts.selfIntersection), NUNCA en preview.
//
// Filtros de falsos positivos (adyacencia legitima, no interseccion):
//  - pares que comparten INDICE de vertice (abanicos, bandas que comparten anillos);
//  - pares que comparten POSICION soldada (costuras de indice: mismo punto fisico, distinto id).
// Severidad por LONGITUD del segmento de interseccion, mismo criterio que el gate previo
// (MIN_NON_COPLANAR_INTERSECTION = 0.5 mm): un segmento >0.5 mm es un cruce real de manufactura.
// Los pares COPLANARES no producen segmento medible (three-mesh-bvh devuelve 0,0,0 con warning
// suprimido), asi que NO puntuan aqui: el retrace coplanar lo sigue cubriendo
// hasTriangleSelfIntersection en piezas chicas (barras PPR).
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'

export interface SelfIntersectionBvhOptions {
  /** Piso de ruido en mm: segmentos mas cortos se ignoran (contacto numerico entre vecinos). */
  minSegmentMm?: number
  /** Umbral "menor" en mm: por encima el par cuenta como hallazgo informativo (no bloquea). */
  minorSegmentMm?: number
  /** Umbral GRAVE en mm: por encima el par bloquea manufactura (criterio del gate O(n^2) previo). */
  severeSegmentMm?: number
  /** Epsilon de soldadura para tratar posiciones identicas como el mismo vertice (costuras de indice). */
  weldEps?: number
}

export interface SelfIntersectionBvhZone {
  min: [number, number, number]
  max: [number, number, number]
}

export interface SelfIntersectionBvhReport {
  /** Pares de triangulos NO adyacentes con segmento de interseccion > minSegmentMm. */
  totalPairs: number
  /** Pares con segmento > minorSegmentMm (informativos, no bloquean por si solos). */
  minorPairs: number
  /** Pares con segmento > severeSegmentMm (graves: cruces reales de manufactura). */
  severePairs: number
  /** Longitud del peor segmento medido (mm); 0 si no hubo pares. */
  maxSegmentMm: number
  /** BBox de los segmentos GRAVES (la zona fisica a inspeccionar); null si no hay graves. */
  severeZone: SelfIntersectionBvhZone | null
  /** Umbral grave aplicado (mm), para componer detalles reproducibles. */
  severeSegmentMm: number
  /** Duracion del check (construccion del BVH + cast) en ms. */
  ms: number
}

// El .d.ts de three-mesh-bvh 0.7.8 no declara el 3er parametro `suppressLog` que el runtime SI
// soporta; sin suprimirlo, cada par coplanar spamea un console.warn en mallas grandes.
type IntersectsTriangleWithSuppress = (
  other: THREE.Triangle,
  target?: THREE.Line3,
  suppressLog?: boolean
) => boolean

/** Recorta el segmento de ExtendedTriangle a AMBOS triángulos. En planos casi paralelos,
 * esa rutina puede devolver una arista prolongada; medirla sin recortar produce falsos cruces.
 * El intervalo conserva intersecciones parciales reales, aunque el punto medio original quede fuera.
 * Devuelve longitud en mm y actualiza `line` sólo cuando existe intervalo no vacío. */
export function clipTriangleIntersectionSegment(
  first: THREE.Triangle, second: THREE.Triangle, line: THREE.Line3, tolerance = 1e-7,
): number {
  let low = 0, high = 1
  const start = line.start.clone(), end = line.end.clone()
  const constrain = (a: number, b: number, threshold: number): boolean => {
    const delta = b - a
    if (Math.abs(delta) < 1e-15) return a >= threshold
    const crossing = (threshold - a) / delta
    if (delta > 0) low = Math.max(low, crossing)
    else high = Math.min(high, crossing)
    return low <= high
  }
  for (const triangle of [first, second]) {
    const normal = triangle.getNormal(new THREE.Vector3())
    const area2 = triangle.b.clone().sub(triangle.a).cross(triangle.c.clone().sub(triangle.a)).length()
    const longest = Math.max(triangle.a.distanceTo(triangle.b), triangle.b.distanceTo(triangle.c), triangle.c.distanceTo(triangle.a))
    if (area2 < 1e-15 || longest < 1e-12) return 0
    const epsilon = tolerance / (area2 / longest)
    const a = triangle.getBarycoord(start, new THREE.Vector3()), b = triangle.getBarycoord(end, new THREE.Vector3())
    if (!a || !b) return 0
    for (const coordinate of ['x', 'y', 'z'] as const) if (!constrain(a[coordinate], b[coordinate], -epsilon)) return 0
    const da = normal.dot(start.clone().sub(triangle.a)), db = normal.dot(end.clone().sub(triangle.a))
    if (!constrain(da, db, -tolerance) || !constrain(-da, -db, -tolerance)) return 0
  }
  if (high <= low) return 0
  line.start.copy(start).lerp(end, low); line.end.copy(start).lerp(end, high)
  return line.start.distanceTo(line.end)
}

/**
 * Busca auto-intersecciones triangulo-triangulo de la malla contra si misma via BVH.
 * No muta los buffers del caller (el indice se copia porque MeshBVH lo reordena in place).
 * Precondicion: buffers sanos (indices validos, posiciones finitas) — el gate de export ya
 * los valida antes de llamar aqui.
 */
export function findSelfIntersectionsBvh(
  positions: Float32Array,
  indices: ArrayLike<number>,
  opts: SelfIntersectionBvhOptions = {}
): SelfIntersectionBvhReport {
  const minSegment = opts.minSegmentMm ?? 1e-4
  const minorSegment = opts.minorSegmentMm ?? 0.05
  const severeSegment = opts.severeSegmentMm ?? 0.5
  const weldEps = opts.weldEps ?? 1e-5
  const t0 = performance.now()

  // Copia del indice: MeshBVH REORDENA el buffer de indices in place al construir el arbol.
  const idx = indices instanceof Uint32Array ? indices.slice() : Uint32Array.from(indices as ArrayLike<number>)
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setIndex(new THREE.BufferAttribute(idx, 1))
  const bvh = new MeshBVH(geometry)
  // Leer el indice DESPUES de construir el BVH: los i1/i2 del callback refieren al orden ya reordenado.
  const gi = geometry.getIndex()!.array as Uint32Array

  // Id canonico por POSICION (rejilla weldEps, como manifoldReport): una costura de indice
  // (mismo punto fisico con distinto id) cuenta como vertice compartido, no como cruce.
  const vertexCount = Math.floor(positions.length / 3)
  const canon = new Map<string, number>()
  const canonOf = new Uint32Array(vertexCount)
  const inv = weldEps > 0 ? 1 / weldEps : 1
  for (let v = 0; v < vertexCount; v++) {
    const k =
      Math.round(positions[v * 3] * inv) +
      '_' +
      Math.round(positions[v * 3 + 1] * inv) +
      '_' +
      Math.round(positions[v * 3 + 2] * inv)
    let c = canon.get(k)
    if (c === undefined) {
      c = canon.size
      canon.set(k, c)
    }
    canonOf[v] = c
  }

  let totalPairs = 0
  let minorPairs = 0
  let severePairs = 0
  let maxSegmentMm = 0
  let zoneMinX = Infinity, zoneMinY = Infinity, zoneMinZ = Infinity
  let zoneMaxX = -Infinity, zoneMaxY = -Infinity, zoneMaxZ = -Infinity
  const line = new THREE.Line3()
  const identity = new THREE.Matrix4()

  bvh.bvhcast(bvh, identity, {
    intersectsTriangles(t1, t2, i1, i2) {
      if (i1 >= i2) return false // cada par UNA vez, nunca un triangulo contra si mismo
      const a0 = canonOf[gi[i1 * 3]], a1 = canonOf[gi[i1 * 3 + 1]], a2 = canonOf[gi[i1 * 3 + 2]]
      const b0 = canonOf[gi[i2 * 3]], b1 = canonOf[gi[i2 * 3 + 1]], b2 = canonOf[gi[i2 * 3 + 2]]
      // Adyacencia legitima: comparten vertice (soldado por posicion) → tocarse ahi no es cruce.
      if (
        a0 === b0 || a0 === b1 || a0 === b2 ||
        a1 === b0 || a1 === b1 || a1 === b2 ||
        a2 === b0 || a2 === b1 || a2 === b2
      ) return false
      if ((t1.intersectsTriangle as IntersectsTriangleWithSuppress)(t2, line, true)) {
        const len = clipTriangleIntersectionSegment(t1, t2, line)
        if (len <= minSegment) return false
        totalPairs++
        if (len > minorSegment) minorPairs++
        if (len > maxSegmentMm) maxSegmentMm = len
        if (len > severeSegment) {
          severePairs++
          zoneMinX = Math.min(zoneMinX, line.start.x, line.end.x)
          zoneMinY = Math.min(zoneMinY, line.start.y, line.end.y)
          zoneMinZ = Math.min(zoneMinZ, line.start.z, line.end.z)
          zoneMaxX = Math.max(zoneMaxX, line.start.x, line.end.x)
          zoneMaxY = Math.max(zoneMaxY, line.start.y, line.end.y)
          zoneMaxZ = Math.max(zoneMaxZ, line.start.z, line.end.z)
        }
      }
      return false // nunca cortar el recorrido: queremos el conteo completo
    }
  })

  geometry.dispose()
  return {
    totalPairs,
    minorPairs,
    severePairs,
    maxSegmentMm,
    severeZone: severePairs > 0
      ? { min: [zoneMinX, zoneMinY, zoneMinZ], max: [zoneMaxX, zoneMaxY, zoneMaxZ] }
      : null,
    severeSegmentMm: severeSegment,
    ms: performance.now() - t0
  }
}
