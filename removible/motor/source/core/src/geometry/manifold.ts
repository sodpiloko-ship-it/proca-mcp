// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Wrapper LAZY de manifold-3d (WASM oficial de Manifold, v3.5.x) — booleano
// GARANTIZADO-2-variedad para el export final watertight y la self-union de N piezas
// (cierre del residuo global de auto-intersección del swept-bar PPR; decisión del proyecto
// ya ratificada). three-bvh-csg sigue para lo INTERACTIVO; manifold-3d es el sello final.
//
// Por qué LAZY + DYNAMIC IMPORT: manifold-3d es Emscripten/WASM con init ASÍNCRONO. Con
// `await import('manifold-3d')` DENTRO del wrapper, la glue JS se carga en RUNTIME al primer uso;
// nada se bundlea estáticamente y `npm run verify` (typecheck + vitest + 5 builds) queda verde sin
// tocar la config de Vite.
//
// Por qué el WASM va EMBEBIDO (fix del .exe 2026-07-05): la glue Emscripten resuelve su .wasm con un
// fetch/XHR de `new URL('manifold-*.wasm', import.meta.url)`. En el .exe empaquetado la ventana carga
// por file:// (loadFile) dentro de app.asar y NO hay protocolo custom, así que ese fetch — sobre todo
// desde el WORKER del commit — devolvía el index.html ('<!doctype', magic 3c 21 64 6f) en vez del
// binario => WebAssembly CompileError => el sello CSG por Manifold NUNCA instanciaba => el panal y el
// drenaje jamás se commiteaban (aunque el preview con three-bvh-csg sí se veía). La cura: embeber los
// bytes del .wasm (manifoldWasm.generated.ts, base64) y pasarlos como Module({ wasmBinary }); la glue
// los usa DIRECTO y SALTA todo el fetch. Robusto a CUALQUIER empaquetado (build + asar pack), sin
// depender de electron-builder, sin protocolo custom, y sin romper DEV ni node/vitest.
//
// El init es SINGLETON: una sola promesa cacheada, `wasm.setup()` se llama una vez.

import type { ManifoldToplevel, Mesh } from 'manifold-3d'
import { MANIFOLD_WASM_BASE64 } from './manifoldWasm.generated'

/**
 * Decodifica el WASM embebido (base64 → bytes) UNA vez y lo cachea. Sirve en los tres entornos donde
 * corre este módulo: worker/renderer del editor (usa `atob` del scope global) y node/vitest (usa
 * `Buffer`). Se difiere al primer uso (dentro de `getManifold`) para no pagar el decode si nadie llama
 * a Manifold en la sesión.
 */
let wasmBytes: Uint8Array | null = null
function manifoldWasmBinary(): Uint8Array {
  if (wasmBytes) return wasmBytes
  const b64 = MANIFOLD_WASM_BASE64
  // node/vitest: Buffer es exacto y rápido. Worker/renderer del navegador: atob + copia a Uint8Array.
  const B = (globalThis as { Buffer?: { from(s: string, enc: string): Uint8Array } }).Buffer
  if (B) {
    wasmBytes = new Uint8Array(B.from(b64, 'base64'))
  } else {
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    wasmBytes = bytes
  }
  return wasmBytes
}

/** Nuestra representación de malla: posiciones xyz planas + índices de triángulo. */
export interface SimpleMesh {
  positions: Float32Array
  indices: Uint32Array
}

export type BooleanOp = 'union' | 'subtract' | 'intersect'

/**
 * Malla saneada por el self-union MÁS el veredicto de Manifold sobre el sólido. `solidValid` es
 * la GARANTÍA dura de manifold-3d: `status === 'NoError'` y `genus` finito ≥ 0. El gate del heal
 * acepta apoyándose en ESTO + el detector de auto-intersección, sin depender de un conteo de
 * no-variedad sensible a épsilon (la malla ya viene 2-variedad por índice desde `fromManifold`).
 */
export interface HealedMesh extends SimpleMesh {
  solidValid: boolean
  status: string
  genus: number
}

// Singleton: una sola inicialización del módulo WASM para todo el proceso.
let toplevelPromise: Promise<ManifoldToplevel> | null = null

