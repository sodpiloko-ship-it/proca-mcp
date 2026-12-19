// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import { MeshoptSimplifier } from 'meshoptimizer'
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { fillHoles } from './holes'
import { KGrid, curvatureFeatureLocks, estimateCurvature, type CurvatureField } from './curvature'
import { pushRefineTrace, taubinSmooth3D, type TaubinDenoiseOptions } from './taubin'
import { manifoldReport } from './meshHealth'

/** Tope de seguridad para no colgar la app con mallas gigantes. */
const MAX_TRIS = 2_000_000

export interface RefinePipelineStats {
  denoised: boolean
  remeshTriangles: number
  decimatedTriangles: number
}

/**
 * Decimación por CUÁDRICAS (meshoptimizer, WASM): baja la densidad PRESERVANDO el detalle (a
 * diferencia de `clusterDecimate`, que agrupa por vóxel y aplana las cúspides). `ratio` = fracción de
 * triángulos objetivo (0..1). `lockBorder` FIJA el borde abierto (no mueve el margen gingival).
 * Recomendado por la investigación del equipo de I+D como el estándar de "bajar densidad con detalle".
 * Async (init WASM). Devuelve el nº de triángulos resultante.
 */
export async function simplifyQuadric(
  geo: THREE.BufferGeometry,
  ratio: number,
  lockBorder = true,
  denoiseOptions?: TaubinDenoiseOptions | false,
  repairAfter = true
): Promise<number> {
  await MeshoptSimplifier.ready
  // SUELDA por posición primero: un escaneo STL viene SIN índice (sin aristas compartidas) → meshopt
  // no podría colapsar nada. mergeVertices recupera la topología (índice + vértices compartidos).
  if (denoiseOptions !== false) taubinSmooth3D(geo, denoiseOptions)
  const welded = mergeVertices(geo)
  const posAttr = welded.getAttribute('position') as THREE.BufferAttribute
  const positions = posAttr.array as Float32Array // mergeVertices da posiciones FLAT (stride 3)
  const src = (welded.index as THREE.BufferAttribute).array
  const index = src instanceof Uint32Array ? src.slice() : Uint32Array.from(src as ArrayLike<number>)
  const triCount = index.length / 3
  const target = Math.max(4, Math.floor(triCount * Math.min(1, Math.max(0.02, ratio))))
  // target_error ALTO (1.0 = hasta 100%): es una herramienta de DENSIDAD → queremos ALCANZAR el
  // nº de triángulos objetivo; la cuádrica preserva la forma lo mejor posible dentro de ese tope. Un
  // error bajo haría que meshopt se detuviera antes (priorizando calidad) y casi no decimara.
  welded.deleteAttribute('normal')
  welded.computeVertexNormals()
  const normals = (welded.getAttribute('normal') as THREE.BufferAttribute).array as Float32Array
  const locks = curvatureFeatureLocks(positions, normals, avgEdgeLength(welded))
  const [newIndex] = MeshoptSimplifier.simplifyWithAttributes(
    index,
    positions,
    3,
    normals,
    3,
    [1.4, 1.4, 1.4],
    locks,
    target * 3,
    1.0,
    lockBorder ? ['LockBorder'] : []
  )
  // Escribe el resultado EN `geo` (mutación in place, como las demás ops de remallado).
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  const col = welded.getAttribute('color')
  if (col) geo.setAttribute('color', col)
  else if (geo.getAttribute('color')) geo.deleteAttribute('color')
  geo.setIndex(new THREE.BufferAttribute(newIndex, 1))
  geo.computeVertexNormals()
  // La herramienta interactiva historica quiere una malla "lista para seguir editando" y por eso
  // conserva el saneado posterior por defecto. Los LOD de transporte son otro contrato: un borde
  // abierto puede ser la boca clinica del escaneo y rellenarlo cambia el caso. `repairAfter=false`
  // deja la salida QEM pura (LockBorder sigue activo) para que el caller compare topologia y haga
  // fallback sin inventar parches.
  if (repairAfter) {
    cleanNonManifoldAndHoles(geo)
    for (let k = 0; k < 4; k++) {
      if (fillHoles(geo, 32).filled === 0) break
    }
  }
  geo.computeBoundingSphere()
  const outTris = (geo.getIndex()?.count ?? 0) / 3
  pushRefineTrace(geo, 'decimate-meshopt-attributes', { target, triangles: outTris, normalWeight: 1.4 })
  return outTris
}

/**
 * Subdivisión por punto medio: cada triángulo se divide en 4 usando los
 * puntos medios de sus aristas. Mantiene la forma EXACTA (no suaviza),
 * solo aumenta la densidad. Interpola colores de vértice si existen.
 * Devuelve el nº de triángulos resultante, o -1 si supera el tope.
 */
