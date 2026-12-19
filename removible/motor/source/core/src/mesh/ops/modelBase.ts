// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import qrcode from 'qrcode-generator'
import { repairNormals, smoothVertexNormals } from './normals'
import { fillHoles } from './holes'
import type { SnapToScanStats } from '../../geometry/voxelClose'

/**
 * Módulo de MODELOS: convierte una malla de superficie (escaneo con el borde ya
 * suavizado) en un modelo imprimible. Toma el borde abierto (rim), lo extruye a lo
 * largo del eje hasta un plano de base y cierra el fondo. Opcionalmente graba en
 * RELIEVE un código QR (a la orden del portal) en la cara inferior: los módulos en
 * relieve sirven de refuerzo y los huecos de drenaje. El QR es determinista desde el
 * nº de caso. Con `wallThickness>0` el modelo se construye como CÁSCARA hueca de pared
 * uniforme (interior desplazado + cosido), imprimible y con el envés abierto para drenar.
 *
 * Todo en coordenadas de MUNDO; el llamador añade la malla con matriz identidad.
 */
export interface BuiltSolid {
  positions: Float32Array
  indices: Uint32Array
  snapStats?: SnapToScanStats
  /** Forma realmente construida (la herradura cae a 'solid' si no detecta una boca de U clara).
   *  Hace OBSERVABLE el fail-safe: el llamador puede avisar si pidió herradura y salió maciza. */
  shape?: 'solid' | 'horseshoe'
  /** El usuario pidio hueco, pero el interior volumetrico no fue viable y se genero macizo. */
  degradedToSolid?: boolean
  /** Motivo humano del fallback a macizo para que manufactura no lo descubra tarde. */
  degradedReason?: string
  /** Pared realmente usada por el hueco volumetrico; puede bajar si el escaneo es mas delgado que lo pedido. */
  effectiveWallThickness?: number
  /** Pared solicitada por UI/worker antes de aplicar reintentos adaptativos. */
  requestedWallThickness?: number
  /** Volumen interior real del hueco (mm3), medido en el campo volumetrico. */
  cavityVolume?: number
  /** Volumen del modelo macizo equivalente (mm3), medido en el mismo campo volumetrico. */
  solidVolume?: number
  /** Fraccion de volumen realmente ahuecada: cavityVolume / solidVolume. */
  cavityFrac?: number
  /** Volumen del hueco real (mm3), medido con GWN sobre la malla final interna ya cortada. */
  realHollowVolume?: number
  /** Fraccion real ahuecada: realHollowVolume / solidVolume. Es el gate de aceptacion. */
  realHollowFrac?: number
  /** Spacing efectivo del campo usado para separar interior/exterior. */
  hollowVoxelSpacing?: number
}

/** QR en relieve en la cara inferior (refuerzo + drenaje). */
export interface QrOpts {
  /** Texto a codificar (URL de la orden en el portal). */
  text: string
  /** Altura del relieve de los módulos (mm). */
  moduleHeight: number
  /** Fracción central despejada para el logo (0..0.4). Default 0. */
  clearCenterFrac?: number
}

export interface ModelBaseOpts {
  /** mm de base por debajo del borde. */
  baseHeight: number
  /** Pasadas de suavizado del borde (Laplaciano) para un contorno limpio. Default 6. */
  borderSmooth?: number
  /** QR en relieve en la cara inferior (refuerzo + drenaje). Si se omite, base lisa. */
  qr?: QrOpts
  /** Texto en relieve (bitmap rasterizado) a la MISMA ALTURA que el QR, justo a su lado. */
  text?: { grid: Uint8Array; rows: number; cols: number; moduleHeight: number }
  /** Ángulo (rad) alrededor del eje vertical donde va el tag QR+texto: lo controla el
   *  usuario para elegir la cara. 0 = dirección e1 del marco del borde. */
  qrAngle?: number
  /** Hint de vertical (opcional); solo se usa si el borde es degenerado. El SENTIDO
   *  siempre se auto-corrige hacia el grueso de la malla, así no depende del oclusal. */
  axis?: THREE.Vector3
  /** Grosor de pared (mm). Si >0, el camino primario construye un modelo hueco directo. */
  wallThickness?: number
  /** Fondo del modelo hueco: 'open' deja boca inferior de drenaje; 'closed' tapa con contorno suavizado. */
  shellBottom?: 'open' | 'closed'
  /** FORMA de la base: 'solid' = COMPLETO (tapa el contorno con earcut → base maciza cerrada,
   *  p.ej. el paladar del superior); 'horseshoe' = HERRADURA (sin tapa → la lengua y el cierre
   *  posterior quedan abiertos, p.ej. el inferior). Default 'solid'. */
  shape?: 'solid' | 'horseshoe'
  /** ZÓCALO LISO: ensancha el contorno hacia afuera (mm) → falda limpia más amplia que los dientes.
   *  Default 1.5. Solo lo usa `buildModelSocleSmooth`. */
  expand?: number
  /** Cierra los huecos PEQUEÑOS del escaneo (máx. aristas por lazo) tras construir → acerca a
   *  watertight para el refuerzo, sin tapar un hueco grande/los dientes. 0 = no cerrar.
   *  Default 400 en buildPrintableModel (los abanicos van GWN-verificados; un hueco anatómico real
   *  de 130 aristas quedaba fuera con 120 y forzaba caps plegados non-manifold); 120 en la base
   *  legacy (buildModelBase). */
  closeHoles?: number
  /** VOLUMÉTRICO (buildPrintableModel): tamaño de vóxel (mm) del re-mallado watertight. Más fino =
   *  más detalle + más lento. Default 0.35. */
  cell?: number
  /** VOLUMÉTRICO: radio de SNAP (mm) de los vértices a la superficie del escaneo (recupera el detalle
   *  dental tras el re-mallado). Default = 1.5·cell. */
  snap?: number
  /** VOLUMÉTRICO: snap del cascarón volumétrico al scan. Default ON; false lo desactiva. */
  snapToScan?: boolean
  /** VOLUMETRICO: volumen macizo minimo para intentar hueco. Default 5000 mm3 [DATO Lia]. */
  minHollowVolumeMm3?: number
  /** Scan crudo pre-denoise. Si existe, el snap volumetrico usa esta verdad clinica como target. */
  rawScanPositions?: Float32Array
  rawScanIndices?: Uint32Array
  /** Pasadas laplacianas locales del snap volumétrico. Default 1. */
  snapLaplacianPasses?: number
  /** Progreso opcional para pipelines pesados que corren en worker. */
  onProgress?: (progress: { pct: number; label: string }) => void
}

/** Zócalo ESTÁNDAR: base de tamaño fijo (igual para superior/inferior) sobre la que la
 *  malla "se pega". Controla estética/branding y permite el QR gigante centrado + logo. */
export interface ModelSocleOpts {
  /** Ancho estándar del zócalo (mm). Se expande si el arco no cabe. */
  width: number
  /** Fondo estándar (mm). */
  depth: number
  /** Altura del zócalo (mm). */
  height: number
  /** Chaflán de las esquinas (forma "trimeada" de modelo de estudio) (mm). */
  corner: number
  /** Grosor de pared / techo (mm): la cara inferior se reseca dejando el zócalo HUECO. */
  wall?: number
  /** Pasadas de suavizado del borde de la malla (weld limpio). Default 6. */
  borderSmooth?: number
  /** QR gigante centrado en el techo de la cavidad (relieve = refuerzo + código, sin logo). */
  qr?: QrOpts
  /** Hint de vertical (opcional). El sentido se auto-corrige hacia el grueso de la malla. */
  axis?: THREE.Vector3
}

/** ¿Punto (x,y) dentro del polígono? (ray casting). */
function pointInPoly(x: number, y: number, poly: THREE.Vector2[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/** Distancia mínima de (x,y) al borde del polígono. */
function distToPoly(x: number, y: number, poly: THREE.Vector2[]): number {
  let best = Infinity
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ax = poly[j].x, ay = poly[j].y, bx = poly[i].x, by = poly[i].y
    const dx = bx - ax, dy = by - ay
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)))
    const px = ax + t * dx, py = ay + t * dy
    best = Math.min(best, Math.hypot(x - px, y - py))
  }
  return best
}

/** "Pole of inaccessibility": punto interior más alejado del borde (mejor sitio para
 *  apoyar el QR, clave en una HERRADURA donde el centro del bbox cae en el hueco). */
function polylabel2D(poly: THREE.Vector2[]): { x: number; y: number; r: number } {
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity
  for (const p of poly) {
    minx = Math.min(minx, p.x); miny = Math.min(miny, p.y)
    maxx = Math.max(maxx, p.x); maxy = Math.max(maxy, p.y)
  }
  const G = 48
  let best = { x: (minx + maxx) / 2, y: (miny + maxy) / 2, r: -1 }
  for (let gi = 0; gi <= G; gi++) {
    for (let gj = 0; gj <= G; gj++) {
      const x = minx + ((maxx - minx) * gi) / G
      const y = miny + ((maxy - miny) * gj) / G
      if (!pointInPoly(x, y, poly)) continue
      const d = distToPoly(x, y, poly)
      if (d > best.r) best = { x, y, r: d }
    }
  }
  return best
}

/** Caja (8 vértices, 12 triángulos) en el marco (e1,e2,A): [u0,u1]×[v0,v1]×[h0,h1]. */
function pushBox(
  pos: number[], tris: number[], e1: THREE.Vector3, e2: THREE.Vector3, A: THREE.Vector3,
  u0: number, u1: number, v0: number, v1: number, h0: number, h1: number
): void {
  const base = pos.length / 3
  const corner = (u: number, v: number, h: number): void => {
    pos.push(e1.x * u + e2.x * v + A.x * h, e1.y * u + e2.y * v + A.y * h, e1.z * u + e2.z * v + A.z * h)
  }
  corner(u0, v0, h0); corner(u1, v0, h0); corner(u1, v1, h0); corner(u0, v1, h0)
  corner(u0, v0, h1); corner(u1, v0, h1); corner(u1, v1, h1); corner(u0, v1, h1)
  const q = (a: number, b: number, c: number, d: number): void => {
    tris.push(base + a, base + b, base + c, base + a, base + c, base + d)
  }
  q(0, 3, 2, 1) // h0
  q(4, 5, 6, 7) // h1
  q(0, 1, 5, 4)
  q(1, 2, 6, 5)
  q(2, 3, 7, 6)
  q(3, 0, 4, 7)
}

