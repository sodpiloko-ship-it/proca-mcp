// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// PROCA Corona — motor compartido (Node y navegador): el sistema CALCULA y propone; el humano VALIDA.
// Mismo patrón que el articulador: proponer → el humano confirma o corrige → generar (con compuerta).
// Sin DOM: lo usan servidor.mjs (hub, imágenes, entrega) y app.js (presentación).
import * as G from './geometria.js'
import * as THREE from './vendor/three.module.min.js'
import * as E from './escaneo.js'

const { Vector3: V3 } = THREE
export const POS0 = { dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, roll: 0 }
const r3 = (v) => Math.round(v * 1000) / 1000

// huella FNV-1a de un objeto (números a 3 decimales): identifica «esto es lo que el humano vio»
export function huella(o) {
  const s = JSON.stringify(o, (k, v) => (typeof v === 'number' ? r3(v) : v))
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h.toString(16).padStart(8, '0')
}
const limpioCtl = (c) => ({ p: c.p.map(r3), modo: c.modo })
export const huellaMargen = (caso, id) => huella((caso.margen[id]?.controles || []).map(limpioCtl))
export const huellaPos = (caso, id) => huella({ pos: caso.pos[id] || POS0, corregir: !!caso.corregir[id], margen: caso.margen[id] ? huellaMargen(caso, id) : null })
export const huellaCaso = (caso) => huella(Object.keys(caso.pos).sort().map((id) => [id, caso.margen[id] ? huellaMargen(caso, id) : null, huellaPos(caso, id)]))

export function casoNuevo(tipo = 'corona') {
  const L = G.crearEscena(tipo)
  const caso = { tipo: L.tipo, version: 1, margen: {}, pos: {}, corregir: {}, propuesta: null, validaciones: { margen: {}, posicion: {} }, vista: { paso: null, nonce: 0 } }
  for (const u of L.unidades) { caso.pos[u.id] = { ...POS0 }; caso.corregir[u.id] = false; if (u.clase === 'pilar') caso.margen[u.id] = { controles: [] } }
  return caso
}
export function casoNuevoDeEscena(L, escena) {
  const caso = { tipo: 'escaneo', escena, version: 1, margen: {}, pos: {}, corregir: {}, propuesta: null, validaciones: { margen: {}, posicion: {} }, vista: { paso: null, nonce: 0 } }
  for (const u of L.unidades) { caso.pos[u.id] = { ...POS0 }; caso.corregir[u.id] = false; caso.margen[u.id] = { controles: [] } }
  return caso
}
export const validoMargen = (caso, id) => caso.validaciones.margen[id]?.huella === huellaMargen(caso, id) && (caso.margen[id]?.controles.length || 0) >= 6
export const validoPos = (caso, id) => caso.validaciones.posicion[id]?.huella === huellaPos(caso, id)
export function validar(caso, { que, id, por = 'pagina', revisadas = [] }) {
  if (que === 'margen') { if (!caso.margen[id]) throw new Error('OD sin margen: ' + id); caso.validaciones.margen[id] = { huella: huellaMargen(caso, id), por, en: new Date().toISOString(), revisadas } }
  else if (que === 'posicion') { if (!(id in caso.pos)) throw new Error('OD desconocido: ' + id); caso.validaciones.posicion[id] = { huella: huellaPos(caso, id), por, en: new Date().toISOString() } }
  else throw new Error('«que» debe ser margen o posicion.')
}

