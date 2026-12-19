// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Colocación de las unidades en el disco, gobernada por reglas.
 *
 *  Idea central: las capas del disco son planos perpendiculares a su eje. Por eso, para que el
 *  degradado de color sea continuo entre dientes de un mismo trabajo sólo hay que LIGAR dos cosas:
 *    · la inclinación (todas las unidades del grupo comparten el plano de la sonrisa), y
 *    · la altura (conservan entre sí la relación vertical que tienen en boca).
 *  La posición XY y el giro alrededor del eje del disco no cambian el color: quedan libres y se
 *  usan para acomodar las piezas y para llevar la inclinación al eje de giro continuo de la máquina.
 *
 *  Marco de entrada: el del STL (tamaño final, mm). Marco de salida: el del disco (crudo, mm). */
import { leerSTL, transformar, caja, extremos, unidad, punto, cruz, resta, suma, escala, largo, apl, mulM, rotZ, rotDesdeHasta, rotEje, anguloEntre, grados, radianes } from './geometria.mjs'
import { rasterizar, aguaRetenida } from './mapa.mjs'
import { repartoPorCapas, capaEn } from './disco.mjs'

export const REGLAS_BASE = Object.freeze({
  ligadura: 'sonrisa',           // 'sonrisa': grupo con inclinación y altura compartidas · 'borde': cada unidad por su borde incisal
  transicion: { frontera: 1, distanciaMm: 2.5, toleranciaMm: 0.6 }, // dónde debe caer la frontera N (desde arriba), medida desde el borde incisal en mm finales
  inclinacionMaxGrados: 30,      // inclinación máxima del eje de inserción respecto al eje del disco
  toleranciaPlanoGrados: 0,      // cuánto puede apartarse el grupo del plano de sonrisa para caber en la inclinación
  pielMm: 0.5,                   // material mínimo entre la pieza y cada cara del disco
  fosoMm: 1.2,                   // ancho libre alrededor de la pieza, además de la fresa de desbaste
  paredMm: 1.0,                  // pared mínima de disco entre fosos vecinos
  minMPaPuntosCriticos: 900,     // resistencia mínima de capa en los puntos críticos (uniones de puentes)
})

/** Direcciones repartidas en la esfera (espiral de Fibonacci). */
function esfera(n) {
  const out = [], oro = Math.PI * (3 - Math.sqrt(5))
  for (let i = 0; i < n; i++) {
    const z = 1 - (2 * i + 1) / n, r = Math.sqrt(1 - z * z), a = i * oro
    out.push([r * Math.cos(a), r * Math.sin(a), z])
  }
  return out
}

/** Área (mm²) que la fresa no alcanza ni por arriba ni por abajo si el montaje va a lo largo de `d`. */
export function retencion(tri, d, celda = 0.3) {
  const R = rotDesdeHasta(d, [0, 0, 1]), t = transformar(tri, R)
  const m = rasterizar(t, celda, 0)
  let area = 0
  for (let p = 0; p < t.length; p += 9) {
    const ux = t[p + 3] - t[p], uy = t[p + 4] - t[p + 1], uz = t[p + 5] - t[p + 2]
    const wx = t[p + 6] - t[p], wy = t[p + 7] - t[p + 1], wz = t[p + 8] - t[p + 2]
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx
    const a = 0.5 * Math.hypot(nx, ny, nz)
    if (!(a > 0)) continue
    const cx = (t[p] + t[p + 3] + t[p + 6]) / 3, cy = (t[p + 1] + t[p + 4] + t[p + 7]) / 3, cz = (t[p + 2] + t[p + 5] + t[p + 8]) / 3
    const i = Math.round((cx - m.x0) / celda), j = Math.round((cy - m.y0) / celda)
    if (i < 0 || j < 0 || i >= m.nx || j >= m.ny) continue
    const k = j * m.nx + i
    if (!(m.arriba[k] > -Infinity)) continue
    // La holgura crece con la pendiente: en una pared empinada, media celda en planta es mucha altura.
    const pendiente = Math.hypot(nx, ny) / Math.max(1e-9, Math.abs(nz))
    const holgura = 0.12 + Math.min(2.5, celda * pendiente)
    if (nz > 0 ? cz < m.arriba[k] - holgura : cz > m.abajo[k] + holgura) area += a
  }
  return area
}

