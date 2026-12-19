// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Prueba del namespace corona_* con el patrón del articulador: el sistema PROPONE, el humano VALIDA, se GENERA.
// El hub se prueba por stdio; la validación de la persona se simula llamando a /api/validar con el encabezado de la página
// (es la ruta que usa el botón «Valido…»; el hub no la expone). No requiere la página abierta.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const hub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'hub.mjs')
const base = 'http://127.0.0.1:' + (process.env.PROCA_CORONA_PORT || 8855)
const hijo = spawn(process.execPath, [hub], { stdio: ['pipe', 'pipe', 'inherit'] })
let buf = '', id = 0
const espera = new Map()
hijo.stdout.setEncoding('utf8')
hijo.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue; const m = JSON.parse(l); espera.get(m.id)?.(m) } })
const rpc = (method, params) => new Promise((ok) => { const n = ++id; espera.set(n, ok); hijo.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n') })
const llamar = async (name, args = {}) => {
  const r = await rpc('tools/call', { name, arguments: args })
  const textos = r.result.content.filter((c) => c.type === 'text'), imgs = r.result.content.filter((c) => c.type === 'image')
  const t = JSON.parse(textos.at(-1).text)
  return { esError: !!r.result.isError, imgs: imgs.length, ...t }
}
const humano = async (que, idu) => { const r = await fetch(base + '/api/validar', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Origen': 'pagina' }, body: JSON.stringify({ que, id: idu }) }); return r.ok }
let ok = 0, mal = 0
const prueba = (n, c, extra = '') => { c ? ok++ : mal++; console.log((c ? 'OK  ' : 'FALLA ') + n + (extra ? '  ' + extra : '')) }

await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'prueba', version: '1' } })
const lista = (await rpc('tools/list')).result.tools.map((t) => t.name)
prueba('tools/list expone corona_*', ['corona_pagina', 'corona_proponer', 'corona_estado', 'corona_margen', 'corona_posicionar', 'corona_generar'].every((n) => lista.includes(n)))

// ── corona de una unidad ──
let p = await llamar('corona_proponer', { tipo: 'corona' })
prueba('el sistema propone: margen, posición e imágenes', p.unidades[0].esferas >= 8 && p.unidades[0].metricas && p.imgs >= 2, `esferas ${p.unidades[0].esferas}, imágenes ${p.imgs}`)
const rev = p.propuesta.revisar.filter((x) => x.que === 'margen')
prueba('marca lo que el humano debe mirar (con motivos)', rev.length >= 1 && rev.every((x) => x.motivos.length), rev.slice(0, 2).map((x) => `esf.${x.esfera}: ${x.motivos[0]}`).join(' | '))
let g = await llamar('corona_generar', {})
prueba('sin validación NO genera', g.esError && /Falta la validación/.test(g.error))
g = await llamar('corona_generar', { confirmado: true, huella: 'deadbeef' })
prueba('confirmado con huella equivocada NO genera', g.esError && /huella no coincide/.test(g.error))
const h403 = await fetch(base + '/api/validar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ que: 'margen', id: '46' }) })
prueba('validar sin ser la página: 403', h403.status === 403)

// el humano pide un cambio: el LLM mueve una esfera → se invalida lo validado
await humano('margen', '46'); await humano('posicion', '46')
let st = await llamar('corona_estado')
prueba('la página registra la validación de una persona', st.unidades[0].validado.margen === true && st.unidades[0].validado.posicion === true)
st = await llamar('corona_margen', { accion: 'punto', unidad: '46', indice: 2, modo: 'volando', p: [3.0, 2.6, 3.4] })
prueba('corregir invalida la validación', st.unidades[0].validado.margen === false && st.unidades[0].validado.posicion === false && st.unidades[0].vueloMaxMm > 0.05, 'vuelo ' + st.unidades[0].vueloMaxMm + ' mm')
st = await llamar('corona_margen', { accion: 'sugerir', unidad: '46' })
st = await llamar('corona_posicionar', { unidad: '46', dx: -1, dy: 1.3, corregir: false })
prueba('posición con fallos detectada', st.unidades[0].avisos.length >= 2 && st.produccion.lista === false, st.unidades[0].avisos.join(' | '))
st = await llamar('corona_posicionar', { unidad: '46', dx: 0, dy: 0, corregir: true })
prueba('el sistema corrige y cumple', st.produccion.lista === true, JSON.stringify(st.unidades[0].metricas))
st = await llamar('corona_estado')
prueba('la validación pertenece al contenido: si el estado vuelve a ser idéntico al que vio la persona, sigue valiendo', st.unidades[0].validado.margen === true && st.unidades[0].validado.posicion === true)
st = await llamar('corona_posicionar', { unidad: '46', dy: 0.1, corregir: true })
g = await llamar('corona_generar', {})
prueba('cumple pero es un estado que nadie validó: NO genera', st.produccion.lista === true && g.esError && /Falta la validación/.test(g.error))
await humano('margen', '46'); await humano('posicion', '46')
g = await llamar('corona_generar', {})
prueba('validado por la página: genera', !g.esError && g.archivos?.length === 1, g.carpeta)

// ── vía chat: el humano aprueba lo que vio y el LLM pasa su huella ──
p = await llamar('corona_proponer', { tipo: 'puente3' })
prueba('fijo de 3: propuesta para 3 unidades', p.unidades.length === 3 && p.unidades.filter((u) => u.esferas >= 8).length === 2, p.unidades.map((u) => `${u.od}:${u.clase}`).join(' '))
const huella = p.huella
st = await llamar('corona_posicionar', { unidad: '46', dy: 0.2 })
g = await llamar('corona_generar', { confirmado: true, huella })
prueba('si cambió algo tras lo que vio el humano, rechaza', g.esError && /huella no coincide/.test(g.error))
st = await llamar('corona_estado')
g = await llamar('corona_generar', { confirmado: true, huella: st.huella })
prueba('con la huella vigente genera 3 STL + conjunto', !g.esError && g.archivos.length === 4, g.archivos?.map((a) => a.nombre).join(', '))
console.log(`\n${ok} bien, ${mal} mal`)
hijo.kill(); process.exit(mal ? 1 : 0)
