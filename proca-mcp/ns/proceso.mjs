// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Namespace proceso_* — Blender como MOTOR DE PROCESOS de PROCA R (sin interfaz).
 *  Un proceso = un trabajo con nombre, parámetros y un .stl de entrada, tomado de un JUEGO CERRADO
 *  (blender-procesos/catalogo.json). El hub lo encola, corre UN Blender a la vez (`blender -b`), aplica tiempo
 *  límite y cancelación, y devuelve archivos de salida + métricas + registro. No existe «ejecutar código».
 *  La geometría la hace el motor Blender de R (proca-r/fuente/engine/worker.py) dentro de ejecutor.py.
 *  R sigue siendo el validador: el agente sólo PROPONE (proceso_proponer_a_r → versión ia:*); importar la malla
 *  en R, finalize, cueles y finish.export son del humano. La entrada nunca se escribe ni se borra nada. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { llamarR, saludR } from './r.mjs'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const BASE = path.resolve(AQUI, '../blender-procesos')
const EJECUTOR = path.join(BASE, 'ejecutor.py')
const BLENDER = process.env.PROCA_BLENDER || 'C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe'
const MOTOR_R = path.resolve(process.env.PROCA_R_MOTOR_BLENDER || path.join(AQUI, '../../proca-r/fuente/engine'))
const DIR = path.resolve(process.env.PROCA_PROCESOS_DIR || path.join(process.env.LOCALAPPDATA || os.homedir(), 'PROCA', 'Procesos'))
const TRABAJOS = path.join(DIR, 'trabajos')
const CANDADO = path.join(DIR, 'motor.lock')
const MIN_LIBRE_MB = Number(process.env.PROCA_PROCESOS_MIN_LIBRE_MB ?? 500)
const FINALES = new Set(['terminado', 'error', 'cancelado', 'tiempo_agotado', 'interrumpido'])
const ID = /^p-\d{8}-[a-f0-9]{8}$/

export class ErrorProceso extends Error {}

let catalogoCache = null
function catalogo() {
  if (!catalogoCache) {
    try { catalogoCache = JSON.parse(fs.readFileSync(path.join(BASE, 'catalogo.json'), 'utf8')) } catch (e) {
      throw new ErrorProceso('No se pudo leer blender-procesos/catalogo.json: ' + e.message)
    }
  }
  return catalogoCache
}

const leerJson = (ruta) => { try { return JSON.parse(fs.readFileSync(ruta, 'utf8')) } catch { return null } }
function escribirJson(ruta, datos) {
  const tmp = ruta + '.' + process.pid + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(datos, null, 1))
  fs.renameSync(tmp, ruta)
}
const vivo = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }
const libreMb = () => Math.round(os.freemem() / 1048576)
const carpetaDe = (id) => path.join(TRABAJOS, id)
const ahora = () => new Date().toISOString()

function sha256(ruta, signal) {
  return new Promise((res, rej) => {
    const h = crypto.createHash('sha256')
    fs.createReadStream(ruta, { signal }).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej)
  })
}

// ---------- estado de los trabajos (en disco: sobrevive al hub y lo ven otros hubs) ----------
const cola = []            // ids en espera, en orden de llegada
let actual = null          // { id, hijo, motivo }
const relojes = new Map()  // Un solo plazo por solicitud, también mientras espera el motor.
let preparando = 0
let reintento = null

function leerEstado(id) {
  if (!ID.test(String(id || ''))) throw new ErrorProceso('Identificador de trabajo no válido.')
  const e = leerJson(path.join(carpetaDe(id), 'estado.json'))
  if (!e) throw new ErrorProceso('No existe el trabajo ' + id + '.')
  if (!FINALES.has(e.estado) && e.hub_pid !== process.pid && !vivo(e.hub_pid)) {
    e.estado = 'interrumpido'
    e.error = 'El hub que lo corría terminó antes de acabar el trabajo.'
    e.terminado = ahora()
    try { escribirJson(path.join(carpetaDe(id), 'estado.json'), e) } catch { /* otro lo está escribiendo */ }
  }
  return e
}
function guardarEstado(e) { escribirJson(path.join(carpetaDe(e.id), 'estado.json'), e) }
function cambiar(id, cambios) { const e = { ...leerEstado(id), ...cambios }; guardarEstado(e); return e }

function quitarReloj(id) {
  clearTimeout(relojes.get(id))
  relojes.delete(id)
}

