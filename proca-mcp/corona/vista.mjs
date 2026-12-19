// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// PROCA Corona — imágenes PNG con regla en mm para mostrarle la propuesta al humano (como el articulador).
// Sólo Node: dibuja en un lienzo RGBA y lo codifica con zlib. Sin dependencias.
import { deflateSync } from 'node:zlib'
import * as G from './geometria.js'
import * as M from './motor.js'

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]
const COL = { fondo: hex('#f6f3ec'), rejilla: hex('#e1dccf'), tinta: hex('#1d2430'), teal: hex('#0f8f7e'), ambar: hex('#e8a317'), rojo: hex('#d23a2f'), azul: hex('#2d5b9a'), oliva: hex('#8a7d5a'), encia: hex('#b85c5c'), ant: hex('#5b7aa8'), blanco: [255, 255, 255], munon: hex('#d7e0ea'), vecino: hex('#ece4cc') }

function lienzo(w, h) {
  const px = new Uint8Array(w * h * 3)
  for (let i = 0; i < w * h; i++) px.set(COL.fondo, i * 3)
  const set = (x, y, c, a = 1) => { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= w || y >= h) return; const i = (y * w + x) * 3; for (let k = 0; k < 3; k++) px[i + k] = a >= 1 ? c[k] : px[i + k] * (1 - a) + c[k] * a }
  const disco = (cx, cy, r, c, a = 1) => { for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) set(x, y, c, a) }
  const anillo = (cx, cy, r, g, c) => { for (let y = Math.floor(cy - r - g); y <= cy + r + g; y++) for (let x = Math.floor(cx - r - g); x <= cx + r + g; x++) { const d = Math.hypot(x - cx, y - cy); if (d <= r + g / 2 && d >= r - g / 2) set(x, y, c) } }
  const linea = (x0, y0, x1, y1, g, c, a = 1) => { const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0))); for (let i = 0; i <= n; i++) { const t = i / n; if (g <= 1) set(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, c, a); else disco(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, g / 2, c, a) } }
  const poligono = (pts, c, a) => { // relleno por líneas de barrido
    let ymin = Math.min(...pts.map((p) => p[1])), ymax = Math.max(...pts.map((p) => p[1]))
    for (let y = Math.max(0, Math.floor(ymin)); y <= Math.min(h - 1, Math.ceil(ymax)); y++) {
      const xs = []
      for (let i = 0; i < pts.length; i++) { const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length]; if ((y0 <= y) !== (y1 <= y)) xs.push(x0 + ((y - y0) / (y1 - y0)) * (x1 - x0)) }
      xs.sort((p, q) => p - q)
      for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.ceil(xs[k]); x <= xs[k + 1]; x++) set(x, y, c, a)
    }
  }
  return { w, h, px, set, disco, anillo, linea, poligono }
}
const FUENTE = { 0: '111101101101111', 1: '010110010010111', 2: '111001111100111', 3: '111001111001111', 4: '101101111001001', 5: '111100111001111', 6: '111100111101111', 7: '111001010010010', 8: '111101111101111', 9: '111101111001111', M: '101111111101101', D: '110101101101110', V: '101101101101010', L: '100100100100111' }
function texto(L, s, x, y, c, k = 3) { let cx = x; for (const ch of String(s)) { const g = FUENTE[ch]; if (g) for (let i = 0; i < 15; i++) if (g[i] === '1') for (let a = 0; a < k; a++) for (let b = 0; b < k; b++) L.set(cx + (i % 3) * k + a, y + Math.floor(i / 3) * k + b, c); cx += 4 * k } return cx - x }