/**
 * Devuelve (inicializando UNA vez) el toplevel de manifold-3d ya listo (`setup()` aplicado).
 * Usa DYNAMIC IMPORT para que el WASM NO se bundlee estáticamente en los builds de Vite/Electron:
 * se resuelve en el primer uso en runtime. Si el entorno no puede cargar el WASM, la promesa
 * RECHAZA (no devuelve un stub): los callers/tests fallan ruidosamente, no en silencio.
 */
export async function getManifold(): Promise<ManifoldToplevel> {
  if (!toplevelPromise) {
    const attempt = (async () => {
      // Import dinámico: difiere la carga del módulo al runtime del primer uso.
      const mod = await import('manifold-3d')
      // El .d.ts de manifold-3d declara Module(config?: {locateFile}) — un subconjunto INCOMPLETO de
      // las opciones que la glue Emscripten acepta de verdad (wasmBinary entre ellas). Se ensancha el
      // tipo del ctor a la opción real que pasamos; el runtime la consume tal cual.
      const Module = mod.default as unknown as (config?: { wasmBinary?: Uint8Array }) => Promise<ManifoldToplevel>
      // wasmBinary EMBEBIDO: la glue Emscripten usa estos bytes DIRECTO y SALTA el fetch/XHR de la
      // .wasm (readAsync/findWasmBinary). En el .exe empaquetado ese fetch pedía un file:// dentro del
      // app.asar y el worker recibía el index.html ('<!doctype', magic 3c 21 64 6f) en vez del binario,
      // reventando con WebAssembly CompileError y tumbando TODO el sello CSG del panal/drenaje. Pasando
      // los bytes no hay red que devuelva HTML: instancia siempre (dev, empaquetado, node/vitest).
      const wasm = await Module({ wasmBinary: manifoldWasmBinary() })
      // Obligatorio antes de usar Manifold/Mesh/CrossSection (inicializa las clases WASM).
      wasm.setup()
      return wasm
    })()
    // RESET EN RECHAZO: si `Module()` (o setup) RECHAZA, NO dejes la promesa rechazada cacheada — de lo
    // contrario `toplevelPromise` queda ENVENENADO para TODA la sesión y cada uso posterior de Manifold
    // (panal/drenaje/texto/heal) falla con el mismo error viejo aunque el fallo fuera transitorio. Al
    // limpiar el singleton, el siguiente getManifold() REINTENTA la carga desde cero.
    attempt.catch(() => {
      if (toplevelPromise === attempt) toplevelPromise = null
    })
    toplevelPromise = attempt
  }
  return toplevelPromise
}

/**
 * Convierte NUESTRA representación (positions/indices) a un `Mesh` de manifold-3d y lo sella como
 * `Manifold` 2-variedad. `mesh.merge()` suelda vértices coincidentes en bordes abiertos (nuestras
 * mallas traen COSTURAS de índice: el mismo punto físico con distinto id), condición para que
 * `Manifold.ofMesh` no lance "NotManifold". `ofMesh` LANZA si el resultado no es un 2-manifold
 * orientado: es la garantía dura que queremos en la entrada.
 */
export function toManifold(wasm: ManifoldToplevel, mesh: SimpleMesh): InstanceType<ManifoldToplevel['Manifold']> {
  const gl = new wasm.Mesh({
    numProp: 3,
    // Copias propias: el WASM toma posesión de los buffers que recibe.
    vertProperties: new Float32Array(mesh.positions),
    triVerts: new Uint32Array(mesh.indices)
  })
  // Suelda costuras de índice a lo largo de bordes abiertos para reconstruir el sólido.
  gl.merge()
  return wasm.Manifold.ofMesh(gl)
}

/**
 * Convierte un `Manifold` de manifold-3d a NUESTRA representación, devolviendo la malla INDEXADA
 * que entrega el solver y compactando solo los vértices enlazados por su merge-map. La salida de
 * `Manifold.union` es 2-variedad GARANTIZADA; volver a soldar por posición aquí puede fundir dos
 * vértices distintos que coinciden geométricamente tras un corte a ras y convertir una salida válida
 * en una malla no-variedad.
 *
 * `getMesh()` devuelve un `Mesh` con propiedades INTERCALADAS (numProp ≥ 3; las 3 primeras son la
 * posición). Si `mergeFromVert`/`mergeToVert` viene poblado, esos pares son la indicación explícita
 * del kernel para compartir índice; fuera de esa lista se conserva la indexación original.
 */
