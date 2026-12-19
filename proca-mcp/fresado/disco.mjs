// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** El disco y sus capas. Marco del disco: origen en el centro, Z a lo largo del eje, +Z hacia la
 *  cara superior (donde está la capa incisal). Medidas en milímetros de disco CRUDO (presinterizado).
 *  La pieza llega en tamaño final y se agranda con el factor de contracción del disco. */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const leer = (f) => JSON.parse(readFileSync(path.join(AQUI, 'catalogo', f), 'utf8'))

export const catalogoDiscos = () => leer('discos.json').discos
export const catalogoFresas = () => leer('fresas.json')
export const catalogoMaquinas = () => leer('maquinas.json').maquinas

/** Arma el disco de trabajo. `def` puede traer {id, grosorMm, factorContraccion, capas}. */
export function armarDisco(def = {}) {
  const cat = catalogoDiscos()
  const id = def.id || 'ejemplo-color-5'
  const base = cat[id]
  if (!base) throw new Error(`No conozco el disco «${id}». Disponibles: ${Object.keys(cat).join(', ')}`)
  const grosor = Number(def.grosorMm ?? 18)
  if (!(grosor >= 8 && grosor <= 40)) throw new Error(`Grosor de disco fuera de rango: ${def.grosorMm} mm`)
  const factor = Number(def.factorContraccion ?? base.factorContraccion)
  if (!(factor >= 1 && factor <= 1.4)) throw new Error(`Factor de contracción fuera de rango: ${factor}`)
  const crudas = def.capas || base.capas
  let previo = 0
  const capas = crudas.map((c, i) => {
    if (!(c.hasta > previo && c.hasta <= 1 + 1e-9)) throw new Error(`Capa ${i + 1} mal definida: «hasta» debe crecer hasta 1.`)
    const capa = { ...c, indice: i, zArriba: grosor / 2 - grosor * previo, zAbajo: grosor / 2 - grosor * c.hasta }
    previo = c.hasta
    return capa
  })
  if (Math.abs(previo - 1) > 1e-6) throw new Error('Las capas no cubren todo el grosor del disco.')
  return {
    id, nombre: base.nombre, calibrado: !!base.calibrado && !def.capas, grosor, factor,
    radio: base.diametroMm / 2, radioUtil: (def.diametroUtilMm ?? base.diametroUtilMm) / 2, capas,
  }
}

/** Capa que contiene la altura z (marco del disco). */
export function capaEn(disco, z) {
  for (const c of disco.capas) if (z <= c.zArriba + 1e-9 && z >= c.zAbajo - 1e-9) return c
  return z > 0 ? disco.capas[0] : disco.capas[disco.capas.length - 1]
}

/** Reparto de un tramo vertical [zAbajo, zArriba] entre las capas: fracción de altura en cada una. */
export function repartoPorCapas(disco, zAbajo, zArriba) {
  const alto = Math.max(1e-9, zArriba - zAbajo)
  return disco.capas.map((c) => {
    const tramo = Math.max(0, Math.min(zArriba, c.zArriba) - Math.max(zAbajo, c.zAbajo))
    return { capa: c.nombre, fraccion: tramo / alto, ...(c.resistenciaMPa ? { resistenciaMPa: c.resistenciaMPa } : {}) }
  })
}
