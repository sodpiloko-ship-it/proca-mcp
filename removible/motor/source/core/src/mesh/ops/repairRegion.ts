// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { validateIntersections } from '../../../../harness/studio/modulos/geometry-validator'
import * as THREE from 'three'
import { indexManifoldReport } from './meshHealth'
import { triangulateLoopZipper } from './holes'

// ============================================================================================
// REPARAR ZONA PINTADA — remesh/reparación ACOTADOS a la máscara del pincel (PPR, fin de flujo).
//
// (2026-07-30): al terminar el flujo PPR (bloqueo → rejilla → conectores →
// unificación → corte) queda un defecto LOCAL (hueco, costura, triángulos degenerados, zona
// no-variedad). Hoy `fillHoles`/`clusterDecimate`/`normalizeMesh` son GLOBALES: arreglar un
// centímetro cuadrado obliga a remallar la pieza entera. Aquí se repara sólo lo pintado.
//
// DOS INVARIANTES DE DISEÑO (no negociables, salen de errores caros del repo):
//
//   A. EL CONTORNO DE LA REGIÓN QUEDA CLAVADO. Los vértices de la máscara que tocan alguna cara
//      FUERA de la región (= el contorno) no se mueven, no se colapsan y no se re-sueldan; además
//      las aristas de COSTURA (las que comparten una cara de dentro con una de fuera) siguen
//      cubiertas por exactamente las mismas dos caras. Si el remesh mueve la frontera se abre una
//      grieta entre lo reparado y el resto — peor que el defecto original.
//
//   B. NADA FUERA DE LA MÁSCARA SE TOCA. Ninguna cara con un vértice fuera de la máscara se
//      modifica, y ninguna posición existente se sobrescribe. "Alinear por región" se construyó
//      dos veces por saltarse esto (usaba la superficie completa en vez de lo pintado).
//
// Cómo se garantizan (no por buena voluntad: por construcción + verificación medida al final):
//   · POSICIONES INMUTABLES. La reparación NUNCA escribe sobre una posición existente: sólo
//     AÑADE vértices (puntos medios del split) al final del buffer y reescribe ÍNDICES de caras
//     que están enteras dentro de la región. Por eso NO se puede reusar `fillHoles` tal cual: su
//     suavizado Laplaciano del bucle MUEVE los vértices del borde del hueco (violaría A). Sí se
//     reusa su triangulación (`triangulateLoopZipper`), que no crea ni mueve vértices.
//   · ÍNDICES ESTABLES. No se compacta ni se reindexa: los índices viejos siguen apuntando al
//     mismo punto (la máscara del Viewport sigue siendo válida tras reparar). Los vértices que
//     quedan huérfanos por un colapso se dejan en el buffer (sin referencia); pesan, no ensucian.
//   · VERIFICACIÓN FINAL MEDIDA. Antes de escribir en la geometría se comprueban A y B contra la
//     copia original; si algo no cuadra se REVIERTE entero y el reporte dice por qué.
//
// El reporte es MEDIDO (antes/después con `indexManifoldReport` + conteo por región), nunca un
// "listo" genérico: es lo que la UI enseña al diseñador.
// ============================================================================================

/** Debajo de este área (mm²) el triángulo es degenerado — mismo criterio que `meshHealth`. */
const MIN_TRIANGLE_AREA_MM2 = 1e-8

export interface RegionRepairOptions {
  /** Densidad objetivo (mm) del remallado; por omisión, la arista MEDIA de la región. */
  targetEdgeMm?: number
  /** Rellenar los lazos de borde contenidos en la región. Default true. */
  fillHoles?: boolean
  /** Guarda: no rellenar un "hueco" que en realidad es el borde de la pieza. Default 64 aristas. */
  maxHoleEdges?: number
  /** Remallar (split de aristas largas + colapso de cortas) dentro de la región. Default true. */
  remesh?: boolean
  /** Pasadas de remallado. Default 3. */
  iterations?: number
  /** Mínimo de caras de la región para que la operación tenga sentido. Default 2. */
  minRegionFaces?: number
  /** Tope duro de triángulos de salida (evita explotar la memoria). Default 2.000.000. */
  maxTriangles?: number
}

export interface RegionHealth {
  /** Aristas de la región usadas por UNA sola cara en TODA la malla (borde abierto real). */
  openEdges: number
  /** Aristas de la región usadas por MÁS de 2 caras en toda la malla. */
  nonManifold: number
  /** Caras de la región con índice repetido o área ≈ 0. */
  degenerate: number
  /** Caras de la región (las que tienen sus 3 vértices pintados). */
  tris: number
}

export interface RegionRepairReport {
  ok: boolean
  /** null sólo cuando ok=true. NUNCA se falla en silencio. */
  cause: string | null
  before: RegionHealth
  after: RegionHealth
  holesFilled: number
  /** Lazos contenidos en la región que superaban `maxHoleEdges` (bloquean la operación). */
  holesSkipped: number
  /** Vértices del CONTORNO que siguen en su sitio exacto y referenciados: debe ser el 100%. */
  boundaryVertsPreserved: number
  boundaryVertsTotal: number
  /** Aristas de COSTURA (dentro↔fuera) que siguen cubiertas igual: debe ser el 100% (anti-grieta). */
  seamEdgesPreserved: number
  seamEdgesTotal: number
  /** Vértices fuera de la máscara con posición bit-idéntica: debe ser el 100% (condición B). */
  outsideVertsPreserved: number
  outsideVertsTotal: number
  /** Caras con algún vértice fuera de la máscara que siguen EXACTAMENTE igual: el 100% (condición B). */
  outsideFacesPreserved: number
  outsideFacesTotal: number
  /** Salud GLOBAL de la malla (indexManifoldReport): reparar una zona no puede romper otra. */
  global: {
    openEdgesBefore: number
    openEdgesAfter: number
    nonManifoldBefore: number
    nonManifoldAfter: number
    trisBefore: number
    trisAfter: number
  }
  degenerateFacesRemoved: number
  nonManifoldFacesRemoved: number
  edgesSplit: number
  edgesCollapsed: number
  verticesAdded: number
  /** Densidad objetivo usada (mm): la de `options` o la arista media medida de la región. */
  targetEdgeMm: number
  /** ¿Se escribió algo en la geometría? false = la geometría quedó intacta. */
  changed: boolean
  /** Frase MEDIDA para la UI ("3 huecos cerrados · 47 aristas abiertas → 0"). */
  summary: string
}