function fromManifold(manifold: InstanceType<ManifoldToplevel['Manifold']>): SimpleMesh {
  const mesh: Mesh = manifold.getMesh()
  const stride = mesh.numProp // >= 3; posición = canales [0,1,2]
  const vp = mesh.vertProperties
  const vertCount = mesh.numVert
  const rawPos = new Float32Array(vertCount * 3)
  if (stride === 3) {
    rawPos.set(vp.subarray(0, vertCount * 3))
  } else {
    for (let v = 0; v < vertCount; v++) {
      rawPos[v * 3] = vp[v * stride]
      rawPos[v * 3 + 1] = vp[v * stride + 1]
      rawPos[v * 3 + 2] = vp[v * stride + 2]
    }
  }
  // Merge-map de Manifold (from→to) cuando exista.
  const remap = new Uint32Array(vertCount)
  for (let v = 0; v < vertCount; v++) remap[v] = v
  const from = mesh.mergeFromVert
  const to = mesh.mergeToVert
  if (from && to && from.length === to.length && from.length > 0) {
    for (let i = 0; i < from.length; i++) {
      if (from[i] < vertCount && to[i] < vertCount) remap[from[i]] = to[i]
    }
  }

  const compactRemap = new Uint32Array(vertCount)
  const canon = new Map<number, number>()
  const positionsOut: number[] = []
  const resolve = (v: number): number => {
    let r = v
    while (remap[r] !== r) r = remap[r]
    return r
  }
  for (let v = 0; v < vertCount; v++) {
    const root = resolve(v)
    let id = canon.get(root)
    if (id === undefined) {
      id = canon.size
      canon.set(root, id)
      positionsOut.push(rawPos[root * 3], rawPos[root * 3 + 1], rawPos[root * 3 + 2])
    }
    compactRemap[v] = id
  }
  const triVerts = mesh.triVerts
  const indices = new Uint32Array(triVerts.length)
  for (let i = 0; i < triVerts.length; i++) indices[i] = compactRemap[triVerts[i]]
  return { positions: new Float32Array(positionsOut), indices }
}

/**
 * Conversión de un `Manifold` a malla INDEXADA sin soldar por posición.
 *
 * `fromManifold` funde vértices a 1e-7 mm. En el corte final (pieza a ras de Trabajo menos
 * cortador offset 0.03 mm) eso fusiona contactos que Manifold dejó como vértices distintos
 * en la misma xyz: 3 pares coincidentes → 3 aristas no-variedad. Aquí solo se aplica el
 * merge-map propio (`mergeFromVert`/`mergeToVert`) y se compactan ids. Dos xyz iguales
 * siguen siendo dos vértices.
 */
export function fromManifoldIndexed(manifold: InstanceType<ManifoldToplevel['Manifold']>): SimpleMesh {
  const mesh: Mesh = manifold.getMesh()
  const stride = mesh.numProp
  const vp = mesh.vertProperties
  const vertCount = mesh.numVert
  const rawPos = new Float32Array(vertCount * 3)
  if (stride === 3) {
    rawPos.set(vp.subarray(0, vertCount * 3))
  } else {
    for (let v = 0; v < vertCount; v++) {
      rawPos[v * 3] = vp[v * stride]
      rawPos[v * 3 + 1] = vp[v * stride + 1]
      rawPos[v * 3 + 2] = vp[v * stride + 2]
    }
  }
  const remap = new Uint32Array(vertCount)
  for (let v = 0; v < vertCount; v++) remap[v] = v
  const from = mesh.mergeFromVert
  const to = mesh.mergeToVert
  if (from && to && from.length === to.length && from.length > 0) {
    for (let i = 0; i < from.length; i++) {
      if (from[i] < vertCount && to[i] < vertCount) remap[from[i]] = to[i]
    }
  }
  const resolve = (v: number): number => {
    let r = v
    while (remap[r] !== r) r = remap[r]
    return r
  }
  const used = new Int32Array(vertCount).fill(-1)
  const positionsOut: number[] = []
  const compactRemap = new Uint32Array(vertCount)
  for (let v = 0; v < vertCount; v++) {
    const root = resolve(v)
    if (used[root] < 0) {
      used[root] = positionsOut.length / 3
      positionsOut.push(rawPos[root * 3], rawPos[root * 3 + 1], rawPos[root * 3 + 2])
    }
    compactRemap[v] = used[root]
  }
  const triVerts = mesh.triVerts
  const indices = new Uint32Array(triVerts.length)
  for (let i = 0; i < triVerts.length; i++) indices[i] = compactRemap[triVerts[i]]
  return { positions: new Float32Array(positionsOut), indices }
}

