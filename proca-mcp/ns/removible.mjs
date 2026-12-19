// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** removible_*: generar las mallas de un removible con el motor nativo (../../removible), sin interfaz y sin cuenta. */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { COMPONENTES, ETAPAS } from '../../removible/generar.mjs'

const GENERAR = fileURLToPath(new URL('../../removible/generar.mjs', import.meta.url))
const BASE = process.env.PROCA_REMOVIBLE_DIR || join(process.env.LOCALAPPDATA || homedir(), 'PROCA', 'Removible')
const punto = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }
const pieza = (tipos) => ({ type: 'object', required: ['points'], properties: { type: { type: 'string', enum: tipos }, tooth: { type: 'string', pattern: '^[1-4][1-8]$' }, points: { type: 'array', items: punto, minItems: 1 } } })
const carpetaDe = (id) => {
  if (!/^[\w-]{1,60}$/.test(id || '')) throw new Error('Ese trabajo no existe.')
  return join(BASE, id)
}

export const HERRAMIENTAS = [
  {
    name: 'removible_generar',
    description: 'Genera las mallas de un removible a partir de un STL o PLY de la arcada y los componentes trazados sobre ella ' +
      `(${Object.keys(COMPONENTES).filter((t) => t !== 'terminacion').join(', ')}; la terminación va aparte). Puntos en mm, sobre la malla. ` +
      'Devuelve un id; consulta removible_estado. ANTES la persona confirma el trazo que vio. Nada está validado en clínica.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['stl', 'arcada', 'componentes'],
      properties: {
        stl: { type: 'string', description: 'Ruta absoluta del escaneo' },
        arcada: { enum: ['superior', 'inferior'] },
        componentes: { type: 'array', items: pieza(['placa', 'gancho', 'retencion_inferior', 'pontico']), description: 'El póntico lleva un solo punto y tooth (FDI), y toma el diente de la biblioteca PROCA' },
        terminacion: { type: 'array', items: pieza(['terminacion']) },
        parametros: { type: 'object' },
        hasta: { enum: ETAPAS },
      },
    },
    async run(pedido) {
      if (!isAbsolute(pedido.stl) || !existsSync(pedido.stl)) throw new Error('Da la ruta absoluta de un STL o PLY que exista.')
      const id = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14) + '-' + Math.random().toString(16).slice(2, 6)
      const carpeta = join(BASE, id)
      mkdirSync(carpeta, { recursive: true })
      writeFileSync(join(carpeta, 'pedido.json'), JSON.stringify({ ...pedido, carpeta }))
      writeFileSync(join(carpeta, 'estado.json'), JSON.stringify({ estado: 'generando', etapa: null }))
      const log = openSync(join(carpeta, 'generar.log'), 'a')
      spawn(process.execPath, [GENERAR, join(carpeta, 'pedido.json')], { detached: true, windowsHide: true, stdio: ['ignore', log, log] }).unref()
      return { id, carpeta, siguiente: 'removible_estado con este id' }
    },
  },
  {
    name: 'removible_estado',
    description: 'Avance y resultado de un trabajo de removible_generar: etapas hechas, avisos del motor, error y mallas.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } },
    async run({ id }) {
      const carpeta = carpetaDe(id)
      if (!existsSync(join(carpeta, 'estado.json'))) throw new Error('Ese trabajo no existe.')
      return { id, carpeta, ...JSON.parse(readFileSync(join(carpeta, 'estado.json'), 'utf8')) }
    },
  },
]
export const porNombre = new Map(HERRAMIENTAS.map((h) => [h.name, h]))
