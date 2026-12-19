// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Prueba del flujo con ESCANEO del usuario: sube STL (una arcada sintética girada, trasladada y con ruido de 0.03 mm, más su antagonista),
// marca el muñón con una semilla, deja que el sistema proponga el margen y mide el error contra el margen verdadero conocido.
// Usa su propio servidor en otro puerto y archivos temporales; no toca datos de pacientes.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const aqui = path.dirname(fileURLToPath(import.meta.url)), corona = path.resolve(aqui, '..', 'corona')
const G = await import(pathToFileURL(path.join(corona, 'geometria.js')).href)
const E = await import(pathToFileURL(path.join(corona, 'escaneo.js')).href)
const THREE = await import(pathToFileURL(path.join(corona, 'vendor', 'three.module.min.js')).href)
const V = THREE.Vector3
const PUERTO = 8861, base = `http://127.0.0.1:${PUERTO}`
let ok = 0, mal = 0
const prueba = (n, c, extra = '') => { c ? ok++ : mal++; console.log((c ? 'OK  ' : 'FALLA ') + n + (extra ? '  ' + extra : '')) }

// ── malla sintética que se parece a un escaneo ──
const Ls = G.crearEscena('corona'), u0 = Ls.unidades[0]
const fusionar = (gs) => { const pos = [], idx = []; let off = 0; for (const g of gs) { const p = g.attributes.position; for (let i = 0; i < p.count; i++) pos.push(p.getX(i), p.getY(i), p.getZ(i)); for (const k of g.index.array) idx.push(k + off); off += p.count } const o = new THREE.BufferGeometry(); o.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); o.setIndex(idx); return o }
const sinHuella = (g) => { const p = g.attributes.position, ix = g.index.array, keep = [], sol = [...Ls.naturales, u0]; for (let f = 0; f < ix.length; f += 3) { let x = 0, z = 0; for (let k = 0; k < 3; k++) { x += p.getX(ix[f + k]) / 3; z += p.getZ(ix[f + k]) / 3 } if (sol.some((s) => Math.hypot((x - s.cx) / (s.a + 0.6), (z - s.cz) / (s.b + 0.6)) < 1)) continue; keep.push(ix[f], ix[f + 1], ix[f + 2]) } const o = g.clone(); o.setIndex(keep); return o }
const R = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.7, 2.1, -1.1)).setPosition(37, -12, 81)
const ruido = (g) => { const p = g.attributes.position; for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) + (Math.random() - 0.5) * 0.06, p.getY(i) + (Math.random() - 0.5) * 0.06, p.getZ(i) + (Math.random() - 0.5) * 0.06); return g }
const arcada = ruido(fusionar([sinHuella(G.geometriaEncia(Ls)), ...Ls.naturales.map(G.geometriaDiente), G.geometriaMunon(u0)]).applyMatrix4(R)), ant = ruido(G.geometriaAntagonista(Ls).applyMatrix4(R))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'corona-prueba-'))
fs.writeFileSync(path.join(tmp, 'inferior.stl'), Buffer.from(G.stlBinario([arcada], 't')))
fs.writeFileSync(path.join(tmp, 'superior.stl'), Buffer.from(G.stlBinario([ant], 't')))
const semilla = new V(u0.a * 0.28, u0.yTop + 0.36, u0.b * 0.2).applyMatrix4(R).toArray() // clic descentrado sobre la tapa, como lo haría una persona

