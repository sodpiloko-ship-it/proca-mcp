// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Prueba de cómo el hub encuentra a PROCA R. No usa el R real ni el registro real de sesiones:
// levanta un R de mentira en 127.0.0.1 y apunta LOCALAPPDATA a una carpeta temporal.
//   node proca-mcp/tests/prueba_r_descubrimiento.mjs
import { spawn } from 'node:child_process'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../hub.mjs')
const FALSO = fs.mkdtempSync(path.join(os.tmpdir(), 'proca-hub-r-'))
const SES = path.join(FALSO, 'PROCA', 'R', 'sessions')
fs.mkdirSync(SES, { recursive: true })
const PUERTO = 8833, CERRADO = 8839
const BARRA = String.fromCharCode(92)

function lanzar(extra = {}) {
  const env = { ...process.env, LOCALAPPDATA: FALSO, ...extra }
  if (!('PROCA_R_URL' in extra)) delete env.PROCA_R_URL
  // El usuario puede estar trabajando en los puertos estándar. Ocúltalos sólo al
  // proceso de prueba, manteniendo real el tráfico hacia nuestro servidor local.
  const aislado = 'const real=globalThis.fetch; globalThis.fetch=(url,...op)=>[8830,8831].includes(Number(new URL(url).port)) ? Promise.reject(new Error("aislado")) : real(url,...op);'
  const p = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(aislado), HUB], { env, stdio: ['pipe', 'pipe', 'ignore'] })
  let buf = '', id = 0
  const esp = new Map()
  p.stdout.setEncoding('utf8')
  p.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
      if (l) { const m = JSON.parse(l); esp.get(m.id)?.(m) }
    }
  })
  const rpc = (method, params) => new Promise((r) => { const n = ++id; esp.set(n, r); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n') })
  const llamar = async (name, args = {}) => {
    const m = await rpc('tools/call', { name, arguments: args })
    return { isError: m.result.isError, valor: JSON.parse(m.result.content.find((c) => c.type === 'text').text) }
  }
  return { rpc, llamar, cerrar: () => p.kill() }
}

let fallas = 0, total = 0
const ok = (c, t) => { total++; if (!c) fallas++; console.log((c ? 'ok    - ' : 'FALLA - ') + t) }

// a) Nada vivo y sin PROCA_R_URL.
let h = lanzar(); await h.rpc('initialize', {})
let e = (await h.llamar('hub_estado')).valor.r
ok(e.ok === false && e.codigo === 'service_unavailable', 'sin R: service_unavailable')
ok(e.como_arrancar.includes(['%LOCALAPPDATA%', 'PROCA', 'R-LLM', 'Abrir-PROCA-R.cmd'].join(BARRA)), 'la instrucción de arranque conserva sus barras')
const lista = (await h.rpc('tools/list', {})).result.tools
ok(lista.filter((t) => t.name.startsWith('r_')).length === 16, 'lista las 16 r_* aunque R no esté')
const acciones = lista.find(t => t.name === 'r_action_run').inputSchema.properties.action.enum
ok(acciones.includes('blockout') && !acciones.includes('finalize'), 'el esquema publica las acciones que el agente puede ejecutar')

// b) Un R de mentira, anunciado sólo en el registro de sesiones.
const pedidos = []
const falso = http.createServer((q, r) => {
  pedidos.push(q.method + ' ' + q.url + ' actor=' + q.headers['x-proca-actor'])
  r.setHeader('Content-Type', 'application/json')
  r.end(JSON.stringify(q.url === '/api/health'
    ? { app: 'PPR Studio', version: '9.9.9-prueba', engine: 'nativo', workflowVersion: 5, dataRoot: 'C:' + BARRA + 'secreto', pid: 1 }
    : { mode: 'observar' }))
})
await new Promise((r) => falso.listen(PUERTO, '127.0.0.1', r))
fs.writeFileSync(path.join(SES, 'vieja.json'), JSON.stringify({ instance: 'vieja', pid: 1, url: 'http://127.0.0.1:8834' }))
fs.writeFileSync(path.join(SES, 'ajena.json'), JSON.stringify({ instance: 'ajena', pid: 1, url: 'http://evil.example:80' }))
fs.writeFileSync(path.join(SES, 'viva.json'), JSON.stringify({ instance: 'viva', pid: 1, url: 'http://127.0.0.1:' + PUERTO }))
e = (await h.llamar('hub_estado')).valor.r
ok(e.ok === true && e.url === 'http://127.0.0.1:' + PUERTO && e.descubierta === true, 'descubre R por el registro de sesiones')
ok(!JSON.stringify(e).includes('secreto'), 'la salud no deja pasar rutas del disco')
const modo = await h.llamar('r_agent_mode_get')
ok(!modo.isError && modo.valor.mode === 'observar', 'una herramienta r_* llega al R descubierto')
ok(pedidos.some((p) => p.startsWith('GET /api/agent/mode') && p.includes('agent:claude')), 'el MCP de R habla con ese puerto como agent:claude')
const catalogo = (await h.llamar('r_tools_catalog')).valor.actions
for (const action of ['finalize', 'sprues', 'sprues_assembly']) {
  const antes = pedidos.length
  const res = await h.llamar('r_action_run', { action })
  ok(!acciones.includes(action) && catalogo.some(a => a.action === action && !a.available && a.restriction === 'human-only') &&
    res.isError && res.valor.status === 403 && pedidos.length === antes, action + ' queda reservado al humano antes de tocar R')
}
h.cerrar()

// c) PROCA_R_URL fija a un puerto cerrado: no busca en otro sitio aunque haya un R vivo registrado.
h = lanzar({ PROCA_R_URL: 'http://127.0.0.1:' + CERRADO }); await h.rpc('initialize', {})
const antes = pedidos.length
e = (await h.llamar('hub_estado')).valor.r
ok(e.ok === false && e.url === 'http://127.0.0.1:' + CERRADO, 'URL fija a puerto cerrado: service_unavailable')
ok(pedidos.length === antes, 'con URL fija no toca a ningún otro R')
h.cerrar()

// d) PROCA_R_URL fija al R vivo.
h = lanzar({ PROCA_R_URL: 'http://127.0.0.1:' + PUERTO }); await h.rpc('initialize', {})
e = (await h.llamar('hub_estado')).valor.r
ok(e.ok === true && e.url === 'http://127.0.0.1:' + PUERTO && !e.descubierta, 'URL fija viva: se usa tal cual')
h.cerrar()

// Una mala configuración no debe salir a la red ni repetir sus credenciales.
h = lanzar({ PROCA_R_URL: 'http://usuario:privado@127.0.0.1:' + PUERTO })
e = (await h.llamar('hub_estado')).valor.r
ok(!e.ok && e.codigo === 'invalid-mcp-configuration' && !JSON.stringify(e).includes('privado'), 'origen inválido se informa sin repetir credenciales')
h.cerrar()

falso.close()
fs.rmSync(FALSO, { recursive: true, force: true }) // carpeta temporal creada por esta prueba (mkdtemp)
console.log(fallas ? `PRUEBA_R_DESCUBRIMIENTO FALLA (${fallas} de ${total})` : `PRUEBA_R_DESCUBRIMIENTO OK (${total} comprobaciones)`)
setTimeout(() => process.exit(fallas ? 1 : 0), 300)