function agotar(id) {
  quitarReloj(id)
  const i = cola.indexOf(id)
  if (i >= 0) cola.splice(i, 1)
  const e = leerEstado(id)
  if (FINALES.has(e.estado)) return
  if (actual?.id === id) {
    actual.motivo = 'tiempo_agotado'
    actual.hijo.kill()
  }
  cambiar(id, { estado: 'tiempo_agotado', terminado: ahora(), error: `Se agotó el límite total de ${e.limite_s} s (entrada, cola y cálculo). No se publicó malla.` })
  setImmediate(bombear)
}

function resumen(e) {
  const { id, proceso, parametros, estado, creado, iniciado, terminado, limite_s, error, espera } = e
  const out = { trabajo: id, proceso, parametros, estado, creado, iniciado, terminado, limite_s }
  if (error) out.error = error
  if (estado === 'en_cola') { out.posicion = cola.indexOf(id) + 1 || undefined; if (espera) out.espera = espera }
  if (estado === 'corriendo') out.progreso = leerJson(path.join(carpetaDe(id), 'progreso.json'))
  return out
}

// ---------- un Blender a la vez: candado entre hubs + cola en este hub ----------
function tomarCandado(id, reintentar = true) {
  try {
    const fd = fs.openSync(CANDADO, 'wx')
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, trabajo: id, desde: ahora() }))
    fs.closeSync(fd)
    return null
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    const d = leerJson(CANDADO)
    const reciente = (() => { try { return Date.now() - fs.statSync(CANDADO).mtimeMs < 10000 } catch { return false } })()
    if (d ? (d.pid !== process.pid && vivo(d.pid)) : reciente) return d || { pid: null }
    if (!reintentar) return d || { pid: null }
    fs.rmSync(CANDADO, { force: true })   // candado huérfano (su hub ya no existe)
    return tomarCandado(id, false)
  }
}
function soltarCandado() {
  const d = leerJson(CANDADO)
  if (d && d.pid === process.pid) fs.rmSync(CANDADO, { force: true })
}

function bombear() {
  if (actual || !cola.length) return
  const id = cola[0]
  const e = leerEstado(id)
  if (Date.now() >= e.vence) return agotar(id)
  const ocupado = tomarCandado(id)
  if (ocupado) {
    cambiar(id, { espera: `El motor lo ocupa otro hub${ocupado.pid ? ' (pid ' + ocupado.pid + ')' : ''}; se reintenta solo.` })
    clearTimeout(reintento)
    reintento = setTimeout(bombear, 2000)
    return
  }
  cola.shift()
  const libre = libreMb()
  if (libre < MIN_LIBRE_MB) {
    quitarReloj(id)
    soltarCandado()
    cambiar(id, { estado: 'error', terminado: ahora(), error: `Memoria insuficiente: ${libre} MB libres y el mínimo para lanzar Blender es ${MIN_LIBRE_MB} MB. Cierra aplicaciones y vuelve a lanzar.` })
    return setImmediate(bombear)
  }
  const dir = carpetaDe(id)
  const log = fs.openSync(path.join(dir, 'blender.log'), 'w')
  let hijo
  try {
    hijo = spawn(BLENDER, ['-b', '--factory-startup', '-noaudio', '--python-exit-code', '1', '--python', EJECUTOR, '--', path.join(dir, 'trabajo.json')],
      { stdio: ['ignore', log, log], windowsHide: true, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } })
  } finally { fs.closeSync(log) }
  actual = { id, hijo, motivo: null }
  guardarEstado({ ...e, estado: 'corriendo', iniciado: ahora(), pid: hijo.pid ?? null, memoria_libre_mb: libre, espera: undefined })
  let cerrado = false
  const fin = (codigo, fallo) => {
    if (cerrado) return
    cerrado = true
    if (!actual.motivo && Date.now() >= e.vence) agotar(id)
    quitarReloj(id)
    const motivo = actual.motivo
    actual = null
    soltarCandado()
    const res = leerJson(path.join(dir, 'resultado.json'))
    const base = { terminado: ahora(), codigo_salida: codigo }
    if (motivo === 'tiempo_agotado') { /* agotar() ya dejó el estado final */ }
    else if (motivo === 'cancelado') cambiar(id, { ...base, estado: 'cancelado', error: 'Cancelado a petición.' })
    else if (motivo === 'interrumpido') cambiar(id, { ...base, estado: 'interrumpido', error: 'El hub se cerró antes de acabar el trabajo.' })
    else if (fallo) cambiar(id, { ...base, estado: 'error', error: 'No se pudo lanzar Blender (' + fallo.message + '). Ruta: ' + BLENDER + ' (variable PROCA_BLENDER).' })
    else if (codigo === 0 && res?.ok) {
      try {
        if (res.salida?.archivo) fs.renameSync(path.join(dir, 'salida.pendiente'), path.join(dir, 'salida.stl'))
        cambiar(id, { ...base, estado: 'terminado' })
      } catch (err) {
        cambiar(id, { ...base, estado: 'error', error: 'No se pudo publicar la salida: ' + err.message })
      }
    }
    else cambiar(id, { ...base, estado: 'error', error: res?.error || `Blender terminó con código ${codigo} sin resultado; ver el registro.` })
    setImmediate(bombear)
  }
  hijo.on('error', (err) => fin(null, err))
  hijo.on('exit', (codigo) => fin(codigo, null))
}

