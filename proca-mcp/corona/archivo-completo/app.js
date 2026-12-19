// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// PROCA Corona — escena, historia y taller (MVP). Datos sintéticos; sin pacientes.
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/OrbitControls.js'
import * as G from '/geometria.js'
import * as Mo from '/motor.js'
import * as E from '/escaneo.js'
import { acceleratedRaycast, MeshBVH } from '/vendor/three-mesh-bvh.js'

const { Vector3: V3 } = THREE
THREE.Mesh.prototype.raycast = acceleratedRaycast // los escaneos pesan cientos de miles de triángulos: el clic usa el BVH
const $ = (s, r = document) => r.querySelector(s)
const $$ = (s, r = document) => [...r.querySelectorAll(s)]
const f2 = (v, d = 2) => (v === null || v === undefined ? '—' : Number(v).toFixed(d))
const h = (tag, at = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(at)) { if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v) } kids.flat().forEach((c) => e.append(c?.nodeType ? c : document.createTextNode(c ?? ''))); return e }

// ───────────────────────── estado ─────────────────────────
const S = {
  tipo: 'corona', L: null, paso: 0, // 0 = historia, 1..4 taller
  activa: null, atravesar: true, sel: -1,
  margen: {}, // id → {controles:[], calc}
  pos: {}, // id → {dx,dy,dz,yaw,pitch,roll}
  corregir: {}, corona: {}, entrega: null,
  cap: 0, levante: 0, levanteMeta: 0, corte: false, historiaCorregir: true,
}
const POS0 = { dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, roll: 0 }

// ───────────────────────── render ─────────────────────────
const canvas = $('#lienzo')
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05
renderer.localClippingEnabled = true
const scene = new THREE.Scene()
scene.background = new THREE.Color('#ece7dd')
scene.fog = new THREE.Fog('#ece7dd', 90, 190)
const camera = new THREE.PerspectiveCamera(30, 1, 1, 400)
const controls = new OrbitControls(camera, canvas)
controls.enableDamping = true; controls.dampingFactor = 0.08; controls.minDistance = 8; controls.maxDistance = 90; controls.maxPolarAngle = Math.PI * 0.49
controls.autoRotateSpeed = 0.9
scene.add(new THREE.HemisphereLight('#fffaf0', '#b9ad98', 1.05))
const sol = new THREE.DirectionalLight('#fff4e2', 2.2)
sol.position.set(-22, 46, 30); sol.castShadow = true
sol.shadow.mapSize.set(2048, 2048); sol.shadow.camera.left = -45; sol.shadow.camera.right = 45; sol.shadow.camera.top = 45; sol.shadow.camera.bottom = -45; sol.shadow.camera.far = 140; sol.shadow.bias = -0.0004
scene.add(sol)
const relleno = new THREE.DirectionalLight('#dfe8ff', 0.5); relleno.position.set(30, 14, -22); scene.add(relleno)

const mesa = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshStandardMaterial({ color: '#d8cfbf', roughness: 0.92 }))
mesa.rotation.x = -Math.PI / 2; mesa.position.y = -12.01; mesa.receiveShadow = true; scene.add(mesa)

const grupo = { escena: new THREE.Group(), margen: new THREE.Group(), coronas: new THREE.Group(), extra: new THREE.Group(), crudo: new THREE.Group() }
Object.values(grupo).forEach((g) => scene.add(g))
const M = {
  yeso: new THREE.MeshStandardMaterial({ color: '#efe8d8', roughness: 0.85 }),
  encia: new THREE.MeshStandardMaterial({ color: '#e3a0a0', roughness: 0.62, transparent: true, opacity: 0.97, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
  diente: new THREE.MeshStandardMaterial({ color: '#f1e9d3', roughness: 0.42 }),
  munon: new THREE.MeshStandardMaterial({ color: '#a9b9cc', roughness: 0.5 }),
  ant: new THREE.MeshStandardMaterial({ color: '#8ea4c4', roughness: 0.4, transparent: true, opacity: 0.34, side: THREE.DoubleSide, depthWrite: false }),
  escaneo: new THREE.MeshStandardMaterial({ color: '#ece1ca', roughness: 0.6, side: THREE.DoubleSide }),
  corona: new THREE.MeshPhysicalMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.28, clearcoat: 0.7, clearcoatRoughness: 0.2, side: THREE.DoubleSide }),
  tubo: new THREE.MeshBasicMaterial({ color: '#0f8f7e' }),
  tuboFantasma: new THREE.MeshBasicMaterial({ color: '#0f8f7e', transparent: true, opacity: 0.28, depthTest: false }),
  raw: new THREE.LineBasicMaterial({ color: '#d98a0b', transparent: true, opacity: 0.85, depthTest: false }),
  peg: new THREE.MeshBasicMaterial({ color: '#0f8f7e' }),
  vol: new THREE.MeshBasicMaterial({ color: '#e8a317' }),
  selAnillo: new THREE.MeshBasicMaterial({ color: '#1d2430', depthTest: false, transparent: true, opacity: 0.9 }),
  talo: new THREE.LineBasicMaterial({ color: '#e8a317' }),
  tuboAnillo: new THREE.MeshBasicMaterial({ color: '#0f8f7e' }),
}
const corte = new THREE.Plane(new V3(0, 0, -1), 0)
const mallas = { munones: {}, naturales: {}, encia: null, ant: null, plinto: null, coronas: {} }
let esferas = [] // {mesh, hit}
const pickMunon = () => S.activa && mallas.munones[S.activa]

function limpiar(g) { while (g.children.length) { const c = g.children.pop(); c.traverse?.((o) => { o.geometry?.dispose?.() }) } }
function construirEscena() {
  if (S.L.tipo === 'escaneo') return construirEscenaEscaneo()
  limpiar(grupo.escena); limpiar(grupo.coronas); limpiar(grupo.margen)
  const L = S.L
  mallas.munones = {}; mallas.naturales = {}; mallas.coronas = {}
  const xs = L.tipo === 'puente3' ? 33 : 30
  const plinto = new THREE.Mesh(new THREE.BoxGeometry(xs * 2, 12, 28), M.yeso)
  plinto.position.set(0, -6.05, 0); plinto.castShadow = plinto.receiveShadow = true; grupo.escena.add(plinto); mallas.plinto = plinto
  mallas.encia = new THREE.Mesh(G.geometriaEncia(L), M.encia); mallas.encia.receiveShadow = true; mallas.encia.castShadow = true; grupo.escena.add(mallas.encia)
  for (const d of L.naturales) { const m = new THREE.Mesh(G.geometriaDiente(d), M.diente); m.castShadow = m.receiveShadow = true; m.userData = { tipo: 'vecino', id: d.id }; mallas.naturales[d.id] = m; grupo.escena.add(m) }
  for (const u of G.unidadesConMargen(L)) { const m = new THREE.Mesh(G.geometriaMunon(u), M.munon); m.castShadow = m.receiveShadow = true; m.userData = { tipo: 'muñón', id: u.id }; mallas.munones[u.id] = m; grupo.escena.add(m) }
  mallas.ant = new THREE.Mesh(G.geometriaAntagonista(L), M.ant); mallas.ant.visible = false; grupo.escena.add(mallas.ant)
  for (const u of L.unidades) { const g = new THREE.Group(); g.userData.id = u.id; grupo.coronas.add(g); mallas.coronas[u.id] = g }
}

function construirEscenaEscaneo() {
  limpiar(grupo.escena); limpiar(grupo.coronas); limpiar(grupo.margen)
  const L = S.L, u = L.unidades[0]
  mallas.munones = {}; mallas.naturales = {}; mallas.coronas = {}; mallas.plinto = null
  L.geoCanon.boundsTree = L.escaneo.bvh
  const arc = new THREE.Mesh(L.geoCanon, M.escaneo); arc.castShadow = arc.receiveShadow = true; arc.userData = { tipo: 'escaneo' }; grupo.escena.add(arc); mallas.encia = arc
  // el muñón, aparte: sirve para el clic («atravesar estructuras») y se resalta sobre la malla
  const p = L.geoCanon.attributes.position, ix = L.geoCanon.index.array, caras = [], q = new V3()
  for (let f = 0; f < ix.length; f += 3) { q.set(0, 0, 0); for (let k = 0; k < 3; k++) { q.x += p.getX(ix[f + k]) / 3; q.y += p.getY(ix[f + k]) / 3; q.z += p.getZ(ix[f + k]) / 3 } if (L.escaneo.enMunon(q)) caras.push(ix[f], ix[f + 1], ix[f + 2]) }
  const gd = new THREE.BufferGeometry(); gd.setAttribute('position', p); gd.setAttribute('normal', L.geoCanon.attributes.normal); gd.setIndex(caras)
  const die = new THREE.Mesh(gd, new THREE.MeshStandardMaterial({ color: '#9fb4cc', roughness: 0.5, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })); die.userData = { tipo: 'muñón', id: u.id }; mallas.munones[u.id] = die; grupo.escena.add(die)
  if (L.geoAntCanon) { L.geoAntCanon.boundsTree = L.escaneo.antBvh; mallas.ant = new THREE.Mesh(L.geoAntCanon, M.ant) } else { const vacia = new THREE.BufferGeometry(); vacia.setAttribute('position', new THREE.Float32BufferAttribute([], 3)); vacia.setIndex([]); mallas.ant = new THREE.Mesh(vacia, M.ant) }
  mallas.ant.visible = false; grupo.escena.add(mallas.ant)
  for (const un of L.unidades) { const g = new THREE.Group(); g.userData.id = un.id; grupo.coronas.add(g); mallas.coronas[un.id] = g }
}

