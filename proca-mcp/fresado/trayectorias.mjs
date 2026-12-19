// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Trayectorias por dos caras con inclinación fija por unidad.
 *
 *  Cada unidad se fresa en su propio montaje: la fresa llega a lo largo del eje de inserción
 *  (cara de arriba = oclusal, cara de abajo = asiento). En el marco del montaje la fresa siempre
 *  baja por +Z, así que todo se calcula sobre mapas de altura y la punta nunca queda por debajo de
 *  la superficie objetivo: la trayectoria no invade la pieza por construcción.
 *
 *  Operaciones por cara: desbaste por capas → semiacabado donde sobró → acabado → resto fino con
 *  la fresa chica. Al final, por arriba, el corte de los conectores con la misma fresa de acabado.
 *
 *  Un movimiento son 4 números: x, y, z (punta de la fresa, marco del montaje) y tipo
 *  (0 = rápido, 1 = corte, 2 = entrada). */
import { transformar, apl, mulM, tras, rotX, rotDesdeHasta, suma, resta, escala, largo, unidad, grados } from './geometria.mjs'
import { rasterizar, centroDeBola, superficieDeBola, distancia, propagar, borde, filtroMaxDisco } from './mapa.mjs'

export const PARAMS_BASE = Object.freeze({
  celdaMm: 0.06,
  demasiaDesbasteMm: 0.3,
  demasiaSemiMm: 0.1,
  profundidadDesbasteMm: 1.0,   // bajada por capa del desbaste
  pasoDesbasteMm: 1.0,          // separación entre pasadas del desbaste
  profundidadSemiMm: 0.4,
  umbralSemiMm: 0.25,           // sólo semiacaba donde el desbaste dejó más que esto sobre la demasía
  crestaMm: 0.008,              // altura de cresta que fija el paso del acabado: paso = √(8·r·cresta)
  pendienteCruzada: 0.8,        // pendiente (a través de las pasadas) desde la que se repasa en cruz
  toleranciaRestoMm: 0.03,      // lo que la fresa de acabado puede dejar sin llamar a la chica
  profundidadRestoMm: 0.15,
  alturaSeguraMm: 2.0,          // sobre la cara del disco
  enlaceMm: 1.5,                // saltos más cortos que esto se hacen cortando, sin retraer
  traslapeMm: 0.3,              // cuánto se cruzan las dos caras en el foso (más allá de la demasía del desbaste)
  fosoMm: 1.2,
  conectores: {
    cantidad: 3, diametroBaseMm: 2.0, diametroPuntaMm: 1.4,
    conservar: 1,                // cuántos quedan en pie; los demás los corta la fresa al final
    talonMm: 0.3,                // resto que queda en la corona tras el corte
    despejeMargenMm: 0.6,        // distancia mínima (mm finales) del conector al margen
    sectorContactoGrados: 35, sectorVestibularGrados: 50,
  },
})

export function mezclarParams(p = {}) {
  return { ...PARAMS_BASE, ...p, conectores: { ...PARAMS_BASE.conectores, ...(p.conectores || {}) } }
}

/** Banda del foso, pegada a la pieza, donde trabajan las fresas finas. */
export const bandaFina = (fresas) => fresas.acabado.diametroMm / 2 + 0.4

/** Ancho del foso alrededor de la pieza. Debe dar paso a la fresa de desbaste y, además, dejar que
 *  el MANGO de las fresas finas (que trabajan pegadas a la pieza) libre la pared de disco sin tocar. */
export function anchoDeFoso(P, fresas) {
  const mango = Math.max(fresas.acabado.mangoMm, fresas.resto.mangoMm) / 2
  return Math.max(P.fosoMm + fresas.desbaste.diametroMm, bandaFina(fresas) + mango + 0.5)
}

// ---- Montajes ------------------------------------------------------------------------------
export function montajes(lectura) {
  const Q = rotDesdeHasta(lectura.ejeEnDisco, [0, 0, 1])
  return {
    arriba: { lado: 'arriba', M: Q, o: lectura.centro },
    abajo: { lado: 'abajo', M: mulM(rotX(Math.PI), Q), o: lectura.centro },
  }
}
export const aMontaje = (mt, p) => apl(mt.M, resta(p, mt.o))
export const aDisco = (mt, p) => suma(apl(tras(mt.M), p), mt.o)
export const mallaEnMontaje = (mt, malla) => transformar(malla, mt.M, 1, escala(apl(mt.M, mt.o), -1))