// ---------- validación de la petición ----------
function validarParametros(definicion, dados = {}) {
  if (typeof dados !== 'object' || dados === null || Array.isArray(dados)) throw new ErrorProceso('«parametros» debe ser un objeto.')
  const ajenos = Object.keys(dados).filter((k) => !(k in definicion))
  if (ajenos.length) throw new ErrorProceso(`Parámetros desconocidos: ${ajenos.join(', ')}. Válidos: ${Object.keys(definicion).join(', ') || '(ninguno)'}.`)
  const limpio = {}
  for (const [nombre, d] of Object.entries(definicion)) {
    const v = nombre in dados ? dados[nombre] : d.defecto
    if (d.tipo === 'zonas') { limpio[nombre] = validarZonas(nombre, d, v); continue }
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new ErrorProceso(`${nombre} debe ser un número.`)
    if (d.tipo === 'entero' && !Number.isInteger(v)) throw new ErrorProceso(`${nombre} debe ser un entero.`)
    if (v < d.min || v > d.max) throw new ErrorProceso(`${nombre} debe estar entre ${d.min} y ${d.max}${d.unidad ? ' ' + d.unidad : ''}.`)
    if (d.valores && !d.valores.includes(v)) throw new ErrorProceso(`${nombre} debe ser uno de: ${d.valores.join(', ')}.`)
    limpio[nombre] = v
  }
  return limpio
}

/** Zonas de alivio con los rangos del servidor de R (zones()). El ejecutor repite este control. */
function validarZonas(nombre, d, v) {
  if (!Array.isArray(v) || v.length > d.max) throw new ErrorProceso(`${nombre} debe ser una lista de hasta ${d.max} zonas.`)
  const z = d.zona
  const num = (x, etiqueta, min, max) => {
    if (typeof x !== 'number' || !Number.isFinite(x) || x < min || x > max) throw new ErrorProceso(`${etiqueta} debe ser un número entre ${min} y ${max}.`)
    return x
  }
  const punto = (x, etiqueta) => {
    if (!Array.isArray(x) || x.length !== 3) throw new ErrorProceso(`${etiqueta} debe ser [x, y, z].`)
    return x.map((n) => num(n, etiqueta, -z.coordenada_max, z.coordenada_max))
  }
  return v.map((zona, i) => {
    const aqui = `${nombre}[${i}]`
    if (typeof zona !== 'object' || zona === null || Array.isArray(zona)) throw new ErrorProceso(`${aqui} debe ser un objeto.`)
    const ajenos = Object.keys(zona).filter((k) => !['center', 'radius', 'strength', 'normal'].includes(k))
    if (ajenos.length) throw new ErrorProceso(`${aqui} trae campos desconocidos: ${ajenos.join(', ')}.`)
    const normal = punto(zona.normal ?? z.normal.defecto, aqui + '.normal')
    if (Math.hypot(...normal) < 1e-8) throw new ErrorProceso(`${aqui}.normal no puede ser nula.`)
    return {
      center: punto(zona.center, aqui + '.center'), normal,
      radius: num(zona.radius ?? z.radius.defecto, aqui + '.radius', z.radius.min, z.radius.max),
      strength: num(zona.strength ?? z.strength.defecto, aqui + '.strength', z.strength.min, z.strength.max),
    }
  })
}

