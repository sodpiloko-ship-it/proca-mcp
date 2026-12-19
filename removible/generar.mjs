#!/usr/bin/env node
// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Genera las mallas de un removible con el motor nativo, sin interfaz y sin cuenta.
 *
 *  node generar.mjs <pedido.json>
 *  pedido: { stl, arcada: "superior"|"inferior", carpeta, componentes: [{type, points, ...}],
 *            terminacion?: [{points, ...}], parametros?: {...}, hasta?: etapa (por omisión «detail», la estructura;
 *            «finalize» además la corta y todavía puede fallar) }
 *  Escribe en `carpeta`: estado.json (avance), una subcarpeta por etapa y salida/ con las mallas.
 *  Nada está validado en clínica: la pieza la revisa el profesional responsable. */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const MOTOR = join(dirname(fileURLToPath(import.meta.url)), 'motor', 'ppr-studio-worker.mjs')
export const ETAPAS = ['import', 'prepare', 'blockout', 'relief', 'components', 'union', 'detail', 'finalize']
export const PARAMETROS = { normalThreshold: 0, draftAngle: 3, extrusion: 18, blockoutVoxel: 0.3, voxel: 0.2, unionVoxel: 0.2,
  finalVoxel: 0.2, allowSeparatedDetail: true, exactUnion: false, offset: 0.03, insertionX: 0, insertionY: 0,
  insertionBaseX: 0, insertionBaseY: 0, boundarySmooth: 8, baseDepth: 3 }
/** Medidas por omisión de cada componente, en mm. `points` son puntos [x,y,z] sobre la malla. */
export const COMPONENTES = {
  placa: { elevation: 0, thickness: 0.85, reinforcement: 0.4, taperWidth: 3, edgeRamp: 0.3, corrugation: 'none', corrugationDepth: 0.12,
    corrugationPitch: 1.5, corrugationScale: 8, corrugationAngle: 0, corrugationEdge: 0.8 },
  gancho: { elevation: 0, segments: 12, closed: false, radius: 1.2, tipRadius: 0.9, profile: 'round', width: 1.8, height: 3, hookSize: 1, hookProfile: 0 },
  retencion_inferior: { elevation: 0.8, thickness: 0.8, outerRadius: 2.376, innerRadius: 1.386, closed: false, fillInner: true, ringScale: 0.99,
    spacing: 4.158, retentionVersion: 3, pattern: 'aros', length: 4.752, width: 4.752, borderWidth: 0 },
  pontico: { elevation: 0, rotation: [0, 0, 0], scale: [1, 1, 1] }, // con 	ooth (FDI): diente de la biblioteca PROCA
  terminacion: { elevation: 0, segments: 32, closed: true, radius: 0.4, tipRadius: 0.4, profile: 'ramp', width: 2.4, height: 0.6, flip: true },
}

const LOTE = 'PM-fcacc38eddcc'
const conMedidas = (c, i) => ({ id: c.id || `${c.type}-${i + 1}`, ...(COMPONENTES[c.type] || {}), ...c })

function correr(pedidoEtapa, carpeta) {
  return new Promise((ok) => {
    const archivo = join(carpeta, 'request.json')
    writeFileSync(archivo, JSON.stringify(pedidoEtapa))
    let salida = ''
    const hijo = spawn(process.execPath, [MOTOR, archivo], { windowsHide: true })
    hijo.stdout.on('data', (d) => { salida += d })
    hijo.stderr.on('data', (d) => { salida += d })
    hijo.on('close', (codigo) => {
      writeFileSync(join(carpeta, 'motor.log'), salida)
      let resultado = null
      try { resultado = JSON.parse(readFileSync(join(carpeta, 'result.json'), 'utf8')) } catch { /* el motor no llegó a escribirlo */ }
      const error = resultado?.error || (codigo ? `el motor terminó con código ${codigo}` : !resultado ? 'el motor no dio resultado' : null)
      ok({ error, resultado })
    })
  })
}

export async function generar(pedido) {
  const carpeta = resolve(pedido.carpeta)
  mkdirSync(join(carpeta, 'salida'), { recursive: true })
  if (!existsSync(pedido.stl) || !/\.(stl|ply)$/i.test(pedido.stl)) throw new Error('Falta un STL o PLY de la arcada.')
  const componentes = (pedido.componentes || []).map(conMedidas)
  const terminacion = (pedido.terminacion || []).map((c, i) => conMedidas({ ...c, type: 'terminacion' }, i))
  const parametros = { ...PARAMETROS, direction: pedido.arcada === 'inferior' ? 1 : -1, ...pedido.parametros }
  let hasta = ETAPAS.indexOf(pedido.hasta || 'detail')
  if (hasta < 0) throw new Error(`«hasta» debe ser una de: ${ETAPAS.join(', ')}`)
  if (!componentes.length) hasta = Math.min(hasta, ETAPAS.indexOf('relief'))
  const estado = { estado: 'generando', lote: LOTE, etapa: null, hechas: [], avisos: [], mallas: [] }
  const guardar = () => writeFileSync(join(carpeta, 'estado.json'), JSON.stringify(estado, null, 2))
  let previo = null
  for (let i = 0; i <= hasta; i++) {
    const accion = ETAPAS[i], donde = join(carpeta, `${i + 1}-${accion}`)
    mkdirSync(donde, { recursive: true })
    estado.etapa = accion
    guardar()
    const antes = Date.now()
    const { error, resultado } = await correr({ action: accion, caseDir: donde, mode: 'design', parameters: parametros, zones: [],
      components: i >= ETAPAS.indexOf('components') ? componentes : [], finishLines: i >= ETAPAS.indexOf('components') ? terminacion : [],
      waxContours: [], invalidLayers: [], previousLayers: {},
      ...(previo ? { inputBlend: previo } : { inputFile: resolve(pedido.stl) }) }, donde)
    if (error) { Object.assign(estado, { estado: 'falló', error }); guardar(); return estado }
    estado.avisos.push(...(resultado.warnings || []).map((w) => `${accion}: ${typeof w === 'string' ? w : JSON.stringify(w)}`))
    estado.hechas.push({ etapa: accion, segundos: Math.round((Date.now() - antes) / 100) / 10 })
    previo = join(donde, 'project.blend')
  }
  const ultima = join(carpeta, `${hasta + 1}-${ETAPAS[hasta]}`)
  for (const nombre of readdirSync(ultima).filter((n) => n.endsWith('.stl') && n !== 'source.stl')) {
    const malla = readFileSync(join(ultima, nombre))
    malla.fill(0, 0, 80)
    malla.write(`PROCA removible ${LOTE}`, 0, 'ascii') // encabezado del STL: origen, sin datos de la persona
    writeFileSync(join(carpeta, 'salida', nombre), malla)
    estado.mallas.push({ archivo: join(carpeta, 'salida', nombre), mb: Math.round(statSync(join(ultima, nombre)).size / 1e5) / 10 })
  }
  Object.assign(estado, { estado: 'listo', etapa: ETAPAS[hasta] })
  guardar()
  return estado
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pedido = JSON.parse(readFileSync(process.argv[2], 'utf8'))
  generar(pedido).then((e) => { console.log(JSON.stringify(e, null, 2)); process.exit(e.estado === 'listo' ? 0 : 1) })
    .catch((e) => { console.error(e.message); process.exit(1) })
}
