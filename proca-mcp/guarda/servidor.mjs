// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// PROCA Guarda — servidor local (127.0.0.1). Tiene el caso en memoria; la página es la presentación y el hub
// (ns/guarda.mjs) habla con él por HTTP. Patrón del articulador y de corona: el sistema propone, el humano valida,
// y sólo entonces se genera. Uso: node servidor.mjs [puerto]
import http from 'node:http'
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as M from './motor.mjs'
import * as V from './vista.mjs'
import * as CB from './cbct.mjs'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const PUERTO = Number(process.argv[2] || process.env.PROCA_GUARDA_PORT || 8856)
const SALIDA = process.env.PROCA_GUARDA_OUT || path.join(AQUI, 'out')
export const CASO_DEMO = '20261217-171036-8f76' // Figshare 265: CBCT + escaneos del mismo paciente, CC BY 4.0
const selloLocal = () => { const t = new Date(), z = (n) => String(n).padStart(2, '0'); return `${t.getFullYear()}${z(t.getMonth() + 1)}${z(t.getDate())}-${z(t.getHours())}${z(t.getMinutes())}` }
const { v, apl, mul, invRigida } = M.Ma

const S = { C: null, B: null, est: null, prop: null, valid: null, cbct: null, ultimaPagina: 0, ocupado: null, historial: [] }

// ---------------------------------------------------------------- estado
const r2 = (x) => Math.round(x * 100) / 100
function huella() {
  if (!S.prop) return null
  const h = createHash('sha256').update(JSON.stringify({ caso: S.C.meta, opciones: S.prop.opciones, contorno: S.prop.contorno.map((p) => p.map(r2)), condilos: S.prop.montaje === 'cbct' ? S.est.condilos : null })).digest('hex')
  return h.slice(0, 12)
}
function cargar(a) {
  const C = M.cargarCaso(a.caso || a.superior ? a : { caso: CASO_DEMO }), B = M.preparar(C)
  S.C = C; S.B = B; S.est = { opciones: M.opcionesDef(), contorno: null, condilos: null }; S.prop = null; S.valid = null; S.cbct = null; S.historial = []
}
function proponer() {
  const t = Date.now()
  S.prop = M.proponer(S.C, S.B, S.est)
  S.est.contorno = S.prop.contorno
  S.prop.segundos = +((Date.now() - t) / 1000).toFixed(1)
  // inferior en céntrica sobre la guarda, rasterizada, para colorear contactos
  S.prop.Lx = null
  const h = huella()
  if (S.valid && S.valid.huella !== h) S.valid = null
  S.historial.push({ cuando: new Date().toISOString(), huella: h, opciones: { ...S.prop.opciones } })
  return resumen()
}
function revisar() {
  const p = S.prop, ver = p.ver, out = []
  for (const c of M.criterios(p)) if (!c.ok) out.push(c.texto)
  if (p.cuspides_sin_contacto?.length) out.push(`Cúspides posteriores sin tocar la guarda en céntrica: ${p.cuspides_sin_contacto.map((c) => `${c.fdi} (${c.hueco_mm} mm)`).join(', ')}`)
  const ant = ver.centrica.contactos.filter((c) => c.sector === 'incisivos' || c.sector === 'caninos')
  if (ant.length) out.push(`Contacto anterior en céntrica: ${ant.map((c) => c.fdi).join(', ')} (Michigan: ligero o sin contacto; revisa en la página)`)
  if (p.montaje === 'promedio') out.push('La bisagra es PROMEDIO (Bonwill y Balkwill): la apertura y las excursiones repiten el promedio, no al paciente. Con el CBCT del caso puedes proponer los cóndilos (guarda_cbct).')
  out.push(`La apertura la decide ${p.limita_la_apertura || 'la mesa'}: ${ver.apertura_incisal.vertical_mm} mm en el incisal, ${ver.apertura_incisal.molares_vertical_mm} mm en molares. Confirma que esa dimensión vertical es la que quieres.`)
  for (const r of p.rampas) if (r.falta) out.push(`Rampa ${r.nombre}: ${r.falta}`)
  return out
}
function resumen() {
  if (!S.prop) return { caso: S.C ? { alias: S.C.alias, ...S.C.meta } : null }
  const p = S.prop, { pose_centrica, theta_cierre, ...ver } = p.ver
  return {
    caso: { alias: S.C.alias, ...S.C.meta, parametros_medidos: `${S.C.medidos} de ${S.C.totalParams}`, cbct: !!S.C.cbct },
    arcada: 'superior', montaje: p.montaje, opciones: p.opciones,
    contorno: { puntos: p.contorno.length, perimetro_mm: r2(p.g.poli.reduce((s, q, i) => s + Math.hypot(q[0] - p.g.poli[(i + 1) % p.g.poli.length][0], q[1] - p.g.poli[(i + 1) % p.g.poli.length][1]), 0)) },
    apertura_bisagra_grados: p.apertura_bisagra_grados, limita_la_apertura: p.limita_la_apertura,
    rampas: p.rampas.map((r) => r.falta ? { nombre: r.nombre, falta: r.falta } : { nombre: r.nombre, diente_guia: r.fdi, angulo: r.ang, largo_mm: r2(r.largo) }),
    medidas: ver, criterios: M.criterios(p), revisar: revisar(), huella: huella(),
    validado: S.valid, segundos: p.segundos,
    condilos: S.cbct ? { estado: S.cbct.estado, ...S.cbct.resumen } : null,
  }
}
const cumple = () => M.criterios(S.prop).every((c) => c.ok)

