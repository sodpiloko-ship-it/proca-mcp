// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Página de PROCA Fresado. SIN BOTONES DE INICIO: soltar los STL o mover cualquier control
 *  reenvía el trabajo y el servicio coloca, genera y simula solo. Esta página sólo muestra. */
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { STLLoader } from 'three/addons/loaders/STLLoader.js'

const $ = (id) => document.getElementById(id)
const crear = (tag, props = {}, hijos = []) => { const e = Object.assign(document.createElement(tag), props); for (const h of [].concat(hijos)) e.append(h); return e }
const n = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—')
const FASES = { desbaste: '#c98a2b', semiacabado: '#8a6fd1', acabado: '#1f8f6b', resto: '#d1437c', corte: '#d14a2b' }
const NOMBRE_FASE = { desbaste: 'Desbaste', semiacabado: 'Semiacabado', acabado: 'Acabado', resto: 'Resto fino', corte: 'Corte de conectores' }
const NOMBRE_LADO = { arriba: 'oclusal', abajo: 'asiento' }
const EJES = { 'z+': [0, 0, 1], 'z-': [0, 0, -1], 'y+': [0, 1, 0], 'y-': [0, -1, 0], 'x+': [1, 0, 0], 'x-': [-1, 0, 0] }

const S = { cat: null, srv: null, def: null, vMallas: -1, vTray: -1, tray: null, sello: `s${Date.now().toString(36)}`, ver: { disco: true, conectores: true, rapidos: false, ...Object.fromEntries(Object.keys(FASES).map((f) => [f, f !== 'desbaste'])) } }

// ---- Visor ---------------------------------------------------------------------------------
const lienzo = $('lienzo')
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
renderer.setPixelRatio(Math.min(2, devicePixelRatio))
lienzo.append(renderer.domElement)
const escena = new THREE.Scene()
escena.background = new THREE.Color('#ffffff')
const camara = new THREE.PerspectiveCamera(32, 1, 0.1, 2000)
camara.up.set(0, 0, 1)
camara.position.set(-60, -95, 70)
const controles = new OrbitControls(camara, renderer.domElement)
controles.enableDamping = true
escena.add(new THREE.HemisphereLight('#ffffff', '#9aa5a0', 1.15))
const sol = new THREE.DirectionalLight('#ffffff', 1.5)
sol.position.set(-40, -60, 90)
escena.add(sol)
const G = { disco: new THREE.Group(), piezas: new THREE.Group(), conectores: new THREE.Group(), tray: new THREE.Group() }
for (const g of Object.values(G)) escena.add(g)
const punta = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), new THREE.MeshStandardMaterial({ color: '#30383b', metalness: 0.5, roughness: 0.35 }))
punta.visible = false
escena.add(punta)

function medirLienzo() {
  const w = lienzo.clientWidth, h = lienzo.clientHeight
  if (!w || !h) return
  renderer.setSize(w, h, false)
  camara.aspect = w / h
  camara.updateProjectionMatrix()
}
new ResizeObserver(medirLienzo).observe(lienzo)
function cuadro() { controles.update(); renderer.render(escena, camara) }
renderer.setAnimationLoop(cuadro)

function vaciar(grupo) {
  for (const o of [...grupo.children]) {
    grupo.remove(o)
    o.traverse?.((x) => { x.geometry?.dispose(); if (x.material) for (const m of [].concat(x.material)) m.dispose() })
  }
}

