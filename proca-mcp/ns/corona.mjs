// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Namespace corona_*: coronas y fijos de hasta 3 unidades. Patrón del articulador: el SISTEMA calcula y propone
// (corona_proponer, con imágenes y lista de puntos a validar) → el HUMANO valida o corrige (página, o confirmado:true con la huella
// que vio) → corona_generar. El caso vive en el servidor local (corona/servidor.mjs, :8855); la página es la presentación.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const servicio = path.join(raiz, 'corona', 'servidor.mjs')
const puerto = Number(process.env.PROCA_CORONA_PORT || 8855)
const base = `http://127.0.0.1:${puerto}`
let arrancando

async function listo() {
  try { const r = await fetch(base + '/api/health', { signal: AbortSignal.timeout(1000) }); return (await r.json()).service === 'proca-corona' } catch { return false }
}
async function arrancar() {
  if (await listo()) return
  if (!arrancando) arrancando = (async () => {
    const hijo = spawn(process.execPath, [servicio, String(puerto)], { detached: true, stdio: 'ignore', windowsHide: true })
    let error = null
    hijo.on('error', (e) => { error = e })
    hijo.unref()
    for (let i = 0; i < 60; i++) { if (error) throw error; if (await listo()) return; await delay(120) }
    throw new Error('PROCA Corona no pudo escuchar en ' + base + '. Comprueba el puerto.')
  })().finally(() => { arrancando = null })
  return arrancando
}
async function pedir(ruta, cuerpo) {
  await arrancar()
  const r = await fetch(base + ruta, cuerpo ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo), signal: AbortSignal.timeout(60000) } : { signal: AbortSignal.timeout(20000) })
  const j = await r.json()
  if (!r.ok) throw new Error(j.error || 'Error de PROCA Corona.')
  return j
}
async function imagen(unidad, tipo) {
  await arrancar()
  const r = await fetch(`${base}/api/vista?unidad=${encodeURIComponent(unidad)}&tipo=${tipo}`, { signal: AbortSignal.timeout(30000) })
  if (!r.ok) throw new Error((await r.json()).error || 'No se pudo dibujar la vista.')
  return { type: 'image', data: Buffer.from(await r.arrayBuffer()).toString('base64'), mimeType: 'image/png' }
}
async function conImagenes(datos) {
  const pilares = datos.unidades.filter((u) => u.clase === 'pilar' && u.esferas >= 3).map((u) => u.od)
  const content = []
  for (const od of pilares.slice(0, 2)) content.push(await imagen(od, 'margen'))
  const pri = datos.unidades.find((u) => u.metricas)
  if (pri) content.push(await imagen(pri.od, 'seccion'))
  return { __crudo: { content, isError: false }, ...datos }
}
export function saludCorona() { return { disponible: existsSync(servicio), pagina: base, control: 'corona_pagina' } }

const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const od = { type: 'string', pattern: '^[1-4][1-8]$', description: 'OD FDI de la unidad (p. ej. 46; en el fijo de demostración 45, 46 y 47).' }
const punto = { type: 'array', minItems: 3, maxItems: 3, items: { type: 'number' }, description: 'XYZ en mm: x mesiodistal, y oclusal, z vestibular.' }
const LEE = ' Imágenes: vista oclusal del margen (V vestibular arriba, L lingual abajo, M mesial izquierda, D distal derecha; regla de 5 mm; esferas numeradas, verde = pegada, ámbar = volando, aro rojo = el sistema pide que la mires) y sección mesiodistal con regla.'