// ───────────────────────── margen ─────────────────────────
const unidad = (id) => S.L.unidades.find((u) => u.id === id)
const margenDe = (id) => (S.margen[id] ||= { controles: [], calc: null })
const posDe = (id) => (S.pos[id] ||= { ...POS0 })

function recalcularMargen(id, { dibujar = true } = {}) {
  const m = margenDe(id)
  m.calc = G.calcularMargen(S.L, unidad(id), m.controles)
  if (dibujar) dibujarMargen()
  return m.calc
}

function dibujarMargen() {
  limpiar(grupo.margen); esferas = []
  for (const u of G.unidadesConMargen(S.L)) {
    const m = margenDe(u.id), activa = u.id === S.activa
    if (S.paso === 3 && m.calc) { // en posición sólo se muestra el anillo
      grupo.margen.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(m.calc.final, true), 240, 0.07, 6, true), M.tuboAnillo)); continue
    }
    if (S.paso !== 2 && S.paso !== 0 || (S.paso === 0 && !S.mostrarMargenHistoria)) { if (S.paso !== 1) continue }
    if (m.calc) {
      const curva = new THREE.CatmullRomCurve3(m.calc.final, true)
      const tubo = new THREE.Mesh(new THREE.TubeGeometry(curva, 240, activa ? 0.075 : 0.05, 6, true), M.tubo); grupo.margen.add(tubo)
      if (activa) { const f = new THREE.Mesh(new THREE.TubeGeometry(curva, 240, 0.075, 6, true), M.tuboFantasma); f.renderOrder = 5; grupo.margen.add(f) }
      if (activa && m.controles.some((c) => c.modo === 'volando')) { const ln = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(m.calc.raw), M.raw); ln.renderOrder = 6; grupo.margen.add(ln) }
    }
    if (!activa) continue
    m.controles.forEach((c, i) => {
      const p = new V3(...c.p), vol = c.modo === 'volando', sel = i === S.sel
      const s = new THREE.Mesh(new THREE.SphereGeometry(sel ? 0.3 : 0.22, 18, 12), vol ? M.vol : M.peg); s.position.copy(p); s.renderOrder = 8
      s.material = (vol ? M.vol : M.peg).clone(); s.material.depthTest = false
      grupo.margen.add(s)
      const hit = new THREE.Mesh(new THREE.SphereGeometry(0.5, 8, 6), new THREE.MeshBasicMaterial({ visible: false })); hit.position.copy(p); hit.userData.i = i; grupo.margen.add(hit)
      esferas.push(hit)
      if (sel) { const r = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.035, 8, 28), M.selAnillo); r.position.copy(p); r.renderOrder = 9; r.userData.billboard = true; grupo.margen.add(r) }
      if (c.revisar && !c.visto) { const rr = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.05, 8, 28), new THREE.MeshBasicMaterial({ color: '#d23a2f', depthTest: false })); rr.position.copy(p); rr.renderOrder = 9; rr.userData.billboard = true; grupo.margen.add(rr) }
      if (vol) { const q = G.snapMunon(u, p); grupo.margen.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([p, q]), M.talo)); const q2 = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), M.peg); q2.position.copy(q); grupo.margen.add(q2) }
    })
  }
}

// ───────────────────────── coronas ─────────────────────────
function anilloDe(id) {
  const u = unidad(id)
  if (u.clase === 'póntico') return G.anilloPontico(S.L, u)
  const m = margenDe(id)
  return m.calc ? G.anilloMargen(m.calc.final, 96, u) : null
}
function reconstruirCorona(id, { anillo } = {}) {
  const u = unidad(id), g = mallas.coronas[id]
  limpiar(g)
  const ring = anillo || anilloDe(id)
  if (!ring) { S.corona[id] = null; return null }
  const r = G.construirCorona(S.L, u, ring, posDe(id), { corregir: !!S.corregir[id] })
  const mesh = new THREE.Mesh(r.geometria, M.corona); mesh.castShadow = mesh.receiveShadow = true
  mesh.material = M.corona
  g.add(mesh); g.userData.mesh = mesh
  S.corona[id] = r
  if (S.paso === 3) refrescarMarcas()
  return r
}
function refrescarMarcas() { limpiar(grupo.margen); dibujarMargen(); S.L.unidades.forEach((q) => { if (S.corona[q.id]) marcarCriticos(q.id) }) }
const listaPilares = () => G.unidadesConMargen(S.L)
// una pared fina junto al margen casi siempre viene de una esfera mal puesta: se nombra la más cercana
function avisosDe(id) {
  const r = S.corona[id]; if (!r) return []
  return r.avisos.map((a) => {
    if (a.id !== 'pared' || !r.paredPunto) return a.texto
    let bi = -1, bd = 1e9; margenDe(id).controles.forEach((c, i) => { const d = new V3(...c.p).distanceTo(r.paredPunto); if (d < bd) { bd = d; bi = i } })
    return bi >= 0 && bd < 2.5 ? a.texto + ' · cerca de la esfera ' + (bi + 1) + ' del margen: revísala' : a.texto
  })
}

function marcarCriticos(id, grupoDestino = grupo.margen) {
  const r = S.corona[id]; if (!r) return
  const dy = mallas.coronas[id].position.y
  for (const c of r.criticos || []) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.42, 14, 10), new THREE.MeshBasicMaterial({ color: c.id.startsWith('abierto') ? '#d98a0b' : '#d23a2f', transparent: true, opacity: 0.9, depthTest: false }))
    m.position.copy(c.p); m.position.y += dy; m.renderOrder = 10; grupoDestino.add(m)
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.85, 0.05, 8, 32), m.material.clone()); ring.position.copy(m.position); ring.renderOrder = 10; ring.userData.billboard = true; grupoDestino.add(ring)
  }
}
// ───────────────────────── cámara ─────────────────────────
const vistaObj = { pos: new V3(26, 20, 34), tgt: new V3(0, 3, 0) }
let anim = null
function moverCamara(pos, tgt, instante = false) {
  if (instante) { camera.position.copy(pos); controls.target.copy(tgt); camera.lookAt(tgt); controls.update(); anim = null; return }
  anim = { p0: camera.position.clone(), t0: controls.target.clone(), p1: pos.clone(), t1: tgt.clone(), k: 0 }
}
function enfocar(id, instante = false) {
  const u = id ? unidad(id) : null
  if (!u && S.L.tipo === 'escaneo') return moverCamara(new V3(40, 32, 56), new V3(0, 3.5, 0), instante)
  if (!u) return moverCamara(S.L.tipo === 'puente3' ? new V3(46, 34, 66) : new V3(34, 26, 52), new V3(0, 3, 0), instante)
  moverCamara(new V3(u.cx + 9, 19, u.cz + 25), new V3(u.cx, 2.6, u.cz), instante)
}
function ajustarTamano() {
  const W = innerWidth, Hh = innerHeight, movil = W <= 900, ch = movil ? Math.round(Hh * 0.46) : Hh
  renderer.setSize(W, ch, false); canvas.style.height = ch + 'px'
  camera.aspect = W / ch
  const desp = movil ? 0 : Math.min(234, W * 0.2)
  if (desp) camera.setViewOffset(W, ch, -desp, 0, W, ch); else camera.clearViewOffset()
  camera.updateProjectionMatrix()
}

// ───────────────────────── etiquetas de la historia ─────────────────────────
const cont = $('#etiquetas'), etqs = new Map()
function etiqueta(clave, texto, getP) { if (!etqs.has(clave)) { const e = h('div', { class: 'etq' }, texto); cont.append(e); etqs.set(clave, { e, getP, on: false }) } return etqs.get(clave) }
function etiquetasVisibles(set) { etqs.forEach((v, k) => { v.on = set.includes(k); v.e.classList.toggle('on', v.on) }) }
function posEtiquetas() {
  const r = canvas.getBoundingClientRect()
  etqs.forEach((v) => { if (!v.on) return; const p = v.getP().clone().project(camera); v.e.style.left = ((p.x + 1) / 2) * r.width + r.left + 'px'; v.e.style.top = ((1 - p.y) / 2) * r.height + r.top + 'px' })
}
function prepararEtiquetas() {
  etqs.forEach((v) => v.e.remove()); etqs.clear()
  const u = S.L.unidades.find((x) => x.clase === 'pilar') || S.L.unidades[0]
  etiqueta('corona', 'Corona', () => new V3(u.cx - 1.2, 7.7 + S.levante, u.cz + 1.5))
  etiqueta('munon', 'Muñón preparado', () => new V3(u.cx + 2.4, 4.2, u.cz + 3.4))
  etiqueta('margen', 'Margen', () => new V3(u.cx + u.a * 0.4 + 2.6, 1.0, u.cz + u.b * 0.95))
  const v1 = S.L.naturales.find((d) => d.id === u.vec?.m) || S.L.naturales[0], v2 = S.L.naturales.find((d) => d.id === u.vec?.d) || S.L.naturales.at(-1)
  etiqueta('vecino1', 'Vecino ' + v1.id, () => new V3(v1.cx, 6.5, v1.cz + 2))
  etiqueta('vecino2', 'Vecino ' + v2.id, () => new V3(v2.cx, 6.3, v2.cz + 2))
  etiqueta('ant', 'Antagonista', () => new V3(u.cx + 4, 10.1, u.cz + 3.5))
  etiqueta('gap', 'Cemento 0.08 mm', () => new V3(u.cx + 3.5, 3.1, 0))
  etiqueta('prox', 'Contacto proximal', () => new V3(u.cx - 5.5, 4.2, u.cz + 1))
  etiqueta('ocl', 'Espacio oclusal', () => new V3(u.cx + 0.2, 8.3, 0))
  etiqueta('pared', 'Pared mínima', () => new V3(u.cx - 3.6, 6.4, 0))
}

