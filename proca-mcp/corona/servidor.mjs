// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// PROCA Corona — servidor local (127.0.0.1:8855). Misma arquitectura que el articulador:
//   motor (motor.js, compartido) que CALCULA y propone · página (presentación) donde el humano VALIDA · hub (corona_*).
// El caso vive aquí: el hub y la página lo leen y lo editan; la entrega se genera aquí, con compuerta de validación.
import http from 'node:http'
import fs from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { createHash, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import os from 'node:os'
import * as G from './geometria.js'
import * as E from './escaneo.js'
import * as M from './motor.js'
import { vistaMargen, vistaSeccion } from './vista.mjs'

const aqui = path.dirname(fileURLToPath(import.meta.url))
const PUERTO = Number(process.argv[2] || process.env.PROCA_CORONA_PORT || 8855)
const HOST = '127.0.0.1'
const aceptados = new Set([`${HOST}:${PUERTO}`, `localhost:${PUERTO}`])
const SALIDA = path.join(aqui, 'out')
const tipos = { '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png' }

const CASOS = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'PROCA', 'corona', 'casos') // los escaneos del usuario se guardan sólo en esta máquina
const esc = { inferior: null, superior: null, escena: null }
let escenaId = 0
const escenas = new Map()
const escena = (tipo) => escenas.get(tipo) || escenas.set(tipo, G.crearEscena(tipo)).get(tipo)
let caso = M.casoNuevo('corona')
let ultimoLatido = 0
const problema = (m, s = 400) => Object.assign(new Error(m), { status: s })
const L = () => (caso.tipo === 'escaneo' ? esc.escena.L : escena(caso.tipo))

