// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/**
 * Union LOCAL de Trabajo esculpido con Original (T-M1, 2026-10-01).
 *
 * Trabajo = (Bloqueo o Trabajo esculpido) U Original. La union completa de Manifold sobre el caso real
 * (212 mil + 344 mil triangulos) tarda ~9.4 s porque las dos superficies COINCIDEN en casi toda la arcada
 * (el Bloqueo se reproyecta sobre Original salvo en los socavados): es el peor caso de la perturbacion simbolica.
 *
 * Pero la union solo cambia algo donde Original asoma por fuera de la malla esculpida:
 *   - donde el pincel movio vertices (se pudo meter por debajo de Original), y
 *   - donde la malla de origen ya no cubria a Original por unas micras (cumbres que un Bloqueo grueso redondea).
 * En el resto de la arcada el resultado es la malla esculpida tal cual (no se suelda por posicion).
 *
 *   1. Se marcan las celdas (rejilla de `cellMm`) con vertices movidos (posicion vieja y nueva) o con vertices de
 *      Original que asoman, y se dilatan una celda: la region R es una union de cajas con holgura >= una celda.
 *   2. pieza = Original  interseccion  R   (solido cerrado; sus paredes de caja quedan DENTRO del esculpido).
 *   3. resultado = esculpido  U  pieza     (Manifold, por indice; las paredes de caja desaparecen dentro del esculpido).
 *
 * Si la region cubre casi todo, o hay demasiadas cajas, o Manifold rechaza algo, se cae a la union completa
 * (el comportamiento anterior): nunca es peor que antes. El remallado posterior (`contain`) sigue siendo la red.
 */
import { pointsOutsideSurface } from './remallado'
import { getManifold, unionIndexed, toManifold, fromManifoldIndexed, type SimpleMesh } from '../../../core/src/geometry/manifold'

export type MeshData = { positions: Float32Array; indices: Uint32Array }

export type LocalUnionMetrics = {
  booleanToleranceMm?: number
  mode: 'local' | 'full' | 'none'
  reason: string
  movedVertices: number
  /** Vertices de Original que asoman por fuera del esculpido por mas de `pokeToleranceMm`. */
  pokingVertices: number
  maxPokeMm: number
  cells: number
  boxes: number
  /** Fraccion de las celdas de la caja de Original que cubre la region (0..1). */
  coverage: number
  pieceTriangles: number
  trianglesOut: number
  timingsMs: Record<string, number>
}

export type LocalUnionOptions = {
  /** Tolerancia de los operandos booleanos en mm; omitida conserva la del kernel. */
  booleanToleranceMm?: number
  /** Lado de celda en mm. */
  cellMm?: number
  /** Distancia (mm) a partir de la cual un vertice cuenta como movido. */
  movedToleranceMm?: number
  /** Un vertice de Original asoma si queda fuera del esculpido por mas de esto (mm). */
  pokeToleranceMm?: number | null
  /** Los vertices de Original mas lejos que esto del esculpido no se clasifican (se tienen por dentro). */
  pokeSearchMm?: number
  /** Si la region cubre mas que esto (0..1), se usa la union completa. */
  maxCoverage?: number
  /** Tope de cajas antes de caer a la union completa. */
  maxBoxes?: number
}

const DEFAULT_CELL_MM = 1
/** Celdas de holgura alrededor de lo movido (2 mm) y de un vertice de Original que asoma (1 mm). */
const MOVED_DILATE_CELLS = 2
const POKE_DILATE_CELLS = 1
const DEFAULT_MOVED_TOL_MM = 1e-5
const DEFAULT_POKE_TOL_MM: number | null = null
const DEFAULT_POKE_SEARCH_MM = 0.4
const DEFAULT_MAX_COVERAGE = 0.6
const DEFAULT_MAX_BOXES = 3000

type Cell = [number, number, number]

/** Marca la celda de (x, y, z) y las que estan a <= `dilate` celdas. Clave entera exacta (< 2^53) mientras |i| < 1024 celdas. */
function markCell(cells: Map<number, Cell>, cellMm: number, x: number, y: number, z: number, dilate: number): void {
  const ix = Math.floor(x / cellMm)
  const iy = Math.floor(y / cellMm)
  const iz = Math.floor(z / cellMm)
  for (let dx = -dilate; dx <= dilate; dx++) {
    for (let dy = -dilate; dy <= dilate; dy++) {
      for (let dz = -dilate; dz <= dilate; dz++) {
        const key = ((ix + dx + 1024) * 2048 + (iy + dy + 1024)) * 2048 + (iz + dz + 1024)
        if (!cells.has(key)) cells.set(key, [ix + dx, iy + dy, iz + dz])
      }
    }
  }
}

