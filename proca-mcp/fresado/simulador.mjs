// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Simulador de arranque de material. Verifica un programa sin máquina: barre la bola de la
 *  fresa a lo largo de cada movimiento sobre el tocho y compara lo que queda con la pieza.
 *
 *  No comparte el cálculo con el generador de trayectorias: usa otra malla de celdas y estampa la
 *  bola en su posición exacta. Sirve igual para un programa propio que para uno leído de otro CAM,
 *  mientras sus movimientos estén expresados en un montaje a lo largo del eje de la unidad.
 *
 *  El tocho es, por celda, el tramo de material entre `abajo` y `arriba` (marco del montaje de
 *  arriba). Las operaciones por arriba bajan `arriba`; las de abajo suben `abajo`. */
import { apl, mulM, tras, resta } from './geometria.mjs'
import { rasterizar, distancia } from './mapa.mjs'
import { montajes, mallaEnMontaje, tocho, aMontaje, porConector } from './trayectorias.mjs'

export function simularUnidad(lectura, disco, ops, fresasPorId, { celdaMm = 0.045, toleranciaMm = 0.05, conectores = [], anchoFosoMm = 3.4, rDesbaste = 1.0, avanceRapidoMmMin = 2700 } = {}) {
  const mt = montajes(lectura).arriba
  const ancho = anchoFosoMm
  const m = rasterizar(mallaEnMontaje(mt, lectura.mallaEnDisco), celdaMm, ancho + rDesbaste + 1.2)
  const { nx, ny, x0, y0, celda } = m, N = nx * ny
  const tc = tocho(mt, disco)
  const arriba = new Float32Array(N), abajo = new Float32Array(N)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    arriba[j * nx + i] = tc.arriba(x0 + i * celda, y0 + j * celda)
    abajo[j * nx + i] = tc.abajo(x0 + i * celda, y0 + j * celda)
  }
  const estampar = (x, y, z, r, haciaAbajo) => {
    const n = Math.ceil(r / celda)
    const ic = Math.round((x - x0) / celda), jc = Math.round((y - y0) / celda)
    for (let dj = -n; dj <= n; dj++) {
      const j = jc + dj
      if (j < 0 || j >= ny) continue
      const dy = y0 + j * celda - y
      for (let di = -n; di <= n; di++) {
        const i = ic + di
        if (i < 0 || i >= nx) continue
        const dx = x0 + i * celda - x, d2 = dx * dx + dy * dy
        if (d2 > r * r) continue
        const dz = Math.sqrt(r * r - d2), k = j * nx + i
        if (haciaAbajo) { const v = z + r - dz; if (v < arriba[k]) arriba[k] = v }
        else { const v = z - r + dz; if (v > abajo[k]) abajo[k] = v }
      }
    }
  }
  let rapidosEnMaterial = 0, minutos = 0, ajenas = 0
  const xMax = x0 + (nx - 1) * celda, yMax = y0 + (ny - 1) * celda
  const porFase = {}
  for (const op of ops) {
    // Las operaciones leídas de un programa no dicen de qué unidad son: se aplican todas las que
    // van a lo largo del eje de esta unidad (las demás pertenecen a unidades con otra inclinación).
    if (op.unidad !== undefined && op.unidad !== lectura.id) continue
    const f = fresasPorId[op.fresa], r = f.diametroMm / 2
    const Rel = mulM(mt.M, tras(op.montaje.M)), d = apl(mt.M, resta(op.montaje.o, mt.o))
    if (Math.abs(Math.abs(Rel[8]) - 1) > 1e-5) {
      if (op.unidad === undefined) { ajenas++; continue }
      throw new Error(`La operación ${op.fase}/${op.lado} no va a lo largo del eje de la unidad: este simulador no la cubre.`)
    }
    const haciaAbajo = Rel[8] > 0
    const paso = Math.max(celda / 2, Math.sqrt(8 * r * 0.001))
    const mov = op.mov
    let previo = null, seg = 0
    for (let i = 0; i < mov.length; i += 4) {
      const p = apl(Rel, [mov[i], mov[i + 1], mov[i + 2]])
      p[0] += d[0]; p[1] += d[1]; p[2] += d[2]
      const tipo = mov[i + 3]
      if (previo) {
        const L = Math.hypot(p[0] - previo[0], p[1] - previo[1], p[2] - previo[2])
        seg += L / (tipo === 0 ? avanceRapidoMmMin : tipo === 2 ? f.entradaMmMin : f.avanceMmMin)
        const n = Math.max(1, Math.ceil(L / paso))
        const fuera = Math.max(p[0], previo[0]) < x0 - r || Math.min(p[0], previo[0]) > xMax + r || Math.max(p[1], previo[1]) < y0 - r || Math.min(p[1], previo[1]) > yMax + r
        if (fuera) { /* tramo lejos de esta unidad */ } else if (tipo === 0) {
          for (let t = 1; t < n; t++) {
            const x = previo[0] + (p[0] - previo[0]) * t / n, y = previo[1] + (p[1] - previo[1]) * t / n, z = previo[2] + (p[2] - previo[2]) * t / n
            const ii = Math.round((x - x0) / celda), jj = Math.round((y - y0) / celda)
            if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue
            const k = jj * nx + ii
            if (abajo[k] < arriba[k] && (haciaAbajo ? z < arriba[k] - 0.02 : z > abajo[k] + 0.02)) { rapidosEnMaterial++; break }
          }
        } else {
          for (let t = 0; t <= n; t++) estampar(previo[0] + (p[0] - previo[0]) * t / n, previo[1] + (p[1] - previo[1]) * t / n, previo[2] + (p[2] - previo[2]) * t / n, r, haciaAbajo)
        }
      }
      previo = p
    }
    minutos += seg
    porFase[op.fase] = (porFase[op.fase] || 0) + seg
  }

  // Comparación con la pieza, medida a lo largo de la normal (no en vertical: en una pared
  // casi vertical un error de media celda en planta no es un error de superficie).
  const silueta = new Uint8Array(N), esConector = new Uint8Array(N)
  for (let k = 0; k < N; k++) silueta[k] = m.arriba[k] > -Infinity ? 1 : 0
  const cons = conectores.map((c) => ({ ...c, a: aMontaje(mt, c.p0), b: aMontaje(mt, c.p1) }))
  for (const c of cons) porConector(m, c.a, c.b, c.r0, c.r1, 0.35, (k) => { esConector[k] = 1 })
  const medirCara = (objetivo, real, signo) => {
    const excesos = []
    let invasion = 0, dentro = 0
    for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
      const k = j * nx + i
      if (!silueta[k] || esConector[k]) continue
      if (!silueta[k - 1] || !silueta[k + 1] || !silueta[k - nx] || !silueta[k + nx]) continue // el ecuador se mide por la otra cara
      const gx = (objetivo[k + 1] - objetivo[k - 1]) / (2 * celda), gy = (objetivo[k + nx] - objetivo[k - nx]) / (2 * celda)
      const e = signo * (real[k] - objetivo[k]) / Math.sqrt(1 + gx * gx + gy * gy)
      if (e < 0) invasion = Math.max(invasion, -e)
      excesos.push(Math.max(0, e))
      if (Math.abs(e) <= toleranciaMm) dentro++
    }
    excesos.sort((a, b) => a - b)
    const n = excesos.length || 1
    return {
      celdas: excesos.length,
      invasionMaxMm: invasion,
      excesoMaxMm: excesos[excesos.length - 1] || 0,
      excesoP95Mm: excesos[Math.floor(0.95 * (n - 1))] || 0,
      excesoMedioMm: excesos.reduce((a, b) => a + b, 0) / n,
      dentroDeToleranciaPct: 100 * dentro / n,
    }
  }
  const caraArriba = medirCara(m.arriba, arriba, 1)
  const caraAbajo = medirCara(m.abajo, abajo, -1)

  // Foso: ¿quedó abierto de lado a lado? Conectores: ¿cuáles siguen en pie?
  const D = distancia(m, silueta)
  let foso = 0, abierto = 0
  for (let k = 0; k < N; k++) {
    if (silueta[k] || esConector[k] || D[k] < 0.35 || D[k] > ancho - 0.35) continue
    foso++
    if (abajo[k] >= arriba[k] - 1e-3) abierto++
  }
  const rA = Math.min(...Object.values(fresasPorId).map((f) => f.diametroMm / 2).filter((r) => r >= 0.4)) || 0.5
  const estado = cons.map((c) => {
    const L = Math.hypot(c.b[0] - c.a[0], c.b[1] - c.a[1]), ux = (c.b[0] - c.a[0]) / L, uy = (c.b[1] - c.a[1]) / L
    let minimo = Infinity
    // Sección mínima de material a lo largo del conector, del talón al borde del foso.
    for (let s = 0.15; s <= Math.min(L, ancho); s += celda) {
      const ii = Math.round((c.a[0] + ux * s - x0) / celda), jj = Math.round((c.a[1] + uy * s - y0) / celda)
      if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue
      const k = jj * nx + ii
      minimo = Math.min(minimo, Math.max(0, arriba[k] - abajo[k]))
    }
    return { cortar: !!c.cortar, espesorMinimoMm: minimo, enPie: minimo > 0.05 }
  })
  return {
    celdaMm: celda,
    arriba: caraArriba, abajo: caraAbajo,
    fosoAbiertoPct: foso ? 100 * abierto / foso : 0,
    conectores: estado,
    cortados: estado.filter((e) => e.cortar && !e.enPie).length,
    enPie: estado.filter((e) => e.enPie).length,
    rapidosEnMaterial, operacionesAjenas: ajenas,
    minutos, minutosPorFase: porFase,
    mapas: { m, arriba, abajo, silueta },
  }
}