// ---------------------------------------------------------------- vistas
function poseInf(exc, s) {
  if (!exc || exc === 'centrica' || !s) return S.prop.ver.pose_centrica
  const e = { protrusiva: [1, 1], lateral_d: [0, 1], lateral_i: [1, 0] }[exc]; if (!e) throw new Error('exc: centrica, protrusiva, lateral_d o lateral_i')
  const oc = M._oclusion(S.C, S.B, S.prop.g.malla, S.prop.Mmont), inc = apl(S.prop.Mmont, S.C.arc.puntos.incisal)
  return M.poseInferior(oc, S.prop.P, S.prop.Mmont, e[0] * s, e[1] * s, inc).X
}
function marco() { const a = S.C.arc, n = v.uni(a.n), an = v.uni(a.anterior); return { o: a.plano.p, n, a: an, w: v.cruz(n, an) } }
function huecoGuarda() { // hueco a la inferior en céntrica por vértice de la cara oclusal (para pintar contactos)
  if (S.prop.Lx) return S.prop.Lx
  const F = marco(), G = S.B.G, X = S.prop.ver.pose_centrica, inf = M.transformar(S.B.infOclusal, X)
  const L = new Float32Array(G.N).fill(-Infinity), np = inf.pos.length / 3
  // la inferior vista desde arriba en la rejilla de la guarda (aproximación por vértices densos)
  for (let i = 0; i < np; i++) { const d = v.res([inf.pos[i * 3], inf.pos[i * 3 + 1], inf.pos[i * 3 + 2]], F.o), u = v.dot(d, F.a), w = v.dot(d, F.w), h = v.dot(d, F.n), ii = Math.round((u - G.u0) / 0.25), jj = Math.round((w - G.w0) / 0.25); if (ii < 0 || jj < 0 || ii >= G.nx || jj >= G.ny) continue; const q = jj * G.nx + ii; if (h > L[q]) L[q] = h }
  S.prop.Lx = L; return L
}
function dibujar(tipo, { lado = 'derecha', exc, s } = {}) {
  const L = V.lienzo(960, 720), F = marco(), p = S.prop, g = p.g, G = S.B.G
  const centro = v.sum(F.o, v.esc(F.n, -2))
  const sup = S.C.sup, guarda = g.malla, infX = M.transformar(S.C.inf, poseInf(exc, s))
  let cam, titulo
  if (tipo === 'contactos') {
    cam = V.camara(F.w, F.a, centro, 0.085, L); titulo = 'GUARDA VISTA DESDE ABAJO: CONTACTOS EN CENTRICA'
    const Lx = huecoGuarda()
    V.malla(L, cam, guarda, V.COL.guarda, { colorV: (i) => {
      const P = [guarda.pos[i * 3], guarda.pos[i * 3 + 1], guarda.pos[i * 3 + 2]], d = v.res(P, F.o), u = v.dot(d, F.a), w = v.dot(d, F.w), h = v.dot(d, F.n)
      const ii = Math.round((u - G.u0) / 0.25), jj = Math.round((w - G.w0) / 0.25); if (ii < 0 || jj < 0 || ii >= G.nx || jj >= G.ny) return null
      const q = jj * G.nx + ii; if (Math.abs(h - g.O[q]) > 0.3) return null
      if (g.rampa[q] && !(h - Lx[q] < 0.3)) return V.COL.violeta
      const gap = h - Lx[q]; return gap < 0.1 ? V.COL.rojo : gap < 0.3 ? V.COL.ambar : null } })
    for (const t of S.B.puntas) if (t.d) { const q = cam.proy(apl(p.ver.pose_centrica, t.p)); L.texto(String(t.d.fdi), q[0] - 10, q[1] + 8, V.COL.tinta, 2) }
    L.texto('DER', 20, 20, V.COL.tinta, 4); L.texto('IZQ', L.w - 70, 20, V.COL.tinta, 4); L.texto('ANTERIOR ARRIBA', L.w / 2 - 90, 24, V.COL.gris, 2)
    L.disco(30, 70, 7, V.COL.rojo); L.texto('TOCA <0.1', 44, 64, V.COL.tinta, 2); L.disco(30, 92, 7, V.COL.ambar); L.texto('<0.3', 44, 86, V.COL.tinta, 2); L.disco(30, 114, 7, V.COL.violeta); L.texto('RAMPA', 44, 108, V.COL.tinta, 2)
  } else if (tipo === 'lado') {
    const ojo = lado === 'derecha' ? v.esc(F.w, -1) : F.w, der = lado === 'derecha' ? F.a : v.esc(F.a, -1)
    cam = V.camara(der, F.n, v.sum(centro, v.esc(F.a, -2)), 0.09, L); void ojo
    titulo = `LADO ${lado === 'derecha' ? 'DERECHO' : 'IZQUIERDO'}${exc && exc !== 'centrica' ? ' ' + exc.toUpperCase().replace('_', ' ') + ' ' + s + ' MM' : ' CENTRICA'}`
    V.malla(L, cam, sup, V.COL.sup); V.malla(L, cam, guarda, V.COL.guarda); V.malla(L, cam, infX, V.COL.inf)
    L.texto(lado === 'derecha' ? 'ANT' : 'POST', L.w - 90, L.h / 2, V.COL.gris, 3); L.texto(lado === 'derecha' ? 'POST' : 'ANT', 16, L.h / 2, V.COL.gris, 3)
  } else if (tipo === 'frontal') {
    cam = V.camara(F.w, F.n, v.sum(centro, v.esc(F.a, 10)), 0.08, L); titulo = 'FRONTAL' + (exc && exc !== 'centrica' ? ' ' + exc.toUpperCase().replace('_', ' ') + ' ' + s + ' MM' : ' CENTRICA')
    V.malla(L, cam, sup, V.COL.sup); V.malla(L, cam, guarda, V.COL.guarda); V.malla(L, cam, infX, V.COL.inf)
    L.texto('DER', 20, L.h / 2, V.COL.gris, 3); L.texto('IZQ', L.w - 70, L.h / 2, V.COL.gris, 3)
  } else if (tipo === 'cbct') {
    if (!S.cbct?.vistas) throw new Error('Primero propone los cóndilos con el CBCT (guarda_cbct accion: proponer).')
    return S.cbct.vistas
  } else throw new Error('tipo: contactos, lado, frontal o cbct')
  L.texto(titulo, 20, L.h - 30 - 30, V.COL.tinta, 3)
  V.regla(L, cam, L.w - 200, L.h - 24)
  return V.png(L)
}

