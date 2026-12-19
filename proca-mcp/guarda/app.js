// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// PROCA Guarda — la página (presentación). El caso vive en el servidor local; aquí el humano mira la guarda sobre los
// escaneos, recorre las excursiones, mueve el contorno, cambia opciones, valida y genera. Dibuja sólo cuando algo cambia
// (sin bucle de animación): window.__guarda.dibujar() sirve para pruebas en paneles donde rAF no corre.
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/OrbitControls.js'

const $ = (id) => document.getElementById(id)
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const aviso = (t, ms = 2600) => { const a = $('aviso'); a.textContent = t; a.style.display = t ? 'block' : 'none'; clearTimeout(aviso.t); if (t && ms) aviso.t = setTimeout(() => (a.style.display = 'none'), ms) }
async function api(ruta, cuerpo, extra = {}) {
  const r = await fetch(ruta, cuerpo ? { method: 'POST', headers: { 'Content-Type': 'application/json', ...extra }, body: JSON.stringify(cuerpo) } : {})
  const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Error'); return j
}

// ---------------------------------------------------------------- escena
const lienzo = $('lienzo'), rend = new THREE.WebGLRenderer({ canvas: lienzo, antialias: true })
rend.setPixelRatio(Math.min(2, devicePixelRatio)); rend.setClearColor(0xe6e9eb)
const escena = new THREE.Scene(), cam = new THREE.PerspectiveCamera(30, 1, 1, 2000)
escena.add(new THREE.HemisphereLight(0xffffff, 0x9aa3ad, 1.6)); const sol = new THREE.DirectionalLight(0xffffff, 1.4); escena.add(sol)
const ctl = new OrbitControls(cam, lienzo); ctl.addEventListener('change', () => dibujar())
function tam() { const w = innerWidth, h = innerHeight; rend.setSize(w, h, false); cam.aspect = w / h; if (w > 900) cam.setViewOffset(w, h, -220, 0, w, h); else cam.clearViewOffset(); cam.updateProjectionMatrix(); dibujar() }
addEventListener('resize', tam)
let pend = false
function dibujar() { if (pend) return; pend = true; queueMicrotask(() => { pend = false; sol.position.copy(cam.position); rend.render(escena, cam) }) }

function leerSTL(buf) {
  const dv = new DataView(buf), n = dv.getUint32(80, true), pos = new Float32Array(n * 9)
  for (let t = 0; t < n; t++) for (let k = 0; k < 9; k++) pos[t * 9 + k] = dv.getFloat32(84 + t * 50 + 12 + k * 4, true)
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.computeVertexNormals(); return g
}
const mat = (color, op = 1) => new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0, side: THREE.DoubleSide, transparent: op < 1, opacity: op, depthWrite: op >= 1 })
const M = { sup: null, inf: null, guarda: null }
async function malla(k, ruta, color, op) {
  const g = leerSTL(await (await fetch(`/api/malla/${ruta}.stl?t=${Date.now()}`)).arrayBuffer())
  if (M[k]) { M[k].geometry.dispose(); M[k].geometry = g } else { M[k] = new THREE.Mesh(g, mat(color, op)); M[k].matrixAutoUpdate = false; escena.add(M[k]) }
}

