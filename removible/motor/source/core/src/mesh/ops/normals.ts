// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import { GeneralizedWindingNumber } from '../../geometry/gwn'

/** Invierte el sentido de TODAS las caras (winding) y recalcula normales. */
export function flipNormals(geo: THREE.BufferGeometry): void {
  reverseWinding(geo)
  geo.computeVertexNormals()
}

export interface RepairResult {
  /** Caras cuyo winding se corrigió para hacerlas consistentes con sus vecinas. */
  flippedFaces: number
  /** true si además se invirtió toda la malla (volumen negativo en malla cerrada). */
  globallyFlipped: boolean
  /**
   * Aristas cuya restricción de orientación quedó SIN satisfacer tras el BFS: la cara vecina ya
   * estaba visitada con un flip que contradice el exigido por esta arista. Pasa en aristas
   * no-manifold (3+ caras) y en superficies NO orientables (Möbius); 0 en mallas manifold sanas.
   * Diagnóstico aditivo: el reparado se comporta igual que antes.
   */
  conflictEdges: number
}

/**
 * Filtra el campo de normales de vertice por vecindad topologica. Se usa para
 * offsets de cascaron: las normales crudas de escaneo pueden venir ruidosas y
 * producir interiores abultados o picos aunque el winding ya este reparado.
 */
export function smoothVertexNormals(geo: THREE.BufferGeometry, passes = 6): Float32Array {
  const pos = geo.getAttribute('position')
  const V = pos.count
  if (!geo.getAttribute('normal')) geo.computeVertexNormals()
  const src = geo.getAttribute('normal').array as Float32Array
  if (V === 0) return new Float32Array()

  const index = geo.getIndex()
  if (!index || passes <= 0) return new Float32Array(src)

  const idx = index.array as Uint32Array | Uint16Array
  const adj: number[][] = Array.from({ length: V }, () => [])
  const link = (a: number, b: number): void => { if (a !== b) adj[a].push(b) }
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2]
    link(a, b); link(a, c)
    link(b, a); link(b, c)
    link(c, a); link(c, b)
  }

  let cur = new Float32Array(src)
  let next = new Float32Array(src.length)
  const ownWeight = 2
  for (let p = 0; p < passes; p++) {
    for (let i = 0; i < V; i++) {
      let x = cur[i * 3] * ownWeight
      let y = cur[i * 3 + 1] * ownWeight
      let z = cur[i * 3 + 2] * ownWeight
      let w = ownWeight
      for (const j of adj[i]) {
        x += cur[j * 3]
        y += cur[j * 3 + 1]
        z += cur[j * 3 + 2]
        w++
      }
      x /= w; y /= w; z /= w
      const len = Math.hypot(x, y, z)
      if (len > 1e-12) {
        next[i * 3] = x / len
        next[i * 3 + 1] = y / len
        next[i * 3 + 2] = z / len
      } else {
        next[i * 3] = cur[i * 3]
        next[i * 3 + 1] = cur[i * 3 + 1]
        next[i * 3 + 2] = cur[i * 3 + 2]
      }
    }
    const tmp = cur
    cur = next
    next = tmp
  }
  return cur
}

/**
 * Repara normales por propagación (flood-fill de consistencia):
 * recorre la malla cara a cara a través de las aristas compartidas y voltea
 * las caras cuyo winding contradice al de sus vecinas. Funciona también en
 * mallas ABIERTAS (escaneos), donde el criterio de volumen no es fiable.
 *
 * Por cada componente conexa se elige la orientación que cambie MENOS caras.
 * Si la malla es cerrada (sin aristas de borde), además se corrige la
 * orientación global con el signo del volumen.
 */
