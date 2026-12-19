// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Namespace trazo_* — Blender como superficie de diseño de R, con el LLM conectado.
 *  El add-on (blender-trazo/proca_trazo.py) abre un puente TCP en 127.0.0.1 (puente.json: puerto + token).
 *  Aquí cada herramienta es UNA orden del juego cerrado del puente; no hay «ejecutar código».
 *  R sigue siendo el motor y el validador: el agente solo PROPONE (r_design_set, versión ia:*). */
import net from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import { llamarR } from './r.mjs'

const DIR = process.env.PROCA_TRAZO_DIR || path.join(process.env.LOCALAPPDATA || process.env.HOME || '.', 'PROCA', 'Trazo')
const ARRANQUE =
  'Abre Blender con el add-on: proca-mcp/blender-trazo/Abrir-Trazo.cmd (conecta solo) o, en Blender, ' +
  'barra N > PROCA R > «Conectar con el LLM». Luego reintenta.'

export class PuenteNoDisponible extends Error {}

function leerPuente() {
  try {
    return JSON.parse(fs.readFileSync(path.join(DIR, 'puente.json'), 'utf8'))
  } catch {
    throw new PuenteNoDisponible('Blender no está conectado (no existe puente.json).')
  }
}

/** Una orden = una conexión corta: manda la línea, espera la respuesta, cierra. */
export function ordenBlender(cmd, args = {}, ms = 120000) {
  const cfg = leerPuente()
  return new Promise((resolve, reject) => {
    const s = net.createConnection({ host: '127.0.0.1', port: cfg.port })
    let buf = ''
    let t
    const fin = (fn, v) => { clearTimeout(t); s.destroy(); fn(v) }
    t = setTimeout(() => fin(reject, new Error(`Blender no respondió a «${cmd}» en ${ms} ms.`)), ms)
    s.setEncoding('utf8')
    s.on('connect', () => s.write(JSON.stringify({ id: cmd, token: cfg.token, cmd, args }) + '\n'))
    s.on('data', (d) => {
      buf += d
      const i = buf.indexOf('\n')
      if (i < 0) return
      let m
      try { m = JSON.parse(buf.slice(0, i)) } catch { return fin(reject, new Error('Respuesta ilegible de Blender.')) }
      m.ok ? fin(resolve, m.resultado) : fin(reject, new Error(m.error || 'Error de Blender.'))
    })
    s.on('error', () => fin(reject, new PuenteNoDisponible('Blender no responde en el puerto del puente (¿se cerró?).')))
    s.on('close', () => { if (buf.indexOf('\n') < 0) fin(reject, new PuenteNoDisponible('Blender cerró la conexión.')) })
  })
}

export async function saludTrazo() {
  try {
    const e = await ordenBlender('estado', {}, 8000)
    return { ok: true, blender: e.blender, modelo: e.modelo?.nombre ?? null, trazos: e.trazos.length }
  } catch (e) {
    return { ok: false, codigo: 'service_unavailable', error: e.message, como_arrancar: ARRANQUE }
  }
}

const punto = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }
const puntos = (min) => ({ type: 'array', items: punto, minItems: min, maxItems: 5000, description: 'Puntos [x,y,z] en mm, marco de R (= marco del modelo cargado en Blender).' })
const TIPOS = ['placa', 'gancho', 'descanso', 'conector', 'barra', 'curva', 'terminacion']
const obj = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false })