// ---------------------------------------------------------------- estado
let F = null, est = null, ctrl = [], puntos = null, ocupado = false
const p3 = ([u, w], h) => new THREE.Vector3(...[0, 1, 2].map((i) => F.o[i] + F.a[i] * u + F.w[i] * w + F.n[i] * h))
function dibujarContorno() {
  if (puntos) { escena.remove(puntos); puntos.traverse((o) => o.geometry?.dispose()) }
  puntos = new THREE.Group()
  const h = F.cobertura, geo = new THREE.SphereGeometry(0.7, 12, 8), m = new THREE.MeshBasicMaterial({ color: 0xd98a0b })
  ctrl.forEach((q, i) => { const s = new THREE.Mesh(geo, m); s.position.copy(p3(q, h)); s.userData.i = i; puntos.add(s) })
  const lin = new THREE.BufferGeometry().setFromPoints([...ctrl, ctrl[0]].map((q) => p3(q, h)))
  puntos.add(new THREE.Line(lin, new THREE.LineBasicMaterial({ color: 0xd98a0b })))
  escena.add(puntos); dibujar()
}
async function pose() {
  if (!M.inf) return
  const r = await api(`/api/pose?exc=${$('exc').value}&s=${$('s').value}`)
  M.inf.matrix.set(...r.M); M.inf.matrixWorldNeedsUpdate = true; dibujar()
}
function panel() {
  const e = est, crit = e.criterios || [], med = e.medidas || {}, val = e.validado && e.validado.huella === e.huella
  const exc = med.excursiones || {}, nom = { protrusiva: 'Protrusiva', lateral_d: 'Lateralidad derecha', lateral_i: 'Lateralidad izquierda' }
  const o = e.opciones || {}, num = (k, t, paso = 0.1) => `<div class="fila"><label for="o_${k}">${t}</label><input type="number" id="o_${k}" step="${paso}" value="${o[k]}"></div>`
  $('panel').innerHTML = `
    <h2>Caso</h2>
    <p class="chico">${esc(e.caso?.alias || e.caso?.caso)} · mordida ${esc(e.caso?.mordida)} · parámetros medidos ${esc(e.caso?.parametros_medidos)} · bisagra <b>${esc(e.montaje)}</b></p>
    <h2>Lo que el sistema propone</h2>
    <p>Apertura en la bisagra <b>${e.apertura_bisagra_grados}°</b> (la decide ${esc(e.limita_la_apertura)}) · incisal ${med.apertura_incisal?.vertical_mm} mm · molares ${med.apertura_incisal?.molares_vertical_mm} mm</p>
    <p>Espesor en la mesa ${med.espesor?.minimo_en_mesa_mm} mm · mínimo ${med.espesor?.minimo_mm} mm · ${med.malla?.volumen_ml} ml · contorno ${e.contorno?.puntos} puntos</p>
    <ul>${(e.rampas || []).map((r) => `<li>${r.falta ? `<span class="rev">${esc(r.nombre)}: ${esc(r.falta)}</span>` : `Rampa ${esc(r.nombre)} · guía ${r.diente_guia} · ${r.angulo}° · ${r.largo_mm} mm`}</li>`).join('')}</ul>
    <h2>Criterios</h2>
    <ul>${crit.map((c) => `<li class="${c.ok ? 'ok' : 'mal'}">${c.ok ? '✓' : '✗'} ${esc(c.texto)}</li>`).join('')}</ul>
    <h2>Mira esto antes de validar</h2>
    <ul>${(e.revisar || []).map((t) => `<li class="rev">${esc(t)}</li>`).join('') || '<li class="ok">Nada pendiente.</li>'}</ul>
    <h2>Excursiones</h2>
    <ul>${Object.entries(exc).map(([k, x]) => `<li>${nom[k]}: guía ${x.guia?.join(', ') || '—'}; posteriores a ${x.desoclusion_posterior?.find((d) => d.condilo_mm === 2)?.posterior_min_mm ?? '—'} mm con 2 mm${x.interferencias?.length ? ` · <span class="mal">interferencias ${x.interferencias.join(', ')}</span>` : ''}</li>`).join('')}</ul>
    ${e.condilos ? `<h2>Cóndilos del CBCT</h2><p class="chico">${esc(e.condilos.estado)} · derecho r ${e.condilos.derecho?.radio_mm} mm · izquierdo r ${e.condilos.izquierdo?.radio_mm} mm · distancia ${e.condilos.distancia_intercondilar_mm} mm</p><img class="cbct" alt="Cortes sagitales de los cóndilos" src="/api/vista?tipo=cbct&t=${Date.now()}">` : ''}
    <h2>Opciones</h2>
    ${num('espesor_min', 'Espesor mínimo en la mesa (mm)')}${num('cobertura', 'Cobertura sobre el plano (mm)', 0.5)}${num('pared', 'Pared más allá de los dientes (mm)')}
    ${num('angulo_canino', 'Rampa canina (°, 0 = sin)', 1)}${num('angulo_protrusivo', 'Rampa anterior (°, 0 = sin)', 1)}${num('radio_mesa', 'Radio de la mesa curva (mm)', 1)}
    <div class="fila"><label><input type="checkbox" id="o_rampas" ${o.rampas ? 'checked' : ''}> Con rampas</label><button id="recalc">Recalcular</button><button id="sugerir">Contorno sugerido</button></div>
    <h2>Validar y generar</h2>
    <p class="chico">Huella de lo que ves: <span class="huella">${esc(e.huella)}</span> ${val ? `<b class="ok">· validada por ${esc(e.validado.por)}</b>` : '· sin validar'}</p>
    <div class="fila"><button id="validar" class="prim" ${val ? 'disabled' : ''}>Valido esta guarda</button><button id="generar" ${val && crit.every((c) => c.ok) ? '' : 'disabled'}>Generar STL</button></div>
    <p id="salida" class="chico"></p>
    <p class="chico">Evidencia digital, no validación clínica. Caso de demostración: Figshare 10.6084/m9.figshare.26965903 (CC BY 4.0).</p>`
  $('recalc').onclick = () => recalcular({ opciones: Object.fromEntries([...['espesor_min', 'cobertura', 'pared', 'angulo_canino', 'angulo_protrusivo', 'radio_mesa'].map((k) => [k, +$('o_' + k).value]), ['rampas', $('o_rampas').checked]]) })
  $('sugerir').onclick = () => recalcular({ contorno: 'sugerir' })
  $('validar').onclick = async () => { try { est = { ...est, ...(await api('/api/validar', { huella: est.huella }, { 'X-Origen': 'pagina' })) }; panel(); aviso('Validada') } catch (x) { aviso(x.message, 5000) } }
  $('generar').onclick = async () => { try { const r = await api('/api/generar', {}); $('salida').textContent = `Listo: ${r.carpeta} (${r.volumen_ml} ml)` } catch (x) { aviso(x.message, 6000) } }
}
async function recalcular(cuerpo) {
  if (ocupado) return; ocupado = true; aviso('Calculando y verificando…', 0)
  try { await api('/api/proponer', cuerpo); await cargar(false); aviso('Listo') } catch (x) { aviso(x.message, 6000) } finally { ocupado = false }
}
async function cargar(encuadrar = true) {
  est = await api('/api/estado'); const m = await api('/api/marco'); F = m; ctrl = m.contorno.map((q) => [...q])
  await Promise.all([M.sup ? null : malla('sup', 'superior', 0xe9e2cf, 1), M.inf ? null : malla('inf', 'inferior', 0xd5dde6, 1), malla('guarda', 'guarda', 0x7cc4b8, 0.82)].filter(Boolean))
  M.guarda.renderOrder = 2
  if (encuadrar) {
    const c = new THREE.Vector3(...F.o), n = new THREE.Vector3(...F.n), a = new THREE.Vector3(...F.a)
    cam.up.copy(n); cam.position.copy(c).addScaledVector(a, 170).addScaledVector(n, -80); ctl.target.copy(c); ctl.update()
  }
  dibujarContorno(); panel(); await pose()
}