export function repairNormals(
  geo: THREE.BufferGeometry,
  opts: { globalVolumeFlip?: boolean } = {}
): RepairResult {
  const index = geo.getIndex()
  if (!index) {
    geo.computeVertexNormals()
    return { flippedFaces: 0, globallyFlipped: false, conflictEdges: 0 }
  }
  const idx = index.array as Uint32Array | Uint16Array
  const triCount = idx.length / 3
  const V = geo.getAttribute('position').count

  // Mapa de aristas no dirigidas -> caras que las usan, con la dirección
  // en que cada cara la recorre (+1 si va de menor a mayor índice).
  interface EdgeRef {
    tri: number
    dir: 1 | -1
  }
  const ekey = (a: number, b: number): number => (a < b ? a * V + b : b * V + a)
  const edges = new Map<number, EdgeRef[]>()
  for (let t = 0; t < triCount; t++) {
    const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2]
    const es: [number, number][] = [[a, b], [b, c], [c, a]]
    for (const [u, v] of es) {
      const k = ekey(u, v)
      let arr = edges.get(k)
      if (!arr) edges.set(k, (arr = []))
      arr.push({ tri: t, dir: u < v ? 1 : -1 })
    }
  }

  // BFS: dos caras vecinas son consistentes si recorren la arista común
  // en sentidos opuestos. flipped[t] marca las caras a voltear.
  const flipped = new Uint8Array(triCount)
  const visited = new Uint8Array(triCount)
  let totalFlipped = 0
  const queue: number[] = []
  // Aristas contradictorias: el vecino ya visitado exigiría un flip distinto al que tiene.
  // Set por clave de arista para no contar dos veces la misma (se revisa desde ambos lados).
  const conflictKeys = new Set<number>()

  for (let seed = 0; seed < triCount; seed++) {
    if (visited[seed]) continue
    visited[seed] = 1
    queue.length = 0
    queue.push(seed)
    const comp: number[] = [seed]

    while (queue.length) {
      const t = queue.pop()!
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2]
      const ft = flipped[t] ? -1 : 1
      const es: [number, number][] = [[a, b], [b, c], [c, a]]
      for (const [u, v] of es) {
        const dirT = (u < v ? 1 : -1) * ft
        for (const ref of edges.get(ekey(u, v))!) {
          if (ref.tri === t) continue
          // El vecino debe recorrer la arista al revés: si la recorre igual,
          // hay que voltearlo.
          const wantFlip = ref.dir === dirT ? 1 : 0
          if (visited[ref.tri]) {
            // Ya visitado con el flip contrario al que exige esta arista: restricción
            // insatisfacible (arista no-manifold o superficie no orientable). Se cuenta.
            if (flipped[ref.tri] !== wantFlip) conflictKeys.add(ekey(u, v))
            continue
          }
          flipped[ref.tri] = wantFlip
          visited[ref.tri] = 1
          comp.push(ref.tri)
          queue.push(ref.tri)
        }
      }
    }

    // Conserva la orientación mayoritaria del componente (mínimo cambio).
    let f = 0
    for (const t of comp) if (flipped[t]) f++
    if (f * 2 > comp.length) {
      for (const t of comp) flipped[t] ^= 1
      f = comp.length - f
    }
    totalFlipped += f
  }

  if (totalFlipped > 0) {
    for (let t = 0; t < triCount; t++) {
      if (!flipped[t]) continue
      const tmp = idx[t * 3 + 1]
      idx[t * 3 + 1] = idx[t * 3 + 2]
      idx[t * 3 + 2] = tmp
    }
    index.needsUpdate = true
  }

  // Orientación global: solo es fiable si la malla es cerrada.
  let watertight = true
  for (const arr of edges.values()) {
    if (arr.length !== 2) {
      watertight = false
      break
    }
  }
  geo.computeVertexNormals()
  let globallyFlipped = false
  // El flip global por signo de volumen SOLO es válido en sólidos cerrados de verdad. El corte de un
  // escaneo (superficie abierta, o cerrada artificialmente por fillHoles) da un volumen sin sentido →
  // se desactiva con globalVolumeFlip:false para no invertir el escaneo entero. Default: activo (resto).
  if (opts.globalVolumeFlip !== false && watertight && signedVolume(geo) < 0) {
    reverseWinding(geo)
    geo.computeVertexNormals()
    globallyFlipped = true
  }

  return { flippedFaces: totalFlipped, globallyFlipped, conflictEdges: conflictKeys.size }
}