// ───────────────────────── evaluación (lo que calcula el sistema) ─────────────────────────
function textoAvisos(caso, id, r) {
  return r.avisos.map((a) => {
    if (a.id !== 'pared' || !r.paredPunto) return a.texto
    let bi = -1, bd = 1e9
    ;(caso.margen[id]?.controles || []).forEach((c, i) => { const d = new V3(...c.p).distanceTo(r.paredPunto); if (d < bd) { bd = d; bi = i } })
    return bi >= 0 && bd < 2.5 ? a.texto + ' · cerca de la esfera ' + (bi + 1) + ' del margen: revísala' : a.texto
  })
}
export function evaluarUnidad(L, caso, id) {
  const u = L.unidades.find((x) => x.id === id)
  const out = { u, margen: null, corona: null, avisos: [] }
  let ring = null
  if (u.clase === 'pilar') {
    const c = caso.margen[id]?.controles || []
    out.margen = c.length >= 3 ? G.calcularMargen(L, u, c) : null
    ring = out.margen ? G.anilloMargen(out.margen.final, 96, u) : null
  } else ring = G.anilloPontico(L, u)
  if (ring) { out.corona = G.construirCorona(L, u, ring, caso.pos[id] || POS0, { corregir: !!caso.corregir[id] }); out.avisos = textoAvisos(caso, id, out.corona) }
  return out
}
export function evaluarCaso(L, caso, { sinCoronas = false } = {}) {
  const uni = {}
  for (const u of L.unidades) { if (u.clase === 'pilar' && !(caso.margen[u.id]?.controles.length >= 6)) { uni[u.id] = { u, margen: null, corona: null, avisos: [] }; continue } uni[u.id] = evaluarUnidad(L, caso, u.id) }
  const motivos = [], filas = []
  for (const u of L.unidades) {
    const e = uni[u.id], nom = (u.clase === 'póntico' ? 'Póntico ' : 'Corona ') + u.id
    if (!e.corona) { motivos.push(nom + ': falta el margen (≥ 6 esferas)'); continue }
    const her = G.esHermetica(e.corona.geometria)
    const graves = e.corona.avisos.map((a, i) => ({ ...a, texto: e.avisos[i] })).filter((a) => a.grave)
    if (!her.hermetica) motivos.push(nom + ' no es hermética')
    graves.forEach((g) => motivos.push(nom + ': ' + g.texto))
    filas.push({ unidad: u.id, hermetica: her.hermetica, graves: graves.map((g) => g.texto) })
  }
  let conector = null
  if (L.tipo === 'puente3') {
    const pt = L.unidades.find((x) => x.clase === 'póntico'), P = caso.pos[pt.id] || POS0, alto = pt.plano + (P.dy || 0) - 0.75 - 2.0, area = alto * 0.9 * pt.b * 0.72
    conector = { areaMm2: Math.round(area * 10) / 10, estimacion: true, minimo: G.MATERIAL.conectorMinMm2 }
    if (area < G.MATERIAL.conectorMinMm2) motivos.push('Conectores por debajo de ' + G.MATERIAL.conectorMinMm2 + ' mm²')
  }
  return { unidades: uni, produccion: { lista: !motivos.length, motivos, filas, conector } }
}