function validarEntrada(ruta, limites, etiqueta = '«entrada»') {
  if (typeof ruta !== 'string' || !path.isAbsolute(ruta)) throw new ErrorProceso(`${etiqueta} debe ser la ruta ABSOLUTA de un .stl.`)
  if (path.extname(ruta).toLowerCase() !== '.stl') throw new ErrorProceso(`${etiqueta} debe ser un archivo .stl.`)
  let real, info
  try { real = fs.realpathSync(ruta); info = fs.statSync(real) } catch { throw new ErrorProceso(`No existe el archivo de ${etiqueta}.`) }
  if (!info.isFile() || path.extname(real).toLowerCase() !== '.stl') throw new ErrorProceso(`${etiqueta} debe ser un archivo .stl.`)
  if (!info.size) throw new ErrorProceso(`El .stl de ${etiqueta} está vacío.`)
  if (info.size > limites.entrada_bytes_max) throw new ErrorProceso(`${etiqueta} pesa ${Math.round(info.size / 1048576)} MB; el tope es ${Math.round(limites.entrada_bytes_max / 1048576)} MB.`)
  return { ruta: real, bytes: info.size }
}

/** Mallas adicionales que un proceso declara en el catálogo (p. ej. el Original para «alivio»). */
function validarEntradasAdicionales(definicion = {}, dadas = {}, limites) {
  if (typeof dadas !== 'object' || dadas === null || Array.isArray(dadas)) throw new ErrorProceso('«entradas» debe ser un objeto { nombre: ruta }.')
  const ajenas = Object.keys(dadas).filter((k) => !(k in definicion))
  if (ajenas.length) throw new ErrorProceso(`Entradas desconocidas: ${ajenas.join(', ')}. Este proceso admite: ${Object.keys(definicion).join(', ') || '(ninguna)'}.`)
  const limpio = {}
  for (const [nombre, d] of Object.entries(definicion)) {
    if (!(nombre in dadas)) throw new ErrorProceso(`Falta «entradas.${nombre}»: ${d.descripcion}`)
    limpio[nombre] = validarEntrada(dadas[nombre], limites, `«entradas.${nombre}»`)
  }
  return limpio
}

// ---------- órdenes ----------
function listar() {
  const c = catalogo()
  return {
    motor: saludProceso(),
    limites: c.limites,
    procesos: Object.entries(c.procesos).map(([nombre, d]) => ({
      proceso: nombre, titulo: d.titulo, descripcion: d.descripcion, origen_r: d.origen_r, accion_r: d.accion_r,
      entrada: d.entrada, salida: d.salida, parametros: d.parametros, limite_s: d.limite_s,
      criterios: d.criterios.map(({ id, descripcion }) => ({ id, descripcion })),
    })),
    nota: c.nota,
  }
}

async function lanzar(a) {
  const inicio = Date.now()
  const c = catalogo()
  const d = c.procesos[a.proceso]
  if (!Object.hasOwn(c.procesos, a.proceso)) throw new ErrorProceso(`Proceso desconocido: ${a.proceso}. Válidos: ${Object.keys(c.procesos).join(', ')}.`)
  const parametros = validarParametros(d.parametros, a.parametros)
  const entrada = validarEntrada(a.entrada, c.limites)
  const entradas = validarEntradasAdicionales(d.entrada.adicionales, a.entradas, c.limites)
  const limite_s = a.limite_s ?? d.limite_s
  if (!Number.isInteger(limite_s) || limite_s < c.limites.limite_s_min || limite_s > c.limites.limite_s_max) {
    throw new ErrorProceso(`El límite debe ser un entero entre ${c.limites.limite_s_min} y ${c.limites.limite_s_max} segundos.`)
  }
  if (cola.length + preparando >= c.limites.cola_max) throw new ErrorProceso(`La cola está llena (${c.limites.cola_max} trabajos). Espera o cancela alguno.`)
  const vence = inicio + limite_s * 1000
  const signal = AbortSignal.timeout(Math.max(0, vence - Date.now()))
  preparando++
  try {
    entrada.sha256 = await sha256(entrada.ruta, signal)
    for (const x of Object.values(entradas)) x.sha256 = await sha256(x.ruta, signal)
    if (Date.now() >= vence) throw new ErrorProceso('Se agotó el plazo al leer las entradas.')
  } catch (err) {
    if (signal.aborted) throw new ErrorProceso('Se agotó el plazo al leer las entradas.')
    throw err
  } finally { preparando-- }
  const id = 'p-' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '-' + crypto.randomBytes(4).toString('hex')
  const dir = carpetaDe(id)
  fs.mkdirSync(dir, { recursive: true })
  const rutas = Object.fromEntries(Object.entries(entradas).map(([k, x]) => [k, { ruta: x.ruta }]))
  escribirJson(path.join(dir, 'trabajo.json'), { id, proceso: a.proceso, parametros, entrada: { ruta: entrada.ruta }, entradas: rutas, dir, motor_r: MOTOR_R })
  const e = { id, proceso: a.proceso, parametros, entrada, entradas, limite_s, estado: 'en_cola', creado: new Date(inicio).toISOString(), vence, hub_pid: process.pid }
  guardarEstado(e)
  cola.push(id)
  relojes.set(id, setTimeout(() => agotar(id), Math.max(0, vence - Date.now())))
  bombear()
  return { ...resumen(leerEstado(id)), carpeta: dir, siguiente: 'proceso_estado con «esperar_s» y luego proceso_resultado.' }
}