const ZERO_HEALTH: RegionHealth = { openEdges: 0, nonManifold: 0, degenerate: 0, tris: 0 }

function emptyReport(cause: string, summary: string): RegionRepairReport {
  return {
    ok: false,
    cause,
    before: { ...ZERO_HEALTH },
    after: { ...ZERO_HEALTH },
    holesFilled: 0,
    holesSkipped: 0,
    boundaryVertsPreserved: 0,
    boundaryVertsTotal: 0,
    seamEdgesPreserved: 0,
    seamEdgesTotal: 0,
    outsideVertsPreserved: 0,
    outsideVertsTotal: 0,
    outsideFacesPreserved: 0,
    outsideFacesTotal: 0,
    global: { openEdgesBefore: 0, openEdgesAfter: 0, nonManifoldBefore: 0, nonManifoldAfter: 0, trisBefore: 0, trisAfter: 0 },
    degenerateFacesRemoved: 0,
    nonManifoldFacesRemoved: 0,
    edgesSplit: 0,
    edgesCollapsed: 0,
    verticesAdded: 0,
    targetEdgeMm: 0,
    changed: false,
    summary
  }
}

/** Topología derivada del estado de trabajo. Se reconstruye entre fases (barato: son pocas). */
interface Topo {
  /** Capacidad usada para la clave de arista (a*S+b). */
  S: number
  /** 1 = la cara tiene sus 3 vértices en la región. */
  faceRegion: Uint8Array
  /** Caras incidentes TOTALES por arista (toda la malla). */
  edgeTotal: Map<number, number>
  /** Caras de la REGIÓN incidentes por arista (sólo aristas que tocan la región). */
  edgeRegionFaces: Map<number, number[]>
  /** Vecinos de cada vértice de la región (contando TODAS las caras, también las de fuera). */
  vNbr: Map<number, Set<number>>
  /** Caras incidentes de cada vértice de la región (todas, también las de fuera). */
  vFaces: Map<number, number[]>
}

function buildTopo(pos: number[], tris: number[], region: ReadonlySet<number>): Topo {
  const S = Math.max(1, Math.floor(pos.length / 3))
  const nF = Math.floor(tris.length / 3)
  const faceRegion = new Uint8Array(nF)
  const edgeTotal = new Map<number, number>()
  const edgeRegionFaces = new Map<number, number[]>()
  const vNbr = new Map<number, Set<number>>()
  const vFaces = new Map<number, number[]>()
  const ek = (a: number, b: number): number => (a < b ? a * S + b : b * S + a)
  const nbrOf = (v: number): Set<number> => {
    let s = vNbr.get(v)
    if (!s) vNbr.set(v, (s = new Set<number>()))
    return s
  }
  for (let f = 0; f < nF; f++) {
    const a = tris[f * 3], b = tris[f * 3 + 1], c = tris[f * 3 + 2]
    const inR = region.has(a) && region.has(b) && region.has(c)
    if (inR) faceRegion[f] = 1
    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      if (u === v) continue // arista degenerada: no cuenta como borde (criterio de meshHealth)
      const k = ek(u, v)
      edgeTotal.set(k, (edgeTotal.get(k) ?? 0) + 1)
      if (inR) {
        const arr = edgeRegionFaces.get(k)
        if (arr) arr.push(f)
        else edgeRegionFaces.set(k, [f])
      }
    }
    for (const [v, x, y] of [[a, b, c], [b, c, a], [c, a, b]] as const) {
      if (!region.has(v)) continue
      const fs = vFaces.get(v)
      if (fs) fs.push(f)
      else vFaces.set(v, [f])
      const s = nbrOf(v)
      if (x !== v) s.add(x)
      if (y !== v) s.add(y)
    }
  }
  return { S, faceRegion, edgeTotal, edgeRegionFaces, vNbr, vFaces }
}

function triangleAreaSq(pos: ArrayLike<number>, a: number, b: number, c: number): number {
  const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2]
  const bx = pos[b * 3], by = pos[b * 3 + 1], bz = pos[b * 3 + 2]
  const cx = pos[c * 3], cy = pos[c * 3 + 1], cz = pos[c * 3 + 2]
  const ux = bx - ax, uy = by - ay, uz = bz - az
  const vx = cx - ax, vy = cy - ay, vz = cz - az
  const nx = uy * vz - uz * vy
  const ny = uz * vx - ux * vz
  const nz = ux * vy - uy * vx
  return (nx * nx + ny * ny + nz * nz) * 0.25
}

function isDegenerateFace(pos: ArrayLike<number>, a: number, b: number, c: number): boolean {
  if (a === b || b === c || c === a) return true
  const areaSq = triangleAreaSq(pos, a, b, c)
  if (!Number.isFinite(areaSq)) return true
  return areaSq <= MIN_TRIANGLE_AREA_MM2 * MIN_TRIANGLE_AREA_MM2
}

