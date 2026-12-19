// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Servicio local de fresado: lo comparten la página y las herramientas fresado_* del hub.
 *  Sólo 127.0.0.1. Sólo sirve archivos que se le subieron, que se le indicaron o que él generó
 *  (las mallas pueden ser de pacientes: nada sale de esta máquina).
 *
 *  SIN BOTONES DE INICIO: en cuanto hay un trabajo (o cambia), se coloca y se genera solo. Cada
 *  cambio cancela el cálculo anterior y lanza uno nuevo.
 *
 *  Uso suelto: node proca-mcp/fresado/servidor.mjs [puerto]   (por omisión 8854) */
import http from 'node:http'
import { Worker } from 'node:worker_threads'
import { createReadStream, createWriteStream, existsSync, mkdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { catalogoDiscos, catalogoFresas, catalogoMaquinas } from './disco.mjs'
import { REGLAS_BASE } from './colocacion.mjs'
import { PARAMS_BASE } from './trayectorias.mjs'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const RAIZ = process.env.PROCA_ROOT || path.resolve(AQUI, '..', '..')
const DATOS = process.env.PROCA_FRESADO_DATOS || path.join(process.env.LOCALAPPDATA || AQUI, 'PROCA', 'fresado')
const PUERTO = Number(process.argv[2] || process.env.PROCA_FRESADO_PORT || 8854)

const permitidos = new Set()
const permitir = (ruta) => { const r = path.resolve(ruta); permitidos.add(r.toLowerCase()); return r }
const permitido = (ruta) => !!ruta && permitidos.has(path.resolve(ruta).toLowerCase())

// ---- Estado: un trabajo a la vez ----------------------------------------------------------
const estado = { version: 0, def: null, plan: { estado: 'vacio' }, generacion: { estado: 'vacio' } }
let obrero = null, mallas = {}

function lanzar(def) {
  if (obrero) { obrero.terminate(); obrero = null }
  estado.version++
  const version = estado.version
  const nombre = (def.nombre || 'trabajo').replace(/[^\w.\- ]/g, '_')
  estado.def = { ...def, nombre }
  estado.plan = { estado: 'corriendo' }
  estado.generacion = { estado: 'espera', pct: 0, etapa: 'Colocando según las reglas' }
  mallas = {}
  const salida = path.join(DATOS, 'trabajos', `${nombre}-v${version}-${Date.now()}`)
  const w = new Worker(new URL('./obrero.mjs', import.meta.url), { workerData: { def: { ...estado.def, salida } }, resourceLimits: { maxOldGenerationSizeMb: 3072 } })
  obrero = w
  const vigente = () => estado.version === version
  w.on('message', (m) => {
    if (!vigente()) return
    if (m.tipo === 'plan') { mallas = m.mallas; estado.plan = { estado: 'listo', colocacion: m.colocacion }; estado.generacion = { estado: 'corriendo', pct: 3, etapa: 'Trayectorias' } }
    else if (m.tipo === 'progreso') estado.generacion = { estado: 'corriendo', pct: m.pct, etapa: m.etapa }
    else if (m.tipo === 'resultado') {
      const r = m.resultado
      if (r.archivos) for (const f of [r.archivos.programa, r.archivos.leeme, r.archivos.reporte, r.archivos.trayectorias, r.archivos.referencia, ...r.archivos.capas]) permitir(f)
      estado.generacion = r.detenido ? { estado: 'detenido', motivo: r.detenido, resultado: r } : { estado: 'listo', pct: 100, resultado: r }
    } else if (m.tipo === 'error') {
      if (estado.plan.estado === 'corriendo') estado.plan = { estado: 'error', error: m.error }
      estado.generacion = { estado: 'error', error: m.error }
    }
  })
  w.on('error', (e) => { if (vigente()) { if (estado.plan.estado === 'corriendo') estado.plan = { estado: 'error', error: e.message }; estado.generacion = { estado: 'error', error: e.message } } })
  w.on('exit', () => { if (obrero === w) obrero = null })
  return version
}

function validar(def) {
  if (!def || !Array.isArray(def.unidades) || !def.unidades.length) throw new Error('El trabajo necesita al menos una unidad con su STL.')
  const vistos = new Set()
  for (const u of def.unidades) {
    if (!u.stl || !/\.stl$/i.test(u.stl)) throw new Error('Cada unidad lleva «stl»: la ruta de un archivo .stl.')
    const r = path.resolve(String(u.stl).replace(/^"|"$/g, ''))
    if (!existsSync(r)) throw new Error(`No existe el STL: ${r}`)
    u.stl = permitir(r)
    u.id = String(u.id ?? path.basename(r, path.extname(r)))
    if (vistos.has(u.id)) throw new Error(`Hay dos unidades con el mismo nombre: ${u.id}`)
    vistos.add(u.id)
  }
  return def
}

// ---- HTTP ----------------------------------------------------------------------------------
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.stl': 'model/stl', '.nc': 'text/plain; charset=latin1', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' }
function enviarArchivo(res, ruta, descarga = false) {
  if (!existsSync(ruta) || !statSync(ruta).isFile()) { res.writeHead(404).end('No existe'); return }
  const h = { 'Content-Type': TIPOS[path.extname(ruta).toLowerCase()] || 'application/octet-stream', 'Content-Length': statSync(ruta).size, 'Cache-Control': 'no-store' }
  if (descarga) h['Content-Disposition'] = `attachment; filename="${path.basename(ruta).replace(/"/g, '')}"`
  res.writeHead(200, h); createReadStream(ruta).pipe(res)
}
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': TIPOS['.json'], 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)) }
async function cuerpo(req, limite = 4e6) {
  let n = 0
  const partes = []
  for await (const c of req) { n += c.length; if (n > limite) throw new Error('Cuerpo demasiado grande'); partes.push(c) }
  return JSON.parse(Buffer.concat(partes).toString('utf8') || '{}')
}
function threeDir() {
  const dir = [process.env.PROCA_THREE, path.join(RAIZ, 'editor', 'node_modules', 'three'), path.join(RAIZ, 'editor-wt-articulador', 'node_modules', 'three')].filter(Boolean).find((d) => existsSync(d))
  if (!dir) throw new Error('No encuentro three (editor/node_modules/three).')
  return dir
}
const dentro = (base, rel) => { const r = path.normalize(rel); return r.startsWith('..') || path.isAbsolute(r) ? null : path.join(base, r) }

