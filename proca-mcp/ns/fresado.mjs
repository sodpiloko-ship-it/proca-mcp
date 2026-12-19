// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** fresado_* — CAM propio de PROCA para fresadoras Roland DWX en seco (MVP, sin validar en máquina).
 *
 *  El servicio local (`fresado/servidor.mjs`, 127.0.0.1) lo comparten estas herramientas y la
 *  página. SIN PASO DE INICIO: definir el trabajo ya lanza la colocación por reglas, las
 *  trayectorias, el programa NC y su simulación; cada cambio cancela lo anterior y recalcula.
 *
 *  Las mallas pueden ser de pacientes: sólo se leen de disco local y nada sale de esta máquina. */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { setTimeout as espera } from 'node:timers/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const servicio = path.join(raiz, 'fresado', 'servidor.mjs')
const puerto = Number(process.env.PROCA_FRESADO_PORT || 8854)
const base = `http://127.0.0.1:${puerto}`
let arrancando = null

async function vivo() {
  try { return (await (await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1000) })).json()).service === 'proca-fresado' } catch { return false }
}
async function arrancar() {
  if (await vivo()) return
  if (!arrancando) arrancando = (async () => {
    let fallo = null
    const hijo = spawn(process.execPath, [servicio, String(puerto)], { detached: true, stdio: 'ignore', windowsHide: true })
    hijo.on('error', (e) => { fallo = e })
    hijo.unref()
    for (let i = 0; i < 60; i++) { if (fallo) throw fallo; if (await vivo()) return; await espera(120) }
    throw new Error(`El servicio de fresado no pudo escuchar en ${base}. Revisa el puerto ${puerto}.`)
  })().finally(() => { arrancando = null })
  return arrancando
}
async function pedir(ruta, cuerpo) {
  await arrancar()
  const r = await fetch(base + ruta, cuerpo === undefined ? { signal: AbortSignal.timeout(30000) }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo), signal: AbortSignal.timeout(30000) })
  const j = await r.json()
  if (!r.ok) throw new Error(j.error || 'Error del servicio de fresado.')
  return j
}

const resumenUnidad = (u) => ({
  id: u.id, grupo: u.grupo, visible: u.visible, ejeEstimado: u.ejeEstimado, ejeOriginal: u.ejeOriginal,
  inclinacionGrados: u.inclinacionGrados, giroGrados: u.giroGrados, centro: u.centro, cotas: u.cotas,
  ...(u.transicionDesdeBordeMm !== undefined ? { transicionDesdeBordeMm: u.transicionDesdeBordeMm } : {}),
  capas: u.capas,
})

function resumir(e) {
  const out = { version: e.version, pagina: `${base}/`, plan: { estado: e.plan.estado } }
  if (e.plan.error) out.plan.error = e.plan.error
  if (e.plan.colocacion) {
    const c = e.plan.colocacion
    out.plan.disco = { id: c.disco.id, nombre: c.disco.nombre, grosor: c.disco.grosor, factor: c.disco.factor, calibrado: c.disco.calibrado }
    out.plan.unidades = c.unidades.map(resumenUnidad)
    out.plan.informe = c.informe
  }
  const g = e.generacion
  out.generacion = { estado: g.estado, ...(g.pct !== undefined ? { pct: g.pct } : {}), ...(g.etapa ? { etapa: g.etapa } : {}), ...(g.error ? { error: g.error } : {}), ...(g.motivo ? { motivo: g.motivo } : {}) }
  if (g.resultado && g.estado === 'listo') {
    const r = g.resultado
    Object.assign(out.generacion, {
      ok: r.ok, advertencia: r.advertencia, informe: r.informe, programa: r.programa,
      operaciones: r.operaciones, simulacion: r.simulacion, conectores: r.conectores,
      salida: r.salida, archivos: r.archivos, segundosDeCalculo: r.segundosDeCalculo,
    })
  }
  return out
}

const V3 = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }

export const HERRAMIENTAS = [
  {
    name: 'fresado_catalogo',
    description: 'Discos (con sus capas), fresas, máquinas y los valores por omisión de reglas y parámetros del fresado. Las entradas con calibrado:false son de EJEMPLO: no vienen de fichas técnicas.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    run: () => pedir('/api/catalogo'),
  },
  {
    name: 'fresado_trabajo',
    description: 'Define (o cambia) el trabajo de fresado. NO hay paso de inicio: al recibirlo, el servicio coloca las unidades en el disco según las reglas ' +
      '(color por capas ligado a la línea de sonrisa, inclinación, grosor, conectores), genera las trayectorias por dos caras, escribe el programa NC para Roland DWX ' +
      'y lo simula. Devuelve en segundos la colocación y el informe de reglas; lo demás sigue solo: consulta fresado_estado. Cada llamada cancela el cálculo anterior. ' +
      'El eje de inserción, si no se da, se ESTIMA y queda marcado para que el humano lo confirme. El programa sale SIN VALIDAR EN MÁQUINA: nadie lo corre sin el OK del responsable de la fresadora.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['unidades'],
      properties: {
        nombre: { type: 'string', description: 'Nombre del trabajo (sin datos de pacientes).' },
        unidades: {
          type: 'array', minItems: 1, maxItems: 16,
          items: {
            type: 'object', additionalProperties: false, required: ['stl'],
            properties: {
              id: { type: 'string', description: 'Nombre de la unidad. Por omisión, el del archivo.' },
              stl: { type: 'string', description: 'Ruta absoluta al STL de la restauración, en tamaño final (mm).' },
              eje: { ...V3, description: 'Eje de inserción en el marco del STL, apuntando a oclusal/incisal. Si falta, se estima.' },
              visible: { type: 'boolean', description: 'true (por omisión) si está en zona estética: entra al grupo ligado por la sonrisa.' },
              fdi: { type: 'string' },
              vestibular: { ...V3, description: 'Dirección vestibular en el marco del STL; aleja los conectores de la cara visible y de los contactos.' },
              puntosCriticos: { type: 'array', items: { type: 'object', required: ['p'], properties: { p: V3, minMPa: { type: 'number' } } }, description: 'Puntos que deben caer en capa resistente (uniones de un puente), en el marco del STL.' },
            },
          },
        },
        disco: { type: 'object', additionalProperties: false, properties: { id: { type: 'string' }, grosorMm: { type: 'number' }, factorContraccion: { type: 'number' } }, description: 'Disco del catálogo, su grosor y el factor de contracción de la etiqueta.' },
        maquina: { type: 'string', enum: ['roland-dwx-53d', 'roland-dwx-52d'] },
        planoSonrisa: { ...V3, description: 'Normal del plano de la sonrisa en el marco de los STL, apuntando a incisal. Si falta, el promedio de los ejes.' },
        grupos: { type: 'array', items: { type: 'array', items: { type: 'string' } }, description: 'Qué unidades van ligadas entre sí. Por omisión, todas las visibles.' },
        reglas: { type: 'object', description: 'Cambios a las reglas por omisión (ligadura, transicion{frontera,distanciaMm,toleranciaMm}, inclinacionMaxGrados, toleranciaPlanoGrados, pielMm…).' },
        params: { type: 'object', description: 'Cambios a los parámetros de corte por omisión (celdaMm, crestaMm, conectores{cantidad,conservar,talonMm…}).' },
      },
    },
    async run(args) {
      const { version } = await pedir('/api/trabajo', args)
      for (let i = 0; i < 480; i++) {
        const e = await pedir('/api/estado')
        if (e.version !== version) throw new Error('Otro cambio reemplazó este trabajo mientras se colocaba.')
        if (e.plan.estado !== 'corriendo') return { ...resumir(e), siguiente: 'Las trayectorias, el programa y la simulación se están generando solos: fresado_estado.' }
        await espera(250)
      }
      throw new Error('La colocación tardó más de dos minutos.')
    },
  },
  {
    name: 'fresado_estado',
    description: 'Estado del trabajo actual: colocación y reglas, avance de la generación y, al terminar, informe completo (reglas + verificación en simulación del programa ya escrito), ' +
      'operaciones, tiempo estimado y rutas de los archivos (programa.nc, LEEME, STL de referencia de colocación y de cada capa, reporte).',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    run: async () => resumir(await pedir('/api/estado')),
  },
  {
    name: 'fresado_pagina',
    description: 'Abre la página local del fresado (visor 3D con el disco por capas, las coronas pintadas por capa, conectores, trayectorias, reglas y verificación). Sin botones de inicio: ' +
      'se sueltan los STL y todo se calcula solo; comparte el trabajo con fresado_trabajo. Devuelve la URL (sólo 127.0.0.1).',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    async run() { await arrancar(); return { url: `${base}/`, nota: 'Ábrela en el navegador. Sólo escucha en esta máquina.' } },
  },
]

export const porNombre = new Map(HERRAMIENTAS.map((h) => [h.name, h]))
export function saludFresado() { return { disponible: existsSync(servicio), pagina: `${base}/`, control: 'fresado_trabajo', validadoEnMaquina: false } }