/**
 * Salud de la REGIÓN. Una arista "de la región" es la que usa al menos una cara de la región; su
 * conteo se toma de TODA la malla (por eso las aristas de COSTURA — cubiertas por una cara de
 * dentro y otra de fuera — cuentan 2 y NO se reportan como borde abierto: no son un hueco).
 */
function measureRegion(pos: number[], tris: number[], topo: Topo): RegionHealth {
  let openEdges = 0
  let nonManifold = 0
  for (const [k, faces] of topo.edgeRegionFaces) {
    if (faces.length === 0) continue
    const total = topo.edgeTotal.get(k) ?? 0
    if (total === 1) openEdges++
    else if (total > 2) nonManifold++
  }
  let degenerate = 0
  let count = 0
  const nF = Math.floor(tris.length / 3)
  for (let f = 0; f < nF; f++) {
    if (!topo.faceRegion[f]) continue
    count++
    if (isDegenerateFace(pos, tris[f * 3], tris[f * 3 + 1], tris[f * 3 + 2])) degenerate++
  }
  return { openEdges, nonManifold, degenerate, tris: count }
}

/** Arista media de la región (sobre las aristas de sus caras). 0 si la región no tiene caras. */
function regionAvgEdge(pos: number[], topo: Topo): number {
  let sum = 0
  let n = 0
  for (const [k, faces] of topo.edgeRegionFaces) {
    if (faces.length === 0) continue
    const a = Math.floor(k / topo.S)
    const b = k % topo.S
    const dx = pos[a * 3] - pos[b * 3]
    const dy = pos[a * 3 + 1] - pos[b * 3 + 1]
    const dz = pos[a * 3 + 2] - pos[b * 3 + 2]
    const d = Math.hypot(dx, dy, dz)
    if (Number.isFinite(d)) { sum += d; n++ }
  }
  return n > 0 ? sum / n : 0
}

/**
 * Compacta la lista de caras quitando SÓLO las marcadas (-1). Ojo: NO filtra por índice repetido
 * — eso barrería también las caras degeneradas de FUERA de la zona pintada (violación de la
 * condición B que el test `deja las de fuera` cazó). Lo de dentro se marca explícitamente.
 */
function compactFaces(tris: number[]): number[] {
  const out: number[] = []
  for (let f = 0; f * 3 + 2 < tris.length; f++) {
    const a = tris[f * 3], b = tris[f * 3 + 1], c = tris[f * 3 + 2]
    if (a < 0 || b < 0 || c < 0) continue
    out.push(a, b, c)
  }
  return out
}

/**
 * Condición B medida sobre las CARAS: la subsecuencia de caras con algún vértice FUERA de la
 * máscara debe ser idéntica (mismo orden, mismos índices) antes y después. Las fases conservan el
 * orden, así que una comparación posicional basta y no cuesta memoria.
 */
function outsideFacesUnchanged(
  origTris: ArrayLike<number>,
  finalTris: ArrayLike<number>,
  region: ReadonlySet<number>
): { preserved: number; total: number } {
  const collect = (src: ArrayLike<number>): number[] => {
    const out: number[] = []
    for (let f = 0; f * 3 + 2 < src.length; f++) {
      const a = src[f * 3], b = src[f * 3 + 1], c = src[f * 3 + 2]
      if (region.has(a) && region.has(b) && region.has(c)) continue
      out.push(a, b, c)
    }
    return out
  }
  const a = collect(origTris)
  const b = collect(finalTris)
  const total = a.length / 3
  let preserved = 0
  for (let f = 0; f * 3 + 2 < a.length; f++) {
    if (a[f * 3] === b[f * 3] && a[f * 3 + 1] === b[f * 3 + 1] && a[f * 3 + 2] === b[f * 3 + 2]) preserved++
  }
  return { preserved, total }
}

/**
 * Repara la malla SÓLO donde está pintado. `maskVertices` son índices de vértice (el `rec.mask` del
 * Viewport). Muta `geo` in situ **sólo si la reparación se verificó**; si falla, la geometría queda
 * exactamente como estaba y el reporte trae la causa.
 */
