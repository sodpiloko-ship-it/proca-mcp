// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// PROCA Guarda — imágenes PNG para que el humano vea la propuesta (mismo espíritu que corona/vista.mjs). Sólo Node,
// sin dependencias: rasterizador con z-buffer, sombreado plano, regla en mm y rótulos.
import { deflateSync } from 'node:zlib'

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]
export const COL = { fondo: hex('#f6f3ec'), tinta: hex('#1d2430'), sup: hex('#e9e2cf'), inf: hex('#d5dde6'), guarda: hex('#7cc4b8'), rojo: hex('#d23a2f'), ambar: hex('#e8a317'), azul: hex('#2d5b9a'), teal: hex('#0f8f7e'), gris: hex('#9aa3ad'), violeta: hex('#7a5ea8') }

// fuente 3×5
const F = { 0: '111101101101111', 1: '010110010010111', 2: '111001111100111', 3: '111001111001111', 4: '101101111001001', 5: '111100111001111', 6: '111100111101111', 7: '111001010010010', 8: '111101111101111', 9: '111101111001111',
  A: '010101111101101', C: '111100100100111', D: '110101101101110', E: '111100111100111', F: '111100111100100', G: '111100101101111', I: '111010010010111', L: '100100100100111', M: '101111111101101', N: '101111111111101', O: '111101101101111', P: '111101111100100', R: '110101110101101', S: '111100111001111', T: '111010010010010', U: '101101101101111', V: '101101101101010', Z: '111001010100111',
  B: '110101110101110', H: '101101111101101', J: '001001001101111', K: '101101110101101', Q: '111101101111001', W: '101101111111101', X: '101101010101101', Y: '101101010010010', 'Á': '010101111101101', 'É': '111100111100111', 'Í': '111010010010111', 'Ó': '111101101101111', 'Ú': '101101101101111', 'Ñ': '111000110101101', '<': '001010100010001', '>': '100010001010100', '(': '010100100100010', ')': '010001001001010', ',': '000000000010100', '+': '000010111010000', '=': '000111000111000', '%': '101001010100101',
  '.': '000000000000010', '-': '000000111000000', ':': '000010000010000', ' ': '000000000000000', '°': '010101010000000', '/': '001001010100100' }

export function lienzo(w, h) {
  const px = new Uint8Array(w * h * 3), z = new Float32Array(w * h).fill(-Infinity)
  for (let i = 0; i < w * h; i++) px.set(COL.fondo, i * 3)
  const set = (x, y, c, a = 1) => { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= w || y >= h) return; const i = (y * w + x) * 3; for (let k = 0; k < 3; k++) px[i + k] = a >= 1 ? c[k] : px[i + k] * (1 - a) + c[k] * a }
  const disco = (cx, cy, r, c, a = 1) => { for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) set(x, y, c, a) }
  const linea = (x0, y0, x1, y1, g, c, a = 1) => { const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0))); for (let i = 0; i <= n; i++) { const t = i / n; if (g <= 1) set(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, c, a); else disco(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, g / 2, c, a) } }
  const texto = (s, x, y, c, k = 3) => { let cx = x; for (const ch of String(s).toUpperCase()) { const g = F[ch] ?? F[' ']; for (let i = 0; i < 15; i++) if (g[i] === '1') for (let a = 0; a < k; a++) for (let b = 0; b < k; b++) set(cx + (i % 3) * k + a, y + Math.floor(i / 3) * k + b, c); cx += 4 * k } return cx - x }
  return { w, h, px, z, set, disco, linea, texto }
}

/** Cámara ortográfica: der = eje a la derecha de la imagen, arr = eje hacia arriba; profundidad = der × arr (hacia el ojo). */
export function camara(der, arr, centro, mmPorPx, L) {
  const n = [der[1] * arr[2] - der[2] * arr[1], der[2] * arr[0] - der[0] * arr[2], der[0] * arr[1] - der[1] * arr[0]]
  const proy = (p) => { const d = [p[0] - centro[0], p[1] - centro[1], p[2] - centro[2]]; return [L.w / 2 + (d[0] * der[0] + d[1] * der[1] + d[2] * der[2]) / mmPorPx, L.h / 2 - (d[0] * arr[0] + d[1] * arr[1] + d[2] * arr[2]) / mmPorPx, d[0] * n[0] + d[1] * n[1] + d[2] * n[2]] }
  return { der, arr, n, centro, mmPorPx, proy }
}

