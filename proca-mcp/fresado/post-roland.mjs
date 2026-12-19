// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Salida para fresadoras Roland DGSHAPE DWX en seco, en código NC, y su lector.
 *
 *  Lo que está documentado por Roland y aquí se usa: las DWX-52D/53D aceptan «RML-1, NC code»;
 *  el manual de código NC de DGSHAPE admite G00/G01, G90, G21, F en mm/min, S en rpm, M03/M05,
 *  M06Tn para tomar la fresa del puesto n, la palabra A en grados y «%» al inicio. NO documenta
 *  una palabra para el eje B ni control de punta de herramienta, así que el programa lleva
 *  posiciones de eje ya giradas y sólo usa el eje A.
 *
 *  Lo que NO está confirmado y se toma de `maquina.cinematica` (hay que medirlo en la máquina):
 *  que el origen del programa sea el centro del disco, el sentido de giro de A, cómo compensa el
 *  largo de la fresa y a qué altura es seguro girar. Por eso todo programa sale marcado como
 *  NO VALIDADO EN MÁQUINA y acompañado de su LEEME.
 *
 *  Marco de máquina supuesto: X a lo largo del eje A; la fresa baja por −Z; al girar A el ángulo
 *  a, un punto del disco p queda en RotX(a)·p. */
import { apl, mulM, tras, rotX, grados, radianes } from './geometria.mjs'

const n3 = (v) => { const s = (Math.round(v * 1000) / 1000).toFixed(3); return s === '-0.000' ? '0.000' : s }

/** Ángulo de A (radianes) que pone la fresa a lo largo del eje del montaje. Falla si haría falta B. */
export function anguloDeA(montaje) {
  const v = apl(tras(montaje.M), [0, 0, 1]) // de la punta hacia el husillo, en el marco del disco
  if (Math.abs(v[0]) > 1.5e-3) throw new Error(`Este montaje necesita el eje B (${grados(Math.asin(v[0])).toFixed(2)}°), que la salida NC aún no cubre. La colocación debió dejar la inclinación en el plano del eje A.`)
  return Math.atan2(v[1], v[2])
}

/** Movimientos de una operación en coordenadas de máquina: Float32Array x, y, z, tipo. */
export function enMaquina(op) {
  const a = anguloDeA(op.montaje), R = mulM(rotX(a), tras(op.montaje.M)), d = apl(rotX(a), op.montaje.o)
  const out = new Float32Array(op.mov.length)
  for (let i = 0; i < op.mov.length; i += 4) {
    const p = apl(R, [op.mov[i], op.mov[i + 1], op.mov[i + 2]])
    out[i] = p[0] + d[0]; out[i + 1] = p[1] + d[1]; out[i + 2] = p[2] + d[2]; out[i + 3] = op.mov[i + 3]
  }
  return { a, mov: out }
}

/** Escribe el programa NC de una lista ordenada de operaciones. Devuelve { texto, lineas, cambios, giros }. */
export function escribirNC(ops, fresasPorId, maquina) {
  const cin = maquina.cinematica, L = ['%', 'G90', 'G21']
  const [rpmMin, rpmMax] = maquina.husilloRpm
  let fresa = null, aActual = null, F = null, x = null, y = null, z = null, girando = false, cambios = 0, giros = 0
  const subir = () => { if (z !== cin.zGiroSeguroMm) { L.push(`G00Z${n3(cin.zGiroSeguroMm)}`); z = cin.zGiroSeguroMm } }
  for (const op of ops) {
    const f = fresasPorId[op.fresa]
    const puesto = maquina.puestoPorFresa[op.fresa]
    if (!puesto) throw new Error(`La máquina no tiene puesto asignado para la fresa ${op.fresa}.`)
    const { a, mov } = enMaquina(op)
    if (fresa !== op.fresa) {
      if (fresa !== null) subir()
      if (girando) { L.push('M05'); girando = false }
      L.push(`M06T${puesto}`, `S${Math.max(rpmMin, Math.min(rpmMax, Math.round(f.rpm)))}`, 'M03')
      girando = true; fresa = op.fresa; cambios++
      // Tras el cambio no se da por sabida ninguna posición: se sube a la altura de giro seguro.
      x = y = z = null; F = null
      subir()
    }
    const aG = cin.sentidoA * grados(a)
    if (aActual === null || Math.abs(aG - aActual) > 1e-4) { subir(); L.push(`G00A${n3(aG)}`); aActual = aG; giros++ }
    for (let i = 0; i < mov.length; i += 4) {
      const tipo = mov[i + 3]
      let l = tipo === 0 ? 'G00' : 'G01', hay = false
      const px = n3(mov[i]), py = n3(mov[i + 1]), pz = n3(mov[i + 2])
      if (px !== x) { l += `X${px}`; x = px; hay = true }
      if (py !== y) { l += `Y${py}`; y = py; hay = true }
      if (pz !== z) { l += `Z${pz}`; z = pz; hay = true }
      if (!hay) continue
      if (tipo !== 0) {
        const tope = Math.min(maquina.avanceMaxMmMin.xy, maquina.avanceMaxMmMin.z)
        const av = Math.round(Math.min(tope, tipo === 2 ? f.entradaMmMin : f.avanceMmMin))
        if (av !== F) { l += `F${av}`; F = av }
      }
      L.push(l)
    }
  }
  subir()
  if (girando) L.push('M05')
  L.push('G00A0.000', 'M30', '%')
  return { texto: L.join('\r\n') + '\r\n', lineas: L.length, cambios, giros }
}