export function repairPaintedRegion(
  geo: THREE.BufferGeometry,
  maskVertices: ReadonlySet<number>,
  options: RegionRepairOptions = {}
): RegionRepairReport {
  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute | undefined
  const idxAttr = geo.getIndex()
  if (!posAttr || posAttr.count === 0) {
    return emptyReport('sin_vertices', 'No se reparó: la malla no tiene vértices.')
  }
  if (!idxAttr) {
    return emptyReport('sin_indice', 'No se reparó: la malla no está indexada (suelda los vértices antes).')
  }

  const doFill = options.fillHoles ?? true
  const maxHoleEdges = Math.max(3, Math.floor(options.maxHoleEdges ?? 64))
  const doRemesh = options.remesh ?? true
  const iterations = Math.max(0, Math.floor(options.iterations ?? 3))
  const minRegionFaces = Math.max(1, Math.floor(options.minRegionFaces ?? 2))
  const maxTriangles = Math.max(1000, Math.floor(options.maxTriangles ?? 2_000_000))

  const V0 = posAttr.count
  const origPos = new Float32Array(posAttr.array as ArrayLike<number>)
  const origTris = Array.from(idxAttr.array as ArrayLike<number>)

  const region = new Set<number>()
  for (const v of maskVertices) {
    if (Number.isInteger(v) && v >= 0 && v < V0) region.add(v)
  }
  if (region.size === 0) {
    return emptyReport('mascara_vacia', 'No se reparó: no hay nada pintado (pinta la zona con la brocha).')
  }

  const pos: number[] = Array.from(origPos)
  let tris: number[] = origTris.slice()
  /** Padres (extremos de la arista partida) de cada vértice NUEVO, en orden: para interpolar color/uv. */
  const newVertexParents: Array<[number, number]> = []

  // --- estado inicial: región, contorno (frontera) y costura -------------------------------
  let topo = buildTopo(pos, tris, region)
  const before = measureRegion(pos, tris, topo)
  if (before.tris < minRegionFaces) {
    return emptyReport(
      `region_muy_pequena: ${before.tris} cara(s) pintada(s) por completo`,
      `No se reparó: la zona pintada sólo cubre ${before.tris} cara(s) — pinta un área más grande (mínimo ${minRegionFaces}).`
    )
  }

  // CONTORNO (condición A): vértice pintado que toca alguna cara de FUERA de la región. Es el
  // conjunto CLAVADO. Se congela aquí (estado original) y no se recalcula: nada lo puede sacar.
  const frontier = new Set<number>()
  for (const v of region) {
    const faces = topo.vFaces.get(v)
    if (!faces) continue
    for (const f of faces) {
      if (!topo.faceRegion[f]) { frontier.add(v); break }
    }
  }
  // COSTURA (condición A, anti-grieta): aristas con caras de dentro Y de fuera. Se guarda su
  // conteo original para exigir al final que sigan cubiertas igual.
  const seam = new Map<number, number>()
  for (const [k, faces] of topo.edgeRegionFaces) {
    const total = topo.edgeTotal.get(k) ?? 0
    if (total > faces.length) seam.set(k, total)
  }
  const seamPairs: Array<[number, number, number]> = [] // [a, b, conteoOriginal]
  for (const [k, total] of seam) seamPairs.push([Math.floor(k / topo.S), k % topo.S, total])

  const globalBefore = indexManifoldReport(origPos, origTris)
  const targetEdge = options.targetEdgeMm && options.targetEdgeMm > 0 ? options.targetEdgeMm : regionAvgEdge(pos, topo)

  let degenerateFacesRemoved = 0
  let nonManifoldFacesRemoved = 0
  let holesFilled = 0
  let holesSkipped = 0
  let edgesSplit = 0
  let edgesCollapsed = 0

  // --- FASE 1: fuera las caras degeneradas de la región ------------------------------------
  {
    const nF = Math.floor(tris.length / 3)
    for (let f = 0; f < nF; f++) {
      if (!topo.faceRegion[f]) continue
      if (!isDegenerateFace(pos, tris[f * 3], tris[f * 3 + 1], tris[f * 3 + 2])) continue
      tris[f * 3] = -1; tris[f * 3 + 1] = -1; tris[f * 3 + 2] = -1
      degenerateFacesRemoved++
    }
    if (degenerateFacesRemoved > 0) {
      tris = compactFaces(tris)
      topo = buildTopo(pos, tris, region)
    }
  }

  // --- FASE 2: fuera las caras NO-VARIEDAD de la región ------------------------------------
  // Sólo se tiran caras de la región (condición B): si la arista sucia sólo la tocan caras de
  // fuera, no se puede arreglar desde aquí y el `after` lo reporta honestamente.
  for (let pass = 0; pass < 6; pass++) {
    const doomed = new Set<number>()
    for (const [k, faces] of topo.edgeRegionFaces) {
      if ((topo.edgeTotal.get(k) ?? 0) <= 2) continue
      for (const f of faces) doomed.add(f)
    }
    if (doomed.size === 0) break
    for (const f of doomed) { tris[f * 3] = -1; tris[f * 3 + 1] = -1; tris[f * 3 + 2] = -1 }
    nonManifoldFacesRemoved += doomed.size
    tris = compactFaces(tris)
    topo = buildTopo(pos, tris, region)
  }

  // --- FASE 3: cerrar los huecos CONTENIDOS en la región -----------------------------------
  // No se usa `fillHoles`: su suavizado Laplaciano MUEVE los vértices del bucle (violaría A). Se
  // reusa su triangulación (`triangulateLoopZipper`), que no crea ni mueve vértices.
  if (doFill) {
    for (let pass = 0; pass < 4; pass++) {
      const res = fillRegionLoops(pos, tris, region, maxHoleEdges)
      holesSkipped += res.skipped
      if (res.filled === 0) break
      holesFilled += res.filled
      tris = res.tris
      topo = buildTopo(pos, tris, region)
      if (res.skipped > 0) break
    }
    // Un lazo contenido en la zona pintada que NO se puede cerrar por tamaño BLOQUEA: dejar el
    // hueco abierto y remallar alrededor es peor que no tocar nada. Se aborta sin mutar.
    if (holesSkipped > 0 && holesFilled === 0) {
      return {
        ...emptyReport(
          `hueco_mayor_que_limite: lazo de más de ${maxHoleEdges} aristas dentro de la zona`,
          `No se reparó: el hueco de la zona pintada tiene más de ${maxHoleEdges} aristas de borde (sube el límite si de verdad quieres cerrarlo).`
        ),
        before,
        after: { ...before },
        holesSkipped,
        boundaryVertsTotal: frontier.size,
        seamEdgesTotal: seamPairs.length,
        outsideVertsTotal: V0 - region.size,
        outsideFacesTotal: outsideFacesUnchanged(origTris, origTris, region).total,
        global: {
          openEdgesBefore: globalBefore.openEdges,
          openEdgesAfter: globalBefore.openEdges,
          nonManifoldBefore: globalBefore.nonManifoldEdges,
          nonManifoldAfter: globalBefore.nonManifoldEdges,
          trisBefore: globalBefore.triangles,
          trisAfter: globalBefore.triangles
        },
        targetEdgeMm: targetEdge
      }
    }
  }

  // --- FASE 4: remallado ACOTADO (split de largas + colapso de cortas) ---------------------
  if (doRemesh && targetEdge > 0) {
    const high = (4 / 3) * targetEdge
    const low = (4 / 5) * targetEdge
    for (let it = 0; it < iterations; it++) {
      const s = splitLongRegionEdges(pos, tris, region, topo, high, maxTriangles, newVertexParents)
      if (s.split > 0) {
        tris = s.tris
        edgesSplit += s.split
        topo = buildTopo(pos, tris, region)
      }
      const c = collapseShortRegionEdges(pos, tris, region, frontier, topo, low, high)
      if (c.collapsed > 0) {
        tris = compactFaces(c.tris)
        edgesCollapsed += c.collapsed
        topo = buildTopo(pos, tris, region)
      }
      if (s.split === 0 && c.collapsed === 0) break
    }
  }

  // --- verificación MEDIDA de A y B antes de escribir nada ---------------------------------
  const after = measureRegion(pos, tris, topo)
  const finalPos = new Float32Array(pos)
  const globalAfter = indexManifoldReport(finalPos, tris)

  // Condición B: cada vértice de FUERA de la máscara, bit a bit igual que al entrar.
  let outsidePreserved = 0
  let outsideTotal = 0
  for (let v = 0; v < V0; v++) {
    if (region.has(v)) continue
    outsideTotal++
    if (
      finalPos[v * 3] === origPos[v * 3] &&
      finalPos[v * 3 + 1] === origPos[v * 3 + 1] &&
      finalPos[v * 3 + 2] === origPos[v * 3 + 2]
    ) outsidePreserved++
  }
  // Condición A (1/2): el contorno sigue en su sitio EXACTO y sigue referenciado por alguna cara.
  const referenced = new Uint8Array(Math.floor(pos.length / 3))
  for (const v of tris) if (v >= 0 && v < referenced.length) referenced[v] = 1
  let boundaryPreserved = 0
  for (const v of frontier) {
    const same =
      finalPos[v * 3] === origPos[v * 3] &&
      finalPos[v * 3 + 1] === origPos[v * 3 + 1] &&
      finalPos[v * 3 + 2] === origPos[v * 3 + 2]
    if (same && referenced[v] === 1) boundaryPreserved++
  }
  // Condición A (2/2): las aristas de COSTURA siguen cubiertas por el mismo nº de caras. Si una
  // quedó con una sola cara, se abrió una GRIETA entre la zona reparada y el resto.
  let seamPreserved = 0
  for (const [a, b, total] of seamPairs) {
    const k = a < b ? a * topo.S + b : b * topo.S + a
    if ((topo.edgeTotal.get(k) ?? 0) === total) seamPreserved++
  }
  // Condición B (2/2): ninguna cara que asome fuera de la máscara cambió.
  const outsideFaces = outsideFacesUnchanged(origTris, tris, region)

  const globalWorse =
    after.degenerate > before.degenerate ||
    globalAfter.openEdges > globalBefore.openEdges ||
    globalAfter.nonManifoldEdges > globalBefore.nonManifoldEdges ||
    globalAfter.hasNonFinite ||
    globalAfter.invalidIndices > 0 ||
    globalAfter.triangles === 0

  const verticesAdded = Math.floor(pos.length / 3) - V0
  const changed =
    degenerateFacesRemoved > 0 || nonManifoldFacesRemoved > 0 || holesFilled > 0 || edgesSplit > 0 || edgesCollapsed > 0

  const base: RegionRepairReport = {
    ok: true,
    cause: null,
    before,
    after,
    holesFilled,
    holesSkipped,
    boundaryVertsPreserved: boundaryPreserved,
    boundaryVertsTotal: frontier.size,
    seamEdgesPreserved: seamPreserved,
    seamEdgesTotal: seamPairs.length,
    outsideVertsPreserved: outsidePreserved,
    outsideVertsTotal: outsideTotal,
    outsideFacesPreserved: outsideFaces.preserved,
    outsideFacesTotal: outsideFaces.total,
    global: {
      openEdgesBefore: globalBefore.openEdges,
      openEdgesAfter: globalAfter.openEdges,
      nonManifoldBefore: globalBefore.nonManifoldEdges,
      nonManifoldAfter: globalAfter.nonManifoldEdges,
      trisBefore: globalBefore.triangles,
      trisAfter: globalAfter.triangles
    },
    degenerateFacesRemoved,
    nonManifoldFacesRemoved,
    edgesSplit,
    edgesCollapsed,
    verticesAdded,
    targetEdgeMm: targetEdge,
    changed,
    summary: ''
  }

  const broken: string[] = []
  if (boundaryPreserved !== frontier.size) broken.push(`contorno movido (${frontier.size - boundaryPreserved} vért.)`)
  if (seamPreserved !== seamPairs.length) broken.push(`grieta en la costura (${seamPairs.length - seamPreserved} arista(s))`)
  if (outsidePreserved !== outsideTotal) broken.push(`geometría de fuera tocada (${outsideTotal - outsidePreserved} vért.)`)
  if (outsideFaces.preserved !== outsideFaces.total) {
    broken.push(`caras de fuera tocadas (${outsideFaces.total - outsideFaces.preserved})`)
  }
  if (changed && !validateIntersections({ positions: finalPos, indices: Uint32Array.from(tris) }, {maxPairs:1}).valid) broken.push('parche con cruces o caras degeneradas')
  if (globalWorse) {
    broken.push(
      `salud global peor (abiertas ${globalBefore.openEdges}→${globalAfter.openEdges}, no-variedad ${globalBefore.nonManifoldEdges}→${globalAfter.nonManifoldEdges})`
    )
  }
  if (broken.length > 0) {
    // Se REVIERTE: la geometría no se toca. Mejor no reparar que dejar una grieta.
    return {
      ...base,
      ok: false,
      cause: `revertido: ${broken.join('; ')}`,
      after: { ...before },
      changed: false,
      global: { ...base.global, openEdgesAfter: globalBefore.openEdges, nonManifoldAfter: globalBefore.nonManifoldEdges, trisAfter: globalBefore.triangles },
      summary: `No se reparó (revertido): ${broken.join('; ')}.`
    }
  }

  if (!changed) {
    return {
      ...base,
      summary: `Zona sin cambios: ${before.tris} triángulo(s), ${before.openEdges} arista(s) abierta(s), ${before.nonManifold} no-variedad, ${before.degenerate} degenerado(s) — no había nada que reparar.`
    }
  }

  writeBack(geo, pos, tris, V0, verticesAdded, newVertexParents)

  const parts: string[] = []
  if (holesFilled > 0) parts.push(`${holesFilled} hueco(s) cerrado(s)`)
  parts.push(`aristas abiertas ${before.openEdges} → ${after.openEdges}`)
  if (before.nonManifold > 0 || after.nonManifold > 0) parts.push(`no-variedad ${before.nonManifold} → ${after.nonManifold}`)
  if (before.degenerate > 0 || after.degenerate > 0) parts.push(`degenerados ${before.degenerate} → ${after.degenerate}`)
  parts.push(`triángulos ${before.tris} → ${after.tris}`)
  if (edgesSplit > 0 || edgesCollapsed > 0) parts.push(`remesh ${edgesSplit}▲/${edgesCollapsed}▼ a ${targetEdge.toFixed(2)} mm`)
  parts.push('contorno intacto')
  return { ...base, summary: parts.join(' · ') }
}