/** Caras del disco vistas desde el montaje: altura del tocho por arriba y por abajo en (x, y). */
export function tocho(mt, disco) {
  const n = apl(mt.M, [0, 0, 1]), h = disco.grosor / 2, oz = mt.o[2]
  const cara = (c, x, y) => (c - oz - n[0] * x - n[1] * y) / n[2]
  return {
    arriba: (x, y) => Math.max(cara(h, x, y), cara(-h, x, y)),
    abajo: (x, y) => Math.min(cara(h, x, y), cara(-h, x, y)),
  }
}

// ---- Objetivo de una cara ------------------------------------------------------------------
/** Huella de un conector sobre el mapa: llama a fn(k, zCentro, radio, distLateral, avanceMm). */
export function porConector(m, a, b, r0, r1, extra, fn) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy)
  if (!(L > 1e-6)) return
  const ux = dx / L, uy = dy / L, R = Math.max(r0, r1) + extra, atras = 0.4
  const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - R - atras - m.x0) / m.celda)), i1 = Math.min(m.nx - 1, Math.ceil((Math.max(a[0], b[0]) + R + atras - m.x0) / m.celda))
  const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - R - atras - m.y0) / m.celda)), j1 = Math.min(m.ny - 1, Math.ceil((Math.max(a[1], b[1]) + R + atras - m.y0) / m.celda))
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const px = m.x0 + i * m.celda - a[0], py = m.y0 + j * m.celda - a[1]
    const s = Math.max(-atras, Math.min(L, px * ux + py * uy))
    const d = Math.hypot(px - s * ux, py - s * uy)
    const t = Math.max(0, s) / L, r = r0 + (r1 - r0) * t
    if (d < r + extra) fn(j * m.nx + i, a[2] + (b[2] - a[2]) * t, r, d, s)
  }
}

/** Mapa objetivo de una cara: la pieza, el foso alrededor y los conectores que lo cruzan. */
export function prepararMontaje(mt, malla, disco, conectores, P, rDesbaste) {
  const ancho = P.anchoFoso
  const m = rasterizar(mallaEnMontaje(mt, malla), P.celdaMm, ancho + rDesbaste + 1.2, { conservador: true })
  const N = m.nx * m.ny
  const silueta = new Uint8Array(N)
  for (let k = 0; k < N; k++) silueta[k] = m.arriba[k] > -Infinity ? 1 : 0
  // El ecuador (donde se encuentran las dos caras) cambia de altura alrededor de la pieza: cada
  // cara baja en el foso sólo hasta el ecuador más cercano, más un traslape. Así ninguna fresa
  // tiene que recorrer todo el alto de la pieza desde un solo lado.
  const orilla = borde(m, silueta)
  const eqs = orilla.map((k) => (m.arriba[k] + m.abajo[k]) / 2)
  const { D, V: eqCerca } = propagar(m, orilla, eqs)
  const piso = new Float32Array(N)
  const region = new Uint8Array(N), T = new Float32Array(N).fill(-Infinity)
  for (let k = 0; k < N; k++) {
    // El foso lo abre el desbaste, que deja su demasía: el piso la descuenta para que las dos caras se crucen.
    piso[k] = eqCerca[k] - P.traslapeMm - P.demasiaDesbasteMm
    if (silueta[k]) { region[k] = 1; T[k] = m.arriba[k] } else if (D[k] <= ancho) { region[k] = 1; T[k] = piso[k] }
  }
  // Conectores: cilindros cónicos horizontales de la corona al disco. Fuera de la pieza mandan
  // sobre el piso (cada cara talla su mitad); dentro de la silueta sólo suman material.
  const esConector = new Uint8Array(N), Tcorte = new Float32Array(N)
  const enMontaje = conectores.map((c) => ({ ...c, a: aMontaje(mt, c.p0), b: aMontaje(mt, c.p1) }))
  for (const c of enMontaje) porConector(m, c.a, c.b, c.r0, c.r1, 0, (k, zc, r, d) => {
    const z = zc + Math.sqrt(Math.max(0, r * r - d * d))
    if (!silueta[k] || z > T[k]) T[k] = z
    esConector[k] = 1
  })
  Tcorte.set(T)
  const rAcabado = P.rAcabado
  for (const c of enMontaje) {
    if (!c.cortar) continue
    const desde = (c.dentroMm || 0) + P.conectores.talonMm, hasta = desde + 2 * rAcabado + 0.2
    porConector(m, c.a, c.b, c.r0, c.r1, 2 * rAcabado + 0.3, (k, zc, r, d, s) => {
      if (silueta[k] || s < desde || s > hasta) return
      Tcorte[k] = Math.min(piso[k], zc - r - 0.2)
    })
  }
  const tc = tocho(mt, disco)
  const arribaTocho = new Float32Array(N)
  let zTope = -Infinity
  for (let j = 0; j < m.ny; j++) for (let i = 0; i < m.nx; i++) {
    const z = tc.arriba(m.x0 + i * m.celda, m.y0 + j * m.celda)
    arribaTocho[j * m.nx + i] = z
    if (region[j * m.nx + i] && z > zTope) zTope = z
  }
  return { mt, m, silueta, region, D, T, Tcorte, esConector, piso, orilla, arribaTocho, zSeguro: zTope + P.alturaSeguraMm, conectores: enMontaje }
}

