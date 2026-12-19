// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Namespace guarda_*: guarda oclusal superior tipo Michigan. Mismo patrón que el articulador y corona: el SISTEMA propone
// (contorno, mesa oclusal, rampas, apertura en la bisagra) y lo verifica con el motor del articulador (contactos en céntrica,
// guía y desoclusión en excursiones, espesor, sólido cerrado) → el HUMANO valida (página, o confirmado:true con la huella que
// vio) → guarda_generar. Opcional: detalle con Trazo (Blender) para dibujar el contorno a mano. El caso vive en el servidor
// local (guarda/servidor.mjs, :8856); la página es la presentación.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ordenBlender, PuenteNoDisponible } from './trazo.mjs'

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const servicio = path.join(raiz, 'guarda', 'servidor.mjs')
const puerto = Number(process.env.PROCA_GUARDA_PORT || 8856)
const base = `http://127.0.0.1:${puerto}`
let arrancando

async function listo() {
  try { const r = await fetch(base + '/api/health', { signal: AbortSignal.timeout(1000) }); return (await r.json()).service === 'proca-guarda' } catch { return false }
}
async function arrancar() {
  if (await listo()) return
  if (!arrancando) arrancando = (async () => {
    const hijo = spawn(process.execPath, [servicio, String(puerto)], { detached: true, stdio: 'ignore', windowsHide: true })
    let error = null
    hijo.on('error', (e) => { error = e })
    hijo.unref()
    for (let i = 0; i < 80; i++) { if (error) throw error; if (await listo()) return; await delay(150) }
    throw new Error('PROCA Guarda no pudo escuchar en ' + base + '. Comprueba el puerto.')
  })().finally(() => { arrancando = null })
  return arrancando
}
async function pedir(ruta, cuerpo, ms = 180000) {
  await arrancar()
  const r = await fetch(base + ruta, cuerpo ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo), signal: AbortSignal.timeout(ms) } : { signal: AbortSignal.timeout(ms) })
  const j = await r.json()
  if (!r.ok) throw new Error(j.error || 'Error de PROCA Guarda.')
  return j
}
async function imagen(q) {
  const r = await fetch(`${base}/api/vista?${new URLSearchParams(q)}`, { signal: AbortSignal.timeout(60000) })
  if (!r.ok) throw new Error((await r.json()).error || 'No se pudo dibujar la vista.')
  return { type: 'image', data: Buffer.from(await r.arrayBuffer()).toString('base64'), mimeType: 'image/png' }
}
async function conImagenes(datos, vistas = [{ tipo: 'contactos' }, { tipo: 'lado', lado: 'derecha' }, { tipo: 'frontal' }]) {
  const content = []
  for (const q of vistas) content.push(await imagen(q))
  return { __crudo: { content, isError: false }, ...datos }
}
const sinOk = ({ ok, ...r }) => r
export function saludGuarda() { return { disponible: existsSync(servicio), pagina: base, control: 'guarda_pagina' } }

const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const LEE = ' Imágenes: (1) la guarda vista desde la arcada inferior (DER a la izquierda de la imagen, anterior arriba) con los contactos de la inferior en céntrica (rojo < 0.1 mm, ámbar < 0.3 mm), rampas en violeta y el FDI de cada punta; (2) lado derecho en céntrica; (3) frontal. Regla de 5 mm en todas.'
const OPC = obj({
  espesor_min: { type: 'number', minimum: 1, maximum: 4, description: 'Espesor mínimo en la mesa oclusal (mm). 1.5 por omisión.' },
  cobertura: { type: 'number', minimum: 2, maximum: 9, description: 'Hasta dónde cubre la superior por encima del plano oclusal (mm).' },
  alivio: { type: 'number', minimum: 0, maximum: 0.5, description: 'Separación del intaglio con los dientes (mm).' },
  pared: { type: 'number', minimum: 0.5, maximum: 4, description: 'Cuánto sale el contorno más allá de los dientes (mm).' },
  borde: { type: 'number', minimum: 0.9, maximum: 3, description: 'Espesor del flanco fuera de la mesa (mm).' },
  angulo_canino: { type: 'number', minimum: 0, maximum: 70, description: 'Ángulo de las rampas caninas (°). 0 = sin rampa canina.' },
  angulo_protrusivo: { type: 'number', minimum: 0, maximum: 70, description: 'Ángulo de la rampa anterior (°). 0 = sin rampa anterior.' },
  libertad: { type: 'number', minimum: 0, maximum: 2, description: 'Recorrido libre en la mesa antes de que empiece la rampa (mm).' },
  radio_mesa: { type: 'number', minimum: 4, maximum: 80, description: 'Radio de la bola que alisa la mesa curva (mm): más grande = más plana.' },
  inclinacion_max: { type: 'number', minimum: 0, maximum: 25 },
  rampas: { type: 'boolean', description: 'false = sin rampas (sólo mesa).' },
  mesa: { enum: ['curva', 'plana'] },
  bisagra: { enum: ['promedio', 'cbct'], description: 'cbct sólo después de guarda_cbct confirmar.' },
})

