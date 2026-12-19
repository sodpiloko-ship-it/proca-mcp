// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Mapas de altura: la pieza vista desde la fresa. Todo el fresado por dos caras y con
 *  inclinación fija se reduce a esto: en el marco del montaje la fresa llega por +Z, así que la
 *  superficie alcanzable es la altura máxima de la malla en cada celda.
 *
 *  Un mapa es { nx, ny, x0, y0, celda } más arreglos Float32Array de nx·ny. La celda (i, j) tiene
 *  su centro en (x0 + i·celda, y0 + j·celda). -Infinity = no hay nada. */

export const idx = (m, i, j) => j * m.nx + i
export const xDe = (m, i) => m.x0 + i * m.celda
export const yDe = (m, j) => m.y0 + j * m.celda

/** Rasteriza una malla. Devuelve la altura máxima (`arriba`) y mínima (`abajo`) por celda.
 *  `margen` son los milímetros libres alrededor (para el foso y los conectores). */
export function rasterizar(tri, celda, margen = 0, { conservador = false } = {}) {
  if (conservador) return rasterConservador(tri, celda, margen)
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity
  for (let i = 0; i < tri.length; i += 3) {
    if (tri[i] < minx) minx = tri[i]
    if (tri[i] > maxx) maxx = tri[i]
    if (tri[i + 1] < miny) miny = tri[i + 1]
    if (tri[i + 1] > maxy) maxy = tri[i + 1]
  }
  const m = Math.ceil(margen / celda) + 2
  const nx = Math.ceil((maxx - minx) / celda) + 1 + 2 * m
  const ny = Math.ceil((maxy - miny) / celda) + 1 + 2 * m
  const x0 = minx - m * celda, y0 = miny - m * celda
  const arriba = new Float32Array(nx * ny).fill(-Infinity)
  const abajo = new Float32Array(nx * ny).fill(Infinity)
  const E = 1e-7
  for (let p = 0; p < tri.length; p += 9) {
    const ax = tri[p], ay = tri[p + 1], az = tri[p + 2]
    const bx = tri[p + 3], by = tri[p + 4], bz = tri[p + 5]
    const cx = tri[p + 6], cy = tri[p + 7], cz = tri[p + 8]
    const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
    if (Math.abs(den) < 1e-14) continue // triángulo de canto: sus bordes los cubren los vecinos
    const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - x0) / celda))
    const i1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - x0) / celda))
    const j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - y0) / celda))
    const j1 = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - y0) / celda))
    for (let j = j0; j <= j1; j++) {
      const py = y0 + j * celda
      for (let i = i0; i <= i1; i++) {
        const px = x0 + i * celda
        const w0 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / den
        const w1 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / den
        const w2 = 1 - w0 - w1
        if (w0 < -E || w1 < -E || w2 < -E) continue
        const z = w0 * az + w1 * bz + w2 * cz
        const k = j * nx + i
        if (z > arriba[k]) arriba[k] = z
        if (z < abajo[k]) abajo[k] = z
      }
    }
  }
  return { nx, ny, x0, y0, celda, arriba, abajo }
}

/** Raster conservador: cada celda guarda la altura máxima (y mínima) de la malla en TODA su
 *  área, no sólo en su centro. Se muestrea al doble de resolución y se toma el extremo de la
 *  vecindad de media celda. Una trayectoria calculada sobre este mapa no invade la pieza por
 *  redondeo en planta; a cambio deja, como mucho, media celda de material en paredes empinadas. */
function rasterConservador(tri, celda, margen) {
  const f = rasterizar(tri, celda / 2, margen)
  const nx = (f.nx + 1) >> 1, ny = (f.ny + 1) >> 1
  const arriba = new Float32Array(nx * ny).fill(-Infinity), abajo = new Float32Array(nx * ny).fill(Infinity)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let hi = -Infinity, lo = Infinity
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const ii = 2 * i + di, jj = 2 * j + dj
      if (ii < 0 || jj < 0 || ii >= f.nx || jj >= f.ny) continue
      const q = jj * f.nx + ii
      if (f.arriba[q] > hi) hi = f.arriba[q]
      if (f.abajo[q] < lo) lo = f.abajo[q]
    }
    arriba[j * nx + i] = hi; abajo[j * nx + i] = lo
  }
  return { nx, ny, x0: f.x0, y0: f.y0, celda, arriba, abajo }
}

/** Máximo de A en un círculo de radio dado alrededor de cada celda: «¿qué es lo más alto cerca
 *  del mango de la fresa?». Se calcula sobre una malla reducida (máximo por bloque) para que sea
 *  rápido; el resultado cubre, como mucho, un bloque de más. */