// ---- Conectores ----------------------------------------------------------------------------
/** Elige dónde van los conectores según las reglas: lejos del margen, de los contactos y de la
 *  cara vestibular visible; repartidos alrededor de la pieza. Devuelve los conectores en el
 *  marco del disco. `anota` recibe el resultado de cada regla. */
export function elegirConectores(prep, lectura, P, rDesbaste, s, anota) {
  const { m, silueta, mt } = prep, C = P.conectores
  let sx = 0, sy = 0, n = 0
  for (let j = 0; j < m.ny; j++) for (let i = 0; i < m.nx; i++) if (silueta[j * m.nx + i]) { sx += i; sy += j; n++ }
  const ci = sx / n, cj = sy / n
  const largoCon = P.anchoFoso + rDesbaste + 0.8
  const r0 = C.diametroPuntaMm / 2, r1 = C.diametroBaseMm / 2
  const vest = lectura.vestibularEnDisco ? apl(mt.M, lectura.vestibularEnDisco) : null
  const angVest = vest && Math.hypot(vest[0], vest[1]) > 0.2 ? Math.atan2(vest[1], vest[0]) : null
  const dif = (a, b) => Math.abs(((a - b + 3 * Math.PI) % (2 * Math.PI)) - Math.PI)
  const candidatos = []
  for (let g = 0; g < 360; g += 5) {
    const ang = g * Math.PI / 180, ux = Math.cos(ang), uy = Math.sin(ang)
    let ultimo = -1, tUltimo = 0
    for (let t = 0; ; t += 0.5) {
      const i = Math.round(ci + ux * t), j = Math.round(cj + uy * t)
      if (i < 0 || j < 0 || i >= m.nx || j >= m.ny) break
      if (silueta[j * m.nx + i]) { ultimo = j * m.nx + i; tUltimo = t }
    }
    if (ultimo < 0) continue
    const i = ultimo % m.nx, j = (ultimo - i) / m.nx
    // Margen local: lo más bajo de la pieza a 2 mm a la redonda del punto de unión.
    let zMargen = Infinity
    const rad = Math.ceil(2 / m.celda)
    for (let dj = -rad; dj <= rad; dj += 2) for (let di = -rad; di <= rad; di += 2) {
      const ii = i + di, jj = j + dj
      if (ii < 0 || jj < 0 || ii >= m.nx || jj >= m.ny || di * di + dj * dj > rad * rad) continue
      const q = jj * m.nx + ii
      if (silueta[q] && m.abajo[q] < zMargen) zMargen = m.abajo[q]
    }
    // Altura del conector: el ecuador, o más arriba si hace falta para librar el margen.
    const zc = Math.max((m.arriba[ultimo] + m.abajo[ultimo]) / 2, zMargen + C.despejeMargenMm * s + r0)
    // Punto de unión: hacia adentro, la primera celda donde la pieza es sólida a esa altura.
    let ancla = -1, dentro = 0
    for (let t = tUltimo; t >= 0 && (tUltimo - t) * m.celda <= 3; t -= 0.5) {
      const q = Math.round(cj + uy * t) * m.nx + Math.round(ci + ux * t)
      if (silueta[q] && m.arriba[q] >= zc + 0.3 * r0 && m.abajo[q] <= zc - 0.3 * r0) { ancla = q; dentro = (tUltimo - t) * m.celda; break }
    }
    if (ancla < 0) continue
    const ai = ancla % m.nx, aj = (ancla - ai) / m.nx
    const despeje = (zc - r0 - zMargen) / s
    const enVest = angVest !== null && lectura.visible && dif(ang, angVest) < C.sectorVestibularGrados * Math.PI / 180
    const enContacto = angVest !== null && (dif(ang, angVest + Math.PI / 2) < C.sectorContactoGrados * Math.PI / 180 || dif(ang, angVest - Math.PI / 2) < C.sectorContactoGrados * Math.PI / 180)
    candidatos.push({
      ang, zc, despeje, dentro, enVest, enContacto,
      x: m.x0 + ai * m.celda, y: m.y0 + aj * m.celda,           // unión con la pieza
      bx: m.x0 + i * m.celda, by: m.y0 + j * m.celda,           // orilla de la silueta
      ok: despeje >= C.despejeMargenMm - 1e-6 && !enVest && !enContacto,
    })
  }
  if (!candidatos.length) throw new Error(`No encuentro dónde unir conectores en la unidad ${lectura.id}.`)
  const libres = candidatos.filter((c) => c.ok)
  const fuente = libres.length >= C.cantidad ? libres : candidatos.filter((c) => c.despeje >= C.despejeMargenMm).length >= C.cantidad ? candidatos.filter((c) => c.despeje >= C.despejeMargenMm) : candidatos
  const elegidos = []
  // El primero: del lado opuesto a vestibular si se conoce; si no, el de más despeje al margen.
  let primero = angVest !== null
    ? fuente.reduce((a, c) => (dif(c.ang, angVest + Math.PI) < dif(a.ang, angVest + Math.PI) ? c : a))
    : fuente.reduce((a, c) => (c.despeje > a.despeje ? c : a))
  elegidos.push(primero)
  while (elegidos.length < Math.min(C.cantidad, fuente.length)) {
    let mejor = null, sep = -1
    for (const c of fuente) {
      if (elegidos.includes(c)) continue
      const d = Math.min(...elegidos.map((e) => dif(c.ang, e.ang)))
      if (d > sep) { sep = d; mejor = c }
    }
    elegidos.push(mejor)
  }
  const id = lectura.id
  anota('conector-margen', 'Conectores lejos del margen', elegidos.every((c) => c.despeje >= C.despejeMargenMm),
    `Despeje mínimo al margen: ${Math.min(...elegidos.map((c) => c.despeje)).toFixed(2)} mm finales (regla: ${C.despejeMargenMm}).`, id)
  if (angVest === null) {
    anota('conector-caras', 'Conectores fuera de contactos y cara visible', null, 'No se conoce la dirección vestibular de esta unidad: indícala o diseña tres o más unidades para estimarla por la arcada.', id)
  } else {
    anota('conector-caras', 'Conectores fuera de contactos y cara visible', elegidos.every((c) => !c.enVest && !c.enContacto),
      `${elegidos.filter((c) => c.enVest).length} en la cara vestibular visible, ${elegidos.filter((c) => c.enContacto).length} sobre un contacto${lectura.vestibularEstimada ? ' (vestibular estimada por la arcada)' : ''}.`, id)
  }
  const sep = elegidos.length > 1 ? Math.min(...elegidos.flatMap((a, i) => elegidos.slice(i + 1).map((b) => dif(a.ang, b.ang)))) : Math.PI
  anota('conector-reparto', 'Conectores repartidos', elegidos.length < 2 || sep >= Math.PI / 4,
    `${elegidos.length} conector(es); separación mínima ${grados(sep).toFixed(0)}°.`, id)
  // Queda(n) en pie el/los más alejados de la cara visible (los primeros elegidos).
  return elegidos.map((c, k) => {
    const a = [c.x, c.y, c.zc], b = [c.bx + Math.cos(c.ang) * largoCon, c.by + Math.sin(c.ang) * largoCon, c.zc]
    return { p0: aDisco(mt, a), p1: aDisco(mt, b), r0, r1, cortar: k >= C.conservar, dentroMm: c.dentro, anguloGrados: grados(c.ang), despejeMargenMm: c.despeje }
  })
}