// ---------------------------------------------------------------- generar
function generar(a) {
  if (!S.prop) throw new Error('No hay propuesta. Llama primero a guarda_proponer.')
  const h = huella()
  const porPagina = S.valid && S.valid.huella === h
  if (!porPagina) {
    if (a.confirmado !== true) throw new Error('El humano no ha validado esta propuesta. Enséñale las imágenes y valida en la página, o pasa confirmado:true con la huella que aprobó.')
    if (a.huella !== h) throw new Error(`La huella no coincide (aprobada ${a.huella || '—'}, actual ${h}): algo cambió desde que la vio. Muéstrale el estado actual.`)
  }
  if (!cumple()) throw new Error('La guarda no cumple: ' + M.criterios(S.prop).filter((c) => !c.ok).map((c) => c.texto).join(' / '))
  const sello = selloLocal()
  const dir = path.join(SALIDA, `${(S.C.meta.caso || 'guarda').replace(/[^\w-]/g, '')}-${sello}`)
  mkdirSync(dir, { recursive: true })
  const stl = M.aSTL(S.prop.g.malla), infC = M.aSTL(M.transformar(S.C.inf, S.prop.ver.pose_centrica))
  writeFileSync(path.join(dir, 'guarda.stl'), stl); writeFileSync(path.join(dir, 'inferior-en-guarda.stl'), infC)
  const sha = (b) => createHash('sha256').update(b).digest('hex')
  const { pose_centrica, theta_cierre, ...ver } = S.prop.ver
  const man = {
    producto: 'Guarda oclusal superior (tipo Michigan), PROCA Guarda', generado: new Date().toISOString(), huella: h,
    caso: { alias: S.C.alias, ...S.C.meta }, montaje: S.prop.montaje, opciones: S.prop.opciones, contorno_uw_mm: S.prop.contorno.map((p) => p.map(r2)),
    medidas: ver, criterios: M.criterios(S.prop), rampas: S.prop.rampas,
    validacion: porPagina ? { via: 'pagina', ...S.valid } : { via: 'chat', confirmado: true, huella: a.huella, cuando: new Date().toISOString() },
    archivos: { 'guarda.stl': sha(stl), 'inferior-en-guarda.stl': sha(infC) },
    marco: 'Mismo marco que los escaneos de entrada (mm). inferior-en-guarda.stl = la inferior cerrada sobre la guarda en céntrica, para revisar en cualquier CAD.',
    aviso: 'Evidencia digital, no validación clínica ni física. La guarda no se ha impreso ni probado en boca. Ajustar en el articulador o en boca es del clínico.',
  }
  writeFileSync(path.join(dir, 'manifiesto.json'), JSON.stringify(man, null, 2))
  return { carpeta: dir, archivos: ['guarda.stl', 'inferior-en-guarda.stl', 'manifiesto.json'], volumen_ml: ver.malla.volumen_ml, triangulos: ver.malla.triangulos, validacion: man.validacion.via }
}

