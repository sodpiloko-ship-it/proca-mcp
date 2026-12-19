// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Pruebas del fresado con piezas sintéticas (ningún dato de pacientes).
 *  Correr: node --test proca-mcp/fresado/ */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { coronaSintetica } from './pieza-sintetica.mjs'
import { leerSTL, escribirSTL, rotEje, rotX, apl, grados, anguloEntre, caja, extremos, unidad } from './geometria.mjs'
import { rasterizar, centroDeBola, superficieDeBola, aguaRetenida } from './mapa.mjs'
import { armarDisco, repartoPorCapas } from './disco.mjs'
import { colocar, estimarEje } from './colocacion.mjs'
import { planear, generar, carpetaNueva, juegoDeFresas, maquinaDe } from './trabajo.mjs'
import { escribirNC, leerNC, enMaquina, anguloDeA } from './post-roland.mjs'
import { generarUnidad, aDisco } from './trayectorias.mjs'

const tmp = () => mkdtempSync(path.join(tmpdir(), 'proca-fresado-'))
const RAPIDO = { celdaMm: 0.1 }

test('STL: lo que se escribe se vuelve a leer igual', () => {
  const tri = coronaSintetica({ pasos: 8, gajos: 16 })
  const f = path.join(tmp(), 'c.stl')
  escribirSTL(f, tri)
  const otra = leerSTL(f)
  assert.equal(otra.length, tri.length)
  for (let i = 0; i < tri.length; i += 97) assert.ok(Math.abs(otra[i] - tri[i]) < 1e-6)
})

test('mapa: una bola que sigue su superficie de centros no invade un escalón', () => {
  const m = { nx: 60, ny: 5, x0: 0, y0: 0, celda: 0.1 }
  const T = new Float32Array(300)
  for (let j = 0; j < 5; j++) for (let i = 0; i < 60; i++) T[j * 60 + i] = i < 30 ? 2 : 0
  const Z = centroDeBola(m, T, 0.5), todo = new Uint8Array(300).fill(1)
  const P = superficieDeBola(m, Z, todo, 0.5)
  for (let k = 0; k < 300; k++) assert.ok(P[k] >= T[k] - 1e-6, `invade en ${k}`)
  // Lejos del escalón la bola llega al piso; al pie del escalón deja la esquina sin alcanzar.
  assert.ok(Math.abs(P[2 * 60 + 55] - 0) < 1e-6)
  assert.ok(P[2 * 60 + 31] > 0.1)
})

test('eje de inserción: se estima y distingue el asiento de la cara oclusal', () => {
  const giro = rotEje([1, 0.3, 0], 0.4)
  const tri = coronaSintetica({ rotacion: giro, traslacion: [12, -3, 40] })
  const real = [giro[2], giro[5], giro[8]]
  const e = estimarEje(tri)
  assert.ok(grados(anguloEntre(e.eje, real)) < 3, `error de ${grados(anguloEntre(e.eje, real)).toFixed(2)}°`)
  assert.ok(e.confianzaLado > 0.9)
  assert.ok(e.asientoHondoMm > 4)
})

test('disco: las capas cubren el grosor y el reparto suma 1', () => {
  const d = armarDisco({ id: 'ejemplo-color-5', grosorMm: 18 })
  assert.equal(d.capas[0].zArriba, 9)
  assert.ok(Math.abs(d.capas.at(-1).zAbajo + 9) < 1e-9)
  const r = repartoPorCapas(d, -3, 6)
  assert.ok(Math.abs(r.reduce((a, c) => a + c.fraccion, 0) - 1) < 1e-9)
  assert.throws(() => armarDisco({ id: 'no-existe' }))
})

test('colocación: la transición de color cae donde se pide y la pieza queda dentro del disco', () => {
  const disco = armarDisco({ id: 'ejemplo-color-5', grosorMm: 16 })
  const col = colocar({ unidades: [{ id: 'A', tri: coronaSintetica(), eje: [0, 0, 1] }], reglas: { transicion: { frontera: 1, distanciaMm: 2.5, toleranciaMm: 0.3 } } }, disco)
  const u = col.unidades[0]
  assert.ok(Math.abs(u.transicionDesdeBordeMm - 2.5) < 1e-3)
  assert.ok(u.zArriba <= 8 - 0.5 + 1e-6 && u.zAbajo >= -8 + 0.5 - 1e-6)
  assert.ok(col.informe.find((r) => r.id === 'transicion').ok)
  // El STL colocado mide lo mismo que el original por el factor de contracción.
  const alto = extremos(u.mallaEnDisco, [0, 0, 1])
  assert.ok(Math.abs((alto[1] - alto[0]) - 8 * disco.factor) < 0.02)
})