export function filtroMaxDisco(m, A, radioMm) {
  const { nx, ny, celda } = m, p = Math.max(1, Math.round(0.15 / celda))
  const gx = Math.ceil(nx / p), gy = Math.ceil(ny / p), G = new Float32Array(gx * gy).fill(-Infinity)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const q = ((j / p) | 0) * gx + ((i / p) | 0), a = A[j * nx + i]; if (a > G[q]) G[q] = a }
  const n = Math.ceil(radioMm / (celda * p)), lim = (radioMm / (celda * p) + 0.75) ** 2, off = []
  for (let dj = -n; dj <= n; dj++) for (let di = -n; di <= n; di++) if (di * di + dj * dj <= lim) off.push(di, dj)
  const H = new Float32Array(gx * gy).fill(-Infinity)
  for (let j = 0; j < gy; j++) for (let i = 0; i < gx; i++) {
    const v = G[j * gx + i]
    if (v === -Infinity) continue
    for (let k = 0; k < off.length; k += 2) {
      const ii = i + off[k], jj = j + off[k + 1]
      if (ii < 0 || jj < 0 || ii >= gx || jj >= gy) continue
      if (v > H[jj * gx + ii]) H[jj * gx + ii] = v
    }
  }
  const C = new Float32Array(nx * ny)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) C[j * nx + i] = H[((j / p) | 0) * gx + ((i / p) | 0)]
  return C
}

/** Máximo de A en un cuadrado de lado 2·radio alrededor de cada celda (dos pasadas). */
export function filtroMax(m, A, radioMm) {
  const { nx, ny, celda } = m, n = Math.ceil(radioMm / celda), B = new Float32Array(nx * ny), C = new Float32Array(nx * ny)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let v = -Infinity
    for (let d = Math.max(0, i - n), fin = Math.min(nx - 1, i + n); d <= fin; d++) { const a = A[j * nx + d]; if (a > v) v = a }
    B[j * nx + i] = v
  }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let v = -Infinity
    for (let d = Math.max(0, j - n), fin = Math.min(ny - 1, j + n); d <= fin; d++) { const a = B[d * nx + i]; if (a > v) v = a }
    C[j * nx + i] = v
  }
  return C
}

/** Desplazamientos de una fresa de bola de radio r: tríos (di, dj, dz) con dz = √(r² − d²). */
export function bola(celda, r) {
  const n = Math.floor(r / celda + 1e-9), off = []
  for (let dj = -n; dj <= n; dj++) for (let di = -n; di <= n; di++) {
    const d2 = (di * di + dj * dj) * celda * celda
    if (d2 <= r * r + 1e-12) off.push(di, dj, Math.sqrt(Math.max(0, r * r - d2)))
  }
  return off
}

/** Altura del CENTRO de una bola de radio r que toca el objetivo T sin invadirlo (dilatación).
 *  Por construcción, una fresa cuyo centro va a esta altura o más arriba no corta por debajo de T. */
export function centroDeBola(m, T, r) {
  const { nx, ny, celda } = m, K = bola(celda, r), Z = new Float32Array(nx * ny).fill(-Infinity)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const t = T[j * nx + i]
    if (t === -Infinity) continue
    for (let k = 0; k < K.length; k += 3) {
      const ii = i + K[k], jj = j + K[k + 1]
      if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue
      const v = t + K[k + 2], q = jj * nx + ii
      if (v > Z[q]) Z[q] = v
    }
  }
  return Z
}

/** Superficie que deja una bola de radio r cuyo centro recorre Zc sobre las celdas de `mascara`
 *  (envolvente inferior de las bolas). +Infinity donde la fresa no llega. */
export function superficieDeBola(m, Zc, mascara, r) {
  const { nx, ny, celda } = m, K = bola(celda, r), P = new Float32Array(nx * ny).fill(Infinity)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const q0 = j * nx + i
    if (!mascara[q0] || !(Zc[q0] > -Infinity)) continue
    const c = Zc[q0]
    for (let k = 0; k < K.length; k += 3) {
      const ii = i + K[k], jj = j + K[k + 1]
      if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue
      const v = c - K[k + 2], q = jj * nx + ii
      if (v < P[q]) P[q] = v
    }
  }
  return P
}