// ---------------------------------------------------------------- trazo (detalle)
function exportarTrazo() {
  if (!S.prop) throw new Error('No hay propuesta.')
  const dir = path.join(SALIDA, 'trazo-' + selloLocal())
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'superior.stl'), M.aSTL(S.C.sup)); writeFileSync(path.join(dir, 'guarda.stl'), M.aSTL(S.prop.g.malla))
  writeFileSync(path.join(dir, 'inferior-en-guarda.stl'), M.aSTL(M.transformar(S.C.inf, S.prop.ver.pose_centrica)))
  const F = marco(), G = S.B.G
  // cada punto de control a la altura del vértice de la superior más cercano en planta (para verlo junto al modelo en Blender)
  const ctrl = S.prop.contorno.map(([u, w]) => { const c = cercanoSup(u, w, 3), h = c ? c.h : S.prop.opciones.cobertura; const q = v.sum(F.o, v.sum(v.esc(F.a, u), v.esc(F.w, w))); return v.sum(q, v.esc(F.n, h)).map(r2) })
  writeFileSync(path.join(dir, 'contorno.json'), JSON.stringify({ puntos: ctrl, nota: 'Puntos de control del contorno en el marco del escaneo (mm), a la altura de la superior más cercana; en planta (u, w) es lo que cuenta.' }, null, 1))
  return { carpeta: dir, superior: path.join(dir, 'superior.stl'), guarda: path.join(dir, 'guarda.stl'), contorno_actual: ctrl }
}
// la superior en (u, w, h) del plano oclusal, en celdas de 1 mm, para poner y medir puntos de Trazo sobre ella
function celdasSup() {
  if (S.C.celdas) return S.C.celdas
  const F = marco(), P = S.C.sup.pos, m = new Map()
  for (let i = 0; i < P.length; i += 3) { const d = [P[i] - F.o[0], P[i + 1] - F.o[1], P[i + 2] - F.o[2]], u = v.dot(d, F.a), w = v.dot(d, F.w), h = v.dot(d, F.n), k = Math.round(u) + ',' + Math.round(w); let c = m.get(k); if (!c) m.set(k, (c = [])); c.push(u, w, h, P[i], P[i + 1], P[i + 2]) }
  return (S.C.celdas = m)
}
/** Vértice de la superior más cercano en planta (u, w) dentro de r mm: { d (mm en planta), h }; null si no hay. */
function cercanoSup(u, w, r = 3) {
  const m = celdasSup(), k = Math.ceil(r); let best = null
  for (let a = -k; a <= k; a++) for (let b = -k; b <= k; b++) {
    const c = m.get((Math.round(u) + a) + ',' + (Math.round(w) + b)); if (!c) continue
    for (let i = 0; i < c.length; i += 6) { const e = (c[i] - u) ** 2 + (c[i + 1] - w) ** 2; if (e <= r * r && (!best || e < best.e)) best = { e, h: c[i + 2] } }
  }
  return best && { d: Math.sqrt(best.e), h: best.h }
}
/** La guarda sale «pared» mm más allá de los dientes: un punto del contorno está bien si queda a ≤ 3 mm (en planta) del escaneo. */
function distSup(p) { const F = marco(), d = v.res(p, F.o), c = cercanoSup(v.dot(d, F.a), v.dot(d, F.w), 6); return c ? c.d : Infinity }
/** Contorno desde puntos 3D (un trazo dibujado sobre la superior): se proyectan al plano oclusal, en orden. */
function contornoDe3D(puntos) {
  if (!Array.isArray(puntos) || puntos.length < 6) throw new Error('El contorno necesita al menos 6 puntos [x,y,z].')
  const F = marco(), uw = puntos.map((p) => { const d = v.res(p, F.o); return [v.dot(d, F.a), v.dot(d, F.w)] })
  // remuestreo a ~3 mm para que sean puntos de control
  const L = uw.reduce((s, p, i) => s + Math.hypot(p[0] - uw[(i + 1) % uw.length][0], p[1] - uw[(i + 1) % uw.length][1]), 0), n = Math.max(12, Math.round(L / 3)), out = []
  let i = 0, acc = 0
  for (let k = 0; k < n; k++) { const obj = (k * L) / n; for (;;) { const a = uw[i % uw.length], b = uw[(i + 1) % uw.length], d = Math.hypot(b[0] - a[0], b[1] - a[1]); if (acc + d >= obj || i > uw.length * 2) { const t = d ? (obj - acc) / d : 0; out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); break } acc += d; i++ } }
  // distancia de los puntos al escaneo superior (en el eje de inserción), para avisar si el trazo no estaba sobre él
  const lejos = puntos.filter((p) => distSup(p) > 3).length
  return { contorno: out, puntos_lejos_del_escaneo: lejos }
}

