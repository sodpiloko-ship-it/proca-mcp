// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** articulador_* — Articulador 2 de PROCA D sobre dos mallas montadas: sale SOLO la unión del
 *  articulador a los modelos. Flujo obligado: proponer → (el humano confirma o corrige la línea
 *  media) → generar → estado. `generar` exige `confirmado: true`: nada se genera sobre una línea
 *  media que nadie miró (2026-11-30: la automática quedó un diente corrida).
 *
 *  El motor es el bundle `harness/dist/articulador.mjs` del editor; corre en un proceso hijo (la
 *  geometría pesa varios GB y el hub no debe morir con ella) y un trabajo a la vez (equipo de 16 GB).
 *  La página local (`articulador_pagina`) usa este mismo módulo. */
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'

const RAIZ = process.env.PROCA_ROOT || fileURLToPath(new URL('../..', import.meta.url))
const CANDIDATOS = [
  process.env.PROCA_ARTICULADOR_BUNDLE,
  path.join(RAIZ, 'editor/harness/dist/articulador.mjs'),
  path.join(RAIZ, 'editor-wt-articulador/harness/dist/articulador.mjs'),
].filter(Boolean)

export function rutaBundle() {
  const ruta = CANDIDATOS.find((c) => existsSync(c))
  if (!ruta) throw new Error(`No encuentro el motor del articulador. Compílalo con: node harness/articulador/build.mjs (en el editor). Busqué: ${CANDIDATOS.join(' · ')}`)
  return ruta
}

/** Corre `proponer` o `generar` en un hijo. Progreso por stderr (líneas JSON), resultado por stdout. */
export function correr(cmd, entrada, onProgreso = () => {}) {
  const bundle = rutaBundle()
  const dir = mkdtempSync(path.join(tmpdir(), 'proca-articulador-'))
  const archivo = path.join(dir, 'entrada.json')
  writeFileSync(archivo, JSON.stringify(entrada))
  return new Promise((resolve, reject) => {
    const hijo = spawn(process.execPath, ['--max-old-space-size=6144', bundle, cmd, archivo], { cwd: path.dirname(bundle), windowsHide: true })
    let out = '', err = ''
    hijo.stdout.on('data', (d) => { out += d })
    hijo.stderr.on('data', (d) => {
      err += d
      const lineas = err.split('\n'); err = lineas.pop()
      for (const l of lineas) { try { const p = JSON.parse(l); if (typeof p.pct === 'number') onProgreso(p) } catch { /* diagnóstico suelto */ } }
    })
    hijo.on('error', reject)
    hijo.on('close', (code) => {
      const ultima = out.trim().split('\n').pop() || ''
      try {
        const r = JSON.parse(ultima)
        if (r.ok) resolve(r.result); else reject(new Error(r.error))
      } catch {
        reject(new Error(`El motor terminó con código ${code} sin resultado. ${err.slice(-400)}`))
      }
    })
    correr.ultimoHijo = hijo
  })
}

const absoluta = (p, campo) => {
  if (typeof p !== 'string' || !p.trim()) throw new Error(`Falta «${campo}»: ruta absoluta a un .stl.`)
  const r = path.resolve(p)
  if (!existsSync(r)) throw new Error(`No existe ${campo}: ${r}`)
  if (!/\.stl$/i.test(r)) throw new Error(`${campo} debe ser .stl: ${r}`)
  return r
}
/** Carpeta de salida. Nunca sobrescribe: si ya existe con archivos, crea otra con fecha y hora. */
export function salidaPor(args, inferior) {
  const base = args.salida ? path.resolve(args.salida)
    : path.join(path.dirname(inferior), `articulador-${args.nombre || path.basename(inferior, path.extname(inferior))}`)
  if (!existsSync(base) || readdirSync(base).every((f) => /propuesta-[a-z]+\.png$/.test(f))) return base
  const sello = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-')
  return `${base}-${sello}`
}

// ---- Trabajos (uno a la vez) -------------------------------------------------------------
const trabajos = new Map()
let enCurso = null
let siguienteId = 1