export type DustShell = { volume: number; triangles: number }

export type IndexedBooleanResult = {
  mesh: SimpleMesh
  status: string
  genus: number
  volume: number
  numVert: number
  numTri: number
}

export type IndexedSubtractResult = IndexedBooleanResult & {
  keptShells: number
  droppedShells: DustShell[]
}

/**
 * Self-union de N piezas a UNA sola malla 2-variedad garantizada. Cierra el residuo global de
 * auto-intersección (p.ej. el swept-bar del PPR): `Manifold.union` resuelve TODAS las
 * intersecciones de una sola vez y emite un sólido limpio y orientado.
 *
 * Lanza si: 0 piezas, o alguna pieza no es sellable como 2-variedad (`ofMesh` lanza). Es deliberado:
 * queremos fallo ruidoso, no una malla rota silenciosa.
 */
export async function unionMeshes(parts: SimpleMesh[]): Promise<SimpleMesh> {
  if (parts.length === 0) throw new Error('unionMeshes: se requiere al menos 1 pieza')
  const wasm = await getManifold()
  const manifolds: InstanceType<ManifoldToplevel['Manifold']>[] = []
  try {
    for (const part of parts) manifolds.push(toManifold(wasm, part))
    const united = wasm.Manifold.union(manifolds)
    try {
      return fromManifold(united)
    } finally {
      united.delete()
    }
  } finally {
    // Libera la memoria WASM de las piezas (no se recolecta sola).
    for (const m of manifolds) m.delete()
  }
}

/**
 * Union de N 2-variedades con conversion por indice (sin soldar por posicion).
 * `simplify` colapsa laminas con la tolerancia del solido; por omision se aplica.
 */
export async function unionIndexed(parts: SimpleMesh[], simplify = true): Promise<IndexedBooleanResult> {
  if (parts.length === 0) throw new Error('unionIndexed: se requiere al menos 1 pieza')
  const wasm = await getManifold()
  const manifolds: InstanceType<ManifoldToplevel['Manifold']>[] = []
  let united: InstanceType<ManifoldToplevel['Manifold']> | null = null
  let simplified: InstanceType<ManifoldToplevel['Manifold']> | null = null
  try {
    for (const part of parts) manifolds.push(toManifold(wasm, part))
    united = wasm.Manifold.union(manifolds)
    const status = String(united.status())
    if (status !== 'NoError' || united.isEmpty() || united.numTri() === 0) {
      throw new Error(`Manifold.union no produjo un solido (status=${status}).`)
    }
    const body = simplify ? (simplified = united.simplify()) : united
    if (body.isEmpty() || body.numTri() === 0) {
      throw new Error('Manifold.union+simplify dejo un solido vacio.')
    }
    return {
      mesh: fromManifoldIndexed(body),
      status: String(body.status()),
      genus: body.genus(),
      volume: body.volume(),
      numVert: body.numVert(),
      numTri: body.numTri(),
    }
  } finally {
    simplified?.delete()
    united?.delete()
    for (const m of manifolds) m.delete()
  }
}