/** Material que pinta cada punto de la corona con el color de la capa del disco en la que cae. */
function materialPorCapas(capas) {
  const zs = new Float32Array(8).fill(-1e6), colores = Array.from({ length: 8 }, () => new THREE.Color('#e8dcc0'))
  capas.slice(0, 8).forEach((c, i) => { zs[i] = c.zArriba; colores[i] = new THREE.Color(c.color) })
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0, side: THREE.DoubleSide })
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.capaZ = { value: zs }
    sh.uniforms.capaColor = { value: colores }
    sh.uniforms.nCapas = { value: Math.min(8, capas.length) }
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vZDisco;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvZDisco = position.z;')
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vZDisco;\nuniform float capaZ[8];\nuniform vec3 capaColor[8];\nuniform int nCapas;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 cc = capaColor[0];
        float raya = 1.0;
        for (int i = 0; i < 8; i++) {
          if (i < nCapas && vZDisco <= capaZ[i]) cc = capaColor[i];
          if (i > 0 && i < nCapas && abs(vZDisco - capaZ[i]) < 0.04) raya = 0.62;
        }
        diffuseColor.rgb = cc * raya;`)
  }
  return mat
}

function dibujarDisco(disco) {
  vaciar(G.disco)
  for (const c of disco.capas) {
    const alto = c.zArriba - c.zAbajo
    const geo = new THREE.CylinderGeometry(disco.radioUtil, disco.radioUtil, alto, 96, 1, true).rotateX(Math.PI / 2).translate(0, 0, (c.zArriba + c.zAbajo) / 2)
    G.disco.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: c.color, transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide })))
  }
  const aro = (z, color) => {
    const pts = []
    for (let k = 0; k <= 128; k++) pts.push(new THREE.Vector3(disco.radioUtil * Math.cos(2 * Math.PI * k / 128), disco.radioUtil * Math.sin(2 * Math.PI * k / 128), z))
    G.disco.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color })))
  }
  aro(disco.capas[0].zArriba, '#5d6f68')
  for (const c of disco.capas) aro(c.zAbajo, c.indice === disco.capas.length - 1 ? '#5d6f68' : '#a4947a')
}

async function cargarPiezas(version, colocacion) {
  const cargador = new STLLoader(), mat = materialPorCapas(colocacion.disco.capas), nuevas = []
  for (const u of colocacion.unidades) {
    const buf = await (await fetch(`/api/malla?unidad=${encodeURIComponent(u.id)}&v=${version}`)).arrayBuffer()
    if (S.srv.version !== version) return
    const geo = cargador.parse(buf)
    geo.computeVertexNormals()
    nuevas.push(new THREE.Mesh(geo, mat))
  }
  vaciar(G.piezas)
  for (const m of nuevas) G.piezas.add(m)
  dibujarDisco(colocacion.disco)
  encuadrar()
}

function encuadrar() {
  const caja = new THREE.Box3().setFromObject(G.piezas)
  if (caja.isEmpty()) return
  const centro = caja.getCenter(new THREE.Vector3()), tam = Math.max(10, caja.getSize(new THREE.Vector3()).length())
  controles.target.copy(centro)
  camara.position.copy(centro).add(new THREE.Vector3(-0.55, -0.95, 0.75).normalize().multiplyScalar(tam * 2.3))
  camara.near = tam / 100; camara.far = tam * 60
  camara.updateProjectionMatrix()
}

function dibujarConectores(conectores) {
  vaciar(G.conectores)
  for (const lista of Object.values(conectores || {})) for (const c of lista) {
    const a = new THREE.Vector3(...c.p0), b = new THREE.Vector3(...c.p1), largo = a.distanceTo(b)
    const geo = new THREE.CylinderGeometry(c.r1, c.r0, largo, 20)
    const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: c.cortar ? '#e08a4a' : '#2f8f72', roughness: 0.6 }))
    m.position.copy(a).add(b).multiplyScalar(0.5)
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize())
    G.conectores.add(m)
  }
}

/** Trayectorias: un solo LineSegments en el orden del programa; el deslizador mueve drawRange. */
function dibujarTrayectorias() {
  vaciar(G.tray)
  S.tramos = []
  punta.visible = false
  if (!S.tray) { actualizarRecorrido(); return }
  const pos = [], col = [], gris = new THREE.Color('#b4bfbb')
  for (const op of S.tray) {
    if (!S.ver[op.fase]) continue
    const c = new THREE.Color(FASES[op.fase] || '#555'), p = op.puntos, inicio = pos.length / 6
    for (let i = 4; i < p.length; i += 4) {
      const rapido = p[i + 3] === 0
      if (rapido && !S.ver.rapidos) continue
      pos.push(p[i - 4], p[i - 3], p[i - 2], p[i], p[i + 1], p[i + 2])
      const k = rapido ? gris : c
      col.push(k.r, k.g, k.b, k.r, k.g, k.b)
    }
    S.tramos.push({ op, inicio, fin: pos.length / 6 })
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  S.lineas = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55 }))
  S.lineas.frustumCulled = false
  G.tray.add(S.lineas)
  actualizarRecorrido()
}

function actualizarRecorrido() {
  const total = S.lineas ? S.lineas.geometry.attributes.position.count / 2 : 0
  const hasta = Math.round(total * Number($('avance').value) / 1000)
  if (S.lineas && G.tray.children.length) S.lineas.geometry.setDrawRange(0, hasta * 2)
  const t = (S.tramos || []).find((x) => hasta > x.inicio && hasta <= x.fin) || (hasta >= total ? (S.tramos || []).at(-1) : null)
  if (!total || !t) { $('opActual').textContent = S.tray ? 'Inicio' : 'Sin trayectorias'; punta.visible = false; return }
  $('opActual').textContent = `${NOMBRE_FASE[t.op.fase]} · ${NOMBRE_LADO[t.op.lado]} · bola ${t.op.diametroMm} mm · ${t.op.unidad}`
  const a = S.lineas.geometry.attributes.position, i = Math.max(0, hasta * 2 - 1), r = t.op.diametroMm / 2
  // La punta de la fresa es el polo de la bola: el centro va un radio hacia el lado del husillo.
  punta.scale.setScalar(r)
  punta.position.set(a.getX(i), a.getY(i), a.getZ(i) + (t.op.lado === 'arriba' ? r : -r))
  punta.visible = hasta < total
}

// ---- Trabajo: controles → definición → servicio ---------------------------------------------
let espera = null
function enviar(ya = false) {
  clearTimeout(espera)
  if (!S.def?.unidades?.length) return
  S.pendiente = true
  espera = setTimeout(async () => {
    S.pendiente = false
    S.enviando = (S.enviando || 0) + 1
    try {
      const r = await fetch('/api/trabajo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(S.def) })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error)
      S.vPropia = j.version
      mostrarError('')
    } catch (e) { mostrarError(e.message) } finally { S.enviando-- }
  }, ya ? 0 : 400)
}

function defBase() {
  const c = S.cat, id = Object.keys(c.discos)[0]
  return {
    nombre: 'trabajo', maquina: 'roland-dwx-53d', unidades: [],
    disco: { id, grosorMm: 18, factorContraccion: c.discos[id].factorContraccion },
    reglas: { ligadura: c.reglasBase.ligadura, transicion: { ...c.reglasBase.transicion }, inclinacionMaxGrados: c.reglasBase.inclinacionMaxGrados },
    params: { celdaMm: c.paramsBase.celdaMm, conectores: { cantidad: c.paramsBase.conectores.cantidad, conservar: c.paramsBase.conectores.conservar } },
  }
}

function completar(def) {
  const b = defBase()
  return {
    ...b, ...def,
    disco: { ...b.disco, ...(def.disco || {}) },
    reglas: { ...b.reglas, ...(def.reglas || {}), transicion: { ...b.reglas.transicion, ...(def.reglas?.transicion || {}) } },
    params: { ...b.params, ...(def.params || {}), conectores: { ...b.params.conectores, ...(def.params?.conectores || {}) } },
  }
}

function pintarControles() {
  const d = S.def
  $('disco').value = d.disco.id
  $('grosor').value = String(d.disco.grosorMm)
  $('factor').value = d.disco.factorContraccion
  $('ligadura').value = d.reglas.ligadura
  const ps = d.planoSonrisa, clave = !ps ? 'auto' : Object.keys(EJES).find((k) => EJES[k].every((v, i) => Math.abs(v - ps[i]) < 1e-6)) || 'diseno'
  $('sonrisa').querySelector('[value=diseno]').hidden = clave !== 'diseno'
  $('sonrisa').value = clave
  $('distancia').value = d.reglas.transicion.distanciaMm
  $('distanciaVal').textContent = `${n(d.reglas.transicion.distanciaMm, 1)} mm`
  $('frontera').value = d.reglas.transicion.frontera
  $('inclinacion').value = d.reglas.inclinacionMaxGrados
  $('conCantidad').value = d.params.conectores.cantidad
  $('conConservar').value = d.params.conectores.conservar
  const celdas = [...$('celda').options].map((o) => Number(o.value))
  $('celda').value = String(celdas.reduce((a, b) => (Math.abs(b - d.params.celdaMm) < Math.abs(a - d.params.celdaMm) ? b : a)))
}

function enlazarControles() {
  const num = (id, min, max) => Math.max(min, Math.min(max, Number($(id).value)))
  const cambios = {
    disco: () => { S.def.disco.id = $('disco').value; S.def.disco.factorContraccion = S.cat.discos[S.def.disco.id].factorContraccion; $('factor').value = S.def.disco.factorContraccion },
    grosor: () => { S.def.disco.grosorMm = Number($('grosor').value) },
    factor: () => { S.def.disco.factorContraccion = num('factor', 1, 1.4) },
    ligadura: () => { S.def.reglas.ligadura = $('ligadura').value },
    sonrisa: () => { const v = $('sonrisa').value; if (v === 'auto') delete S.def.planoSonrisa; else if (EJES[v]) S.def.planoSonrisa = EJES[v] },
    distancia: () => { S.def.reglas.transicion.distanciaMm = Number($('distancia').value); $('distanciaVal').textContent = `${n(S.def.reglas.transicion.distanciaMm, 1)} mm` },
    frontera: () => { S.def.reglas.transicion.frontera = Math.round(num('frontera', 1, 8)) },
    inclinacion: () => { S.def.reglas.inclinacionMaxGrados = num('inclinacion', 0, 35) },
    conCantidad: () => { S.def.params.conectores.cantidad = Math.round(num('conCantidad', 1, 6)) },
    conConservar: () => { S.def.params.conectores.conservar = Math.round(num('conConservar', 0, 6)) },
    celda: () => { S.def.params.celdaMm = Number($('celda').value) },
  }
  for (const [id, fn] of Object.entries(cambios)) $(id).addEventListener('input', () => { if (!S.def) S.def = defBase(); fn(); enviar() })
  $('avance').addEventListener('input', actualizarRecorrido)
}

function pintarConmutadores() {
  const caja = $('conmutadores')
  caja.replaceChildren()
  const casilla = (clave, texto, color) => {
    const c = crear('input', { type: 'checkbox', checked: S.ver[clave] })
    c.addEventListener('change', () => { S.ver[clave] = c.checked; aplicarVisibilidad(); if (clave in FASES || clave === 'rapidos') dibujarTrayectorias() })
    caja.append(crear('label', {}, [c, ...(color ? [crear('i', { style: `background:${color}` })] : []), texto]))
  }
  casilla('disco', 'Capas del disco')
  casilla('conectores', 'Conectores')
  for (const [f, color] of Object.entries(FASES)) casilla(f, NOMBRE_FASE[f], color)
  casilla('rapidos', 'Rápidos', '#b4bfbb')
}
function aplicarVisibilidad() { G.disco.visible = S.ver.disco; G.conectores.visible = S.ver.conectores }

// ---- Archivos que entran --------------------------------------------------------------------
async function recibir(archivos) {
  const stl = [...archivos].filter((f) => /\.stl$/i.test(f.name))
  if (!stl.length) { mostrarError('Sólo se aceptan archivos .stl'); return }
  if (!S.def) S.def = defBase()
  $('etapa').textContent = 'Subiendo piezas'
  try {
    for (const f of stl) {
      const r = await fetch(`/api/subir?nombre=${encodeURIComponent(f.name)}&sello=${S.sello}`, { method: 'POST', body: await f.arrayBuffer() })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error)
      let id = j.nombre.replace(/\.stl$/i, ''), k = 2
      while (S.def.unidades.some((u) => u.id === id)) id = `${j.nombre.replace(/\.stl$/i, '')} (${k++})`
      S.def.unidades.push({ id, stl: j.ruta, visible: true })
    }
    if (S.def.nombre === 'trabajo') S.def.nombre = S.def.unidades[0].id
    document.body.classList.remove('vacio')
    enviar(true)
  } catch (e) { mostrarError(e.message) }
}
function enlazarArrastre() {
  let dentro = 0
  addEventListener('dragenter', (e) => { e.preventDefault(); dentro++; document.body.classList.add('arrastrando') })
  addEventListener('dragleave', () => { if (--dentro <= 0) { dentro = 0; document.body.classList.remove('arrastrando') } })
  addEventListener('dragover', (e) => e.preventDefault())
  addEventListener('drop', (e) => { e.preventDefault(); dentro = 0; document.body.classList.remove('arrastrando'); recibir(e.dataTransfer.files) })
  $('soltar').addEventListener('click', () => $('archivosEntrada').click())
  $('archivosEntrada').addEventListener('change', (e) => { recibir(e.target.files); e.target.value = '' })
}

// ---- Paneles --------------------------------------------------------------------------------
function mostrarError(texto) { $('mensaje').hidden = !texto; $('mensaje').textContent = texto || '' }

function pintarUnidades(colocacion) {
  const ul = $('unidades')
  ul.replaceChildren()
  for (const u of S.def?.unidades || []) {
    const l = colocacion?.unidades.find((x) => x.id === u.id)
    const visible = crear('input', { type: 'checkbox', checked: u.visible !== false })
    visible.addEventListener('change', () => { u.visible = visible.checked; enviar() })
    const confirmado = crear('input', { type: 'checkbox', checked: !!u.eje, disabled: !l && !u.eje })
    confirmado.addEventListener('change', () => { if (confirmado.checked) u.eje = l.ejeOriginal; else delete u.eje; enviar() })
    const invertir = crear('button', { className: 'enlace', type: 'button', textContent: 'Invertir eje', disabled: !l })
    invertir.addEventListener('click', () => { u.eje = l.ejeOriginal.map((v) => -v); enviar(true) })
    const quitar = crear('button', { className: 'enlace', type: 'button', textContent: 'Quitar' })
    quitar.addEventListener('click', () => { S.def.unidades = S.def.unidades.filter((x) => x !== u); if (S.def.unidades.length) enviar(true); else pintarUnidades(null) })
    ul.append(crear('li', {}, [
      crear('div', { className: 'nombre', textContent: u.id }),
      crear('div', { className: 'fila' }, [
        crear('span', { className: `etiqueta ${u.eje ? 'bien' : 'duda'}`, textContent: u.eje ? 'eje confirmado' : 'eje estimado' }),
        ...(l ? [crear('span', { className: 'etiqueta', textContent: `incl. ${n(l.inclinacionGrados, 1)}°` })] : []),
      ]),
      crear('div', { className: 'fila' }, [crear('label', {}, [visible, 'Zona estética']), crear('label', {}, [confirmado, 'Eje confirmado']), invertir, quitar]),
    ]))
  }
}

function pintarLeyenda(disco) {
  const ul = $('leyendaCapas')
  ul.replaceChildren()
  let previo = 0
  for (const c of disco.capas) {
    const alto = c.zArriba - c.zAbajo
    ul.append(crear('li', {}, [crear('i', { style: `background:${c.color}` }), crear('span', { textContent: c.nombre + (c.resistenciaMPa ? ` · ${c.resistenciaMPa} MPa` : '') }), crear('span', { textContent: `${n(previo, 1)}–${n(previo + alto, 1)} mm` })]))
    previo += alto
  }
}

function pintarReglas(informe) {
  const caja = $('reglas')
  caja.replaceChildren()
  const grupos = new Map()
  for (const r of informe) { const k = r.unidad || ''; if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(r) }
  for (const [unidad, lista] of grupos) {
    caja.append(crear('div', { className: 'grupo', textContent: unidad ? `Unidad ${unidad}` : 'Trabajo' }))
    for (const r of lista) {
      const clase = r.ok === null ? 'duda' : r.ok ? 'si' : 'no'
      caja.append(crear('div', { className: `regla ${clase}` }, [crear('span', { className: 'marca-r', textContent: r.ok === null ? '·' : r.ok ? '✓' : '✗' }), crear('div', {}, [crear('b', { textContent: r.nombre }), crear('p', { textContent: r.detalle })])]))
    }
  }
  const no = informe.filter((r) => r.ok === false).length, duda = informe.filter((r) => r.ok === null).length
  $('cuentaReglas').textContent = `${informe.length - no - duda} ✓ · ${no} ✗ · ${duda} por confirmar`
}

const datos = (pares) => crear('dl', { className: 'datos' }, pares.flatMap(([k, v, mal]) => [crear('dt', { textContent: k }), crear('dd', { textContent: v, className: mal ? 'no' : '' })]))

function pintarResultado(r) {
  const ver = $('verificacion'), prog = $('programa'), arch = $('archivos')
  ver.replaceChildren(); prog.replaceChildren(); arch.replaceChildren()
  if (!r?.simulacion) { ver.append(crear('p', { className: 'nota', textContent: r?.detenido || 'Se simula el programa tal como queda escrito.' })); return }
  for (const s of r.simulacion) {
    ver.append(crear('div', { className: 'grupo', textContent: `Unidad ${s.unidad}` }))
    const inv = Math.max(s.arriba.invasionMaxMm, s.abajo.invasionMaxMm) * 1000
    ver.append(datos([
      ['Invasión máxima', `${n(inv, 0)} µm`, inv > 20],
      ['Sobrante p95 (oclusal / asiento)', `${n(s.arriba.excesoP95Mm * 1000, 0)} / ${n(s.abajo.excesoP95Mm * 1000, 0)} µm`],
      ['Dentro de tolerancia (oclusal / asiento)', `${n(s.arriba.dentroDeToleranciaPct, 1)} / ${n(s.abajo.dentroDeToleranciaPct, 1)} %`],
      ['Foso abierto', `${n(s.fosoAbiertoPct, 1)} %`, s.fosoAbiertoPct < 95],
      ['Conectores cortados / en pie', `${s.cortados} / ${s.enPie}`],
      ['Rápidos dentro de material', String(s.rapidosEnMaterial), s.rapidosEnMaterial > 0],
    ]))
  }
  prog.append(datos([
    ['Líneas', String(r.programa.lineas)], ['Cambios de fresa', String(r.programa.cambiosDeFresa)], ['Giros del eje A', String(r.programa.girosDeA)],
    ['Tiempo estimado (sin calibrar)', `${n(r.programa.minutosEstimados, 1)} min`], ['Cálculo', `${n(r.segundosDeCalculo, 1)} s`],
  ]))
  const tabla = crear('table', { className: 'ops' }, [crear('tr', {}, ['Operación', 'Fresa', 'Corte', 'Min'].map((t, i) => crear('th', { textContent: t, className: i > 1 ? 'n' : '' })))])
  for (const o of r.operaciones) tabla.append(crear('tr', {}, [
    crear('td', { textContent: `${NOMBRE_FASE[o.fase]} · ${NOMBRE_LADO[o.lado]}${r.unidades.length > 1 ? ` · ${o.unidad}` : ''}` }),
    crear('td', { textContent: `${o.diametroMm} mm` }), crear('td', { className: 'n', textContent: `${n(o.corteMm, 0)} mm` }), crear('td', { className: 'n', textContent: n(o.minutos, 1) }),
  ]))
  prog.append(tabla)
  const enlace = (ruta, texto) => crear('li', {}, [crear('a', { href: `/api/archivo?ruta=${encodeURIComponent(ruta)}&descargar=1`, textContent: texto })])
  arch.append(enlace(r.archivos.programa, 'Programa NC (programa.nc)'), enlace(r.archivos.leeme, 'LEEME del programa'), enlace(r.archivos.referencia, 'STL de referencia de la colocación'))
  r.archivos.capas.forEach((f, i) => arch.append(enlace(f, `STL de la capa ${i + 1} del disco`)))
  arch.append(enlace(r.archivos.reporte, 'Reporte completo (JSON)'))
}

function pintarCotas(colocacion) {
  const caja = $('cotas')
  caja.replaceChildren()
  if (!colocacion) return
  const color = Object.fromEntries(colocacion.disco.capas.map((c) => [c.nombre, c.color]))
  for (const u of colocacion.unidades) {
    caja.append(crear('div', { className: 'grupo', textContent: `Unidad ${u.id}` }))
    caja.append(datos([
      ['Borde desde la cara superior', `${n(u.cotas.bordeDesdeCaraSuperiorMm)} mm`], ['Base desde la cara inferior', `${n(u.cotas.baseDesdeCaraInferiorMm)} mm`],
      ['Inclinación', `${n(u.inclinacionGrados, 1)}°`], ['Giro sobre el eje del disco', `${n(u.giroGrados, 1)}°`],
      ...(u.transicionDesdeBordeMm !== undefined ? [['Transición desde el borde', `${n(u.transicionDesdeBordeMm)} mm`]] : []),
    ]))
    caja.append(crear('div', { className: 'reparto', title: u.capas.map((c) => `${c.capa} ${n(c.fraccion * 100, 0)} %`).join(' · ') }, u.capas.map((c) => crear('i', { style: `width:${c.fraccion * 100}%;background:${color[c.capa]}` }))))
    caja.append(crear('p', { className: 'nota', textContent: u.capas.filter((c) => c.fraccion > 0.004).map((c) => `${c.capa} ${n(c.fraccion * 100, 0)} %`).join(' · ') }))
  }
}

function textoListo(informe) {
  const no = informe.filter((r) => r.ok === false).length, duda = informe.filter((r) => r.ok === null).length
  if (no) return `Listo · ${no} regla(s) sin cumplir`
  return duda ? `Listo · ninguna regla rota · ${duda} por confirmar` : 'Listo · todas las reglas cumplen'
}

// ---- Sondeo del servicio ---------------------------------------------------------------------
let firma = ''
async function sondear() {
  let e
  try { e = await (await fetch('/api/estado')).json() } catch { $('punto').className = 'mal'; $('etapa').textContent = 'Sin conexión con el servicio'; return }
  S.srv = e
  // Un trabajo que llegó por otro lado (las herramientas del hub, otra pestaña) se adopta tal cual;
  // nunca mientras hay un cambio propio en camino, para no pelear con quien mueve un control.
  if (e.def && !S.pendiente && !S.enviando && e.version !== S.vPropia && e.version !== S.vAdoptada) {
    S.vAdoptada = e.version
    S.def = completar(e.def)
    if (S.cat) pintarControles()
  }
  const hay = !!S.def?.unidades?.length
  document.body.classList.toggle('vacio', !hay && e.plan.estado === 'vacio')
  const g = e.generacion, ocupado = e.plan.estado === 'corriendo' || g.estado === 'espera' || g.estado === 'corriendo'
  $('barraProgreso').style.width = ocupado ? `${Math.max(4, g.pct || 0)}%` : '0'
  $('punto').className = e.plan.estado === 'error' || g.estado === 'error' ? 'mal' : ocupado ? 'ocupado' : g.estado === 'listo' ? 'bien' : ''
  $('etapa').textContent = e.plan.estado === 'error' ? 'Error al colocar' : g.estado === 'error' ? 'Error al generar' : ocupado ? (g.etapa || 'Calculando') : g.estado === 'listo' ? textoListo(g.resultado.informe) : g.estado === 'detenido' ? 'Detenido por una regla' : hay ? 'Enviando' : 'Esperando piezas'
  mostrarError(e.plan.error || g.error || g.motivo || '')
  $('nombreTrabajo').textContent = S.def?.nombre && hay ? S.def.nombre : 'Sin trabajo'
  const col = e.plan.colocacion
  if (col && S.vMallas !== e.version) {
    S.vMallas = e.version
    cargarPiezas(e.version, col)
    pintarLeyenda(col.disco)
    $('avisoDisco').hidden = col.disco.calibrado
  }
  const listo = g.estado === 'listo' && g.resultado?.archivos
  if (listo && S.vTray !== e.version) {
    S.vTray = e.version
    const r = g.resultado
    fetch(`/api/archivo?ruta=${encodeURIComponent(r.archivos.trayectorias)}`).then((x) => x.json()).then((t) => { if (S.srv.version === e.version) { S.tray = t; dibujarTrayectorias() } })
    dibujarConectores(r.conectores)
  }
  if (!listo && S.vTray !== e.version && S.tray) { S.tray = null; S.vTray = -1; dibujarTrayectorias(); vaciar(G.conectores) }
  $('visor').classList.toggle('viejo', e.plan.estado === 'corriendo')
  // Los paneles sólo se repintan cuando cambia lo que muestran.
  const f = `${e.version}|${e.plan.estado}|${g.estado}|${S.def?.unidades?.map((u) => u.id + (u.eje ? 'c' : 'e') + (u.visible !== false)).join(',')}`
  if (f !== firma) {
    firma = f
    pintarUnidades(col)
    const informe = g.resultado?.informe || col?.informe
    if (informe) pintarReglas(informe)
    pintarCotas(col)
    pintarResultado(g.estado === 'listo' || g.estado === 'detenido' ? g.resultado : null)
  }
}

async function iniciar() {
  S.cat = await (await fetch('/api/catalogo')).json()
  for (const [id, d] of Object.entries(S.cat.discos)) $('disco').append(crear('option', { value: id, textContent: d.nombre }))
  for (const g of S.cat.grosores) $('grosor').append(crear('option', { value: String(g), textContent: String(g) }))
  enlazarControles(); enlazarArrastre(); pintarConmutadores(); aplicarVisibilidad(); medirLienzo()
  await sondear()
  if (!S.def) { S.def = defBase(); }
  pintarControles()
  setInterval(sondear, 500)
}
window.__fresado = { estado: S, escena, camara, controles, encuadrar, cuadro }
iniciar()