/**
 * Orienta el cascaron del MODELO HUECO away-from-material. La malla de salida es ABIERTA y
 * FRAGMENTADA: el cascaron INTERNO (superficie de marching cubes) cuelga como superficie propia y
 * repairNormals no sabe hacia donde es "afuera" de el (componente abierta, sin volumen fiable) ⇒ lo
 * deja apuntando AL material. Esta funcion lo corrige en DOS etapas:
 *
 *  1) COARSE por campo: para cada cara del rango [faceStart,faceEnd) (el cascaron interno) se vota
 *     contra `materialField`, un campo ESCALAR del carve que CRECE hacia la cavidad/aire y DECRECE
 *     dentro de la pared. Una cara bien orientada tiene el campo MAYOR adelante (centroide+eps*n)
 *     que atras; si no, se voltea. Se usa consenso multiescala de la probe (varias distancias) para
 *     no quedar atrapado en la banda del isovalor en cavidades finas. Las pocas caras sin senal de
 *     campo (tangentes/borde) heredan el sentido mayoritario de su componente SOLDADA y consistente.
 *  2) FINO por winding-number (refineFacesByWinding): donde el snap movio vertices o la
 *     envoltura decimada se separo del escaneo, el campo se equivoca en ~1% de las caras; ese residuo
 *     se corrige contra el GWN de la PROPIA malla (la normal correcta apunta hacia |winding| menor).
 *
 * No depende de watertight ni del signo de volumen. Lleva la fraccion de caras invertidas del hueco
 * de >75% (repairNormals solo) a ~1-2% en escaneos reales.
 */
// Cap del ajuste fino GWN: por encima de tantas caras de cascaron interno el costo del refinamiento
// (O(caras) consultas al BVH) excede el presupuesto de tiempo de cascarones muy densos. Por encima
// del cap se confia solo en la orientacion por campo (correcta; residuo GWN ~2-3% por artefacto del
// hueco abierto delgado). Por debajo (caso comun: corona/cuadrante) el refinamiento deja <1%.
const MAX_REFINE_FACES = 35_000