// ---- Recorridos ----------------------------------------------------------------------------
/** Pasadas en zigzag sobre las celdas activas, a la altura `alt`. Enlaza sin retraer cuando el
 *  salto es corto y todo el camino está permitido; si no, retrae a la altura segura. */
function recorrer(m, alt, activa, permitida, pasoCeldas, zSeguro, enlaceMm, mov, porColumnas = false) {
  const { nx, ny, x0, y0, celda } = m
  // (a, b) = (a lo largo de la pasada, de pasada en pasada). Por filas a = i; por columnas a = j.
  const largoA = porColumnas ? ny : nx, largoB = porColumnas ? nx : ny
  const k = porColumnas ? (a, b) => a * nx + b : (a, b) => b * nx + a
  const xy = porColumnas ? (a, b) => [x0 + b * celda, y0 + a * celda] : (a, b) => [x0 + a * celda, y0 + b * celda]
  let ua = -1, ub = -1, sentido = 1
  const emitir = (a, b, tipo) => { const p = xy(a, b); mov.push(p[0], p[1], alt[k(a, b)], tipo) }
  const alto = (a, b) => { const p = xy(a, b); mov.push(p[0], p[1], zSeguro, 0) }
  for (let b = 0; b < largoB; b += pasoCeldas) {
    const tramos = []
    let ini = -1
    for (let a = 0; a <= largoA; a++) {
      const on = a < largoA && activa[k(a, b)]
      if (on && ini < 0) ini = a
      if (!on && ini >= 0) { tramos.push([ini, a - 1]); ini = -1 }
    }
    if (!tramos.length) continue
    if (sentido < 0) tramos.reverse()
    for (const [p, q] of tramos) {
      const a0 = sentido > 0 ? p : q, a1 = sentido > 0 ? q : p
      let enlazado = false
      if (ua >= 0 && Math.hypot(a0 - ua, b - ub) * celda <= enlaceMm) {
        const pasos = Math.max(Math.abs(a0 - ua), Math.abs(b - ub)), camino = []
        enlazado = true
        for (let t = 1; t < pasos; t++) {
          const aa = Math.round(ua + (a0 - ua) * t / pasos), bb = Math.round(ub + (b - ub) * t / pasos)
          if (!permitida[k(aa, bb)]) { enlazado = false; break }
          camino.push(aa, bb)
        }
        if (enlazado) for (let t = 0; t < camino.length; t += 2) emitir(camino[t], camino[t + 1], 1)
      }
      if (!enlazado) {
        if (ua >= 0) alto(ua, ub)
        alto(a0, b)
        emitir(a0, b, 2)
      } else emitir(a0, b, 1)
      for (let a = a0 + sentido; sentido > 0 ? a <= a1 : a >= a1; a += sentido) emitir(a, b, 1)
      ua = a1; ub = b
    }
    sentido = -sentido
  }
  if (ua >= 0) alto(ua, ub)
}