/**
 * Escribe el resultado en la geometría. Extiende TODOS los atributos por vértice (color, uv…)
 * interpolando cada vértice nuevo entre sus DOS padres (es un punto medio de arista): sin esto el
 * atributo quedaría corto y three.js pintaría negro/roto los vértices nuevos.
 */
function writeBack(
  geo: THREE.BufferGeometry,
  pos: number[],
  tris: number[],
  V0: number,
  added: number,
  parents: Array<[number, number]>
): void {
  const extras: Array<{ name: string; attr: THREE.BufferAttribute }> = []
  if (added > 0) {
    for (const name of Object.keys(geo.attributes)) {
      if (name === 'position' || name === 'normal') continue
      const a = geo.getAttribute(name) as THREE.BufferAttribute
      if (!a || typeof a.itemSize !== 'number') continue
      const item = a.itemSize
      const src = a.array as Float32Array
      // Mismo tipo de TypedArray que el original (un color Uint8 `normalized` se rompería en float).
      const Ctor = src.constructor as unknown as new (n: number) => Float32Array
      const out = new Ctor((V0 + added) * item)
      const copy = Math.min(src.length, V0 * item)
      for (let i = 0; i < copy; i++) out[i] = src[i]
      for (let n = 0; n < added; n++) {
        const v = V0 + n
        const [p, q] = parents[n] ?? [0, 0]
        for (let c = 0; c < item; c++) {
          const pv = p * item + c < copy ? src[p * item + c] : 0
          const qv = q * item + c < copy ? src[q * item + c] : 0
          out[v * item + c] = (pv + qv) / 2
        }
      }
      extras.push({ name, attr: new THREE.BufferAttribute(out, item, a.normalized) })
    }
  }
  // FUGA VRAM (mismo motivo que en remesh.ts/holes.ts): liberar los WebGLBuffer viejos —aún
  // adjuntos— ANTES de repoblar con objetos nuevos.
  geo.dispose()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  for (const e of extras) geo.setAttribute(e.name, e.attr)
  geo.setIndex(new THREE.Uint32BufferAttribute(tris, 1))
  geo.deleteAttribute('normal') // cambió el nº de vértices: recalcular sobre buffer fresco
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  geo.computeBoundingBox()
}

