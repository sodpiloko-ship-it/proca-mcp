#!/usr/bin/env node
// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** PROCA MCP — hub v0.4 (stdio). Un proceso, varios namespaces:
 *    r_*      PROCA R (reexpone el MCP de R: modos, validadores, versiones ia:*)
 *    trazo_*  Blender como superficie de diseño de R, con el LLM conectado en vivo
 *    proceso_* Blender como motor de procesos de R, sin interfaz (cola, un Blender a la vez)
 *    articulador_* articulador 2 de PROCA D sobre dos mallas: proponer línea media → confirmar → generar
 *    fresado_* CAM propio para Roland DWX en seco: colocar por reglas → trayectorias → programa NC → simulación (sin validar en máquina)
 *    corona_* corona o fijo de hasta 3 unidades: proponer (sistema) → validar (humano) → generar (MVP, anatomía sintética)
 *    guarda_* guarda oclusal superior (Michigan) verificada con el articulador; CBCT para la bisagra; detalle opcional con Trazo
 *    hub_*    salud por namespace
 *  JSON-RPC a mano, sin dependencias (igual que editor/harness/mcp.mjs).
 *  REGLA: stdout es SOLO para tramas JSON-RPC; los diagnósticos van a stderr. */
import { herramientasR, esDeR, llamarR, saludR, cerrarR } from './ns/r.mjs'
import { HERRAMIENTAS as TRAZO, porNombre as trazoPorNombre, saludTrazo, PuenteNoDisponible } from './ns/trazo.mjs'
import { HERRAMIENTAS as PROCESO, porNombre as procesoPorNombre, saludProceso, cerrarProcesos } from './ns/proceso.mjs'
import { HERRAMIENTAS as ARTICULADOR, porNombre as articuladorPorNombre, saludArticulador, cerrarArticulador } from './ns/articulador.mjs'
import { HERRAMIENTAS as FRESADO, porNombre as fresadoPorNombre, saludFresado } from './ns/fresado.mjs'
import { HERRAMIENTAS as CORONA, porNombre as coronaPorNombre, saludCorona } from './ns/corona.mjs'
import { HERRAMIENTAS as GUARDA, porNombre as guardaPorNombre, saludGuarda } from './ns/guarda.mjs'

import { HERRAMIENTAS as REMOVIBLE, porNombre as removiblePorNombre } from './ns/removible.mjs'

const PROTOCOL_VERSION = '2025-03-26'
const SERVER_INFO = { name: 'proca-mcp', version: '0.6.0', build: 'PM-fcacc38eddcc' }
const INSTRUCCIONES =
  'PROCA MCP: diseño dental desde el LLM. R (r_*) es el motor y el validador; Blender es la superficie de dibujo (trazo_*) ' +
  'y el motor de procesos de geometría sin interfaz (proceso_*). ' +
  'Flujo: hub_estado → trazo_cargar_modelo → trazo_vista y trazo_sondear para entender la anatomía → trazo_crear (placa, ganchos, ' +
  'descansos, conectores, terminación) → trazo_vista para revisar → trazo_proponer_a_r. El agente PROPONE (versión ia:*); ' +
  'el humano aplica lo que cambia el diseño activo y ejecuta lo irreversible (cueles, finalize, finish.export). ' +
  'Removible: con el trazo confirmado por la persona, removible_generar (motor propio, sin cuenta) y removible_estado. ' +
  'Procesos: proceso_listar → proceso_lanzar (un .stl en el marco de R) → proceso_estado → proceso_resultado (métricas y ' +
  'criterios) → proceso_proponer_a_r; la malla resultante la importa el humano en R. ' +
  'Articulador: articulador_proponer (muestra la imagen al humano) → confirmación o corrección de la línea media → articulador_generar con confirmado:true → articulador_estado. ' +
  'Fresado: fresado_trabajo define las unidades (STL) y el disco; no hay paso de inicio: la colocación por reglas, las trayectorias, el programa NC para Roland y su simulación se generan solos; fresado_estado da el informe. El programa NO está validado en máquina: no se corre sin el OK del responsable de la fresadora. ' +
  'Corona (mismo patrón que el articulador): corona_proponer = el sistema calcula margen y posición y te da imágenes y la lista de puntos que el humano debe mirar; el humano valida en la página (corona_pagina) o confirma en el chat; corrige con corona_margen y corona_posicionar; corona_generar exige esa validación (o confirmado:true con la huella aprobada) y que todo cumpla. corona_estado lee el caso sin la página. ' +
  'Guarda oclusal (mismo patrón): guarda_caso o guarda_proponer = el sistema calcula contorno, mesa, rampas y apertura y lo verifica con el articulador (contactos, excursiones, desoclusión, espesor); enseña las imágenes y la lista «revisar»; con CBCT, guarda_cbct propone los cóndilos y el humano los confirma; guarda_trazo (opcional) lleva el contorno a Blender para dibujarlo a mano y lo trae de vuelta; guarda_generar exige la validación del humano (página o confirmado:true con la huella aprobada) y que todo cumpla. ' +
  'No tocar datos de pacientes fuera de la orden de la persona responsable; nunca imprimas tokens.'

