// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Entrada MCP de PROCA Connect: el hub de PROCA MCP más dos herramientas que salen del mapa (modulos.json).
//   connect_modulos  qué módulos hay, cuáles se pueden abrir en este equipo y cuáles están en preparación
//   connect_abrir    enciende un módulo y devuelve su dirección local
// y las de la base de procesos (conocimiento/), para asistentes que sólo tienen herramientas:
//   connect_procesos, connect_proceso, connect_aprendizaje, connect_verificar_implantes
// Registro en el cliente: lo escribe instalar.py en estado/proca-connect.mcp.json.
import { appendFileSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const aqui = dirname(fileURLToPath(import.meta.url))
const raiz = process.env.PROCA_RAIZ || dirname(aqui)
const mapa = JSON.parse(readFileSync(join(aqui, 'modulos.json'), 'utf8'))
const hub = join(raiz, mapa.hub || 'proca-mcp/hub.mjs')
const correr = promisify(execFile)
const connect = (...a) => correr(process.env.CONNECT_PYTHON || 'python', [join(aqui, 'connect.py'), ...a],
  { windowsHide: true, timeout: 90000, encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
const usables = mapa.modulos.filter((m) => ['activo', 'experimental'].includes(m.estado))
const vacio = { type: 'object', properties: {}, additionalProperties: false }

const HERRAMIENTAS = [
  {
    name: 'connect_modulos',
    description: 'Mapa de PROCA Connect: áreas (fija, removible, guías, guardas, implantes) y módulos, con cuáles se pueden abrir en este equipo, cuáles están abiertos y, de los que están en preparación, qué hay hoy y qué falta.',
    inputSchema: vacio,
    async run() { return JSON.parse((await connect('estado')).stdout) },
  },
  {
    name: 'connect_abrir',
    description: 'Enciende un módulo local de PROCA Connect y devuelve su dirección (127.0.0.1) para que la persona lo abra. Módulos: ' +
      usables.map((m) => `${m.id} (${m.nombre})`).join(', ') + '. «panel» devuelve el panel.',
    inputSchema: { type: 'object', properties: { modulo: { type: 'string', enum: ['panel', ...usables.map((m) => m.id)] } }, required: ['modulo'], additionalProperties: false },
    async run({ modulo }) {
      try { return { modulo, url: (await connect('url', modulo)).stdout.trim() } }
      catch (e) { throw new Error(String(e.stderr || e.message).trim()) }
    },
  },
]

// Base de procesos: los mismos archivos que lee un asistente con acceso a disco. Aquí no se duplica nada.
const base = join(aqui, 'conocimiento')
const leer = (...p) => readFileSync(join(base, ...p), 'utf8')
const indice = () => JSON.parse(leer('indice.json'))
const aprendizajes = (id) => leer('aprendizajes', 'registro.jsonl').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)).filter((a) => a.proceso === id && a.estado !== 'descartado')
const elProceso = (id) => {
  const p = indice().procesos.find((x) => x.id === id)
  if (!p) throw new Error('No existe ese proceso. Usa connect_procesos para ver los que hay.')
  return p
}
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const texto = { type: 'string', maxLength: 600 }

HERRAMIENTAS.push(
  {
    name: 'connect_procesos',
    description: 'LLÁMALA ANTES DE DISEÑAR cualquier cosa dental. Devuelve cómo se trabaja aquí, los principios que no se negocian y la lista de procesos con su estado.',
    inputSchema: vacio,
    async run() { return { como_trabajar: leer('AGENTS.md'), principios: leer('principios.md'), procesos: indice().procesos } },
  },
  {
    name: 'connect_proceso',
    description: 'El proceso completo para un tipo de trabajo (objetivo, qué confirma la persona, verificación, errores ya cometidos), sus mínimos y sus aprendizajes. Léelo antes de empezar.',
    inputSchema: obj({ proceso: { type: 'string', description: 'id de connect_procesos' } }, ['proceso']),
    async run({ proceso }) {
      const p = elProceso(proceso)
      return { ...p, carpeta_base: base, texto: leer(p.archivo), minimos: JSON.parse(leer('minimos.json'))[p.id] || null, aprendizajes: aprendizajes(p.id) }
    },
  },
  {
    name: 'connect_aprendizaje',
    description: 'Registra algo que falló, costó trabajo o salió mejor de otra forma. Queda «propuesto» hasta que una persona lo apruebe; no cambia ningún proceso, mínimo ni verificador. Sin nombres ni datos de pacientes.',
    inputSchema: obj({ proceso: texto, sintoma: texto, causa: texto, leccion: texto, modelo: texto, caso: texto, evidencia: { enum: ['reportado', 'digital', 'físico'] } }, ['proceso', 'sintoma', 'leccion', 'modelo', 'evidencia']),
    async run(a) {
      elProceso(a.proceso)
      const r = { fecha: new Date().toISOString().slice(0, 10), proceso: a.proceso, sintoma: a.sintoma, causa: a.causa || null, leccion: a.leccion, estado: 'propuesto', donde: null, modelo: a.modelo, caso: a.caso || null, evidencia: a.evidencia }
      appendFileSync(join(base, 'aprendizajes', 'registro.jsonl'), JSON.stringify(r) + '\n')
      return { registrado: r, siguiente: 'Una persona decide si cambia el proceso, un mínimo o un verificador; después se corre probar.py.' }
    },
  },
  {
    name: 'connect_verificar_implantes',
    description: 'Verificador fijo: pared de hueso, ápice, conducto y separación de los implantes de un caso.json contra los mínimos. No propone posiciones. Ruta absoluta al caso.json (formato en el proceso guia-quirurgica y en verificadores/implantes.py).',
    inputSchema: obj({ caso: { type: 'string' } }, ['caso']),
    async run({ caso }) {
      const args = [join(base, 'verificadores', 'implantes.py'), caso]
      const opciones = { windowsHide: true, timeout: 600000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }
      try { return JSON.parse((await correr(process.env.CONNECT_PYTHON || 'python', args, opciones)).stdout) }
      catch (e) {
        if (e.stdout?.trim().startsWith('{')) return JSON.parse(e.stdout) // «no cumple» sale con 1 y trae el informe
        throw new Error(String(e.stderr || e.message).trim().split('\n').slice(-3).join(' '))
      }
    },
  },
)

// El hub lee las listas de cada namespace al atender tools/list y tools/call: las herramientas de Connect entran
// por la del articulador antes de arrancarlo. Es el único punto donde Connect depende de cómo está hecho el hub.
const ns = await import(pathToFileURL(join(dirname(hub), 'ns', 'articulador.mjs')))
for (const h of HERRAMIENTAS) { ns.HERRAMIENTAS.push(h); ns.porNombre.set(h.name, h) }
await import(pathToFileURL(hub))