/** Quita puntos alineados de los tramos de corte (tolerancia en mm). */
export function simplificar(mov, tol = 0.003) {
  const out = []
  const n = mov.length / 4
  let ancla = 0
  const copia = (i) => out.push(mov[i * 4], mov[i * 4 + 1], mov[i * 4 + 2], mov[i * 4 + 3])
  copia(0)
  for (let i = 1; i < n; i++) {
    const ultimo = i === n - 1
    const tipo = mov[i * 4 + 3], sig = ultimo ? -1 : mov[(i + 1) * 4 + 3]
    if (ultimo || tipo !== 1 || sig !== 1 || i - ancla > 80) { copia(i); ancla = i; continue }
    // ¿Sigue recto de ancla a i+1 pasando por todos los intermedios?
    const ax = mov[ancla * 4], ay = mov[ancla * 4 + 1], az = mov[ancla * 4 + 2]
    const bx = mov[(i + 1) * 4] - ax, by = mov[(i + 1) * 4 + 1] - ay, bz = mov[(i + 1) * 4 + 2] - az
    const L2 = bx * bx + by * by + bz * bz
    let recto = L2 > 0
    for (let q = ancla + 1; recto && q <= i; q++) {
      const px = mov[q * 4] - ax, py = mov[q * 4 + 1] - ay, pz = mov[q * 4 + 2] - az
      const t = (px * bx + py * by + pz * bz) / L2
      const dx = px - t * bx, dy = py - t * by, dz = pz - t * bz
      if (dx * dx + dy * dy + dz * dz > tol * tol) recto = false
    }
    if (!recto) { copia(i); ancla = i }
  }
  return Float32Array.from(out)
}

/** Baja por capas desde la superficie `desde` hasta la altura final `punta`, sólo en `zona`. */
function porCapas(prep, punta, desde, zona, ap, pasoCeldas, P, mov) {
  const { m, region, zSeguro } = prep, N = m.nx * m.ny
  let hondo = 0
  for (let k = 0; k < N; k++) if (zona[k]) hondo = Math.max(hondo, desde[k] - punta[k])
  const capas = Math.ceil(hondo / ap - 1e-6)
  const alt = new Float32Array(N), activa = new Uint8Array(N)
  for (let c = 1; c <= capas; c++) {
    let alguna = false
    for (let k = 0; k < N; k++) {
      alt[k] = region[k] ? Math.max(punta[k], desde[k] - c * ap) : NaN
      activa[k] = zona[k] && punta[k] < desde[k] - (c - 1) * ap - 1e-4 ? 1 : 0
      if (activa[k]) alguna = true
    }
    if (alguna) recorrer(m, alt, activa, region, pasoCeldas, zSeguro, P.enlaceMm, mov)
  }
}