/** Rejilla GRABADA (negativo): cada celda es una columna desde `bodyD` (dentro de la pared) hasta
 *  la cara `faceD`; las celdas "pit" (módulo oscuro del QR / píxel de texto) quedan `depth` mm más
 *  BAJAS → grabado hacia adentro. Las paredes de los pozos salen solas de los lados de las columnas
 *  vecinas (más altas). Frame (T=lateral u, A=vertical v, D=profundidad h). Fila 0 = arriba (vTop). */
function pushEngravedGrid(
  pos: number[], tris: number[], pit: (r: number, c: number) => boolean, rows: number, cols: number,
  u0: number, vTop: number, cell: number, T: THREE.Vector3, A: THREE.Vector3, D: THREE.Vector3,
  faceD: number, depth: number, bodyD: number
): void {
  const zLo = faceD - Math.max(0.1, depth)
  // FUSIÓN por tramos: en cada fila se agrupan celdas consecutivas del mismo nivel en UNA caja
  // (mucha menos geometría que una columna por celda, sin caras internas redundantes).
  for (let r = 0; r < rows; r++) {
    const vB = vTop - (r + 1) * cell
    const vT = vTop - r * cell
    let c = 0
    while (c < cols) {
      const z = pit(r, c) ? zLo : faceD
      let c2 = c + 1
      while (c2 < cols && (pit(r, c2) ? zLo : faceD) === z) c2++
      pushBox(pos, tris, T, A, D, u0 + c * cell, u0 + c2 * cell, vB, vT, bodyD, z)
      c = c2
    }
  }
}

/** Genera las cajas en relieve del QR sobre el plano de base (cara inferior). El QR se
 *  apoya en el punto más interior del footprint (polylabel) → cabe en una herradura.
 *  Módulos "on" en relieve hacia −A (sobresalen abajo, escaneables); huecos = drenaje. */
/** Cajas en relieve del QR centradas en (cx,cy) ocupando un cuadrado de lado `size`. */
function qrReliefBoxesAt(
  cx: number, cy: number, size: number, e1: THREE.Vector3, e2: THREE.Vector3, A: THREE.Vector3,
  baseH: number, qr: QrOpts
): { pos: number[]; tris: number[] } {
  const code = qrcode(0, 'H')
  code.addData(qr.text)
  code.make()
  const Nm = code.getModuleCount()
  const ms = size / Nm
  const u0c = cx - size / 2
  const v0c = cy - size / 2
  const half = Nm / 2
  const clearR = (Nm * Math.max(0, Math.min(0.4, qr.clearCenterFrac ?? 0))) / 2
  const h1 = baseH
  const h0 = baseH - Math.max(0.1, qr.moduleHeight)
  const pos: number[] = []
  const tris: number[] = []
  for (let i = 0; i < Nm; i++) {
    for (let j = 0; j < Nm; j++) {
      if (!code.isDark(i, j)) continue
      if (clearR > 0 && Math.abs(i + 0.5 - half) < clearR && Math.abs(j + 0.5 - half) < clearR) continue
      const u0 = u0c + i * ms
      const v0 = v0c + j * ms
      pushBox(pos, tris, e1, e2, A, u0, u0 + ms, v0, v0 + ms, h0, h1)
    }
  }
  return { pos, tris }
}

/** Cajas en relieve de un BITMAP de texto (grid rows×cols, fila 0 = arriba), centrado en
 *  (cx,cy) con celda `cell`. Usa el mismo baseH/altura que el QR → texto y QR COPLANARES. */
function textReliefBoxesAt(
  grid: Uint8Array, rows: number, cols: number, cx: number, cy: number, cell: number,
  e1: THREE.Vector3, e2: THREE.Vector3, A: THREE.Vector3, baseH: number, moduleHeight: number
): { pos: number[]; tris: number[] } {
  const vTop = cy + (rows * cell) / 2
  const u0c = cx - (cols * cell) / 2
  const h1 = baseH
  const h0 = baseH - Math.max(0.1, moduleHeight)
  const pos: number[] = []
  const tris: number[] = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!grid[r * cols + c]) continue
      const u0 = u0c + c * cell
      const v0 = vTop - (r + 1) * cell
      pushBox(pos, tris, e1, e2, A, u0, u0 + cell, v0, v0 + cell, h0, h1)
    }
  }
  return { pos, tris }
}

/** Área con signo de un polígono 2D (shoelace); >0 = CCW. */
function signedArea2D(poly: THREE.Vector2[]): number {
  let s = 0
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    s += (poly[j].x + poly[i].x) * (poly[i].y - poly[j].y)
  }
  return s / 2
}

/** Desplaza cada vértice de un polígono simple `dist` HACIA DENTRO (normal interior = promedio de
 *  las normales de sus dos aristas, hacia el interior según la orientación). Para un contorno grueso
 *  (footprint del arco) y `dist` pequeño (~2mm) no se auto-intersecta; en arcos muy estrechos podría
 *  pellizcarse en las puntas, pero no rompe (el earcut sigue triangulando). */
function insetPolygon(poly: THREE.Vector2[], dist: number): THREE.Vector2[] {
  const n = poly.length
  const ccw = signedArea2D(poly) > 0
  const res: THREE.Vector2[] = []
  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n], cur = poly[i], next = poly[(i + 1) % n]
    // Normal IZQUIERDA de cada arista (perpendicular girada +90°); interior = izquierda si CCW.
    let n1x = -(cur.y - prev.y), n1y = cur.x - prev.x
    let n2x = -(next.y - cur.y), n2y = next.x - cur.x
    if (!ccw) { n1x = -n1x; n1y = -n1y; n2x = -n2x; n2y = -n2y }
    const l1 = Math.hypot(n1x, n1y) || 1, l2 = Math.hypot(n2x, n2y) || 1
    let mx = n1x / l1 + n2x / l2, my = n1y / l1 + n2y / l2
    const ml = Math.hypot(mx, my)
    if (ml < 1e-6) { mx = n1x / l1; my = n1y / l1 } else { mx /= ml; my /= ml }
    res.push(new THREE.Vector2(cur.x + mx * dist, cur.y + my * dist))
  }
  return res
}

/** Contorno "trimeado" tipo modelo de estudio (CCW): rectángulo con las 4 esquinas
 *  cortadas a 45° (octágono) → la silueta clásica de un modelo de yeso recortado. */
function trimmedRectOutline(cx: number, cy: number, w: number, d: number, chamfer: number): THREE.Vector2[] {
  const hw = w / 2
  const hd = d / 2
  const c = Math.max(0, Math.min(chamfer, Math.min(hw, hd) - 0.01))
  const P = (x: number, y: number): THREE.Vector2 => new THREE.Vector2(cx + x, cy + y)
  return [
    P(hw, hd - c), P(hw - c, hd),
    P(-(hw - c), hd), P(-hw, hd - c),
    P(-hw, -(hd - c)), P(-(hw - c), -hd),
    P(hw - c, -hd), P(hw, -(hd - c))
  ]
}

/** Contorno de rectángulo redondeado (CCW) centrado en (cx,cy). */
function roundedRectOutline(cx: number, cy: number, w: number, d: number, r: number, segPerCorner: number): THREE.Vector2[] {
  const hw = w / 2
  const hd = d / 2
  const rr = Math.max(0, Math.min(r, Math.min(hw, hd) - 0.01))
  const pts: THREE.Vector2[] = []
  // 4 esquinas (centro de arco) en orden CCW: +x+y, -x+y, -x-y, +x-y
  const corners: [number, number, number][] = [
    [hw - rr, hd - rr, 0],
    [-(hw - rr), hd - rr, Math.PI / 2],
    [-(hw - rr), -(hd - rr), Math.PI],
    [hw - rr, -(hd - rr), (3 * Math.PI) / 2]
  ]
  for (const [ox, oy, a0] of corners) {
    for (let s = 0; s <= segPerCorner; s++) {
      const a = a0 + (s / segPerCorner) * (Math.PI / 2)
      pts.push(new THREE.Vector2(cx + ox + rr * Math.cos(a), cy + oy + rr * Math.sin(a)))
    }
  }
  return pts
}

/**
 * Bucle de frontera MÁS LARGO (el borde/rim abierto). Mismo trazado de semi-aristas
 * que fillHoles: aristas dirigidas sin gemelo = borde; se encadenan en bucles.
 * Devuelve los índices de vértice en orden (vacío si la malla es cerrada).
 */
function largestBoundaryLoop(idx: Uint32Array, vertCount: number): number[] {
  const V = vertCount
  const key = (a: number, b: number): number => a * V + b
  const present = new Set<number>()
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2]
    present.add(key(a, b))
    present.add(key(b, c))
    present.add(key(c, a))
  }
  const outEdges = new Map<number, number[]>()
  const borderList: [number, number][] = []
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2]
    const edges: [number, number][] = [[a, b], [b, c], [c, a]]
    for (const [u, v] of edges) {
      if (present.has(key(v, u))) continue
      let arr = outEdges.get(u)
      if (!arr) outEdges.set(u, (arr = []))
      arr.push(v)
      borderList.push([u, v])
    }
  }
  if (borderList.length === 0) return []

  const used = new Set<number>()
  let best: number[] = []
  for (const [su, sv] of borderList) {
    if (used.has(key(su, sv))) continue
    const loop = [su]
    used.add(key(su, sv))
    let cur = sv
    let closed = false
    let guard = 0
    while (guard++ <= borderList.length) {
      if (cur === su) {
        closed = true
        break
      }
      loop.push(cur)
      const outs = outEdges.get(cur)
      let next = -1
      if (outs) {
        for (const cand of outs) {
          if (!used.has(key(cur, cand))) {
            next = cand
            break
          }
        }
      }
      if (next < 0) break
      used.add(key(cur, next))
      cur = next
    }
    if (closed && loop.length > best.length) best = loop
  }
  return best
}

