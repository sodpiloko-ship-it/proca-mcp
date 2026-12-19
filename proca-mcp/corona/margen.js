// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// PROCA Margen — sólo tres cosas: cargar un escaneo, señalar el muñón con un clic y trabajar el margen.
// El servidor guarda el caso y calcula la propuesta; aquí una persona la corrige y la valida.
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/OrbitControls.js'
import * as G from '/geometria.js'
import * as Mo from '/motor.js'
import * as E from '/escaneo.js'
import { acceleratedRaycast, MeshBVH } from '/vendor/three-mesh-bvh.js'

const { Vector3: V3 } = THREE
THREE.Mesh.prototype.raycast = acceleratedRaycast
const $ = (s, r = document) => r.querySelector(s)
const f2 = (v, d = 2) => Number(v).toFixed(d)
const h = (tag, at = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(at)) { if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v) } kids.flat().forEach((c) => c != null && c !== '' && e.append(c.nodeType ? c : document.createTextNode(c))); return e }
const J = { 'Content-Type': 'application/json' }
const post = async (ruta, cuerpo, cab = J) => { const r = await fetch(ruta, { method: 'POST', headers: cab, body: cab === J || cab['X-Origen'] ? JSON.stringify(cuerpo) : cuerpo }), j = await r.json(); if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status }); return j }

const S = { vista: 'subir', L: null, esc: null, escenaId: null, controles: [], calc: null, validaciones: { margen: {}, posicion: {} }, version: 0, sel: -1, atravesar: true }
const u = () => S.L.unidades[0]

// ── escena ──
const canvas = $('#lienzo'), panel = $('#panel')
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.toneMapping = THREE.ACESFilmicToneMapping
const scene = new THREE.Scene(); scene.background = new THREE.Color('#e6e9eb')
const camera = new THREE.PerspectiveCamera(30, 1, 1, 400), controls = new OrbitControls(camera, canvas)
controls.enableDamping = true; controls.dampingFactor = 0.1
scene.add(new THREE.HemisphereLight('#fffaf0', '#b9ad98', 1.3)); const luz = new THREE.DirectionalLight('#fff4e2', 2); camera.add(luz); luz.position.set(-6, 10, 4); scene.add(camera)
const gMalla = new THREE.Group(), gMargen = new THREE.Group(); scene.add(gMalla, gMargen)
const mMalla = new THREE.MeshStandardMaterial({ color: '#ece1ca', roughness: 0.6, side: THREE.DoubleSide })
const mDado = new THREE.MeshStandardMaterial({ color: '#9fb4cc', roughness: 0.5, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
let mallaArc = null, mallaDado = null, esferas = []
const vaciar = (g) => { while (g.children.length) { const c = g.children.pop(); c.geometry?.dispose?.() } }
function tamano() { const W = innerWidth, H = innerHeight; renderer.setSize(W, H, false); camera.aspect = W / H; if (W > 900) camera.setViewOffset(W, H, -230, 0, W, H); else camera.clearViewOffset(); camera.updateProjectionMatrix() }
function camara(pos, tgt, lejos = 400) { camera.position.copy(pos); controls.target.copy(tgt); camera.near = lejos / 4000; camera.far = lejos; camera.updateProjectionMatrix(); controls.update() }
function dibujar() { controls.update(); gMargen.children.forEach((c) => { if (c.userData.frente) c.quaternion.copy(camera.quaternion) }); renderer.render(scene, camera) }
function bucle() { dibujar(); requestAnimationFrame(bucle) }
function leerMalla(buf) {
  const dv = new DataView(buf), jl = dv.getUint32(0, true), cab = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, jl))), off = 4 + jl, g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buf, off, cab.np * 3), 3)); g.setIndex(new THREE.BufferAttribute(new Uint32Array(buf, off + cab.np * 12, cab.ni), 1)); g.computeVertexNormals(); return g
}
const bajar = async (q) => { const r = await fetch('/api/malla/inferior' + q); if (!r.ok) throw new Error((await r.json()).error); return leerMalla(await r.arrayBuffer()) }