// ───────────────────────── propuesta del sistema ─────────────────────────
function proponerMargenEscaneo(L, u, caso) { // margen medido sobre el escaneo: perfiles polares del muñón → arista convexa más baja
  const vecinos = L.naturales
  const controles = E.propuestaDeMargen(L.escaneo.meta, 12).map((c) => {
    const p = new V3(...c.p), motivos = []
    const base = c.esquina ? G.clamp((c.ang - 0.3) / 0.6, 0, 1) : 0.15
    const oculto = L.escaneo.bajoEncia(p)
    const gapMin = Math.min(...vecinos.map((d) => G.gapDiente(d, p)))
    if (!c.esquina) motivos.push(c.corregido ? 'sin arista clara: la altura se tomó de los ángulos vecinos' : 'sin arista clara: se usó el borde inferior de la pared')
    if (oculto) motivos.push('subgingival: la encía cubre el margen')
    if (gapMin < 1.3) motivos.push('interproximal: el vecino queda a ' + gapMin.toFixed(1) + ' mm y tapa la vista')
    if (c.esquina && c.minAng < 0.25) motivos.push('arista débil en los ángulos vecinos')
    const confianza = r3(base * (oculto ? 0.55 : 1) * (gapMin < 1.3 ? 0.75 : 1) * (c.minAng < 0.25 ? 0.8 : 1))
    return { p: p.toArray().map(r3), modo: 'pegada', sup: 'muñón', confianza, revisar: motivos.length > 0 || confianza < 0.5, motivos: motivos.length ? motivos : ['confianza baja'] }
  })
  caso.margen[u.id] = { controles }
  return controles
}
export function proponerMargen(L, u, caso) {
  if (L.escaneo) return proponerMargenEscaneo(L, u, caso)
  const mesh = new THREE.Mesh(G.geometriaMunon(u))
  const pts = G.sugerirMargen(mesh, u, 36, 3)
  const vecinos = [u.vec?.m, u.vec?.d].filter(Boolean).map((id) => G.diente(L, id)).filter(Boolean)
  const controles = pts.map((p) => {
    const motivos = []
    const base = G.clamp((p.ang - 0.3) / 0.6, 0, 1)
    const oculto = p.y < G.alturaEncia(L, p.x, p.z) - 0.2
    const gapMin = vecinos.length ? Math.min(...vecinos.map((d) => G.gapDiente(d, p))) : 9
    if (oculto) motivos.push('subgingival: la encía tapa el margen y el escaneo no lo muestra')
    if (gapMin < 1.3) motivos.push('interproximal: el vecino queda a ' + gapMin.toFixed(1) + ' mm y tapa la vista')
    if (base < 0.6) motivos.push('arista débil (curvatura ' + p.ang.toFixed(2) + ' rad)')
    const confianza = r3(base * (oculto ? 0.55 : 1) * (gapMin < 1.3 ? 0.75 : 1))
    return { p: p.toArray().map(r3), modo: 'pegada', sup: 'muñón', confianza, revisar: motivos.length > 0, motivos }
  })
  caso.margen[u.id] = { controles }
  return controles
}
// Calcula todo lo que el sistema sabe calcular y deja a la vista lo que el humano debe validar.
export function proponer(L, caso, { unidad = null } = {}) {
  const pilares = G.unidadesConMargen(L).filter((u) => !unidad || u.id === unidad)
  if (unidad && !pilares.length) throw new Error('OD sin margen para proponer: ' + unidad + '. Pilares: ' + G.unidadesConMargen(L).map((u) => u.id).join(', '))
  for (const u of pilares) proponerMargen(L, u, caso)
  for (const u of L.unidades) { if (unidad && u.id !== unidad) continue; caso.pos[u.id] = { ...POS0 }; caso.corregir[u.id] = true }
  const ev = evaluarCaso(L, caso)
  const revisar = []
  for (const u of pilares) caso.margen[u.id].controles.forEach((c, i) => { if (c.revisar) revisar.push({ que: 'margen', unidad: u.id, esfera: i + 1, confianza: c.confianza, motivos: c.motivos }) })
  for (const u of L.unidades) {
    const e = ev.unidades[u.id]; if (!e.corona) continue
    const m = e.corona.metricas
    revisar.push({ que: 'posicion', unidad: u.id, resumen: `contactos ${m.contactoMesialMm ?? '—'} / ${m.contactoDistalMm ?? '—'} mm · espacio oclusal ${m.espacioOclusalMm} mm` + (m.paredMinMm != null ? ` · pared ${m.paredMinMm} mm` : ''), ajustesDelSistema: e.corona.informe.ajustes })
  }
  caso.propuesta = { en: new Date().toISOString(), huella: huellaCaso(caso), revisar }
  caso.version++
  return { ev, revisar }
}

// ───────────────────────── resumen para el LLM y la página ─────────────────────────
export function resumen(L, caso, ev = evaluarCaso(L, caso)) {
  return {
    tipo: caso.tipo, huella: huellaCaso(caso), version: caso.version,
    unidades: L.unidades.map((u) => {
      const e = ev.unidades[u.id], c = caso.margen[u.id]?.controles || []
      return {
        od: u.id, clase: u.clase, esferas: c.length, modos: c.map((x) => x.modo),
        revisar: c.map((x, i) => (x.revisar ? i + 1 : null)).filter(Boolean),
        perimetroMm: e.margen ? r3(e.margen.perimetroMm) : null, vueloMaxMm: e.margen ? r3(e.margen.vueloMaxMm) : null, subgingivalPct: e.margen ? Math.round(e.margen.subgingivalPct * 10) / 10 : null,
        posicion: caso.pos[u.id], correccionesLLM: !!caso.corregir[u.id], metricas: e.corona?.metricas || null, avisos: e.avisos,
        validado: { margen: u.clase === 'pilar' ? validoMargen(caso, u.id) : null, posicion: validoPos(caso, u.id) },
      }
    }),
    propuesta: caso.propuesta ? { en: caso.propuesta.en, vigente: caso.propuesta.huella === huellaCaso(caso), revisar: caso.propuesta.revisar } : null,
    produccion: ev.produccion,
  }
}