/** Distancia (mm) de cada celda a la más cercana de `mascara`. Chaflán 3-4 en dos pasadas. */
export function distancia(m, mascara) {
  const { nx, ny, celda } = m, G = 1e9, D = new Float32Array(nx * ny)
  for (let k = 0; k < D.length; k++) D[k] = mascara[k] ? 0 : G
  const a = 1, b = Math.SQRT2
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i
    let d = D[k]
    if (i > 0) d = Math.min(d, D[k - 1] + a)
    if (j > 0) {
      d = Math.min(d, D[k - nx] + a)
      if (i > 0) d = Math.min(d, D[k - nx - 1] + b)
      if (i < nx - 1) d = Math.min(d, D[k - nx + 1] + b)
    }
    D[k] = d
  }
  for (let j = ny - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
    const k = j * nx + i
    let d = D[k]
    if (i < nx - 1) d = Math.min(d, D[k + 1] + a)
    if (j < ny - 1) {
      d = Math.min(d, D[k + nx] + a)
      if (i < nx - 1) d = Math.min(d, D[k + nx + 1] + b)
      if (i > 0) d = Math.min(d, D[k + nx - 1] + b)
    }
    D[k] = d
  }
  for (let k = 0; k < D.length; k++) D[k] *= celda
  return D
}

/** Lleva a cada celda el valor de la celda fuente más cercana (chaflán en dos pasadas).
 *  `fuentes` es una lista de índices y `valores` su valor. Devuelve { D (mm), V }. */
export function propagar(m, fuentes, valores) {
  const { nx, ny, celda } = m, G = 1e9, D = new Float32Array(nx * ny).fill(G), V = new Float32Array(nx * ny)
  fuentes.forEach((k, q) => { D[k] = 0; V[k] = valores[q] })
  const a = 1, b = Math.SQRT2
  const toma = (k, q, c) => { if (D[q] + c < D[k]) { D[k] = D[q] + c; V[k] = V[q] } }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i
    if (i > 0) toma(k, k - 1, a)
    if (j > 0) { toma(k, k - nx, a); if (i > 0) toma(k, k - nx - 1, b); if (i < nx - 1) toma(k, k - nx + 1, b) }
  }
  for (let j = ny - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
    const k = j * nx + i
    if (i < nx - 1) toma(k, k + 1, a)
    if (j < ny - 1) { toma(k, k + nx, a); if (i < nx - 1) toma(k, k + nx + 1, b); if (i > 0) toma(k, k + nx - 1, b) }
  }
  for (let k = 0; k < D.length; k++) D[k] *= celda
  return { D, V }
}

/** Celdas de la silueta que tocan el vacío (el ecuador visto desde la fresa). */
export function borde(m, silueta) {
  const { nx, ny } = m, out = []
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i
    if (!silueta[k]) continue
    if (i === 0 || j === 0 || i === nx - 1 || j === ny - 1 || !silueta[k - 1] || !silueta[k + 1] || !silueta[k - nx] || !silueta[k + nx]) out.push(k)
  }
  return out
}

/** Agua que retendría la superficie si lloviera sobre ella (mm³): mide qué tan cóncava es.
 *  Sirve para distinguir el asiento (una cavidad profunda) de la cara oclusal (fosas someras).
 *  Inundación por prioridad desde el borde de la silueta. */
export function aguaRetenida(m, altura) {
  const { nx, ny, celda } = m, N = nx * ny
  const nivel = new Float32Array(N).fill(Infinity), visto = new Uint8Array(N)
  const monton = [] // montículo mínimo de [nivel, celda]
  const subir = (n, k) => {
    monton.push([n, k])
    for (let i = monton.length - 1; i > 0;) {
      const p = (i - 1) >> 1
      if (monton[p][0] <= monton[i][0]) break
      [monton[p], monton[i]] = [monton[i], monton[p]]; i = p
    }
  }
  const sacar = () => {
    const tope = monton[0], fin = monton.pop()
    if (monton.length) {
      monton[0] = fin
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1
        let s = i
        if (l < monton.length && monton[l][0] < monton[s][0]) s = l
        if (r < monton.length && monton[r][0] < monton[s][0]) s = r
        if (s === i) break
        [monton[s], monton[i]] = [monton[i], monton[s]]; i = s
      }
    }
    return tope
  }
  const lleno = (k) => altura[k] > -Infinity
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i
    if (!lleno(k)) continue
    const orilla = i === 0 || j === 0 || i === nx - 1 || j === ny - 1 || !lleno(k - 1) || !lleno(k + 1) || !lleno(k - nx) || !lleno(k + nx)
    if (orilla) { visto[k] = 1; nivel[k] = altura[k]; subir(altura[k], k) }
  }
  let volumen = 0, hondo = 0
  while (monton.length) {
    const [n, k] = sacar()
    const i = k % nx, j = (k - i) / nx
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ii = i + di, jj = j + dj
      if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue
      const q = jj * nx + ii
      if (visto[q] || !lleno(q)) continue
      visto[q] = 1
      const nn = Math.max(n, altura[q])
      nivel[q] = nn
      const prof = nn - altura[q]
      if (prof > 0) { volumen += prof * celda * celda; if (prof > hondo) hondo = prof }
      subir(nn, q)
    }
  }
  return { volumen, hondo }
}