async function verCruda() { // la malla como llegó: aquí la persona señala el muñón
  const g = await bajar(''); g.boundsTree = new MeshBVH(g); vaciar(gMalla); vaciar(gMargen)
  mallaArc = new THREE.Mesh(g, mMalla); mallaDado = null; gMalla.add(mallaArc); g.computeBoundingBox()
  const c = g.boundingBox.getCenter(new V3()), d = g.boundingBox.getSize(new V3()).length(); camara(c.clone().add(new V3(0.5, 0.8, 1).multiplyScalar(d * 1.1)), c, d * 12)
  S.vista = 'senalar'; pintar()
}
async function verMargen() { // marco del muñón + perfiles medidos
  const esc = await (await fetch('/api/escena')).json(), g = await bajar('?marco=canon')
  S.L = E.escenaEscaneo(g, null, esc.meta, { od: esc.od, invertirLados: esc.invertirLados }); S.escenaId = esc.id; g.boundsTree = S.L.escaneo.bvh
  vaciar(gMalla); mallaArc = new THREE.Mesh(g, mMalla); gMalla.add(mallaArc)
  const p = g.attributes.position, ix = g.index.array, caras = [], q = new V3()
  for (let f = 0; f < ix.length; f += 3) { q.set(0, 0, 0); for (let k = 0; k < 3; k++) { q.x += p.getX(ix[f + k]) / 3; q.y += p.getY(ix[f + k]) / 3; q.z += p.getZ(ix[f + k]) / 3 } if (S.L.escaneo.enMunon(q)) caras.push(ix[f], ix[f + 1], ix[f + 2]) }
  const gd = new THREE.BufferGeometry(); gd.setAttribute('position', p); gd.setAttribute('normal', g.attributes.normal); gd.setIndex(caras); mallaDado = new THREE.Mesh(gd, mDado); gMalla.add(mallaDado)
  camara(new V3(9, 21, 30), new V3(0, 2.6, 0)); S.vista = 'margen'
}