// ───────────────────────── historia ─────────────────────────
const FALLOS = [
  { id: 'margen', titulo: 'Margen volando', texto: 'El margen quedó en el aire: la pieza no cierra contra el muñón.', pos: {}, margenFlota: true },
  { id: 'vecino', titulo: 'Choca con el vecino', texto: 'La corona invade al vecino: el contacto proximal no deja entrar la pieza.', pos: { dx: -1.1 } },
  { id: 'oclusal', titulo: 'Sin espacio oclusal', texto: 'Demasiado alta: el paciente muerde antes que el resto de la arcada.', pos: { dy: 1.5 } },
  { id: 'abierto', titulo: 'Contacto abierto', texto: 'Demasiado angosta: se mete comida entre ambas piezas.', pos: { dx: 0.5 }, chico: true },
]
let falloIdx = 0, falloTimer = null

function coronaHistoria({ pos = {}, corregir = false } = {}) {
  const u = S.L.unidades[0]
  S.pos[u.id] = { ...POS0, ...pos }; S.corregir[u.id] = corregir
  const ring = G.margenVerdadero(u, 96)
  return reconstruirCorona(u.id, { anillo: ring })
}
function pintarEspaciosHistoria() {
  const r = S.corona[S.L.unidades[0].id]; if (!r) return
  const m = r.metricas, cont2 = $('#espaciosHistoria')
  const d = (v, t) => h('div', { class: 'dato' }, h('b', {}, v), h('span', {}, t))
  cont2.replaceChildren(d(f2(G.MATERIAL.cementoMm) + ' mm', 'espacio de cemento entre muñón y corona'), d(f2(Math.max(0, m.contactoMesialMm)) + ' / ' + f2(Math.max(0, m.contactoDistalMm)) + ' mm', 'contacto mesial / distal con los vecinos'), d(f2(m.espacioOclusalMm) + ' mm', 'espacio libre sobre la corona hasta el antagonista'), d(f2(m.paredMinMm) + ' mm', 'pared más delgada (mínimo ' + G.MATERIAL.paredMinMm + ')'))
}
function mostrarFallo(f, res) {
  const box = f.box, r = res
  const graves = r.avisos.filter((a) => a.grave).length
  box.className = 'fallo ' + (r.avisos.length ? (graves ? 'mal' : 'aviso') : '')
  $('b', box).textContent = r.avisos.length ? '✕' : '✓'
  $('span', box).textContent = f.texto
}
function ciclo() {
  if (S.cap !== 3) return
  const f = FALLOS[falloIdx % FALLOS.length]; falloIdx++
  const u = S.L.unidades[0]
  grupo.margen.visible = true
  if (f.margenFlota) {
    S.pos[u.id] = { ...POS0 }; S.corregir[u.id] = false
    const ring = G.margenVerdadero(u, 96).map((p, i) => p.clone().add(new V3(0, 0.9 * Math.max(0, Math.sin((i / 96) * Math.PI * 2 - 0.5)) + 0.2, 0)))
    const r = reconstruirCorona(u.id, { anillo: ring })
    limpiar(grupo.margen)
    grupo.margen.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ring, true), 200, 0.09, 6, true), new THREE.MeshBasicMaterial({ color: '#d98a0b' })))
    grupo.margen.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(G.margenVerdadero(u, 96), true), 200, 0.06, 6, true), M.tubo))
    $('#falloHistoria').className = 'fallo mal'; $('#falloHistoria b').textContent = '✕'; $('#falloHistoria span').textContent = f.titulo + '. ' + f.texto
    void r
  } else {
    limpiar(grupo.margen)
    const r = coronaHistoria({ pos: f.pos })
    // «contacto abierto» se logra encogiendo las paredes con un margen más chico
    let fin = r
    if (f.chico) { const ring = G.margenVerdadero(u, 96).map((p) => new V3(u.cx + (p.x - u.cx) * 0.9, p.y, u.cz + (p.z - u.cz) * 0.97)); S.pos[u.id] = { ...POS0 }; fin = reconstruirCorona(u.id, { anillo: ring }) }
    const hay = fin.avisos.length
    marcarCriticos(u.id)
    $('#falloHistoria').className = 'fallo ' + (hay ? 'mal' : 'aviso'); $('#falloHistoria b').textContent = hay ? '✕' : '!'
    $('#falloHistoria span').textContent = f.titulo + '. ' + f.texto + (fin.avisos.length ? ' — ' + fin.avisos.slice(0, 3).map((x) => x.texto).join(' · ') : '')
  }
  dibujar()
}
function aplicarCapitulo(c) {
  if (S.paso !== 0 || S.cap === c && S.__ya) { /* idempotente */ }
  S.cap = c; S.__ya = true
  clearInterval(falloTimer); falloTimer = null
  const u = S.L.unidades[0]
  limpiar(grupo.margen)
  S.levanteMeta = 0; S.corte = false; mallas.ant.visible = false; M.encia.opacity = 0.97
  controls.autoRotate = c === 0
  let etq = []
  if (c === 0) { coronaHistoria({ corregir: true }); enfocar(null) ; moverCamara(new V3(38, 28, 52), new V3(0, 3, 0)) }
  if (c === 1) { coronaHistoria({ corregir: true }); S.levanteMeta = 9.5; etq = ['corona', 'munon', 'margen', 'vecino1', 'vecino2', 'ant']; mallas.ant.visible = true; moverCamara(new V3(46, 30, 60), new V3(0, 8, 0)); S.mostrarMargenHistoria = true; limpiar(grupo.margen); grupo.margen.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(G.margenVerdadero(u, 96), true), 200, 0.09, 6, true), M.tubo)) }
  if (c === 2) { coronaHistoria({ corregir: true }); pintarEspaciosHistoria(); S.corte = true; mallas.ant.visible = true; etq = ['gap', 'prox', 'ocl', 'pared']; moverCamara(new V3(2.5, 7.5, 44), new V3(0, 4.6, 0)) }
  if (c === 3) { mallas.ant.visible = true; moverCamara(new V3(30, 20, 42), new V3(0, 4.4, 0)); ciclo(); falloTimer = setInterval(ciclo, 2600) }
  if (c === 4) { S.historiaCorregir = true; aplicarCorreccionHistoria(true); mallas.ant.visible = true; moverCamara(new V3(34, 24, 48), new V3(0, 4, 0)) }
  etiquetasVisibles(etq)
  aplicarCorte()
  dibujar()
}
function aplicarCorreccionHistoria(con) {
  S.historiaCorregir = con
  const u = S.L.unidades[0]
  limpiar(grupo.margen)
  const r = coronaHistoria({ pos: { dx: -0.9, dy: 1.1, yaw: 4 }, corregir: con })
  const box = $('#resultadoCorreccion'), graves = r.avisos.filter((a) => a.grave).length
  box.className = 'fallo ' + (r.avisos.length ? (graves ? 'mal' : 'aviso') : '')
  $('b', box).textContent = r.avisos.length ? '✕' : '✓'
  $('span', box).textContent = r.avisos.length ? r.avisos.map((a) => a.texto).join(' · ') : 'Sin interferencias, contactos cerrados y espacio oclusal ≥ ' + G.MATERIAL.oclusalMinMm + ' mm.' + (r.informe.ajustes.proximal + r.informe.ajustes.oclusal + r.informe.ajustes.contacto ? ' El LLM recortó y ajustó ' + (r.informe.ajustes.proximal + r.informe.ajustes.oclusal + r.informe.ajustes.contacto) + ' puntos.' : '')
  $$('[data-corregir]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.corregir === (con ? '1' : '0'))))
  dibujar()
}
function aplicarCorte() {
  const on = S.corte
  corte.constant = 0
  const set = (mat) => { mat.clippingPlanes = on ? [corte] : null; mat.clipShadows = true; mat.side = on || mat === M.corona ? THREE.DoubleSide : THREE.FrontSide; mat.needsUpdate = true }
  ;[M.corona, M.munon, M.diente, M.ant, M.yeso].forEach(set)
  M.encia.clippingPlanes = on ? [corte] : null; M.encia.needsUpdate = true
  limpiar(grupo.extra)
  if (on) { // contorno de la sección z = 0 de cada malla, para leer los espacios
    const u = S.L.unidades[0], listas = [[mallas.coronas[u.id].userData.mesh?.geometry, '#1d2430', S.levante], [mallas.munones[u.id].geometry, '#2d5b9a', 0], [mallas.encia.geometry, '#b85c5c', 0], [mallas.ant.geometry, '#5b7aa8', 0]]
    for (const id of [u.vec?.m, u.vec?.d]) if (id && mallas.naturales[id]) listas.push([mallas.naturales[id].geometry, '#8a7d5a', 0])
    listas.forEach(([g, col, dy]) => { if (!g) return; const m = new THREE.Mesh(cintaCorte(g, 0.055), new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide, depthTest: false })); m.position.y = dy; m.renderOrder = 7; grupo.extra.add(m) })
  }
}
// contorno (cinta) de la intersección de una malla con el plano z = 0
function cintaCorte(geo, w) {
  const p = geo.attributes.position, ix = geo.index.array, pos = [], q = []
  for (let k = 0; k < ix.length; k += 3) {
    q.length = 0
    for (let s = 0; s < 3; s++) {
      const a = ix[k + s], b = ix[k + ((s + 1) % 3)], za = p.getZ(a), zb = p.getZ(b)
      if ((za < 0) !== (zb < 0)) { const t = za / (za - zb); q.push([p.getX(a) + t * (p.getX(b) - p.getX(a)), p.getY(a) + t * (p.getY(b) - p.getY(a))]) }
    }
    if (q.length !== 2) continue
    const [A, B] = q, dx = B[0] - A[0], dy = B[1] - A[1], l = Math.hypot(dx, dy) || 1, nx = (-dy / l) * w, ny = (dx / l) * w
    pos.push(A[0] + nx, A[1] + ny, 0.01, A[0] - nx, A[1] - ny, 0.01, B[0] + nx, B[1] + ny, 0.01, B[0] + nx, B[1] + ny, 0.01, A[0] - nx, A[1] - ny, 0.01, B[0] - nx, B[1] - ny, 0.01)
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); return g
}

