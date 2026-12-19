// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// PROCA R · Trazo web — splines editables con la previsualización de R, sobre el modelo original (sin capas de bloqueo).
// La geometría (tubos, palatino, terminación), la proyección a la superficie y las dimensiones por punto son los
// módulos de R (servidos desde /r/); los valores por defecto y la validación son los del servidor de R (/api/normalizar).
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {STLLoader} from 'three/addons/loaders/STLLoader.js';
import {mergeVertices} from 'three/addons/utils/BufferGeometryUtils.js';
import {MeshBVH, acceleratedRaycast} from 'three-mesh-bvh';
import {tubeGeometry, tubeSpline, palatalGeometry} from '/r/design-geometry.js';
import {projectSurfacePoint} from '/r/surface-projection.js';
import {buildPalatalInSurfaceFrame} from '/r/palatal-frame.js';
import {dimensionCurveTypes, curveDimensionValue, setCurveDimension, spliceCurveDimensions,
  curveDimensionWheel, setHookSize} from '/r/curve-dimensions.js';

THREE.Mesh.prototype.raycast = acceleratedRaycast;

const TIPOS = {
  placa:       {n: 'Placa / conector mayor', color: 0xf28c1a, min: 3},
  gancho:      {n: 'Gancho (retenedor)',     color: 0x2b8cf2, min: 2},
  descanso:    {n: 'Descanso / apoyo',       color: 0xd9263f, min: 2},
  conector:    {n: 'Conector menor',         color: 0x33bf59, min: 2},
  barra:       {n: 'Barra',                  color: 0xa659e6, min: 2},
  curva:       {n: 'Curva libre',            color: 0xcccc33, min: 2},
  terminacion: {n: 'Línea de terminación',   color: 0x1ad9d9, min: 2},
};
const $ = id => document.getElementById(id);
const hex = c => '#' + c.toString(16).padStart(6, '0');
const aviso = t => { $('msg').textContent = t; };

// ───── escena ─────
const canvas = $('v');
const renderer = new THREE.WebGLRenderer({canvas, antialias: true});
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xe6e9eb);
const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 5000);
camera.up.set(0, 0, 1);
camera.position.set(0, -80, 60);
const controls = new OrbitControls(camera, canvas);
controls.mouseButtons = {LEFT: -1, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE};
scene.add(new THREE.HemisphereLight(0xffffff, 0x333340, 1.5));
const sol = new THREE.DirectionalLight(0xffffff, 1.5); scene.add(sol);
const piezas = new THREE.Group(), guias = new THREE.Group(), manijas = new THREE.Group();
scene.add(piezas, guias, manijas);
function ajustar() {
  renderer.setSize(innerWidth, innerHeight, false); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); pedir();
}
addEventListener('resize', ajustar);
let sucio = true;
const pedir = () => { sucio = true; };
controls.addEventListener('change', pedir);
function dibujar() { sol.position.copy(camera.position); renderer.render(scene, camera); }
(function bucle() { requestAnimationFrame(bucle); if (sucio) { sucio = false; dibujar(); } })();
ajustar();