function dilatar(m, mascara, mm, dentroDe) {
  const D = distancia(m, mascara), out = new Uint8Array(mascara.length)
  for (let k = 0; k < out.length; k++) out[k] = D[k] <= mm && (!dentroDe || dentroDe[k]) ? 1 : 0
  return out
}

const paso = (r, cresta, celda) => Math.max(1, Math.round(Math.sqrt(8 * r * cresta) / celda))

/** Material que sobra sobre la pieza, medido a lo largo de la normal (no en vertical: en una pared
 *  empinada media celda en planta es mucha altura y no es un error de superficie). Sólo celdas
 *  interiores de la silueta y fuera de los conectores; el ecuador lo mide la otra cara. */
function sobrante(prep, actual) {
  const { m, silueta, T, esConector } = prep, { nx, ny, celda } = m, S = new Float32Array(nx * ny)
  for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const k = j * nx + i
    if (!silueta[k] || esConector[k] || !silueta[k - 1] || !silueta[k + 1] || !silueta[k - nx] || !silueta[k + nx]) continue
    const gx = (m.arriba[k + 1] - m.arriba[k - 1]) / (2 * celda), gy = (m.arriba[k + nx] - m.arriba[k - nx]) / (2 * celda)
    S[k] = Math.max(0, (actual[k] - T[k]) / Math.sqrt(1 + gx * gx + gy * gy))
  }
  return S
}