/** Aristas de BORDE (multiplicidad NO DIRIGIDA == 1) de los primeros `count` índices de `tris`.
 *  Robusto a un winding inconsistente (cuenta sin dirección; una arista compartida por 2 caras —
 *  aunque ambas la recorran igual— NO es borde). Devuelve cada arista de borde con una dirección
 *  representativa (la de su única cara). V = cota superior de índice de vértice. */
function boundaryEdgesUndirected(tris: number[], count: number, V: number): Array<[number, number]> {
  const cnt = new Map<number, number>()
  const rep = new Map<number, [number, number]>()
  const ekey = (a: number, b: number): number => (a < b ? a * V + b : b * V + a)
  for (let t = 0; t < count; t += 3) {
    const tri = [tris[t], tris[t + 1], tris[t + 2]]
    for (let e = 0; e < 3; e++) {
      const u = tri[e], v = tri[(e + 1) % 3]
      const k = ekey(u, v)
      cnt.set(k, (cnt.get(k) ?? 0) + 1)
      if (!rep.has(k)) rep.set(k, [u, v])
    }
  }
  const res: Array<[number, number]> = []
  for (const [k, c] of cnt) if (c === 1) res.push(rep.get(k)!)
  return res
}

/** Matriz de módulos del QR como bitmap (n×n, fila r = fila del QR). */
function qrGrid(text: string): { grid: Uint8Array; n: number } {
  const code = qrcode(0, 'H')
  code.addData(text)
  code.make()
  const n = code.getModuleCount()
  const grid = new Uint8Array(n * n)
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (code.isDark(r, c)) grid[r * n + c] = 1
  return { grid, n }
}

/** Cajas en relieve de un bitmap sobre la PARED FRONTAL, CONFORMADAS a la curvatura: cada
 *  caja se coloca a la profundidad F del muro en su posición lateral (`fAt`) → "snap" a la
 *  curva, sin flotar. Marco (e1=S lateral, e2=A altura, eje=F profundidad). */
function frontPanelBoxes(
  grid: Uint8Array, rows: number, cols: number, sCenter: number, aCenter: number,
  cellW: number, cellH: number, fAt: (s: number) => number, protrude: number, deep: number,
  S: THREE.Vector3, A: THREE.Vector3, F: THREE.Vector3
): { pos: number[]; tris: number[] } {
  const u0 = sCenter - (cols * cellW) / 2
  const vTop = aCenter + (rows * cellH) / 2
  const pos: number[] = []
  const tris: number[] = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!grid[r * cols + c]) continue
      const cu = u0 + (c + 0.5) * cellW
      const faceF = fAt(cu) + protrude
      pushBox(pos, tris, S, A, F, cu - cellW / 2, cu + cellW / 2, vTop - (r + 1) * cellH, vTop - r * cellH, faceF - deep, faceF)
    }
  }
  return { pos, tris }
}