// ───── modelo (el original; nunca las capas de bloqueo) ─────
let ultimo=null, eje=null, giro=null;
let modelo = null, nombreModelo = '', escala = 1;
function cargarGeometria(geo, nombre) {
  if (modelo) { scene.remove(modelo); modelo.geometry.dispose(); }
  eje=null; $("ret").textContent="Retenciones"; $("leyenda").hidden=true; limpiarTodo();
  geo.deleteAttribute('normal');
  geo = mergeVertices(geo, 1e-4);          // R trabaja con mallas soldadas: normales suaves y BVH estable
  geo.computeVertexNormals();
  geo.boundsTree = new MeshBVH(geo);
  geo.computeBoundingBox();
  modelo = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({color: 0xdad6cc, roughness: .85, metalness: 0, side: THREE.DoubleSide}));
  scene.add(modelo);
  nombreModelo = nombre;
  escala = geo.boundingBox.getSize(new THREE.Vector3()).length();
  vista('top');
  aviso(`Modelo «${nombre}»: ${(geo.index.count / 3).toLocaleString('es')} triángulos. Elige un tipo y haz clic en el modelo.`);
}
function vista(cual) {
  if (!modelo) return;
  const b = modelo.geometry.boundingBox, c = b.getCenter(new THREE.Vector3()), s = b.getSize(new THREE.Vector3());
  const d = Math.max(s.x, s.y, s.z) * 1.9;
  camera.up.set(0,0,1); sincronizar(); controls.target.copy(c);
  const dir = {top: [0, -0.001, 1], bottom: [0, -0.001, -1], front: [0, -1, 0.15]}[cual];
  camera.position.set(c.x + dir[0] * d, c.y + dir[1] * d, c.z + dir[2] * d);
  camera.near = d / 200; camera.far = d * 20; camera.updateProjectionMatrix();
  controls.update(); pedir();
}
$('file').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  try { cargarGeometria(new STLLoader().parse(await f.arrayBuffer()), f.name); } catch (err) { aviso('No se pudo leer el STL: ' + err.message); }
  e.target.value = '';
});
$('demo').onclick = async () => {
  try {
    const r = await fetch('/modelo.stl'); if (!r.ok) throw new Error('el servidor no tiene modelo');
    const info = await (await fetch('/api/info')).json();
    cargarGeometria(new STLLoader().parse(await r.arrayBuffer()), info.modelo);
  } catch (err) { aviso(err.message); }
};
document.querySelectorAll('[data-v]').forEach(b => b.onclick = () => vista(b.dataset.v));
$('wire').onchange = () => { for (const it of items) if (it.mesh) it.mesh.material.wireframe = $('wire').checked; pedir(); };

// ───── valores por defecto y validación: las de R ─────
async function normalizar(components, finishLines = []) {
  const r = await fetch('/api/normalizar', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({components, finishLines})});
  const j = await r.json(); if (!r.ok) throw new Error(j.error || 'R rechazó el diseño');
  return j;
}
const DEFAULTS = {};
async function iniciarDefaults() {
  const muestra = [[0, 0, 0], [5, 0, 0], [10, 3, 0]], cuadro = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]];
  const j = await normalizar(Object.keys(TIPOS).filter(t => t !== 'terminacion').map((type, i) => type === 'placa'
    ? {id: type, type, points: cuadro, boundaryMode: 'polyline', closed: true} : {id: type, type, points: muestra}),
    [{id: 'terminacion', points: muestra}]);
  for (const c of [...j.components, ...j.finishLines]) { const {points, id, ...resto} = c; DEFAULTS[c.type] = resto; }
}
const ready = iniciarDefaults().catch(e => aviso('No pude leer los valores de R: ' + e.message));

// ───── trazos ─────
const items = []; // {c, mesh, guia, error}
let sel = null, selPunto = null, dibujando = null, contador = 0, arrastre = null;
const esTubo = t => t !== 'placa';
const proyectar = (p, o = 0) => projectSurfacePoint(modelo, p, o);

function nuevoItem(tipo, id) {
  const c = {...structuredClone(DEFAULTS[tipo]), id: id || `trazo-${tipo}-${++contador}`, points: []};
  if (tipo === 'placa') { c.closed = true; c.boundaryMode = 'polyline'; }
  const it = {c, mesh: null, guia: null, error: null};
  items.push(it); return it;
}
function liberar(obj) { if (obj) { obj.parent?.remove(obj); obj.geometry?.dispose(); obj.material?.dispose?.(); } }