async function estado(a) {
  if (!a.trabajo) {
    let ids = []
    try { ids = fs.readdirSync(TRABAJOS).filter((n) => ID.test(n)).sort().reverse().slice(0, 20) } catch { /* aún no hay trabajos */ }
    return { motor: saludProceso(), trabajos: ids.map((id) => { try { return resumen(leerEstado(id)) } catch { return { trabajo: id, estado: 'ilegible' } } }) }
  }
  const hasta = Date.now() + Math.min(120, Math.max(0, a.esperar_s ?? 0)) * 1000
  let e = leerEstado(a.trabajo)
  while (!FINALES.has(e.estado) && Date.now() < hasta) {
    await new Promise((r) => setTimeout(r, 250))
    e = leerEstado(a.trabajo)
  }
  return resumen(e)
}

function colaDelRegistro(dir, lineas) {
  if (lineas <= 0) return []
  let t
  try { t = fs.readFileSync(path.join(dir, 'blender.log'), 'utf8') } catch { return [] }
  return t.split(/\r?\n/).filter(Boolean).slice(-lineas)
}

async function resultado(a) {
  const e = leerEstado(a.trabajo)
  const dir = carpetaDe(e.id)
  if (!FINALES.has(e.estado)) return { ...resumen(e), aviso: 'El trabajo no ha terminado: usa proceso_estado con «esperar_s».' }
  const adicionales = Object.entries(e.entradas || {})
  const out = { ...resumen(e), entrada: e.entrada, ...(adicionales.length ? { entradas: e.entradas } : {}), carpeta: dir }
  const res = leerJson(path.join(dir, 'resultado.json'))
  if (e.estado === 'terminado' && res?.ok) {
    out.metricas = { entrada: res.entrada, ...(adicionales.length ? { entradas: res.entradas } : {}), salida: res.salida, desviacion_mm: res.desviacion, motor_r: res.motor_r }
    out.validacion = res.validacion
    out.avisos = res.avisos
    out.motor = res.motor
    out.salidas = []
    if (res.salida?.archivo) {
      const ruta = path.join(dir, res.salida.archivo)
      out.salidas.push({ ruta, bytes: fs.statSync(ruta).size, sha256: await sha256(ruta), capa_r_sugerida: res.salida.capaRSugerida })
    }
    out.entrada_intacta = (await sha256(e.entrada.ruta).catch(() => null)) === e.entrada.sha256
    for (const [, x] of adicionales) out.entrada_intacta = out.entrada_intacta && (await sha256(x.ruta).catch(() => null)) === x.sha256
  }
  out.registro = colaDelRegistro(dir, Math.min(200, Math.max(0, a.registro_lineas ?? 25)))
  return out
}

function cancelar(a) {
  const e = leerEstado(a.trabajo)
  if (FINALES.has(e.estado)) return { ...resumen(e), aviso: 'El trabajo ya había terminado; no hay nada que cancelar.' }
  if (e.hub_pid !== process.pid) throw new ErrorProceso(`Este trabajo lo corre otro hub (pid ${e.hub_pid}); cancélalo desde esa sesión.`)
  const i = cola.indexOf(e.id)
  if (i >= 0) {
    cola.splice(i, 1)
    quitarReloj(e.id)
    return resumen(cambiar(e.id, { estado: 'cancelado', terminado: ahora(), error: 'Cancelado antes de empezar.' }))
  }
  if (actual?.id === e.id) { quitarReloj(e.id); actual.motivo = 'cancelado'; actual.hijo.kill() }
  return { ...resumen(leerEstado(e.id)), aviso: 'Cancelación pedida: Blender se detiene y el trabajo queda «cancelado» sin salida.' }
}