test('colocación: un grupo comparte inclinación y conserva su relación vertical; XY y giro quedan libres', () => {
  const disco = armarDisco({ id: 'ejemplo-color-5', grosorMm: 20 })
  // Tres coronas en arco, con el borde incisal a distinta altura y el plano de sonrisa inclinado.
  const sonrisa = unidad([0.15, -0.1, 1])
  const piezas = [[-9, 2, 0], [0, 0, 0.8], [9, 2, -0.4]].map((t, i) => ({ id: `u${i + 1}`, tri: coronaSintetica({ traslacion: t, pasos: 16, gajos: 48 }), eje: [0, 0, 1] }))
  const col = colocar({ unidades: piezas, planoSonrisa: sonrisa }, disco)
  const us = col.unidades
  assert.equal(new Set(us.map((u) => u.grupo)).size, 1)
  for (const u of us) {
    const n = apl(u.rotacion, sonrisa)
    assert.ok(Math.abs(n[2] - 1) < 1e-6, 'el plano de sonrisa debe quedar paralelo a las capas')
  }
  // Relación vertical de boca, medida a lo largo de la normal de la sonrisa, escalada.
  const altos = piezas.map((p) => extremos(p.tri, sonrisa)[1])
  for (let i = 1; i < 3; i++) assert.ok(Math.abs((us[i].zArriba - us[0].zArriba) - disco.factor * (altos[i] - altos[0])) < 1e-3)
  // No se enciman: los centros distan al menos la suma de huellas.
  for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
    assert.ok(Math.hypot(us[i].centro[0] - us[j].centro[0], us[i].centro[1] - us[j].centro[1]) >= us[i].huellaMm + us[j].huellaMm - 1e-6)
  }
  assert.ok(col.informe.some((r) => r.id === 'ligadura' && r.ok))
  // La inclinación de cada unidad queda en el plano del eje A (componente X nula).
  for (const u of us) assert.ok(Math.abs(u.ejeEnDisco[0]) < 1e-6)
})

test('colocación: avisa cuando el disco es delgado y detiene el trabajo', () => {
  const r = generar({ nombre: 'delgado', unidades: [{ id: 'A', tri: coronaSintetica(), eje: [0, 0, 1] }], disco: { id: 'ejemplo-monocapa', grosorMm: 10 }, salida: tmp() })
  assert.equal(r.ok, false)
  assert.match(r.detenido, /grosor/)
  assert.equal(r.archivos, undefined)
})

test('trabajo completo: programa NC que, leído y simulado, no invade y suelta la pieza como se diseñó', () => {
  const dir = tmp()
  const r = generar({ nombre: 'corona', unidades: [{ id: 'A', tri: coronaSintetica(), eje: [0, 0, 1] }], disco: { id: 'ejemplo-color-5', grosorMm: 16 }, params: RAPIDO, salida: path.join(dir, 'out') })
  const s = r.simulacion[0]
  assert.ok(Math.max(s.arriba.invasionMaxMm, s.abajo.invasionMaxMm) <= 0.02, `invasión ${s.arriba.invasionMaxMm} / ${s.abajo.invasionMaxMm}`)
  assert.equal(s.rapidosEnMaterial, 0)
  assert.ok(s.fosoAbiertoPct >= 95, `foso ${s.fosoAbiertoPct}`)
  assert.equal(s.cortados, 2)
  assert.equal(s.enPie, 1)
  assert.ok(s.arriba.excesoP95Mm < 0.12 && s.abajo.excesoP95Mm < 0.12)
  for (const f of [r.archivos.programa, r.archivos.leeme, r.archivos.reporte, r.archivos.trayectorias, r.archivos.referencia, ...r.archivos.capas]) assert.ok(existsSync(f), f)
  const nc = readFileSync(r.archivos.programa, 'latin1')
  assert.ok(nc.startsWith('%\r\nG90\r\nG21\r\n'))
  assert.match(nc, /M06T2\r\nS30000\r\nM03/)       // desbaste con la bola de 2 mm en el puesto 2
  assert.match(nc, /G00A180\.000|G00A-180\.000/)   // la cara del asiento se fresa girando A media vuelta
  assert.ok(!/[B]-?\d/.test(nc), 'el programa no debe usar el eje B')
  assert.match(readFileSync(r.archivos.leeme, 'utf8'), /NO VALIDADO EN MÁQUINA/)
  // La fisura es más fina que la fresa de 0.6: la regla de fresabilidad debe decirlo.
  assert.equal(r.informe.find((x) => x.id === 'fresable-arriba').ok, false)
  assert.equal(r.informe.find((x) => x.id === 'fresable-abajo').ok, true)
  // Nunca sobrescribe: la misma salida pedida otra vez da otra carpeta.
  assert.notEqual(carpetaNueva({ unidades: [], salida: path.join(dir, 'out') }), path.join(dir, 'out'))
})