export const HERRAMIENTAS = [
  {
    name: 'guarda_pagina',
    description: 'Abre la página de PROCA Guarda (la presentación): el humano ve la guarda sobre los escaneos, recorre las excursiones, mueve los puntos del contorno, valida y genera. Arranca el servicio local y devuelve la URL.',
    inputSchema: obj({}),
    run: async () => { await arrancar(); const e = await pedir('/api/estado'); return { pagina: base + '/', paginaAbierta: e.paginaAbierta, huella: e.huella, nota: e.paginaAbierta ? undefined : 'Abre la URL en el navegador para que el humano valide.' } },
  },
  {
    name: 'guarda_caso',
    description: 'Carga el caso. Sin argumentos: el caso de demostración (Figshare 265, CBCT + escaneos intraorales libres, CC BY 4.0, ya registrado en el articulador). caso = id de un caso del articulador (articulador-doble-bisagra/casos/<id>, con su mordida y su CBCT si lo tiene). superior + inferior = rutas absolutas .stl/.ply ya en mordida (mismo marco). Los archivos se leen en esta máquina y no salen de ella. Devuelve la propuesta completa (como guarda_proponer).' + LEE,
    inputSchema: obj({ caso: { type: 'string', pattern: '^[\\w-]{3,80}$' }, superior: { type: 'string' }, inferior: { type: 'string' } }),
    run: async (a) => conImagenes(sinOk(await pedir('/api/caso', a))),
  },
  {
    name: 'guarda_proponer',
    description: 'PASO 1. El sistema CALCULA: contorno (sigue la arcada superior y sale «pared» mm), intaglio sin retenciones, mesa oclusal curva (bola de radio_mesa sobre las cúspides inferiores), la apertura mínima en la bisagra para el espesor pedido, rampas caninas y anterior a lo largo del recorrido medido de la punta guía, y lo VERIFICA con el motor del articulador. NO genera nada y NO valida: enseña las imágenes y la lista «revisar» al humano (cúspides sin contacto, contacto anterior, bisagra promedio, la dimensión vertical que resulta). opciones cambia los parámetros; contorno: "sugerir" lo recalcula o [[u,w],…] fija los puntos de control en mm del plano oclusal (u anterior, w izquierda).' + LEE,
    inputSchema: obj({ opciones: OPC, contorno: { anyOf: [{ const: 'sugerir' }, { type: 'array', minItems: 6, maxItems: 200, items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number' } } }] } }),
    run: async (a) => {
      const r = sinOk(await pedir('/api/proponer', a))
      return { ...(await conImagenes(r)), siguiente: `Enséñale las imágenes y «revisar» al humano. Valida en la página (guarda_pagina) o te dice que sí en el chat: entonces guarda_generar con confirmado:true y esta huella (${r.huella}).` }
    },
  },
  {
    name: 'guarda_estado',
    description: 'Lee la propuesta sin recalcular: opciones, contorno, apertura, rampas, contactos en céntrica, guía y desoclusión posterior por excursión, espesores, criterios, lista «revisar», cóndilos del CBCT, qué está validado y la HUELLA (cambia con cualquier edición). Con imagenes:true devuelve las vistas.' + LEE,
    inputSchema: obj({ imagenes: { type: 'boolean' } }),
    run: async (a) => { const e = await pedir('/api/estado'); return a.imagenes ? conImagenes(e) : e },
  },
  {
    name: 'guarda_vista',
    description: 'Una vista concreta: contactos (desde la inferior), lado (derecha|izquierda) o frontal, en céntrica o en una excursión (exc: protrusiva, lateral_d, lateral_i; s = mm de recorrido condilar, 1 a 4); cbct = cortes de los cóndilos propuestos.',
    inputSchema: obj({ tipo: { enum: ['contactos', 'lado', 'frontal', 'cbct'] }, lado: { enum: ['derecha', 'izquierda'] }, exc: { enum: ['centrica', 'protrusiva', 'lateral_d', 'lateral_i'] }, s: { type: 'number', minimum: 0, maximum: 4 } }, ['tipo']),
    run: async (a) => { await arrancar(); const q = Object.fromEntries(Object.entries(a).map(([k, x]) => [k, String(x)])); return { __crudo: { content: [await imagen(q)], isError: false }, vista: a } },
  },
  {
    name: 'guarda_cbct',
    description: 'Cóndilos desde el CBCT del caso (sólo casos del articulador con CBCT registrado). accion proponer: el sistema busca la cabeza de cada cóndilo y la eminencia y devuelve cortes sagitales con el círculo ajustado: enséñaselos al humano. confirmar (con confirmado:true, sólo si el humano dijo que los círculos caen en los cóndilos): la bisagra pasa a ser la del paciente; vuelve a proponer con opciones.bisagra:"cbct". quitar: vuelve al promedio. Nunca confirmes sin que el humano haya visto los cortes.',
    inputSchema: obj({ accion: { enum: ['proponer', 'confirmar', 'quitar'] }, confirmado: { type: 'boolean' } }, ['accion']),
    run: async (a) => {
      const r = sinOk(await pedir('/api/cbct', a))
      return a.accion === 'proponer' ? { __crudo: { content: [await imagen({ tipo: 'cbct' })], isError: false }, ...r } : r
    },
  },
  {
    name: 'guarda_trazo',
    description: 'OPCIONAL, detalle a mano con Trazo (Blender). accion exportar: escribe superior.stl, guarda.stl, inferior-en-guarda.stl y el contorno actual en una carpeta y, si Blender está conectado, carga la superior para dibujar; el humano (o tú con trazo_crear tipo "curva" cerrado:true, id "trazo-guarda-contorno") dibuja el contorno sobre los dientes. accion importar: lee el trazo de Blender (id, o el cerrado más largo), lo proyecta al plano oclusal como contorno y vuelve a proponer y verificar. La validación anterior se pierde: el humano vuelve a mirar.' + LEE,
    inputSchema: obj({ accion: { enum: ['exportar', 'importar'] }, id: { type: 'string', pattern: '^trazo-[a-z0-9-]{1,40}$' } }, ['accion']),
    run: async (a) => {
      if (a.accion === 'exportar') {
        const r = sinOk(await pedir('/api/trazo/exportar', {}))
        let blender
        try { blender = await ordenBlender('cargar_modelo', { ruta: r.superior }, 60000) } catch (e) {
          if (!(e instanceof PuenteNoDisponible)) throw e
          blender = { conectado: false, nota: e.message + ' Abre Blender con proca-mcp/blender-trazo/Abrir-Trazo.cmd y carga ' + r.superior + ' (o repite guarda_trazo exportar).' }
        }
        return { ...r, blender, siguiente: 'Dibuja el contorno sobre la superior como curva cerrada (id trazo-guarda-contorno; los puntos de contorno_actual sirven de guía) y luego guarda_trazo importar.' }
      }
      const doc = await ordenBlender('documento')
      const todos = [...(doc.components || []), ...(doc.finishLines || [])].filter((t) => Array.isArray(t.points) && t.points.length >= 6)
      const largo = (t) => t.points.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - t.points[i - 1][0], p[1] - t.points[i - 1][1], p[2] - t.points[i - 1][2]) : 0), 0)
      const t = a.id ? todos.find((x) => x.id === a.id) : todos.filter((x) => x.closed || x.type === 'placa').sort((x, y) => largo(y) - largo(x))[0]
      if (!t) throw new Error(a.id ? `No hay un trazo ${a.id} con 6 puntos o más (trazo_listar).` : 'No hay un trazo cerrado con 6 puntos o más en Blender.')
      const r = sinOk(await pedir('/api/proponer', { contorno3d: t.points }))
      return { ...(await conImagenes(r)), trazo: { id: t.id, tipo: t.type, puntos: t.points.length }, siguiente: `Contorno tomado de ${t.id}. Enséñale las imágenes al humano; la huella nueva es ${r.huella}.` }
    },
  },
  {
    name: 'guarda_generar',
    description: 'PASO 2. Genera guarda.stl (cerrada), inferior-en-guarda.stl (la inferior en céntrica sobre ella, para revisar) y manifiesto.json (opciones, contorno, medidas, criterios, quién validó y cuándo, SHA-256) en proca-mcp/guarda/out/. Compuerta: (1) todos los criterios deben cumplir y (2) el humano debe haber validado en la página, O bien pasas confirmado:true con la huella que él aprobó; si algo cambió la huella no coincide y se rechaza. Nunca pases confirmado:true sin que el humano haya visto las imágenes. No sube nada a Ops.',
    inputSchema: obj({ confirmado: { type: 'boolean' }, huella: { type: 'string' } }),
    run: async (a) => { const r = sinOk(await pedir('/api/generar', a)); return { ...r, siguiente: 'Abre manifiesto.json en la carpeta: queda registrado quién validó. Evidencia digital, no validación clínica.' } },
  },
]
export const porNombre = new Map(HERRAMIENTAS.map((t) => [t.name, t]))