/**
 * Cierra los lazos de borde cuyos vértices están TODOS dentro de la región. Devuelve la lista de
 * caras nueva. NO mueve ni crea vértices (a diferencia de `fillHoles`, que suaviza el bucle).
 * `skipped` = lazos contenidos en la región que superan `maxLoopEdges`.
 */
function fillRegionLoops(
  pos: number[],
  tris: number[],
  region: ReadonlySet<number>,
  maxLoopEdges: number
): { tris: number[]; filled: number; skipped: number } {
  const S = Math.max(1, Math.floor(pos.length / 3))
  const key = (a: number, b: number): number => a * S + b
  const present = new Set<number>()
  for (let i = 0; i + 2 < tris.length; i += 3) {
    const a = tris[i], b = tris[i + 1], c = tris[i + 2]
    present.add(key(a, b)); present.add(key(b, c)); present.add(key(c, a))
  }
  const outEdges = new Map<number, number[]>()
  const borderList: Array<[number, number]> = []
  for (let i = 0; i + 2 < tris.length; i += 3) {
    const a = tris[i], b = tris[i + 1], c = tris[i + 2]
    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      if (u === v) continue
      if (present.has(key(v, u))) continue
      const arr = outEdges.get(u)
      if (arr) arr.push(v)
      else outEdges.set(u, [v])
      borderList.push([u, v])
    }
  }
  if (borderList.length === 0) return { tris, filled: 0, skipped: 0 }

  const newIdx = tris.slice()
  const usedEdge = new Set<number>()
  let filled = 0
  let skipped = 0
  for (const [su, sv] of borderList) {
    if (usedEdge.has(key(su, sv))) continue
    const loop: number[] = [su]
    usedEdge.add(key(su, sv))
    let cur = sv
    let closed = false
    let guard = 0
    while (guard++ <= borderList.length) {
      if (cur === su) { closed = true; break }
      loop.push(cur)
      const outs = outEdges.get(cur)
      let next = -1
      if (outs) {
        for (const cand of outs) {
          if (!usedEdge.has(key(cur, cand))) { next = cand; break }
        }
      }
      if (next < 0) break
      usedEdge.add(key(cur, next))
      cur = next
    }
    if (!closed || loop.length < 3) continue
    // ACOTADO A LO PINTADO: un lazo con un solo vértice fuera de la máscara es el borde legítimo
    // de la pieza/escaneo (o de otra zona) — no es "nuestro" hueco y no se toca.
    let inside = true
    for (const v of loop) {
      if (!region.has(v)) { inside = false; break }
    }
    if (!inside) continue
    if (loop.length > maxLoopEdges) { skipped++; continue }
    try { triangulateLoopZipper(loop, newIdx, pos); filled++ } catch { skipped++ }
  }
  return { tris: newIdx, filled, skipped }
}