/** Todas las operaciones de una cara. Devuelve las operaciones y la superficie ideal que dejan. */
export function operarCara(prep, fresas, P) {
  const { m, region, silueta, T, arribaTocho, zSeguro } = prep, N = m.nx * m.ny
  const ops = [], lado = prep.mt.lado
  const op = (fase, fresaId, mov) => {
    if (mov.length) ops.push({ fase, lado, fresa: fresaId, mov: simplificar(Float32Array.from(mov)) })
  }
  const G = fresas.desbaste, A = fresas.acabado, R = fresas.resto
  const rG = G.diametroMm / 2, rA = A.diametroMm / 2, rR = R.diametroMm / 2

  // 1) Desbaste: bola grande con demasía, por capas paralelas a la cara del disco.
  const centroG = centroDeBola(m, T, rG + P.demasiaDesbasteMm)
  const puntaG = new Float32Array(N)
  for (let k = 0; k < N; k++) puntaG[k] = centroG[k] - rG
  let mov = []
  porCapas(prep, puntaG, arribaTocho, region, P.profundidadDesbasteMm, Math.max(1, Math.round(P.pasoDesbasteMm / m.celda)), P, mov)
  op('desbaste', G.id, mov)
  const actual = superficieDeBola(m, centroG, region, rG)
  for (let k = 0; k < N; k++) actual[k] = Math.min(actual[k], arribaTocho[k])

  // 2) Semiacabado con la fresa de acabado: sólo donde la grande no cupo.
  const centroS = centroDeBola(m, T, rA + P.demasiaSemiMm)
  const puntaS = new Float32Array(N), zonaS0 = new Uint8Array(N)
  let haySemi = false
  for (let k = 0; k < N; k++) {
    puntaS[k] = centroS[k] - rA
    // Sólo pegado a la pieza: lejos de ella el mango de la fresa fina rozaría la pared del disco.
    if (region[k] && prep.D[k] <= P.bandaFina + 0.2 && actual[k] - puntaS[k] > P.demasiaDesbasteMm + P.umbralSemiMm) { zonaS0[k] = 1; haySemi = true }
  }
  if (haySemi) {
    const zonaS = dilatar(m, zonaS0, 2 * m.celda, region)
    mov = []
    porCapas(prep, puntaS, actual, zonaS, P.profundidadSemiMm, paso(rA, 0.05, m.celda), P, mov)
    op('semiacabado', A.id, mov)
    const dejo = superficieDeBola(m, centroS, zonaS, rA)
    for (let k = 0; k < N; k++) actual[k] = Math.min(actual[k], dejo[k])
  }

  // 3) Acabado: una pasada siguiendo la superficie, sobre la pieza y una banda del foso.
  const centroA = centroDeBola(m, T, rA)
  const puntaA = new Float32Array(N)
  for (let k = 0; k < N; k++) puntaA[k] = region[k] ? centroA[k] - rA : NaN
  const zonaA = dilatar(m, silueta, P.bandaFina, region)
  mov = []
  recorrer(m, puntaA, zonaA, region, paso(rA, P.crestaMm, m.celda), zSeguro, P.enlaceMm, mov)
  // Pasada cruzada: una pared que corre paralela a las pasadas queda mal muestreada (el paso se
  // estira sobre ella). Donde la pendiente a través de las pasadas es fuerte, se repasa por columnas.
  const pared0 = new Uint8Array(N)
  let hayPared = false
  for (let j = 1; j < m.ny - 1; j++) for (let i = 1; i < m.nx - 1; i++) {
    const k = j * m.nx + i
    if (!zonaA[k] || !(T[k - m.nx] > -Infinity) || !(T[k + m.nx] > -Infinity)) continue
    if (Math.abs(T[k + m.nx] - T[k - m.nx]) / (2 * m.celda) > P.pendienteCruzada) { pared0[k] = 1; hayPared = true }
  }
  if (hayPared) recorrer(m, puntaA, dilatar(m, pared0, rA, zonaA), region, paso(rA, P.crestaMm, m.celda), zSeguro, P.enlaceMm, mov, true)
  op('acabado', A.id, mov)
  const dejoA = superficieDeBola(m, centroA, zonaA, rA)
  for (let k = 0; k < N; k++) actual[k] = Math.min(actual[k], dejoA[k])

  // 4) Resto fino: la fresa chica entra sólo donde la de acabado dejó material.
  const zonaR0 = new Uint8Array(N)
  let hayResto = false
  const sobraA = sobrante(prep, actual)
  for (let k = 0; k < N; k++) if (sobraA[k] > P.toleranciaRestoMm) { zonaR0[k] = 1; hayResto = true }
  if (hayResto) {
    const zonaR = dilatar(m, zonaR0, 3 * m.celda, region)
    const centroR = centroDeBola(m, T, rR)
    const puntaR = new Float32Array(N)
    for (let k = 0; k < N; k++) puntaR[k] = centroR[k] - rR
    mov = []
    porCapas(prep, puntaR, actual, zonaR, P.profundidadRestoMm, paso(rR, P.crestaMm, m.celda), P, mov)
    op('resto', R.id, mov)
    const dejoR = superficieDeBola(m, centroR, zonaR, rR)
    for (let k = 0; k < N; k++) actual[k] = Math.min(actual[k], dejoR[k])
  }

  // Fresabilidad: lo que ni la fresa más chica alcanza (esquinas internas más cerradas que su radio).
  let area = 0, peor = 0
  const sobraFinal = sobrante(prep, actual)
  for (let k = 0; k < N; k++) {
    const e = sobraFinal[k]
    if (e > P.toleranciaRestoMm) { area += m.celda * m.celda; if (e > peor) peor = e }
  }

  // Alcance: el cuello de la fresa debe librar lo más alto que quede cerca de su mango. Dentro de
  // la zona de trabajo eso es la pieza; fuera, el disco sin tocar. Se mide por fresa.
  const alcance = {}
  const obstaculo = new Float32Array(N)
  for (let k = 0; k < N; k++) obstaculo[k] = region[k] ? T[k] : arribaTocho[k]
  const porMango = {}
  for (const o of ops) {
    const f = Object.values(fresas).find((x) => x.id === o.fresa)
    const cerca = porMango[f.mangoMm] || (porMango[f.mangoMm] = filtroMaxDisco(m, obstaculo, f.mangoMm / 2))
    let prof = 0
    for (let i = 0; i < o.mov.length; i += 4) {
      if (o.mov[i + 3] === 0) continue
      const ii = Math.round((o.mov[i] - m.x0) / m.celda), jj = Math.round((o.mov[i + 1] - m.y0) / m.celda)
      prof = Math.max(prof, cerca[jj * m.nx + ii] - o.mov[i + 2])
    }
    alcance[o.fresa] = Math.max(alcance[o.fresa] || 0, prof)
  }
  return { ops, actual, sinAlcanzar: { areaMm2: area, maxMm: peor }, alcance }
}