// ---------------------------------------------------------------- HTTP
const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
const cuerpo = (req) => new Promise((ok, mal) => { let b = ''; req.on('data', (d) => { b += d; if (b.length > 5e6) mal(new Error('Cuerpo demasiado grande')) }); req.on('end', () => { try { ok(b ? JSON.parse(b) : {}) } catch { mal(new Error('JSON no válido')) } }) })
const asegurar = () => { if (!S.C) { cargar({}); proponer() } }
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' }

const rutas = {
  'GET /api/health': () => ({ service: 'proca-guarda', listo: !!S.prop, ocupado: S.ocupado }),
  'POST /api/caso': async (a) => { cargar(a); return proponer() },
  'POST /api/proponer': async (a) => {
    asegurar()
    if (a.opciones) { M.validarOpciones(a.opciones); S.est.opciones = { ...S.est.opciones, ...a.opciones } }
    if (a.contorno === 'sugerir') S.est.contorno = null
    else if (Array.isArray(a.contorno)) { if (a.contorno.length < 6) throw new Error('El contorno necesita al menos 6 puntos'); S.est.contorno = a.contorno.map((p) => [+p[0], +p[1]]) }
    if (a.contorno3d) { const r = contornoDe3D(a.contorno3d); S.est.contorno = r.contorno; const out = proponer(); return { ...out, contorno_importado: { puntos: r.contorno.length, puntos_lejos_del_escaneo: r.puntos_lejos_del_escaneo } } }
    if (a.opciones?.bisagra === 'cbct' && !(S.est.condilos?.d && S.est.condilos?.i)) throw new Error('No hay cóndilos confirmados del CBCT. Usa guarda_cbct (proponer y luego confirmar).')
    return proponer()
  },
  'GET /api/estado': () => { asegurar(); return { paginaAbierta: Date.now() - S.ultimaPagina < 15000, ...resumen() } },
  'POST /api/validar': (a) => { asegurar(); const h = huella(); if (a.huella !== h) throw new Error('La propuesta cambió: vuelve a mirarla antes de validar.'); S.valid = { huella: h, por: 'humano en la página', cuando: new Date().toISOString(), nota: a.nota || null }; return resumen() },
  'POST /api/generar': (a) => generar(a),
  'POST /api/trazo/exportar': () => exportarTrazo(),
  'POST /api/cbct': async (a) => {
    asegurar()
    if (!S.C.cbct) throw new Error('Este caso no trae CBCT registrado a los escaneos (se necesita un caso del articulador con CBCT y registro).')
    if (a.accion === 'proponer') {
      const mont = M.montar(S.C, null), r = CB.proponerCondilos(S.C, mont.M)
      S.cbct = { estado: 'propuesto', resumen: r.resumen, condilosScan: r.condilosScan, sci: r.sci, vistas: r.png }
      return { ...r.resumen, siguiente: 'Enséñale la imagen al humano. Si los círculos caen en la cabeza de cada cóndilo, guarda_cbct accion: confirmar con confirmado:true. Si no, corrígelos en el articulador (pestaña CBCT) y vuelve a proponer.' }
    }
    if (a.accion === 'confirmar') {
      if (!S.cbct?.condilosScan) throw new Error('No hay cóndilos propuestos.')
      if (a.confirmado !== true) throw new Error('Pasa confirmado:true sólo si el humano vio la imagen y aprobó los cóndilos.')
      S.est.condilos = S.cbct.condilosScan; S.est.sci = S.cbct.sci; S.est.opciones = { ...S.est.opciones, bisagra: 'cbct' }; S.cbct.estado = 'confirmado por el humano'
      return proponer()
    }
    if (a.accion === 'quitar') { S.est.condilos = null; S.est.sci = null; S.est.opciones = { ...S.est.opciones, bisagra: 'promedio' }; if (S.cbct) S.cbct.estado = 'no se usa'; return proponer() }
    throw new Error('accion: proponer, confirmar o quitar')
  },
}