const send = (m) => process.stdout.write(JSON.stringify(m) + '\n')
const texto = (obj, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }], isError })

const HUB = [{
  name: 'hub_estado',
  description: 'Salud de cada namespace del hub (R, Blender en vivo y el motor de procesos) con la instrucción de arranque si alguno no responde.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
}]

async function llamar(nombre, args) {
  if (nombre === 'hub_estado') {
    const [r, trazo] = await Promise.all([saludR(), saludTrazo()])
    return texto({ r, trazo, proceso: saludProceso(), articulador: saludArticulador(), fresado: saludFresado(), corona: saludCorona(), guarda: saludGuarda() })
  }
  if (esDeR(nombre)) return llamarR(nombre, args)
  const h = trazoPorNombre.get(nombre) || procesoPorNombre.get(nombre) || articuladorPorNombre.get(nombre) || fresadoPorNombre.get(nombre) || coronaPorNombre.get(nombre) || guardaPorNombre.get(nombre) || removiblePorNombre.get(nombre)
  if (!h) return texto({ error: `Herramienta desconocida: ${nombre}` }, true)
  try {
    const out = await h.run(args || {})
    if (out && out.__imagen) {
      return { content: [{ type: 'image', data: out.__imagen, mimeType: 'image/png' }, { type: 'text', text: JSON.stringify(out.meta) }], isError: false }
    }
    if (out && out.__crudo) {
      const { __crudo, ...resto } = out
      return { ...__crudo, content: [...(__crudo.content || []), { type: 'text', text: JSON.stringify(resto) }] }
    }
    return texto(out)
  } catch (e) {
    if (e instanceof PuenteNoDisponible) return texto(await saludTrazo(), true)
    return texto({ error: e.message }, true)
  }
}

async function manejar(m) {
  const { id, method, params } = m
  try {
    if (method === 'initialize') {
      return send({ jsonrpc: '2.0', id, result: { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: SERVER_INFO, instructions: INSTRUCCIONES } })
    }
    if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} })
    if (method === 'tools/list') {
      const r = await herramientasR()
      const propias = [...TRAZO, ...PROCESO, ...ARTICULADOR, ...FRESADO, ...CORONA, ...GUARDA, ...REMOVIBLE].map(({ run, ...def }) => def)
      return send({ jsonrpc: '2.0', id, result: { tools: [...HUB, ...propias, ...r] } })
    }
    if (method === 'tools/call') {
      return send({ jsonrpc: '2.0', id, result: await llamar(params?.name, params?.arguments) })
    }
    if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Método no soportado: ${method}` } })
  } catch (e) {
    if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32603, message: e.message } })
  }
}

let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (d) => {
  buf += d
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const linea = buf.slice(0, i).trim()
    buf = buf.slice(i + 1)
    if (!linea) continue
    let m
    try { m = JSON.parse(linea) } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON no válido' } }); continue }
    manejar(m)
  }
})
process.stdin.on('end', () => { cerrarProcesos(); cerrarArticulador(); cerrarR(); process.exit(0) })