// ───────────────────────── bucle ─────────────────────────
let ultimo = performance.now()
function dibujar() {
  const now = performance.now(), dt = Math.min(0.05, (now - ultimo) / 1000); ultimo = now
  S.levante += (S.levanteMeta - S.levante) * Math.min(1, dt * 6)
  if (Math.abs(S.levanteMeta - S.levante) < 0.02) S.levante = S.levanteMeta
  for (const id in mallas.coronas) mallas.coronas[id].position.y = S.levante
  if (anim) { anim.k = Math.min(1, anim.k + dt * 1.6); const e = G.smooth(anim.k); camera.position.lerpVectors(anim.p0, anim.p1, e); controls.target.lerpVectors(anim.t0, anim.t1, e); if (anim.k >= 1) anim = null }
  grupo.margen.children.forEach((c) => { if (c.userData.billboard) c.quaternion.copy(camera.quaternion) })
  controls.update()
  renderer.render(scene, camera)
  posEtiquetas()
}
let enBucle = true
function bucle() { if (enBucle) dibujar(); requestAnimationFrame(bucle) }

// ───────────────────────── interacción: margen ─────────────────────────
const ray = new THREE.Raycaster()
let arrastre = null, down = null
function ndc(e) { const r = canvas.getBoundingClientRect(); return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1) }
function objetivosPick() {
  if (S.atravesar) return [pickMunon()]
  if (S.L.tipo === 'escaneo') return [pickMunon(), mallas.encia]
  return [pickMunon(), mallas.encia, ...Object.values(mallas.naturales), ...Object.values(mallas.munones).filter((m) => m !== pickMunon())]
}
function golpe(e) {
  ray.setFromCamera(ndc(e), camera)
  const hs = ray.intersectObjects(objetivosPick().filter(Boolean), false)
  if (!hs.length) return null
  const o = hs[0].object
  if (S.L.tipo === 'escaneo') return { p: hs[0].point, sup: S.L.escaneo.enMunon(hs[0].point) ? 'muñón' : 'encía' }
  return { p: hs[0].point, sup: o === mallas.encia ? 'encía' : o.userData.tipo === 'vecino' ? 'vecino' : 'muñón' }
}
canvas.addEventListener('pointerdown', (e) => {
  if (S.paso !== 2 || e.button !== 0) return
  const u = unidad(S.activa); if (!u) return
  ray.setFromCamera(ndc(e), camera)
  grupo.margen.updateMatrixWorld(true) // las esferas recién creadas aún no han pasado por el render
  const hs = ray.intersectObjects(esferas, false)
  if (hs.length) {
    const i = hs[0].object.userData.i; S.sel = i; if (margenDe(S.activa).controles[i]) margenDe(S.activa).controles[i].visto = true
    arrastre = { i, plano: new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new V3()), new V3(...margenDe(S.activa).controles[i].p)) }
    controls.enabled = false; canvas.setPointerCapture(e.pointerId); dibujarMargen(); panelMargenRefrescar(); e.preventDefault()
  } else down = { x: e.clientX, y: e.clientY }
})
canvas.addEventListener('pointermove', (e) => {
  if (!arrastre) return
  const m = margenDe(S.activa), c = m.controles[arrastre.i]
  if (c.modo === 'pegada') {
    const g = golpe(e); if (!g) return
    c.p = g.p.toArray(); c.sup = g.sup
  } else {
    ray.setFromCamera(ndc(e), camera)
    const q = new V3(); if (!ray.ray.intersectPlane(arrastre.plano, q)) return
    c.p = q.toArray(); c.sup = 'aire'
  }
  recalcularMargen(S.activa)
  dibujar()
})
canvas.addEventListener('pointerup', (e) => {
  if (arrastre) { arrastre = null; controls.enabled = true; try { canvas.releasePointerCapture(e.pointerId) } catch {} panelMargenRefrescar(); empujarEstado(); return }
  if (down && S.paso === 2 && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) {
    const g = golpe(e)
    if (g) agregarPunto(g.p.toArray(), 'pegada', g.sup)
  }
  down = null
})
canvas.addEventListener('dblclick', (e) => {
  if (S.paso !== 2) return
  ray.setFromCamera(ndc(e), camera)
  grupo.margen.updateMatrixWorld(true)
  const hs = ray.intersectObjects(esferas, false)
  if (hs.length) alternarModo(hs[0].object.userData.i)
})
canvas.addEventListener('contextmenu', (e) => {
  if (S.paso !== 2) return
  ray.setFromCamera(ndc(e), camera)
  grupo.margen.updateMatrixWorld(true)
  const hs = ray.intersectObjects(esferas, false)
  if (hs.length) { e.preventDefault(); quitarPunto(hs[0].object.userData.i) }
})
addEventListener('keydown', (e) => {
  if (S.paso !== 2 || S.sel < 0 || /INPUT|TEXTAREA/.test(document.activeElement?.tagName)) return
  if (e.key === 'Delete' || e.key === 'Backspace') { quitarPunto(S.sel); e.preventDefault() }
  if (e.key === 'v' || e.key === 'V') alternarModo(S.sel)
})

function agregarPunto(p, modo = 'pegada', sup = 'muñón', insertar = true) {
  const m = margenDe(S.activa), c = { p, modo, sup }
  if (m.controles.length >= 3 && insertar) {
    let bi = 0, bd = 1e9
    m.controles.forEach((a, i) => {
      const A = new V3(...a.p), B = new V3(...m.controles[(i + 1) % m.controles.length].p), P = new V3(...p), AB = B.clone().sub(A), t = G.clamp(P.clone().sub(A).dot(AB) / (AB.lengthSq() || 1), 0, 1), d = A.clone().addScaledVector(AB, t).distanceTo(P)
      if (d < bd) { bd = d; bi = i }
    })
    m.controles.splice(bi + 1, 0, c); S.sel = bi + 1
  } else { m.controles.push(c); S.sel = m.controles.length - 1 }
  recalcularMargen(S.activa); panelMargenRefrescar(); empujarEstado(); dibujar()
}
function quitarPunto(i) { const m = margenDe(S.activa); m.controles.splice(i, 1); S.sel = -1; recalcularMargen(S.activa); panelMargenRefrescar(); empujarEstado(); dibujar() }
function alternarModo(i) {
  const m = margenDe(S.activa), c = m.controles[i]; if (!c) return
  c.modo = c.modo === 'pegada' ? 'volando' : 'pegada'
  if (c.modo === 'pegada') { c.p = G.snapMunon(unidad(S.activa), new V3(...c.p)).toArray(); c.sup = 'muñón' }
  recalcularMargen(S.activa); panelMargenRefrescar(); empujarEstado(); dibujar()
}
async function sugerir(id) { // el sistema vuelve a calcular el margen de ese pilar
  await empujarCaso(true)
  const r = await fetch('/api/margen', { method: 'POST', headers: J, body: JSON.stringify({ accion: 'sugerir', unidad: id }) }), j = await r.json()
  if (!r.ok) throw new Error(j.error)
  await cargarCaso(); S.sel = -1
  return j.unidades.find((u) => u.od === id).esferas
}

// ───────────────────────── paneles del taller ─────────────────────────
const panel = $('#panel')
function verif(items) { return h('ul', { class: 'verif' }, items.map((i) => h('li', {}, h('span', { class: 'p ' + (i.e || '') }, i.e === 'mal' ? '✕' : i.e === 'aviso' ? '!' : i.e === 'nada' ? '' : '✓'), h('div', {}, i.t, i.s ? h('small', {}, i.s) : '')))) }
function pilaresListos() { return listaPilares().every((u) => (margenDe(u.id).controles.length >= 6) && margenDe(u.id).calc) }
function setPaso(p) {
  const previo = S.paso
  if (previo === 0 && p > 0) for (const id in S.corona) S.corona[id] = null // la historia no contamina el taller
  S.paso = p
  document.body.className = p ? 'modo-taller' : 'modo-historia'
  controls.enabled = p > 0; controls.autoRotate = false
  clearInterval(falloTimer); falloTimer = null; etiquetasVisibles([])
  mallas.ant.visible = p === 1 || p === 3; S.corte = false; S.levanteMeta = 0; aplicarCorte()
  M.encia.opacity = p === 2 && S.atravesar ? 0.5 : p === 3 ? 0.9 : 0.97
  if (p === 2 && !S.activa) S.activa = listaPilares()[0].id
  for (const id in mallas.coronas) mallas.coronas[id].visible = p >= 3
  for (const id in mallas.munones) mallas.munones[id].visible = true
  if (p >= 3) { for (const u of S.L.unidades) { reconstruirCorona(u.id) } }
  $$('#pasos li').forEach((li) => { const n = +li.dataset.p; li.classList.toggle('on', n === p); li.classList.toggle('hecho', n < p); $('button', li).disabled = n > 2 && !pilaresListos() && n > p })
  if (p === 2 || p === 1) enfocar(p === 2 ? S.activa : null); else if (p >= 3) moverCamara(new V3(26, 20, 40), new V3(S.L.tipo === 'puente3' ? 0.3 : 0, 4.5, 0))
  dibujarMargen(); if (p === 3) refrescarMarcas(); pintarPanel(); dibujar()
}
function pintarPanel() { ({ 1: panelMalla, 2: panelMargen, 3: panelPosicion, 4: panelEntrega })[S.paso]?.() }