export function subdivideMidpoint(geo: THREE.BufferGeometry): number {
  const index = geo.getIndex()
  if (!index) return -1
  const triCount = index.count / 3
  if (triCount * 4 > MAX_TRIS) return -1

  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  const col = geo.getAttribute('color') as THREE.BufferAttribute | undefined
  const V = pos.count
  const positions: number[] = Array.from(pos.array as Float32Array)
  const colors: number[] | null = col ? Array.from(col.array as Float32Array) : null

  const midCache = new Map<string, number>()
  let vCount = V
  const midpoint = (a: number, b: number): number => {
    const key = a < b ? `${a}_${b}` : `${b}_${a}`
    let m = midCache.get(key)
    if (m !== undefined) return m
    m = vCount++
    midCache.set(key, m)
    positions.push(
      (positions[a * 3] + positions[b * 3]) / 2,
      (positions[a * 3 + 1] + positions[b * 3 + 1]) / 2,
      (positions[a * 3 + 2] + positions[b * 3 + 2]) / 2
    )
    if (colors) {
      colors.push(
        (colors[a * 3] + colors[b * 3]) / 2,
        (colors[a * 3 + 1] + colors[b * 3 + 1]) / 2,
        (colors[a * 3 + 2] + colors[b * 3 + 2]) / 2
      )
    }
    return m
  }

  const idx = index.array
  const newIdx = new Uint32Array(triCount * 4 * 3)
  let w = 0
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2]
    const ab = midpoint(a, b)
    const bc = midpoint(b, c)
    const ca = midpoint(c, a)
    newIdx[w++] = a; newIdx[w++] = ab; newIdx[w++] = ca
    newIdx[w++] = b; newIdx[w++] = bc; newIdx[w++] = ab
    newIdx[w++] = c; newIdx[w++] = ca; newIdx[w++] = bc
    newIdx[w++] = ab; newIdx[w++] = bc; newIdx[w++] = ca
  }

  // FUGA VRAM: reemplazar atributos/indice via setAttribute/setIndex sobre una
  // geometria VIVA NO libera los WebGLBuffer viejos. En three r169 gl.deleteBuffer
  // solo se invoca desde onGeometryDispose, recorriendo los atributos ACTUALES de
  // la geometria. BufferGeometry.dispose() (three.module.js 11593) SOLO despacha el
  // evento 'dispose'; NO invalida el objeto JS ni borra .attributes. Llamarlo AQUI
  // -mientras los atributos viejos siguen adjuntos- libera sus buffers GPU; los
  // nuevos se re-suben en el siguiente render (buffers frescos). DEBE ir ANTES de
  // los setAttribute/setIndex nuevos: si se invoca despues, onGeometryDispose ya no
  // veria los viejos y la fuga persistiria.
  geo.dispose()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  if (colors) geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geo.setIndex(new THREE.BufferAttribute(newIdx, 1))
  // El nº de vértices cambió: borrar la normal vieja o computeVertexNormals
  // reutiliza el buffer corto y los vértices nuevos quedan negros (NaN).
  geo.deleteAttribute('normal')
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return triCount * 4
}

/**
 * Decimación por agrupamiento espacial: los vértices dentro de una misma
 * celda de tamaño `cell` se funden en su promedio. Rápido y fiel a la
 * forma en proporciones moderadas. Promedia colores.
 * Devuelve el nº de triángulos resultante.
 */
export function clusterDecimate(geo: THREE.BufferGeometry, cell: number, adaptiveCell?: Float32Array): number {
  const index = geo.getIndex()
  if (!index || cell <= 0) return -1
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  const col = geo.getAttribute('color') as THREE.BufferAttribute | undefined
  const V = pos.count

  const box = new THREE.Box3().setFromBufferAttribute(pos)
  const min = box.min
  const clusterOf = new Int32Array(V)
  const clusterKey = new Map<number | string, number>()
  let nClusters = 0
  for (let i = 0; i < V; i++) {
    const localCell = adaptiveCell?.[i] ?? cell
    const ix = Math.floor((pos.getX(i) - min.x) / localCell)
    const iy = Math.floor((pos.getY(i) - min.y) / localCell)
    const iz = Math.floor((pos.getZ(i) - min.z) / localCell)
    const key = adaptiveCell
      ? `${Math.round((localCell / cell) * 100)}:${ix}:${iy}:${iz}`
      : `${ix}:${iy}:${iz}`
    let c = clusterKey.get(key)
    if (c === undefined) {
      c = nClusters++
      clusterKey.set(key, c)
    }
    clusterOf[i] = c
  }

  // Promedio de posición (y color) por clúster.
  const sum = new Float64Array(nClusters * 3)
  const sumC = col ? new Float64Array(nClusters * 3) : null
  const count = new Uint32Array(nClusters)
  for (let i = 0; i < V; i++) {
    const c = clusterOf[i]
    sum[c * 3] += pos.getX(i)
    sum[c * 3 + 1] += pos.getY(i)
    sum[c * 3 + 2] += pos.getZ(i)
    if (sumC && col) {
      sumC[c * 3] += col.getX(i)
      sumC[c * 3 + 1] += col.getY(i)
      sumC[c * 3 + 2] += col.getZ(i)
    }
    count[c]++
  }
  const newPos = new Float32Array(nClusters * 3)
  const newCol = sumC ? new Float32Array(nClusters * 3) : null
  for (let c = 0; c < nClusters; c++) {
    const n = count[c] || 1
    newPos[c * 3] = sum[c * 3] / n
    newPos[c * 3 + 1] = sum[c * 3 + 1] / n
    newPos[c * 3 + 2] = sum[c * 3 + 2] / n
    if (newCol && sumC) {
      newCol[c * 3] = sumC[c * 3] / n
      newCol[c * 3 + 1] = sumC[c * 3 + 1] / n
      newCol[c * 3 + 2] = sumC[c * 3 + 2] / n
    }
  }

  // Reindexa caras; descarta degeneradas (2+ vértices en el mismo clúster) y
  // DUPLICADAS: dos caras pequeñas pueden colapsar al mismo trío de clústeres,
  // a menudo con winding opuesto (z-fighting que se ve negro y rompe la malla).
  const idx = index.array
  const kept: number[] = []
  const seenFace = new Set<string>()
  for (let i = 0; i < idx.length; i += 3) {
    const a = clusterOf[idx[i]], b = clusterOf[idx[i + 1]], c = clusterOf[idx[i + 2]]
    if (a === b || b === c || c === a) continue
    const lo = Math.min(a, b, c)
    const hi = Math.max(a, b, c)
    const mid = a + b + c - lo - hi
    const key = `${lo},${mid},${hi}`
    if (seenFace.has(key)) continue
    seenFace.add(key)
    kept.push(a, b, c)
  }

  // Elimina las caras "aleta": aristas compartidas por 3+ caras (no-manifold)
  // que el colapso de clústeres puede producir. Los huecos que dejen los
  // sella el fillHoles de abajo.
  const edgeCount = new Map<string, number>()
  const ekey = (a: number, b: number): string => (a < b ? `${a},${b}` : `${b},${a}`)
  for (let i = 0; i < kept.length; i += 3) {
    const a = kept[i], b = kept[i + 1], c = kept[i + 2]
    for (const k of [ekey(a, b), ekey(b, c), ekey(c, a)]) edgeCount.set(k, (edgeCount.get(k) ?? 0) + 1)
  }
  const clean: number[] = []
  for (let i = 0; i < kept.length; i += 3) {
    const a = kept[i], b = kept[i + 1], c = kept[i + 2]
    if (
      (edgeCount.get(ekey(a, b)) ?? 0) > 2 ||
      (edgeCount.get(ekey(b, c)) ?? 0) > 2 ||
      (edgeCount.get(ekey(c, a)) ?? 0) > 2
    ) {
      continue
    }
    clean.push(a, b, c)
  }

  // FUGA VRAM (mismo motivo que subdivideMidpoint): liberar los buffers GPU
  // viejos -aun adjuntos- antes de repoblar con objetos nuevos. fillHoles (mas
  // abajo) opera sobre la geo ya repoblada (atributos version 0): no le afecta.
  geo.dispose()
  geo.setAttribute('position', new THREE.BufferAttribute(newPos, 3))
  if (newCol) geo.setAttribute('color', new THREE.BufferAttribute(newCol, 3))
  else geo.deleteAttribute('color')
  geo.setIndex(new THREE.Uint32BufferAttribute(clean, 1))
  geo.deleteAttribute('normal') // mismo motivo: el conteo de vértices cambió
  geo.computeVertexNormals()
  geo.computeBoundingSphere()

  // Sella los micro-huecos que deja la deduplicación de pliegues, para que el
  // remallado entregue SIEMPRE una malla limpia. El límite pequeño evita
  // tocar los bordes abiertos legítimos del escaneo. Itera porque cerrar un
  // bucle puede destrabar el recorrido del siguiente.
  for (let k = 0; k < 4; k++) {
    if (fillHoles(geo, 32).filled === 0) break
  }
  cleanNonManifoldAndHoles(geo)

  return (geo.getIndex()?.count ?? 0) / 3
}