// ───────────────────────── generar (con compuerta) ─────────────────────────
export function faltaValidar(L, caso) {
  const f = []
  for (const u of L.unidades) { if (u.clase === 'pilar' && !validoMargen(caso, u.id)) f.push('margen de ' + u.id); if (!validoPos(caso, u.id)) f.push('posición de ' + u.id) }
  return f
}
export function generar(L, caso, { confirmado = false, huella: h = null, por = 'pagina' } = {}) {
  const ev = evaluarCaso(L, caso)
  if (!ev.produccion.lista) throw new Error('No cumple: ' + ev.produccion.motivos.join('; '))
  let falta = faltaValidar(L, caso)
  if (falta.length) {
    // vía chat: el humano aprobó lo que vio (la huella de proponer/estado) y el LLM lo confirma con confirmado:true
    if (confirmado === true && h === huellaCaso(caso)) { for (const u of L.unidades) { if (u.clase === 'pilar') validar(caso, { que: 'margen', id: u.id, por: 'chat' }); validar(caso, { que: 'posicion', id: u.id, por: 'chat' }) } falta = [] }
    else if (confirmado === true) throw new Error('La huella no coincide: lo que aprobó el humano ya no es lo que hay. Vuelve a mostrarle corona_estado y pasa la huella nueva.')
    else throw new Error('Falta la validación del humano: ' + falta.join(', ') + '. Valídalo en la página o pasa confirmado:true con la huella aprobada.')
  }
  const archivos = [], unidades = []
  for (const u of L.unidades) {
    const e = ev.unidades[u.id], c = e.corona, nombre = `${u.clase === 'póntico' ? 'pontico' : 'corona'}-${u.id}.stl`
    archivos.push({ nombre, bytes: new Uint8Array(G.stlBinario([c.geometria], 'PROCA ' + u.id)), geo: c.geometria })
    if (L.escaneo) { // además, la pieza en el marco ORIGINAL del escaneo (para importarla junto a la malla del usuario)
      const g2 = c.geometria.clone().applyMatrix4(L.escaneo.deCanonicoARaw)
      archivos.push({ nombre: nombre.replace('.stl', '_marco-escaneo.stl'), bytes: new Uint8Array(G.stlBinario([g2], 'PROCA ' + u.id + ' marco escaneo')) })
    }
    const cs = caso.margen[u.id]?.controles || []
    unidades.push({
      od: u.id, clase: u.clase, posicion: caso.pos[u.id], correccionesLLM: !!caso.corregir[u.id], metricas: c.metricas, avisos: e.avisos,
      margen: u.clase === 'pilar' ? { esferas: cs.map((x) => ({ p: x.p.map(r3), modo: x.modo, superficie: x.sup, confianzaSistema: x.confianza ?? null })), perimetroMm: r3(e.margen.perimetroMm), vueloMaxMm: r3(e.margen.vueloMaxMm), subgingivalPct: Math.round(e.margen.subgingivalPct * 10) / 10 } : null,
      validacion: { margen: u.clase === 'pilar' ? caso.validaciones.margen[u.id] : null, posicion: caso.validaciones.posicion[u.id] },
    })
  }
  if (L.unidades.length > 1) archivos.push({ nombre: 'conjunto-fijo.stl', bytes: new Uint8Array(G.stlBinario(L.unidades.map((u) => ev.unidades[u.id].corona.geometria), 'PROCA fijo')) })
  const manifiesto = {
    producto: 'PROCA Corona MVP', orden: L.escaneo ? 'escaneo del usuario' : 'PO-DEMO (sintética)', fecha: new Date().toISOString(), tipo: caso.tipo, huella: huellaCaso(caso), material: G.MATERIAL, unidades,
    escaneo: L.escaneo ? { matrizEscaneoACanonico: L.escaneo.meta.M, ejeArriba: L.escaneo.meta.up, semilla: L.escaneo.meta.seed, conAntagonista: L.escaneo.conAntagonista, carasVecinos: L.escaneo.carasVecinos, nota: 'Margen y muñón medidos sobre el escaneo del usuario; mesial/distal según el eje x del marco canónico (confirmar).' } : null,
    propuestaDelSistema: caso.propuesta ? { en: caso.propuesta.en, revisar: caso.propuesta.revisar.length } : null, conector: ev.produccion.conector, unidadesMm: true,
    marco: 'x mesiodistal · y oclusal · z vestibular', aviso: (L.escaneo ? 'Sin validar en máquina. ' : 'Datos sintéticos de demostración; sin validar en máquina. ') + 'El sistema calculó; lo validó una persona.',
  }
  return { archivos: archivos.map(({ nombre, bytes }) => ({ nombre, bytes })), manifiesto }
}