export function buildModelBase(pos: Float32Array, idx: Uint32Array, opts: ModelBaseOpts): BuiltSolid | null {
  const N = pos.length / 3
  const loop = largestBoundaryLoop(idx, N)
  if (loop.length < 3) return null

  const L = loop.length

  // EJE VERTICAL ROBUSTO, derivado de la geometría (NO del plano oclusal → funciona
  // también en PROCA D, que no lo tiene): la normal del plano del borde (Newell) da
  // la vertical, y su SENTIDO se orienta hacia el grueso de la malla (las muelas)
  // para que la base se extruya al lado OPUESTO (hacia abajo). Esto arregla el "eje
  // al revés" que metía la base dentro del modelo.
  const nrm = new THREE.Vector3()
  const R = new THREE.Vector3()
  for (let k = 0; k < L; k++) {
    const i = loop[k], j = loop[(k + 1) % L]
    const cx = pos[i * 3], cy = pos[i * 3 + 1], cz = pos[i * 3 + 2]
    const dx = pos[j * 3], dy = pos[j * 3 + 1], dz = pos[j * 3 + 2]
    nrm.x += (cy - dy) * (cz + dz)
    nrm.y += (cz - dz) * (cx + dx)
    nrm.z += (cx - dx) * (cy + dy)
    R.x += cx
    R.y += cy
    R.z += cz
  }
  R.multiplyScalar(1 / L)
  if (nrm.lengthSq() < 1e-12) nrm.copy(opts.axis ?? new THREE.Vector3(0, 1, 0))
  nrm.normalize()
  const C = new THREE.Vector3()
  for (let i = 0; i < N; i++) {
    C.x += pos[i * 3]
    C.y += pos[i * 3 + 1]
    C.z += pos[i * 3 + 2]
  }
  C.multiplyScalar(1 / N)
  // Eje vertical: si llega un eje IMPUESTO (p.ej. el eje COMÚN de las dos arcadas), se usa
  // ese (más estable y compartido entre superior/inferior); si no, la normal del borde.
  // El SENTIDO siempre se corrige hacia el bulk, así superior e inferior quedan coherentes.
  const A = opts.axis && opts.axis.lengthSq() > 1e-9 ? opts.axis.clone().normalize() : nrm.clone()
  if (C.clone().sub(R).dot(A) < 0) A.negate() // A apunta hacia el bulk (arriba)
  const ccw = A.dot(nrm) > 0 // ¿el winding del borde coincide con +A?

  // Posiciones de salida = originales (las del borde se SUAVIZAN para un borde limpio).
  const out = new Float32Array((N + L) * 3)
  out.set(pos, 0)
  const originalLoop = new Float32Array(L * 3)
  for (let k = 0; k < L; k++) {
    const v = loop[k] * 3
    originalLoop[k * 3] = pos[v]
    originalLoop[k * 3 + 1] = pos[v + 1]
    originalLoop[k * 3 + 2] = pos[v + 2]
  }

  // BORDE LINDO: suaviza el rim con TAUBIN (λ>0 luego μ<0 por iteración) → quita las púas
  // y las "líneas" de la pared SIN encoger el contorno (el Laplaciano puro lo encogía).
  // Mueve los vértices de borde de la PROPIA superficie en `out`.
  const passes = Math.max(0, Math.round(opts.borderSmooth ?? 8))
  const clampLoopDisplacement = (): void => {
    const maxMove = 0.6
    for (let k = 0; k < L; k++) {
      const v = loop[k] * 3
      const ox = originalLoop[k * 3], oy = originalLoop[k * 3 + 1], oz = originalLoop[k * 3 + 2]
      const dx = out[v] - ox, dy = out[v + 1] - oy, dz = out[v + 2] - oz
      const d = Math.hypot(dx, dy, dz)
      if (d > maxMove) {
        const s = maxMove / d
        out[v] = ox + dx * s
        out[v + 1] = oy + dy * s
        out[v + 2] = oz + dz * s
      }
    }
  }
  const taubinStep = (factor: number): void => {
    const sm = new Float32Array(L * 3)
    for (let k = 0; k < L; k++) {
      const v = loop[k], a = loop[(k - 1 + L) % L], b = loop[(k + 1) % L]
      for (let c = 0; c < 3; c++) {
        const lap = (out[a * 3 + c] + out[b * 3 + c]) * 0.5 - out[v * 3 + c]
        sm[k * 3 + c] = out[v * 3 + c] + factor * lap
      }
    }
    for (let k = 0; k < L; k++) {
      const v = loop[k]
      out[v * 3] = sm[k * 3]
      out[v * 3 + 1] = sm[k * 3 + 1]
      out[v * 3 + 2] = sm[k * 3 + 2]
    }
    clampLoopDisplacement()
  }
  for (let p = 0; p < passes; p++) {
    taubinStep(0.35)
    taubinStep(-0.36)
  }

  const heightOf = (i: number): number => out[i * 3] * A.x + out[i * 3 + 1] * A.y + out[i * 3 + 2] * A.z
  let minH = Infinity
  for (let i = 0; i < N; i++) minH = Math.min(minH, heightOf(i))
  const baseH = minH - Math.max(0.1, opts.baseHeight)

  // Anillo de base: cada vértice del borde (ya suavizado) bajado al plano baseH.
  const baseIdx = (k: number): number => N + k
  for (let k = 0; k < L; k++) {
    const vi = loop[k]
    const drop = heightOf(vi) - baseH
    out[(N + k) * 3] = out[vi * 3] - A.x * drop
    out[(N + k) * 3 + 1] = out[vi * 3 + 1] - A.y * drop
    out[(N + k) * 3 + 2] = out[vi * 3 + 2] - A.z * drop
  }

  const tris: number[] = Array.from(idx)
  const shape = opts.shape ?? 'solid'

  // Faldón (rim → base) en TODO el lazo: forma la pared vertical (exterior en el arco vestibular,
  // interior en el lingual). El fondo lo cierra después earcut (sólido) o la banda en U (herradura).
  // Cada arista del rim la usan el escaneo (1) y el faldón (1); cada arista de base, el faldón (1) y
  // el cierre del fondo (1) → 2-variedad limpia, sin la "repisa" que dejaba el rim con 3 caras.
  for (let k = 0; k < L; k++) {
    const a = loop[k], b = loop[(k + 1) % L]
    const ba = baseIdx(k), bb = baseIdx((k + 1) % L)
    if (ccw) tris.push(a, b, bb, a, bb, ba)
    else tris.push(a, bb, b, a, ba, bb)
  }

  // Base horizontal ⊥A.
  const up = Math.abs(A.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)
  const e1 = new THREE.Vector3().crossVectors(A, up).normalize()
  const e2 = new THREE.Vector3().crossVectors(A, e1).normalize()

  // Vértices/triángulos AÑADIDOS más allá de la cáscara (out): cierre/hueco de la base + tag QR.
  const M0 = N + L
  const extra: number[] = []
  const gIndex = (e: number): number => M0 + e

  // Contorno 2D del anillo de base (proyección ⊥A), para cerrar/ahuecar SIN tocar la anatomía.
  const ring2D: THREE.Vector2[] = []
  for (let k = 0; k < L; k++) {
    const vi = N + k
    ring2D.push(new THREE.Vector2(
      out[vi * 3] * e1.x + out[vi * 3 + 1] * e1.y + out[vi * 3 + 2] * e1.z,
      out[vi * 3] * e2.x + out[vi * 3 + 1] * e2.y + out[vi * 3 + 2] * e2.z
    ))
  }
  // === FORMA DE LA BASE ==============================================================
  // 'solid' (COMPLETO/paladar): earcut del contorno → base MACIZA cerrada (watertight).
  // 'horseshoe' (HERRADURA/inferior): el faldón ya formó AMBAS paredes (vestibular y lingual); el
  //  fondo se cierra con una BANDA EN U que une el arco de base VESTIBULAR con el LINGUAL, partiendo
  //  el lazo en sus dos TERMINALES posteriores (la "boca" de la U). Así NINGUNA arista del rim queda
  //  con 3 caras (el viejo defecto de la "repisa"): cada arista de base la usan el faldón (1) y la
  //  banda (1) = 2 → 2-variedad limpia. Los terminales se hallan por el mayor HUECO ANGULAR del
  //  contorno visto desde su POLO interior (la cavidad de la lengua). Si no hay boca clara (óvalo sin
  //  V/L definidos), la confianza es baja → cae a 'solid' (más seguro que una U mal partida).
  let useHorseshoe = false
  const arcA: number[] = [] // arco de base de un lado del rim (terminal t1 → t2)
  const arcB: number[] = [] // el otro lado (t1 → t2 por el camino opuesto); comparte extremos con arcA
  if (shape === 'horseshoe') {
    // Referencia = CENTROIDE de los vértices del contorno. En una U/herradura cae en la CAVIDAD de
    // la lengua (FUERA del polígono del reborde, que es la cinta del arco); en una forma CONVEXA
    // (óvalo/cuadrado) cae DENTRO. Solo partimos si cae FUERA → concavidad real, rechaza convexos
    // (que NO tienen lengua que abrir) y los manda a 'solid'. (Visto en el review del consejo: el
    // polo de polylabel2D caía DENTRO de la cinta y sesgaba los ángulos → falso positivo del óvalo.)
    let cx = 0, cy = 0
    for (const p of ring2D) { cx += p.x; cy += p.y }
    cx /= L; cy /= L
    if (!pointInPoly(cx, cy, ring2D)) {
      const ang = ring2D.map((p) => Math.atan2(p.y - cy, p.x - cx))
      // Orden ESTABLE por ángulo (desempata por índice → robusto a casi-colineales tras el suavizado).
      const order = [...ang.keys()].sort((a, b) => ang[a] - ang[b] || a - b)
      let gapBest = -1, gA = 0, gB = 0
      for (let s = 0; s < order.length; s++) {
        const i0 = order[s], i1 = order[(s + 1) % order.length]
        const d = s === order.length - 1 ? ang[i1] + Math.PI * 2 - ang[i0] : ang[i1] - ang[i0]
        if (d > gapBest) { gapBest = d; gA = i0; gB = i1 }
      }
      const t1 = Math.min(gA, gB), t2 = Math.max(gA, gB)
      const arcSpan = t2 - t1
      // Confianza: el hueco angular se mide DESDE EL CENTROIDE, que cae adelantado dentro del arco
      // → subestima la boca real ~10-13° (review del consejo). El rechazo de convexos ya lo hace el
      // `pointInPoly` de arriba (centroide DENTRO = convexo → sólido), así que el umbral angular solo
      // evita partir por ruido: basta ~22° (≈ boca real ~33°) + dos arcos sustanciales (≥12% cada uno).
      if (gapBest >= (22 * Math.PI) / 180 && arcSpan >= L * 0.12 && L - arcSpan >= L * 0.12) {
        useHorseshoe = true
        for (let k = t1; k <= t2; k++) arcA.push(baseIdx(k))
        for (let k = t1; ; k--) { const kk = (k + L) % L; arcB.push(baseIdx(kk)); if (kk === t2) break }
      }
    }
  }
  if (!useHorseshoe) {
    for (const f of THREE.ShapeUtils.triangulateShape(ring2D, [])) tris.push(N + f[0], N + f[1], N + f[2])
  } else {
    // BANDA EN U (zipper entre los dos arcos): cierra el fondo siguiendo la cresta, sin tapar la
    // lengua. Avanza el lado cuya próxima diagonal es más corta; salta triángulos degenerados (los
    // extremos comparten el vértice del terminal). Orientación libre: repairNormals + el signo
    // global la dejan coherente (ya no hay aristas no-variedad que rompan el flood-fill).
    const d2 = (u: number, w: number): number => {
      const dx = out[u * 3] - out[w * 3], dy = out[u * 3 + 1] - out[w * 3 + 1], dz = out[u * 3 + 2] - out[w * 3 + 2]
      return dx * dx + dy * dy + dz * dz
    }
    const triU = (a: number, b: number, c: number): void => { if (a !== b && b !== c && a !== c) tris.push(a, b, c) }
    let i = 0, j = 0
    while (i < arcA.length - 1 || j < arcB.length - 1) {
      if (i >= arcA.length - 1) { triU(arcA[i], arcB[j], arcB[j + 1]); j++ }
      else if (j >= arcB.length - 1) { triU(arcA[i], arcA[i + 1], arcB[j]); i++ }
      else if (d2(arcA[i + 1], arcB[j]) <= d2(arcA[i], arcB[j + 1])) { triU(arcA[i], arcA[i + 1], arcB[j]); i++ }
      else { triU(arcA[i], arcB[j], arcB[j + 1]); j++ }
    }
  }

  // QR + TEXTO en una PLACA PLANA (tag) pegada a la pared, a un ÁNGULO que controla el
  // usuario (`qrAngle`) alrededor del eje vertical → siempre cae en la cara deseada, plano y
  // nítido (no se esparce). La placa se hunde `mergeDepth` en la pared para quedar soldada.
  if (opts.qr || opts.text) {
    const ang = opts.qrAngle ?? 0
    const D = e1.clone().multiplyScalar(Math.cos(ang)).addScaledVector(e2, Math.sin(ang)).normalize() // hacia afuera
    const T = new THREE.Vector3().crossVectors(A, D).normalize() // tangente horizontal de la placa
    const Rc = new THREE.Vector3()
    const tmp = new THREE.Vector3()
    for (const vi of loop) Rc.add(tmp.set(out[vi * 3], out[vi * 3 + 1], out[vi * 3 + 2]))
    Rc.multiplyScalar(1 / L)
    const tCenter = Rc.dot(T)
    let fMaxD = -Infinity
    for (const vi of loop) {
      const d = out[vi * 3] * D.x + out[vi * 3 + 1] * D.y + out[vi * 3 + 2] * D.z
      if (d > fMaxD) fMaxD = d
    }
    const wallH = minH - baseH
    const aMid = (minH + baseH) / 2
    const relief = Math.max(0.3, opts.qr?.moduleHeight ?? opts.text?.moduleHeight ?? 0.6)
    const mergeDepth = Math.max(3, opts.baseHeight)
    const faceD = fMaxD + 0.2 // cara de la placa, justo sobre el punto más saliente de la pared
    const gap = 1.2

    // Layout del tag en (T,A): QR cuadrado + texto a su lado.
    const qrW = opts.qr ? Math.max(5, Math.min(wallH * 0.62, 18)) : 0
    let textW = 0
    let textCell = 0
    if (opts.text && opts.text.cols > 0 && opts.text.rows > 0) {
      const textH = (opts.qr ? qrW : Math.max(4, wallH * 0.5)) * 0.55
      textCell = textH / opts.text.rows
      textW = textCell * opts.text.cols
    }
    const tagW = qrW + (qrW > 0 && textW > 0 ? gap : 0) + textW
    const tagH = Math.max(qrW, textW > 0 ? textCell * (opts.text?.rows ?? 1) : 0)
    const tLeft = tCenter - tagW / 2
    const qrCx = tLeft + qrW / 2
    const txCx = tLeft + qrW + (qrW > 0 ? gap : 0) + textW / 2

    const extraPos: number[] = []
    const extraTris: number[] = []
    const bodyD = fMaxD - mergeDepth
    const engraveDepth = Math.max(0.2, Math.min(opts.qr?.moduleHeight ?? opts.text?.moduleHeight ?? 0.4, 1.0))
    const mrg = 1.0
    const v0 = aMid - tagH / 2, v1 = aMid + tagH / 2
    const flat = (ua: number, ub: number, va: number, vb: number): void => {
      if (ub - ua > 1e-4 && vb - va > 1e-4) pushBox(extraPos, extraTris, T, A, D, ua, ub, va, vb, bodyD, faceD)
    }
    // QR GRABADO (negativo): los módulos OSCUROS quedan `engraveDepth` mm hacia adentro (pozos).
    if (opts.qr) {
      // EC 'M' (no 'H'): sin logo central, menos módulos = celda mayor = grabado más nítido.
      const code = qrcode(0, 'M')
      code.addData(opts.qr.text)
      code.make()
      const Nm = code.getModuleCount()
      pushEngravedGrid(extraPos, extraTris, (r, c) => code.isDark(r, c), Nm, Nm, tLeft, v1, qrW / Nm, T, A, D, faceD, engraveDepth, bodyD)
    }
    // TEXTO GRABADO (negativo) a la misma profundidad, centrado en su franja vertical.
    let txU0 = 0
    let txU1 = 0
    let textH = 0
    if (opts.text && opts.text.cols > 0 && opts.text.rows > 0) {
      const cols = opts.text.cols, rows = opts.text.rows, grid = opts.text.grid
      textH = rows * textCell
      txU0 = tLeft + qrW + (qrW > 0 ? gap : 0)
      txU1 = txU0 + textW
      pushEngravedGrid(extraPos, extraTris, (r, c) => grid[r * cols + c] !== 0, rows, cols, txU0, aMid + textH / 2, textCell, T, A, D, faceD, engraveDepth, bodyD)
    }
    // Relleno PLANO (cara a faceD) de marco + gap + márgenes verticales del texto → placa continua
    // (no pisa los pozos: solo cubre zonas SIN patrón grabado).
    flat(tLeft - mrg, tLeft + tagW + mrg, v0 - mrg, v0)
    flat(tLeft - mrg, tLeft + tagW + mrg, v1, v1 + mrg)
    flat(tLeft - mrg, tLeft, v0, v1)
    flat(tLeft + tagW, tLeft + tagW + mrg, v0, v1)
    if (qrW > 0 && textW > 0) flat(tLeft + qrW, txU0, v0, v1)
    if (textW > 0) {
      flat(txU0, txU1, v0, aMid - textH / 2)
      flat(txU0, txU1, aMid + textH / 2, v1)
    }
    if (extraPos.length > 0) {
      // Añade el tag al buffer compartido `extra` (detrás del interior de pared, si lo hay).
      const base = M0 + extra.length / 3
      for (const t of extraTris) tris.push(t + base)
      for (const v of extraPos) extra.push(v)
    }
  }

  // Ensambla (cáscara + cierre/hueco + tag).
  const positions = extra.length > 0
    ? (() => { const m = new Float32Array(out.length + extra.length); m.set(out, 0); m.set(extra, out.length); return m })()
    : out
  const indices = new Uint32Array(tris)

  // NORMALES COHERENTES: hace consistente el winding de TODO (anatomía+faldón+base/hueco+tag) por
  // flood-fill, y orienta GLOBAL hacia afuera (la anatomía es cúpula hacia +A → Σ(faceN·A)>0). Esto
  // arregla las "normales raras" en las costuras (computeVertexNormals del visor lee el winding).
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  g.setIndex(new THREE.BufferAttribute(indices, 1))
  // NORMALES COHERENTES por flood-fill + orientación global hacia afuera (anatomía = cúpula → +A).
  // (NO se cierran huecos: fillHoles tapaba la zona oclusal abierta del escaneo con un abanico = el
  // "tapado". El modelo muestra la superficie del escaneo; los huecos grandes son del escaneo.)
  repairNormals(g)
  let sA = 0
  for (let t = 0; t < idx.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2]
    const ux = positions[b * 3] - positions[a * 3], uy = positions[b * 3 + 1] - positions[a * 3 + 1], uz = positions[b * 3 + 2] - positions[a * 3 + 2]
    const vx = positions[c * 3] - positions[a * 3], vy = positions[c * 3 + 1] - positions[a * 3 + 1], vz = positions[c * 3 + 2] - positions[a * 3 + 2]
    sA += (uy * vz - uz * vy) * A.x + (uz * vx - ux * vz) * A.y + (ux * vy - uy * vx) * A.z
  }
  if (sA < 0) for (let t = 0; t < indices.length; t += 3) { const sw = indices[t + 1]; indices[t + 1] = indices[t + 2]; indices[t + 2] = sw }

  return { positions, indices, shape: useHorseshoe ? 'horseshoe' : 'solid' }
}

