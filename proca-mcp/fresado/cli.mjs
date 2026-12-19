#!/usr/bin/env node
// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Fresado desde la línea de comandos: mismo motor que el hub y la página.
 *
 *  node proca-mcp/fresado/cli.mjs <a.stl> [b.stl …] [--disco ejemplo-color-5] [--grosor 18]
 *       [--factor 1.25] [--celda 0.06] [--ligadura sonrisa|borde] [--transicion 2.5]
 *       [--sonrisa x,y,z] [--nombre caso] [--salida carpeta] [--solo-colocar]
 *
 *  Escribe en una carpeta nueva (junto al primer STL si no se indica) y nunca sobrescribe. */
import path from 'node:path'
import { planear, generar } from './trabajo.mjs'

const args = process.argv.slice(2), op = {}, stl = []
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith('--')) { const k = args[i].slice(2); if (k === 'solo-colocar') op[k] = true; else op[k] = args[++i] } else stl.push(path.resolve(args[i]))
}
if (!stl.length) { console.error('Uso: node cli.mjs <a.stl> [b.stl …] [--disco id] [--grosor mm] [--celda mm] [--solo-colocar]'); process.exit(2) }

const def = {
  nombre: op.nombre || path.basename(stl[0], path.extname(stl[0])),
  unidades: stl.map((f) => ({ id: path.basename(f, path.extname(f)), stl: f })),
  disco: { id: op.disco || 'ejemplo-color-5', grosorMm: Number(op.grosor || 18), ...(op.factor ? { factorContraccion: Number(op.factor) } : {}) },
  reglas: { ...(op.ligadura ? { ligadura: op.ligadura } : {}), ...(op.transicion ? { transicion: { distanciaMm: Number(op.transicion) } } : {}) },
  params: op.celda ? { celdaMm: Number(op.celda) } : {},
  ...(op.salida ? { salida: path.resolve(op.salida) } : {}),
  ...(op.sonrisa ? { planoSonrisa: op.sonrisa.split(',').map(Number) } : {}),
}
const marca = (ok) => (ok === null ? '·' : ok ? '✓' : '✗')
const imprimir = (informe) => { for (const r of informe) console.log(` ${marca(r.ok)} ${r.unidad ? `[${r.unidad}] ` : ''}${r.nombre} — ${r.detalle}`) }

if (op['solo-colocar']) {
  const { colocacion } = planear(def)
  imprimir(colocacion.informe)
  for (const u of colocacion.unidades) console.log(`   ${u.id}: borde a ${u.cotas.bordeDesdeCaraSuperiorMm.toFixed(2)} mm de la cara superior · inclinación ${u.inclinacionGrados.toFixed(1)}° · ${u.capas.filter((c) => c.fraccion > 0.004).map((c) => `${c.capa} ${(c.fraccion * 100).toFixed(0)} %`).join(' · ')}`)
  process.exit(colocacion.ok ? 0 : 1)
}
let ultima = ''
const r = generar(def, (pct, etapa) => { if (etapa !== ultima) { ultima = etapa; process.stderr.write(`${String(Math.round(pct)).padStart(3)} %  ${etapa}\n`) } })
imprimir(r.informe)
if (r.detenido) { console.log(`\n${r.detenido}`); process.exit(1) }
const no = r.informe.filter((x) => x.ok === false).length, duda = r.informe.filter((x) => x.ok === null).length
console.log(`\n${r.informe.length - no - duda} ✓ · ${no} ✗ · ${duda} por confirmar`)
console.log(`Programa: ${r.programa.lineas} líneas · ${r.programa.cambiosDeFresa} cambios de fresa · ${r.programa.girosDeA} giros de A · ${r.programa.minutosEstimados.toFixed(1)} min estimados (avances sin calibrar)`)
console.log(`Cálculo: ${r.segundosDeCalculo} s · Salida: ${r.salida}`)
console.log(r.advertencia)
process.exit(no ? 1 : 0)