// ---------------------------------------------------------------- arrastrar puntos del contorno
const ray = new THREE.Raycaster(), ptr = new THREE.Vector2()
let arr = -1
const enPlano = (ev) => {
  ptr.set((ev.clientX / innerWidth) * 2 - 1, -(ev.clientY / innerHeight) * 2 + 1); ray.setFromCamera(ptr, cam)
  const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(...F.n), p3([0, 0], F.cobertura)), q = new THREE.Vector3()
  return ray.ray.intersectPlane(pl, q) ? q : null
}
lienzo.addEventListener('pointerdown', (ev) => {
  if (!puntos || ocupado) return
  ptr.set((ev.clientX / innerWidth) * 2 - 1, -(ev.clientY / innerHeight) * 2 + 1); ray.setFromCamera(ptr, cam)
  const hit = ray.intersectObjects(puntos.children.filter((o) => o.isMesh))[0]
  if (hit) { arr = hit.object.userData.i; ctl.enabled = false; lienzo.setPointerCapture(ev.pointerId) }
})
lienzo.addEventListener('pointermove', (ev) => {
  if (arr < 0) return
  const q = enPlano(ev); if (!q) return
  const d = [q.x - F.o[0], q.y - F.o[1], q.z - F.o[2]], u = d[0] * F.a[0] + d[1] * F.a[1] + d[2] * F.a[2], w = d[0] * F.w[0] + d[1] * F.w[1] + d[2] * F.w[2]
  ctrl[arr] = [+u.toFixed(2), +w.toFixed(2)]; dibujarContorno()
})
lienzo.addEventListener('pointerup', () => { if (arr < 0) return; arr = -1; ctl.enabled = true; recalcular({ contorno: ctrl }) })

$('exc').onchange = pose
$('s').oninput = () => { $('sv').textContent = $('s').value; pose() }
for (const [id, k] of [['verG', 'guarda'], ['verS', 'sup'], ['verI', 'inf']]) $(id).onchange = () => { if (M[k]) M[k].visible = $(id).checked; dibujar() }
setInterval(() => fetch('/api/marco').catch(() => {}), 10000) // la página sigue abierta (lo ve el hub)
window.__guarda = { dibujar: () => { pend = false; sol.position.copy(cam.position); rend.render(escena, cam) }, estado: () => est, ctrl: () => ctrl }
tam()
cargar().catch((x) => { $('panel').innerHTML = `<p class="mal">${esc(x.message)}</p><p class="chico">Si el servidor acaba de arrancar, carga el caso desde el chat (guarda_caso) o recarga.</p>` })