export function orientAwayFromMaterial(
  geo: THREE.BufferGeometry,
  materialField: (x: number, y: number, z: number) => number,
  eps = 0.1,
  faceStart = 0,
  faceEnd = -1
): { decidedFaces: number; ambiguousFaces: number; flippedFaces: number } {
  const index = geo.getIndex()
  if (!index) {
    geo.computeVertexNormals()
    return { decidedFaces: 0, ambiguousFaces: 0, flippedFaces: 0 }
  }
  const idx = index.array as Uint32Array | Uint16Array
  const triCount = idx.length / 3
  const tEnd = faceEnd < 0 ? triCount : Math.min(faceEnd, triCount)
  const tStart = Math.max(0, faceStart)
  const pos = geo.getAttribute('position').array as Float32Array

  // eps multiescala: la cavidad fina y el snap meten la cara dentro de la banda del isovalor,
  // donde una sola probe de 0.1mm no separa cavidad de pared. Probamos a distancias crecientes
  // y nos quedamos con la primera que da una diferencia de campo significativa.
  const probes = [eps, eps * 2, eps * 4, eps * 8]

  // Voto firmado por cara (campo escalar) PONDERADO POR AREA: con la normal ACTUAL, el signo dice
  // si el campo crece adelante (+, bien orientada) o atras (−, invertida). Promediamos el signo
  // sobre VARIAS escalas de probe (consenso multiescala) para ser robustos al ruido del campo en
  // zonas finas/curvas; la magnitud (area) pesa el voto en el agregado por componente.
  const awayVote = (t: number): { sign: number; conf: number; area: number } => {
    const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2]
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2]
    const bx = pos[b * 3], by = pos[b * 3 + 1], bz = pos[b * 3 + 2]
    const cx = pos[c * 3], cy = pos[c * 3 + 1], cz = pos[c * 3 + 2]
    let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay)
    let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az)
    let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    const len = Math.hypot(nx, ny, nz)
    if (len < 1e-12) return { sign: 0, conf: 0, area: 0 }
    const area = 0.5 * len
    nx /= len; ny /= len; nz /= len
    const mx = (ax + bx + cx) / 3, my = (ay + by + cy) / 3, mz = (az + bz + cz) / 3
    // consenso multiescala firmado: cada escala vota +1/−1; |acc| = confianza (cuantas escalas
    // coinciden), sign = direccion. Caras casi tangentes al gradiente dan |acc| bajo ⇒ poco peso.
    let acc = 0
    for (const d of probes) {
      const front = materialField(mx + nx * d, my + ny * d, mz + nz * d)
      const back = materialField(mx - nx * d, my - ny * d, mz - nz * d)
      if (!Number.isFinite(front) || !Number.isFinite(back)) continue
      const diff = front - back
      if (Math.abs(diff) > 1e-3) acc += diff > 0 ? 1 : -1
    }
    if (acc === 0) return { sign: 0, conf: 0, area }
    return { sign: acc > 0 ? 1 : -1, conf: Math.abs(acc), area }
  }

  const nLocal = tEnd - tStart
  if (nLocal <= 0) { geo.computeVertexNormals(); return { decidedFaces: 0, ambiguousFaces: 0, flippedFaces: 0 } }

  // SOLDADURA del tramo [tStart,tEnd) por posicion cuantizada (~1µm): la malla de salida no esta
  // indexada por posicion (la superficie de marching cubes llega con vertices duplicados ⇒ winding
  // localmente aleatorio entre triangulos vecinos). Sobre los vertices SOLDADOS recuperamos la
  // topologia real para (a) hacer cada componente CONSISTENTE por BFS de aristas, y (b) decidir su
  // sentido global por voto de campo. Asi un voto por-componente promedia el ruido por-cara.
  const QUANT = 1e3
  const wkey = new Map<string, number>()
  const wid = (v: number): number => {
    const k = `${Math.round(pos[v * 3] * QUANT)},${Math.round(pos[v * 3 + 1] * QUANT)},${Math.round(pos[v * 3 + 2] * QUANT)}`
    let id = wkey.get(k)
    if (id === undefined) { id = wkey.size; wkey.set(k, id) }
    return id
  }
  // vertices soldados por cara local: w0,w1,w2 conservan el ORDEN del triangulo (para la direccion).
  const w0 = new Int32Array(nLocal), w1 = new Int32Array(nLocal), w2 = new Int32Array(nLocal)
  for (let t = tStart; t < tEnd; t++) {
    const l = t - tStart
    w0[l] = wid(idx[t * 3]); w1[l] = wid(idx[t * 3 + 1]); w2[l] = wid(idx[t * 3 + 2])
  }
  const nW = wkey.size

  // Mapa de aristas soldadas no dirigidas → caras locales que las usan (con su direccion).
  const ekey = (a: number, b: number): number => (a < b ? a * nW + b : b * nW + a)
  const edges = new Map<number, Array<{ l: number; dir: 1 | -1 }>>()
  const addEdge = (a: number, b: number, l: number): void => {
    const k = ekey(a, b)
    let arr = edges.get(k)
    if (!arr) edges.set(k, (arr = []))
    arr.push({ l, dir: a < b ? 1 : -1 })
  }
  for (let l = 0; l < nLocal; l++) { addEdge(w0[l], w1[l], l); addEdge(w1[l], w2[l], l); addEdge(w2[l], w0[l], l) }

  // BFS por componente: relFlip[l] = 1 si la cara l hay que voltearla para que el componente quede
  // INTERNAMENTE consistente; comp[l] = id del componente. Dos caras vecinas son consistentes si
  // recorren la arista comun en sentidos OPUESTOS.
  const relFlip = new Uint8Array(nLocal)
  const comp = new Int32Array(nLocal).fill(-1)
  const stack: number[] = []
  let nComp = 0
  for (let seed = 0; seed < nLocal; seed++) {
    if (comp[seed] !== -1) continue
    const cid = nComp++
    comp[seed] = cid; relFlip[seed] = 0
    stack.length = 0; stack.push(seed)
    while (stack.length) {
      const l = stack.pop()!
      const ft = relFlip[l] ? -1 : 1
      const es: Array<[number, number]> = [[w0[l], w1[l]], [w1[l], w2[l]], [w2[l], w0[l]]]
      for (const [u, v] of es) {
        const dirL = (u < v ? 1 : -1) * ft
        for (const ref of edges.get(ekey(u, v))!) {
          if (ref.l === l || comp[ref.l] !== -1) continue
          relFlip[ref.l] = (ref.dir === dirL ? 1 : 0)
          comp[ref.l] = cid
          stack.push(ref.l)
        }
      }
    }
  }

  // DECISION POR CARA contra el campo (la mas fiel a la verdad geometrica: deja el residuo de caras
  // que aun miran al material en ~1%). El respaldo del componente CONSISTENTE solo resuelve las
  // caras AMBIGUAS (sin senal de campo: tangentes/borde) heredando el sentido mayoritario de su
  // componente, sin pisar las que el campo decide claro. Un voto GLOBAL por componente se descarto:
  // el cascaron interno suelda en pocas componentes muy grandes y doblemente curvas, donde "afuera"
  // cambia de direccion, y un unico flip por componente invierte regiones enteras.
  const faceSign = new Int8Array(nLocal)
  const compVote = new Float64Array(nComp)
  for (let l = 0; l < nLocal; l++) {
    const { sign, conf, area } = awayVote(tStart + l)
    faceSign[l] = sign
    if (sign !== 0) compVote[comp[l]] += (relFlip[l] ? -sign : sign) * conf * area
  }

  let flippedFaces = 0
  let decidedFaces = 0
  let ambiguousFaces = 0
  for (let l = 0; l < nLocal; l++) {
    let want = faceSign[l] // +1 mantener, -1 voltear (en winding ACTUAL de la cara)
    if (want === 0) {
      const cv = compVote[comp[l]]
      if (cv === 0) { ambiguousFaces++; continue }
      const compWantConsistent = cv > 0 ? 1 : -1
      want = relFlip[l] ? -compWantConsistent : compWantConsistent
    }
    decidedFaces++
    if (want < 0) {
      flippedFaces++
      const t = tStart + l
      const tmp = idx[t * 3 + 1]
      idx[t * 3 + 1] = idx[t * 3 + 2]
      idx[t * 3 + 2] = tmp
    }
  }
  if (flippedFaces > 0) index.needsUpdate = true

  // --- AJUSTE FINO contra el GENERALIZED WINDING NUMBER de la PROPIA malla ya orientada por campo.
  // El campo del carve es el oraculo COARSE (orienta bien los cascarones globalmente), pero donde el
  // snap movio vertices o la envoltura decimada se separo del escaneo, el campo se equivoca y deja al
  // winding-number global leyendo esas caras como invertidas. Reorientamos contra la verdad de la
  // propia malla: la normal correcta apunta hacia donde el |winding| BAJA (mas afuera del solido).
  // Se refinan TODAS las caras del cascaron interno: el error del campo es a veces de ALTA confianza
  // (el snap movio el vertice y el campo pre-snap "decide claro" pero al reves), asi que filtrar por
  // confianza dejaria esos errores fuera. El costo se acota con: GWN beta-alto construido UNA vez,
  // pocas pasadas, y un cap de caras por encima del cual se confia solo en el campo (residuo ~2%).
  if (nLocal <= MAX_REFINE_FACES) {
    const candidates = new Int32Array(nLocal)
    for (let l = 0; l < nLocal; l++) candidates[l] = tStart + l
    refineFacesByWinding(geo, candidates, eps)
  }

  geo.computeVertexNormals()
  return { decidedFaces, ambiguousFaces, flippedFaces }
}

