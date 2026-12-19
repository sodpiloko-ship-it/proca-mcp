// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Namespace r_* — PROCA R. NO reimplementa nada: el hub lanza el MCP de R que ya existe
 *  (proca-r/mcp/proca-r-mcp.mjs: modos observar/proponer/actuar, validadores de R, versiones ia:*)
 *  y reexpone sus herramientas con los mismos nombres. Un toolId = una implementación.
 *  Salud por namespace: si R no escucha, la llamada devuelve service_unavailable con cómo arrancarlo.
 *
 *  Dónde está R (2026-11-12): el lanzador instalado (R-LLM\Abrir-PROCA-R.cmd) abre el 8831 y la
 *  configuración histórica apunta al 8830, así que el hub ya no depende de un puerto fijo. Orden:
 *    1. el 8830 histórico;
 *    2. el puerto del lanzador (8831);
 *    3. las sesiones que el propio servidor de R registra en %LOCALAPPDATA%\PROCA\R\sessions.
 *  Sólo se acepta http://127.0.0.1:<puerto> cuyo /api/health diga app «PPR Studio».
 *  Si PROCA_R_URL está puesta, queda FIJA y no se busca en ningún otro sitio: así una prueba contra un
 *  R temporal (o contra un puerto cerrado) nunca alcanza el R del usuario. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { HijoMcp } from './rpc.mjs'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const CONFIGURADA = process.env.PROCA_R_URL || 'http://127.0.0.1:8830'
const DESCUBRIR = !process.env.PROCA_R_URL
const LANZADOR = 'http://127.0.0.1:8831'
const SESIONES = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'PROCA', 'R', 'sessions')
const LOCAL = /^http:\/\/127\.0\.0\.1:\d{2,5}$/
const MAX_SESIONES = 40
const SCRIPT = process.env.PROCA_R_MCP || path.resolve(AQUI, '../../proca-r/mcp/proca-r-mcp.mjs')
const ACTOR = process.env.PROCA_R_ACTOR || 'agent:claude'
const ACCIONES_HUMANAS = new Set(['finalize', 'sprues', 'sprues_assembly'])

function urlLocal(valor) {
  try {
    const u = new URL(valor)
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) &&
      !u.username && !u.password && u.pathname === '/' && !u.search && !u.hash ? u.origin : null
  } catch { return null }
}

function resultado(obj, isError = false) {
  return { content: [{ type: 'text', text: JSON.stringify(obj) }], structuredContent: obj, isError }
}

/** URL vigente de R. `export` por compatibilidad: quien la lea obtiene la configurada, no la descubierta. */
export const R_URL = CONFIGURADA
let actual = { url: CONFIGURADA, descubierta: false }

/** Salud de una URL candidata; null si no es un PROCA R vivo. Sólo deja pasar campos sin rutas. */
async function responde(url) {
  try {
    const origen = urlLocal(url)
    if (!origen) return null
    const r = await fetch(origen + '/api/health', { redirect: 'error', signal: AbortSignal.timeout(1500) })
    if (!r.ok) return null
    const h = await r.json().catch(() => null)
    if (!h || h.app !== 'PPR Studio') return null
    return { version: h.version, engine: h.engine, workflowVersion: h.workflowVersion }
  } catch { return null }
}

/** URLs de las sesiones registradas por R, de la más reciente a la más vieja. Los descriptores viejos
 *  se quedan en disco cuando R no cierra limpio; por eso se comprueba la salud de cada una. */