// ── margen ──
function trazar() {
  vaciar(gMargen); esferas = []
  S.calc = S.controles.length >= 3 ? G.calcularMargen(S.L, u(), S.controles) : null
  const pon = (geo, mat, p, orden, frente) => { const m = new THREE.Mesh(geo, mat); if (p) m.position.copy(p); m.renderOrder = orden; m.userData.frente = frente; gMargen.add(m); return m }
  const mat = (color, al = 1, visto = false) => new THREE.MeshBasicMaterial({ color, transparent: al < 1, opacity: al, depthTest: visto })
  if (S.calc) { const c = new THREE.CatmullRomCurve3(S.calc.final, true); pon(new THREE.TubeGeometry(c, 240, 0.07, 6, true), mat('#0f8f7e', 1, true), null, 2); pon(new THREE.TubeGeometry(c, 240, 0.07, 6, true), mat('#0f8f7e', 0.3), null, 3) }
  S.controles.forEach((c, i) => {
    const p = new V3(...c.p), vol = c.modo === 'volando'
    pon(new THREE.SphereGeometry(i === S.sel ? 0.3 : 0.22, 18, 12), mat(vol ? '#e8a317' : '#0f8f7e'), p, 8)
    const t = pon(new THREE.SphereGeometry(0.5, 8, 6), new THREE.MeshBasicMaterial({ visible: false }), p, 0); t.userData.i = i; esferas.push(t)
    if (i === S.sel) pon(new THREE.TorusGeometry(0.46, 0.035, 8, 28), mat('#1d2430'), p, 9, true)
    if (c.revisar && !c.visto) pon(new THREE.TorusGeometry(0.62, 0.05, 8, 28), mat('#d23a2f'), p, 9, true)
    if (vol) gMargen.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([p, G.snapMunon(u(), p)]), new THREE.LineBasicMaterial({ color: '#e8a317' })))
  })
}
const local = () => ({ margen: { [u().id]: { controles: S.controles } }, validaciones: S.validaciones })
const valido = () => Mo.validoMargen(local(), u().id)
let espera = null, sucio = false
async function guardar() {
  clearTimeout(espera); if (!sucio) return
  try { const j = await post('/api/caso', { base: S.version, tipo: 'escaneo', margen: { [u().id]: { controles: S.controles } } }); S.version = j.version; sucio = false }
  catch (e) { sucio = false; if (e.status === 409) { await cargar(); aviso('El sistema cambió el margen mientras editabas: se recargó') } else aviso(e.message) }
}
function editado() { sucio = true; trazar(); pintar(); clearTimeout(espera); espera = setTimeout(guardar, 250) }
function agregar(p, sup) {
  const c = { p, modo: 'pegada', sup }, n = S.controles.length
  if (n < 3) { S.controles.push(c); S.sel = n } else {
    let bi = 0, bd = Infinity; const P = new V3(...p)
    S.controles.forEach((a, i) => { const A = new V3(...a.p), AB = new V3(...S.controles[(i + 1) % n].p).sub(A), t = G.clamp(P.clone().sub(A).dot(AB) / (AB.lengthSq() || 1), 0, 1), d = A.addScaledVector(AB, t).distanceTo(P); if (d < bd) { bd = d; bi = i } })
    S.controles.splice(bi + 1, 0, c); S.sel = bi + 1
  }
  editado()
}
const quitar = (i) => { S.controles.splice(i, 1); S.sel = -1; editado() }
function alternar(i) { const c = S.controles[i]; if (!c) return; c.modo = c.modo === 'pegada' ? 'volando' : 'pegada'; if (c.modo === 'pegada') { c.p = G.snapMunon(u(), new V3(...c.p)).toArray(); c.sup = 'muñón' } else c.sup = 'aire'; c.visto = true; editado() }

// ── mano ──
const ray = new THREE.Raycaster(); let arrastre = null, abajo = null
const apunta = (e) => { const r = canvas.getBoundingClientRect(); ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), camera) }
const enEsfera = (e) => { apunta(e); gMargen.updateMatrixWorld(true); return ray.intersectObjects(esferas, false)[0]?.object.userData.i ?? -1 }
const enMalla = () => { const t = S.atravesar ? [mallaDado] : [mallaDado, mallaArc], x = ray.intersectObjects(t, false)[0]; return x ? { p: x.point.toArray(), sup: S.L.escaneo.enMunon(x.point) ? 'muñón' : 'encía' } : null }
canvas.addEventListener('pointerdown', (e) => {
  if (e.button) return
  abajo = { x: e.clientX, y: e.clientY }; if (S.vista !== 'margen') return
  const i = enEsfera(e); if (i < 0) return
  S.sel = i; S.controles[i].visto = true; arrastre = { i, movio: false, plano: new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new V3()), new V3(...S.controles[i].p)) }
  controls.enabled = false; canvas.setPointerCapture(e.pointerId); trazar(); pintar()
})
canvas.addEventListener('pointermove', (e) => {
  if (!arrastre || Math.hypot(e.clientX - abajo.x, e.clientY - abajo.y) < 3 && !arrastre.movio) return
  arrastre.movio = true; apunta(e); const c = S.controles[arrastre.i]
  if (c.modo === 'volando') { const q = ray.ray.intersectPlane(arrastre.plano, new V3()); if (!q) return; c.p = q.toArray() } else { const g = enMalla(); if (!g) return; Object.assign(c, g) }
  trazar()
})
canvas.addEventListener('pointerup', async (e) => {
  if (arrastre) { arrastre = null; controls.enabled = true; editado(); return }
  if (!abajo || e.button || Math.hypot(e.clientX - abajo.x, e.clientY - abajo.y) > 5) return
  apunta(e)
  if (S.vista === 'senalar') { const x = ray.intersectObject(mallaArc, false)[0]; if (x) await senalar(x.point.toArray()); else aviso('Ahí no hay malla') }
  else if (S.vista === 'margen') { const g = enMalla(); if (g) agregar(g.p, g.sup) }
})
canvas.addEventListener('dblclick', (e) => { if (S.vista === 'margen') { const i = enEsfera(e); if (i >= 0) alternar(i) } })
canvas.addEventListener('contextmenu', (e) => { if (S.vista !== 'margen') return; const i = enEsfera(e); if (i >= 0) { e.preventDefault(); quitar(i) } })
addEventListener('keydown', (e) => { if (S.vista !== 'margen' || S.sel < 0) return; if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); quitar(S.sel) } if (e.key.toLowerCase() === 'v') alternar(S.sel) })