/**
 * Ajuste fino de orientacion contra el Generalized Winding Number de la propia malla: para cada cara
 * de la lista `faces`, voltea si su lado +normal tiene |winding| MAYOR que el lado −normal (la normal
 * apunta hacia DENTRO del solido). Es el refinamiento que lleva la inversion del cascaron hueco real
 * del residuo del campo (~2-3%) a <1%, porque mide la verdad de la malla final (post-snap) y no la del
 * campo pre-snap. Solo se le pasan las caras de BAJA CONFIANZA de campo (las candidatas a estar mal),
 * lo que acota el costo. Estable: GWN congelado por pasada (beta alto para velocidad) y flip con margen.
 */
export function refineFacesByWinding(
  geo: THREE.BufferGeometry,
  faces: ArrayLike<number>,
  eps = 0.1,
  passes = 2,
  margin = 0.02
): number {
  const index = geo.getIndex()
  if (!index || faces.length === 0) return 0
  const idx = index.array as Uint32Array | Uint16Array
  const pos = geo.getAttribute('position').array as Float32Array
  const positions = pos instanceof Float32Array ? pos : new Float32Array(pos)
  let totalFlipped = 0
  const p = new THREE.Vector3()
  // El GWN se construye UNA vez (BVH + momentos) y se reutiliza entre pasadas: el campo |winding| lo
  // domina la estructura global de la malla, no el winding de una cara suelta, asi que voltear unas
  // caras no invalida el oraculo y converge igual, evitando reconstruir el BVH cada pasada. beta alto
  // (0.9): solo necesitamos el SIGNO de |wF|-|wB| (que lado mira mas afuera), no su valor exacto.
  const gwn = new GeneralizedWindingNumber(positions, idx as Uint32Array, { beta: 0.9 })
  for (let pass = 0; pass < passes; pass++) {
    const passMargin = pass === 0 ? margin : margin * 0.5
    let flippedThisPass = 0
    for (let fi = 0; fi < faces.length; fi++) {
      const t = faces[fi]
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2]
      const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2]
      const bx = positions[b * 3], by = positions[b * 3 + 1], bz = positions[b * 3 + 2]
      const cx = positions[c * 3], cy = positions[c * 3 + 1], cz = positions[c * 3 + 2]
      let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay)
      let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az)
      let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
      const len = Math.hypot(nx, ny, nz)
      if (len < 1e-12) continue
      nx /= len; ny /= len; nz /= len
      const mx = (ax + bx + cx) / 3, my = (ay + by + cy) / 3, mz = (az + bz + cz) / 3
      p.set(mx + nx * eps, my + ny * eps, mz + nz * eps)
      const wF = Math.abs(gwn.windingNumber(p))
      p.set(mx - nx * eps, my - ny * eps, mz - nz * eps)
      const wB = Math.abs(gwn.windingNumber(p))
      // normal apunta hacia DENTRO (winding alto adelante): voltear para que mire afuera.
      if (wF > wB + passMargin) {
        const tmp = idx[t * 3 + 1]
        idx[t * 3 + 1] = idx[t * 3 + 2]
        idx[t * 3 + 2] = tmp
        flippedThisPass++
      }
    }
    totalFlipped += flippedThisPass
    if (flippedThisPass === 0) break
  }
  if (totalFlipped > 0) { index.needsUpdate = true; geo.computeVertexNormals() }
  return totalFlipped
}