function material(tipo) {
  return new THREE.MeshStandardMaterial({color: TIPOS[tipo].color, roughness: .4, metalness: .35, side: THREE.DoubleSide,
    wireframe: $('wire').checked, polygonOffsetFactor: -1, polygonOffsetUnits: -1});
}
function reconstruir(it) {
  liberar(it.mesh); it.mesh = null; liberar(it.guia); it.guia = null; it.error = null;
  const c = it.c, minimo = TIPOS[c.type].min;
  if (modelo && c.points.length >= 2) {
    try {
      const pts = c.points.map(p => new THREE.Vector3(...p));
      const spline = c.type === 'placa' ? new THREE.CatmullRomCurve3(pts, true, 'centripetal') : tubeSpline(c, proyectar);
      const muestras = spline.getPoints(Math.min(600, Math.max(40, c.points.length * 24)));
      it.guia = new THREE.Line(new THREE.BufferGeometry().setFromPoints(c.type === 'placa' ? pts.concat(pts[0]) : muestras),
        new THREE.LineBasicMaterial({color: 0x163967, depthTest: false, transparent: true, opacity: .8}));
      it.guia.renderOrder = 5; it.guia.visible = it === sel; guias.add(it.guia);
    } catch (e) { it.error = e.message; }
  }
  if (modelo && c.points.length >= minimo) {
    try {
      const vista = {...c, segments: 16, interactive: true, preview: true};
      const g = c.type === 'placa' ? buildPalatalInSurfaceFrame(vista, modelo, palatalGeometry) : tubeGeometry(vista, proyectar);
      if (g) { it.mesh = new THREE.Mesh(g, material(c.type)); it.mesh.userData.item = it; piezas.add(it.mesh); }
    } catch (e) { it.error = e.message; }
  }
  pedir();
}
let pendiente = new Set(), programado = false;
function reconstruirPronto(it) {
  pendiente.add(it);
  if (programado) return; programado = true;
  requestAnimationFrame(() => { programado = false; const l = [...pendiente]; pendiente = new Set(); l.forEach(reconstruir); refrescar(); });
}

function limpiarTodo() {
  for (const it of items) { liberar(it.mesh); liberar(it.guia); }
  items.length = 0; sel = null; selPunto = null; dibujando = null; arrastre = null; contador = 0; manijasReset(); refrescar();
}

// ───── manijas (puntos de control) ─────
const geoManija = new THREE.SphereGeometry(1, 14, 10);
function manijasReset() {
  while (manijas.children.length) { const m = manijas.children.pop(); m.material.dispose(); }
  if (!sel) { pedir(); return; }
  const r = Math.max(.35, escala * .006);
  sel.c.points.forEach((p, i) => {
    const m = new THREE.Mesh(geoManija, new THREE.MeshBasicMaterial({color: i === selPunto ? 0x163967 : TIPOS[sel.c.type].color, depthTest: false}));
    m.scale.setScalar(i === selPunto ? r * 1.5 : r); m.position.set(...p); m.renderOrder = 10; m.userData.indice = i; manijas.add(m);
  });
  pedir();
}