/**
 * SPLIT conforme de las aristas largas INTERIORES a la región. Una arista sólo se parte si TODAS
 * sus caras incidentes son de la región: así una arista de COSTURA (que comparte cara con el
 * exterior) nunca se parte y el contorno queda clavado (condición A). Los puntos medios se AÑADEN
 * al final del buffer; ninguna posición existente se toca (condición B).
 * Patrones de re-triangulación 1/2/3 tomados de `remesh.ts` (splitLong): conservan el winding.
 */
function splitLongRegionEdges(
  pos: number[],
  tris: number[],
  region: Set<number>,
  topo: Topo,
  high: number,
  maxTriangles: number,
  newVertexParents: Array<[number, number]>
): { tris: number[]; split: number } {
  const S = topo.S
  const ek = (a: number, b: number): number => (a < b ? a * S + b : b * S + a)
  const longE = new Set<number>()
  for (const [k, faces] of topo.edgeRegionFaces) {
    const total = topo.edgeTotal.get(k) ?? 0
    if (total > 2) continue // no-variedad: no se toca
    if (faces.length !== total) continue // arista de COSTURA (alguna cara está fuera): CLAVADA
    const a = Math.floor(k / S)
    const b = k % S
    const d = Math.hypot(pos[a * 3] - pos[b * 3], pos[a * 3 + 1] - pos[b * 3 + 1], pos[a * 3 + 2] - pos[b * 3 + 2])
    if (d > high) longE.add(k)
  }
  if (longE.size === 0) return { tris, split: 0 }
  const nT = Math.floor(tris.length / 3)
  if (nT + longE.size * 2 > maxTriangles) return { tris, split: 0 }

  const mid = new Map<number, number>()
  const getMid = (a: number, b: number): number => {
    const k = ek(a, b)
    const m = mid.get(k)
    if (m !== undefined) return m
    const n = Math.floor(pos.length / 3)
    pos.push((pos[a * 3] + pos[b * 3]) / 2, (pos[a * 3 + 1] + pos[b * 3 + 1]) / 2, (pos[a * 3 + 2] + pos[b * 3 + 2]) / 2)
    mid.set(k, n)
    newVertexParents.push([a, b])
    region.add(n) // el vértice nuevo nace DENTRO de la zona pintada
    return n
  }
  const out: number[] = []
  for (let f = 0; f < nT; f++) {
    const a = tris[f * 3], b = tris[f * 3 + 1], c = tris[f * 3 + 2]
    if (!topo.faceRegion[f]) { out.push(a, b, c); continue }
    const sab = longE.has(ek(a, b)), sbc = longE.has(ek(b, c)), sca = longE.has(ek(c, a))
    const nSplit = (sab ? 1 : 0) + (sbc ? 1 : 0) + (sca ? 1 : 0)
    if (nSplit === 0) { out.push(a, b, c); continue }
    if (nSplit === 3) {
      const mab = getMid(a, b), mbc = getMid(b, c), mca = getMid(c, a)
      out.push(a, mab, mca, mab, b, mbc, mca, mbc, c, mab, mbc, mca)
      continue
    }
    if (nSplit === 1) {
      if (sab) { const m = getMid(a, b); out.push(a, m, c, m, b, c) }
      else if (sbc) { const m = getMid(b, c); out.push(b, m, a, m, c, a) }
      else { const m = getMid(c, a); out.push(c, m, b, m, a, b) }
      continue
    }
    if (sab && sbc) { const m1 = getMid(a, b), m2 = getMid(b, c); out.push(m1, b, m2, a, m1, m2, a, m2, c) }
    else if (sbc && sca) { const m1 = getMid(b, c), m2 = getMid(c, a); out.push(m1, c, m2, b, m1, m2, b, m2, a) }
    else { const m1 = getMid(c, a), m2 = getMid(a, b); out.push(m1, a, m2, c, m1, m2, c, m2, b) }
  }
  return { tris: out, split: longE.size }
}

/**
 * COLAPSO de aristas cortas INTERIORES a la región. Sólo desaparece un vértice LIBRE (pintado y
 * que NO toca ninguna cara de fuera) y siempre se funde CONTRA el otro extremo, que NO se mueve:
 * ninguna posición existente cambia nunca (condiciones A y B por construcción). Guardas: link
 * condition (2-variedad), sin voltear normales, sin alargar por encima de `high` y sin tocar
 * vértices de borde abierto.
 */