/**
 * Self-union de una BARRA BARRIDA reformulada como unión de CUERPOS CONVEXOS por segmento.
 *
 * Por qué hull-por-segmento y no `unionMeshes([barra])`: la barra plegada ya es UN sólido
 * topológicamente estanco (cada arista en 2 triángulos) pero geométricamente auto-penetrante;
 * `Manifold.union` de un único sólido es idempotente (no regulariza su propia auto-intersección).
 * Tampoco sirve descomponer en prismas que comparten cara EXACTA (caras coplanares coincidentes →
 * slivers de volumen cero → estallido de género). La cura robusta es: cada segmento estación i→i+1
 * se vuelve el CONVEX HULL de sus 8 esquinas (cuerpo convexo, sin huecos internos) y se UNEN todos.
 * Donde dos tramos lejanos del óvalo se cruzan, la unión emite la frontera exterior watertight
 * (envolvente 2-variedad), cerrando el residuo GLOBAL de auto-intersección.
 *
 * @param ringCorners posiciones planas xyz de N estaciones × 4 esquinas (orden de `buildSweptBar`:
 *        estación i ocupa los índices [i*4 .. i*4+3]).
 * @param closed si la barra es un lazo cerrado (la última estación conecta con la primera).
 * @returns malla 2-variedad de la barra saneada + veredicto de Manifold (`solidValid`/`status`/
 *          `genus`), o `null` si la entrada es insuficiente / el union degenera a vacío.
 */
export async function unionSweptBarSegments(ringCorners: Float32Array, closed: boolean): Promise<HealedMesh | null> {
  const N = Math.floor(ringCorners.length / 12) // 4 esquinas × 3 coords por estación
  const segments = closed ? N : N - 1
  if (N < 2 || segments < 1) return null
  const wasm = await getManifold()
  const ManifoldClass = wasm.Manifold
  const hulls: InstanceType<ManifoldToplevel['Manifold']>[] = []
  const corner = (st: number, k: number): [number, number, number] => {
    const base = (st * 4 + k) * 3
    return [ringCorners[base], ringCorners[base + 1], ringCorners[base + 2]]
  }
  try {
    for (let i = 0; i < segments; i++) {
      const j = (i + 1) % N
      const pts: [number, number, number][] = []
      for (let k = 0; k < 4; k++) {
        pts.push(corner(i, k))
        pts.push(corner(j, k))
      }
      // Convex hull de las 8 esquinas del segmento (cuerpo convexo, sin voids).
      // `hull` puede LANZAR/degenerar si las 8 son coplanares (segmento de área nula);
      // ese segmento se omite — no aporta volumen.
      let hull: InstanceType<ManifoldToplevel['Manifold']> | null = null
      try {
        hull = ManifoldClass.hull(pts as never)
      } catch {
        hull = null
      }
      if (hull && hull.numTri() > 0 && !hull.isEmpty()) hulls.push(hull)
      else hull?.delete()
    }
    if (hulls.length === 0) return null
    const united = ManifoldClass.union(hulls)
    try {
      if (united.isEmpty() || united.numTri() === 0) return null
      const status = String(united.status())
      const genus = united.genus()
      // Veredicto duro de manifold-3d: sólido válido = sin error y género finito ≥ 0.
      const solidValid = status === 'NoError' && Number.isFinite(genus) && genus >= 0
      return { ...fromManifold(united), solidValid, status, genus }
    } finally {
      united.delete()
    }
  } finally {
    for (const h of hulls) h.delete()
  }
}

/**
 * Booleano A (op) B → UNA malla 2-variedad garantizada. union | subtract | intersect.
 * A y B deben venir en el MISMO sistema de coordenadas. Lanza si alguna entrada no es sellable
 * como 2-variedad.
 */
export async function booleanMesh(a: SimpleMesh, b: SimpleMesh, op: BooleanOp): Promise<SimpleMesh> {
  const wasm = await getManifold()
  let ma: InstanceType<ManifoldToplevel['Manifold']> | null = null
  let mb: InstanceType<ManifoldToplevel['Manifold']> | null = null
  let result: InstanceType<ManifoldToplevel['Manifold']> | null = null
  try {
    ma = toManifold(wasm, a)
    mb = toManifold(wasm, b)
    result =
      op === 'union' ? ma.add(mb) : op === 'subtract' ? ma.subtract(mb) : ma.intersect(mb)
    return fromManifold(result)
  } finally {
    result?.delete()
    ma?.delete()
    mb?.delete()
  }
}