// ───── interacción ─────
const raycaster = new THREE.Raycaster(); raycaster.firstHitOnly = true;
const ptr = new THREE.Vector2();
function apuntar(e) {
  scene.updateMatrixWorld(); camera.updateMatrixWorld(); // manijas y piezas recién creadas: no esperar al siguiente fotograma
  const r = canvas.getBoundingClientRect();
  ptr.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
  raycaster.setFromCamera(ptr, camera);
}
const sobreModelo = e => { if (!modelo) return null; apuntar(e); return raycaster.intersectObject(modelo, false)[0]?.point.clone() ?? null; };
function sobreManija(e) {
  if (!manijas.children.length) return null; apuntar(e);
  const rf = raycaster.firstHitOnly; raycaster.firstHitOnly = false;
  const h = raycaster.intersectObjects(manijas.children, false)[0]; raycaster.firstHitOnly = rf;
  return h ? h.object.userData.indice : null;
}
function sobrePieza(e) {
  if (!piezas.children.length) return null; apuntar(e);
  const rf = raycaster.firstHitOnly; raycaster.firstHitOnly = false;
  const h = raycaster.intersectObjects(piezas.children, false)[0]; raycaster.firstHitOnly = rf;
  return h ? {item: h.object.userData.item, point: h.point.clone()} : null;
}
function seleccionar(it, punto = null) {
  sel = it; selPunto = punto;
  for (const x of items) if (x.guia) x.guia.visible = x === it;
  manijasReset(); refrescar();
}
function tParametro(it, punto) {
  // Índice del tramo del spline donde cae `punto` (para insertar un punto de control ahí).
  const c = it.c, pts = c.points.map(p => new THREE.Vector3(...p));
  const curva = c.type === 'placa' ? null : new THREE.CatmullRomCurve3(pts, !!c.closed && pts.length > 2, 'centripetal');
  if (!curva) { // placa: contorno poligonal
    let mejor = 0, d = Infinity;
    for (let i = 0; i < pts.length; i++) { const l = new THREE.Line3(pts[i], pts[(i + 1) % pts.length]), q = l.closestPointToPoint(punto, true, new THREE.Vector3()), dd = q.distanceTo(punto); if (dd < d) { d = dd; mejor = i; } }
    return {indice: mejor, t: null};
  }
  const N = 400; let mejorT = 0, d = Infinity;
  for (let i = 0; i <= N; i++) { const q = curva.getPoint(i / N), dd = q.distanceTo(punto); if (dd < d) { d = dd; mejorT = i / N; } }
  const cerrado = !!c.closed && pts.length > 2, tramos = cerrado ? pts.length : pts.length - 1;
  return {indice: Math.min(tramos - 1, Math.floor(mejorT * tramos)), t: mejorT};
}
function insertarPunto(it, punto) {
  const {indice, t} = tParametro(it, punto), c = it.c;
  if (c.type !== 'placa' && t !== null) spliceCurveDimensions(c, indice + 1, 0, t);
  c.points.splice(indice + 1, 0, punto.toArray());
  reconstruir(it); seleccionar(it, indice + 1); refrescar();
}
function quitarPunto(it, i) {
  const c = it.c;
  if (c.points.length - 1 < TIPOS[c.type].min && !dibujando) { quitarItem(it); return; }
  if (c.type !== 'placa') spliceCurveDimensions(c, i, 1);
  c.points.splice(i, 1);
  if (!c.points.length) { quitarItem(it); return; }
  reconstruir(it); seleccionar(it, null);
}
function quitarItem(it) {
  liberar(it.mesh); liberar(it.guia);
  const k = items.indexOf(it); if (k >= 0) items.splice(k, 1);
  if (dibujando === it) dibujando = null;
  if (sel === it) { sel = null; selPunto = null; manijasReset(); }
  refrescar(); pedir();
}

canvas.addEventListener('pointerdown', e => {
  if (e.button !== 0) return;
  if (!modelo) { aviso('Primero abre un modelo.'); return; }
  if (dibujando && ultimo?.item===dibujando && e.timeStamp-ultimo.t<420 &&
      Math.hypot(e.clientX-ultimo.x,e.clientY-ultimo.y)<6) {
    ultimo=null;
    if(dibujando.c.points.length>=TIPOS[dibujando.c.type].min) terminar();
    else aviso("Añade más puntos antes de terminar.");
    return;
  }
  ultimo=null;
  const m = sobreManija(e);
  if (m !== null) { seleccionar(sel, m); arrastre = {item: sel, i: m}; canvas.setPointerCapture(e.pointerId); return; }
  if (dibujando) {
    const p = sobreModelo(e); if (!p) return;
    ultimo={item:dibujando,t:e.timeStamp,x:e.clientX,y:e.clientY};
    dibujando.c.points.push(p.toArray());
    reconstruir(dibujando); seleccionar(dibujando, dibujando.c.points.length - 1);
    arrastre = {item: dibujando, i: dibujando.c.points.length - 1}; canvas.setPointerCapture(e.pointerId); refrescar(); return;
  }
  const pieza = sobrePieza(e);
  if (pieza) {
    if (e.shiftKey && pieza.item === sel) { const p = sobreModelo(e) ?? pieza.point; insertarPunto(sel, p); return; }
    seleccionar(pieza.item, null); return;
  }
  seleccionar(null);
});
canvas.addEventListener('pointermove', e => {
  if (!arrastre) return;
  const p = sobreModelo(e); if (!p) return;
  arrastre.item.c.points[arrastre.i] = p.toArray();
  const mm = manijas.children[arrastre.i]; if (mm) mm.position.copy(p);
  reconstruirPronto(arrastre.item);
});
canvas.addEventListener('pointerup', () => { if (arrastre) { reconstruir(arrastre.item); manijasReset(); arrastre = null; refrescar(); } });
canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('wheel', e => {
  const w = curveDimensionWheel(e);
  if (!w || !sel || !dimensionCurveTypes.has(sel.c.type)) return;
  e.preventDefault(); e.stopImmediatePropagation();
  const actual = curveDimensionValue(sel.c, w.axis, selPunto);
  if (setCurveDimension(sel.c, w.axis, actual + w.delta, selPunto)) { reconstruirPronto(sel); }
}, {capture: true, passive: false});

