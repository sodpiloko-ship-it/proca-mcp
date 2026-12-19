// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Prueba del namespace articulador_* sin geometría pesada: catálogo en tools/list, rechazo de
 *  generar sin línea media o sin confirmación, y la regla de no sobrescribir salidas.
 *  Uso: node proca-mcp/tests/prueba_articulador.mjs */
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { HERRAMIENTAS, salidaPor } from '../ns/articulador.mjs'

const aqui = path.dirname(fileURLToPath(import.meta.url))
let fallas = 0, n = 0
const ok = (c, msg) => { n++; if (!c) { fallas++; console.log('FALLA', msg) } else console.log('ok', msg) }

// 1. Catálogo del hub por JSON-RPC.
const hub = spawn(process.execPath, [path.join(aqui, '..', 'hub.mjs')], { stdio: ['pipe', 'pipe', 'ignore'] })
const respuesta = await new Promise((resolve) => {
  let buf = ''
  hub.stdout.on('data', (d) => { buf += d; const l = buf.split('\n').find((x) => x.includes('"id":2')); if (l) resolve(JSON.parse(l)) })
  hub.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n')
  hub.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n')
})
hub.stdin.end()
const nombres = respuesta.result.tools.map((t) => t.name)
for (const h of ['articulador_proponer', 'articulador_generar', 'articulador_estado', 'articulador_pagina']) ok(nombres.includes(h), `tools/list incluye ${h}`)

// 2. generar exige línea media y confirmación (antes de tocar geometría).
const dir = mkdtempSync(path.join(tmpdir(), 'prueba-art-'))
const sup = path.join(dir, 'U.stl'), inf = path.join(dir, 'L.stl')
writeFileSync(sup, Buffer.alloc(84)); writeFileSync(inf, Buffer.alloc(84))
const generar = HERRAMIENTAS.find((h) => h.name === 'articulador_generar')
const falla = async (args) => { try { await generar.run(args); return null } catch (e) { return e.message } }
ok(/lineaMedia/.test(await falla({ superior: sup, inferior: inf, confirmado: true }) || ''), 'generar sin línea media se rechaza')
ok(/no está confirmada/.test(await falla({ superior: sup, inferior: inf, lineaMedia: { anterior: [0, 0, 0], posterior: [0, 1, 0] } }) || ''), 'generar sin confirmado:true se rechaza')
ok(/no está confirmada/.test(await falla({ superior: sup, inferior: inf, lineaMedia: { anterior: [0, 0, 0], posterior: [0, 1, 0] }, confirmado: 'sí' }) || ''), 'confirmado distinto de true se rechaza')

// 3. Nunca sobrescribe: carpeta con STL → otra con sello; carpeta con sólo propuestas → se reutiliza.
const conStl = path.join(dir, 'articulador-X'); mkdirSync(conStl); writeFileSync(path.join(conStl, 'X_Superior_articulador.stl'), '')
ok(salidaPor({ nombre: 'X' }, inf) !== conStl, 'salida existente con STL → carpeta nueva')
const soloProp = path.join(dir, 'articulador-Y'); mkdirSync(soloProp); writeFileSync(path.join(soloProp, 'Y-propuesta-inferior.png'), '')
ok(salidaPor({ nombre: 'Y' }, inf) === soloProp, 'salida con sólo propuestas → se reutiliza')

console.log(`${n - fallas}/${n}`)
process.exit(fallas ? 1 : 0)