function collapseShortRegionEdges(
  pos: number[],
  tris: number[],
  region: ReadonlySet<number>,
  frontier: ReadonlySet<number>,
  topo: Topo,
  low: number,
  high: number
): { tris: number[]; collapsed: number } {
  const S = topo.S
  const ek = (a: number, b: number): number => (a < b ? a * S + b : b * S + a)
  const work = tris.slice()
  const touched = new Set<number>()
  let collapsed = 0

  // Vértices que tocan un borde abierto o una arista no-variedad: no se colapsan (cambiarían la
  // forma del hueco / de la zona sucia que ya reportamos).
  const unsafe = new Set<number>()
  for (const [k, total] of topo.edgeTotal) {
    if (total === 2) continue
    unsafe.add(Math.floor(k / S))
    unsafe.add(k % S)
  }

  const cand: Array<[number, number]> = []
  for (const [k, faces] of topo.edgeRegionFaces) {
    if ((topo.edgeTotal.get(k) ?? 0) !== 2 || faces.length !== 2) continue
    const a = Math.floor(k / S)
    const b = k % S
    const d = Math.hypot(pos[a * 3] - pos[b * 3], pos[a * 3 + 1] - pos[b * 3 + 1], pos[a * 3 + 2] - pos[b * 3 + 2])
    if (d < low) cand.push([a, b])
  }

  const normalOf = (a: number, b: number, c: number): [number, number, number] => {
    const ux = pos[b * 3] - pos[a * 3], uy = pos[b * 3 + 1] - pos[a * 3 + 1], uz = pos[b * 3 + 2] - pos[a * 3 + 2]
    const vx = pos[c * 3] - pos[a * 3], vy = pos[c * 3 + 1] - pos[a * 3 + 1], vz = pos[c * 3 + 2] - pos[a * 3 + 2]
    return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
  }

  for (const [u, v] of cand) {
    // El que DESAPARECE debe ser libre (pintado, sin caras fuera de la región) y seguro.
    let drop = -1
    let keep = -1
    if (region.has(u) && !frontier.has(u) && !unsafe.has(u)) { drop = u; keep = v }
    else if (region.has(v) && !frontier.has(v) && !unsafe.has(v)) { drop = v; keep = u }
    if (drop < 0) continue
    if (touched.has(drop) || touched.has(keep)) continue
    const eTris = topo.edgeRegionFaces.get(ek(u, v))
    if (!eTris || eTris.length !== 2) continue
    const dropFaces = topo.vFaces.get(drop)
    if (!dropFaces || dropFaces.length === 0) continue
    // Todas las caras de `drop` deben ser de la región (lo son, por ser libre) y no estar tocadas.
    let allRegion = true
    for (const f of dropFaces) {
      if (!topo.faceRegion[f]) { allRegion = false; break }
    }
    if (!allRegion) continue
    // LINK CONDITION: los vecinos comunes de u y v deben ser exactamente los ápices de las 2 caras
    // compartidas; si hay uno extra, el colapso crea no-variedad.
    const shared = new Set<number>()
    for (const f of eTris) {
      for (const w of [work[f * 3], work[f * 3 + 1], work[f * 3 + 2]]) {
        if (w !== u && w !== v && w >= 0) shared.add(w)
      }
    }
    const nbrU = topo.vNbr.get(u)
    const nbrV = topo.vNbr.get(v)
    if (!nbrU || !nbrV) continue
    let common = 0
    let extra = false
    for (const w of nbrU) {
      if (!nbrV.has(w)) continue
      common++
      if (!shared.has(w)) { extra = true; break }
    }
    if (extra || common !== shared.size) continue
    // NO-FLIP + longitud: las caras de `drop` que sobreviven no pueden voltearse ni degenerar.
    let ok = true
    for (const f of dropFaces) {
      if (eTris.includes(f)) continue
      const a = work[f * 3], b = work[f * 3 + 1], c = work[f * 3 + 2]
      if (a < 0) continue
      const nB = normalOf(a, b, c)
      const lenB = Math.hypot(nB[0], nB[1], nB[2])
      const na = a === drop ? keep : a
      const nb = b === drop ? keep : b
      const nc = c === drop ? keep : c
      if (na === nb || nb === nc || nc === na) { ok = false; break }
      const nA = normalOf(na, nb, nc)
      const lenA = Math.hypot(nA[0], nA[1], nA[2])
      if (lenA < 1e-12 || lenB < 1e-12) { ok = false; break }
      const dot = (nA[0] * nB[0] + nA[1] * nB[1] + nA[2] * nB[2]) / (lenA * lenB)
      if (dot < 0.2) { ok = false; break }
      for (const [p, q] of [[na, nb], [nb, nc], [nc, na]] as const) {
        const d = Math.hypot(pos[p * 3] - pos[q * 3], pos[p * 3 + 1] - pos[q * 3 + 1], pos[p * 3 + 2] - pos[q * 3 + 2])
        if (d > high) { ok = false; break }
      }
      if (!ok) break
    }
    if (!ok) continue
    // Aplica: las 2 caras compartidas mueren; en el resto, drop → keep. NADIE SE MUEVE.
    for (const f of eTris) { work[f * 3] = -1; work[f * 3 + 1] = -1; work[f * 3 + 2] = -1 }
    for (const f of dropFaces) {
      for (let s = 0; s < 3; s++) if (work[f * 3 + s] === drop) work[f * 3 + s] = keep
    }
    collapsed++
    touched.add(drop)
    touched.add(keep)
    for (const w of nbrU) touched.add(w)
    for (const w of nbrV) touched.add(w)
  }
  return { tris: work, collapsed }
}