/** Entrega a R como PROPUESTA. R hoy no tiene puerta para que un agente le entregue una malla (importar es sólo del
 *  humano), así que la propuesta es: un paquete en la carpeta del trabajo + una versión ia:* en R que la nombra. */
async function proponerAR(a) {
  const r = await resultado({ trabajo: a.trabajo, registro_lineas: 0 })
  if (r.estado !== 'terminado') throw new ErrorProceso(`Sólo se propone un trabajo terminado (este está «${r.estado}»).`)
  if (!r.salidas?.length) throw new ErrorProceso(`«${r.proceso}» no produce malla: no hay nada que proponer a R.`)
  if (!r.validacion?.ok) throw new ErrorProceso('El resultado no pasó sus criterios (' + r.validacion.criterios.filter((c) => !c.ok).map((c) => c.id).join(', ') + '); no se propone a R.')
  if (!r.entrada_intacta) throw new ErrorProceso('La entrada cambió desde que se lanzó el trabajo; vuelve a correr el proceso.')
  const nombre = ('ia:' + (a.nombre || `proceso-${r.proceso}-${r.trabajo}`)).slice(0, 100)
  const paquete = {
    propuesta: nombre, trabajo: r.trabajo, proceso: r.proceso, parametros: r.parametros, creado: ahora(),
    entrada: r.entrada, ...(r.entradas ? { entradas: r.entradas } : {}), salida: r.salidas[0], metricas: r.metricas, validacion: r.validacion,
    como_aplicar: `Lo aplica el humano en PROCA R: importar ${r.salidas[0].ruta} (capa sugerida: ${r.salidas[0].capa_r_sugerida}). R valida la malla al importarla. El agente no importa, no finaliza ni exporta.`,
  }
  escribirJson(path.join(r.carpeta, 'propuesta.json'), paquete)
  const out = { propuesta: nombre, paquete: path.join(r.carpeta, 'propuesta.json'), salida: paquete.salida, como_aplicar: paquete.como_aplicar }
  const salud = await saludR()
  if (!salud.ok) return { ...out, r: { registrada: false, ...salud, aviso: 'El paquete quedó listo; con R abierto, repite para dejar la versión ia:* que lo nombra.' } }
  try {
    const st = JSON.parse((await llamarR('r_state_get', { fields: [] })).content?.[0]?.text || '{}')
    if (!st.caseId) return { ...out, r: { registrada: false, aviso: 'R no tiene un caso abierto; el paquete quedó listo.' } }
    const res = await llamarR('r_versions_save', { caseId: st.caseId, baseRevision: st.revision, name: nombre })
    return { ...out, r: { registrada: !res.isError, respuesta: res.content?.[0]?.text?.slice(0, 600) } }
  } catch (e) {
    return { ...out, r: { registrada: false, error: e.message } }
  }
}

export function saludProceso() {
  const faltan = []
  if (!fs.existsSync(BLENDER)) faltan.push('No se encontró Blender en ' + BLENDER + ' (instala Blender 5.2 o define PROCA_BLENDER).')
  if (!fs.existsSync(path.join(MOTOR_R, 'worker.py'))) faltan.push('No se encontró el motor Blender de R en ' + MOTOR_R + ' (define PROCA_R_MOTOR_BLENDER).')
  let procesos = []
  try { procesos = Object.keys(catalogo().procesos) } catch (e) { faltan.push(e.message) }
  return {
    ok: !faltan.length, ...(faltan.length ? { codigo: 'service_unavailable', error: faltan.join(' ') } : {}),
    procesos, corriendo: actual?.id ?? null, en_cola: cola.length, memoria_libre_mb: libreMb(), minimo_libre_mb: MIN_LIBRE_MB, carpeta: DIR,
  }
}

