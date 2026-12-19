// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Prueba del namespace guarda_* (patrón del articulador): el sistema PROPONE y verifica, el humano VALIDA, se GENERA.
// Caso: Figshare 265 (CBCT + escaneos libres, CC BY 4.0) registrado en el articulador. El hub se prueba por stdio; la
// validación de la persona se simula con /api/validar y el encabezado de la página (el hub no la expone).
// Uso: PROCA_GUARDA_PORT=8866 node tests/prueba_guarda.mjs   (≈ 1 min; la salida va a una carpeta temporal)
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const hub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'hub.mjs')
const puerto = process.env.PROCA_GUARDA_PORT || '8866', base = 'http://127.0.0.1:' + puerto
const env = { ...process.env, PROCA_GUARDA_PORT: puerto, PROCA_GUARDA_OUT: process.env.PROCA_GUARDA_OUT || path.join(os.tmpdir(), 'proca-guarda-prueba') }
const hijo = spawn(process.execPath, [hub], { stdio: ['pipe', 'pipe', 'inherit'], env })
let buf = '', id = 0
const espera = new Map()
hijo.stdout.setEncoding('utf8')
hijo.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue; const m = JSON.parse(l); espera.get(m.id)?.(m) } })
const rpc = (method, params) => new Promise((ok) => { const n = ++id; espera.set(n, ok); hijo.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n') })
const llamar = async (name, args = {}) => {
  const r = await rpc('tools/call', { name, arguments: args })
  const textos = r.result.content.filter((c) => c.type === 'text'), imgs = r.result.content.filter((c) => c.type === 'image')
  let t; try { t = JSON.parse(textos.at(-1).text) } catch { t = { error: textos.at(-1)?.text } }
  return { esError: !!r.result.isError, imgs: imgs.length, ...t }
}
const post = (ruta, cuerpo, h = {}) => fetch(base + ruta, { method: 'POST', headers: { 'Content-Type': 'application/json', ...h }, body: JSON.stringify(cuerpo) })
let ok = 0, mal = 0
const prueba = (n, c, extra = '') => { c ? ok++ : mal++; console.log((c ? 'OK  ' : 'FALLA ') + n + (extra ? '  ' + extra : '')) }
const todosOk = (p) => p.criterios?.length && p.criterios.every((c) => c.ok)

await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'prueba', version: '1' } })
const lista = (await rpc('tools/list')).result.tools.map((t) => t.name)
prueba('tools/list expone guarda_*', ['guarda_pagina', 'guarda_caso', 'guarda_proponer', 'guarda_estado', 'guarda_vista', 'guarda_cbct', 'guarda_trazo', 'guarda_generar'].every((n) => lista.includes(n)))

let p = await llamar('guarda_caso', {})
prueba('el sistema propone y verifica con el articulador', !p.esError && todosOk(p) && p.imgs === 3, `apertura ${p.apertura_bisagra_grados}°, ${p.segundos} s, criterios ${p.criterios?.filter((c) => c.ok).length}/${p.criterios?.length}`)
prueba('rampas caninas y anterior sobre el recorrido medido', p.rampas?.filter((r) => !r.falta).length === 3, p.rampas?.map((r) => `${r.nombre} ${r.diente_guia}`).join(', '))
prueba('marca lo que el humano debe mirar', p.revisar?.some((x) => /PROMEDIO/.test(x)) && p.revisar?.some((x) => /dimensión vertical/.test(x)))
const c = p.medidas.centrica
prueba('contactos posteriores bilaterales en céntrica', c.bilateral_posterior, `${c.contactos.length} contactos`)
const h0 = p.huella

let g = await llamar('guarda_generar', {})
prueba('sin validación NO genera', g.esError && /no ha validado/.test(g.error))
g = await llamar('guarda_generar', { confirmado: true, huella: 'deadbeef' })
prueba('confirmado con huella equivocada NO genera', g.esError && /huella no coincide/.test(g.error))
const r403 = await post('/api/validar', { huella: h0 })
prueba('validar sin ser la página: 403', r403.status === 403)
const rv = await post('/api/validar', { huella: h0 }, { 'X-Origen': 'pagina' })
prueba('la página registra la validación de una persona', rv.ok)
g = await llamar('guarda_generar', {})
const man = g.esError ? null : JSON.parse(readFileSync(path.join(g.carpeta, 'manifiesto.json'), 'utf8'))
prueba('validada en la página: genera STL cerrado y manifiesto', !g.esError && man?.validacion?.via === 'pagina' && man.huella === h0 && g.volumen_ml > 3, g.esError ? g.error : `${g.volumen_ml} ml, ${g.triangulos} triángulos`)

p = await llamar('guarda_proponer', { opciones: { espesor_min: 2.5 } })
prueba('cambiar una opción cambia la huella y pide validar de nuevo', p.huella !== h0 && todosOk(p), `espesor en la mesa ${p.medidas?.espesor?.minimo_en_mesa_mm} mm, apertura ${p.apertura_bisagra_grados}°`)
g = await llamar('guarda_generar', {})
prueba('tras el cambio NO genera sin validar', g.esError)

const v = await llamar('guarda_vista', { tipo: 'lado', lado: 'derecha', exc: 'lateral_d', s: 2 })
prueba('vista en excursión', v.imgs === 1)

const cb = await llamar('guarda_cbct', { accion: 'proponer' })
prueba('el CBCT propone ambos cóndilos con cortes', !cb.esError && cb.derecho?.seguro && cb.izquierdo?.seguro && cb.imgs === 1, `dic ${cb.distancia_intercondilar_mm} mm, radios ${cb.derecho?.radio_mm}/${cb.izquierdo?.radio_mm}`)
let e = await llamar('guarda_proponer', { opciones: { bisagra: 'cbct' } })
prueba('bisagra del CBCT sin confirmar: rechazada', e.esError)

// detalle con Trazo sin Blender: el contorno exportado (3D) vuelve como contorno3d
const ex = await (await post('/api/trazo/exportar', {})).json()
const rp = await (await post('/api/proponer', { contorno3d: ex.contorno_actual })).json()
prueba('contorno 3D (de Trazo) vuelve al plano y la guarda sigue cumpliendo', rp.ok && todosOk(rp) && rp.contorno_importado.puntos_lejos_del_escaneo === 0, `${rp.contorno_importado?.puntos} puntos de control`)

console.log(`\n${ok} OK, ${mal} fallas`)
hijo.kill()
process.exit(mal ? 1 : 0)