/** Estima el eje de inserción: la dirección con menos retención. Devuelve el eje apuntando a
 *  OCLUSAL/INCISAL (el asiento queda del lado contrario). Es una ESTIMACIÓN: el humano la confirma. */
export function estimarEje(tri, { celda = 0.3 } = {}) {
  let mejor = null
  const probar = (d) => {
    const r = retencion(tri, d, celda)
    if (!mejor || r < mejor.r) mejor = { d, r }
  }
  for (const d of esfera(160)) if (d[2] >= 0) probar(d)
  for (const paso of [8, 4, 2, 1]) {
    const centro = mejor.d, lado = unidad(cruz(centro, Math.abs(centro[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]))
    for (let k = 0; k < 8; k++) {
      const eje = apl(rotEje(centro, k * Math.PI / 4), lado)
      probar(unidad(apl(rotEje(eje, radianes(paso)), centro)))
    }
  }
  // Signo: el lado que retiene más agua es el asiento; oclusal apunta al contrario.
  const R = rotDesdeHasta(mejor.d, [0, 0, 1]), t = transformar(tri, R), m = rasterizar(t, celda, 0)
  const porArriba = aguaRetenida(m, m.arriba)
  const alReves = new Float32Array(m.abajo.length)
  for (let k = 0; k < alReves.length; k++) alReves[k] = m.abajo[k] === Infinity ? -Infinity : -m.abajo[k]
  const porAbajo = aguaRetenida(m, alReves)
  const asientoArriba = porArriba.volumen > porAbajo.volumen
  const total = porArriba.volumen + porAbajo.volumen
  return {
    eje: asientoArriba ? escala(mejor.d, -1) : mejor.d,
    retencionMm2: mejor.r,
    asientoHondoMm: Math.max(porArriba.hondo, porAbajo.hondo),
    // Confianza del signo: qué tan distintos son los dos lados (0.5 = no se distinguen).
    confianzaLado: total > 0 ? Math.max(porArriba.volumen, porAbajo.volumen) / total : 0.5,
  }
}

/** Ajuste de círculo (Kåsa) a puntos 2D. null si son casi colineales. */
function circulo(pts) {
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, sz = 0
  for (const [x, y] of pts) { const z = x * x + y * y; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sxz += x * z; syz += y * z; sz += z }
  const n = pts.length
  const A = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], b = [sxz, syz, sz]
  const det = (M) => M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0])
  const D = det(A)
  if (Math.abs(D) < 1e-6) return null
  const col = (k) => A.map((f, i) => f.map((v, j) => (j === k ? b[i] : v)))
  const a = det(col(0)) / D, bb = det(col(1)) / D
  const c = [a / 2, bb / 2], r = Math.sqrt(Math.max(0, det(col(2)) / D + c[0] * c[0] + c[1] * c[1]))
  return r < 400 ? { c, r } : null
}

/** Coloca un trabajo en el disco. `trabajo.unidades[i]` = { id, stl | tri, eje?, fdi?, visible?, vestibular?, puntosCriticos? }.
 *  Devuelve la transformación de cada unidad, el informe de reglas y las cotas para replicarlo a mano. */