async function cuerpo(req, limite = 2e6) {
  if (!(req.headers['content-type'] || '').startsWith('application/json')) throw problema('Se requiere application/json.', 415)
  const trozos = []; let n = 0
  for await (const t of req) { n += t.length; if (n > limite) throw problema('Solicitud demasiado grande.', 413); trozos.push(t) }
  try { const v = JSON.parse(Buffer.concat(trozos).toString('utf8') || '{}'); if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0; return v } catch { throw problema('JSON no válido.') }
}
const enviar = (res, v, s = 200) => { res.writeHead(s, { 'Content-Type': tipos['.json'], 'Cache-Control': 'no-store' }); res.end(JSON.stringify(v)) }
async function archivo(res, p) {
  const st = await fs.stat(p).catch(() => null)
  if (!st?.isFile()) throw problema('No existe.', 404)
  res.writeHead(200, { 'Content-Type': tipos[path.extname(p)] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-cache' })
  await pipeline(createReadStream(p), res)
}
const seguro = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)
const num3 = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
const unidadDe = (id) => { const u = L().unidades.find((x) => x.id === String(id)); if (!u) throw problema('OD desconocido: ' + id + '. Unidades: ' + L().unidades.map((x) => x.id).join(', ')); return u }
const tocar = () => { caso.version++ }
const cambiarTipo = (tipo) => { if (tipo && tipo !== caso.tipo) { if (!['corona', 'puente3'].includes(tipo)) throw problema('tipo debe ser corona o puente3 (un escaneo se carga con corona_escaneo o desde la página).'); caso = M.casoNuevo(tipo) } }
const salud = () => ({ paginaAbierta: Date.now() - ultimoLatido < 6000 })

// ───────────────────────── escaneo del usuario ─────────────────────────
function resumenEscaneo() {
  const f = (m) => (m ? { nombre: m.nombre, triangulos: m.tris, bbox: m.bbox } : null)
  return { inferior: f(esc.inferior), superior: f(esc.superior), escena: esc.escena ? { id: esc.escena.id, od: esc.escena.od, eje: esc.escena.meta.up.map((v) => +v.toFixed(3)), vecinos: esc.escena.L.escaneo.carasVecinos, antagonista: esc.escena.L.escaneo.conAntagonista, invertirLados: esc.escena.invertirLados, semilla: esc.escena.meta.seed, opciones: esc.escena.opciones } : null }
}
function cargarMalla(rol, bytes, nombre) {
  const t0 = Date.now(), m = E.leerMalla(bytes), geo = E.geometriaDe(m), bvh = E.bvhDe(geo)
  geo.computeBoundingBox()
  esc[rol] = { nombre: seguro(nombre || rol), geo, bvh, tris: m.indices.length / 3, bbox: [geo.boundingBox.min.toArray().map((v) => +v.toFixed(1)), geo.boundingBox.max.toArray().map((v) => +v.toFixed(1))], ms: Date.now() - t0 }
  if (rol === 'inferior') { esc.escena = null; esc.superior = null; // un escaneo nuevo nunca hereda el antagonista del anterior
    if (caso.tipo === 'escaneo') caso = M.casoNuevo('corona') }
  return esc[rol]
}
function fijarSemilla(b) {
  if (!esc.inferior) throw problema('Primero sube la malla con el muñón.')
  if (!G.V3 || !Array.isArray(b.punto) || b.punto.length !== 3 || !b.punto.every(Number.isFinite)) throw problema('punto debe ser [x,y,z] sobre la malla (clic en la superficie oclusal del muñón).')
  const od = /^[1-4][1-8]$/.test(String(b.od || '')) ? String(b.od) : '46', invertirLados = !!b.invertirLados
  const inclinar = Array.isArray(b.inclinar) && b.inclinar.length === 2 && b.inclinar.every((v) => Number.isFinite(v) && Math.abs(v) <= 60) ? b.inclinar : [0, 0]
  const { M: Mx, meta } = E.marcoDesdeSemilla(esc.inferior.geo, esc.inferior.bvh, b.punto, { invertirArriba: !!b.invertirArriba, inclinar })
  const geoCanon = esc.inferior.geo.clone().applyMatrix4(Mx), geoAnt = esc.superior ? esc.superior.geo.clone().applyMatrix4(Mx) : null
  const Lx = E.escenaEscaneo(geoCanon, geoAnt, meta, { od, invertirLados })
  esc.escena = { id: ++escenaId, L: Lx, meta, M: Mx, od, geoCanon, geoAnt, invertirLados, opciones: { invertirArriba: !!b.invertirArriba, inclinar } }
  caso = M.casoNuevoDeEscena(Lx, { id: esc.escena.id, od })
  return esc.escena
}
function empaquetar(geo) { // [u32 jsonLen][json][pad][float32 posiciones][uint32 índices]
  const pos = geo.attributes.position.array, ix = geo.index.array, cab = Buffer.from(JSON.stringify({ np: pos.length / 3, ni: ix.length }))
  const pad = (4 - ((4 + cab.length) % 4)) % 4, out = Buffer.alloc(4 + cab.length + pad + pos.byteLength + ix.byteLength)
  out.writeUInt32LE(cab.length + pad, 0); cab.copy(out, 4); out.fill(0x20, 4 + cab.length, 4 + cab.length + pad)
  Buffer.from(pos.buffer, pos.byteOffset, pos.byteLength).copy(out, 4 + cab.length + pad); Buffer.from(ix.buffer, ix.byteOffset, ix.byteLength).copy(out, 4 + cab.length + pad + pos.byteLength)
  return out
}
async function leerRuta(ruta) {
  const r = path.resolve(String(ruta || '').replace(/^"|"$/g, ''))
  if (!/\.(stl|ply)$/i.test(r)) throw problema('Sólo .stl o .ply: ' + r)
  const st = await fs.stat(r).catch(() => null)
  if (!st?.isFile()) throw problema('No existe el archivo: ' + r)
  if (st.size > 800e6) throw problema('Archivo demasiado grande (>800 MB).')
  return { bytes: new Uint8Array(await fs.readFile(r)), nombre: path.basename(r) }
}

function controlesValidos(cs) {
  if (!Array.isArray(cs) || cs.length > 64) throw problema('Las esferas deben ser una lista de hasta 64.')
  return cs.map((c) => {
    if (!c || !num3(c.p)) throw problema('Cada esfera lleva p:[x,y,z] en mm.')
    return { p: c.p, modo: c.modo === 'volando' ? 'volando' : 'pegada', sup: c.sup || (c.modo === 'volando' ? 'aire' : 'muñón'), ...(Number.isFinite(c.confianza) ? { confianza: c.confianza, revisar: !!c.revisar, motivos: Array.isArray(c.motivos) ? c.motivos.map(String).slice(0, 4) : [], visto: !!c.visto } : {}) }
  })
}
const posValida = (p) => { const o = { ...M.POS0 }; const lim = { dx: 1.5, dy: 2, dz: 1.5, yaw: 30, pitch: 10, roll: 10 }; for (const k of Object.keys(o)) if (Number.isFinite(p?.[k])) { if (Math.abs(p[k]) > lim[k]) throw problema(`${k} fuera de rango (±${lim[k]}).`); o[k] = p[k] } return o }

async function entregar(args) {
  const r = M.generar(L(), caso, args)
  const carpeta = path.join(SALIDA, seguro(`${caso.tipo === 'puente3' ? 'fijo3' : 'corona'}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}-${randomUUID().slice(0, 4)}`))
  if (path.relative(SALIDA, carpeta).startsWith('..')) throw problema('Ruta no válida.')
  await fs.mkdir(carpeta, { recursive: true })
  const lista = []
  for (const f of r.archivos) { await fs.writeFile(path.join(carpeta, f.nombre), f.bytes); lista.push({ nombre: f.nombre, bytes: f.bytes.length, sha256: createHash('sha256').update(f.bytes).digest('hex') }) }
  const manifiesto = { ...r.manifiesto, archivos: lista }
  await fs.writeFile(path.join(carpeta, 'manifiesto.json'), JSON.stringify(manifiesto, null, 2))
  caso.entrega = { carpeta, archivos: lista, en: manifiesto.fecha, huella: manifiesto.huella }
  tocar()
  return caso.entrega
}

const server = http.createServer(async (req, res) => {
  try {
    if (!aceptados.has(req.headers.host)) throw problema('Host local no válido.', 403)
    if (req.headers.origin && !aceptados.has(req.headers.origin.replace(/^https?:\/\//, ''))) throw problema('Origen no válido.', 403)
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer')
    const url = new URL(req.url, `http://${HOST}`), p = url.pathname
    if (req.method === 'GET') {
      if (p === '/api/health') return enviar(res, { service: 'proca-corona', ...salud() })
      if (p === '/api/caso') { ultimoLatido = Date.now(); return enviar(res, { caso, escaneo: resumenEscaneo() }) }
      if (p === '/api/margen/exportar') { // el margen YA validado por una persona, en las coordenadas originales del escaneo
        if (caso.tipo !== 'escaneo' || !esc.escena) throw problema('No hay escaneo cargado.', 404)
        const u = L().unidades[0]
        if (!M.validoMargen(caso, u.id)) throw problema('Primero valida el margen en la página.', 403)
        const calc = G.calcularMargen(L(), u, caso.margen[u.id].controles), T = L().escaneo.deCanonicoARaw
        const pts = calc.final.map((q) => q.clone().applyMatrix4(T)), fmt = url.searchParams.get('formato') === 'pts' ? 'pts' : 'json'
        const v = caso.validaciones.margen[u.id]
        if (fmt === 'pts') { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="margen.pts"', 'Cache-Control': 'no-store' }); return res.end('BEGIN_10\n' + pts.map((q) => `${q.x.toFixed(6)} ${q.y.toFixed(6)} ${q.z.toFixed(6)}`).join('\n') + '\nEND_10\n') }
        const cuerpo = { producto: 'PROCA Margen', escaneo: esc.inferior?.nombre, marco: 'coordenadas originales del escaneo (mm)', perimetroMm: +calc.perimetroMm.toFixed(2), vueloMaxMm: +calc.vueloMaxMm.toFixed(3), subgingivalPct: +calc.subgingivalPct.toFixed(1), validado: { por: v.por, en: v.en, esferasRevisadas: v.revisadas }, esferas: caso.margen[u.id].controles.map((c) => ({ p: new G.V3(...c.p).applyMatrix4(T).toArray().map((x) => +x.toFixed(4)), modo: c.modo, confianzaSistema: c.confianza ?? null })), curva: pts.map((q) => q.toArray().map((x) => +x.toFixed(4))) }
        res.writeHead(200, { 'Content-Type': tipos['.json'], 'Content-Disposition': 'attachment; filename="margen.json"', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(cuerpo, null, 2))
      }
      if (p === '/api/escena') { if (!esc.escena) throw problema('No hay escena de escaneo: marca el muñón primero.', 404); return enviar(res, { id: esc.escena.id, od: esc.escena.od, invertirLados: esc.escena.invertirLados, meta: esc.escena.meta, conAntagonista: !!esc.escena.geoAnt }) }
      const mm = /^\/api\/malla\/(inferior|superior)$/.exec(p)
      if (mm) { const rol = mm[1], m = esc[rol]; if (!m) throw problema('No hay malla ' + rol + '.', 404); const canon = url.searchParams.get('marco') === 'canon'; if (canon && !esc.escena) throw problema('Aún no hay marco canónico.', 404); const geo = canon ? (rol === 'inferior' ? esc.escena.geoCanon : esc.escena.geoAnt) : m.geo; if (!geo) throw problema('Sin malla ' + rol + ' en ese marco.', 404); const buf = empaquetar(geo); res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': buf.length, 'Cache-Control': 'no-store' }); return res.end(buf) }
      if (p === '/api/estado') return enviar(res, { ...salud(), estado: M.resumen(L(), caso), entrega: caso.entrega || null })
      if (p === '/api/vista') {
        const u = unidadDe(url.searchParams.get('unidad') || L().unidades.find((x) => x.clase === 'pilar').id), ev = M.evaluarCaso(L(), caso)
        const buf = url.searchParams.get('tipo') === 'seccion' ? vistaSeccion(L(), caso, ev, u.id) : vistaMargen(L(), caso, ev, u.clase === 'pilar' ? u.id : L().unidades.find((x) => x.clase === 'pilar').id)
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }); return res.end(buf)
      }
      if (p === '/') return await archivo(res, path.join(aqui, 'index.html'))
      const m = /^\/(margen\.js|geometria\.js|motor\.js|escaneo\.js|estilo\.css)$/.exec(p)
      if (m) return await archivo(res, path.join(aqui, m[1]))
      const v = /^\/vendor\/(three\.module\.min\.js|OrbitControls\.js|three-mesh-bvh\.js)$/.exec(p)
      if (v) return await archivo(res, path.join(aqui, 'vendor', v[1]))
      throw problema('No existe.', 404)
    }
    if (req.method === 'POST' && p === '/api/malla') { // el archivo del usuario llega crudo; se guarda en %LOCALAPPDATA%\PROCA\corona\casos y no sale de esta máquina
      const rol = url.searchParams.get('rol'); if (!['inferior', 'superior'].includes(rol)) throw problema('rol: inferior o superior.')
      const trozos = []; let n = 0
      for await (const t of req) { n += t.length; if (n > 800e6) throw problema('Archivo demasiado grande (>800 MB).', 413); trozos.push(t) }
      const bytes = new Uint8Array(Buffer.concat(trozos)), nombre = url.searchParams.get('nombre') || rol + '.stl'
      const m = cargarMalla(rol, bytes, nombre)
      try { const dir = path.join(CASOS, new Date().toISOString().slice(0, 10)); await fs.mkdir(dir, { recursive: true }); await fs.writeFile(path.join(dir, rol + '-' + seguro(nombre)), bytes) } catch { /* el guardado es una comodidad; la malla ya está en memoria */ }
      tocar(); return enviar(res, { ok: true, rol, triangulos: m.tris, bbox: m.bbox, ms: m.ms })
    }
    if (req.method === 'POST') {
      const b = await cuerpo(req)
      if (p === '/api/semilla') { const e = fijarSemilla(b); tocar(); return enviar(res, { ok: true, ...resumenEscaneo(), propuestaLista: false, nota: 'Ya hay marco y perfiles del muñón. Calcula la propuesta con corona_proponer.' }) }
      if (p === '/api/escaneo') { // desde el hub: rutas absolutas a los STL/PLY
        if (!b.inferior) throw problema('Falta «inferior»: ruta absoluta de la malla con el muñón.')
        const a = await leerRuta(b.inferior); cargarMalla('inferior', a.bytes, a.nombre)
        if (b.superior) { const s2 = await leerRuta(b.superior); cargarMalla('superior', s2.bytes, s2.nombre) } else esc.superior = null
        if (Array.isArray(b.semilla)) fijarSemilla({ punto: b.semilla, od: b.od, invertirArriba: b.invertirArriba, inclinar: b.inclinar, invertirLados: b.invertirLados })
        tocar(); return enviar(res, { ok: true, ...resumenEscaneo(), siguiente: esc.escena ? 'corona_proponer' : 'Pídele al humano que abra la página (corona_pagina) y haga clic en la superficie oclusal del muñón.' })
      }
      if (p === '/api/escaneo/limpiar') { esc.inferior = esc.superior = esc.escena = null; caso = M.casoNuevo('corona'); return enviar(res, { ok: true }) }
      if (p === '/api/caso') { // la página manda lo que el humano editó
        if (Number.isInteger(b.base) && b.base !== caso.version) throw problema('El caso cambió mientras editabas.', 409)
        cambiarTipo(b.tipo)
        if (b.margen) for (const [id, v] of Object.entries(b.margen)) { unidadDe(id); caso.margen[id] = { controles: controlesValidos(v.controles) } }
        if (b.pos) for (const [id, v] of Object.entries(b.pos)) { unidadDe(id); caso.pos[id] = posValida(v) }
        if (b.corregir) for (const [id, v] of Object.entries(b.corregir)) { unidadDe(id); caso.corregir[id] = !!v }
        tocar(); return enviar(res, { version: caso.version })
      }
      if (p === '/api/proponer') { cambiarTipo(b.tipo); if (b.unidad) unidadDe(b.unidad); const r = M.proponer(L(), caso, { unidad: b.unidad || null }); return enviar(res, { ok: true, ...M.resumen(L(), caso, r.ev) }) }
      if (p === '/api/margen') {
        const id = unidadDe(b.unidad).id, u = unidadDe(id)
        if (u.clase !== 'pilar') throw problema('El póntico no lleva margen.')
        if (b.accion === 'sugerir') { M.proponer(L(), caso, { unidad: id }); return enviar(res, { ok: true, ...M.resumen(L(), caso) }) }
        const ctl = caso.margen[id].controles
        if (b.accion === 'set') {
          const cs = controlesValidos(b.esferas || []); if (cs.length < 3) throw problema('Se necesitan al menos 3 esferas.')
          caso.margen[id] = { controles: cs.map((c) => (c.modo === 'pegada' ? { ...c, p: G.snapMunon(u, new G.V3(...c.p)).toArray(), sup: 'muñón' } : c)) }
        } else if (b.accion === 'punto') {
          const e = ctl[b.indice]; if (!e) throw problema('No existe la esfera ' + b.indice + ' (0 a ' + (ctl.length - 1) + ').')
          if (b.modo) e.modo = b.modo === 'volando' ? 'volando' : 'pegada'
          if (b.p) { if (!num3(b.p)) throw problema('p debe ser [x,y,z].'); e.p = b.p }
          if (e.modo === 'pegada') { e.p = G.snapMunon(u, new G.V3(...e.p)).toArray(); e.sup = 'muñón' } else e.sup = 'aire'
          e.revisar = false // una esfera que el LLM tocó se vuelve a mostrar al humano en la validación
        } else throw problema('accion: sugerir, set o punto.')
        tocar(); return enviar(res, { ok: true, ...M.resumen(L(), caso) })
      }
      if (p === '/api/posicionar') {
        const id = unidadDe(b.unidad || L().unidades[0].id).id
        caso.pos[id] = posValida({ ...caso.pos[id], ...b }); if (typeof b.corregir === 'boolean') caso.corregir[id] = b.corregir
        tocar(); return enviar(res, { ok: true, ...M.resumen(L(), caso) })
      }
      if (p === '/api/validar') { // sólo la página: el hub no expone esta ruta
        if (req.headers['x-origen'] !== 'pagina') throw problema('La validación la hace una persona en la página.', 403)
        unidadDe(b.id); M.validar(caso, { que: b.que, id: String(b.id), por: 'pagina', revisadas: Array.isArray(b.revisadas) ? b.revisadas.map(Number).filter(Number.isFinite) : [] })
        tocar(); return enviar(res, { ok: true, version: caso.version })
      }
      if (p === '/api/generar') return enviar(res, { ok: true, entrega: await entregar({ confirmado: b.confirmado === true, huella: b.huella || null }) })
      if (p === '/api/vista') { caso.vista = { paso: Number.isInteger(b.paso) ? b.paso : null, nonce: caso.vista.nonce + 1 }; tocar(); return enviar(res, { ok: true }) }
    }
    throw problema('No existe.', 404)
  } catch (e) { enviar(res, { error: e.message }, e.status || 500) }
})
server.listen(PUERTO, HOST, () => console.error(`PROCA Corona en http://${HOST}:${PUERTO}`))