/** Resamplea un polígono CERRADO a `n` puntos equiespaciados en longitud de arco. */
function resampleClosed2D(poly: THREE.Vector2[], n: number): THREE.Vector2[] {
  const L = poly.length
  const seg: number[] = []
  let total = 0
  for (let i = 0; i < L; i++) { const d = poly[i].distanceTo(poly[(i + 1) % L]); seg.push(d); total += d }
  if (total < 1e-6 || n < 3) return poly.map((p) => p.clone())
  const step = total / n
  const res: THREE.Vector2[] = []
  let i = 0, acc = 0
  for (let k = 0; k < n; k++) {
    const target = k * step
    while (i < L - 1 && acc + seg[i] < target) { acc += seg[i]; i++ }
    const lt = seg[i] > 1e-9 ? (target - acc) / seg[i] : 0
    const a = poly[i], b = poly[(i + 1) % L]
    res.push(new THREE.Vector2(a.x + (b.x - a.x) * lt, a.y + (b.y - a.y) * lt))
  }
  return res
}

/** Taubin (λ/μ) sobre un polígono CERRADO 2D: suaviza sin encoger. In place. */
function taubinSmooth2D(poly: THREE.Vector2[], passes: number): void {
  const n = poly.length
  if (n < 3) return
  const step = (f: number): void => {
    const sm = poly.map((p, i) => {
      const a = poly[(i - 1 + n) % n], b = poly[(i + 1) % n]
      return new THREE.Vector2(p.x + f * ((a.x + b.x) * 0.5 - p.x), p.y + f * ((a.y + b.y) * 0.5 - p.y))
    })
    for (let i = 0; i < n; i++) poly[i].copy(sm[i])
  }
  for (let p = 0; p < passes; p++) { step(0.62); step(-0.64) }
}

/** Taubin (λ/μ) sobre un array escalar CÍCLICO (la altura del borde superior). In place. */
function taubinSmooth1D(arr: number[], passes: number): void {
  const n = arr.length
  if (n < 3) return
  const step = (f: number): void => {
    const sm = arr.map((v, i) => v + f * ((arr[(i - 1 + n) % n] + arr[(i + 1) % n]) * 0.5 - v))
    for (let i = 0; i < n; i++) arr[i] = sm[i]
  }
  for (let p = 0; p < passes; p++) { step(0.62); step(-0.64) }
}

/** Resamplea un polígono CERRADO + un escalar paralelo (altura) a `n` puntos equiespaciados en arco. */
function resampleClosedWH(poly: THREE.Vector2[], h: number[], n: number): { pts: THREE.Vector2[]; hs: number[] } {
  const L = poly.length
  const seg: number[] = []
  let total = 0
  for (let i = 0; i < L; i++) { const d = poly[i].distanceTo(poly[(i + 1) % L]); seg.push(d); total += d }
  if (total < 1e-6 || n < 3) return { pts: poly.map((p) => p.clone()), hs: h.slice() }
  const step = total / n
  const pts: THREE.Vector2[] = []
  const hs: number[] = []
  let i = 0, acc = 0
  for (let k = 0; k < n; k++) {
    const target = k * step
    while (i < L - 1 && acc + seg[i] < target) { acc += seg[i]; i++ }
    const lt = seg[i] > 1e-9 ? (target - acc) / seg[i] : 0
    const a = poly[i], b = poly[(i + 1) % L]
    pts.push(new THREE.Vector2(a.x + (b.x - a.x) * lt, a.y + (b.y - a.y) * lt))
    hs.push(h[i] + (h[(i + 1) % L] - h[i]) * lt)
  }
  return { pts, hs }
}

/** Contorno LISO del zócalo: resamplea el footprint a una curva limpia, la suaviza (Taubin) y la
 *  ENSANCHA hacia afuera `expand` mm → falda amplia y curva, no las púas del escaneo. */
function smoothArchOutline(rim2D: THREE.Vector2[], expand: number, n: number, passes: number): THREE.Vector2[] {
  const rs = resampleClosed2D(rim2D, n)
  taubinSmooth2D(rs, passes)
  return expand > 0 ? insetPolygon(rs, -expand) : rs // dist negativo = hacia AFUERA
}

/** Suma de normales de cara proyectada en A; sirve para orientar escaneos abiertos hacia el bulk. */
function faceNormalDotAxis(positions: Float32Array, indices: ArrayLike<number>, A: THREE.Vector3): number {
  let s = 0
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2]
    const ux = positions[b * 3] - positions[a * 3], uy = positions[b * 3 + 1] - positions[a * 3 + 1], uz = positions[b * 3 + 2] - positions[a * 3 + 2]
    const vx = positions[c * 3] - positions[a * 3], vy = positions[c * 3 + 1] - positions[a * 3 + 1], vz = positions[c * 3 + 2] - positions[a * 3 + 2]
    s += (uy * vz - uz * vy) * A.x + (uz * vx - ux * vz) * A.y + (ux * vy - uy * vx) * A.z
  }
  return s
}

function compactScanComponents(pos: Float32Array, idx: Uint32Array): { positions: Float32Array; indices: Uint32Array } {
  const V = pos.length / 3
  const triCount = Math.floor(idx.length / 3)
  if (V === 0 || triCount === 0) return { positions: pos, indices: idx }

  const parent = new Int32Array(V)
  for (let i = 0; i < V; i++) parent[i] = i
  const find = (a: number): number => {
    while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a] }
    return a
  }
  const union = (a: number, b: number): void => {
    const ra = find(a), rb = find(b)
    if (ra !== rb) parent[ra] = rb
  }
  for (let t = 0; t < idx.length; t += 3) {
    union(idx[t], idx[t + 1])
    union(idx[t + 1], idx[t + 2])
  }

  const trisByRoot = new Map<number, number>()
  let largest = 0
  for (let t = 0; t < idx.length; t += 3) {
    const r = find(idx[t])
    const n = (trisByRoot.get(r) ?? 0) + 1
    trisByRoot.set(r, n)
    largest = Math.max(largest, n)
  }
  const minKeep = Math.max(2, Math.ceil(largest * 0.03))
  const keepRoot = new Set<number>()
  for (const [r, n] of trisByRoot) if (n === largest || n >= minKeep) keepRoot.add(r)
  if (keepRoot.size === trisByRoot.size) return { positions: pos, indices: idx }

  const kept: number[] = []
  for (let t = 0; t < idx.length; t += 3) {
    if (!keepRoot.has(find(idx[t]))) continue
    kept.push(idx[t], idx[t + 1], idx[t + 2])
  }
  const remap = new Int32Array(V).fill(-1)
  let next = 0
  for (const v of kept) if (remap[v] < 0) remap[v] = next++
  const positions = new Float32Array(next * 3)
  for (let v = 0; v < V; v++) {
    const m = remap[v]
    if (m < 0) continue
    positions[m * 3] = pos[v * 3]
    positions[m * 3 + 1] = pos[v * 3 + 1]
    positions[m * 3 + 2] = pos[v * 3 + 2]
  }
  const indices = new Uint32Array(kept.length)
  for (let i = 0; i < kept.length; i++) indices[i] = remap[kept[i]]
  return { positions, indices }
}

function prepareShellScan(pos: Float32Array, idx: Uint32Array): { positions: Float32Array; indices: Uint32Array } {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1))
  repairNormals(g)
  const repaired = new Uint32Array(g.getIndex()!.array as ArrayLike<number>)
  return compactScanComponents(pos, repaired)
}