test('salida NC: ida y vuelta conserva los puntos en el marco del disco', () => {
  const disco = armarDisco({ id: 'ejemplo-monocapa', grosorMm: 16 })
  const { fresas, porId } = juegoDeFresas()
  const maquina = maquinaDe('roland-dwx-53d')
  const col = colocar({ unidades: [{ id: 'A', tri: coronaSintetica({ pasos: 16, gajos: 48 }), eje: [0, 0, 1] }] }, disco)
  const g = generarUnidad(col.unidades[0], disco, fresas, { celdaMm: 0.15 })
  const nc = escribirNC(g.ops, porId, maquina)
  const leidas = leerNC(nc.texto, maquina)
  // Todos los puntos de corte del programa leído, llevados al disco, coinciden con los originales.
  const original = [], leido = []
  for (const o of g.ops) for (let i = 0; i < o.mov.length; i += 4) if (o.mov[i + 3] !== 0) original.push(aDisco(o.montaje, [o.mov[i], o.mov[i + 1], o.mov[i + 2]]))
  for (const o of leidas) for (let i = 4; i < o.mov.length; i += 4) if (o.mov[i + 3] !== 0) leido.push(aDisco(o.montaje, [o.mov[i], o.mov[i + 1], o.mov[i + 2]]))
  assert.equal(leido.length, original.length)
  let peor = 0
  for (let i = 0; i < original.length; i++) peor = Math.max(peor, Math.hypot(original[i][0] - leido[i][0], original[i][1] - leido[i][1], original[i][2] - leido[i][2]))
  assert.ok(peor < 2e-3, `desvío de ${peor} mm`)
})

test('unidad inclinada: la inclinación va toda al eje A y el programa sigue sin invadir', () => {
  // Dos coronas del mismo grupo con ejes distintos: una queda inclinada respecto a la sonrisa.
  const inclinada = rotEje([0.6, 0.8, 0], 0.26) // 15° alrededor de un eje cualquiera del plano oclusal
  const piezas = [
    { id: 'recta', tri: coronaSintetica({ pasos: 20, gajos: 64 }), eje: [0, 0, 1] },
    { id: 'inclinada', tri: coronaSintetica({ pasos: 20, gajos: 64, rotacion: inclinada, traslacion: [14, 0, 0] }), eje: [inclinada[2], inclinada[5], inclinada[8]] },
  ]
  const r = generar({ nombre: 'dos', unidades: piezas, planoSonrisa: [0, 0, 1], disco: { id: 'ejemplo-color-5', grosorMm: 20 }, params: { celdaMm: 0.12 }, salida: path.join(tmp(), 'out') })
  const u = r.unidades.find((x) => x.id === 'inclinada')
  assert.ok(Math.abs(u.inclinacionGrados - grados(0.26)) < 0.05)
  assert.ok(Math.abs(u.ejeEnDisco[0]) < 1e-6)
  const nc = readFileSync(r.archivos.programa, 'latin1')
  const angulos = [...nc.matchAll(/G00A(-?\d+\.\d+)/g)].map((m) => Number(m[1]))
  assert.ok(angulos.some((a) => Math.abs(Math.abs(a) - grados(0.26)) < 0.05), `ángulos de A: ${angulos.join(', ')}`)
  for (const s of r.simulacion) {
    assert.ok(Math.max(s.arriba.invasionMaxMm, s.abajo.invasionMaxMm) <= 0.03, `invasión en ${s.unidad}`)
    assert.equal(s.rapidosEnMaterial, 0)
  }
})

test('planear: da colocación y reglas sin escribir nada', () => {
  const dir = tmp(), f = path.join(dir, 'c.stl')
  escribirSTL(f, coronaSintetica({ pasos: 16, gajos: 48 }))
  const p = planear({ unidades: [{ id: 'A', stl: f }], disco: { id: 'ejemplo-composicion-4', grosorMm: 18 } })
  assert.equal(p.colocacion.unidades.length, 1)
  assert.ok(p.colocacion.unidades[0].ejeEstimado)
  assert.ok(p.colocacion.informe.some((r) => r.id === 'eje-estimado' && r.ok === null))
  assert.ok(p.colocacion.unidades[0].capas.some((c) => c.resistenciaMPa))
})