function panelMalla() {
  if (S.modo === 'escaneo') return panelEscaneo()
  const nT = (g) => (g.index ? g.index.count / 3 : g.attributes.position.count / 3)
  const L = S.L
  const tris = Object.values(mallas.munones).concat(Object.values(mallas.naturales), [mallas.encia, mallas.ant]).reduce((a, m) => a + nT(m.geometry), 0)
  const pil = listaPilares()
  panel.replaceChildren(
    conmutador(),
    h('h3', {}, '¿Qué vas a diseñar?'),
    h('div', { class: 'fila' }, h('button', { class: 'chip', 'aria-pressed': String(S.tipo === 'corona'), onclick: () => cambiarTipo('corona') }, 'Corona · 1 unidad'), h('button', { class: 'chip', 'aria-pressed': String(S.tipo === 'puente3'), onclick: () => cambiarTipo('puente3') }, 'Fijo · 3 unidades')),
    h('p', { class: 'nota' }, 'El hub resuelve coronas y fijos de hasta 3 unidades. Más allá se trata como caso de diseño asistido.'),
    h('h3', {}, 'La malla llega lista desde Ops'),
    verif([
      { t: 'Orden de demostración', s: 'PO-DEMO · datos sintéticos, sin paciente' },
      { t: 'Arcada, antagonista y vecinos en un solo marco', s: `${Math.round(tris).toLocaleString('es-MX')} triángulos · alineadas` },
      { t: 'Muñón segmentado y preparado', s: pil.map((u) => `OD ${u.id}: ${f2(u.a * 2 + 0.9, 1)} × ${f2(u.b * 2 + 0.9, 1)} mm`).join(' · ') },
      { t: 'Vecinos y antagonista identificados', s: L.naturales.map((d) => d.id).join(', ') + ' · antagonista inferior/superior' },
    ]),
    h('p', { class: 'nota' }, 'En producción esta entrega la hace el MCP de Ops (alineación y preparación); aquí la anatomía es procedural.'),
    h('button', { class: 'boton principal', onclick: () => proponerDesdePagina() }, 'El sistema calcula la propuesta →'),
    h('p', { class: 'nota' }, 'Calcula el margen y la posición de cada unidad y te dice qué debes mirar. Nada se entrega sin tu validación.'),
  )
}

function panelMargenRefrescar() { if (S.paso === 2) panelMargen() }
function panelMargen() {
  const u = unidad(S.activa), m = margenDe(S.activa), c = m.calc
  const pil = listaPilares()
  const lista = h('div', { class: 'puntos' }, m.controles.map((p, i) => h('div', { class: 'pto' + (i === S.sel ? ' sel' : ''), onclick: () => { S.sel = i; p.visto = true; dibujarMargen(); dibujar(); empujarCaso(); panelMargenRefrescar() } },
    h('i', {}, i + 1), h('span', { class: 'mono' }, (p.sup === 'aire' ? 'en el aire' : 'sobre ' + p.sup + (p.sup !== 'muñón' ? ' ⚠' : '')) + (p.revisar && !p.visto ? ' · revisar' : '')),
    h('button', { class: 'modo' + (p.modo === 'volando' ? ' v' : ''), title: 'Pegada = se ajusta a la superficie. Volando = el spline pasa por aquí sin pegarse.', onclick: (e) => { e.stopPropagation(); alternarModo(i) } }, p.modo === 'volando' ? 'volando' : 'pegada'),
    h('button', { class: 'x', onclick: (e) => { e.stopPropagation(); quitarPunto(i) }, 'aria-label': 'Quitar punto' }, '×'))))
  panel.replaceChildren(
    pil.length > 1 ? h('div', { class: 'tabs' }, pil.map((q) => h('button', { class: 'chip', 'aria-pressed': String(q.id === S.activa), onclick: () => { S.activa = q.id; S.sel = -1; enfocar(q.id); dibujarMargen(); dibujar(); panelMargen() } }, 'Pilar ' + q.id + (margenDe(q.id).controles.length >= 6 ? ' ✓' : '')))) : '',
    h('p', {}, h('b', {}, 'Traza el margen de OD ' + S.activa + '. '), 'Toca el muñón para añadir esferas; el spline cerrado pasa por todas. Arrastra una esfera para moverla.'),
    h('div', { class: 'fila' },
      h('button', { class: 'boton sec', onclick: async () => { try { const n = await sugerir(S.activa); aviso(n + ' esferas propuestas; mira las marcadas en rojo') } catch (e) { aviso(e.message) } } }, 'Recalcular propuesta'),
      h('button', { class: 'boton sec', onclick: () => { m.controles = []; m.calc = null; S.sel = -1; dibujarMargen(); dibujar(); empujarEstado(); panelMargen() } }, 'Limpiar'),
      h('label', { class: 'sw' }, h('input', { type: 'checkbox', checked: S.atravesar, onchange: (e) => { S.atravesar = e.target.checked; M.encia.opacity = S.atravesar ? 0.5 : 0.97; dibujar(); panelMargen() } }), 'Atravesar estructuras')),
    h('p', { class: 'nota' }, S.atravesar ? 'La encía y los vecinos no estorban: el clic llega al muñón aunque esté tapado.' : 'Con la opción apagada el clic cae en lo primero que toca (encía o vecino) y queda marcado con ⚠.'),
    h('div', { class: 'leyenda' }, h('span', {}, h('b', { style: 'background:var(--teal)' }), 'pegada'), h('span', {}, h('b', { style: 'background:#e8a317' }), 'volando: compensa lo que el escaneo no dejó ver'), h('span', {}, h('b', { style: 'background:var(--ink)' }), 'seleccionada')),
    m.controles.length ? lista : h('p', { class: 'nota' }, 'Aún no hay esferas. Haz clic en el muñón o pulsa «Proponer por curvatura».'),
    m.controles.length ? h('p', { class: 'nota' }, 'Doble clic o tecla V: pegada ⇄ volando · clic derecho o Supr: quitar. Una esfera volando se arrastra libremente en el plano de la pantalla.') : '',
    verif(c ? [
      { t: 'Spline cerrado de ' + m.controles.length + ' esferas', s: 'perímetro ' + f2(c.perimetroMm, 1) + ' mm', e: m.controles.length >= 6 ? '' : 'mal' },
      { t: 'Esferas volando: ' + m.controles.filter((q) => q.modo === 'volando').length, s: 'separación máxima del muñón ' + f2(c.vueloMaxMm) + ' mm', e: c.vueloMaxMm > 0.6 ? 'aviso' : '' },
      { t: 'Margen subgingival: ' + f2(c.subgingivalPct, 0) + ' %', s: 'tramo del margen por debajo de la encía', e: c.subgingivalPct > 40 ? 'aviso' : '' },
      ...(m.controles.some((q) => q.sup === 'encía' || q.sup === 'vecino') ? [{ t: 'Hay esferas sobre encía o vecino', s: 'el margen se proyecta al muñón, pero revisa esos puntos', e: 'aviso' }] : []),
    ] : [{ t: 'Necesitas al menos 3 esferas para ver el spline y 6 para continuar', e: 'nada' }]),
    bloqueValidarMargen(u, m),
    h('button', { class: 'boton principal', disabled: !pilaresListos(), onclick: () => setPaso(3) }, pilaresListos() ? 'Posicionar el diente →' : 'Falta margen en ' + pil.filter((q) => margenDe(q.id).controles.length < 6).map((q) => q.id).join(', ')),
  )
  $$('#pasos li').forEach((li) => { const n = +li.dataset.p; $('button', li).disabled = n > 2 && !pilaresListos() })
}