function capNormalToRaw(raw: Float32Array, smooth: Float32Array, i: number, maxAngleRad: number): [number, number, number] {
  let rx = raw[i * 3], ry = raw[i * 3 + 1], rz = raw[i * 3 + 2]
  let sx = smooth[i * 3], sy = smooth[i * 3 + 1], sz = smooth[i * 3 + 2]
  const sLen = Math.hypot(sx, sy, sz)
  if (sLen < 1e-12) return [rx, ry, rz]
  sx /= sLen; sy /= sLen; sz /= sLen
  const rLen = Math.hypot(rx, ry, rz)
  if (rLen < 1e-12) return [sx, sy, sz]
  rx /= rLen; ry /= rLen; rz /= rLen
  const dot = Math.max(-1, Math.min(1, rx * sx + ry * sy + rz * sz))
  const cosMax = Math.cos(maxAngleRad)
  if (dot >= cosMax) return [sx, sy, sz]

  let tx = sx - rx * dot
  let ty = sy - ry * dot
  let tz = sz - rz * dot
  const tLen = Math.hypot(tx, ty, tz)
  if (tLen < 1e-12) return [rx, ry, rz]
  tx /= tLen; ty /= tLen; tz /= tLen
  const sinMax = Math.sin(maxAngleRad)
  return [rx * cosMax + tx * sinMax, ry * cosMax + ty * sinMax, rz * cosMax + tz * sinMax]
}

/**
 * MODELO HUECO directo: no intenta cerrar un solido ruidoso. Duplica el escaneo hacia adentro
 * por normales (pared uniforme), baja paredes lisas a un plano base y deja una boca inferior
 * limpia para drenaje mediante un anillo entre contornos suavizados. El fondo no depende de
 * earcut sobre el borde dental.
 */
export function buildModelShellSmooth(pos: Float32Array, idx: Uint32Array, opts: ModelBaseOpts): BuiltSolid | null {
  const scan = prepareShellScan(pos, idx)
  const srcPos = scan.positions
  const srcIdx = scan.indices
  const N = srcPos.length / 3
  const loop = largestBoundaryLoop(srcIdx, N)
  if (loop.length < 3) return null
  const L = loop.length

  const nrm = new THREE.Vector3()
  const R = new THREE.Vector3()
  for (let k = 0; k < L; k++) {
    const i = loop[k], j = loop[(k + 1) % L]
    nrm.x += (srcPos[i * 3 + 1] - srcPos[j * 3 + 1]) * (srcPos[i * 3 + 2] + srcPos[j * 3 + 2])
    nrm.y += (srcPos[i * 3 + 2] - srcPos[j * 3 + 2]) * (srcPos[i * 3] + srcPos[j * 3])
    nrm.z += (srcPos[i * 3] - srcPos[j * 3]) * (srcPos[i * 3 + 1] + srcPos[j * 3 + 1])
    R.x += srcPos[i * 3]; R.y += srcPos[i * 3 + 1]; R.z += srcPos[i * 3 + 2]
  }
  R.multiplyScalar(1 / L)
  if (nrm.lengthSq() < 1e-12) nrm.copy(opts.axis ?? new THREE.Vector3(0, 1, 0))
  nrm.normalize()
  const C = new THREE.Vector3()
  for (let i = 0; i < N; i++) { C.x += srcPos[i * 3]; C.y += srcPos[i * 3 + 1]; C.z += srcPos[i * 3 + 2] }
  C.multiplyScalar(1 / N)
  const A = opts.axis && opts.axis.lengthSq() > 1e-9 ? opts.axis.clone().normalize() : nrm.clone()
  if (C.clone().sub(R).dot(A) < 0) A.negate()

  const P = new Float32Array(srcPos)
  const passes = Math.max(0, Math.round(opts.borderSmooth ?? 8))
  const taubinStep = (factor: number): void => {
    const sm = new Float32Array(L * 3)
    for (let k = 0; k < L; k++) {
      const v = loop[k], a = loop[(k - 1 + L) % L], b = loop[(k + 1) % L]
      for (let c = 0; c < 3; c++) sm[k * 3 + c] = P[v * 3 + c] + factor * ((P[a * 3 + c] + P[b * 3 + c]) * 0.5 - P[v * 3 + c])
    }
    for (let k = 0; k < L; k++) { const v = loop[k]; P[v * 3] = sm[k * 3]; P[v * 3 + 1] = sm[k * 3 + 1]; P[v * 3 + 2] = sm[k * 3 + 2] }
  }
  for (let p = 0; p < passes; p++) { taubinStep(0.62); taubinStep(-0.64) }

  const scanGeo = new THREE.BufferGeometry()
  scanGeo.setAttribute('position', new THREE.BufferAttribute(P, 3))
  scanGeo.setIndex(new THREE.BufferAttribute(new Uint32Array(srcIdx), 1))
  repairNormals(scanGeo)
  const repaired = Array.from((scanGeo.getIndex()!.array as ArrayLike<number>))
  if (faceNormalDotAxis(P, repaired, A) < 0) {
    for (let t = 0; t < repaired.length; t += 3) { const sw = repaired[t + 1]; repaired[t + 1] = repaired[t + 2]; repaired[t + 2] = sw }
  }
  const scanIdx = new Uint32Array(repaired)
  scanGeo.setIndex(new THREE.BufferAttribute(scanIdx, 1))
  scanGeo.computeVertexNormals()
  const rawNormals = scanGeo.getAttribute('normal').array as Float32Array
  const normalPasses = Math.max(2, Math.min(10, Math.round((opts.borderSmooth ?? 8) * 0.75)))
  const normals = smoothVertexNormals(scanGeo, normalPasses)

  const up = Math.abs(A.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)
  const e1 = new THREE.Vector3().crossVectors(A, up).normalize()
  const e2 = new THREE.Vector3().crossVectors(A, e1).normalize()
  const projP = (x: number, y: number, z: number): THREE.Vector2 => new THREE.Vector2(x * e1.x + y * e1.y + z * e1.z, x * e2.x + y * e2.y + z * e2.z)
  const heightP = (x: number, y: number, z: number): number => x * A.x + y * A.y + z * A.z
  const toW = (x: number, y: number, h: number): [number, number, number] => [
    e1.x * x + e2.x * y + A.x * h, e1.y * x + e2.y * y + A.y * h, e1.z * x + e2.z * y + A.z * h
  ]

  const rim2D = loop.map((vi) => projP(P[vi * 3], P[vi * 3 + 1], P[vi * 3 + 2]))
  let minH = Infinity
  for (const vi of loop) minH = Math.min(minH, heightP(P[vi * 3], P[vi * 3 + 1], P[vi * 3 + 2]))
  const baseH = minH - Math.max(0.1, opts.baseHeight)
  const wall = Math.max(0.4, Math.min(opts.wallThickness ?? 2, Math.max(0.5, opts.baseHeight - 0.25)))

  const sp = Math.max(passes, 8)
  const out2D = rim2D.map((p) => p.clone())
  const outH = loop.map((vi) => heightP(P[vi * 3], P[vi * 3 + 1], P[vi * 3 + 2]))
  taubinSmooth2D(out2D, sp)
  taubinSmooth1D(outH, sp)
  const expand = Math.max(0, opts.expand ?? 1.5)
  const outer2D = expand > 0 ? insetPolygon(out2D, -expand) : out2D
  const inner2D = insetPolygon(outer2D, wall)
  const M = outer2D.length

  const verts: number[] = Array.from(P)
  const innerScan = verts.length / 3
  for (let i = 0; i < N; i++) {
    const n = capNormalToRaw(rawNormals, normals, i, Math.PI / 3)
    verts.push(P[i * 3] - n[0] * wall, P[i * 3 + 1] - n[1] * wall, P[i * 3 + 2] - n[2] * wall)
  }
  const innerH = loop.map((vi) => heightP(verts[(innerScan + vi) * 3], verts[(innerScan + vi) * 3 + 1], verts[(innerScan + vi) * 3 + 2]))
  taubinSmooth1D(innerH, sp)

  const outerTop = verts.length / 3
  for (let k = 0; k < M; k++) { const w = toW(outer2D[k].x, outer2D[k].y, outH[k]); verts.push(w[0], w[1], w[2]) }
  const outerBot = verts.length / 3
  for (let k = 0; k < M; k++) { const w = toW(outer2D[k].x, outer2D[k].y, baseH); verts.push(w[0], w[1], w[2]) }
  const innerTop = verts.length / 3
  for (let k = 0; k < M; k++) { const w = toW(inner2D[k].x, inner2D[k].y, innerH[k]); verts.push(w[0], w[1], w[2]) }
  const innerBot = verts.length / 3
  for (let k = 0; k < M; k++) { const w = toW(inner2D[k].x, inner2D[k].y, baseH); verts.push(w[0], w[1], w[2]) }

  const tris: number[] = []
  for (let t = 0; t < scanIdx.length; t += 3) tris.push(scanIdx[t], scanIdx[t + 1], scanIdx[t + 2])
  for (let t = 0; t < scanIdx.length; t += 3) tris.push(innerScan + scanIdx[t], innerScan + scanIdx[t + 2], innerScan + scanIdx[t + 1])

  const quad = (a: number, b: number, c: number, d: number): void => { tris.push(a, b, c, a, c, d) }
  for (let k = 0; k < M; k++) {
    const k1 = (k + 1) % M
    quad(loop[k], loop[k1], outerTop + k1, outerTop + k)
    quad(outerTop + k, outerTop + k1, outerBot + k1, outerBot + k)
    quad(innerScan + loop[k1], innerScan + loop[k], innerTop + k, innerTop + k1)
    quad(innerTop + k1, innerTop + k, innerBot + k, innerBot + k1)
    if (opts.shellBottom !== 'closed') quad(outerBot + k, outerBot + k1, innerBot + k1, innerBot + k)
  }

  if (opts.shellBottom === 'closed') {
    for (const f of THREE.ShapeUtils.triangulateShape(outer2D, [])) tris.push(outerBot + f[0], outerBot + f[1], outerBot + f[2])
    for (const f of THREE.ShapeUtils.triangulateShape(inner2D, [])) tris.push(innerBot + f[2], innerBot + f[1], innerBot + f[0])
  }

  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(verts), 3))
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(tris), 1))
  repairNormals(g)
  const positions = g.getAttribute('position').array as Float32Array
  const indices = (g.getIndex()!.array as Uint32Array)
  if (faceNormalDotAxis(positions, indices, A) < 0) {
    for (let t = 0; t < indices.length; t += 3) { const sw = indices[t + 1]; indices[t + 1] = indices[t + 2]; indices[t + 2] = sw }
  }
  return { positions, indices, shape: opts.shape ?? 'horseshoe' }
}