/** Invierte el orden de los vértices de cada triángulo (b <-> c). */
function reverseWinding(geo: THREE.BufferGeometry): void {
  const index = geo.getIndex()
  if (index) {
    const arr = index.array as Uint32Array | Uint16Array
    for (let i = 0; i < arr.length; i += 3) {
      const tmp = arr[i + 1]
      arr[i + 1] = arr[i + 2]
      arr[i + 2] = tmp
    }
    index.needsUpdate = true
  } else {
    const pos = geo.getAttribute('position')
    for (let i = 0; i < pos.count; i += 3) {
      for (let c = 0; c < 3; c++) {
        const a = pos.getComponent(i + 1, c)
        const b = pos.getComponent(i + 2, c)
        pos.setComponent(i + 1, c, b)
        pos.setComponent(i + 2, c, a)
      }
    }
    pos.needsUpdate = true
  }
}

/** Volumen con signo: positivo = normales hacia afuera, negativo = invertidas. */
function signedVolume(geo: THREE.BufferGeometry): number {
  const pos = geo.getAttribute('position')
  const index = geo.getIndex()
  const a = new THREE.Vector3()
  const b = new THREE.Vector3()
  const c = new THREE.Vector3()
  let vol = 0
  const tris = index ? index.count : pos.count
  for (let i = 0; i < tris; i += 3) {
    const ia = index ? index.getX(i) : i
    const ib = index ? index.getX(i + 1) : i + 1
    const ic = index ? index.getX(i + 2) : i + 2
    a.fromBufferAttribute(pos, ia)
    b.fromBufferAttribute(pos, ib)
    c.fromBufferAttribute(pos, ic)
    vol += a.dot(b.clone().cross(c)) / 6
  }
  return vol
}