function terminar() {
  if (!dibujando) return;
  const it = dibujando; dibujando = null;
  if (it.c.points.length < TIPOS[it.c.type].min) { aviso(`${TIPOS[it.c.type].n} necesita al menos ${TIPOS[it.c.type].min} puntos.`); quitarItem(it); }
  else aviso(`${TIPOS[it.c.type].n}: ${it.c.points.length} puntos de control. Arrastra los puntos para ajustar.`);
  tipoActivo(null); refrescar();
}
function iniciar(tipo) {
  if (dibujando) terminar();
  if (!modelo) { aviso('Primero abre un modelo.'); return; }
  const it = nuevoItem(tipo); dibujando = it; seleccionar(it, null);
  tipoActivo(tipo); aviso(`${TIPOS[tipo].n}: haz clic en el modelo para poner los puntos del spline. Enter termina.`);
  refrescar();
}
function tipoActivo(t) { document.querySelectorAll('.tipo').forEach(b => b.classList.toggle('on', b.dataset.t === t)); }
for (const [k, v] of Object.entries(TIPOS)) {
  const b = document.createElement('button'); b.className = 'tipo'; b.dataset.t = k; b.style.setProperty('--c', hex(v.color));
  b.innerHTML = `<i></i>${v.n}`; b.onclick = () => iniciar(k); $('tipos').append(b);
}
$('fin').onclick = terminar;
$('undo').onclick = () => {
  if (dibujando && dibujando.c.points.length) { quitarPunto(dibujando, dibujando.c.points.length - 1); if (dibujando) seleccionar(dibujando, null); }
  else if (sel && selPunto !== null) quitarPunto(sel, selPunto);
  else if (items.length) quitarItem(items[items.length - 1]);
  refrescar();
};
$('delsel').onclick = () => { if (sel) quitarItem(sel); };
addEventListener('keydown', e => {
  if (['INPUT', 'SELECT'].includes(e.target.tagName) && e.target.type !== 'range') return;
  if (e.key === 'Enter') terminar();
  else if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); $('undo').onclick(); }
  else if (e.key === 'Escape') { if (dibujando) terminar(); else seleccionar(null); }
});