/** Corte de los conectores con la fresa de acabado, por arriba, al final de todo. */
export function operarCorte(prep, fresas, P, actual) {
  const { m, region, Tcorte, T, zSeguro } = prep, N = m.nx * m.ny
  const A = fresas.acabado, rA = A.diametroMm / 2
  const zona0 = new Uint8Array(N)
  let hay = false
  for (let k = 0; k < N; k++) if (Tcorte[k] < T[k] - 1e-6) { zona0[k] = 1; hay = true }
  if (!hay) return []
  const centro = centroDeBola(m, Tcorte, rA)
  const punta = new Float32Array(N)
  for (let k = 0; k < N; k++) punta[k] = centro[k] - rA
  const zona = dilatar(m, zona0, m.celda, region)
  const mov = []
  porCapas(prep, punta, actual, zona, 0.3, paso(rA, 0.05, m.celda), P, mov)
  return mov.length ? [{ fase: 'corte', lado: prep.mt.lado, fresa: A.id, mov: simplificar(Float32Array.from(mov)) }] : []
}

/** Largo de corte y de rápidos de una lista de movimientos (mm). */
export function medir(mov) {
  let corte = 0, rapido = 0, entrada = 0
  for (let i = 4; i < mov.length; i += 4) {
    const d = Math.hypot(mov[i] - mov[i - 4], mov[i + 1] - mov[i - 3], mov[i + 2] - mov[i - 2])
    if (mov[i + 3] === 1) corte += d; else if (mov[i + 3] === 2) entrada += d; else rapido += d
  }
  return { corte, rapido, entrada }
}

/** Minutos de una lista de operaciones con los avances de cada fresa. */
export function minutosDe(ops, fresasPorId, rapidoMmMin) {
  let t = 0
  for (const o of ops) {
    const f = fresasPorId[o.fresa], l = medir(o.mov)
    t += l.corte / f.avanceMmMin + l.entrada / f.entradaMmMin + l.rapido / rapidoMmMin
  }
  return t
}

const ORDEN_FASE = ['desbaste', 'semiacabado', 'acabado', 'resto', 'corte']

/** Todo lo de una unidad: conectores por reglas, dos caras y corte final. */
export function generarUnidad(lectura, disco, fresas, params, anota = () => {}) {
  const P = mezclarParams(params)
  P.rAcabado = fresas.acabado.diametroMm / 2
  P.anchoFoso = anchoDeFoso(P, fresas)
  P.bandaFina = bandaFina(fresas)
  const rG = fresas.desbaste.diametroMm / 2
  const mts = montajes(lectura)
  const previo = prepararMontaje(mts.arriba, lectura.mallaEnDisco, disco, [], P, rG)
  const conectores = elegirConectores(previo, lectura, P, rG, disco.factor, anota)
  const caras = {}, ops = []
  for (const lado of ['arriba', 'abajo']) {
    const prep = prepararMontaje(mts[lado], lectura.mallaEnDisco, disco, conectores, P, rG)
    const r = operarCara(prep, fresas, P)
    caras[lado] = { prep, ...r }
    ops.push(...r.ops)
  }
  ops.push(...operarCorte(caras.arriba.prep, fresas, P, caras.arriba.actual))
  for (const o of ops) { o.unidad = lectura.id; o.montaje = mts[o.lado] }
  // Dentro de cada fase: desbaste por arriba primero; lo demás, el asiento primero.
  const pesoLado = (o) => (o.fase === 'desbaste' ? (o.lado === 'arriba' ? 0 : 1) : (o.lado === 'abajo' ? 0 : 1))
  ops.sort((a, b) => ORDEN_FASE.indexOf(a.fase) - ORDEN_FASE.indexOf(b.fase) || pesoLado(a) - pesoLado(b))

  const id = lectura.id
  for (const [lado, nombre] of [['abajo', 'asiento'], ['arriba', 'cara oclusal']]) {
    const s = caras[lado].sinAlcanzar
    anota(`fresable-${lado}`, `Fresable con la fresa más chica (${nombre})`, s.areaMm2 < 0.02,
      s.areaMm2 < 0.02 ? 'Toda la superficie queda dentro de tolerancia.'
        : `${s.areaMm2.toFixed(2)} mm² crudos no se alcanzan; sobran hasta ${s.maxMm.toFixed(2)} mm (esquinas más cerradas que la fresa de ${fresas.resto.diametroMm} mm).`, id)
  }
  for (const f of Object.values(fresas)) {
    const prof = Math.max(caras.arriba.alcance[f.id] || 0, caras.abajo.alcance[f.id] || 0)
    if (prof > 0) anota('alcance', 'Profundidad dentro del largo útil de la fresa', prof <= f.largoUtilMm + 1e-6,
      `${f.nombre}: necesita ${prof.toFixed(1)} mm de cuello libre (tiene ${f.largoUtilMm} mm).`, id)
  }
  return { montajes: mts, conectores, ops, caras, params: P }
}

export { ORDEN_FASE }