export function lanzarGenerar(args) {
  if (enCurso) throw new Error(`Ya hay un articulador generándose (${enCurso}). Espera a que termine: un trabajo a la vez.`)
  const superior = absoluta(args.superior, 'superior'), inferior = absoluta(args.inferior, 'inferior')
  const lm = args.lineaMedia
  const ok3 = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
  if (!lm || !ok3(lm.anterior) || !ok3(lm.posterior)) throw new Error('Falta lineaMedia {anterior:[x,y,z], posterior:[x,y,z]}: tómala de articulador_proponer, ya confirmada.')
  if (args.confirmado !== true) throw new Error('La línea media no está confirmada. Muestra la imagen de articulador_proponer al humano y pasa confirmado:true sólo cuando la apruebe.')
  const id = `art-${siguienteId++}`
  const entrada = {
    superior, inferior, salida: salidaPor(args, inferior), nombre: args.nombre, lineaMedia: lm,
    ...(args.vertical ? { vertical: args.vertical } : {}),
    ...(Number.isFinite(args.alturaOclusalMm) ? { alturaOclusalMm: args.alturaOclusalMm } : {}),
    travesano: !!args.travesano,
  }
  const t = { id, estado: 'corriendo', pct: 0, etapa: 'arrancando', inicio: Date.now(), entrada, resultado: null, error: null }
  trabajos.set(id, t); enCurso = id
  correr('generar', entrada, (p) => { t.pct = p.pct; t.etapa = p.label })
    .then((r) => { t.estado = 'listo'; t.pct = 100; t.resultado = r })
    .catch((e) => { t.estado = 'error'; t.error = e.message })
    .finally(() => { enCurso = null; t.fin = Date.now() })
  return t
}

export function estadoTrabajo(id) {
  const t = id ? trabajos.get(id) : [...trabajos.values()].pop()
  if (!t) throw new Error(id ? `No conozco el trabajo ${id}.` : 'No hay trabajos todavía.')
  const seg = Math.round(((t.fin || Date.now()) - t.inicio) / 1000)
  return { id: t.id, estado: t.estado, pct: t.pct, etapa: t.etapa, segundos: seg, ...(t.resultado ? { resultado: t.resultado } : {}), ...(t.error ? { error: t.error } : {}) }
}

export function cerrarArticulador() { try { correr.ultimoHijo?.kill() } catch { /* ya cerró */ } }

const PUNTO = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }
const COMUNES = {
  superior: { type: 'string', description: 'Ruta absoluta al STL superior (cerrado, montado en mordida con el inferior).' },
  inferior: { type: 'string', description: 'Ruta absoluta al STL inferior.' },
  salida: { type: 'string', description: 'Carpeta de salida. Por omisión, articulador-<nombre> junto al inferior.' },
  nombre: { type: 'string', description: 'Prefijo de los archivos (p. ej. el nombre del caso).' },
}

