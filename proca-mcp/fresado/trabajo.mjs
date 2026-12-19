// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Un trabajo de fresado de punta a punta: colocar con reglas → trayectorias → programa NC →
 *  leer el programa escrito → simularlo → escribir resultados.
 *
 *  `planear` es rápido (segundos) y no escribe nada: sirve para ver la colocación y las reglas en
 *  vivo. `generar` hace todo y escribe en una carpeta nueva; nunca sobrescribe una existente. */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { armarDisco, catalogoFresas, catalogoMaquinas } from './disco.mjs'
import { colocar } from './colocacion.mjs'
import { generarUnidad, aDisco, minutosDe, medir, ORDEN_FASE, mezclarParams, anchoDeFoso } from './trayectorias.mjs'
import { simularUnidad } from './simulador.mjs'
import { escribirNC, leerNC, leeme } from './post-roland.mjs'
import { escribirSTL, unir } from './geometria.mjs'

export function juegoDeFresas(def = {}) {
  const cat = catalogoFresas(), juego = { ...cat.juego, ...(def || {}) }
  const fresas = {}
  for (const [rol, id] of Object.entries(juego)) {
    if (!cat.fresas[id]) throw new Error(`No conozco la fresa «${id}». Disponibles: ${Object.keys(cat.fresas).join(', ')}`)
    fresas[rol] = { id, ...cat.fresas[id] }
  }
  return { fresas, porId: Object.fromEntries(Object.values(fresas).map((f) => [f.id, f])) }
}

export function maquinaDe(id = 'roland-dwx-53d') {
  const m = catalogoMaquinas()[id]
  if (!m) throw new Error(`No conozco la máquina «${id}». Disponibles: ${Object.keys(catalogoMaquinas()).join(', ')}`)
  return { id, ...m }
}

/** Colocación y reglas, sin trayectorias. No escribe nada. */
export function planear(def) {
  const disco = armarDisco(def.disco)
  const { fresas } = juegoDeFresas(def.fresas)
  const params = mezclarParams(def.params)
  const col = colocar({ ...def, reglas: { fosoMm: params.fosoMm, ...(def.reglas || {}) } }, disco, { fresaDesbasteMm: fresas.desbaste.diametroMm, anchoFosoMm: anchoDeFoso(params, fresas), ocupado: def.ocupado || [] })
  return { disco, colocacion: col }
}

/** Carpeta de salida nueva: si la pedida ya tiene archivos, se le añade fecha y hora. */
export function carpetaNueva(def) {
  const primero = def.unidades.find((u) => u.stl)?.stl
  const base = def.salida ? path.resolve(def.salida)
    : path.join(primero ? path.dirname(path.resolve(primero)) : process.cwd(), `fresado-${(def.nombre || 'trabajo').replace(/[^\p{L}\p{N}.\- ]/gu, '_')}`)
  if (!existsSync(base) || !readdirSync(base).length) return base
  const sello = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
  return `${base}-${sello}`
}

/** Cilindro cerrado entre dos alturas (para las capas del disco en el STL de referencia). */
function cilindro(radio, z0, z1, gajos = 96) {
  const t = []
  for (let k = 0; k < gajos; k++) {
    const a = 2 * Math.PI * k / gajos, b = 2 * Math.PI * (k + 1) / gajos
    const ax = radio * Math.cos(a), ay = radio * Math.sin(a), bx = radio * Math.cos(b), by = radio * Math.sin(b)
    t.push(ax, ay, z0, bx, by, z0, bx, by, z1, ax, ay, z0, bx, by, z1, ax, ay, z1)
    t.push(0, 0, z1, ax, ay, z1, bx, by, z1, 0, 0, z0, bx, by, z0, ax, ay, z0)
  }
  return Float32Array.from(t)
}

const limpio = (lectura) => { const { mallaEnDisco, ...resto } = lectura; return resto }