/** Al cerrar el hub no queda ningún Blender huérfano. */
export function cerrarProcesos() {
  clearTimeout(reintento)
  for (const id of relojes.keys()) quitarReloj(id)
  for (const id of cola.splice(0)) { try { cambiar(id, { estado: 'interrumpido', terminado: ahora(), error: 'El hub se cerró antes de empezar el trabajo.' }) } catch { /* sin estado */ } }
  if (actual) {
    const { id, hijo } = actual
    actual.motivo = 'interrumpido'
    try { hijo.kill() } catch { /* ya muerto */ }
    try { cambiar(id, { estado: 'interrumpido', terminado: ahora(), error: 'El hub se cerró antes de acabar el trabajo.' }) } catch { /* sin estado */ }
    soltarCandado()
  }
}

const obj = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const trabajo = { type: 'string', pattern: '^p-[0-9]{8}-[a-f0-9]{8}$', description: 'Identificador que devolvió proceso_lanzar.' }

export const HERRAMIENTAS = [
  {
    name: 'proceso_listar',
    description: 'Catálogo de procesos de geometría que Blender corre para PROCA R sin interfaz (juego cerrado): nombre, parámetros con rangos, entrada, salida y criterios; más la salud del motor. Empieza aquí.',
    inputSchema: obj(),
    run: () => listar(),
  },
  {
    name: 'proceso_lanzar',
    description: 'Encola un proceso sobre un .stl (ruta absoluta; en el marco de R, mm). Corre un Blender a la vez, sin ventana, con tiempo límite. La entrada no se modifica; la salida queda en la carpeta del trabajo. Devuelve el identificador: sigue con proceso_estado y proceso_resultado. No uses mallas de pacientes sin orden de la persona responsable.',
    inputSchema: obj({
      proceso: { type: 'string', description: 'Nombre del catálogo (proceso_listar).' },
      entrada: { type: 'string', description: 'Ruta ABSOLUTA del .stl de entrada.' },
      entradas: { type: 'object', description: 'Mallas adicionales que pide el proceso, como { nombre: ruta ABSOLUTA de un .stl } (p. ej. «alivio» pide { original }). Ver «entrada.adicionales» en proceso_listar.' },
      parametros: { type: 'object', description: 'Parámetros del proceso (nombres y rangos de R; por defecto los del catálogo).' },
      limite_s: { type: 'integer', minimum: catalogo().limites.limite_s_min, maximum: catalogo().limites.limite_s_max, description: 'Tiempo total desde la solicitud, incluida la cola (por defecto el del proceso).' },
    }, ['proceso', 'entrada']),
    run: (a) => lanzar(a),
  },
  {
    name: 'proceso_estado',
    description: 'Estado de un trabajo (en_cola, corriendo con progreso, terminado, error, cancelado, tiempo_agotado, interrumpido). Con «esperar_s» espera hasta ese tiempo a que termine. Sin «trabajo» lista los últimos 20 y la salud del motor.',
    inputSchema: obj({ trabajo, esperar_s: { type: 'integer', minimum: 0, maximum: 120 } }),
    run: (a) => estado(a),
  },
  {
    name: 'proceso_resultado',
    description: 'Resultado de un trabajo terminado: archivos de salida (ruta, bytes, sha256), métricas medidas de entrada y salida, desviación en mm, criterios evaluados y la cola del registro de Blender.',
    inputSchema: obj({ trabajo, registro_lineas: { type: 'integer', minimum: 0, maximum: 200 } }, ['trabajo']),
    run: (a) => resultado(a),
  },
  {
    name: 'proceso_cancelar',
    description: 'Cancela un trabajo en cola o corriendo (detiene Blender). No queda salida. No borra nada.',
    inputSchema: obj({ trabajo }, ['trabajo']),
    run: (a) => cancelar(a),
  },
  {
    name: 'proceso_proponer_a_r',
    description: 'Entrega a PROCA R el resultado de un trabajo terminado y válido como PROPUESTA: deja propuesta.json junto a la malla y, con R abierto en modo «proponer», guarda una versión ia:* que la nombra (el diseño activo no cambia; en «observar» R lo rechaza). Importar la malla en R lo hace el humano; R la valida al importarla.',
    inputSchema: obj({ trabajo, nombre: { type: 'string', minLength: 1, maxLength: 90, description: 'Nombre de la propuesta (se guarda como ia:<nombre>).' } }, ['trabajo']),
    run: (a) => proponerAR(a),
  },
]

export const porNombre = new Map(HERRAMIENTAS.map((h) => [h.name, h]))