export const HERRAMIENTAS = [
  {
    name: 'corona_pagina',
    description: 'Abre la página de PROCA Corona (la presentación): el humano ve el modelo, valida o corrige el margen y la posición, y genera. Arranca el servicio local y devuelve la URL. tipo (corona = OD 46; puente3 = fijo 45-46-47 con póntico en 46) y paso (0 historia, 1 malla, 2 margen, 3 diente, 4 entrega) dejan la página en ese punto. La malla de la demo es sintética: la de un caso real llega alineada desde Ops.',
    inputSchema: obj({ tipo: { enum: ['corona', 'puente3'] }, paso: { type: 'integer', minimum: 0, maximum: 4 } }),
    run: async (a) => {
      await arrancar()
      if (a.tipo) await pedir('/api/proponer', { tipo: a.tipo }) // cambiar de tipo reinicia el caso y calcula su propuesta
      if (typeof a.paso === 'number') await pedir('/api/vista', { paso: a.paso })
      const e = await pedir('/api/estado')
      return { pagina: base + '/', paginaAbierta: e.paginaAbierta, nota: e.paginaAbierta ? undefined : 'Abre la URL en el navegador para que el humano valide.', huella: e.estado.huella }
    },
  },
  {
    name: 'corona_escaneo',
    description: 'Carga el ESCANEO del usuario (rutas absolutas a .stl o .ply, como el articulador): inferior = la arcada o el modelo con el muñón preparado; superior = el antagonista, opcional y ya montado en el mismo marco. Los archivos se leen en esta máquina y no salen de ella. Sin semilla, el humano abre la página (corona_pagina) y hace clic en la superficie oclusal del muñón; con semilla [x,y,z] (un punto de esa superficie en las coordenadas de la malla) el sistema fija el marco (eje, vestibular) y mide los perfiles del muñón. Después: corona_proponer. Con eje mal estimado: repite con invertirArriba o inclinar [grados hacia vestibular, grados hacia +x]. Sólo corona de 1 unidad; el fijo desde escaneo está pendiente.',
    inputSchema: obj({ inferior: { type: 'string', description: 'Ruta absoluta .stl/.ply de la malla con el muñón.' }, superior: { type: 'string', description: 'Ruta absoluta del antagonista (opcional).' }, od, semilla: punto, invertirArriba: { type: 'boolean' }, inclinar: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number', minimum: -60, maximum: 60 } }, invertirLados: { type: 'boolean', description: 'Intercambia cuál vecino se llama mesial y cuál distal.' } }, ['inferior']),
    run: async (a) => { await arrancar(); const r = await pedir('/api/escaneo', a); return { ...r, pagina: base + '/' } },
  },
  {
    name: 'corona_proponer',
    description: 'PASO 1. El sistema CALCULA: propone el margen de cada pilar (esferas por curvatura sobre el muñón, con confianza y motivos), la posición con las correcciones del sistema (recorte de interferencias, contacto, oclusal, pared) y todas las medidas. NO genera nada y NO valida: muestra las imágenes al humano y dile qué debe mirar (lista «revisar»: esferas subgingivales o tapadas por un vecino, y la posición de cada unidad). Si pide cambios usa corona_margen o corona_posicionar y vuelve a mostrarle corona_estado. Con tipo (demo) reinicia el caso; si hay un escaneo cargado con su semilla, propone sobre él (omite tipo).' + LEE,
    inputSchema: obj({ tipo: { enum: ['corona', 'puente3'] }, unidad: od }),
    run: async (a) => {
      const d = await pedir('/api/proponer', a)
      const { ok, ...r } = d
      return { ...(await conImagenes(r)), siguiente: 'Enséñale las imágenes al humano y la lista «propuesta.revisar». Él valida en la página (corona_pagina) o te dice que sí en el chat: entonces corona_generar con confirmado:true y esta huella (' + r.huella + '). Para corregir: corona_margen / corona_posicionar.' }
    },
  },
  {
    name: 'corona_estado',
    description: 'Lee el caso: por unidad las esferas (modo, las que el sistema pide revisar), perímetro, separación del muñón, % subgingival, posición, medidas (contactos, espacio oclusal, pared, asiento), avisos, qué está validado y por quién, la HUELLA actual (identifica lo que el humano vio: cambia con cualquier edición) y si la entrega cumple. No requiere la página abierta. Con imagenes:true devuelve también las vistas.' + LEE,
    inputSchema: obj({ imagenes: { type: 'boolean' } }),
    run: async (a) => {
      const e = await pedir('/api/estado')
      const datos = { paginaAbierta: e.paginaAbierta, ...e.estado, entrega: e.entrega }
      return a.imagenes ? conImagenes(datos) : datos
    },
  },
  {
    name: 'corona_margen',
    description: 'CORRIGE el margen de un pilar. accion: sugerir (el sistema vuelve a proponerlo) · set (fija todas las esferas: [{p:[x,y,z], modo}]) · punto (cambia una esfera por su índice, base 0: modo y/o p). "pegada" proyecta la esfera al muñón; "volando" la deja libre y el spline pasa por ella sin pegarse, para compensar lo que el escaneo no mostró. Cualquier cambio invalida las validaciones de ese pilar: el humano debe volver a validar. Devuelve el estado con las imágenes.',
    inputSchema: obj({
      accion: { enum: ['sugerir', 'set', 'punto'] }, unidad: od,
      esferas: { type: 'array', minItems: 3, maxItems: 64, items: obj({ p: punto, modo: { enum: ['pegada', 'volando'] } }, ['p']) },
      indice: { type: 'integer', minimum: 0 }, modo: { enum: ['pegada', 'volando'] }, p: punto,
    }, ['accion', 'unidad']),
    run: async (a) => { const { ok, ...r } = await pedir('/api/margen', a); return conImagenes(r) },
  },
  {
    name: 'corona_posicionar',
    description: 'CORRIGE la posición de una unidad con el margen y el intaglio fijos: dx mesiodistal, dy altura, dz vestíbulo-lingual (mm, ±1.5/±2), yaw ±30, pitch y roll ±10 (grados). corregir:true pide al sistema recortar interferencias con los vecinos, cerrar el contacto abierto, bajar la oclusal al mínimo del material y reforzar paredes. Invalida la validación de posición de esa unidad. Devuelve el estado con las imágenes.',
    inputSchema: obj({ unidad: od, dx: { type: 'number' }, dy: { type: 'number' }, dz: { type: 'number' }, yaw: { type: 'number' }, pitch: { type: 'number' }, roll: { type: 'number' }, corregir: { type: 'boolean' } }, ['unidad']),
    run: async (a) => { const { ok, ...r } = await pedir('/api/posicionar', a); return conImagenes(r) },
  },
  {
    name: 'corona_generar',
    description: 'PASO 2. Genera los STL cerrados de cada unidad (y el conjunto del fijo) con un manifiesto (medidas, material, esferas, quién validó y cuándo, SHA-256) en proca-mcp/corona/out/. Compuerta: (1) todas las unidades deben cumplir (hermética, sin interferencias, oclusal, pared, conectores) y (2) el humano debe haber validado margen y posición de cada unidad en la página, O bien pasas confirmado:true con la huella que él aprobó (la de corona_proponer/corona_estado); si algo cambió desde entonces la huella no coincide y se rechaza. Nunca pases confirmado:true sin que el humano haya visto las imágenes. No sube nada a Ops.',
    inputSchema: obj({ confirmado: { type: 'boolean', description: 'true sólo si el humano aprobó lo que vio.' }, huella: { type: 'string', description: 'La huella del estado que el humano aprobó.' } }),
    run: async (a) => { const r = await pedir('/api/generar', a); return { ...r.entrega, siguiente: 'Abre manifiesto.json en la carpeta: queda registrado quién validó.' } },
  },
]
export const porNombre = new Map(HERRAMIENTAS.map((t) => [t.name, t]))
