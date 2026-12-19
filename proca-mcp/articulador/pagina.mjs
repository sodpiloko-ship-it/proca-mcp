// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Página local del articulador 2: visor 3D para revisar y corregir la línea media antes de generar.
 *  Mismo motor y misma cola que articulador_* del hub. Sólo 127.0.0.1; sólo sirve archivos que se le
 *  subieron, que se le indicaron o que el motor generó (datos de pacientes: nada sale de esta máquina).
 *
 *  Uso suelto: node proca-mcp/articulador/pagina.mjs [puerto]   (por omisión 8852) */
import http from 'node:http'
import { createReadStream, existsSync, mkdirSync, statSync, createWriteStream } from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { correr, lanzarGenerar, estadoTrabajo, rutaBundle, salidaPor } from '../ns/articulador.mjs'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const CASOS = path.join(process.env.LOCALAPPDATA || AQUI, 'PROCA', 'articulador', 'casos')
const permitidos = new Set()
const permitir = (ruta) => { permitidos.add(path.resolve(ruta).toLowerCase()); return path.resolve(ruta) }
const permitido = (ruta) => !!ruta && permitidos.has(path.resolve(ruta).toLowerCase())

let servidor = null, url = null

function threeDir() {
  // El bundle vive en <editor>/harness/dist; three, en <editor>/node_modules/three.
  const editor = path.resolve(path.dirname(rutaBundle()), '..', '..')
  const dir = path.join(editor, 'node_modules', 'three')
  if (!existsSync(dir)) throw new Error(`No encuentro three en ${dir}`)
  return dir
}

const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.stl': 'model/stl', '.json': 'application/json; charset=utf-8' }
function enviarArchivo(res, ruta, descarga = false) {
  if (!existsSync(ruta) || !statSync(ruta).isFile()) { res.writeHead(404).end('No existe'); return }
  const headers = { 'Content-Type': TIPOS[path.extname(ruta).toLowerCase()] || 'application/octet-stream', 'Content-Length': statSync(ruta).size, 'Cache-Control': 'no-store' }
  if (descarga) headers['Content-Disposition'] = `attachment; filename="${path.basename(ruta).replace(/"/g, '')}"`
  res.writeHead(200, headers); createReadStream(ruta).pipe(res)
}
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': TIPOS['.json'], 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)) }
async function cuerpo(req, limite = 2e6) {
  let n = 0; const partes = []
  for await (const c of req) { n += c.length; if (n > limite) throw new Error('Cuerpo demasiado grande'); partes.push(c) }
  return JSON.parse(Buffer.concat(partes).toString('utf8') || '{}')
}

function registrarResultado(r) {
  for (const k of ['superior', 'inferior', 'reporte']) if (r?.[k]) permitir(r[k])
  for (const f of r?.imagenes || []) permitir(f)
  return r
}

async function manejar(req, res, puerto) {
  const host = (req.headers.host || '').toLowerCase()
  if (host !== `127.0.0.1:${puerto}` && host !== `localhost:${puerto}`) { res.writeHead(403).end('Sólo local'); return }
  const u = new URL(req.url, `http://127.0.0.1:${puerto}`)
  try {
    if (req.method === 'GET' && u.pathname === '/') return enviarArchivo(res, path.join(AQUI, 'pagina.html'))
    if (req.method === 'GET' && u.pathname === '/vendor/three.module.min.js') return enviarArchivo(res, path.join(threeDir(), 'build', 'three.module.min.js'))
    if (req.method === 'GET' && u.pathname.startsWith('/vendor/jsm/')) {
      const rel = path.normalize(u.pathname.slice('/vendor/jsm/'.length))
      if (rel.startsWith('..') || path.isAbsolute(rel)) { res.writeHead(400).end(); return }
      return enviarArchivo(res, path.join(threeDir(), 'examples', 'jsm', rel))
    }
    if (req.method === 'POST' && u.pathname === '/api/subir') {
      // El archivo arrastrado se guarda en %LOCALAPPDATA%\PROCA\articulador\casos\<sello>\.
      const nombre = path.basename(u.searchParams.get('nombre') || 'malla.stl').replace(/[^\w.\- ]/g, '_')
      if (!/\.stl$/i.test(nombre)) return json(res, 400, { error: 'Sólo .stl' })
      const dir = path.join(CASOS, u.searchParams.get('sello') || String(Date.now())); mkdirSync(dir, { recursive: true })
      const destino = path.join(dir, nombre)
      await new Promise((ok, mal) => { const w = createWriteStream(destino); req.pipe(w); w.on('finish', ok); w.on('error', mal) })
      return json(res, 200, { ruta: permitir(destino) })
    }
    if (req.method === 'POST' && u.pathname === '/api/ruta') {
      const { ruta } = await cuerpo(req)
      const r = path.resolve(String(ruta || '').replace(/^"|"$/g, ''))
      if (!/\.stl$/i.test(r) || !existsSync(r)) return json(res, 400, { error: `No existe el STL: ${r}` })
      return json(res, 200, { ruta: permitir(r) })
    }
    if (req.method === 'GET' && u.pathname === '/api/archivo') {
      const ruta = u.searchParams.get('ruta')
      if (!permitido(ruta)) return json(res, 403, { error: 'Archivo no autorizado en esta sesión' })
      return enviarArchivo(res, path.resolve(ruta), u.searchParams.get('descargar') === '1')
    }
    if (req.method === 'POST' && u.pathname === '/api/proponer') {
      const a = await cuerpo(req)
      if (!permitido(a.superior) || !permitido(a.inferior)) return json(res, 403, { error: 'Primero sube o indica las dos mallas' })
      const salida = salidaPor({ salida: a.salida, nombre: a.nombre }, a.inferior)
      const r = await correr('proponer', { superior: a.superior, inferior: a.inferior, salida, nombre: a.nombre,
        ...(a.anterior ? { anterior: a.anterior } : {}), ...(a.posterior ? { posterior: a.posterior } : {}),
        ...(Number.isFinite(a.desplazarMm) ? { desplazarMm: a.desplazarMm } : {}) })
      return json(res, 200, { ...registrarResultado(r), salida })
    }
    if (req.method === 'POST' && u.pathname === '/api/generar') {
      const a = await cuerpo(req)
      if (!permitido(a.superior) || !permitido(a.inferior)) return json(res, 403, { error: 'Primero sube o indica las dos mallas' })
      // El clic en «Generar» de la página ES la confirmación del humano.
      const t = lanzarGenerar({ ...a, confirmado: true })
      return json(res, 200, { id: t.id })
    }
    if (req.method === 'GET' && u.pathname === '/api/estado') {
      const e = estadoTrabajo(u.searchParams.get('id'))
      if (e.resultado) registrarResultado(e.resultado)
      return json(res, 200, e)
    }
    res.writeHead(404).end('No encontrado')
  } catch (e) {
    json(res, 500, { error: e.message })
  }
}

export function iniciarPagina(puerto = 8852) {
  if (servidor) return Promise.resolve({ url, nota: 'La página ya estaba abierta.' })
  rutaBundle() // falla claro si el motor no está compilado
  return new Promise((resolve, reject) => {
    const s = http.createServer((req, res) => { manejar(req, res, puerto) })
    s.on('error', reject)
    s.listen(puerto, '127.0.0.1', () => {
      servidor = s; url = `http://127.0.0.1:${puerto}/`
      resolve({ url, nota: 'Ábrela en el navegador. Sólo escucha en esta máquina.' })
    })
  })
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  iniciarPagina(Number(process.argv[2]) || 8852).then((r) => console.log(r.url), (e) => { console.error(e.message); process.exit(1) })
}
