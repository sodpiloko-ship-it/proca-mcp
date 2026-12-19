// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Corona sintética para pruebas: una cáscara cerrada de revolución con ecuador a media altura
 *  (más ancha que el margen), asiento y una fisura oclusal fina. No representa ningún caso real;
 *  sirve para ejercitar el fresado sin datos de pacientes.
 *  Eje de inserción: +Z (oclusal arriba, asiento abajo). Tamaño final, en milímetros. */
import { transformar, escribirSTL } from './geometria.mjs'

export function coronaSintetica({ radio = 4.8, radioMargen = 4.2, alto = 8, altoEcuador = 3.2, radioAsiento = 3.3, altoAsiento = 5.6, fisura = 0.7, anchoFisura = 0.22, ovalo = 1.12, pasos = 40, gajos = 112, rotacion = null, traslacion = [0, 0, 0] } = {}) {
  // Perfil en el semiplano (r, z), de eje a eje: techo del asiento → borde del asiento → margen →
  // ecuador → cima. Al girarlo queda una superficie cerrada con las normales hacia afuera.
  const perfil = []
  for (let k = 0; k <= pasos; k++) { const r = radioAsiento * k / pasos; perfil.push([r, altoAsiento * Math.sqrt(Math.max(0, 1 - Math.pow(r / radioAsiento, 6))), 0]) }
  for (let k = 0; k < pasos; k++) { const z = altoEcuador * k / pasos; perfil.push([radioMargen + (radio - radioMargen) * Math.sin(Math.PI / 2 * z / altoEcuador), z, 0]) }
  for (let k = 0; k <= pasos; k++) { const a = Math.PI / 2 * k / pasos; perfil.push([radio * Math.pow(Math.cos(a), 0.55), altoEcuador + (alto - altoEcuador) * Math.sin(a), 1]) }
  const V = (k, l) => {
    const [r, z, oclusal] = perfil[k], a = 2 * Math.PI * (l % gajos) / gajos
    const x = r * Math.cos(a), y = r * Math.sin(a)
    let zz = z
    if (oclusal && fisura) zz -= fisura * Math.max(0, 1 - Math.pow(Math.abs(x) / (0.6 * radio), 4)) * Math.exp(-(y * y) / (anchoFisura * anchoFisura)) * Math.max(0, 1 - r / radio)
    return [x * ovalo, y, zz]
  }
  const tri = []
  const cara = (a, b, c) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], wx = c[0] - a[0], wy = c[1] - a[1], wz = c[2] - a[2]
    if (Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) > 1e-12) tri.push(...a, ...b, ...c)
  }
  for (let k = 0; k < perfil.length - 1; k++) for (let l = 0; l < gajos; l++) {
    const a = V(k, l), b = V(k, l + 1), c = V(k + 1, l + 1), d = V(k + 1, l)
    cara(a, b, c); cara(a, c, d)
  }
  const malla = Float32Array.from(tri)
  return rotacion || traslacion.some((v) => v) ? transformar(malla, rotacion || undefined, 1, traslacion) : malla
}

if (process.argv[1] && process.argv[1].endsWith('pieza-sintetica.mjs') && process.argv[2]) {
  console.log(escribirSTL(process.argv[2], coronaSintetica(), 'corona sintetica PROCA'))
}