/** Longitud media de arista, muestreada (rápida en mallas grandes). */
export function avgEdgeLength(geo: THREE.BufferGeometry): number {
  const index = geo.getIndex()
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  if (!index) return 0
  const idx = index.array
  const tris = idx.length / 3
  const step = Math.max(1, Math.floor(tris / 5000)) * 3
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  let sum = 0, n = 0
  for (let i = 0; i < idx.length; i += step) {
    a.fromBufferAttribute(pos, idx[i])
    b.fromBufferAttribute(pos, idx[i + 1])
    c.fromBufferAttribute(pos, idx[i + 2])
    sum += a.distanceTo(b) + b.distanceTo(c) + c.distanceTo(a)
    n += 3
  }
  return n ? sum / n : 0
}

/**
 * Normaliza la malla a densidad uniforme: subdivide mientras las aristas
 * sean mayores que el objetivo y luego agrupa al tamaño de celda `cell`.
 * El resultado tiene triángulos de tamaño homogéneo manteniendo la forma.
 */
export function normalizeMesh(geo: THREE.BufferGeometry, cell: number, denoiseOptions?: TaubinDenoiseOptions | false): number {
  const denoise = denoiseOptions === false
    ? { ran: false }
    : taubinSmooth3D(geo, denoiseOptions)
  let guard = 0
  while (avgEdgeLength(geo) > cell * 1.5 && guard++ < 4) {
    if (subdivideMidpoint(geo) < 0) break
  }
  geo.computeVertexNormals()
  const cur = curvatureForGeometry(geo)
  const adaptive = cur ? adaptiveCellsFromCurvature(cur, cell) : undefined
  const adaptiveRange = adaptive ? rangeOf(adaptive) : { min: cell, max: cell }
  const beforeCluster = geo.clone()
  const tris = clusterDecimate(geo, cell, adaptive)
  const health = geometryHealth(geo)
  let outTris = tris
  let reverted = false
  if (health.openEdges > 0 || health.nonManifoldEdges > 0 || health.hasNonFinite) {
    restoreGeometry(geo, beforeCluster)
    outTris = (geo.getIndex()?.count ?? 0) / 3
    reverted = true
  }
  beforeCluster.dispose()
  pushRefineTrace(geo, 'remesh-curvature-adaptive', {
    baseCell: cell,
    minCell: adaptiveRange.min,
    maxCell: adaptiveRange.max,
    denoised: denoise.ran,
    revertedCluster: reverted,
    triangles: outTris
  })
  return outTris
}

export async function refineMeshPipeline(
  geo: THREE.BufferGeometry,
  cell: number,
  ratio = 0.72,
  denoiseOptions?: TaubinDenoiseOptions
): Promise<RefinePipelineStats> {
  const denoise = taubinSmooth3D(geo, denoiseOptions)
  const remeshTriangles = normalizeMesh(geo, cell, false)
  const decimatedTriangles = await simplifyQuadric(geo, ratio, true, false)
  pushRefineTrace(geo, 'pipeline-denoise-remesh-decimate', { cell, ratio })
  return { denoised: denoise.ran, remeshTriangles, decimatedTriangles }
}

export interface AxialBlockoutSmoothOptions {
  /** Subdivisiones por punto medio ANTES del Taubin (da vértices a las paredes de una sola quad de
   *  alto para poder redondear la juntura techo/pared). Default 1. */
  subdivide?: number
  /** Iteraciones Taubin (λ luego μ por iteración). Default 6 (medido: mínimo que baja p90 de ~90° al
   *  rango del escaneo sin sobre-suavizar / crear arrugas). */
  iterations?: number
  lambda?: number
  mu?: number
}