// ───── panel de propiedades ─────
const mostrar = (id, v) => { $(id).style.display = v ? '' : 'none'; };
function refrescar() {
  $('fin').disabled = !dibujando;
  const l = $('lista'); l.replaceChildren();
  if (!items.length) l.innerHTML = '<span class="dim">Ninguno todavía</span>';
  items.forEach(it => {
    const d = document.createElement('div'); d.className = 'it' + (it === sel ? ' sel' : ''); d.style.setProperty('--c', hex(TIPOS[it.c.type].color));
    d.innerHTML = `<b><i></i>${it.c.type} <small>${it.c.points.length} pts${it.error ? ' · ⚠' : ''}</small></b>`;
    d.onclick = () => seleccionar(it, null);
    const x = document.createElement('button'); x.textContent = '×'; x.title = 'Quitar'; x.onclick = ev => { ev.stopPropagation(); quitarItem(it); }; d.append(x); l.append(d);
  });
  $('save').disabled = !items.some(it => it.c.points.length >= TIPOS[it.c.type].min);
  const p = $('props'); p.style.display = sel ? 'flex' : 'none';
  if (!sel) return;
  const c = sel.c, t = c.type, tubo = esTubo(t), dim = dimensionCurveTypes.has(t);
  $('ptitle').textContent = TIPOS[t].n + (selPunto !== null ? ` · punto ${selPunto + 1}` : '');
  mostrar('rClosed', t !== 'gancho' && t !== 'placa');
  mostrar('rProfile', tubo && t !== 'terminacion' && t !== 'gancho'); mostrar('rW', dim); mostrar('rH', dim && t !== 'terminacion');
  mostrar('rHook', t === 'gancho'); mostrar('rThick', t === 'placa'); mostrar('rRamp', t === 'placa');
  $('closed').checked = !!c.closed; $('profile').value = ['round', 'oval', 'pear'].includes(c.profile) ? c.profile : 'round';
  if (dim && c.points.length) {
    const w = curveDimensionValue(c, 'width', selPunto), h = curveDimensionValue(c, 'height', selPunto);
    $('w').value = w; $('wv').textContent = w.toFixed(2); $('h').value = h; $('hv').textContent = h.toFixed(2);
    $('wscope').textContent = selPunto !== null ? '(punto)' : '(todo)';
  }
  if (t === 'gancho') { $('hk').value = c.hookSize ?? 1; $('hkv').textContent = (+(c.hookSize ?? 1)).toFixed(2); }
  if (t === 'placa') { $('th').value = c.thickness; $('tv').textContent = (+c.thickness).toFixed(2); $('er').value = c.edgeRamp; $('ev').textContent = (+c.edgeRamp).toFixed(1); }
  const err = $('err'); err.style.display = sel.error ? 'block' : 'none'; err.textContent = sel.error || '';
}
const cambiar = fn => () => { if (!sel) return; fn(sel.c); reconstruirPronto(sel); };
$('closed').onchange = cambiar(c => { c.closed = $('closed').checked; });
$('profile').onchange = cambiar(c => { c.profile = $('profile').value; });
$('w').oninput = cambiar(c => setCurveDimension(c, 'width', +$('w').value, selPunto));
$('h').oninput = cambiar(c => setCurveDimension(c, 'height', +$('h').value, selPunto));
$('hk').oninput = cambiar(c => setHookSize(c, +$('hk').value));
$('th').oninput = cambiar(c => { c.thickness = +$('th').value; });
$('er').oninput = cambiar(c => { c.edgeRamp = +$('er').value; });

// ───── entrega: el JSON sale normalizado por el validador de R ─────
async function documento() {
  const listas = items.filter(it => it.c.points.length >= TIPOS[it.c.type].min).map(it => it.c);
  const j = await normalizar(listas.filter(c => c.type !== 'terminacion'), listas.filter(c => c.type === 'terminacion'));
  return {app: 'PROCA Trazo', version: 2, units: 'mm', caseId: null, origen: 'web', modelo: nombreModelo,
    creado: new Date().toISOString().slice(0, 19), ...j, anotaciones: []};
}
$('save').onclick = async () => {
  try {
    const doc = await documento();
    const r = await fetch('/api/trazos', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(doc)});
    const j = await r.json(); if (!r.ok) throw new Error(j.error);
    aviso(`Guardado (${j.componentes} componentes, ${j.terminaciones} terminaciones, validados por R). En Blender: «Importar trazos».`);
  } catch (err) { aviso('R no lo acepta: ' + err.message); }
};
$('load').onclick = async () => {
  try {
    if (!modelo) throw new Error('abre primero el mismo modelo');
    const r = await fetch('/api/trazos'); if (!r.ok) throw new Error('no hay trazos guardados');
    const doc = await r.json();
    limpiarTodo();
    for (const c of [...(doc.components || []), ...(doc.finishLines || [])]) {
      if (!(c.type in TIPOS)) continue;
      const it = nuevoItem(c.type, c.id); it.c = {...it.c, ...c}; reconstruir(it);
    }
    refrescar(); aviso(`Recuperados ${items.length} trazos.`);
  } catch (err) { aviso(err.message); }
};
await ready;
window.__trazo = {items, get sel() { return sel; }, iniciar, terminar, seleccionar, documento, cargarGeometria, normalizar, DEFAULTS,
  sobreModelo, get modelo() { return modelo; }, quitarItem, insertarPunto, reconstruir, dibujar, camera, THREE, get arrastre() { return arrastre; }, get selPunto() { return selPunto; }}; // depuración