function boundsCells(positions: Float32Array, cellMm: number): number {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let i = 0; i + 2 < positions.length; i += 3) {
    if (positions[i] < minX) minX = positions[i]
    if (positions[i] > maxX) maxX = positions[i]
    if (positions[i + 1] < minY) minY = positions[i + 1]
    if (positions[i + 1] > maxY) maxY = positions[i + 1]
    if (positions[i + 2] < minZ) minZ = positions[i + 2]
    if (positions[i + 2] > maxZ) maxZ = positions[i + 2]
  }
  if (!Number.isFinite(minX)) return 1
  return Math.max(1, Math.ceil((maxX - minX) / cellMm) + 1) * Math.max(1, Math.ceil((maxY - minY) / cellMm) + 1) * Math.max(1, Math.ceil((maxZ - minZ) / cellMm) + 1)
}

/** Corridas de celdas consecutivas en x por cada (y, z): menos cajas, mismas celdas. */
function runsAlongX(cells: Map<number, Cell>): Array<[number, number, number, number]> {
  const rows = new Map<string, number[]>()
  for (const [ix, iy, iz] of cells.values()) {
    const key = `${iy},${iz}`
    const row = rows.get(key)
    if (row) row.push(ix)
    else rows.set(key, [ix])
  }
  const runs: Array<[number, number, number, number]> = []
  for (const [key, xs] of rows) {
    xs.sort((a, b) => a - b)
    const [iy, iz] = key.split(',').map(Number)
    let start = xs[0]
    let prev = xs[0]
    for (let i = 1; i < xs.length; i++) {
      if (xs[i] === prev + 1) {
        prev = xs[i]
        continue
      }
      runs.push([start, prev, iy, iz])
      start = prev = xs[i]
    }
    runs.push([start, prev, iy, iz])
  }
  return runs
}

type LocalResult = { mesh: MeshData; metrics: LocalUnionMetrics }

/** Variante opt-in; mantiene la tolerancia también al salir de la región local. */
async function fullUnionWithTolerance(a: MeshData, b: MeshData, tolerance: number): Promise<{ mesh: MeshData }> {
  const wasm = await getManifold()
  const handles: Array<{ delete(): void }> = []
  const keep = <T extends { delete(): void }>(value: T): T => { handles.push(value); return value }
  try {
    const ma = keep(keep(toManifold(wasm, a)).setTolerance(tolerance))
    const mb = keep(keep(toManifold(wasm, b)).setTolerance(tolerance))
    const united = keep(wasm.Manifold.union([ma, mb]))
    const status = String(united.status())
    if (status !== 'NoError' || united.isEmpty() || united.numTri() === 0) {
      throw new Error(`Manifold.union no produjo un solido (status=${status}).`)
    }
    const simplified = keep(united.simplify())
    if (String(simplified.status()) !== 'NoError' || simplified.isEmpty() || simplified.numTri() === 0) {
      throw new Error('Manifold.union+simplify dejo un solido invalido o vacio.')
    }
    return { mesh: fromManifoldIndexed(simplified) }
  } finally {
    for (let i = handles.length - 1; i >= 0; i--) handles[i].delete()
  }
}

/**
 * `edited` y `source` comparten indices (el esculpido solo mueve vertices); ambos y `original` deben estar
 * cerrados y orientados hacia afuera. Devuelve edited U Original, indexado (sin soldar por posicion).
 * Si nada se movio y Original no asoma, devuelve `edited` sin unir (`mode: 'none'`).
 */