/** Trabajo completo. `progreso(pct, etapa)` es opcional; `previo` evita repetir un `planear` ya hecho. */
export function generar(def, progreso = () => {}, previo = null) {
  const inicio = Date.now()
  progreso(2, 'Colocando según las reglas')
  const { disco, colocacion } = previo || planear(def)
  const { fresas, porId } = juegoDeFresas(def.fresas)
  const maquina = maquinaDe(def.maquina)
  const informe = [...colocacion.informe]
  const anota = (id, nombre, ok, detalle, unidad) => informe.push({ id, nombre, ok, detalle, ...(unidad ? { unidad } : {}) })
  const bloquea = informe.filter((r) => r.ok === false && ['grosor', 'cabe', 'inclinacion'].includes(r.id))
  const base = {
    nombre: def.nombre || 'trabajo', maquina: { id: maquina.id, nombre: maquina.nombre, validado: !!maquina.validado },
    disco: colocacion.disco, reglas: colocacion.reglas,
    unidades: colocacion.unidades.map(limpio),
  }
  if (bloquea.length) {
    return { ...base, ok: false, informe, detenido: `No se generan trayectorias: ${bloquea.map((b) => b.nombre.toLowerCase()).join('; ')}.` }
  }

  // Trayectorias por unidad.
  const porUnidad = [], todas = []
  colocacion.unidades.forEach((u, i) => {
    progreso(5 + 55 * i / colocacion.unidades.length, `Trayectorias de la unidad ${u.id}`)
    const g = generarUnidad(u, disco, fresas, def.params, anota)
    porUnidad.push({ lectura: u, ...g })
    todas.push(...g.ops)
  })
  // Orden global: por fase (así cada fresa entra una sola vez por fase), luego por unidad.
  const orden = colocacion.unidades.map((u) => u.id)
  todas.sort((a, b) => ORDEN_FASE.indexOf(a.fase) - ORDEN_FASE.indexOf(b.fase) || orden.indexOf(a.unidad) - orden.indexOf(b.unidad))

  progreso(62, 'Escribiendo el programa')
  const nc = escribirNC(todas, porId, maquina)
  const rapido = Math.min(maquina.avanceMaxMmMin.xy, maquina.avanceMaxMmMin.z)
  const minutos = minutosDe(todas, porId, rapido)

  // Verificación: se simula el programa LEÍDO del texto, no las trayectorias en memoria.
  const leidas = leerNC(nc.texto, maquina)
  const P = porUnidad[0].params
  const simulaciones = []
  colocacion.unidades.forEach((u, i) => {
    progreso(65 + 30 * i / colocacion.unidades.length, `Simulando la unidad ${u.id}`)
    const s = simularUnidad(u, disco, leidas, porId, {
      celdaMm: def.celdaSimulacionMm || Math.max(0.03, P.celdaMm * 0.75), conectores: porUnidad[i].conectores,
      anchoFosoMm: P.anchoFoso, rDesbaste: fresas.desbaste.diametroMm / 2, toleranciaMm: def.toleranciaMm || 0.05,
    })
    const { mapas, ...resumen } = s
    simulaciones.push({ unidad: u.id, ...resumen })
    const porCortar = porUnidad[i].conectores.filter((c) => c.cortar).length, enPie = porUnidad[i].conectores.length - porCortar
    const inv = Math.max(s.arriba.invasionMaxMm, s.abajo.invasionMaxMm)
    anota('sim-invasion', 'El programa no invade la pieza', inv <= 0.02, `Invasión máxima ${(inv * 1000).toFixed(0)} µm (límite 20 µm).`, u.id)
    anota('sim-rapidos', 'Rápidos fuera del material', s.rapidosEnMaterial === 0, `${s.rapidosEnMaterial} rápido(s) atraviesan material.`, u.id)
    anota('sim-foso', 'El foso queda abierto de lado a lado', s.fosoAbiertoPct >= 95, `${s.fosoAbiertoPct.toFixed(1)} % del foso abierto.`, u.id)
    anota('sim-conectores', 'Conectores como se diseñaron', s.cortados === porCortar && s.enPie === enPie,
      `${s.cortados} de ${porCortar} cortados por la fresa; ${s.enPie} en pie (se esperaban ${enPie}).`, u.id)
    anota('sim-ajuste', 'Superficie dentro de tolerancia', Math.min(s.arriba.dentroDeToleranciaPct, s.abajo.dentroDeToleranciaPct) >= 90,
      `Oclusal ${s.arriba.dentroDeToleranciaPct.toFixed(1)} % · asiento ${s.abajo.dentroDeToleranciaPct.toFixed(1)} % dentro de ±${((def.toleranciaMm || 0.05) * 1000).toFixed(0)} µm; sobrante p95 ${(Math.max(s.arriba.excesoP95Mm, s.abajo.excesoP95Mm) * 1000).toFixed(0)} µm.`, u.id)
  })
  if (!maquina.validado) anota('maquina', 'Salida validada en máquina', null, `${maquina.nombre}: programa sin probar en la fresadora; faltan por medir ${maquina.sinConfirmar.length} supuestos.`)
  if (Object.values(fresas).some((f) => !f.calibrado)) anota('avances', 'Avances calibrados', null, 'Avances, entrada y rpm son valores de arranque; el tiempo estimado no es real hasta calibrarlos.')

  // Resultados a disco.
  progreso(96, 'Escribiendo resultados')
  const salida = carpetaNueva(def)
  mkdirSync(salida, { recursive: true })
  const verificacion = informe.filter((r) => r.id.startsWith('sim-') || r.id === 'maquina' || r.id === 'avances')
  const archivos = {
    programa: path.join(salida, 'programa.nc'),
    leeme: path.join(salida, 'programa-LEEME.txt'),
    reporte: path.join(salida, 'reporte.json'),
    trayectorias: path.join(salida, 'trayectorias.json'),
    referencia: path.join(salida, 'referencia-colocacion.stl'),
    capas: [],
  }
  writeFileSync(archivos.programa, nc.texto, 'latin1')
  writeFileSync(archivos.leeme, leeme({ nombre: base.nombre, maquina, fresasPorId: porId, ops: todas, minutos, disco, verificacion }), 'utf8')
  escribirSTL(archivos.referencia, unir(colocacion.unidades.map((u) => u.mallaEnDisco)), 'PROCA referencia de colocacion (disco crudo)')
  for (const c of disco.capas) {
    const f = path.join(salida, `referencia-capa-${c.indice + 1}-${c.nombre.replace(/[^\p{L}\p{N}\- ]/gu, '_')}.stl`)
    escribirSTL(f, cilindro(disco.radio, c.zAbajo, c.zArriba), `capa ${c.nombre}`)
    archivos.capas.push(f)
  }
  const red = (v) => Math.round(v * 1000) / 1000
  const trayectorias = todas.map((o) => {
    const pts = new Array(o.mov.length)
    for (let i = 0; i < o.mov.length; i += 4) {
      const p = aDisco(o.montaje, [o.mov[i], o.mov[i + 1], o.mov[i + 2]])
      pts[i] = red(p[0]); pts[i + 1] = red(p[1]); pts[i + 2] = red(p[2]); pts[i + 3] = o.mov[i + 3]
    }
    const l = medir(o.mov), f = porId[o.fresa]
    return { fase: o.fase, lado: o.lado, unidad: o.unidad, fresa: o.fresa, diametroMm: f.diametroMm, corteMm: red(l.corte), rapidoMm: red(l.rapido), minutos: red(l.corte / f.avanceMmMin + l.entrada / f.entradaMmMin + l.rapido / rapido), puntos: pts }
  })
  writeFileSync(archivos.trayectorias, JSON.stringify(trayectorias))
  const resultado = {
    ...base,
    ok: informe.every((r) => r.ok !== false),
    informe,
    conectores: Object.fromEntries(porUnidad.map((p) => [p.lectura.id, p.conectores])),
    operaciones: trayectorias.map(({ puntos, ...o }) => ({ ...o, puntos: puntos.length / 4 })),
    programa: { lineas: nc.lineas, cambiosDeFresa: nc.cambios, girosDeA: nc.giros, minutosEstimados: red(minutos) },
    simulacion: simulaciones,
    params: (({ rAcabado, bandaFina, ...p }) => p)(P),
    salida, archivos,
    segundosDeCalculo: Math.round((Date.now() - inicio) / 100) / 10,
    advertencia: 'NO VALIDADO EN MÁQUINA: comprobado sólo en simulación.',
  }
  writeFileSync(archivos.reporte, JSON.stringify(resultado, null, 2))
  progreso(100, 'Listo')
  return resultado
}