function panelPosicion() {
  const id = S.posActiva && unidad(S.posActiva) ? S.posActiva : (S.posActiva = S.L.unidades[0].id), P = posDe(id), r = S.corona[id], u = unidad(id)
  const sl = (k, nombre, min, max, st, unidadTxt) => h('div', { class: 'ctrl' }, h('label', { for: 'c-' + k }, nombre), h('input', { type: 'range', id: 'c-' + k, min, max, step: st, value: P[k], oninput: (e) => { P[k] = +e.target.value; $('output', e.target.parentElement).textContent = (+e.target.value).toFixed(st < 1 ? 1 : 0) + unidadTxt; reconstruirDeslizador(id) }, onchange: () => { pintarPanel(); empujarEstado() } }), h('output', {}, (+P[k]).toFixed(st < 1 ? 1 : 0) + unidadTxt))
  const mm = r?.metricas
  panel.replaceChildren(
    S.L.unidades.length > 1 ? h('div', { class: 'tabs' }, S.L.unidades.map((q) => h('button', { class: 'chip', 'aria-pressed': String(q.id === id), onclick: () => { S.posActiva = q.id; pintarPanel() } }, (q.clase === 'póntico' ? 'Póntico ' : 'Pilar ') + q.id))) : '',
    h('p', {}, h('b', {}, 'Posiciona el diente. '), 'El margen y el intaglio quedan fijos; sólo se mueve la anatomía y el collar la sigue hasta el margen.'),
    sl('dy', 'Altura', -2, 2, 0.1, ' mm'), sl('dx', 'Mesial ← → distal', -1.5, 1.5, 0.1, ' mm'), sl('dz', 'Lingual ← → vestibular', -1.5, 1.5, 0.1, ' mm'), sl('yaw', 'Giro', -30, 30, 1, '°'), sl('pitch', 'Inclinación MD', -10, 10, 1, '°'), sl('roll', 'Inclinación VL', -10, 10, 1, '°'),
    h('div', { class: 'fila' },
      h('button', { class: 'boton principal', onclick: () => { S.corregir[id] = !S.corregir[id]; reconstruirCorona(id); pintarPanel(); empujarEstado(); dibujar() } }, S.corregir[id] ? 'Quitar correcciones del sistema' : 'Que el sistema corrija lo demás'),
      h('button', { class: 'boton sec', onclick: () => { S.pos[id] = { ...POS0 }; S.corregir[id] = false; reconstruirCorona(id); pintarPanel(); empujarEstado(); dibujar() } }, 'Restablecer')),
    S.corregir[id] && r ? h('p', { class: 'nota' }, 'El sistema recortó ' + r.informe.ajustes.proximal + ' puntos de interferencia, cerró ' + (r.informe.ajustes.contacto ? 'el contacto abierto' : 'ningún contacto') + ', bajó ' + r.informe.ajustes.oclusal + ' puntos de la oclusal' + (r.informe.ajustes.grosor ? ' y reforzó ' + r.informe.ajustes.grosor + ' puntos de pared fina.' : '.')) : '',
    mm ? verif([
      ...(u.clase === 'póntico' ? [] : [
        { t: 'Contacto mesial: ' + f2(mm.contactoMesialMm) + ' mm', e: mm.contactoMesialMm === null ? 'nada' : mm.contactoMesialMm < -0.005 ? 'mal' : mm.contactoMesialMm > 0.1 ? 'aviso' : '' },
        { t: 'Contacto distal: ' + f2(mm.contactoDistalMm) + ' mm', e: mm.contactoDistalMm === null ? 'nada' : mm.contactoDistalMm < -0.005 ? 'mal' : mm.contactoDistalMm > 0.1 ? 'aviso' : '' },
        { t: 'Pared mínima: ' + f2(mm.paredMinMm) + ' mm', s: G.MATERIAL.nombre + ' · mínimo ' + G.MATERIAL.paredMinMm, e: mm.paredMinMm < G.MATERIAL.paredMinMm ? 'mal' : '' },
        { t: 'Asiento sobre el muñón: ' + f2(mm.separacionMunonMm) + ' mm', s: 'cemento ' + f2(mm.cementoMm) + ' mm', e: mm.separacionMunonMm < -0.02 ? 'mal' : '' },
      ]),
      { t: 'Espacio oclusal: ' + f2(mm.espacioOclusalMm) + ' mm', s: 'mínimo ' + G.MATERIAL.oclusalMinMm + ' mm', e: mm.espacioOclusalMm < G.MATERIAL.oclusalMinMm - 0.001 ? 'mal' : '' },
    ]) : '',
    bloqueValidarPos(id),
    h('button', { class: 'boton principal', onclick: () => setPaso(4) }, 'Ir a la entrega →'),
  )
}
let debounceCorona = null
function reconstruirDeslizador(id) { reconstruirCorona(id); dibujar(); clearTimeout(debounceCorona); debounceCorona = setTimeout(() => { pintarMetricasEnVivo(id) }, 140) }
function pintarMetricasEnVivo() { if (S.paso === 3) { const sc = panel.scrollTop; pintarPanel(); panel.scrollTop = sc } }

// ───────────────────────── caso: el servidor es la fuente; esta página lo presenta y lo valida ─────────────────────────
const J = { 'Content-Type': 'application/json' }
let empuja = null, sucio = false
function casoActual() {
  return { tipo: S.tipo, margen: Object.fromEntries(listaPilares().map((u) => [u.id, { controles: margenDe(u.id).controles }])), pos: S.pos, corregir: S.corregir, validaciones: S.caso.validaciones, propuesta: S.caso.propuesta }
}
function empujarCaso(ya = false) { // lo que el humano editó viaja al servidor; si el caso cambió allá (el LLM), gana el servidor
  sucio = true; clearTimeout(empuja)
  const f = async () => {
    try {
      const r = await fetch('/api/caso', { method: 'POST', headers: J, body: JSON.stringify({ base: S.version, tipo: S.tipo, margen: Object.fromEntries(listaPilares().map((u) => [u.id, { controles: margenDe(u.id).controles.map(({ p, modo, sup, confianza, revisar, motivos, visto }) => ({ p, modo, sup, confianza, revisar, motivos, visto })) }])), pos: S.pos, corregir: S.corregir }) })
      const j = await r.json()
      if (r.ok) { S.version = j.version; sucio = false } else if (r.status === 409) { sucio = false; await cargarCaso(); aviso('El sistema cambió el caso mientras editabas: se recargó') } else { sucio = false; aviso(j.error) }
    } catch { sucio = false }
  }
  if (ya) return f()
  empuja = setTimeout(f, 200); return Promise.resolve()
}
const empujarEstado = () => empujarCaso()
async function cargarCaso() { const r = await (await fetch('/api/caso')).json(); S.esc = r.escaneo; S.nonce = r.caso.vista.nonce; await aplicarCaso(r.caso); return r.caso }
async function cargarEscenaEscaneo(id) { // la escena medida: malla en el marco canónico + perfiles del muñón (el motor corre aquí igual que en el servidor)
  const esc = await (await fetch('/api/escena')).json()
  const bajar = async (rol) => { const r = await fetch('/api/malla/' + rol + '?marco=canon'); if (!r.ok) return null; return leerEmpaquetada(await r.arrayBuffer()) }
  const geo = await bajar('inferior'), ant = esc.conAntagonista ? await bajar('superior') : null
  S.L = E.escenaEscaneo(geo, ant, esc.meta, { od: esc.od, invertirLados: esc.invertirLados }); S.escenaId = id; S.od = esc.od
}
function leerEmpaquetada(buf) {
  const dv = new DataView(buf), jl = dv.getUint32(0, true), cab = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, jl))), off = 4 + jl
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buf, off, cab.np * 3), 3)); g.setIndex(new THREE.BufferAttribute(new Uint32Array(buf, off + cab.np * 12, cab.ni), 1)); g.computeVertexNormals(); return g
}
let aplicando = false
async function aplicarCaso(c) {
  if (aplicando) return
  aplicando = true
  try { await aplicarCasoInterno(c) } finally { aplicando = false }
}
async function aplicarCasoInterno(c) {
  S.caso = { validaciones: c.validaciones, propuesta: c.propuesta }; S.version = c.version
  let cambioTipo = c.tipo !== S.tipo
  if (c.tipo === 'escaneo') { S.modo = 'escaneo'; if (S.escenaId !== c.escena.id || cambioTipo) { await cargarEscenaEscaneo(c.escena.id); S.tipo = 'escaneo'; S.margen = {}; S.corona = {}; S.activa = S.L.unidades[0].id; S.posActiva = null; S.sel = -1; construirEscena(); prepararEtiquetas(); cambioTipo = true } else cambioTipo = false }
  else if (cambioTipo) { S.tipo = c.tipo; S.L = G.crearEscena(c.tipo); S.margen = {}; S.corona = {}; S.activa = G.unidadesConMargen(S.L)[0].id; S.posActiva = null; S.sel = -1; construirEscena(); prepararEtiquetas() }
  for (const u of G.unidadesConMargen(S.L)) {
    const cs = (c.margen[u.id]?.controles || []).map((x) => ({ ...x }))
    S.margen[u.id] = { controles: cs, calc: cs.length >= 3 ? G.calcularMargen(S.L, u, cs) : null }
  }
  S.pos = JSON.parse(JSON.stringify(c.pos)); S.corregir = { ...c.corregir }; S.entrega = c.entrega || null
  if (S.paso >= 1) { if (cambioTipo) setPaso(S.paso); else { if (S.paso >= 3) S.L.unidades.forEach((u) => reconstruirCorona(u.id)); dibujarMargen(); if (S.paso === 3) refrescarMarcas(); pintarPanel(); dibujar() } }
}
async function sincronizar() {
  try {
    const rr = await (await fetch('/api/caso')).json(), c = rr.caso; S.esc = rr.escaneo
    if (S.nonce === undefined) { S.nonce = c.vista.nonce; S.version = c.version; return }
    if (c.vista.nonce !== S.nonce) { S.nonce = c.vista.nonce; if (c.vista.paso !== null) { await irA(c.vista.paso); return } }
    if (c.version === S.version || sucio || arrastre) return
    if (S.paso > 0) aplicarCaso(c); else S.version = c.version
  } catch { /* sin servidor: la página no puede validar */ }
}
async function irA(p) {
  if (p === 0) { setPaso(0); aplicarCapitulo(0); $('#inicio').scrollIntoView({ behavior: 'instant' }); return }
  await cargarCaso(); setPaso(p > 2 && !pilaresListos() ? 2 : p); $('#taller').scrollIntoView({ behavior: 'instant' })
}
async function entrarTaller() { if (S.entrando) return; S.entrando = true; try { await cargarCaso(); setPaso(1) } finally { S.entrando = false } }
async function cambiarTipo(tipo) { if (tipo === S.tipo) return; await fetch('/api/caso', { method: 'POST', headers: J, body: JSON.stringify({ tipo }) }); await cargarCaso(); setPaso(1) }
async function proponerDesdePagina() {
  await empujarCaso(true)
  const r = await fetch('/api/proponer', { method: 'POST', headers: J, body: '{}' }), j = await r.json()
  if (!r.ok) return aviso(j.error)
  await cargarCaso(); S.activa = G.unidadesConMargen(S.L)[0].id; S.sel = -1; setPaso(2); aviso('Propuesta calculada: mira las esferas marcadas en rojo')
}