// ── servidor ──
async function cargar() {
  const { caso, escaneo } = await (await fetch('/api/caso')).json(); S.esc = escaneo; S.version = caso.version
  if (caso.tipo === 'escaneo') {
    if (S.escenaId !== caso.escena.id || S.vista !== 'margen') await verMargen()
    S.controles = caso.margen[u().id].controles.map((c) => ({ ...c })); S.validaciones = caso.validaciones; trazar(); pintar()
  } else if (escaneo?.inferior) await verCruda(); else { S.vista = 'subir'; pintar() }
}
async function subir(archivo) {
  try { aviso('Leyendo ' + archivo.name + '…'); await post('/api/malla?rol=inferior&nombre=' + encodeURIComponent(archivo.name), archivo, { 'Content-Type': 'application/octet-stream' }); S.escenaId = null; await cargar(); aviso('Haz clic en la superficie oclusal del muñón') } catch (e) { aviso(e.message) }
}
async function senalar(punto, opciones = {}) {
  try { aviso('Midiendo el muñón…'); await post('/api/semilla', { punto, ...opciones }); await post('/api/proponer', {}); S.escenaId = null; S.sel = -1; await cargar(); aviso('Margen propuesto: mira las esferas con aro rojo') } catch (e) { aviso(e.message) }
}
const inclinar = (i, g) => { const e = S.esc.escena, v = [...e.opciones.inclinar]; v[i] += g; return senalar(e.semilla, { ...e.opciones, inclinar: v }) }
async function recalcular() { try { await guardar(); await post('/api/proponer', {}); S.sel = -1; await cargar() } catch (e) { aviso(e.message) } }
async function validar() {
  try { await guardar(); await post('/api/validar', { que: 'margen', id: u().id, revisadas: S.controles.map((c, i) => (c.revisar && c.visto ? i + 1 : 0)).filter(Boolean) }, { ...J, 'X-Origen': 'pagina' }); await cargar(); aviso('Margen validado') } catch (e) { aviso(e.message) }
}
setInterval(async () => { // si el LLM corrige por el hub, se ve aquí
  if (sucio || arrastre || S.vista !== 'margen') return
  try { const { caso } = await (await fetch('/api/caso')).json(); if (caso.version !== S.version && !sucio && !arrastre) await cargar() } catch { /* servidor detenido */ }
}, 1200)