export function colocar(trabajo, disco, { fresaDesbasteMm = 2.0, anchoFosoMm = null, inclinacionLibre = 'YZ', ocupado = [] } = {}) {
  const reglas = { ...REGLAS_BASE, ...(trabajo.reglas || {}), transicion: { ...REGLAS_BASE.transicion, ...(trabajo.reglas?.transicion || {}) } }
  const informe = []
  const anota = (id, nombre, ok, detalle, unidadId) => informe.push({ id, nombre, ok, detalle, ...(unidadId ? { unidad: unidadId } : {}) })
  if (!trabajo.unidades?.length) throw new Error('El trabajo no trae unidades.')
  const s = disco.factor

  // 1) Mallas y ejes de inserción.
  const us = trabajo.unidades.map((u, i) => {
    const tri = u.tri || leerSTL(u.stl)
    if (!tri.length) throw new Error(`La unidad ${u.id || i + 1} no tiene triángulos.`)
    let eje, estimado = null
    if (u.eje) eje = unidad(u.eje)
    else { estimado = estimarEje(tri); eje = estimado.eje }
    return { ...u, id: String(u.id ?? i + 1), tri, eje, estimado, visible: u.visible !== false }
  })
  for (const u of us) {
    if (u.estimado) anota('eje-estimado', 'Eje de inserción', null,
      `Estimado, falta confirmarlo: retención ${u.estimado.retencionMm2.toFixed(1)} mm², asiento de ${u.estimado.asientoHondoMm.toFixed(1)} mm, certeza del lado ${(u.estimado.confianzaLado * 100).toFixed(0)} %.`, u.id)
  }

  // 2) Grupos ligados. Por omisión, todas las unidades visibles forman un grupo; el resto va suelto.
  const ligar = reglas.ligadura === 'sonrisa'
  const grupos = trabajo.grupos?.length
    ? trabajo.grupos.map((ids) => us.filter((u) => ids.map(String).includes(u.id)))
    : ligar ? [us.filter((u) => u.visible), ...us.filter((u) => !u.visible).map((u) => [u])].filter((g) => g.length) : us.map((u) => [u])
  const sueltas = us.filter((u) => !grupos.some((g) => g.includes(u)))
  for (const u of sueltas) grupos.push([u])

  const hayCapas = disco.capas.length > 1
  const zFrontera = hayCapas ? disco.capas[Math.min(disco.capas.length - 1, Math.max(1, reglas.transicion.frontera)) - 1].zAbajo : null
  const salida = []

  for (const [gi, grupo] of grupos.entries()) {
    const nombreGrupo = grupo.length > 1 ? `grupo ${gi + 1} (${grupo.map((u) => u.id).join(', ')})` : `unidad ${grupo[0].id}`
    // 3) Plano de sonrisa: normal apuntando a incisal. Dado por el diseño o, si falta, el promedio de los ejes.
    let normal
    if (grupo.length > 1 && trabajo.planoSonrisa) normal = unidad(trabajo.planoSonrisa)
    else normal = unidad(grupo.reduce((a, u) => suma(a, u.eje), [0, 0, 0]))
    const inclinaciones = (n) => grupo.map((u) => grados(anguloEntre(u.eje, n)))
    let desvio = 0
    if (Math.max(...inclinaciones(normal)) > reglas.inclinacionMaxGrados && reglas.toleranciaPlanoGrados > 0) {
      // Acercar el plano al eje de la unidad más inclinada, sin pasar la tolerancia.
      const base = normal
      for (let g = 0.5; g <= reglas.toleranciaPlanoGrados + 1e-9; g += 0.5) {
        const inc = inclinaciones(normal), peor = grupo[inc.indexOf(Math.max(...inc))]
        const giro = cruz(base, peor.eje)
        if (largo(giro) < 1e-9) break
        normal = unidad(apl(rotEje(giro, radianes(g)), base)); desvio = g
        if (Math.max(...inclinaciones(normal)) <= reglas.inclinacionMaxGrados) break
      }
    }
    if (grupo.length > 1 && !trabajo.planoSonrisa) anota('sonrisa-estimada', 'Plano de sonrisa', null,
      `${nombreGrupo}: no viene del diseño; se tomó el promedio de los ejes de inserción. La altura relativa entre unidades depende de este plano: indícalo.`)
    if (grupo.length > 1) anota('ligadura', 'Ligadura del grupo', true,
      `${nombreGrupo}: inclinación y altura compartidas${desvio ? `; plano apartado ${desvio.toFixed(1)}° de la sonrisa para caber en la inclinación` : ''}.`)

    const R0 = rotDesdeHasta(normal, [0, 0, 1])
    const C = caja(new Float32Array(grupo.flatMap((u) => { const c = caja(u.tri); return [...c.min, ...c.max] }))).centro
    const enDisco = (u, R) => transformar(u.tri, R, s, escala(apl(R, C), -s))

    // 4) Altura. Con ligadura, una sola para el grupo; se conserva la relación vertical de boca.
    const rangos = grupo.map((u) => extremos(enDisco(u, R0), [0, 0, 1]))
    const alto = Math.max(...rangos.map((r) => r[1])) - Math.min(...rangos.map((r) => r[0]))
    const lo = -disco.grosor / 2 + reglas.pielMm - Math.min(...rangos.map((r) => r[0]))
    const hi = disco.grosor / 2 - reglas.pielMm - Math.max(...rangos.map((r) => r[1]))
    let tz
    if (lo > hi + 1e-9) {
      tz = (lo + hi) / 2
      anota('grosor', 'Cabe en el grosor del disco', false, `${nombreGrupo} mide ${alto.toFixed(1)} mm crudos de alto; con la piel hace falta un disco de ${(alto + 2 * reglas.pielMm).toFixed(1)} mm o más (este es de ${disco.grosor}).`)
    } else {
      anota('grosor', 'Cabe en el grosor del disco', true, `${nombreGrupo}: ${alto.toFixed(1)} mm crudos de alto; margen vertical de ${(hi - lo).toFixed(1)} mm.`)
      if (hayCapas) {
        const ref = grupo.filter((u) => u.visible)
        const topes = (ref.length ? ref : grupo).map((u) => rangos[grupo.indexOf(u)][1])
        const ideal = zFrontera + s * reglas.transicion.distanciaMm - (Math.max(...topes) + Math.min(...topes)) / 2
        tz = Math.max(lo, Math.min(hi, ideal))
      } else tz = (lo + hi) / 2
    }

    for (const [k, u] of grupo.entries()) {
      // 5) Giro libre alrededor del eje del disco: lleva la inclinación al plano que la máquina gira sin límite.
      const e0 = apl(R0, u.eje)
      const inclinacion = grados(Math.acos(Math.max(-1, Math.min(1, e0[2]))))
      let phi = 0
      if (inclinacion > 0.05 && inclinacionLibre === 'YZ') phi = Math.atan2(e0[0], e0[1])
      if (inclinacion > 0.05 && inclinacionLibre === 'XZ') phi = Math.atan2(-e0[1], e0[0])
      const R = mulM(rotZ(phi), R0)
      const eje = apl(R, u.eje)
      anota('inclinacion', 'Inclinación dentro del recorrido', inclinacion <= reglas.inclinacionMaxGrados + 1e-6,
        `${inclinacion.toFixed(1)}° respecto al eje del disco (máximo ${reglas.inclinacionMaxGrados}°).`, u.id)

      const malla = enDisco(u, R)
      const cj = caja(malla)
      let radio = 0
      for (let i = 0; i < malla.length; i += 3) radio = Math.max(radio, Math.hypot(malla[i] - cj.centro[0], malla[i + 1] - cj.centro[1]))
      // Huella = pieza + foso + lo que la fresa de desbaste corta de más en la orilla + media pared.
      const huella = radio + (anchoFosoMm ?? reglas.fosoMm + fresaDesbasteMm) + fresaDesbasteMm / 2 + reglas.paredMm / 2
      salida.push({ u, grupo: gi, R, C, eje, inclinacion, phi, mallaBase: malla, centroXY: [cj.centro[0], cj.centro[1]], huella, tz, rango: rangos[k] })
    }
  }

  // 6) Acomodo en XY: del centro hacia afuera, sin tocarse y dentro del diámetro útil.
  const puestos = ocupado.map((o) => ({ x: o.x, y: o.y, r: o.r }))
  const candidatos = [[0, 0]]
  for (let r = 1; r <= disco.radioUtil; r += 1) {
    const n = Math.max(6, Math.round(2 * Math.PI * r / 1.5))
    for (let k = 0; k < n; k++) candidatos.push([r * Math.cos(2 * Math.PI * k / n), r * Math.sin(2 * Math.PI * k / n)])
  }
  for (const it of salida) {
    const libre = candidatos.find(([x, y]) => Math.hypot(x, y) + it.huella <= disco.radioUtil && puestos.every((p) => Math.hypot(x - p.x, y - p.y) >= p.r + it.huella))
    if (!libre) {
      anota('cabe', 'Cabe en el disco', false, `No hay sitio para una huella de ${(2 * it.huella).toFixed(1)} mm dentro del diámetro útil de ${(2 * disco.radioUtil).toFixed(0)} mm.`, it.u.id)
      it.xy = [0, 0]
    } else {
      it.xy = libre
      puestos.push({ x: libre[0], y: libre[1], r: it.huella })
    }
  }
  if (!informe.some((r) => r.id === 'cabe')) anota('cabe', 'Cabe en el disco', true, `${salida.length} unidad(es) dentro del diámetro útil de ${(2 * disco.radioUtil).toFixed(0)} mm.`)

  // 7) Dirección vestibular (para los conectores): dada o estimada por la curva de la arcada.
  const conArco = us.length >= 3 ? (() => {
    const n = unidad(us.reduce((a, u) => suma(a, u.eje), [0, 0, 0]))
    const ex = unidad(cruz(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), ey = cruz(n, ex)
    const cs = us.map((u) => caja(u.tri).centro)
    const c2 = circulo(cs.map((c) => [punto(c, ex), punto(c, ey)]))
    if (!c2) return null
    return (u) => { const c = caja(u.tri).centro; return unidad(suma(escala(ex, punto(c, ex) - c2.c[0]), escala(ey, punto(c, ey) - c2.c[1]))) }
  })() : null

  // 8) Transformación final y lecturas por unidad.
  const unidades = salida.map((it) => {
    const { u, R } = it
    const t = [it.xy[0] - it.centroXY[0], it.xy[1] - it.centroXY[1], it.tz]
    const malla = transformar(it.mallaBase, undefined, 1, t)
    const [zLo, zHi] = [it.rango[0] + it.tz, it.rango[1] + it.tz]
    // p_disco = R·s·(p − C) + t  ⇒  traslación completa para aplicar al STL original:
    const reparto = repartoPorCapas(disco, zLo, zHi)
    const lectura = {
      id: u.id, ...(u.fdi ? { fdi: u.fdi } : {}), grupo: it.grupo, visible: u.visible,
      rotacion: R, escala: s, mallaEnDisco: malla,
      // p_disco = escala·rotacion·p + traslacion, con p en el marco del STL original.
      traslacion: resta(t, escala(apl(R, it.C), s)),
      ejeOriginal: u.eje,
      ejeEnDisco: it.eje, ejeEstimado: !!u.estimado, inclinacionGrados: it.inclinacion, giroGrados: grados(it.phi),
      centro: [it.xy[0], it.xy[1], (zLo + zHi) / 2], huellaMm: it.huella,
      zArriba: zHi, zAbajo: zLo,
      cotas: {
        bordeDesdeCaraSuperiorMm: disco.grosor / 2 - zHi,
        baseDesdeCaraInferiorMm: zLo + disco.grosor / 2,
        inclinacionGrados: it.inclinacion,
      },
      capas: reparto,
    }
    if (zFrontera !== null) {
      const d = (zHi - zFrontera) / s
      lectura.transicionDesdeBordeMm = d
      if (u.visible) anota('transicion', 'Transición de color en su franja', Math.abs(d - reglas.transicion.distanciaMm) <= reglas.transicion.toleranciaMm + 1e-9,
        `La frontera cae a ${d.toFixed(2)} mm del borde incisal (objetivo ${reglas.transicion.distanciaMm} ± ${reglas.transicion.toleranciaMm} mm finales).`, u.id)
    }
    const vest = u.vestibular ? unidad(u.vestibular) : conArco ? conArco(u) : null
    lectura.vestibularEnDisco = vest ? unidad(apl(R, vest)) : null
    lectura.vestibularEstimada = !u.vestibular && !!vest
    for (const [pi, pc] of (u.puntosCriticos || []).entries()) {
      // La traslación total sale de comparar un vértice antes y después de colocar.
      const z = apl(R, escala(pc.p, s))[2] + (malla[2] - apl(R, escala([u.tri[0], u.tri[1], u.tri[2]], s))[2])
      const capa = capaEn(disco, z), min = pc.minMPa ?? reglas.minMPaPuntosCriticos
      if (capa.resistenciaMPa) anota('resistencia', 'Punto crítico en capa resistente', capa.resistenciaMPa >= min,
        `Punto ${pi + 1}: capa «${capa.nombre}» de ${capa.resistenciaMPa} MPa (mínimo ${min}).`, u.id)
      else anota('resistencia', 'Punto crítico en capa resistente', null, `Punto ${pi + 1}: el disco no declara resistencia por capa.`, u.id)
    }
    return lectura
  })

  if (!disco.calibrado) anota('disco-ejemplo', 'Disco con ficha del fabricante', null, `«${disco.nombre}» usa capas de ejemplo: el color y la altura de capa no son reales hasta cargar la ficha.`)
  return {
    reglas, informe, unidades,
    ok: informe.every((r) => r.ok !== false),
    disco: { id: disco.id, nombre: disco.nombre, grosor: disco.grosor, factor: disco.factor, radioUtil: disco.radioUtil, capas: disco.capas, calibrado: disco.calibrado },
  }
}