/**
 * WS2 · LAYER 2 — Suaviza el SÓLIDO de la cortina del bloqueo AXIAL PPR (sólo el COMMIT, nunca el
 * preview). El bloqueo axial es una extrusión de cortina: techo (parche retentivo) + paredes ∥ A +
 * fondo, cuyas junturas techo/pared y pared/fondo son a ~90° (diedro p90≈90° medido sobre el escaneo
 * real → "mucha arista" que se quiere evitar). Reusa los kernels EXISTENTES (`subdivideMidpoint` +
 * `taubinSmooth3D`), NO un kernel nuevo:
 *   1) `subdivideMidpoint` densifica las paredes (una quad de alto → varios anillos) → EXACTO, preserva
 *      topología/orientación/estanqueidad y VOLUMEN (puntos medios).
 *   2) `taubinSmooth3D` (λ/μ, NO-encoge) redondea las junturas de 90° = el CHAFLÁN pedido, con
 *      `preserveVolume` (rescala al volumen previo → no colapsa el sólido: un bloqueo que encoge deja
 *      de aliviar el undercut) y `lockHighCurvature:false` (queremos redondear las junturas duras).
 * Ambos operan sobre la topología por ÍNDICE (2-variedad limpia de la cortina) → la salida sigue
 * watertight + ORIENTABLE (sella por `ofMesh`). IN PLACE. Sólo la ruta axial PPR llama a esto; el
 * bloqueo RADIAL (crown/proca-d) NO pasa por aquí.
 */
export function smoothAxialBlockoutSolid(geo: THREE.BufferGeometry, opts: AxialBlockoutSmoothOptions = {}): void {
  const subs = Math.max(0, Math.floor(opts.subdivide ?? 1))
  for (let k = 0; k < subs; k++) {
    if (subdivideMidpoint(geo) < 0) break // tope de triángulos: no seguir densificando
  }
  taubinSmooth3D(geo, {
    enabled: true,
    iterations: opts.iterations ?? 6,
    lambda: opts.lambda ?? 0.5,
    mu: opts.mu ?? -0.53,
    preserveVolume: true,
    lockHighCurvature: false
  })
  pushRefineTrace(geo, 'ppr-axial-blockout-smooth', { subdivide: subs, iterations: opts.iterations ?? 6 })
}

export interface IsotropicRemeshOptions {
  /** Longitud de arista objetivo (mm). Default 0.2 (calidad de laboratorio: arista ~0.19mm, CoV 0.78). */
  targetEdge?: number
  /** Iteraciones split→collapse→flip→relax. Default 6. */
  iterations?: number
  /** Factor de relajación tangencial (0..1). Default 0.5. */
  relaxFactor?: number
  /** Pasadas Taubin finales (redondeo de junturas, preserva volumen). Default 3. */
  taubinIterations?: number
  /** Tope duro de triángulos: `splitLong` deja de partir si se excedería (evita explosión de memoria en
   *  mallas grandes). Default 700000. */
  maxTriangles?: number
  /** Colapsar aristas cortas. Default false: la cara interna hereda la triangulación (ya suave) del
   *  escaneo; colapsar arruga el bulto liso. Se deja disponible para mallas sobre-densas. */
  collapse?: boolean
  /** Flip por valencia. Default false (mismo motivo que collapse: puede arrugar el bulto liso). */
  flip?: boolean
  /** Relajación tangencial. Default false (puede introducir bultos en láminas finas). */
  relax?: boolean
  /** Hook de diagnóstico opcional (por iteración: fase + nº de triángulos). No usado en producción. */
  onTrace?: (msg: string) => void
}

/**
 * RONDA 3 · B1 — REMESH ISÓTROPO real (Botsch-Kobbelt incremental) para el sólido del bloqueo
 * laboratorio. A diferencia de `smoothAxialBlockoutSolid` (que sólo densifica por punto medio + Taubin,
 * SIN uniformizar el tamaño), esto UNIFORMIZA la malla a arista ~`targetEdge`: split de aristas largas
 * (rompe los slivers heredados del escaneo), collapse de aristas cortas (con guarda de link-condition
 * + no-flip de normal → preserva 2-variedad), flip por valencia, y relajación TANGENCIAL (mueve en el
 * plano tangente, no engorda ni encoge). Baja el CoV de área hacia <1.0. Opera intrínsecamente sobre la
 * superficie (NO en rejilla de vóxel) → SEGURO para láminas finas (no funde caras opuestas a través del
 * espesor, a diferencia de cluster/voxel). Termina con Taubin (preserva volumen) para el chaflán final.
 *
 * GUARDA DE SALUD: si alguna operación rompiera la estanqueidad/2-variedad (open/nm > entrada), REVIERTE
 * al estado previo — nunca degrada la malla por debajo del sólido double-surface de entrada. IN PLACE.
 */