function crc32(buf) { let c, crc = 0xffffffff; for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c } return (crc ^ 0xffffffff) >>> 0 }
function chunk(tipo, datos) { const b = Buffer.alloc(8 + datos.length + 4); b.writeUInt32BE(datos.length, 0); b.write(tipo, 4, 'ascii'); datos.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + datos.length)), 8 + datos.length); return b }
function png(L) {
  const raw = Buffer.alloc((L.w * 3 + 1) * L.h)
  for (let y = 0; y < L.h; y++) { raw[y * (L.w * 3 + 1)] = 0; Buffer.from(L.px.buffer, y * L.w * 3, L.w * 3).copy(raw, y * (L.w * 3 + 1) + 1) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(L.w, 0); ihdr.writeUInt32BE(L.h, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

// intersección de una malla con el plano z = z0 → segmentos en (x, y)
function cortes(geo, z0) {
  const p = geo.attributes.position, ix = geo.index.array, seg = []
  for (let k = 0; k < ix.length; k += 3) {
    const q = []
    for (let s = 0; s < 3; s++) { const a = ix[k + s], b = ix[k + ((s + 1) % 3)], za = p.getZ(a) - z0, zb = p.getZ(b) - z0; if ((za < 0) !== (zb < 0)) { const t = za / (za - zb); q.push([p.getX(a) + t * (p.getX(b) - p.getX(a)), p.getY(a) + t * (p.getY(b) - p.getY(a))]) } }
    if (q.length === 2) seg.push(q)
  }
  return seg
}
const elipse = (cx, cz, a, b, n = 72) => Array.from({ length: n }, (_, i) => [cx + a * Math.cos((i / n) * Math.PI * 2), cz + b * Math.sin((i / n) * Math.PI * 2)])

// intersección con el plano y = y0 → segmentos en (x, z)
function cortesY(geo, y0) {
  const p = geo.attributes.position, ix = geo.index.array, seg = []
  for (let k = 0; k < ix.length; k += 3) {
    const q = []
    for (let s = 0; s < 3; s++) { const a = ix[k + s], b = ix[k + ((s + 1) % 3)], ya = p.getY(a) - y0, yb = p.getY(b) - y0; if ((ya < 0) !== (yb < 0)) { const t = ya / (ya - yb); q.push([p.getX(a) + t * (p.getX(b) - p.getX(a)), p.getZ(a) + t * (p.getZ(b) - p.getZ(a))]) } }
    if (q.length === 2) seg.push(q)
  }
  return seg
}

// Vista oclusal del margen: contorno del muñón, vecinos, spline final y esferas numeradas (rojo = revisar).
export function vistaMargen(Lesc, caso, ev, id) {
  const u = Lesc.unidades.find((x) => x.id === id), e = ev.unidades[id], PX = 36, W = 18, H = 15
  const w = W * PX, h = H * PX, L = lienzo(w, h)
  const X = (x) => (x - (u.cx - W / 2)) * PX, Y = (z) => (H / 2 - (z - u.cz)) * PX // vestibular arriba
  for (let m = 0; m <= W; m++) L.linea(m * PX, 0, m * PX, h, 1, COL.rejilla)
  for (let m = 0; m <= H; m++) L.linea(0, m * PX, w, m * PX, 1, COL.rejilla)
  if (Lesc.escaneo) { // el contorno sale de cortar el escaneo: vecinos/encía a la altura del margen + 1 mm y muñón justo sobre el margen
    const ym = G.unidadesConMargen(Lesc).length ? (caso.margen[id]?.controles.reduce((s, c) => s + c.p[1], 0) / Math.max(1, caso.margen[id].controles.length) || 0) : 0
    for (const [a, b] of cortesY(Lesc.geoCanon, ym + 1.2)) L.linea(X(a[0]), Y(a[1]), X(b[0]), Y(b[1]), 2, COL.oliva)
    for (const [a, b] of cortesY(Lesc.geoCanon, ym + 0.3)) L.linea(X(a[0]), Y(a[1]), X(b[0]), Y(b[1]), 2, COL.azul)
  } else for (const d of Lesc.naturales) { const pts = elipse(d.cx, d.cz, d.a * 1.08, d.b * 1.08).map(([x, z]) => [X(x), Y(z)]); L.poligono(pts, COL.vecino, 0.9); for (let i = 0; i < pts.length; i++) L.linea(...pts[i], ...pts[(i + 1) % pts.length], 2, COL.oliva) }
  if (!Lesc.escaneo) { const pt = elipse(u.cx, u.cz, u.a + 0.45, u.b + 0.45).map(([x, z]) => [X(x), Y(z)]); L.poligono(pt, COL.munon, 1); for (let i = 0; i < pt.length; i++) L.linea(...pt[i], ...pt[(i + 1) % pt.length], 2, COL.azul) }
  if (e.margen) { const f = e.margen.final.map((q) => [X(q.x), Y(q.z)]); for (let i = 0; i < f.length; i++) L.linea(...f[i], ...f[(i + 1) % f.length], 4, COL.teal) }
  ;(caso.margen[id]?.controles || []).forEach((c, i) => {
    const x = X(c.p[0]), y = Y(c.p[2]), vol = c.modo === 'volando'
    if (c.revisar) L.anillo(x, y, 17, 4, COL.rojo)
    L.disco(x, y, 13, COL.blanco); L.disco(x, y, 11, vol ? COL.ambar : COL.teal)
    const s = String(i + 1); texto(L, s, x - (s.length * 12 - 3) / 2, y - 7, COL.blanco, 2)
  })
  // regla de 5 mm y rótulos de lados (V arriba, L abajo, M izquierda, D derecha)
  L.linea(20, h - 22, 20 + 5 * PX, h - 22, 3, COL.tinta); for (let m = 0; m <= 5; m++) L.linea(20 + m * PX, h - 30, 20 + m * PX, h - 14, 2, COL.tinta)
  texto(L, 'V', w / 2 - 5, 8, COL.tinta, 3); texto(L, 'L', w / 2 - 5, h - 26, COL.tinta, 3); texto(L, 'M', 8, h / 2 - 7, COL.tinta, 3); texto(L, 'D', w - 22, h / 2 - 7, COL.tinta, 3)
  return png(L)
}

// Sección z = 0 (mesiodistal): corona, muñón, vecinos, encía y antagonista, con regla en mm.
export function vistaSeccion(Lesc, caso, ev, id) {
  const u = Lesc.unidades.find((x) => x.id === id), e = ev.unidades[id], PX = 34, W = 26, H = 13
  const w = W * PX, h = H * PX, L = lienzo(w, h), y0 = -1.5
  const X = (x) => (x - (u.cx - W / 2)) * PX, Y = (y) => h - (y - y0) * PX
  for (let m = 0; m <= W; m++) L.linea(m * PX, 0, m * PX, h, 1, COL.rejilla)
  for (let m = 0; m <= H; m++) L.linea(0, m * PX, w, m * PX, 1, COL.rejilla)
  const dibujar = (geo, c, g = 2) => { for (const [a, b] of cortes(geo, u.cz)) L.linea(X(a[0]), Y(a[1]), X(b[0]), Y(b[1]), g, c) }
  if (Lesc.escaneo) { dibujar(Lesc.geoCanon, COL.oliva); if (Lesc.geoAntCanon) dibujar(Lesc.geoAntCanon, COL.ant) } else {
    dibujar(G.geometriaEncia(Lesc), COL.encia); dibujar(G.geometriaAntagonista(Lesc), COL.ant)
    for (const d of Lesc.naturales) dibujar(G.geometriaDiente(d), COL.oliva)
    for (const q of G.unidadesConMargen(Lesc)) dibujar(G.geometriaMunon(q), COL.azul)
  }
  if (e.corona) dibujar(e.corona.geometria, COL.tinta, 3)
  L.linea(20, h - 22, 20 + 5 * PX, h - 22, 3, COL.tinta); for (let m = 0; m <= 5; m++) L.linea(20 + m * PX, h - 30, 20 + m * PX, h - 14, 2, COL.tinta)
  texto(L, 'M', 8, 8, COL.tinta, 3); texto(L, 'D', w - 22, 8, COL.tinta, 3)
  return png(L)
}
export { M }
export { lienzo, png, cortes, COL, texto }
