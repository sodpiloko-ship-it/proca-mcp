#!/usr/bin/env node
// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Prueba de punta a punta de proceso_* a través del hub (JSON-RPC por stdio). SIN R y SIN interfaz:
 *  el hub lanza `blender -b` con el motor Blender de R sobre el paladar sintético (sin datos de pacientes).
 *  Uso:  node proca-mcp/blender-procesos/tests/prueba_hub.mjs [carpeta_de_trabajo]
 *  Sin carpeta crea una temporal nueva. No borra nada: los trabajos quedan ahí para inspección.
 *  Termina con código 1 si alguna comprobación falla. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const HUB = path.resolve(AQUI, '../../hub.mjs')
const PALADAR = path.resolve(AQUI, '../../blender-trazo/demo/paladar-sintetico.stl')
const DIR = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'proca-procesos-')))
fs.mkdirSync(DIR, { recursive: true })

const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')
const dormir = (ms) => new Promise((r) => setTimeout(r, ms))
const vivo = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }

// PROCA_R_URL apunta a un puerto cerrado: la prueba corre sin R.
const hub = spawn(process.execPath, [HUB], { env: { ...process.env, PROCA_PROCESOS_DIR: DIR, PROCA_R_URL: 'http://127.0.0.1:9' }, stdio: ['pipe', 'pipe', 'inherit'] })
const pend = new Map()
let buf = ''
let sig = 1
hub.stdout.setEncoding('utf8')
hub.stdout.on('data', (d) => {
  buf += d
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const linea = buf.slice(0, i).trim()
    buf = buf.slice(i + 1)
    if (!linea) continue
    const m = JSON.parse(linea)   // stdout del hub = sólo tramas JSON-RPC; si no lo es, la prueba revienta aquí
    pend.get(m.id)?.(m)
    pend.delete(m.id)
  }
})
const rpc = (method, params) => new Promise((res) => { const id = sig++; pend.set(id, res); hub.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n') })
async function h(name, args = {}) {
  const m = await rpc('tools/call', { name, arguments: args })
  const r = m.result
  return { error: !!r.isError, ...JSON.parse(r.content[0].text) }
}

let n = 0
const fallos = []
function ver(cond, msg, detalle) {
  n++
  console.log((cond ? 'ok    - ' : 'FALLA - ') + msg + (cond || detalle === undefined ? '' : '  → ' + JSON.stringify(detalle)))
  if (!cond) fallos.push(msg)
}
const lanzar = (proceso, entrada, extra = {}) => h('proceso_lanzar', { proceso, entrada, ...extra })
const esperar = (trabajo) => h('proceso_estado', { trabajo, esperar_s: 120 })

/** Componentes sintéticos: esferas cerradas (normales hacia afuera) en un solo .stl binario. */
function escribirEsferas(ruta, esferas, seg = 32, anillos = 16) {
  const tri = []
  for (const [cx, cy, cz, r] of esferas) {
    const v = (i, j) => {
      const t = Math.PI * i / anillos, f = 2 * Math.PI * (j % seg) / seg
      const s = i === 0 || i === anillos ? 0 : Math.sin(t)   // polos exactos: un solo vértice, malla cerrada
      return [cx + r * s * Math.cos(f), cy + r * s * Math.sin(f), cz + r * Math.cos(t)]
    }
    for (let i = 0; i < anillos; i++) for (let j = 0; j < seg; j++) {
      const [a, b, c, d] = [v(i, j), v(i + 1, j), v(i + 1, j + 1), v(i, j + 1)]
      if (i < anillos - 1) tri.push([a, b, c])
      if (i > 0) tri.push([a, c, d])
    }
  }
  const out = Buffer.alloc(84 + tri.length * 50)
  out.write('PROCA componentes sinteticos de prueba / millimetres', 0, 'ascii')
  out.writeUInt32LE(tri.length, 80)
  tri.forEach((t, k) => t.forEach((p, m) => p.forEach((x, q) => out.writeFloatLE(x, 84 + k * 50 + 12 + m * 12 + q * 4))))
  fs.writeFileSync(ruta, out)
  return tri.length
}

const shaAntes = sha(PALADAR)
const vecinosAntes = fs.readdirSync(path.dirname(PALADAR)).sort().join('|')

try {
  // 1. protocolo y catálogo
  const ini = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'prueba', version: '0' } })
  ver(ini.result?.serverInfo?.name === 'proca-mcp' && ini.result.serverInfo.version === '0.2.1', 'initialize: proca-mcp 0.2.1', ini.result?.serverInfo)
  const tools = (await rpc('tools/list', {})).result.tools.map((t) => t.name)
  const deProceso = tools.filter((t) => t.startsWith('proceso_')).sort()
  ver(deProceso.join() === 'proceso_cancelar,proceso_estado,proceso_lanzar,proceso_listar,proceso_proponer_a_r,proceso_resultado', 'tools/list: 6 herramientas proceso_*', deProceso)
  ver(tools.includes('hub_estado') && tools.includes('trazo_estado'), 'tools/list conserva hub_estado y trazo_*')
  ver(!tools.some((t) => /exec|ejecutar|codigo|script/i.test(t)), 'juego cerrado: no hay herramienta de «ejecutar código»')
  const salud = await h('hub_estado')
  ver(salud.proceso?.ok === true && salud.r?.ok === false, 'hub_estado: motor de procesos ok, R ausente (la prueba corre sin R)', { proceso: salud.proceso, r: salud.r?.ok })
  const cat = await h('proceso_listar')
  ver(cat.procesos.map((p) => p.proceso).join() === 'censo,cerrar,remallar,corte,bloqueo,alivio,union', 'proceso_listar: censo, cerrar, remallar, corte, bloqueo, alivio, union', cat.procesos?.map((p) => p.proceso))
  ver(cat.procesos.find((p) => p.proceso === 'remallar').parametros.voxel.min === 0.08, 'el catálogo trae parámetros con rangos de R')
  ver(cat.limites.limite_s_max === 35 && cat.procesos.every(p => p.limite_s === 35), 'los siete procesos tienen un límite total de 35 segundos')

  // 2. rechazos (nada llega a Blender)
  const malos = [
    ['proceso desconocido', { proceso: 'exec', entrada: PALADAR }],
    ['parámetro fuera de rango', { proceso: 'remallar', entrada: PALADAR, parametros: { voxel: 5 } }],
    ['parámetro desconocido', { proceso: 'cerrar', entrada: PALADAR, parametros: { codigo: 1 } }],
    ['ruta relativa', { proceso: 'censo', entrada: 'paladar-sintetico.stl' }],
    ['archivo que no es .stl', { proceso: 'censo', entrada: HUB }],
    ['archivo inexistente', { proceso: 'censo', entrada: path.join(DIR, 'no-existe.stl') }],
    ['plazo superior a 35 s', { proceso: 'censo', entrada: PALADAR, limite_s: 36 }],
  ]
  for (const [nombre, args] of malos) { const r = await h('proceso_lanzar', args); ver(r.error && !!r.error && typeof r.trabajo === 'undefined', 'rechaza ' + nombre) }
  ver((await h('proceso_estado', { trabajo: '../x' })).error, 'rechaza identificador de trabajo no válido')
  ver(!fs.existsSync(path.join(DIR, 'trabajos')) || fs.readdirSync(path.join(DIR, 'trabajos')).length === 0, 'los rechazos no crean trabajos')

  const lock = path.join(DIR, 'motor.lock')
  fs.writeFileSync(lock, JSON.stringify({pid: process.pid}), {flag: 'wx'})
  try {
    const colaCorta = await lanzar('censo', PALADAR, {limite_s: 1})
    const vencido = await esperar(colaCorta.trabajo)
    ver(colaCorta.estado === 'en_cola' && vencido.estado === 'tiempo_agotado' && !vencido.iniciado, 'el plazo vence en cola aun con otro hub ocupando Blender', vencido)
  } finally { fs.unlinkSync(lock) }

  const triangulo = path.join(DIR, 'triangulo-sintetico.stl')
  fs.writeFileSync(triangulo, 'solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n')
  const unaCara = await lanzar('censo', triangulo)
  await esperar(unaCara.trabajo)
  const censoTri = await h('proceso_resultado', {trabajo: unaCara.trabajo, registro_lineas: 0})
  ver(censoTri.metricas?.entrada.triangles === 1 && censoTri.metricas.entrada.boundaryEdges === 3 && censoTri.metricas.entrada.areaMm2 === 0.5, 'censo de STL ASCII válido de una cara', censoTri)
  ver(censoTri.registro?.length === 0, 'registro_lineas cero no devuelve líneas del registro')

  // 3. censo (sólo mide)
  const c = await lanzar('censo', PALADAR)
  ver(!c.error && /^p-\d{8}-[a-f0-9]{8}$/.test(c.trabajo), 'censo: lanzado', c)
  ver((await esperar(c.trabajo)).estado === 'terminado', 'censo: terminado')
  const cr = await h('proceso_resultado', { trabajo: c.trabajo })
  ver(cr.metricas.entrada.triangles === 21420 && cr.metricas.entrada.closed === false && cr.metricas.entrada.boundaryEdges === 180, 'censo: 21 420 triángulos, abierta, 180 aristas de borde', cr.metricas?.entrada)
  ver(cr.salidas.length === 0 && cr.registro.length > 0, 'censo: sin malla de salida, con registro')

  // 4. un proceso que exige malla cerrada falla con mensaje útil sobre la malla abierta
  const ra = await lanzar('remallar', PALADAR)
  const rae = await esperar(ra.trabajo)
  ver(rae.estado === 'error' && /cerrada/.test(rae.error), 'remallar sobre malla abierta: error que manda a «cerrar»', rae)

  // 5. cerrar (proceso real de R) con métricas y criterios
  const ce = await lanzar('cerrar', PALADAR)
  ver((await esperar(ce.trabajo)).estado === 'terminado', 'cerrar: terminado')
  const cer = await h('proceso_resultado', { trabajo: ce.trabajo })
  const cerrada = cer.salidas?.[0]?.ruta
  ver(cer.metricas.salida.closed === true && cer.metricas.salida.boundaryEdges === 0, 'cerrar: la salida es cerrada (0 aristas de borde)', cer.metricas?.salida)
  ver(cer.metricas.motor_r.closure?.dentalVerticesMoved === 0, 'cerrar: el motor de R reporta 0 vértices dentales movidos', cer.metricas?.motor_r)
  ver(cer.validacion.ok && cer.validacion.criterios.length === 2, 'cerrar: criterios cumplidos', cer.validacion)
  ver(fs.existsSync(cerrada) && sha(cerrada) === cer.salidas[0].sha256 && path.dirname(cerrada) === cer.carpeta, 'cerrar: salida.stl en la carpeta del trabajo, sha256 coincide')
  ver(fs.readFileSync(cerrada).subarray(0, 80).toString('ascii').startsWith('PROCA proceso cerrar / ' + ce.trabajo), 'cerrar: la cabecera del STL es nueva (no copia la de la entrada)')
  ver(cer.entrada_intacta === true, 'cerrar: la entrada no cambió')

  // 6. cola: un Blender a la vez, en orden de llegada
  const A = await lanzar('remallar', cerrada, { parametros: { voxel: 0.3 } })
  const B = await lanzar('censo', cerrada)
  const C = await lanzar('corte', cerrada, { parametros: { offset: 0.05 } })
  ver(A.estado === 'corriendo' && B.estado === 'en_cola' && B.posicion === 1 && C.estado === 'en_cola' && C.posicion === 2, 'cola: A corriendo, B y C en cola (posiciones 1 y 2)', [A.estado, B.estado, B.posicion, C.estado, C.posicion])
  const [ea, eb, ec] = [await esperar(A.trabajo), await esperar(B.trabajo), await esperar(C.trabajo)]
  ver(ea.estado === 'terminado' && eb.estado === 'terminado' && ec.estado === 'terminado', 'cola: los tres terminan', [ea, eb, ec].map((e) => e.estado + (e.error ? ': ' + e.error : '')))
  ver(eb.iniciado >= ea.terminado && ec.iniciado >= eb.terminado, 'cola: ninguno empieza antes de que acabe el anterior (un Blender a la vez)', [ea.terminado, eb.iniciado, eb.terminado, ec.iniciado])
  const ar = await h('proceso_resultado', { trabajo: A.trabajo })
  ver(ar.metricas.salida.closed && ar.validacion.ok, 'remallar: cerrada y dentro de un vóxel de la entrada (p95)', ar.validacion)
  console.log('        remallar 0.3 mm:', ar.metricas.salida.triangles, 'triángulos; desviación mm', JSON.stringify(ar.metricas.desviacion_mm))
  const co = await h('proceso_resultado', { trabajo: C.trabajo })
  ver(co.validacion.ok && co.metricas.salida.vertices === co.metricas.entrada.vertices, 'corte: cerrada, misma topología, desplazamiento ≤ offset', co.validacion)
  console.log('        corte 0.05 mm: desplazamiento mm', JSON.stringify(co.metricas.desviacion_mm.salida_a_entrada))

  // 6b. bloqueo (acción «blockout» de R) sobre el Original cerrado
  ver((await lanzar('bloqueo', cerrada, { parametros: { direction: 0 } })).error, 'bloqueo: rechaza direction 0 (sólo -1 o +1)')
  const bl = await lanzar('bloqueo', cerrada)
  const ebl = await esperar(bl.trabajo)
  ver(ebl.estado === 'terminado', 'bloqueo: terminado', ebl)
  const blr = await h('proceso_resultado', { trabajo: bl.trabajo })
  const bloqueo = blr.salidas?.[0]?.ruta
  ver(blr.metricas.salida.closed && blr.metricas.motor_r.blockout?.selectedFaces > 0 && blr.metricas.salida.volume > blr.metricas.entrada.volume,
    'bloqueo: cerrado, con caras bloqueadas y más volumen que el Original', { salida: blr.metricas?.salida, motor_r: blr.metricas?.motor_r })
  ver(blr.validacion.ok && blr.salidas[0].capa_r_sugerida === 'bloqueo', 'bloqueo: criterios cumplidos (contiene al Original)', blr.validacion)
  console.log('        bloqueo:', blr.metricas.motor_r.blockout.selectedFaces, 'caras bloqueadas;', blr.metricas.salida.triangles, 'triángulos; volumen mm³',
    blr.metricas.entrada.volume, '→', blr.metricas.salida.volume, '; Original fuera del bloqueo mm', JSON.stringify(blr.metricas.desviacion_mm.entrada_a_salida.fuera))

  // 6c. alivio (acción «relief» de R): Bloqueo + Original + zonas
  ver((await lanzar('alivio', bloqueo)).error, 'alivio: rechaza si falta entradas.original')
  ver((await lanzar('alivio', bloqueo, { entradas: { original: cerrada, otra: cerrada } })).error, 'alivio: rechaza una entrada adicional desconocida')
  ver((await lanzar('alivio', bloqueo, { entradas: { original: cerrada }, parametros: { zones: [{ center: [0, 0, 0], radius: 99 }] } })).error, 'alivio: rechaza una zona fuera de rango')
  ver((await lanzar('censo', cerrada, { entradas: { original: cerrada } })).error, 'un proceso sin entradas adicionales las rechaza')
  const abierta = await esperar((await lanzar('alivio', bloqueo, { entradas: { original: PALADAR } })).trabajo)
  ver(abierta.estado === 'error' && /entradas\.original.*cerrada/.test(abierta.error), 'alivio: error si el Original adicional está abierto', abierta)
  const [bmin, bmax] = blr.metricas.salida.bounds
  const zona = { center: [(bmin[0] + bmax[0]) / 2, (bmin[1] + bmax[1]) / 2, bmin[2]], radius: 3, strength: 1, normal: [0, 0, 1] }
  const al = await lanzar('alivio', bloqueo, { entradas: { original: cerrada }, parametros: { voxel: 0.3, zones: [zona] } })
  const eal = await esperar(al.trabajo)
  ver(eal.estado === 'terminado', 'alivio: terminado', eal)
  const alr = await h('proceso_resultado', { trabajo: al.trabajo })
  const rel = alr.metricas?.motor_r?.relief || {}
  ver(alr.metricas.salida.closed && rel.activeZones === 1 && rel.removedVolumeMm3 > 0 && rel.removedVolumeMm3 <= rel.maximumRemovalMm3 + 0.02,
    'alivio: cerrado; el motor de R quitó volumen sólo dentro de la zona', rel)
  ver(alr.validacion.ok && alr.validacion.criterios.length === 3, 'alivio: criterios cumplidos (contiene al Original, no añade al Bloqueo)', alr.validacion)
  ver(alr.entrada_intacta === true && alr.entradas?.original?.sha256 === sha(cerrada) && alr.salidas[0].capa_r_sugerida === 'alivio', 'alivio: las dos entradas quedaron intactas')
  console.log('        alivio: quitó', Number(rel.removedVolumeMm3).toFixed(2), 'mm³ de un máximo de', Number(rel.maximumRemovalMm3).toFixed(2), '; Original fuera mm',
    JSON.stringify(alr.metricas.desviacion_mm.original_a_salida.fuera), '; salida fuera del Bloqueo mm', JSON.stringify(alr.metricas.desviacion_mm.salida_a_entrada.fuera))

  // 6d. unión (acción «union» de R) sobre componentes sintéticos
  const piezas = path.join(DIR, 'componentes-sinteticos.stl')
  const sueltas = path.join(DIR, 'componentes-sueltos.stl')
  escribirEsferas(piezas, [[0, 0, 0, 3], [4, 0, 0, 3]])
  escribirEsferas(sueltas, [[0, 0, 0, 3], [4, 0, 0, 3], [20, 0, 0, 3]])
  const un = await lanzar('union', piezas)
  const us = await lanzar('union', sueltas)
  const [eun, eus] = [await esperar(un.trabajo), await esperar(us.trabajo)]
  ver(eun.estado === 'terminado' && eus.estado === 'terminado', 'unión: los dos trabajos terminan', [eun, eus].map((e) => e.estado + (e.error ? ': ' + e.error : '')))
  const unr = await h('proceso_resultado', { trabajo: un.trabajo })
  const uni = unr.metricas?.motor_r?.union || {}
  ver(unr.metricas.salida.closed && uni.inputShells === 2 && uni.connectedComponents === 1, 'unión: dos piezas solapadas quedan en una sola estructura cerrada', uni)
  ver(unr.validacion.ok && unr.validacion.criterios.length === 4 && unr.salidas[0].capa_r_sugerida === 'estructura', 'unión: criterios cumplidos', unr.validacion)
  console.log('        unión 0.2 mm:', unr.metricas.salida.triangles, 'triángulos; volumen mm³', unr.metricas.salida.volume, '; desviación mm', JSON.stringify(unr.metricas.desviacion_mm))
  const usr = await h('proceso_resultado', { trabajo: us.trabajo })
  ver(usr.validacion.ok === false && usr.validacion.criterios.find((x) => x.id === 'una_pieza')?.ok === false, 'unión: una pieza suelta no pasa el criterio «una_pieza»', usr.validacion)
  ver((await h('proceso_proponer_a_r', { trabajo: us.trabajo })).error, 'proponer_a_r: un resultado que no pasa sus criterios no se propone')

  // 7. cancelación
  const X = await lanzar('remallar', cerrada, { parametros: { voxel: 0.3 } })
  const can = await h('proceso_cancelar', { trabajo: X.trabajo })
  const ex = await esperar(X.trabajo)
  ver(!can.error && ex.estado === 'cancelado', 'cancelar: el trabajo queda «cancelado»', ex)
  ver(!fs.existsSync(path.join(DIR, 'trabajos', X.trabajo, 'salida.stl')), 'cancelar: no queda salida')
  ver(!fs.existsSync(path.join(DIR, 'motor.lock')), 'cancelar: el motor queda libre')

  // 8. tiempo límite
  const T = await lanzar('remallar', cerrada, { parametros: { voxel: 0.3 }, limite_s: 1 })
  const et = await esperar(T.trabajo)
  ver(et.estado === 'tiempo_agotado' && !fs.existsSync(path.join(DIR, 'trabajos', T.trabajo, 'salida.stl')), 'tiempo límite de 1 s: «tiempo_agotado» y sin salida', et)

  // 9. propuesta a R (sin R: el paquete queda listo y R figura como no disponible)
  const pr = await h('proceso_proponer_a_r', { trabajo: ce.trabajo })
  ver(!pr.error && pr.propuesta === 'ia:proceso-cerrar-' + ce.trabajo && fs.existsSync(pr.paquete), 'proponer_a_r: paquete ia:* escrito junto a la malla', pr)
  ver(pr.r?.registrada === false && pr.r.codigo === 'service_unavailable', 'proponer_a_r sin R: no registra nada y lo dice', pr.r)
  ver((await h('proceso_proponer_a_r', { trabajo: c.trabajo })).error, 'proponer_a_r: un censo (sin malla) no se propone')
  ver((await h('proceso_proponer_a_r', { trabajo: X.trabajo })).error, 'proponer_a_r: un trabajo cancelado no se propone')

  // 10. la entrada y su carpeta quedan como estaban
  ver(sha(PALADAR) === shaAntes && fs.readdirSync(path.dirname(PALADAR)).sort().join('|') === vecinosAntes, 'la malla de entrada y su carpeta no cambiaron')

  // 11. al cerrarse el hub no queda Blender huérfano
  const Z = await lanzar('remallar', cerrada, { parametros: { voxel: 0.3 } })
  const pidBlender = JSON.parse(fs.readFileSync(path.join(DIR, 'trabajos', Z.trabajo, 'estado.json'), 'utf8')).pid
  hub.stdin.end()
  await new Promise((r) => hub.on('exit', r))
  await dormir(1500)
  const ez = JSON.parse(fs.readFileSync(path.join(DIR, 'trabajos', Z.trabajo, 'estado.json'), 'utf8'))
  ver(ez.estado === 'interrumpido' && Number.isInteger(pidBlender) && !vivo(pidBlender) && !fs.existsSync(path.join(DIR, 'motor.lock')), 'cierre del hub: trabajo «interrumpido», Blender detenido, motor libre', { estado: ez.estado, pidBlender })
} catch (e) {
  ver(false, 'excepción en la prueba: ' + (e.stack || e.message))
  try { hub.kill() } catch { /* ya terminó */ }
}

console.log(`\nCarpeta de trabajo: ${DIR}`)
console.log(`PRUEBA_PROCESOS ${fallos.length ? 'FALLOS (' + fallos.length + ' de ' + n + '): ' + fallos.join('; ') : 'OK (' + n + ' comprobaciones)'}`)
process.exit(fallos.length ? 1 : 0)