const srv = spawn(process.execPath, [path.join(corona, 'servidor.mjs'), String(PUERTO)], { stdio: ['ignore', 'ignore', 'inherit'] })
const J = { 'Content-Type': 'application/json' }
const post = async (r, b) => { const x = await fetch(base + r, { method: 'POST', headers: J, body: JSON.stringify(b || {}) }); return { status: x.status, ...(await x.json()) } }
for (let i = 0; i < 50; i++) { try { await fetch(base + '/api/health'); break } catch { await new Promise((r) => setTimeout(r, 100)) } }
try {
  // subir como lo hace la página: cuerpo crudo
  let r = await fetch(base + '/api/malla?rol=inferior&nombre=inferior.stl', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: fs.readFileSync(path.join(tmp, 'inferior.stl')) }).then((x) => x.json())
  prueba('sube la arcada (STL binario)', r.ok && r.triangulos > 10000, r.triangulos + ' triángulos soldados, ' + r.ms + ' ms')
  r = await fetch(base + '/api/malla?rol=superior&nombre=superior.stl', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: fs.readFileSync(path.join(tmp, 'superior.stl')) }).then((x) => x.json())
  prueba('sube el antagonista', r.ok)
  r = await post('/api/semilla', { punto: [1, 2, 3] })
  prueba('una semilla lejos del muñón se rechaza con un mensaje claro', r.status >= 400 && /muñón/.test(r.error || ''), r.error?.slice(0, 70))
  r = await post('/api/semilla', { punto: semilla, od: '46' })
  prueba('con la semilla fija marco y perfiles', r.ok && r.escena?.vecinos.mesial > 500 && r.escena?.antagonista === true, `eje ${r.escena?.eje}, caras vecinas ${r.escena?.vecinos.mesial}/${r.escena?.vecinos.distal}`)
  const eje = new V(...r.escena.eje), ejeVerdadero = new V(0, 1, 0).transformDirection(R)
  prueba('recupera el eje del muñón desde la malla girada', Math.acos(Math.min(1, eje.dot(ejeVerdadero))) * 57.3 < 2, (Math.acos(Math.min(1, eje.dot(ejeVerdadero))) * 57.3).toFixed(2) + '°')
  r = await post('/api/proponer', {})
  const caso = (await (await fetch(base + '/api/caso')).json()).caso, escena = await (await fetch(base + '/api/escena')).json()
  const Mx = new THREE.Matrix4().fromArray(escena.meta.M), tv = G.margenVerdadero(u0, 96).map((p) => p.clone().applyMatrix4(R).applyMatrix4(Mx))
  const ctl = caso.margen['46'].controles, err = ctl.map((c) => Math.min(...tv.map((q) => new V(...c.p).distanceTo(q))))
  prueba('el sistema propone un margen de 12 esferas con confianza', ctl.length === 12 && ctl.every((c) => Number.isFinite(c.confianza)), 'confianza ' + Math.min(...ctl.map((c) => c.confianza)).toFixed(2) + '–' + Math.max(...ctl.map((c) => c.confianza)).toFixed(2))
  prueba('error del margen contra el verdadero < 0.25 mm', Math.max(...err) < 0.25, `medio ${(err.reduce((a, b) => a + b) / err.length).toFixed(3)} · máx ${Math.max(...err).toFixed(3)} mm`)
  const u = r.unidades[0]
  prueba('mide contactos con los vecinos del escaneo, espacio oclusal con el antagonista y pared', u.metricas.contactoMesialMm >= -0.005 && u.metricas.contactoMesialMm < 0.1 && u.metricas.espacioOclusalMm > 0.5 && u.metricas.paredMinMm >= 0.5, JSON.stringify(u.metricas))
  const img = await fetch(base + '/api/vista?unidad=46&tipo=margen'), buf = Buffer.from(await img.arrayBuffer()), img2 = Buffer.from(await (await fetch(base + '/api/vista?unidad=46&tipo=seccion')).arrayBuffer())
  prueba('dibuja las imágenes con los contornos cortados del escaneo', buf.subarray(1, 4).toString() === 'PNG' && img2.subarray(1, 4).toString() === 'PNG' && buf.length > 5000, buf.length + ' y ' + img2.length + ' bytes')
  fs.writeFileSync(path.join(tmp, 'margen.png'), buf); fs.writeFileSync(path.join(tmp, 'seccion.png'), img2)
  let g = await post('/api/generar', {})
  prueba('sin validación no genera', g.status >= 400 && /Falta la validación/.test(g.error))
  const hu = (await (await fetch(base + '/api/estado')).json()).estado.huella
  g = await post('/api/generar', { confirmado: true, huella: hu })
  prueba('con la huella aprobada genera la corona en el marco canónico y en el del escaneo', g.ok && g.entrega.archivos.some((a) => a.nombre === 'corona-46.stl') && g.entrega.archivos.some((a) => a.nombre === 'corona-46_marco-escaneo.stl'), g.entrega?.archivos.map((a) => a.nombre).join(', '))
  if (g.ok) {
    const f = g.entrega.archivos.find((a) => a.nombre === 'corona-46_marco-escaneo.stl'), geo = E.geometriaDe(E.leerMalla(new Uint8Array(fs.readFileSync(path.join(g.entrega.carpeta, f.nombre)))))
    geo.computeBoundingBox(); const c = geo.boundingBox.getCenter(new V()), esperado = new V(u0.cx, u0.yTop, u0.cz).applyMatrix4(R)
    prueba('la corona en el marco del escaneo cae sobre el muñón original', c.distanceTo(esperado) < 3, 'a ' + c.distanceTo(esperado).toFixed(2) + ' mm del muñón')
    prueba('el STL entregado es hermético', G.esHermetica(geo).hermetica)
  }
  // ── lo mismo por el hub (corona_escaneo con rutas, como articulador_*) ──
  const hub = spawn(process.execPath, [path.join(aqui, '..', 'hub.mjs')], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, PROCA_CORONA_PORT: String(PUERTO) } })
  let bufh = '', idr = 0; const espera = new Map()
  hub.stdout.setEncoding('utf8'); hub.stdout.on('data', (d) => { bufh += d; let i; while ((i = bufh.indexOf('\n')) >= 0) { const l = bufh.slice(0, i); bufh = bufh.slice(i + 1); if (l.trim()) { const m = JSON.parse(l); espera.get(m.id)?.(m) } } })
  const rpc = (method, params) => new Promise((okk) => { const n = ++idr; espera.set(n, okk); hub.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n') })
  const llamar = async (name, args = {}) => { const x = await rpc('tools/call', { name, arguments: args }); return { esError: !!x.result.isError, imgs: x.result.content.filter((c) => c.type === 'image').length, ...JSON.parse(x.result.content.filter((c) => c.type === 'text').at(-1).text) } }
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'prueba', version: '1' } })
  let h1 = await llamar('corona_escaneo', { inferior: path.join(tmp, 'inferior.stl'), superior: path.join(tmp, 'superior.stl') })
  prueba('corona_escaneo sin semilla pide al humano que marque el muñón', h1.inferior?.triangulos > 10000 && !h1.escena && /clic|página/i.test(h1.siguiente))
  h1 = await llamar('corona_escaneo', { inferior: path.join(tmp, 'inferior.stl'), superior: path.join(tmp, 'superior.stl'), semilla, od: '46' })
  prueba('corona_escaneo con semilla fija el marco', !!h1.escena && h1.escena.antagonista === true)
  h1 = await llamar('corona_escaneo', { inferior: path.join(tmp, 'no-existe.stl') })
  prueba('ruta inexistente: error claro', h1.esError && /No existe/.test(h1.error))
  await llamar('corona_escaneo', { inferior: path.join(tmp, 'inferior.stl'), superior: path.join(tmp, 'superior.stl'), semilla })
  const pr = await llamar('corona_proponer', {})
  prueba('corona_proponer sobre el escaneo devuelve imágenes, lista a revisar y huella', pr.imgs >= 2 && pr.unidades[0].esferas === 12 && !!pr.huella, `imágenes ${pr.imgs}, a revisar ${pr.unidades[0].revisar.length}`)
  const gg = await llamar('corona_generar', { confirmado: true, huella: pr.huella })
  prueba('corona_generar con la huella aprobada entrega las dos versiones', !gg.esError && gg.archivos.length === 2, gg.archivos?.map((a) => a.nombre).join(', '))
  hub.kill()
} finally { srv.kill() }
console.log(`\n${ok} bien, ${mal} mal  (imágenes de la prueba en ${tmp})`)
process.exit(mal ? 1 : 0)