/**
 * ZÓCALO LISO que sigue el contorno. En vez de extruir el rim DENTADO (paredes plegadas, lo que
 * salía "roto"), genera un contorno LISO (resampleado + suavizado + ensanchado) y SUELDA el rim del
 * escaneo a ese contorno con una REPISA (banda anular por zipper alineado por arco → robusta, sin
 * exigir que el contorno encierre al rim, que es lo que rompía el zócalo viejo con earcut+hueco).
 * Las paredes cuelgan del contorno LISO → lisas. El fondo se cierra: 'solid' = earcut del contorno
 * (limpio → seguro); 'horseshoe' = banda en U (split, lengua abierta). 100% aditivo, sin booleanos.
 */
export function buildModelSocleSmooth(pos: Float32Array, idx: Uint32Array, opts: ModelBaseOpts): BuiltSolid | null {
  const N = pos.length / 3
  const loop = largestBoundaryLoop(idx, N)
  if (loop.length < 3) return null
  const L = loop.length

  // --- Eje vertical robusto (Newell del borde hacia el bulk) ---
  const nrm = new THREE.Vector3()
  const R = new THREE.Vector3()
  for (let k = 0; k < L; k++) {
    const i = loop[k], j = loop[(k + 1) % L]
    nrm.x += (pos[i * 3 + 1] - pos[j * 3 + 1]) * (pos[i * 3 + 2] + pos[j * 3 + 2])
    nrm.y += (pos[i * 3 + 2] - pos[j * 3 + 2]) * (pos[i * 3] + pos[j * 3])
    nrm.z += (pos[i * 3] - pos[j * 3]) * (pos[i * 3 + 1] + pos[j * 3 + 1])
    R.x += pos[i * 3]; R.y += pos[i * 3 + 1]; R.z += pos[i * 3 + 2]
  }
  R.multiplyScalar(1 / L)
  if (nrm.lengthSq() < 1e-12) nrm.copy(opts.axis ?? new THREE.Vector3(0, 1, 0))
  nrm.normalize()
  const C = new THREE.Vector3()
  for (let i = 0; i < N; i++) { C.x += pos[i * 3]; C.y += pos[i * 3 + 1]; C.z += pos[i * 3 + 2] }
  C.multiplyScalar(1 / N)
  const A = opts.axis && opts.axis.lengthSq() > 1e-9 ? opts.axis.clone().normalize() : nrm.clone()
  if (C.clone().sub(R).dot(A) < 0) A.negate()

  // P = copia mutable; suaviza el rim del escaneo IN PLACE (Taubin) → la repisa casa con la malla.
  const P = new Float32Array(pos)
  const passes = Math.max(0, Math.round(opts.borderSmooth ?? 8))
  const taubinStep = (factor: number): void => {
    const sm = new Float32Array(L * 3)
    for (let k = 0; k < L; k++) {
      const v = loop[k], a = loop[(k - 1 + L) % L], b = loop[(k + 1) % L]
      for (let c = 0; c < 3; c++) sm[k * 3 + c] = P[v * 3 + c] + factor * ((P[a * 3 + c] + P[b * 3 + c]) * 0.5 - P[v * 3 + c])
    }
    for (let k = 0; k < L; k++) { const v = loop[k]; P[v * 3] = sm[k * 3]; P[v * 3 + 1] = sm[k * 3 + 1]; P[v * 3 + 2] = sm[k * 3 + 2] }
  }
  for (let p = 0; p < passes; p++) { taubinStep(0.62); taubinStep(-0.64) }

  // Marco ⊥A + proyección del rim.
  const up = Math.abs(A.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)
  const e1 = new THREE.Vector3().crossVectors(A, up).normalize()
  const e2 = new THREE.Vector3().crossVectors(A, e1).normalize()
  const proj = (vi: number): THREE.Vector2 =>
    new THREE.Vector2(P[vi * 3] * e1.x + P[vi * 3 + 1] * e1.y + P[vi * 3 + 2] * e1.z, P[vi * 3] * e2.x + P[vi * 3 + 1] * e2.y + P[vi * 3 + 2] * e2.z)
  const heightOf = (vi: number): number => P[vi * 3] * A.x + P[vi * 3 + 1] * A.y + P[vi * 3 + 2] * A.z
  const rim2D = loop.map(proj)
  let minH = Infinity
  for (const vi of loop) minH = Math.min(minH, heightOf(vi))
  const baseH = minH - Math.max(0.1, opts.baseHeight)

  // --- CURVA del zócalo = DUPLICADO 1:1 del borde, limpiado ---
  // (Idea del usuario.) En vez de RESAMPLEAR a otro nº de puntos —lo que desalineaba el zipper y
  // dejaba huecos— se DUPLICA el rim vértice-a-vértice (mismo L), se SUAVIZA (Taubin) y se ENSANCHA.
  // Así cada vértice del rim tiene EXACTAMENTE su pareja en la curva → la repisa es una banda 1:1
  // sin costura/zipper → soldadura limpia y sin huecos. La curva "sigue todo el contorno" porque ES
  // el contorno (suavizado). La ALTURA se duplica del margen y se suaviza → la pared cae recta.
  const expand = Math.max(0, opts.expand ?? 1.5)
  const sp = Math.max(passes, 8)
  const out2D = rim2D.map((p) => p.clone())
  const outH = loop.map((vi) => heightOf(vi))
  taubinSmooth2D(out2D, sp)
  taubinSmooth1D(outH, sp)
  const outline2D = expand > 0 ? insetPolygon(out2D, -expand) : out2D // dist negativo = hacia afuera
  const M = outline2D.length // == L (1:1 con el rim)

  // --- Vértices: escaneo (P) + contorno arriba (a la altura del margen) + contorno abajo (baseH) ---
  const verts: number[] = Array.from(P)
  const toW = (x: number, y: number, h: number): [number, number, number] => [
    e1.x * x + e2.x * y + A.x * h, e1.y * x + e2.y * y + A.y * h, e1.z * x + e2.z * y + A.z * h
  ]
  const topBase = verts.length / 3
  for (let k = 0; k < M; k++) { const w = toW(outline2D[k].x, outline2D[k].y, outH[k]); verts.push(w[0], w[1], w[2]) }
  const botBase = verts.length / 3
  for (let k = 0; k < M; k++) { const w = toW(outline2D[k].x, outline2D[k].y, baseH); verts.push(w[0], w[1], w[2]) }

  const tris: number[] = Array.from(idx) // dientes / escaneo

  // REPISA 1:1 (banda anular rim↔curva, SIN zipper): como la curva es el rim duplicado vértice-a-
  // vértice, cada quad une rim[k],rim[k+1] con curva[k+1],curva[k] → soldadura exacta, sin huecos.
  // Absorbe el desfase (suavizado + ensanche) en una banda fina. Winding libre (lo orienta repairNormals).
  for (let k = 0; k < L; k++) {
    const k1 = (k + 1) % L
    tris.push(loop[k], loop[k1], topBase + k1, loop[k], topBase + k1, topBase + k)
  }
  // PAREDES LISAS: contorno arriba → contorno abajo.
  for (let k = 0; k < M; k++) {
    const k1 = (k + 1) % M
    tris.push(topBase + k, topBase + k1, botBase + k1, topBase + k, botBase + k1, botBase + k)
  }

  // FONDO: 'solid' = earcut del contorno LISO (limpio → seguro); 'horseshoe' = banda en U (split).
  const shape = opts.shape ?? 'solid'
  let useHorseshoe = false
  const arcA: number[] = []
  const arcB: number[] = []
  if (shape === 'horseshoe') {
    // DECISIÓN sobre el contorno SIN ensanchar (`out2D`): el ensanche (Ancho) empuja el arco lingual
    // hacia la cavidad y la encoge → el centroide caería DENTRO del contorno expandido y el split se
    // rechazaría (cayendo a sólido = lengua tapada). `out2D` conserva la cavidad → detección correcta.
    // arcA/arcB indexan el anillo de base (botBase+k = contorno EXPANDIDO), 1:1 con out2D.
    let cx = 0, cy = 0
    for (const p of out2D) { cx += p.x; cy += p.y }
    cx /= M; cy /= M
    if (!pointInPoly(cx, cy, out2D)) {
      const ang = out2D.map((p) => Math.atan2(p.y - cy, p.x - cx))
      const order = [...ang.keys()].sort((a, b) => ang[a] - ang[b] || a - b)
      let gapBest = -1, gA = 0, gB = 0
      for (let s = 0; s < order.length; s++) {
        const i0 = order[s], i1 = order[(s + 1) % order.length]
        const d = s === order.length - 1 ? ang[i1] + Math.PI * 2 - ang[i0] : ang[i1] - ang[i0]
        if (d > gapBest) { gapBest = d; gA = i0; gB = i1 }
      }
      const t1 = Math.min(gA, gB), t2 = Math.max(gA, gB)
      const span = t2 - t1
      if (gapBest >= (22 * Math.PI) / 180 && span >= M * 0.12 && M - span >= M * 0.12) {
        useHorseshoe = true
        for (let k = t1; k <= t2; k++) arcA.push(botBase + k)
        for (let k = t1; ; k--) { const kk = (k + M) % M; arcB.push(botBase + kk); if (kk === t2) break }
      }
    }
  }
  if (!useHorseshoe) {
    for (const f of THREE.ShapeUtils.triangulateShape(outline2D, [])) tris.push(botBase + f[0], botBase + f[1], botBase + f[2])
  } else {
    const d2 = (u: number, w: number): number => {
      const dx = verts[u * 3] - verts[w * 3], dy = verts[u * 3 + 1] - verts[w * 3 + 1], dz = verts[u * 3 + 2] - verts[w * 3 + 2]
      return dx * dx + dy * dy + dz * dz
    }
    const triU = (a: number, b: number, c: number): void => { if (a !== b && b !== c && a !== c) tris.push(a, b, c) }
    let i = 0, j = 0
    while (i < arcA.length - 1 || j < arcB.length - 1) {
      if (i >= arcA.length - 1) { triU(arcA[i], arcB[j], arcB[j + 1]); j++ }
      else if (j >= arcB.length - 1) { triU(arcA[i], arcA[i + 1], arcB[j]); i++ }
      else if (d2(arcA[i + 1], arcB[j]) <= d2(arcA[i], arcB[j + 1])) { triU(arcA[i], arcA[i + 1], arcB[j]); i++ }
      else { triU(arcA[i], arcB[j], arcB[j + 1]); j++ }
    }
  }

  // Ensambla + normales coherentes (flood-fill). Luego CIERRA huecos pequeños del escaneo (el margen
  // ya está soldado; el cap omite un hueco grande/oclusal → no tapa los dientes como el #76) para
  // acercar a watertight (lo necesita el refuerzo TPMS). Por último, orienta global hacia afuera.
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(verts), 3))
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(tris), 1))
  repairNormals(g)
  const cap = opts.closeHoles ?? 120
  if (cap > 0) fillHoles(g, cap)
  const positions = g.getAttribute('position').array as Float32Array
  const indexAttr = g.getIndex()
  const indices = (indexAttr ? indexAttr.array : new Uint32Array(tris)) as Uint32Array
  let sA = 0
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2]
    const ux = positions[b * 3] - positions[a * 3], uy = positions[b * 3 + 1] - positions[a * 3 + 1], uz = positions[b * 3 + 2] - positions[a * 3 + 2]
    const vx = positions[c * 3] - positions[a * 3], vy = positions[c * 3 + 1] - positions[a * 3 + 1], vz = positions[c * 3 + 2] - positions[a * 3 + 2]
    sA += (uy * vz - uz * vy) * A.x + (uz * vx - ux * vz) * A.y + (ux * vy - uy * vx) * A.z
  }
  if (sA < 0) for (let t = 0; t < indices.length; t += 3) { const sw = indices[t + 1]; indices[t + 1] = indices[t + 2]; indices[t + 2] = sw }
  return { positions, indices, shape: useHorseshoe ? 'horseshoe' : 'solid' }
}