/** Lee un programa NC (propio o de otro CAM que use sólo el eje A) y lo devuelve como operaciones
 *  que el simulador entiende: una por cada tramo con la misma fresa y el mismo ángulo de A.
 *  Los movimientos quedan en el marco de la máquina, que es el montaje { M: RotX(a), o: 0 }. */
export function leerNC(texto, maquina, { decimal = 'calculadora' } = {}) {
  const fresaPorPuesto = Object.fromEntries(Object.entries(maquina.puestoPorFresa).map(([id, p]) => [p, id]))
  const sentido = maquina.cinematica.sentidoA
  const num = (s) => (decimal === 'convencional' && !s.includes('.') ? Number(s) / 1000 : Number(s))
  const ops = []
  let modo = 0, x = 0, y = 0, z = maquina.cinematica.zGiroSeguroMm, aG = 0, fresa = null, actual = null, F = 0, S = 0
  const abrir = () => { actual = { fresa, aGrados: aG, rpm: S, montaje: { M: rotX(radianes(aG * sentido)), o: [0, 0, 0] }, mov: [x, y, z, 0] }; ops.push(actual) }
  for (const cruda of texto.split(/\r?\n/)) {
    const linea = cruda.replace(/\(.*?\)/g, '').trim().toUpperCase()
    if (!linea || linea === '%') continue
    let movio = false, nuevoA = null
    for (const [, letra, valor] of linea.matchAll(/([A-Z])\s*([-+]?[0-9]*\.?[0-9]+)/g)) {
      if (letra === 'G') { const g = Number(valor); if (g === 0 || g === 1) modo = g }
      else if (letra === 'X') { x = num(valor); movio = true }
      else if (letra === 'Y') { y = num(valor); movio = true }
      else if (letra === 'Z') { z = num(valor); movio = true }
      else if (letra === 'A') nuevoA = Number(valor)
      else if (letra === 'F') F = Number(valor)
      else if (letra === 'S') S = Number(valor)
      else if (letra === 'T') { const id = fresaPorPuesto[Number(valor)]; if (!id) throw new Error(`Puesto ${valor} sin fresa conocida.`); fresa = id; actual = null }
    }
    if (nuevoA !== null && Math.abs(nuevoA - aG) > 1e-6) { aG = nuevoA; actual = null }
    if (!movio) continue
    if (!fresa) throw new Error('El programa se mueve antes de tomar una fresa.')
    if (!actual) abrir()
    actual.mov.push(x, y, z, modo)
  }
  for (const o of ops) o.mov = Float32Array.from(o.mov)
  return ops.filter((o) => o.mov.length > 4)
}

/** Texto que acompaña al programa: qué supone y qué falta confirmar antes de correrlo. */
export function leeme({ nombre, maquina, fresasPorId, ops, minutos, disco, verificacion }) {
  const usadas = [...new Set(ops.map((o) => o.fresa))]
  const L = [
    `PROCA fresado — ${nombre}`,
    '',
    'NO VALIDADO EN MÁQUINA. Este programa salió de un CAM propio en desarrollo y sólo se ha',
    'comprobado en simulación. No lo corras sin el visto bueno de quien responde por la fresadora.',
    'Roland trata todo CAM no certificado como integración sin soporte y puede excluir de la',
    'garantía los daños que le atribuya.',
    '',
    `Máquina supuesta: ${maquina.nombre}`,
    `Disco: ${disco.nombre}, ${disco.grosor} mm, factor de contracción ${disco.factor}${disco.calibrado ? '' : ' (capas de EJEMPLO)'}`,
    `Tiempo estimado en simulación: ${minutos.toFixed(1)} min (avances sin calibrar)`,
    '',
    'Fresas y puestos:',
    ...usadas.map((id) => `  puesto ${maquina.puestoPorFresa[id]} · ${fresasPorId[id].nombre} · ${fresasPorId[id].rpm} rpm · avance ${fresasPorId[id].avanceMmMin} mm/min${fresasPorId[id].calibrado ? '' : ' (sin calibrar)'}`),
    '',
    'Supuestos de la salida (medir en la máquina antes de usar):',
    ...maquina.sinConfirmar.map((s) => `  - ${s}`),
    `  - origen: ${maquina.cinematica.origen}; eje A a lo largo de ${maquina.cinematica.ejeDeA}; giro seguro a Z ${maquina.cinematica.zGiroSeguroMm} mm`,
    '',
    'Verificación en simulación del programa tal como quedó escrito:',
    ...verificacion.map((v) => `  ${v.ok === null ? '·' : v.ok ? 'OK ' : 'NO '} ${v.nombre}: ${v.detalle}`),
    '',
  ]
  return L.join('\r\n')
}