export async function unionEditedWithOriginal(
  edited: MeshData,
  source: MeshData,
  original: MeshData,
  options: LocalUnionOptions = {},
): Promise<LocalResult> {
  const cellMm = options.cellMm ?? DEFAULT_CELL_MM
  const tol = options.movedToleranceMm ?? DEFAULT_MOVED_TOL_MM
  const pokeTol = options.pokeToleranceMm === undefined ? DEFAULT_POKE_TOL_MM : options.pokeToleranceMm
  const pokeSearch = options.pokeSearchMm ?? DEFAULT_POKE_SEARCH_MM
  const maxCoverage = options.maxCoverage ?? DEFAULT_MAX_COVERAGE
  const maxBoxes = options.maxBoxes ?? DEFAULT_MAX_BOXES
  const booleanTolerance = options.booleanToleranceMm
  if (booleanTolerance !== undefined && (!Number.isFinite(booleanTolerance) || booleanTolerance <= 0)) {
    throw new Error('La tolerancia booleana debe ser positiva y finita.')
  }
  const movedDilate = Math.max(1, Math.round((MOVED_DILATE_CELLS * DEFAULT_CELL_MM) / cellMm))
  const pokeDilate = Math.max(1, Math.round((POKE_DILATE_CELLS * DEFAULT_CELL_MM) / cellMm))
  const timingsMs: Record<string, number> = {}
  let lap = performance.now()
  const mark = (label: string): void => {
    const now = performance.now()
    timingsMs[label] = Math.round(now - lap)
    lap = now
  }
  const metrics: LocalUnionMetrics = {
    booleanToleranceMm: booleanTolerance,
    mode: 'local',
    reason: '',
    movedVertices: 0,
    pokingVertices: 0,
    maxPokeMm: 0,
    cells: 0,
    boxes: 0,
    coverage: 0,
    pieceTriangles: 0,
    trianglesOut: 0,
    timingsMs,
  }
  const fullUnion = async (reason: string): Promise<LocalResult> => {
    const united = booleanTolerance === undefined
      ? await unionIndexed([edited as SimpleMesh, original as SimpleMesh])
      : await fullUnionWithTolerance(edited, original, booleanTolerance)
    mark('unionCompleta')
    metrics.mode = 'full'
    metrics.reason = reason
    metrics.trianglesOut = united.mesh.indices.length / 3
    return { mesh: united.mesh, metrics }
  }
  const noUnion = (reason: string): LocalResult => {
    metrics.mode = 'none'
    metrics.reason = reason
    metrics.trianglesOut = edited.indices.length / 3
    return { mesh: edited, metrics }
  }

  if (source.positions.length !== edited.positions.length) return fullUnion('el esculpido no comparte vertices con su origen')

  // 1) celdas: vertices movidos (posicion vieja y nueva) y vertices de Original que asoman
  const cells = new Map<number, Cell>()
  const e = edited.positions
  const s = source.positions
  let moved = 0
  for (let v = 0; v < e.length / 3; v++) {
    if (Math.hypot(e[v * 3] - s[v * 3], e[v * 3 + 1] - s[v * 3 + 1], e[v * 3 + 2] - s[v * 3 + 2]) <= tol) continue
    moved++
    markCell(cells, cellMm, e[v * 3], e[v * 3 + 1], e[v * 3 + 2], movedDilate)
    markCell(cells, cellMm, s[v * 3], s[v * 3 + 1], s[v * 3 + 2], movedDilate)
  }
  metrics.movedVertices = moved
  mark('celdasMovidos')
  if (pokeTol !== null) {
    const poking = pointsOutsideSurface(edited, original.positions, pokeTol, pokeSearch)
    metrics.pokingVertices = poking.outside.length
    metrics.maxPokeMm = poking.maxOutsideMm
    for (const v of poking.outside) markCell(cells, cellMm, original.positions[v * 3], original.positions[v * 3 + 1], original.positions[v * 3 + 2], pokeDilate)
  }
  mark('originalAsoma')
  metrics.cells = cells.size
  if (cells.size === 0) return noUnion('ningun vertice movido y Original no asoma')

  const coverage = Math.min(1, cells.size / boundsCells(original.positions, cellMm))
  metrics.coverage = coverage
  const runs = runsAlongX(cells)
  metrics.boxes = runs.length
  if (coverage > maxCoverage) return fullUnion(`la region cubre ${(coverage * 100).toFixed(0)} % de Original`)
  if (runs.length > maxBoxes) return fullUnion(`demasiadas cajas (${runs.length})`)

  const local = await localUnion()
  if (typeof local === 'string') return fullUnion(local)
  return local

  async function localUnion(): Promise<LocalResult | string> {
    const wasm = await getManifold()
    const handles: Array<{ delete(): void }> = []
    const keep = <T extends { delete(): void }>(h: T): T => {
      handles.push(h)
      return h
    }
    try {
      const boxes = runs.map(([a, b, iy, iz]) => keep(wasm.Manifold.cube([(b - a + 1) * cellMm, cellMm, cellMm], false).translate([a * cellMm, iy * cellMm, iz * cellMm])))
      const region = keep(wasm.Manifold.union(boxes))
      mark('region')
      const rawOriginal = keep(toManifold(wasm, original as SimpleMesh))
      const mOriginal = booleanTolerance === undefined ? rawOriginal : keep(rawOriginal.setTolerance(booleanTolerance))
      mark('ofMeshOriginal')
      const piece = keep(mOriginal.intersect(region))
      metrics.pieceTriangles = piece.numTri()
      mark('originalEnRegion')
      if (piece.isEmpty() || piece.numTri() === 0) return noUnion('Original no toca la region')
      const rawEdited = keep(toManifold(wasm, edited as SimpleMesh))
      const mEdited = booleanTolerance === undefined ? rawEdited : keep(rawEdited.setTolerance(booleanTolerance))
      mark('ofMeshEsculpido')
      const united = keep(wasm.Manifold.union([mEdited, piece]))
      const status = String(united.status())
      if (status !== 'NoError' || united.isEmpty() || united.numTri() === 0) return `la union local no dio un solido (status=${status})`
      mark('union')
      const simplified = keep(united.simplify())
      mark('simplify')
      const mesh = fromManifoldIndexed(simplified)
      mark('malla')
      metrics.reason = 'region local'
      metrics.trianglesOut = mesh.indices.length / 3
      return { mesh, metrics }
    } finally {
      for (const h of handles) h.delete()
    }
  }
}