// ───────────────────────── mi escaneo ─────────────────────────
function restaurarDemo() { if (S.tipo !== 'escaneo') return; ocultarCrudo(); S.tipo = 'corona'; S.L = G.crearEscena('corona'); S.margen = {}; S.corona = {}; S.activa = '46'; construirEscena(); prepararEtiquetas() }
function conmutador() {
  return h('div', { class: 'fila' },
    h('button', { class: 'chip', 'aria-pressed': String(S.modo !== 'escaneo'), onclick: async () => { if (S.modo !== 'escaneo') return; S.modo = 'demo'; S.esperaSemilla = false; ocultarCrudo(); await fetch('/api/caso', { method: 'POST', headers: J, body: JSON.stringify({ tipo: 'corona' }) }); await cargarCaso(); setPaso(1) } }, 'Demostración sintética'),
    h('button', { class: 'chip', 'aria-pressed': String(S.modo === 'escaneo'), onclick: async () => { S.modo = 'escaneo'; const e = S.esc; if (e?.escena) { await reajustarMarco({}); } else if (e?.inferior) { S.esperaSemilla = true; await mostrarCrudo() } pintarPanel() } }, 'Mi escaneo'))
}
function zonaSubida(rol, texto, info) {
  const entrada = h('input', { type: 'file', accept: '.stl,.ply', style: 'display:none', onchange: (e) => e.target.files[0] && subir(rol, e.target.files[0]) })
  return h('div', { class: 'zona' + (info ? ' lista' : ''), ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('sobre') }, ondragleave: (e) => e.currentTarget.classList.remove('sobre'), ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('sobre'); const f = e.dataTransfer.files[0]; if (f) subir(rol, f) }, onclick: () => entrada.click() },
    entrada, h('b', {}, info ? '✓ ' + info.nombre : texto), h('span', {}, info ? info.triangulos.toLocaleString('es-MX') + ' triángulos · clic para cambiarlo' : 'Arrastra el archivo aquí o haz clic. Se lee en esta máquina y no sale de ella.'))
}
async function subir(rol, archivo) {
  aviso('Leyendo ' + archivo.name + '…')
  const r = await fetch('/api/malla?rol=' + rol + '&nombre=' + encodeURIComponent(archivo.name), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: archivo }), j = await r.json()
  if (!r.ok) return aviso(j.error)
  S.modo = 'escaneo'; S.esperaSemilla = true
  await cargarCaso(); await mostrarCrudo(); pintarPanel(); aviso(archivo.name + ': ' + j.triangulos.toLocaleString('es-MX') + ' triángulos. Haz clic en la superficie oclusal del muñón.')
}
async function mostrarCrudo() { // la malla tal como llegó, para que la persona señale el muñón
  limpiar(grupo.crudo)
  let caja = null
  for (const rol of ['inferior', 'superior']) {
    if (!S.esc?.[rol]) continue
    const r = await fetch('/api/malla/' + rol); if (!r.ok) continue
    const g = leerEmpaquetada(await r.arrayBuffer()); g.boundsTree = new MeshBVH(g)
    const m = new THREE.Mesh(g, rol === 'inferior' ? M.escaneo : M.ant); m.userData = { rol }; grupo.crudo.add(m)
    if (rol === 'inferior') { g.computeBoundingBox(); caja = g.boundingBox }
  }
  grupo.escena.visible = grupo.coronas.visible = grupo.margen.visible = false; mesa.visible = false; grupo.crudo.visible = true
  if (caja) { const c = caja.getCenter(new V3()), d = caja.getSize(new V3()).length(); camera.far = d * 20; camera.near = d / 500; camera.updateProjectionMatrix(); controls.minDistance = d / 50; controls.maxDistance = d * 8; controls.maxPolarAngle = Math.PI; moverCamara(c.clone().add(new V3(0.6, 0.8, 1).multiplyScalar(d * 0.9)), c, true) }
  controls.enabled = true; dibujar()
}
function ocultarCrudo() {
  limpiar(grupo.crudo); grupo.crudo.visible = false; grupo.escena.visible = grupo.coronas.visible = grupo.margen.visible = true; mesa.visible = true
  camera.far = 400; camera.near = 1; camera.updateProjectionMatrix(); controls.minDistance = 8; controls.maxDistance = 90; controls.maxPolarAngle = Math.PI * 0.49
}
async function fijarSemillaPagina(punto, extra = {}) {
  const prev = S.esc?.escena, body = { punto, od: S.od || '46', invertirArriba: !!prev?.opciones.invertirArriba, inclinar: prev?.opciones.inclinar || [0, 0], invertirLados: !!prev?.invertirLados, ...extra }
  aviso('Midiendo el muñón…')
  const r = await fetch('/api/semilla', { method: 'POST', headers: J, body: JSON.stringify(body) }), j = await r.json()
  if (!r.ok) { aviso(j.error); return false }
  S.esperaSemilla = false; ocultarCrudo(); S.escenaId = null; await cargarCaso(); setPaso(1); aviso('Marco fijado: eje y perfiles del muñón medidos'); return true
}
async function reajustarMarco(extra) { const e = S.esc?.escena; if (!e) return; const op = e.opciones || {}; await fijarSemillaPagina(e.semilla, { invertirArriba: op.invertirArriba, inclinar: op.inclinar, invertirLados: e.invertirLados, ...extra }) }
function panelEscaneo() {
  const e = S.esc || {}, esc = e.escena, op = esc?.opciones || { inclinar: [0, 0] }
  const incl = (i, d) => { const v = [...(op.inclinar || [0, 0])]; v[i] += d; return v }
  const boton = (t, f) => h('button', { class: 'chip', onclick: f }, t)
  panel.replaceChildren(
    conmutador(),
    h('h3', {}, '1 · Tu escaneo'),
    zonaSubida('inferior', 'Arcada o modelo con el muñón preparado (.stl / .ply)', e.inferior),
    zonaSubida('superior', 'Antagonista, montado en el mismo marco (opcional)', e.superior),
    e.inferior && !esc ? h('div', { class: 'fallo aviso' }, h('b', {}, '☝'), h('span', {}, S.esperaSemilla ? 'Gira la malla y haz clic en la superficie oclusal del diente preparado. Ahí el sistema mide el eje y el contorno.' : 'Falta marcar el muñón.')) : '',
    !e.inferior ? h('p', { class: 'nota' }, 'El sistema fija un marco (arriba = eje del muñón, vestibular), mide el contorno del muñón, propone el margen y calcula la corona contra tus vecinos y tu antagonista. Tú validas.') : '',
    h('div', { class: 'fila' }, h('label', { class: 'sw' }, 'OD ', h('input', { type: 'text', value: S.od || '46', size: 3, maxlength: 2, onchange: (ev) => { S.od = ev.target.value.trim() } }))),
    esc ? h('div', {},
      verif([
        { t: 'Marco fijado desde tu clic', s: 'eje (arriba) ' + esc.eje.map((v) => v.toFixed(2)).join(', ') + ' en las coordenadas de tu malla' },
        { t: 'Vecinos hallados', s: esc.vecinos.mesial + ' / ' + esc.vecinos.distal + ' caras (lado −x / +x)', e: esc.vecinos.mesial + esc.vecinos.distal > 200 ? '' : 'aviso' },
        { t: esc.antagonista ? 'Antagonista cargado' : 'Sin antagonista', s: esc.antagonista ? 'el espacio oclusal se mide contra su malla' : 'sin él no se puede medir el espacio oclusal', e: esc.antagonista ? '' : 'aviso' },
      ]),
      h('h3', {}, '¿El eje se ve bien?'),
      h('p', { class: 'nota' }, 'El muñón resaltado debe verse recto. Si está inclinado, ajusta el eje de inserción:'),
      h('div', { class: 'fila' }, boton('‹ Vestibular', () => reajustarMarco({ inclinar: incl(0, 5) })), boton('Lingual ›', () => reajustarMarco({ inclinar: incl(0, -5) })), boton('‹ −x', () => reajustarMarco({ inclinar: incl(1, -5) })), boton('+x ›', () => reajustarMarco({ inclinar: incl(1, 5) }))),
      h('div', { class: 'fila' }, boton('Invertir arriba', () => reajustarMarco({ invertirArriba: !op.invertirArriba })), boton('Intercambiar mesial/distal', () => reajustarMarco({ invertirLados: !esc.invertirLados })), boton('Marcar otro punto', async () => { S.esperaSemilla = true; await mostrarCrudo(); pintarPanel() })),
      h('button', { class: 'boton principal', onclick: () => proponerDesdePagina() }, 'El sistema calcula la propuesta →'),
      h('p', { class: 'nota' }, 'Margen y contactos medidos sobre tu malla; sin validar con escaneos clínicos reales. Revisa cada esfera marcada.')) : '',
  )
}
addEventListener('pointerup', async (e) => { // clic sobre la malla cruda = semilla
  if (!S.esperaSemilla || !grupo.crudo.visible || e.target !== canvas) return
  if (!S.downSem || Math.hypot(e.clientX - S.downSem.x, e.clientY - S.downSem.y) > 5) return
  const m = grupo.crudo.children.find((c) => c.userData.rol === 'inferior'); if (!m) return
  ray.setFromCamera(ndc(e), camera); grupo.crudo.updateMatrixWorld(true)
  const h0 = ray.intersectObject(m, false)[0]; if (!h0) return aviso('Ahí no hay malla: haz clic sobre el diente preparado')
  await fijarSemillaPagina(h0.point.toArray())
})
addEventListener('pointerdown', (e) => { if (e.target === canvas) S.downSem = { x: e.clientX, y: e.clientY } })