/** Dibuja una malla; color fijo o por vértice (colorV(i) → [r,g,b] | null); alfa < 1 sólo mezcla sin escribir z. */
export function malla(L, cam, m, color, { colorV, alfa = 1, luz = [0.3, 0.5, 0.8] } = {}) {
  const P = new Float32Array(m.pos.length)
  for (let i = 0; i < m.pos.length; i += 3) { const q = cam.proy([m.pos[i], m.pos[i + 1], m.pos[i + 2]]); P[i] = q[0]; P[i + 1] = q[1]; P[i + 2] = q[2] }
  const ln = Math.hypot(...luz), lz = luz.map((x) => x / ln)
  for (let t = 0; t < m.idx.length; t += 3) {
    const a = m.idx[t] * 3, b = m.idx[t + 1] * 3, c = m.idx[t + 2] * 3
    const ax = P[a], ay = P[a + 1], bx = P[b], by = P[b + 1], cx = P[c], cy = P[c + 1]
    const D = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay); if (Math.abs(D) < 1e-9) continue
    // normal en el mundo para el sombreado (dos caras)
    const ux = m.pos[b] - m.pos[a], uy = m.pos[b + 1] - m.pos[a + 1], uz = m.pos[b + 2] - m.pos[a + 2], vx = m.pos[c] - m.pos[a], vy = m.pos[c + 1] - m.pos[a + 1], vz = m.pos[c + 2] - m.pos[a + 2]
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl
    const haciaOjo = nx * cam.n[0] + ny * cam.n[1] + nz * cam.n[2], s = haciaOjo < 0 ? -1 : 1
    const lamb = 0.45 + 0.55 * Math.abs(s * (nx * (lz[0] * cam.der[0] + lz[1] * cam.arr[0] + lz[2] * cam.n[0]) + ny * (lz[0] * cam.der[1] + lz[1] * cam.arr[1] + lz[2] * cam.n[1]) + nz * (lz[0] * cam.der[2] + lz[1] * cam.arr[2] + lz[2] * cam.n[2])))
    const cv = colorV ? (colorV(m.idx[t]) || colorV(m.idx[t + 1]) || colorV(m.idx[t + 2])) : null, col = cv || color
    let x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(L.w - 1, Math.ceil(Math.max(ax, bx, cx))), y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(L.h - 1, Math.ceil(Math.max(ay, by, cy)))
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const u = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / D, v = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / D
      if (u < 0 || v < 0 || u + v > 1) continue
      const zz = P[a + 2] + u * (P[b + 2] - P[a + 2]) + v * (P[c + 2] - P[a + 2]), q = y * L.w + x
      if (alfa >= 1) { if (zz <= L.z[q]) continue; L.z[q] = zz; L.set(x, y, col.map((k) => k * lamb)) }
      else if (zz > L.z[q] - 0.01) L.set(x, y, col.map((k) => k * lamb), alfa)
    }
  }
}

export function regla(L, cam, x = 24, y = null) {
  const yy = y ?? L.h - 30, px = 5 / cam.mmPorPx
  L.linea(x, yy, x + px, yy, 3, COL.tinta); L.linea(x, yy - 6, x, yy + 6, 2, COL.tinta); L.linea(x + px, yy - 6, x + px, yy + 6, 2, COL.tinta)
  L.texto('5 MM', x + px + 10, yy - 7, COL.tinta, 3)
}

function crc32(buf) { let c, crc = 0xffffffff; for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c } return (crc ^ 0xffffffff) >>> 0 }
function chunk(tipo, datos) { const b = Buffer.alloc(8 + datos.length + 4); b.writeUInt32BE(datos.length, 0); b.write(tipo, 4, 'ascii'); datos.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + datos.length)), 8 + datos.length); return b }
export function png(L) {
  const raw = Buffer.alloc((L.w * 3 + 1) * L.h)
  for (let y = 0; y < L.h; y++) { raw[y * (L.w * 3 + 1)] = 0; Buffer.from(L.px.buffer, y * L.w * 3, L.w * 3).copy(raw, y * (L.w * 3 + 1) + 1) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(L.w, 0); ihdr.writeUInt32BE(L.h, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