// ── panel ──
let avT; function aviso(t) { const a = $('#aviso'); a.textContent = t; a.classList.add('on'); clearTimeout(avT); avT = setTimeout(() => a.classList.remove('on'), 3200) }
const chip = (t, f) => h('button', { class: 'chip', onclick: f }, t)
function pintar() {
  if (S.vista === 'subir') {
    const inp = h('input', { type: 'file', accept: '.stl,.ply', style: 'display:none', onchange: (e) => e.target.files[0] && subir(e.target.files[0]) })
    return panel.replaceChildren(h('h2', {}, 'Carga tu escaneo'), h('div', { class: 'zona', onclick: () => inp.click() }, h('b', {}, 'Arrastra aquí un .stl o .ply, o haz clic'), h('span', {}, 'Se lee en esta máquina y no sale de ella.')), inp)
  }
  if (S.vista === 'senalar') return panel.replaceChildren(h('h2', {}, 'Señala el muñón'), h('p', {}, 'Gira la malla y haz clic en la superficie oclusal del diente preparado.'), h('div', { class: 'fila' }, chip('Cambiar escaneo', () => { S.vista = 'subir'; pintar() })))
  const c = S.calc, pend = S.controles.filter((x) => x.revisar && !x.visto).length, ok = valido(), y = panel.scrollTop
  panel.replaceChildren(
    h('h2', {}, 'Margen'),
    h('p', { class: 'nota' }, 'Arrastra una esfera para moverla. Doble clic: pegada o volando. Clic en el muñón: añadir. Clic derecho: quitar.'),
    h('label', { class: 'sw' }, h('input', { type: 'checkbox', checked: S.atravesar, onchange: (e) => { S.atravesar = e.target.checked } }), 'Atravesar encía y vecinos'),
    h('div', { class: 'puntos' }, S.controles.map((p, i) => h('div', { class: 'pto' + (i === S.sel ? ' sel' : ''), title: (p.motivos || []).join(' · '), onclick: () => { S.sel = i; p.visto = true; editado() } }, h('i', {}, i + 1), h('span', {}, p.revisar && !p.visto ? h('b', { style: 'color:var(--rojo)' }, (p.motivos?.[0] || 'revisar').split(':')[0]) : p.sup === 'aire' ? 'en el aire' : 'sobre ' + p.sup), h('button', { class: 'modo' + (p.modo === 'volando' ? ' v' : ''), onclick: (e) => { e.stopPropagation(); alternar(i) } }, p.modo), h('button', { class: 'x', 'aria-label': 'Quitar esfera ' + (i + 1), onclick: (e) => { e.stopPropagation(); quitar(i) } }, '×')))),
    c ? h('p', { class: 'nota' }, `Perímetro ${f2(c.perimetroMm, 1)} mm · bajo la encía ${f2(c.subgingivalPct, 0)} % · separación máxima ${f2(c.vueloMaxMm)} mm`) : '',
    h('div', { class: 'fila' }, ok ? h('span', {}, '✓ Validado') : h('button', { class: 'boton principal', disabled: S.controles.length < 6 || pend > 0, onclick: validar }, S.controles.length < 6 ? 'Faltan esferas' : pend ? `Mira ${pend} esfera${pend > 1 ? 's' : ''} marcada${pend > 1 ? 's' : ''}` : 'Validar margen'), ok ? h('a', { class: 'boton', href: '/api/margen/exportar?formato=pts' }, 'Descargar .pts') : '', ok ? h('a', { class: 'boton', href: '/api/margen/exportar' }, 'Descargar .json') : ''),
    h('div', { class: 'fila' }, chip('Recalcular', recalcular), chip('Otro muñón', verCruda), chip('Cambiar escaneo', () => { S.vista = 'subir'; pintar() })),
    h('details', { open: S.ejeAbierto, ontoggle: (e) => { S.ejeAbierto = e.target.open } }, h('summary', {}, 'El muñón se ve inclinado'), h('div', { class: 'fila' }, chip('Vestibular 5°', () => inclinar(0, 5)), chip('Lingual 5°', () => inclinar(0, -5)), chip('Izquierda 5°', () => inclinar(1, -5)), chip('Derecha 5°', () => inclinar(1, 5)), chip('Invertir', () => senalar(S.esc.escena.semilla, { ...S.esc.escena.opciones, invertirArriba: !S.esc.escena.opciones.invertirArriba })))))
  panel.scrollTop = y
}
addEventListener('dragover', (e) => e.preventDefault()); addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer.files[0]) subir(e.dataTransfer.files[0]) })
addEventListener('resize', tamano); tamano(); bucle(); cargar().catch((e) => aviso(e.message))
window.__margen = { S, camera, controls, THREE, dibujar }