/** STL binario de una malla en memoria (la unidad ya colocada en el disco). */
function stlDe(tri) {
  const n = tri.length / 9, b = Buffer.alloc(84 + n * 50)
  b.writeUInt32LE(n, 80)
  for (let i = 0, o = 84; i < n; i++, o += 50) for (let k = 0; k < 9; k++) b.writeFloatLE(tri[i * 9 + k], o + 12 + k * 4)
  return b
}

async function manejar(req, res) {
  const host = (req.headers.host || '').toLowerCase()
  if (host !== `127.0.0.1:${PUERTO}` && host !== `localhost:${PUERTO}`) { res.writeHead(403).end('Sólo local'); return }
  const u = new URL(req.url, `http://127.0.0.1:${PUERTO}`)
  try {
    if (req.method === 'GET' && u.pathname === '/') return enviarArchivo(res, path.join(AQUI, 'ui', 'index.html'))
    if (req.method === 'GET' && u.pathname.startsWith('/ui/')) { const f = dentro(path.join(AQUI, 'ui'), u.pathname.slice(4)); return f ? enviarArchivo(res, f) : res.writeHead(400).end() }
    if (req.method === 'GET' && u.pathname === '/vendor/three.module.min.js') return enviarArchivo(res, path.join(threeDir(), 'build', 'three.module.min.js'))
    if (req.method === 'GET' && u.pathname.startsWith('/vendor/jsm/')) { const f = dentro(path.join(threeDir(), 'examples', 'jsm'), u.pathname.slice('/vendor/jsm/'.length)); return f ? enviarArchivo(res, f) : res.writeHead(400).end() }
    if (req.method === 'GET' && u.pathname === '/api/health') return json(res, 200, { service: 'proca-fresado', version: estado.version })
    if (req.method === 'GET' && u.pathname === '/api/catalogo') return json(res, 200, { discos: catalogoDiscos(), fresas: catalogoFresas(), maquinas: catalogoMaquinas(), reglasBase: REGLAS_BASE, paramsBase: PARAMS_BASE, grosores: [12, 14, 16, 18, 20, 22, 25, 30] })
    if (req.method === 'POST' && u.pathname === '/api/subir') {
      const nombre = path.basename(u.searchParams.get('nombre') || 'malla.stl').replace(/[^\w.\- ()áéíóúñÁÉÍÓÚÑ]/g, '_')
      if (!/\.stl$/i.test(nombre)) return json(res, 400, { error: 'Sólo .stl' })
      const dir = path.join(DATOS, 'casos', (u.searchParams.get('sello') || String(Date.now())).replace(/[^\w\-]/g, '_'))
      mkdirSync(dir, { recursive: true })
      const destino = path.join(dir, nombre)
      await new Promise((ok, mal) => { const w = createWriteStream(destino); req.pipe(w); w.on('finish', ok); w.on('error', mal) })
      return json(res, 200, { ruta: permitir(destino), nombre })
    }
    if (req.method === 'POST' && u.pathname === '/api/trabajo') {
      const def = validar(await cuerpo(req))
      return json(res, 200, { version: lanzar(def) })
    }
    if (req.method === 'GET' && u.pathname === '/api/estado') return json(res, 200, estado)
    if (req.method === 'GET' && u.pathname === '/api/malla') {
      const tri = mallas[u.searchParams.get('unidad')]
      if (!tri) return json(res, 404, { error: 'Esa unidad aún no está colocada.' })
      const b = stlDe(tri)
      res.writeHead(200, { 'Content-Type': 'model/stl', 'Content-Length': b.length, 'Cache-Control': 'no-store' })
      return res.end(b)
    }
    if (req.method === 'GET' && u.pathname === '/api/archivo') {
      const ruta = u.searchParams.get('ruta')
      if (!permitido(ruta)) return json(res, 403, { error: 'Archivo no autorizado en esta sesión' })
      return enviarArchivo(res, path.resolve(ruta), u.searchParams.get('descargar') === '1')
    }
    res.writeHead(404).end('No encontrado')
  } catch (e) {
    json(res, 400, { error: e.message })
  }
}

http.createServer(manejar).listen(PUERTO, '127.0.0.1', () => console.log(`http://127.0.0.1:${PUERTO}/`))