export function remeshIsotropicBlockout(geo: THREE.BufferGeometry, opts: IsotropicRemeshOptions = {}): void {
  const L = Math.max(1e-3, opts.targetEdge ?? 0.2)
  const iters = Math.max(0, Math.floor(opts.iterations ?? 6))
  const lambda = Math.min(1, Math.max(0, opts.relaxFactor ?? 0.5))
  const taubinIters = Math.max(0, Math.floor(opts.taubinIterations ?? 3))
  const maxTri = Math.max(1000, Math.floor(opts.maxTriangles ?? 700000))
  const doCollapse = opts.collapse ?? false
  const doFlip = opts.flip ?? false
  const doRelax = opts.relax ?? false
  const trace = opts.onTrace ?? ((): void => {})
  const low = (4 / 5) * L
  const high = (4 / 3) * L

  const posAttr0 = geo.getAttribute('position') as THREE.BufferAttribute | undefined
  const idx0 = geo.getIndex()
  if (!posAttr0 || !idx0) return

  // Estado previo para el guard de salud (revierte si el remesh rompe la 2-variedad).
  const beforePos = new Float32Array(posAttr0.array as ArrayLike<number>)
  const beforeIdx = Uint32Array.from(idx0.array as ArrayLike<number>)
  const beforeRep = manifoldReport(beforePos, beforeIdx)

  // SOLDADO por posición → estructura de trabajo (px,py,pz + triángulos con ids soldados).
  const srcPos = posAttr0.array as ArrayLike<number>
  const srcIdx = idx0.array as ArrayLike<number>
  const weldEps = 1e-5
  const invw = 1 / weldEps
  const wmap = new Map<string, number>()
  const px: number[] = [], py: number[] = [], pz: number[] = []
  const remap = new Int32Array(srcPos.length / 3)
  for (let i = 0; i < srcPos.length / 3; i++) {
    const x = srcPos[i * 3], y = srcPos[i * 3 + 1], z = srcPos[i * 3 + 2]
    const k = Math.round(x * invw) + '_' + Math.round(y * invw) + '_' + Math.round(z * invw)
    let c = wmap.get(k)
    if (c === undefined) { c = px.length; wmap.set(k, c); px.push(x); py.push(y); pz.push(z) }
    remap[i] = c
  }
  // triángulos (flat, ids soldados); descarta degenerados.
  let tri: number[] = []
  for (let t = 0; t < srcIdx.length; t += 3) {
    const a = remap[srcIdx[t]], b = remap[srcIdx[t + 1]], c = remap[srcIdx[t + 2]]
    if (a === b || b === c || c === a) continue
    tri.push(a, b, c)
  }

  const sub = (ax: number, ay: number, az: number, bx: number, by: number, bz: number): [number, number, number] => [ax - bx, ay - by, az - bz]
  const cross = (ux: number, uy: number, uz: number, vx: number, vy: number, vz: number): [number, number, number] => [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
  const triNormal = (a: number, b: number, c: number): [number, number, number] => {
    const [ux, uy, uz] = sub(px[b], py[b], pz[b], px[a], py[a], pz[a])
    const [vx, vy, vz] = sub(px[c], py[c], pz[c], px[a], py[a], pz[a])
    const n = cross(ux, uy, uz, vx, vy, vz)
    const l = Math.hypot(n[0], n[1], n[2]) || 1
    return [n[0] / l, n[1] / l, n[2] / l]
  }
  const elen = (a: number, b: number): number => Math.hypot(px[a] - px[b], py[a] - py[b], pz[a] - pz[b])

  // Construye adyacencia arista→triángulos (índices en `tri`, por trío) + vecinos por vértice + borde.
  interface Adj {
    vTris: number[][] // vértice → lista de índices de triángulo (t/3)
    vNbr: Array<Set<number>>
    boundaryV: Uint8Array
    edgeTris: Map<number, number[]> // key=min*NV+max → tris
  }
  const buildAdj = (): Adj => {
    const NV = px.length
    const vTris: number[][] = Array.from({ length: NV }, () => [])
    const vNbr: Array<Set<number>> = Array.from({ length: NV }, () => new Set<number>())
    const edgeTris = new Map<number, number[]>()
    const ek = (a: number, b: number): number => (a < b ? a * NV + b : b * NV + a)
    const nT = tri.length / 3
    for (let f = 0; f < nT; f++) {
      const a = tri[f * 3], b = tri[f * 3 + 1], c = tri[f * 3 + 2]
      vTris[a].push(f); vTris[b].push(f); vTris[c].push(f)
      vNbr[a].add(b); vNbr[a].add(c); vNbr[b].add(a); vNbr[b].add(c); vNbr[c].add(a); vNbr[c].add(b)
      for (const [u, v] of [[a, b], [b, c], [c, a]] as const) { const k = ek(u, v); const arr = edgeTris.get(k); if (arr) arr.push(f); else edgeTris.set(k, [f]) }
    }
    const boundaryV = new Uint8Array(NV)
    for (const [k, arr] of edgeTris) { if (arr.length === 1) { const u = Math.floor(k / NV), v = k % NV; boundaryV[u] = 1; boundaryV[v] = 1 } }
    return { vTris, vNbr, boundaryV, edgeTris }
  }

  // compactación por-terna: descarta triángulos marcados (-1) o degenerados.
  const cleanTris = (): void => {
    const out: number[] = []
    for (let f = 0; f < tri.length / 3; f++) {
      const a = tri[f * 3], b = tri[f * 3 + 1], c = tri[f * 3 + 2]
      if (a < 0 || b < 0 || c < 0) continue
      if (a === b || b === c || c === a) continue
      out.push(a, b, c)
    }
    tri = out
  }

  // SPLIT conforme: parte por punto medio TODA arista > high (midpoint compartido por clave de arista).
  const splitLong = (): void => {
    const NV = px.length
    const ek = (a: number, b: number): number => (a < b ? a * NV + b : b * NV + a)
    const mid = new Map<number, number>()
    const nT = tri.length / 3
    // marca aristas largas
    const longE = new Set<number>()
    for (let f = 0; f < nT; f++) {
      const a = tri[f * 3], b = tri[f * 3 + 1], c = tri[f * 3 + 2]
      for (const [u, v] of [[a, b], [b, c], [c, a]] as const) if (elen(u, v) > high) longE.add(ek(u, v))
    }
    if (longE.size === 0) return
    // Tope de memoria: cada arista larga añade ~1 triángulo. Si excedería el tope, no partir esta pasada.
    if (nT + longE.size > maxTri) return
    const getMid = (a: number, b: number): number => {
      const k = ek(a, b)
      let m = mid.get(k)
      if (m !== undefined) return m
      m = px.length
      px.push((px[a] + px[b]) / 2); py.push((py[a] + py[b]) / 2); pz.push((pz[a] + pz[b]) / 2)
      mid.set(k, m)
      return m
    }
    const out: number[] = []
    for (let f = 0; f < nT; f++) {
      const a = tri[f * 3], b = tri[f * 3 + 1], c = tri[f * 3 + 2]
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
      // nSplit === 2 → parte las dos aristas; el diagonal va del midpoint más nuevo al vértice opuesto.
      if (sab && sbc) { const m1 = getMid(a, b), m2 = getMid(b, c); out.push(m1, b, m2, a, m1, m2, a, m2, c) }
      else if (sbc && sca) { const m1 = getMid(b, c), m2 = getMid(c, a); out.push(m1, c, m2, b, m1, m2, b, m2, a) }
      else { const m1 = getMid(c, a), m2 = getMid(a, b); out.push(m1, a, m2, c, m1, m2, c, m2, b) }
    }
    tri = out
  }

  // COLLAPSE de aristas cortas (< low) con guardas: link-condition (2-variedad), no-flip de normal,
  // ninguna arista resultante > high, y respeto del borde (no mueve el borde salvo a lo largo de él).
  const collapseShort = (): void => {
    const adj = buildAdj()
    const NV = px.length
    const touched = new Uint8Array(NV)
    const removed = new Uint8Array(NV)
    const ek = (a: number, b: number): number => (a < b ? a * NV + b : b * NV + a)
    // recorre aristas candidatas
    const cand: Array<[number, number]> = []
    for (const [k, arr] of adj.edgeTris) {
      if (arr.length !== 2 && arr.length !== 1) continue
      const u = Math.floor(k / NV), v = k % NV
      if (elen(u, v) < low) cand.push([u, v])
    }
    for (const [u0, v0] of cand) {
      if (touched[u0] || touched[v0] || removed[u0] || removed[v0]) continue
      const key = ek(u0, v0)
      const eTris = adj.edgeTris.get(key)
      if (!eTris) continue
      const isBoundaryEdge = eTris.length === 1
      const bu = adj.boundaryV[u0], bv = adj.boundaryV[v0]
      // destino: preserva el borde. Interior→borde colapsa al de borde; ambos-interior al punto medio.
      let keep = u0, drop = v0
      let tx: number, ty: number, tz: number
      if (bu && bv) {
        if (!isBoundaryEdge) continue // colapsaría dos ramas de borde → pinch: prohibido
        tx = (px[u0] + px[v0]) / 2; ty = (py[u0] + py[v0]) / 2; tz = (pz[u0] + pz[v0]) / 2
      } else if (bu && !bv) { keep = u0; drop = v0; tx = px[u0]; ty = py[u0]; tz = pz[u0] }
      else if (bv && !bu) { keep = v0; drop = u0; tx = px[v0]; ty = py[v0]; tz = pz[v0] }
      else { tx = (px[u0] + px[v0]) / 2; ty = (py[u0] + py[v0]) / 2; tz = (pz[u0] + pz[v0]) / 2 }
      // LINK CONDITION: vecinos comunes de u,v = exactamente los ápices de los triángulos compartidos.
      const shared = new Set<number>()
      for (const f of eTris) { const a = tri[f * 3], b = tri[f * 3 + 1], c = tri[f * 3 + 2]; for (const w of [a, b, c]) if (w !== u0 && w !== v0) shared.add(w) }
      let common = 0
      for (const w of adj.vNbr[u0]) if (adj.vNbr[v0].has(w)) { common++; if (!shared.has(w)) { common = 1e9; break } }
      if (common !== shared.size) continue // vecino común extra → colapso NO 2-variedad
      // NO-FLIP + longitud: examina los triángulos de `drop` que sobreviven (no los compartidos).
      let ok = true
      for (const f of adj.vTris[drop]) {
        if (eTris.includes(f)) continue
        let a = tri[f * 3], b = tri[f * 3 + 1], c = tri[f * 3 + 2]
        if (a < 0) continue
        const nBefore = triNormal(a, b, c)
        // sustituye drop→keep(destino) virtualmente
        const rp = (w: number): [number, number, number] => w === drop ? [tx, ty, tz] : w === keep ? [tx, ty, tz] : [px[w], py[w], pz[w]]
        const A = rp(a), B = rp(b), Cc = rp(c)
        const [ux, uy, uz] = sub(B[0], B[1], B[2], A[0], A[1], A[2])
        const [vx, vy, vz] = sub(Cc[0], Cc[1], Cc[2], A[0], A[1], A[2])
        const nn = cross(ux, uy, uz, vx, vy, vz)
        const al = Math.hypot(nn[0], nn[1], nn[2])
        if (al < 1e-12) { ok = false; break } // degenerada
        const dot = (nn[0] * nBefore[0] + nn[1] * nBefore[1] + nn[2] * nBefore[2]) / al
        if (dot < 0.2) { ok = false; break } // giro >~78° → flip
        // longitud de las aristas del triángulo resultante
        const nv = [a, b, c].map((w) => (w === drop ? keep : w))
        for (const [p, q] of [[nv[0], nv[1]], [nv[1], nv[2]], [nv[2], nv[0]]] as const) {
          if (p === q) continue
          const P = p === keep ? [tx, ty, tz] : [px[p], py[p], pz[p]]
          const Q = q === keep ? [tx, ty, tz] : [px[q], py[q], pz[q]]
          if (Math.hypot(P[0] - Q[0], P[1] - Q[1], P[2] - Q[2]) > high) { ok = false; break }
        }
        if (!ok) break
      }
      if (!ok) continue
      // aplica: mueve keep al destino, reemplaza drop→keep, elimina triángulos compartidos.
      px[keep] = tx; py[keep] = ty; pz[keep] = tz
      for (const f of eTris) { tri[f * 3] = -1; tri[f * 3 + 1] = -1; tri[f * 3 + 2] = -1 }
      for (const f of adj.vTris[drop]) { for (let s = 0; s < 3; s++) if (tri[f * 3 + s] === drop) tri[f * 3 + s] = keep }
      removed[drop] = 1
      touched[keep] = 1; touched[drop] = 1
      for (const w of adj.vNbr[keep]) touched[w] = 1
      for (const w of adj.vNbr[drop]) touched[w] = 1
    }
    cleanTris()
  }

  // FLIP por valencia (sólo aristas interiores; mejora regularidad → CoV más bajo).
  const flipEdges = (): void => {
    const adj = buildAdj()
    const NV = px.length
    const valence = new Int32Array(NV)
    for (let v = 0; v < NV; v++) valence[v] = adj.vNbr[v].size
    const target = (v: number): number => (adj.boundaryV[v] ? 4 : 6)
    const flipped = new Uint8Array(NV)
    for (const [k, arr] of adj.edgeTris) {
      if (arr.length !== 2) continue
      const u = Math.floor(k / NV), v = k % NV
      if (adj.boundaryV[u] && adj.boundaryV[v]) continue // no toques el borde
      if (flipped[u] || flipped[v]) continue
      // ápices a,b
      const f0 = arr[0], f1 = arr[1]
      const apex = (f: number): number => { const a = tri[f * 3], b = tri[f * 3 + 1], c = tri[f * 3 + 2]; return a !== u && a !== v ? a : b !== u && b !== v ? b : c }
      const a = apex(f0), b = apex(f1)
      if (a === b) continue
      if (adj.vNbr[a].has(b)) continue // la arista flip ya existe → crearía no-variedad
      if (flipped[a] || flipped[b]) continue
      // ¿mejora la valencia?
      const dev0 = Math.abs(valence[u] - target(u)) + Math.abs(valence[v] - target(v)) + Math.abs(valence[a] - target(a)) + Math.abs(valence[b] - target(b))
      const dev1 = Math.abs(valence[u] - 1 - target(u)) + Math.abs(valence[v] - 1 - target(v)) + Math.abs(valence[a] + 1 - target(a)) + Math.abs(valence[b] + 1 - target(b))
      if (dev1 >= dev0) continue
      // no-flip de normal: los dos triángulos nuevos (a,b,u?) mantienen orientación aproximada.
      const n0 = triNormal(tri[f0 * 3], tri[f0 * 3 + 1], tri[f0 * 3 + 2])
      // triángulos nuevos: (u,b,a) reemplaza f0-ish; construye respetando winding de f0.
      // f0 = (…u…v…) con orden; para conservar orientación, reemplaza v→b en f0 y u→a en f1.
      const nf0 = [tri[f0 * 3], tri[f0 * 3 + 1], tri[f0 * 3 + 2]].map((w) => (w === v ? b : w))
      const nf1 = [tri[f1 * 3], tri[f1 * 3 + 1], tri[f1 * 3 + 2]].map((w) => (w === u ? a : w))
      const m0 = triNormal(nf0[0], nf0[1], nf0[2])
      const m1 = triNormal(nf1[0], nf1[1], nf1[2])
      if (m0[0] * n0[0] + m0[1] * n0[1] + m0[2] * n0[2] < 0.2) continue
      if (m1[0] * n0[0] + m1[1] * n0[1] + m1[2] * n0[2] < 0.2) continue
      // aplica
      tri[f0 * 3] = nf0[0]; tri[f0 * 3 + 1] = nf0[1]; tri[f0 * 3 + 2] = nf0[2]
      tri[f1 * 3] = nf1[0]; tri[f1 * 3 + 1] = nf1[1]; tri[f1 * 3 + 2] = nf1[2]
      valence[u]--; valence[v]--; valence[a]++; valence[b]++
      flipped[u] = flipped[v] = flipped[a] = flipped[b] = 1
    }
    cleanTris()
  }

  // RELAJACIÓN TANGENCIAL: mueve cada vértice interior al centroide de sus vecinos, proyectando fuera
  // la componente normal (no engorda/encoge). El borde queda FIJO (preserva la forma del rim ∂F).
  const relaxTangential = (): void => {
    const adj = buildAdj()
    const NV = px.length
    // normal por vértice (área-ponderada).
    const nx = new Float64Array(NV), ny = new Float64Array(NV), nz = new Float64Array(NV)
    for (let f = 0; f < tri.length / 3; f++) {
      const a = tri[f * 3], b = tri[f * 3 + 1], c = tri[f * 3 + 2]
      const [ux, uy, uz] = sub(px[b], py[b], pz[b], px[a], py[a], pz[a])
      const [vx, vy, vz] = sub(px[c], py[c], pz[c], px[a], py[a], pz[a])
      const n = cross(ux, uy, uz, vx, vy, vz)
      for (const w of [a, b, c]) { nx[w] += n[0]; ny[w] += n[1]; nz[w] += n[2] }
    }
    for (let v = 0; v < NV; v++) { const l = Math.hypot(nx[v], ny[v], nz[v]) || 1; nx[v] /= l; ny[v] /= l; nz[v] /= l }
    const ox = px.slice(), oy = py.slice(), oz = pz.slice()
    for (let v = 0; v < NV; v++) {
      if (adj.boundaryV[v]) continue
      const nb = adj.vNbr[v]
      if (nb.size === 0) continue
      let cx = 0, cy = 0, cz = 0
      for (const w of nb) { cx += ox[w]; cy += oy[w]; cz += oz[w] }
      cx /= nb.size; cy /= nb.size; cz /= nb.size
      let dx = cx - ox[v], dy = cy - oy[v], dz = cz - oz[v]
      const dn = dx * nx[v] + dy * ny[v] + dz * nz[v] // proyecta fuera la componente normal
      dx -= dn * nx[v]; dy -= dn * ny[v]; dz -= dn * nz[v]
      px[v] = ox[v] + lambda * dx; py[v] = oy[v] + lambda * dy; pz[v] = oz[v] + lambda * dz
    }
  }

  trace(`remesh start tris=${tri.length / 3} verts=${px.length}`)
  for (let it = 0; it < iters; it++) {
    splitLong(); trace(`it${it} split tris=${tri.length / 3}`)
    if (doCollapse) { collapseShort(); trace(`it${it} collapse tris=${tri.length / 3}`) }
    if (doFlip) { flipEdges(); trace(`it${it} flip tris=${tri.length / 3}`) }
    if (doRelax) { relaxTangential(); trace(`it${it} relax tris=${tri.length / 3}`) }
  }
  cleanTris()

  // Reescribe la malla soldada + compactada a `geo`.
  const usedRemap = new Int32Array(px.length).fill(-1)
  const finalPos: number[] = []
  const finalIdx: number[] = []
  for (let f = 0; f < tri.length / 3; f++) {
    const ids = [tri[f * 3], tri[f * 3 + 1], tri[f * 3 + 2]]
    for (const w of ids) {
      if (usedRemap[w] < 0) { usedRemap[w] = finalPos.length / 3; finalPos.push(px[w], py[w], pz[w]) }
    }
    finalIdx.push(usedRemap[ids[0]], usedRemap[ids[1]], usedRemap[ids[2]])
  }
  const outPos = new Float32Array(finalPos)
  const outIdx = new Uint32Array(finalIdx)

  // GUARDA DE SALUD: si el remesh empeoró la 2-variedad (más aristas abiertas/no-variedad que la
  // entrada), REVIERTE. El sólido double-surface de entrada ya es watertight; no aceptamos regresión.
  const afterRep = manifoldReport(outPos, outIdx)
  const worse = afterRep.openEdges > beforeRep.openEdges || afterRep.nonManifoldEdges > beforeRep.nonManifoldEdges || afterRep.hasNonFinite || outIdx.length === 0
  geo.dispose()
  if (worse) {
    geo.setAttribute('position', new THREE.BufferAttribute(beforePos, 3))
    geo.setIndex(new THREE.BufferAttribute(beforeIdx, 1))
    pushRefineTrace(geo, 'ppr-labfill-remesh-isotropic', { targetEdge: L, reverted: true, openBefore: beforeRep.openEdges, openAfter: afterRep.openEdges })
  } else {
    geo.setAttribute('position', new THREE.BufferAttribute(outPos, 3))
    geo.setIndex(new THREE.BufferAttribute(outIdx, 1))
    // Taubin final (preserva volumen): redondeo suave de la lámina, no colapsa.
    if (taubinIters > 0) taubinSmooth3D(geo, { enabled: true, iterations: taubinIters, lambda: 0.5, mu: -0.53, preserveVolume: true, lockHighCurvature: false })
    pushRefineTrace(geo, 'ppr-labfill-remesh-isotropic', { targetEdge: L, iterations: iters, triangles: outIdx.length / 3, reverted: false })
  }
  geo.deleteAttribute('normal')
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  geo.computeBoundingBox()
}

function curvatureForGeometry(geo: THREE.BufferGeometry): CurvatureField | null {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute | undefined
  if (!pos || pos.count < 16) return null
  if (!geo.getAttribute('normal')) geo.computeVertexNormals()
  const positions = pos.array as Float32Array
  const normals = (geo.getAttribute('normal') as THREE.BufferAttribute).array as Float32Array
  return estimateCurvature(positions, normals, new KGrid(positions), 18)
}

function adaptiveCellsFromCurvature(cur: CurvatureField, baseCell: number): Float32Array {
  const n = cur.k1.length
  const cells = new Float32Array(n)
  const vals: number[] = []
  for (let i = 0; i < n; i++) {
    if (!cur.valid[i]) continue
    vals.push(Math.max(Math.abs(cur.k1[i]), Math.abs(cur.k2[i])))
  }
  vals.sort((a, b) => a - b)
  const median = vals.length ? vals[Math.floor(vals.length * 0.5)] : 0
  const kRef = Math.max(median, 1e-6)
  for (let i = 0; i < n; i++) {
    const k = cur.valid[i] ? Math.max(Math.abs(cur.k1[i]), Math.abs(cur.k2[i])) : kRef
    const local = baseCell * Math.sqrt(kRef / Math.max(k, 1e-6))
    cells[i] = Math.max(baseCell * 0.75, Math.min(baseCell * 1.6, local))
  }
  return cells
}

function rangeOf(values: Float32Array): { min: number; max: number } {
  let min = Infinity
  let max = -Infinity
  for (const v of values) {
    min = Math.min(min, v)
    max = Math.max(max, v)
  }
  return { min, max }
}

function geometryHealth(geo: THREE.BufferGeometry): ReturnType<typeof manifoldReport> {
  const pos = (geo.getAttribute('position') as THREE.BufferAttribute).array as Float32Array
  const idxAttr = geo.getIndex()
  const idx = idxAttr ? Uint32Array.from(idxAttr.array as ArrayLike<number>) : new Uint32Array()
  return manifoldReport(pos, idx)
}

function restoreGeometry(dst: THREE.BufferGeometry, src: THREE.BufferGeometry): void {
  dst.dispose()
  dst.setAttribute('position', (src.getAttribute('position') as THREE.BufferAttribute).clone())
  const idx = src.getIndex()
  if (idx) dst.setIndex(idx.clone())
  else dst.setIndex(null)
  const col = src.getAttribute('color') as THREE.BufferAttribute | undefined
  if (col) dst.setAttribute('color', col.clone())
  else dst.deleteAttribute('color')
  dst.computeVertexNormals()
  dst.computeBoundingBox()
  dst.computeBoundingSphere()
}

function cleanNonManifoldAndHoles(geo: THREE.BufferGeometry): void {
  for (let i = 0; i < 6; i++) {
    const dropped = dropNonManifoldFaces(geo)
    const filled = fillHoles(geo, 32).filled
    if (dropped === 0 && filled === 0) break
  }
}

function dropNonManifoldFaces(geo: THREE.BufferGeometry): number {
  const index = geo.getIndex()
  if (!index) return 0
  const idx = index.array as ArrayLike<number>
  const edgeCount = new Map<string, number>()
  const ekey = (a: number, b: number): string => (a < b ? `${a}:${b}` : `${b}:${a}`)
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2]
    edgeCount.set(ekey(a, b), (edgeCount.get(ekey(a, b)) ?? 0) + 1)
    edgeCount.set(ekey(b, c), (edgeCount.get(ekey(b, c)) ?? 0) + 1)
    edgeCount.set(ekey(c, a), (edgeCount.get(ekey(c, a)) ?? 0) + 1)
  }
  const kept: number[] = []
  let dropped = 0
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2]
    if (
      (edgeCount.get(ekey(a, b)) ?? 0) > 2 ||
      (edgeCount.get(ekey(b, c)) ?? 0) > 2 ||
      (edgeCount.get(ekey(c, a)) ?? 0) > 2
    ) {
      dropped++
      continue
    }
    kept.push(a, b, c)
  }
  if (dropped === 0) return 0
  geo.setIndex(new THREE.Uint32BufferAttribute(kept, 1))
  geo.computeVertexNormals()
  pushRefineTrace(geo, 'drop-non-manifold-faces', { dropped })
  return dropped
}