/**
 * EXPERIMENTAL (no cableado en la UI): zócalo de estudio de tamaño fijo con cavidad hueca + QR
 * gigante en el techo. La app usa `buildModelBase` (base que sigue el borde). Se conserva con su
 * test como base para un futuro "zócalo estándar"; revisar antes de exponerlo en la UI.
 */
export function buildModelSocle(pos: Float32Array, idx: Uint32Array, opts: ModelSocleOpts): BuiltSolid | null {
  const N = pos.length / 3
  const loop = largestBoundaryLoop(idx, N)
  if (loop.length < 3) return null
  const L = loop.length

  // Eje vertical robusto (Newell del borde orientado hacia el bulk), igual que la base.
  const nrm = new THREE.Vector3()
  const R = new THREE.Vector3()
  for (let k = 0; k < L; k++) {
    const i = loop[k], j = loop[(k + 1) % L]
    const cx = pos[i * 3], cy = pos[i * 3 + 1], cz = pos[i * 3 + 2]
    const dx = pos[j * 3], dy = pos[j * 3 + 1], dz = pos[j * 3 + 2]
    nrm.x += (cy - dy) * (cz + dz)
    nrm.y += (cz - dz) * (cx + dx)
    nrm.z += (cx - dx) * (cy + dy)
    R.x += cx; R.y += cy; R.z += cz
  }
  R.multiplyScalar(1 / L)
  if (nrm.lengthSq() < 1e-12) nrm.copy(opts.axis ?? new THREE.Vector3(0, 1, 0))
  nrm.normalize()
  const C = new THREE.Vector3()
  for (let i = 0; i < N; i++) { C.x += pos[i * 3]; C.y += pos[i * 3 + 1]; C.z += pos[i * 3 + 2] }
  C.multiplyScalar(1 / N)
  const A = nrm.clone()
  if (C.clone().sub(R).dot(A) < 0) A.negate()

  // Salida dinámica + suavizado del borde.
  const outPos: number[] = Array.from(pos)
  const passes = Math.max(0, Math.round(opts.borderSmooth ?? 6))
  for (let p = 0; p < passes; p++) {
    const sm = new Float32Array(L * 3)
    for (let k = 0; k < L; k++) {
      const v = loop[k], a = loop[(k - 1 + L) % L], b = loop[(k + 1) % L]
      for (let c = 0; c < 3; c++) sm[k * 3 + c] = outPos[v * 3 + c] * 0.5 + (outPos[a * 3 + c] + outPos[b * 3 + c]) * 0.25
    }
    for (let k = 0; k < L; k++) { const v = loop[k]; outPos[v * 3] = sm[k * 3]; outPos[v * 3 + 1] = sm[k * 3 + 1]; outPos[v * 3 + 2] = sm[k * 3 + 2] }
  }

  // Base ortonormal ⊥A + proyección 2D del borde.
  const up = Math.abs(A.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)
  const e1 = new THREE.Vector3().crossVectors(A, up).normalize()
  const e2 = new THREE.Vector3().crossVectors(A, e1).normalize()
  const proj = (vi: number): THREE.Vector2 =>
    new THREE.Vector2(
      outPos[vi * 3] * e1.x + outPos[vi * 3 + 1] * e1.y + outPos[vi * 3 + 2] * e1.z,
      outPos[vi * 3] * e2.x + outPos[vi * 3 + 1] * e2.y + outPos[vi * 3 + 2] * e2.z
    )
  const heightAlong = (vi: number): number => outPos[vi * 3] * A.x + outPos[vi * 3 + 1] * A.y + outPos[vi * 3 + 2] * A.z

  const rim2D = loop.map(proj)
  let minu = Infinity, maxu = -Infinity, minv = Infinity, maxv = -Infinity
  for (const p of rim2D) { minu = Math.min(minu, p.x); maxu = Math.max(maxu, p.x); minv = Math.min(minv, p.y); maxv = Math.max(maxv, p.y) }
  const ocx = (minu + maxu) / 2
  const ocy = (minv + maxv) / 2
  // Tamaño ESTÁNDAR fijo, expandido solo si el arco no cabe (+ margen). Forma TRIMEADA
  // (octágono) = silueta clásica de modelo de estudio recortado.
  const margin = 8
  const W = Math.max(opts.width, maxu - minu + 2 * margin)
  const D = Math.max(opts.depth, maxv - minv + 2 * margin)
  const chamfer = Math.max(2, Math.min(opts.corner, Math.min(W, D) / 2 - 2))
  const outline2D = trimmedRectOutline(ocx, ocy, W, D, chamfer)
  const M = outline2D.length

  let minH = Infinity
  for (const vi of loop) minH = Math.min(minH, heightAlong(vi))
  const zTop = minH
  const zBot = minH - Math.max(3, opts.height)
  // HUECO: la cara inferior se RESECA. El "techo" de la cavidad (donde va el QR) queda a
  // `wall` por debajo del borde superior; debajo hay una CAVIDAD ABIERTA → zócalo hueco.
  const wall = Math.max(1.5, Math.min(opts.wall ?? 3, zTop - zBot - 1.5))
  const zFloor = zTop - wall

  const toWorld = (u: number, v: number, h: number): [number, number, number] => [
    e1.x * u + e2.x * v + A.x * h,
    e1.y * u + e2.y * v + A.y * h,
    e1.z * u + e2.z * v + A.z * h
  ]
  const ring = (h: number): number => {
    const s = outPos.length / 3
    for (const p of outline2D) { const w = toWorld(p.x, p.y, h); outPos.push(w[0], w[1], w[2]) }
    return s
  }
  const outerTop = ring(zTop)
  const outerFloor = ring(zFloor)
  const outerBot = ring(zBot)

  const tris: number[] = Array.from(idx)
  const ccwUp = new THREE.Vector3().crossVectors(e1, e2).dot(A) > 0 // ¿CCW(e1,e2) mira +A?

  // REPISA: suelda el borde de la malla al contorno superior (earcut con el rim como
  // HUECO, sentido opuesto). Mira ARRIBA (+A).
  const outlineCCW = signedArea2D(outline2D) > 0
  const rimCCW = signedArea2D(rim2D) > 0
  const holeLoop = rimCCW === outlineCCW ? loop.slice().reverse() : loop.slice()
  const holeRim2D = holeLoop.map(proj)
  for (const f of THREE.ShapeUtils.triangulateShape(outline2D, [holeRim2D])) {
    const map = (ix: number): number => (ix < M ? outerTop + ix : holeLoop[ix - M])
    const a = map(f[0]), b = map(f[1]), c = map(f[2])
    if (ccwUp) tris.push(a, b, c)
    else tris.push(a, c, b)
  }

  // PAREDES exteriores en dos tramos: superior (zTop→zFloor) y cavidad (zFloor→zBot).
  const wallBand = (r0: number, r1: number): void => {
    for (let k = 0; k < M; k++) {
      const a = r0 + k, b = r0 + ((k + 1) % M), ba = r1 + k, bb = r1 + ((k + 1) % M)
      if (outlineCCW) tris.push(a, b, bb, a, bb, ba)
      else tris.push(a, bb, b, a, ba, bb)
    }
  }
  wallBand(outerTop, outerFloor)
  wallBand(outerFloor, outerBot)

  // TECHO de la cavidad: contorno relleno a zFloor, mira ABAJO (−A) hacia la cavidad.
  // La cavidad (zFloor→zBot) queda ABIERTA por abajo → el zócalo es HUECO y apoya en el
  // reborde inferior. (Drenaje del hueco superior = agujero central, iteración siguiente.)
  for (const f of THREE.ShapeUtils.triangulateShape(outline2D, [])) {
    const a = outerFloor + f[0], b = outerFloor + f[1], c = outerFloor + f[2]
    if (ccwUp) tris.push(a, c, b)
    else tris.push(a, b, c)
  }

  // QR GIGANTE centrado en el TECHO de la cavidad, en relieve hacia la cavidad (−A):
  // SUSTITUYE el panal como refuerzo y queda escaneable mirando la cara inferior. SIN logo.
  if (opts.qr) {
    const qrSize = Math.min(W, D) * 0.7
    const { pos: qpos, tris: qtris } = qrReliefBoxesAt(ocx, ocy, qrSize, e1, e2, A, zFloor, { ...opts.qr, clearCenterFrac: 0 })
    const off = outPos.length / 3
    for (let t = 0; t < qpos.length; t++) outPos.push(qpos[t])
    for (const t of qtris) tris.push(t + off)
  }

  return { positions: new Float32Array(outPos), indices: new Uint32Array(tris) }
}