const srv = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), clave = `${req.method} ${u.pathname}`
  try {
    if (rutas[clave]) {
      // validar es de la persona en la página (encabezado propio: un sitio ajeno no pasa el preflight de CORS)
      if (clave === 'POST /api/validar' && req.headers['x-origen'] !== 'pagina') return json(res, 403, { error: 'La validación la hace una persona en la página.' })
      if (req.method === 'POST' && S.ocupado) return json(res, 409, { error: `Estoy calculando (${S.ocupado}). Espera unos segundos.` })
      const a = req.method === 'POST' ? await cuerpo(req) : {}
      if (req.method === 'POST') S.ocupado = u.pathname
      try { return json(res, 200, { ok: true, ...(await rutas[clave](a)) }) } finally { if (req.method === 'POST') S.ocupado = null }
    }
    if (u.pathname === '/api/vista') { asegurar(); const b = dibujar(u.searchParams.get('tipo') || 'contactos', { lado: u.searchParams.get('lado') || 'derecha', exc: u.searchParams.get('exc'), s: +u.searchParams.get('s') || 0 }); res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }); return res.end(b) }
    if (u.pathname === '/api/pose') { asegurar(); return json(res, 200, { M: poseInf(u.searchParams.get('exc'), +u.searchParams.get('s') || 0) }) }
    if (u.pathname.startsWith('/api/malla/')) {
      asegurar(); const k = u.pathname.slice(11).replace(/\.stl$/, '')
      const m = { superior: S.C.sup, inferior: S.C.inf, guarda: S.prop.g.malla }[k]; if (!m) return json(res, 404, { error: 'malla: superior, inferior o guarda' })
      res.writeHead(200, { 'Content-Type': 'model/stl', 'Cache-Control': 'no-store' }); return res.end(M.aSTL(m))
    }
    if (u.pathname === '/api/marco') { asegurar(); S.ultimaPagina = Date.now(); const F = marco(); return json(res, 200, { ...F, contorno: S.prop.contorno, cobertura: S.prop.opciones.cobertura, huella: huella() }) }
    // archivos de la página
    let f = u.pathname === '/' ? '/index.html' : u.pathname
    const base = f.startsWith('/vendor/') ? path.join(AQUI, '..', 'corona') : AQUI
    const ruta = path.join(base, path.normalize(f).replace(/^([/\\])+/, ''))
    if (!ruta.startsWith(base) || !existsSync(ruta) || /\.(json|stl)$/.test(ruta) || ruta.includes(`${path.sep}out${path.sep}`)) return json(res, 404, { error: 'no existe' })
    res.writeHead(200, { 'Content-Type': TIPOS[path.extname(ruta)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(readFileSync(ruta))
  } catch (e) { json(res, 400, { error: e.message }) }
})
srv.listen(PUERTO, '127.0.0.1', () => process.stderr.write(`PROCA Guarda en http://127.0.0.1:${PUERTO}\n`))
void copyFileSync