export const HERRAMIENTAS = [
  {
    name: 'articulador_proponer',
    description: 'PASO 1. Mide la vertical (bases), la altura oclusal y PROPONE la línea media sobre el contacto incisal inferior más cercano al eje de simetría. ' +
      'Devuelve las imágenes (acercamiento de incisivos con regla en mm, inferior y superior completas, lados del PACIENTE rotulados) y los contactos ' +
      'incisales detectados en mm (positivo = hacia la izquierda del paciente). NO genera nada. Muestra la imagen al humano: si pide moverla ' +
      '(«un diente a la izquierda»), vuelve a llamar con desplazarMm = el mm del siguiente contacto en esa dirección, o con anterior/posterior explícitos.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['superior', 'inferior'],
      properties: {
        ...COMUNES,
        anterior: { ...PUNTO, description: 'Punto anterior de la línea media ya indicado (coordenadas de las mallas).' },
        posterior: { ...PUNTO, description: 'Punto posterior de la línea media ya indicado.' },
        desplazarMm: { type: 'number', description: 'Mueve el punto anterior a lo largo de la arcada; positivo = izquierda del paciente.' },
      },
    },
    async run(args) {
      const superior = absoluta(args.superior, 'superior'), inferior = absoluta(args.inferior, 'inferior')
      const salida = salidaPor(args, inferior)
      const r = await correr('proponer', { superior, inferior, salida, nombre: args.nombre,
        ...(args.anterior ? { anterior: args.anterior } : {}), ...(args.posterior ? { posterior: args.posterior } : {}),
        ...(Number.isFinite(args.desplazarMm) ? { desplazarMm: args.desplazarMm } : {}) })
      const imgs = r.imagenes.filter((f) => /incisivos|inferior/.test(f)).slice(0, 2)
      return { __crudo: { content: imgs.map((f) => ({ type: 'image', data: readFileSync(f).toString('base64'), mimeType: 'image/png' })), isError: false },
        ...r, salida, siguiente: 'Confirma con el humano. Luego articulador_generar con esta lineaMedia, esta salida, vertical, alturaOclusalMm y confirmado:true. Para corregir, vuelve a proponer pasando también esta salida.' }
    },
  },
  {
    name: 'articulador_generar',
    description: 'PASO 2. Genera las dos piezas (modelos + articulador 2) con la línea media CONFIRMADA por el humano. Corre en segundo plano (3–6 min): ' +
      'devuelve un id; consulta con articulador_estado. Todas las compuertas del motor: cuerpo único cerrado, captura en 162 direcciones, ' +
      '225 posiciones de apertura/lateralidad, topes. Escribe <nombre>_Superior_articulador.stl, <nombre>_Inferior_articulador.stl, reporte y vista.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['superior', 'inferior', 'lineaMedia', 'confirmado'],
      properties: {
        ...COMUNES,
        lineaMedia: { type: 'object', required: ['anterior', 'posterior'], properties: { anterior: PUNTO, posterior: PUNTO }, description: 'La de articulador_proponer, aprobada.' },
        confirmado: { type: 'boolean', description: 'true sólo si el humano aprobó la línea media en la imagen.' },
        vertical: { ...PUNTO, description: 'Opcional: la vertical de la propuesta.' },
        alturaOclusalMm: { type: 'number', description: 'Opcional: la altura oclusal de la propuesta.' },
        travesano: { type: 'boolean', description: 'Travesaño entre topes (opcional, por omisión no).' },
      },
    },
    async run(args) {
      const t = lanzarGenerar(args)
      return { id: t.id, estado: t.estado, salida: t.entrada.salida, siguiente: `articulador_estado {"id":"${t.id}"} cada minuto o dos.` }
    },
  },
  {
    name: 'articulador_estado',
    description: 'Estado de un trabajo de articulador_generar: porcentaje, etapa y, al terminar, rutas de los STL, resumen de compuertas y advertencias.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { id: { type: 'string' } } },
    async run(args) {
      const e = estadoTrabajo(args.id)
      if (e.estado === 'listo' && e.resultado?.imagenes?.[0] && existsSync(e.resultado.imagenes[0])) {
        return { __crudo: { content: [{ type: 'image', data: readFileSync(e.resultado.imagenes[0]).toString('base64'), mimeType: 'image/png' }], isError: false }, ...e }
      }
      return e
    },
  },
  {
    name: 'articulador_pagina',
    description: 'Abre la página local del articulador (visor 3D): arrastras las dos mallas, ves la línea media propuesta, la ajustas con clic o por contacto, y generas. Devuelve la URL (sólo 127.0.0.1).',
    inputSchema: { type: 'object', additionalProperties: false, properties: { puerto: { type: 'number' } } },
    async run(args) {
      const { iniciarPagina } = await import('../articulador/pagina.mjs')
      return iniciarPagina(args.puerto)
    },
  },
]

export const porNombre = new Map(HERRAMIENTAS.map((h) => [h.name, h]))
export function saludArticulador() {
  try { return { ok: true, motor: rutaBundle(), enCurso } } catch (e) { return { ok: false, error: e.message } }
}
