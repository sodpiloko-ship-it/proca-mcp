// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Piezas de demostración: tres coronas SINTÉTICAS en arco (dos centrales y un lateral), con
 *  alturas y ejes ligeramente distintos, para probar la ligadura por línea de sonrisa sin usar
 *  ningún dato de pacientes.
 *
 *  Uso: node proca-mcp/fresado/demo.mjs [carpeta]   (por omisión proca-mcp/fresado/demo) */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { coronaSintetica } from './pieza-sintetica.mjs'
import { escribirSTL, rotEje, mulM, rotZ } from './geometria.mjs'

const destino = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), 'demo'))
mkdirSync(destino, { recursive: true })

export const PIEZAS = [
  { archivo: 'sintetica-central-derecho.stl', forma: { radio: 4.3, radioMargen: 3.7, alto: 10.5, altoEcuador: 4.2, radioAsiento: 2.9, altoAsiento: 7.2, ovalo: 1.0, fisura: 0 }, giro: [[1, 0, 0], -0.10], enArco: -8, t: [-4.4, 0.6, 0] },
  { archivo: 'sintetica-central-izquierdo.stl', forma: { radio: 4.3, radioMargen: 3.7, alto: 10.5, altoEcuador: 4.2, radioAsiento: 2.9, altoAsiento: 7.2, ovalo: 1.0, fisura: 0 }, giro: [[1, 0, 0], -0.10], enArco: 8, t: [4.4, 0.6, 0] },
  { archivo: 'sintetica-lateral-izquierdo.stl', forma: { radio: 3.5, radioMargen: 3.0, alto: 9.2, altoEcuador: 3.8, radioAsiento: 2.3, altoAsiento: 6.3, ovalo: 1.0, fisura: 0 }, giro: [[1, 0.5, 0], -0.22], enArco: 26, t: [11.6, -1.8, 0.5] },
]

for (const p of PIEZAS) {
  const R = mulM(rotZ(p.enArco * Math.PI / 180), rotEje(...p.giro))
  const tri = coronaSintetica({ ...p.forma, rotacion: R, traslacion: p.t })
  console.log(escribirSTL(path.join(destino, p.archivo), tri, 'pieza sintetica PROCA'))
}