export const HERRAMIENTAS = [
  {
    name: 'trazo_estado',
    description: 'Estado de Blender: modelo cargado (caja, dimensiones, centro en mm), trazos existentes y tipos válidos. Empieza aquí.',
    inputSchema: obj(),
    run: () => ordenBlender('estado'),
  },
  {
    name: 'trazo_cargar_modelo',
    description: 'Carga la capa Trabajo/Original del caso abierto en R o un STL local en el marco de R. Con un archivo puedes indicar el id de caso. Conserva los trazos al cambiar de capa del mismo caso y pide guardarlos antes de cambiar de modelo.',
    inputSchema: obj({
      ruta: { type: 'string', description: 'Ruta absoluta a un .stl (opcional).' },
      caso: { type: 'string', description: 'Id de caso de R (opcional; por defecto el caso abierto).' },
      capa: { type: 'string', enum: ['original', 'alivio', 'bloqueo', 'estructura'], description: 'Capa de R (por defecto alivio si existe, si no original).' },
    }),
    run: (a) => ordenBlender('cargar_modelo', a),
  },
  {
    name: 'trazo_vista',
    description: 'Imagen del modelo con los trazos desde una cámara ortográfica (superior/inferior/frontal/posterior/derecha/izquierda/iso). Devuelve la orientación de la imagen en el marco de R y los mm por píxel: úsala para mirar antes y después de dibujar.',
    inputSchema: obj({
      vista: { type: 'string', enum: ['superior', 'inferior', 'frontal', 'posterior', 'derecha', 'izquierda', 'iso'] },
      ancho: { type: 'integer', minimum: 200, maximum: 1600 },
      alto: { type: 'integer', minimum: 200, maximum: 1600 },
    }),
    run: async (a) => {
      const { png_base64, ...meta } = await ordenBlender('captura', a)
      return { __imagen: png_base64, meta }
    },
  },
  {
    name: 'trazo_sondear',
    description: 'Mide el modelo: «puntos» → punto más cercano de la superficie, su normal y la distancia; «rayos» [{origen,direccion}] → primer impacto. Úsalo para ubicar los puntos de un trazo sobre la superficie (hasta 200 por llamada).',
    inputSchema: obj({
      puntos: { ...puntos(1), maxItems: 200 },
      rayos: { type: 'array', maxItems: 200, items: obj({ origen: punto, direccion: punto }, ['origen', 'direccion']) },
    }),
    run: (a) => ordenBlender('sondear', a),
  },
  {
    name: 'trazo_crear',
    description: 'Dibuja un trazo sobre el modelo. Los puntos se remuestrean, suavizan y PEGAN a la superficie (R exige que la estructura siga la superficie). Tipos: placa (cerrada, ≥3 puntos), gancho, descanso, conector, barra, curva, terminacion (línea de terminación; va a finishLines). «medidas» usa los nombres de R (thickness, radius, profile, width, height; vectores por punto solo con ajustar:false). El id (trazo-…) permite reemplazar un trazo propio; sin id se numera solo. Avisa si algún punto estaba a >2 mm del modelo.',
    inputSchema: obj({
      tipo: { type: 'string', enum: TIPOS },
      puntos: puntos(2),
      id: { type: 'string', pattern: '^trazo-[a-z0-9-]{1,40}$' },
      cerrado: { type: 'boolean' },
      diente: { type: 'string', pattern: '^[1-4][1-8]$', description: 'FDI; nota, no entra al diseño de R.' },
      medidas: { type: 'object' },
      ajustar: { type: 'boolean', description: 'false = conserva tus puntos sin remuestrear ni pegar.' },
      separacion: { type: 'number', minimum: 0.1, maximum: 5 },
      suavizado: { type: 'integer', minimum: 0, maximum: 10 },
    }, ['tipo', 'puntos']),
    run: (a) => ordenBlender('crear_trazo', a),
  },
  {
    name: 'trazo_listar',
    description: 'Trazos que hay ahora en Blender (id, tipo, puntos, largo, medidas).',
    inputSchema: obj(),
    run: () => ordenBlender('listar'),
  },
  {
    name: 'trazo_borrar',
    description: 'Borra un trazo por id, o todos con «todos»:true. Solo afecta a Blender, no a R.',
    inputSchema: obj({ id: { type: 'string' }, todos: { type: 'boolean' } }),
    run: (a) => ordenBlender('borrar', a),
  },
  {
    name: 'trazo_documento',
    description: 'Los trazos en el formato de R (components + finishLines, mm), tal como se entregarían. Solo lectura.',
    inputSchema: obj(),
    run: () => ordenBlender('documento'),
  },
  {
    name: 'trazo_proponer_a_r',
    description: 'Propone a PROCA R lo dibujado: toma el diseño del caso, reemplaza solo los trazo-* por los de Blender y lo entrega a r_design_set. En modo «proponer» R guarda una versión ia:* SIN cambiar el diseño activo; en «observar» lo rechaza. R valida (si rechaza, devuelve su mensaje: corrige el trazo y repite). Aplicarlo al diseño activo lo hace el humano (botón «Enviar a PROCA R» o restaurar la versión).',
    inputSchema: obj({ nombre: { type: 'string', minLength: 1, maxLength: 90, description: 'Nombre de la propuesta (se guarda como ia:<nombre>).' } }),
    run: async (a) => {
      const b = await ordenBlender('borrador_r')
      const res = await llamarR('r_design_set', {
        caseId: b.caseId, baseRevision: b.baseRevision, draft: b.draft,
        proposalName: a.nombre || 'trazo-blender',
      })
      return { __crudo: res, trazos_propuestos: b.trazos }
    },
  },
]

export const porNombre = new Map(HERRAMIENTAS.map((h) => [h.name, h]))
