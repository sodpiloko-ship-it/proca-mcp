// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// PROCA Guarda — cóndilos desde el CBCT del caso (el que ya está registrado a los escaneos en el articulador).
// Reusa la medición del articulador (volumen.js): busca la cabeza de cada cóndilo siguiendo el hueso desde los dientes
// inferiores, ajusta una esfera y mide la guía de la eminencia. Es una PROPUESTA: el humano la confirma mirando los cortes.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { ART, Ma, montar } from './motor.mjs'
import * as V from './vista.mjs'

const K = await import(pathToFileURL(path.join(ART, 'app/js/volumen.js')).href)
const { v, apl, aplDir, mul, invRigida } = Ma

function volumen(cb) {
  const b = readFileSync(cb.archivo), n = cb.dims[0] * cb.dims[1] * cb.dims[2]
  if (b.byteLength < n * 2) throw new Error('cbct.vol no coincide con las dimensiones del caso')
  const datos = new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + n * 2))
  return { dims: cb.dims, esp: cb.esp, lps: cb.lps, datos }
}
// puntos de una arcada cerca del plano oclusal, llevados al volumen y desplazados hacia dentro del diente
function semillas(C, malla, R, signo) {
  const n = C.arc.n, o = C.arc.plano.p, dir = v.esc(aplDir(R, n), signo * 1.2), q = [], paso = 3 * Math.max(1, (malla.pos.length / 3 / 6000) | 0)
  for (let i = 0; i < malla.pos.length; i += paso) { const p = [malla.pos[i], malla.pos[i + 1], malla.pos[i + 2]]; if (Math.abs(v.dot(v.res(p, o), n)) < 5) q.push(v.sum(apl(R, p), dir)) }
  return q
}

export function proponerCondilos(C, Mmont) {
  const cb = C.cbct, Vv = volumen(cb), W = K.reducir(Vv), Rs = cb.reg.sup.M, Ri = cb.reg.inf.M, umbral = cb.umbral || 350
  const A = mul(Mmont, invRigida(Rs)) // volumen → articulador (montaje promedio), sólo para orientar la búsqueda
  const r = K.buscarCondilos(Vv, W, A, semillas(C, C.sup, Rs, 1), semillas(C, C.inf, Ri, -1), umbral)
  if (!r.d || !r.i) throw new Error(`No se encontró ${!r.d ? 'el cóndilo derecho' : 'el cóndilo izquierdo'} en el CBCT: márcalo en el articulador (pestaña CBCT).`)
  const condilosScan = { d: apl(invRigida(Ri), r.d.centro), i: apl(invRigida(Ri), r.i.centro) }
  // guía de la eminencia con el eje real: separar cráneo y mandíbula y medir el techo de cada fosa
  const up = [cb.lps[8], cb.lps[9], cb.lps[10]], sci = {}, avisos = []
  const sem = [[...semillas(C, C.sup, Rs, 1), ...['d', 'i'].map((l) => v.sum(r[l].centro, v.esc(up, r[l].radio + 4)))], [...semillas(C, C.inf, Ri, -1), r.d.centro, r.i.centro]]
  const E = K.separar(W, sem, umbral), Mc = montar(C, condilosScan).M, Aart = mul(Mc, invRigida(Rs))
  for (const l of ['d', 'i']) { const g = K.guiaEminencia(W, E, Aart, r[l].centro, umbral); if (g.error) { avisos.push(`${l === 'd' ? 'Derecho' : 'Izquierdo'}: ${g.error}`); continue } sci[l] = Math.max(0, g.sci) }
  const dic = +v.dist(condilosScan.d, condilosScan.i).toFixed(1)
  const resumen = {
    fuente: 'CBCT del caso (registrado a los escaneos en el articulador)',
    derecho: { radio_mm: +r.d.radio.toFixed(1), desvio_mm: +r.d.desvio.toFixed(2), seguro: r.d.seguro, inclinacion_condilea: sci.d ?? null },
    izquierdo: { radio_mm: +r.i.radio.toFixed(1), desvio_mm: +r.i.desvio.toFixed(2), seguro: r.i.seguro, inclinacion_condilea: sci.i ?? null },
    distancia_intercondilar_mm: dic, desnivel_mm: r.desnivel ?? null,
    nota: 'Propuesto por el sistema: no es medida hasta que el humano lo confirme mirando los cortes. Inclinación condílea respecto a la horizontal estimada (sin Frankfort marcado).',
    avisos,
  }
  return { resumen, condilosScan, sci, png: cortes(Vv, r) }
}

// Dos cortes sagitales (uno por cóndilo) con el círculo ajustado. Anterior a la izquierda, superior arriba.
function cortes(Vv, r) {
  const L = V.lienzo(960, 560), ven = 50, px = 440, mm = ven / px
  for (const [k, l, x0] of [[0, 'd', 20], [1, 'i', 500]]) {
    const c = r[l].centro
    for (let y = 0; y < px; y++) for (let x = 0; x < px; x++) {
      const p = [c[0], c[1] + (x - px / 2) * mm, c[2] - (y - px / 2) * mm], hu = K.muestrear(Vv, p), g = Math.max(0, Math.min(255, ((hu + 500) / 2000) * 255))
      L.set(x0 + x, 60 + y, [g, g, g])
    }
    const cx = x0 + px / 2, cy = 60 + px / 2, rr = r[l].radio / mm
    for (let a = 0; a < 360; a += 0.5) { const t = (a * Math.PI) / 180; L.disco(cx + rr * Math.cos(t), cy + rr * Math.sin(t), 1.5, r[l].seguro ? V.COL.teal : V.COL.ambar) }
    L.disco(cx, cy, 3, V.COL.rojo)
    L.texto(`${l === 'd' ? 'DERECHO' : 'IZQUIERDO'} R ${r[l].radio.toFixed(1)} MM`, x0, 22, V.COL.tinta, 3)
    L.texto('ANT', x0 + 6, 60 + px - 22, [255, 255, 255], 2); L.texto('SUP', x0 + px - 40, 66, [255, 255, 255], 2)
    void k
  }
  L.texto('PROPUESTO POR EL SISTEMA: CONFIRMA QUE EL CIRCULO CAE EN LA CABEZA DEL CONDILO', 20, 520, V.COL.tinta, 2)
  // regla de 5 mm
  L.linea(20, 545, 20 + 5 / mm, 545, 3, V.COL.tinta); L.texto('5 MM', 30 + 5 / mm, 539, V.COL.tinta, 2)
  return V.png(L)
}