// ───────────────────────── validación (lo hace una persona) ─────────────────────────
const hora = (iso) => new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })
async function validar(que, id) {
  await empujarCaso(true)
  const revisadas = que === 'margen' ? margenDe(id).controles.map((c, i) => (c.revisar && c.visto ? i + 1 : null)).filter(Boolean) : []
  const r = await fetch('/api/validar', { method: 'POST', headers: { ...J, 'X-Origen': 'pagina' }, body: JSON.stringify({ que, id, revisadas }) }), j = await r.json()
  if (!r.ok) return aviso(j.error)
  S.version = j.version; await cargarCaso(); aviso('Validado: ' + (que === 'margen' ? 'margen' : 'posición') + ' de OD ' + id)
}
const chipValidado = (que, id) => { const v = S.caso.validaciones[que][id]; return h('div', { class: 'fallo' }, h('b', {}, '✓'), h('span', {}, (que === 'margen' ? 'Margen' : 'Posición') + ' de OD ' + id + ' validado por ' + (v.por === 'chat' ? 'una persona en el chat' : 'una persona en la página') + ' · ' + hora(v.en) + '. Si lo cambias, hay que volver a validar.')) }
function bloqueValidarMargen(u, m) {
  const rev = m.controles.map((c, i) => ({ c, i })).filter((x) => x.c.revisar), pend = rev.filter((x) => !x.c.visto)
  const ok = Mo.validoMargen(casoActual(), u.id)
  return h('div', {},
    rev.length ? h('h3', {}, 'El sistema pide que mires ' + rev.length + ' esferas') : (S.caso.propuesta ? h('p', { class: 'nota' }, 'El sistema no marcó esferas dudosas.') : h('p', { class: 'nota' }, 'Sin propuesta del sistema: tú trazas y tú validas.')),
    rev.length ? h('ul', { class: 'verif' }, rev.map((x) => h('li', { style: 'cursor:pointer', onclick: () => { x.c.visto = true; S.sel = x.i; dibujarMargen(); dibujar(); empujarCaso(); panelMargen() } }, h('span', { class: 'p ' + (x.c.visto ? '' : 'mal') }, x.c.visto ? '✓' : '!'), h('div', {}, 'Esfera ' + (x.i + 1) + ' · confianza ' + f2(x.c.confianza), h('small', {}, (x.c.motivos || []).join(' · ')))))) : '',
    ok ? chipValidado('margen', u.id) : h('button', { class: 'boton principal', disabled: m.controles.length < 6 || pend.length > 0, onclick: () => validar('margen', u.id) }, pend.length ? 'Mira ' + pend.length + ' esfera' + (pend.length > 1 ? 's' : '') + ' más para validar' : 'Valido el margen de OD ' + u.id))
}
function bloqueValidarPos(id) {
  const r = S.corona[id], graves = r ? r.avisos.filter((a) => a.grave) : [{}], ok = Mo.validoPos(casoActual(), id)
  const item = S.caso.propuesta?.revisar.find((x) => x.que === 'posicion' && x.unidad === id)
  return h('div', {}, item ? h('p', { class: 'nota' }, 'Propuesta del sistema: ' + item.resumen) : '', ok ? chipValidado('posicion', id) : h('button', { class: 'boton principal', disabled: graves.length > 0, onclick: () => validar('posicion', id) }, graves.length ? 'No se puede validar con avisos graves' : 'Valido la posición de OD ' + id))
}

// ───────────────────────── entrega ─────────────────────────
function panelEntrega() {
  const c = casoActual(), ev = Mo.evaluarCaso(S.L, c), falta = Mo.faltaValidar(S.L, c), lista = ev.produccion.lista && !falta.length
  const filas = []
  for (const u of S.L.unidades) {
    const nom = (u.clase === 'póntico' ? 'Póntico ' : 'Corona ') + u.id, f = ev.produccion.filas.find((x) => x.unidad === u.id)
    filas.push({ t: nom + ': ' + (f ? (f.hermetica ? 'malla hermética' : 'malla NO hermética') : 'sin geometría'), s: f && f.graves.length ? f.graves.join(' · ') : 'sin interferencias ni paredes finas', e: f && f.hermetica && !f.graves.length ? '' : 'mal' })
    if (u.clase === 'pilar') filas.push({ t: nom + ': margen validado', s: Mo.validoMargen(c, u.id) ? 'por ' + (S.caso.validaciones.margen[u.id].por === 'chat' ? 'una persona en el chat' : 'una persona en la página') + ' · ' + hora(S.caso.validaciones.margen[u.id].en) : 'pendiente', e: Mo.validoMargen(c, u.id) ? '' : 'mal' })
    filas.push({ t: nom + ': posición validada', s: Mo.validoPos(c, u.id) ? 'por ' + (S.caso.validaciones.posicion[u.id].por === 'chat' ? 'una persona en el chat' : 'una persona en la página') + ' · ' + hora(S.caso.validaciones.posicion[u.id].en) : 'pendiente', e: Mo.validoPos(c, u.id) ? '' : 'mal' })
  }
  if (ev.produccion.conector) filas.push({ t: 'Conectores del fijo: ≈ ' + f2(ev.produccion.conector.areaMm2, 0) + ' mm²', s: 'estimación · mínimo ' + G.MATERIAL.conectorMinMm2 + ' mm²', e: ev.produccion.conector.areaMm2 >= G.MATERIAL.conectorMinMm2 ? '' : 'mal' })
  const en = S.entrega
  panel.replaceChildren(
    h('p', {}, h('b', {}, 'Archivo listo para producción. '), 'El sistema calculó; se genera sólo con lo que una persona validó.'),
    verif(filas),
    lista ? h('p', { class: 'nota' }, 'Todo cumple las reglas de ' + G.MATERIAL.nombre + ' y está validado.') : h('div', { class: 'fallo mal' }, h('b', {}, '✕'), h('span', {}, 'No se puede generar: ' + [...ev.produccion.motivos, ...falta.map((f) => 'falta validar ' + f)].join(' · '))),
    h('div', { class: 'fila' },
      h('button', { class: 'boton principal', disabled: !lista, onclick: async () => { const r = await fetch('/api/generar', { method: 'POST', headers: J, body: '{}' }), j = await r.json(); if (!r.ok) return aviso(j.error); await cargarCaso(); aviso('Archivos de producción generados') } }, 'Generar archivos de producción'),
      h('button', { class: 'boton sec', onclick: () => setPaso(3) }, '← Volver a posicionar')),
    en ? h('div', {}, h('h3', {}, 'Entregado' + (en.huella && en.huella !== Mo.huellaCaso(c) ? ' (estado anterior: cambiaste algo después)' : '')), h('p', { class: 'mono' }, en.carpeta), verif(en.archivos.map((a) => ({ t: a.nombre, s: (a.bytes / 1024).toFixed(0) + ' kB · sha256 ' + a.sha256.slice(0, 12) + '…' })))) : '',
  )
}

// ───────────────────────── arranque ─────────────────────────
let avTimer
function aviso(t) { const a = $('#aviso'); a.textContent = t; a.classList.add('on'); clearTimeout(avTimer); avTimer = setTimeout(() => a.classList.remove('on'), 2600) }
function arrancar() {
  S.L = G.crearEscena('corona'); S.activa = '46'; S.caso = { validaciones: { margen: {}, posicion: {} }, propuesta: null }; S.version = 0
  construirEscena(); prepararEtiquetas(); ajustarTamano()
  controls.enabled = false
  addEventListener('resize', () => { ajustarTamano(); dibujar() })
  const io = new IntersectionObserver((es) => { es.forEach((e) => { if (e.isIntersecting && e.intersectionRatio > 0.55) { const c = e.target.dataset.cap; if (c !== undefined && !e.target.classList.contains('taller') && S.paso === 0) aplicarCapitulo(+c); if (e.target.classList.contains('taller') && S.paso === 0) entrarTaller() } else if (!e.isIntersecting && e.target.classList.contains('taller') && S.paso > 0 && e.boundingClientRect.top > 0) { restaurarDemo(); setPaso(0); aplicarCapitulo(4) } }) }, { threshold: [0.55] })
  $$('.cap').forEach((s) => io.observe(s))
  $$('#pasos li').forEach((li) => $('button', li).addEventListener('click', () => { const n = +li.dataset.p; if (n >= 3 && !pilaresListos()) return aviso('Falta el margen'); setPaso(n) }))
  $$('[data-corregir]').forEach((b) => b.addEventListener('click', () => aplicarCorreccionHistoria(b.dataset.corregir === '1')))
  aplicarCapitulo(0)
  moverCamara(new V3(38, 28, 52), new V3(0, 3, 0), true)
  requestAnimationFrame(bucle)
  setInterval(sincronizar, 900); sincronizar()
  dibujar()
}
window.__corona = { S, G, Mo, E, THREE, subir, mostrarCrudo, fijarSemillaPagina, grupo, scene, camera, controls, renderer, dibujar, aplicarCapitulo, setPaso, agregarPunto, golpe, pausar: (v = true) => { enBucle = !v }, mallas, sincronizar, cargarCaso, casoActual, recalcularMargen, validar, proponerDesdePagina }
arrancar()