function registradas() {
  try {
    return fs.readdirSync(SESIONES)
      .filter((n) => n.endsWith('.json'))
      .map((n) => { const f = path.join(SESIONES, n); try { return { f, t: fs.statSync(f).mtimeMs } } catch { return null } })
      .filter(Boolean)
      .sort((a, b) => b.t - a.t)
      .slice(0, MAX_SESIONES)
      .map(({ f }) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')).url } catch { return null } })
      .filter((u) => typeof u === 'string' && LOCAL.test(u))
  } catch { return [] }
}

async function resolver() {
  const viva = await responde(actual.url)
  if (viva) return { ...actual, health: viva }
  const candidatas = [CONFIGURADA, ...(DESCUBRIR ? [LANZADOR, ...registradas()] : [])]
    .filter((u, i, a) => a.indexOf(u) === i && u !== actual.url)
  const salud = await Promise.all(candidatas.map(responde))
  const i = salud.findIndex(Boolean)
  if (i < 0) return null
  actual = { url: candidatas[i], descubierta: candidatas[i] !== CONFIGURADA }
  process.stderr.write(`[hub] r_*: PROCA R en ${actual.url}${actual.descubierta ? ' (descubierto)' : ''}\n`)
  return { ...actual, health: salud[i] }
}

export async function saludR() {
  if (!urlLocal(CONFIGURADA)) {
    return { ok: false, codigo: 'invalid-mcp-configuration', error: 'PROCA_R_URL debe ser un origen HTTP local.' }
  }
  const r = await resolver()
  if (r) return { ok: true, url: r.url, ...(r.descubierta ? { descubierta: true, configurada: CONFIGURADA } : {}), health: r.health }
  return {
    ok: false, url: CONFIGURADA, codigo: 'service_unavailable',
    error: 'PROCA R no escucha en ' + CONFIGURADA + (DESCUBRIR ? ', ni en ' + LANZADOR + ', ni en ninguna sesión registrada.' : '.'),
    como_arrancar: 'Abre PROCA R con %LOCALAPPDATA%\\PROCA\\R-LLM\\Abrir-PROCA-R.cmd (queda en ' + LANZADOR +
      '; el hub lo encuentra solo). Alternativa: python proca-r/app/server.py --port 8830. Luego reintenta.',
  }
}

// El MCP de R fija su URL al nacer: si R cambia de puerto, el hijo se sustituye.
let hijo = null
let hijoUrl = null
function hijoPara(url) {
  if (hijo && hijoUrl === url) return hijo
  if (hijo) hijo.cerrar()
  hijo = new HijoMcp({ comando: process.execPath, args: [SCRIPT], env: { PROCA_R_URL: url, PROCA_R_ACTOR: ACTOR }, nombre: 'proca-r' })
  hijoUrl = url
  return hijo
}

let cache = null
export async function herramientasR() {
  if (!fs.existsSync(SCRIPT)) return [] // sin PROCA R instalado; el removible se genera con removible_*
  if (cache) return cache
  try {
    // La lista es estática: no necesita que R esté vivo.
    // El listado es local incluso cuando la URL de R está mal configurada.
    const { tools } = await hijoPara(urlLocal(actual.url) || LANZADOR).llamar('tools/list', {}, 30000)
    const acciones = tools.find(t => t.name === 'r_action_run')?.inputSchema.properties.action
    if (acciones) acciones.enum = acciones.enum.filter(a => !ACCIONES_HUMANAS.has(a))
    cache = tools
  } catch (e) {
    process.stderr.write(`[hub] r_*: no se pudo listar (${e.message})\n`)
    return []
  }
  return cache
}

export const esDeR = (nombre) => nombre.startsWith('r_')

export async function llamarR(nombre, args) {
  if (nombre === 'r_action_run' && ACCIONES_HUMANAS.has(args?.action)) {
    return resultado({ status: 403, error: 'human-only', reason: 'Esta etapa se ejecuta desde PROCA R por el operador.' }, true)
  }
  const s = await saludR()
  if (!s.ok) return { content: [{ type: 'text', text: JSON.stringify(s, null, 2) }], isError: true }
  const res = await hijoPara(urlLocal(s.url)).llamar('tools/call', { name: nombre, arguments: args || {} }, 16 * 60 * 1000)
  if (nombre === 'r_tools_catalog' && !res.isError) {
    const catalogo = res.structuredContent ?? JSON.parse(res.content[0].text)
    for (const a of catalogo.actions) {
      if (ACCIONES_HUMANAS.has(a.action)) Object.assign(a, { available: false, restriction: 'human-only' })
    }
    return resultado(catalogo)
  }
  return res
}

export const cerrarR = () => { if (hijo) hijo.cerrar() }