function sincronizar(){
  controls._quat.setFromUnitVectors(camera.up,new THREE.Vector3(0,1,0));
  controls._quatInverse.copy(controls._quat).invert();
}
canvas.addEventListener('contextmenu',e=>e.preventDefault());
canvas.addEventListener('pointerdown',e=>{
  if(e.button!==2 || arrastre)return;
  e.stopImmediatePropagation(); canvas.setPointerCapture(e.pointerId);
  giro={id:e.pointerId,x:e.clientX,y:e.clientY};
},true);
canvas.addEventListener('pointermove',e=>{
  if(giro?.id!==e.pointerId)return;
  const dx=e.clientX-giro.x,dy=e.clientY-giro.y;
  giro.x=e.clientX;giro.y=e.clientY;
  if(!dx&&!dy)return;
  const axis=new THREE.Vector3(-dy,-dx,0).normalize().applyQuaternion(camera.quaternion);
  const q=new THREE.Quaternion().setFromAxisAngle(axis,Math.hypot(dx,dy)*Math.PI/canvas.clientHeight);
  camera.position.sub(controls.target).applyQuaternion(q).add(controls.target);
  camera.quaternion.premultiply(q).normalize();
  camera.up.set(0,1,0).applyQuaternion(camera.quaternion).normalize();
  sincronizar(); camera.updateMatrixWorld(); pedir();
},true);
for(const ev of ['pointerup','pointercancel','lostpointercapture'])
 canvas.addEventListener(ev,e=>{if(giro?.id===e.pointerId)giro=null},true);
function mostrarMapa(on){
  if(!modelo)return;
  modelo.material.vertexColors=on;
  modelo.material.color.setHex(on?0xffffff:0xdad6cc);
  modelo.material.needsUpdate=true;
  $('ret').textContent=on?'Ocultar retenciones':'Retenciones';
  $('leyenda').hidden=!on; pedir();
}
function mapa(){
  if(!modelo)return aviso('Abre un STL primero.');
  eje=camera.getWorldDirection(new THREE.Vector3()).negate();
  const g=modelo.geometry,p=g.attributes.position,colors=new Float32Array(p.count*3);
  const r=new THREE.Ray(new THREE.Vector3(),eje),red=new THREE.Color(0xff3939),base=new THREE.Color(0xdad6cc);
  let i=0;
  function lote(){
    if(modelo.geometry!==g||r.direction!==eje)return;
    const end=Math.min(i+6000,p.count);
    for(;i<end;i++){
      r.origin.fromBufferAttribute(p,i);
      const hit=g.boundsTree.raycastFirst(r,THREE.DoubleSide,0.02,Infinity);
      (hit?red:base).toArray(colors,3*i);
    }
    if(i<p.count){aviso('Calculando retenciones '+Math.round(i*100/p.count)+' %');requestAnimationFrame(lote);return}
    g.setAttribute('color',new THREE.BufferAttribute(colors,3));mostrarMapa(true);
    aviso('Eje fijo · rojo indica zonas ocultas. Vista como eje recalcula el mapa.');
  }
  lote();
}
$('axis').onclick=mapa;
$('ret').onclick=()=>eje&&modelo?.geometry.attributes.color?mostrarMapa(!modelo.material.vertexColors):mapa();