const DUST_VOLUME_MM3 = 0.01

/**
 * Corte final: A − B conservando la 2-variedad de Manifold.
 *
 * Tras `subtract`: `simplify()` (colapsa aristas cortas / laminas con la tolerancia del solido,
 * sin borrar triangulos a mano), `decompose()` para tirar polvo bajo 0.01 mm3, y conversion
 * por indice (`fromManifoldIndexed`) sin soldadura por posicion.
 */
export async function subtractIndexed(
  a: SimpleMesh,
  b: SimpleMesh,
  dustVolumeMm3 = DUST_VOLUME_MM3,
  /** Cascaras maximas admitidas tras el corte (1 por omision; >1 cuando se permiten partes separadas). */
  maxShells = 1,
): Promise<IndexedSubtractResult> {
  const wasm = await getManifold()
  let ma: InstanceType<ManifoldToplevel['Manifold']> | null = null
  let mb: InstanceType<ManifoldToplevel['Manifold']> | null = null
  let cut: InstanceType<ManifoldToplevel['Manifold']> | null = null
  let simplified: InstanceType<ManifoldToplevel['Manifold']> | null = null
  const shells: InstanceType<ManifoldToplevel['Manifold']>[] = []
  try {
    ma = toManifold(wasm, a)
    mb = toManifold(wasm, b)
    cut = ma.subtract(mb)
    const status = String(cut.status())
    if (status !== 'NoError' || cut.isEmpty() || cut.numTri() === 0) {
      throw new Error(`Manifold.subtract no produjo un solido (status=${status}).`)
    }
    simplified = cut.simplify()
    shells.push(...simplified.decompose())
    const droppedShells: DustShell[] = []
    const kept: InstanceType<ManifoldToplevel['Manifold']>[] = []
    for (const shell of shells) {
      const volume = Math.abs(shell.volume())
      if (volume < dustVolumeMm3) droppedShells.push({ volume, triangles: shell.numTri() })
      else kept.push(shell)
    }
    if (kept.length === 0) {
      throw new Error('El corte final no dejo volumen. Revisa holgura y piezas.')
    }
    if (kept.length > Math.max(1, maxShells)) {
      throw new Error(`PPR final quedo en ${kept.length} piezas sueltas tras el corte (${droppedShells.length} cascaras de polvo descartadas).`)
    }
    if (kept.length === 1) {
      const body = kept[0]
      return {
        mesh: fromManifoldIndexed(body),
        status: String(body.status()),
        genus: body.genus(),
        volume: body.volume(),
        numVert: body.numVert(),
        numTri: body.numTri(),
        keptShells: 1,
        droppedShells,
      }
    }
    // Varias cascaras admitidas: cada una se convierte por indice y se concatenan (sin soldar entre ellas).
    const meshes = kept.map((shell) => fromManifoldIndexed(shell))
    let vertCount = 0
    let idxCount = 0
    for (const m of meshes) {
      vertCount += m.positions.length
      idxCount += m.indices.length
    }
    const positions = new Float32Array(vertCount)
    const indices = new Uint32Array(idxCount)
    let vOff = 0
    let iOff = 0
    for (const m of meshes) {
      positions.set(m.positions, vOff * 3)
      for (let i = 0; i < m.indices.length; i++) indices[iOff + i] = m.indices[i] + vOff
      vOff += m.positions.length / 3
      iOff += m.indices.length
    }
    return {
      mesh: { positions, indices },
      status: kept.every((shell) => String(shell.status()) === 'NoError') ? 'NoError' : String(kept[0].status()),
      genus: kept.reduce((sum, shell) => sum + shell.genus(), 0),
      volume: kept.reduce((sum, shell) => sum + shell.volume(), 0),
      numVert: kept.reduce((sum, shell) => sum + shell.numVert(), 0),
      numTri: kept.reduce((sum, shell) => sum + shell.numTri(), 0),
      keptShells: kept.length,
      droppedShells,
    }
  } finally {
    for (const shell of shells) shell.delete()
    simplified?.delete()
    cut?.delete()
    ma?.delete()
    mb?.delete()
  }
}
