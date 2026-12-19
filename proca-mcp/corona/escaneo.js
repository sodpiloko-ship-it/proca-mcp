// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// PROCA Corona — escaneo real: lectura de mallas, marco canónico, muñón por perfiles polares y margen propuesto.
// Compartido (Node y navegador). La malla es del usuario y no sale de esta máquina: el servidor sólo escucha en 127.0.0.1.
// Marco canónico (el mismo de la demo): y = arriba (eje del muñón), z = vestibular, x = a lo largo de la arcada, origen en el eje del muñón.
import * as THREE from './vendor/three.module.min.js'
import { MeshBVH } from './vendor/three-mesh-bvh.js'

const { Vector3: V3 } = THREE
const TAU = Math.PI * 2
const clamp = (x, a, b) => Math.min(b, Math.max(a, x))

// ───────────────────────── lectura (STL binario/ASCII, PLY) ─────────────────────────
function soldar(trisPos) { // posiciones sueltas de triángulos → malla indexada (vértices a 0.1 µm)
  const mapa = new Map(), pos = [], idx = []
  for (let i = 0; i < trisPos.length; i += 3) {
    const k = Math.round(trisPos[i] * 1e4) + ',' + Math.round(trisPos[i + 1] * 1e4) + ',' + Math.round(trisPos[i + 2] * 1e4)
    let id = mapa.get(k)
    if (id === undefined) { id = pos.length / 3; mapa.set(k, id); pos.push(trisPos[i], trisPos[i + 1], trisPos[i + 2]) }
    idx.push(id)
  }
  const limpio = []
  for (let i = 0; i < idx.length; i += 3) if (idx[i] !== idx[i + 1] && idx[i + 1] !== idx[i + 2] && idx[i] !== idx[i + 2]) limpio.push(idx[i], idx[i + 1], idx[i + 2])
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(limpio) }
}
function leerSTL(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  const n = u8.byteLength >= 84 ? dv.getUint32(80, true) : 0
  const tri = []
  if (u8.byteLength === 84 + 50 * n && n > 0) {
    for (let i = 0; i < n; i++) { const o = 84 + 50 * i + 12; for (let k = 0; k < 9; k++) tri.push(dv.getFloat32(o + 4 * k, true)) }
  } else {
    const t = new TextDecoder().decode(u8), re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g
    let m
    while ((m = re.exec(t))) tri.push(+m[1], +m[2], +m[3])
    if (tri.length % 9) throw new Error('STL ASCII incompleto.')
  }
  if (!tri.length) throw new Error('El STL no tiene triángulos.')
  return soldar(Float32Array.from(tri))
}
const TAM = { char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2, int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 }
function leerPLY(u8) {
  const fin = new TextDecoder().decode(u8.subarray(0, Math.min(u8.length, 4096))).indexOf('end_header')
  if (fin < 0) throw new Error('PLY sin cabecera.')
  const cab = new TextDecoder().decode(u8.subarray(0, fin)).split(/\r?\n/)
  let cuerpo = fin + 'end_header'.length; while (u8[cuerpo] === 13 || u8[cuerpo] === 10) { cuerpo++; if (u8[cuerpo - 1] === 10) break }
  const formato = (cab.find((l) => l.startsWith('format')) || '').split(/\s+/)[1]
  const els = []
  for (const l of cab) { const p = l.trim().split(/\s+/); if (p[0] === 'element') els.push({ nombre: p[1], n: +p[2], props: [] }); else if (p[0] === 'property' && els.length) els.at(-1).props.push(p[1] === 'list' ? { lista: true, cnt: p[2], tipo: p[3], nombre: p[4] } : { tipo: p[1], nombre: p[2] }) }
  const verts = [], caras = []
  if (formato === 'ascii') {
    const lineas = new TextDecoder().decode(u8.subarray(cuerpo)).split(/\r?\n/); let li = 0
    for (const e of els) for (let i = 0; i < e.n; i++) {
      const v = lineas[li++].trim().split(/\s+/).map(Number)
      if (e.nombre === 'vertex') verts.push(v[e.props.findIndex((p) => p.nombre === 'x')], v[e.props.findIndex((p) => p.nombre === 'y')], v[e.props.findIndex((p) => p.nombre === 'z')])
      else if (e.nombre === 'face') { const c = v[0]; for (let k = 1; k + 1 < c; k++) caras.push(v[1], v[1 + k], v[2 + k]) }
    }
  } else if (formato === 'binary_little_endian') {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength); let o = cuerpo
    const leer = (t) => { const f = { char: 'getInt8', int8: 'getInt8', uchar: 'getUint8', uint8: 'getUint8', short: 'getInt16', int16: 'getInt16', ushort: 'getUint16', uint16: 'getUint16', int: 'getInt32', int32: 'getInt32', uint: 'getUint32', uint32: 'getUint32', float: 'getFloat32', float32: 'getFloat32', double: 'getFloat64', float64: 'getFloat64' }[t]; const v = dv[f](o, true); o += TAM[t]; return v }
    for (const e of els) for (let i = 0; i < e.n; i++) {
      const reg = {}
      for (const p of e.props) { if (p.lista) { const c = leer(p.cnt), l = []; for (let k = 0; k < c; k++) l.push(leer(p.tipo)); reg[p.nombre] = l } else reg[p.nombre] = leer(p.tipo) }
      if (e.nombre === 'vertex') verts.push(reg.x, reg.y, reg.z)
      else if (e.nombre === 'face') { const l = reg.vertex_indices || reg.vertex_index; for (let k = 1; k + 1 < l.length; k++) caras.push(l[0], l[k], l[k + 1]) }
    }
  } else throw new Error('PLY: sólo ascii y binary_little_endian.')
  if (!caras.length) throw new Error('El PLY no tiene caras.')
  const tri = new Float32Array(caras.length * 3)
  caras.forEach((v, i) => { tri[i * 3] = verts[v * 3]; tri[i * 3 + 1] = verts[v * 3 + 1]; tri[i * 3 + 2] = verts[v * 3 + 2] })
  return soldar(tri)
}
export function leerMalla(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  return new TextDecoder().decode(u8.subarray(0, 3)) === 'ply' ? leerPLY(u8) : leerSTL(u8)
}
export function geometriaDe({ positions, indices }) {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3)); g.setIndex(new THREE.BufferAttribute(indices, 1))
  return g
}
export const bvhDe = (g) => new MeshBVH(g)

// ───────────────────────── marco canónico ─────────────────────────
function normalSuave(bvh, c, radio) {
  const esf = new THREE.Sphere(c, radio), n = new V3(), t = new V3(), e1 = new V3(), e2 = new V3()
  bvh.shapecast({
    intersectsBounds: (box) => esf.intersectsBox(box),
    intersectsTriangle: (tri) => { t.copy(tri.a).add(tri.b).add(tri.c).divideScalar(3); if (t.distanceTo(c) <= radio) { e1.subVectors(tri.b, tri.a); e2.subVectors(tri.c, tri.a); n.add(e1.cross(e2)) } return false },
  })
  return n
}
function centroide(geo) { const p = geo.attributes.position, c = new V3(), paso = Math.max(1, Math.floor(p.count / 20000)); let k = 0; for (let i = 0; i < p.count; i += paso) { c.x += p.getX(i); c.y += p.getY(i); c.z += p.getZ(i); k++ } return c.divideScalar(k) }
const rayo = new THREE.Ray()
const tiro = (bvh, o, d) => { rayo.origin.copy(o); rayo.direction.copy(d); return bvh.raycastFirst(rayo, THREE.DoubleSide) }
const mediana = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] }

// Perfil polar del muñón: por cada ángulo, la pared hallada desde el eje hacia afuera y seguida hacia arriba y abajo mientras sea continua.
function tablaPolar(bvhA, N = 96, dy = 0.1) {
  const dir = (t) => new V3(Math.cos(t), 0, Math.sin(t)), y0 = -2.0
  let cx = 0, cz = 0
  for (let it = 0; it < 4; it++) {
    const pts = []
    for (let i = 0; i < 36; i++) { const d = dir((i / 36) * TAU), h = tiro(bvhA, new V3(cx, y0, cz), d); if (h && h.distance < 14) pts.push([cx + d.x * h.distance, cz + d.z * h.distance]) }
    if (pts.length < 24) throw new Error('No encuentro el muñón: haz clic sobre la superficie oclusal del diente preparado (a unos 2 mm bajo ella debe haber malla en todo el contorno).')
    cx = pts.reduce((a, p) => a + p[0], 0) / pts.length; cz = pts.reduce((a, p) => a + p[1], 0) / pts.length
  }
  const perfiles = []
  for (let i = 0; i < N; i++) {
    const t = (i / N) * TAU, d = dir(t), h0 = tiro(bvhA, new V3(cx, y0, cz), d)
    if (!h0) { perfiles.push(null); continue }
    const lin = [[h0.distance, y0]]
    for (const sgn of [1, -1]) {
      let rPrev = h0.distance
      for (let k = 1; k <= (sgn > 0 ? 90 : 150); k++) {
        const y = y0 + sgn * k * dy, h = tiro(bvhA, new V3(cx, y, cz), d)
        if (!h || h.distance - rPrev > 0.6) break // sólo un salto hacia afuera corta la pared (borde, encía); hacia adentro es un socavado del muñón
        rPrev = h.distance; sgn > 0 ? lin.push([h.distance, y]) : lin.unshift([h.distance, y])
      }
    }
    perfiles.push(lin)
  }
  // ángulos sin perfil: se copian del vecino más cercano
  for (let i = 0; i < N; i++) if (!perfiles[i]) { for (let k = 1; k < N; k++) { const a = perfiles[(i + k) % N] || perfiles[(i - k + N) % N]; if (a) { perfiles[i] = a.map((p) => [...p]); break } } }
  return { cx, cz, perfiles }
}

function mono(p) { let y = -1e9; return p.map(([r, yy]) => [r, (y = Math.max(yy, y + 1e-3))]) }

// Margen por ángulo: la arista convexa más baja del perfil (como en la demo); si no hay arista, el extremo inferior con poca confianza.
function detectarMargen(perfiles, yTop, w = 4) {
  const N = perfiles.length, res = []
  for (let i = 0; i < N; i++) {
    const p = perfiles[i]; let mejor = null
    for (let k = 3; k < p.length - w - 1; k++) {
      if (p[k][1] > yTop - 1.5) break
      if (k - w < 0) continue
      const v1 = [p[k][0] - p[k - w][0], p[k][1] - p[k - w][1]], v2 = [p[k + w][0] - p[k][0], p[k + w][1] - p[k][1]]
      const ang = Math.atan2(v1[0] * v2[1] - v1[1] * v2[0], v1[0] * v2[0] + v1[1] * v2[1])
      if (ang > 0.35) { let pk = k, pa = ang; for (let q = k + 1; q < Math.min(k + 7, p.length - w - 1); q++) { const a1 = [p[q][0] - p[q - w][0], p[q][1] - p[q - w][1]], a2 = [p[q + w][0] - p[q][0], p[q + w][1] - p[q][1]], aa = Math.atan2(a1[0] * a2[1] - a1[1] * a2[0], a1[0] * a2[0] + a1[1] * a2[1]); if (aa > pa) { pa = aa; pk = q } } mejor = { k: pk, ang: pa }; break }
    }
    res.push(mejor ? { r: p[mejor.k][0], y: p[mejor.k][1], ang: mejor.ang, esquina: true } : { r: p[0][0], y: p[0][1], ang: 0, esquina: false })
  }
  // mediana circular de la altura: un ángulo que se aleja más de 0.6 mm se trae a la mediana y pierde confianza
  const ys = res.map((q) => q.y)
  res.forEach((q, i) => { const v = []; for (let d = -3; d <= 3; d++) v.push(ys[(i + d + N) % N]); const m = mediana(v); if (Math.abs(q.y - m) > 0.6) { q.y = m; q.ang *= 0.5; q.esquina = false; q.corregido = true } })
  return res
}

// El «arriba» inicial sale de la normal de la zona clicada, que en una tapa inclinada o curva no es el eje del muñón.
// Se afina con los centros de dos cortes horizontales del muñón: la recta que los une es su eje.
function baseDe(up) { const t = Math.abs(up.x) < 0.9 ? new V3(1, 0, 0) : new V3(0, 1, 0), ex = new V3().crossVectors(up, t).normalize(); return [ex, new V3().crossVectors(up, ex).normalize()] }
function refinarEje(bvh, seed, up0, iter = 4) {
  let up = up0.clone()
  for (let it = 0; it < iter; it++) {
    const [ex, ez] = baseDe(up)
    const centro = (h) => {
      let c = seed.clone().addScaledVector(up, -h)
      for (let k = 0; k < 4; k++) {
        const pts = []
        for (let i = 0; i < 24; i++) { const a = (i / 24) * TAU, d = ex.clone().multiplyScalar(Math.cos(a)).addScaledVector(ez, Math.sin(a)), hit = tiro(bvh, c, d); if (hit && hit.distance < 14) pts.push(c.clone().addScaledVector(d, hit.distance)) }
        if (pts.length < 18) return null
        c = pts.reduce((s, p) => s.add(p), new V3()).divideScalar(pts.length)
      }
      return c
    }
    const alto = centro(2.0); if (!alto) break
    let bajo = null; for (const h of [7, 6, 5, 4]) { bajo = centro(h); if (bajo && alto.distanceTo(bajo) > 1.5) break; bajo = null }
    if (!bajo) break
    const nu = alto.clone().sub(bajo).normalize(); if (nu.dot(up) < 0) nu.negate()
    if (Math.acos(clamp(nu.dot(up0), -1, 1)) > 0.6) break // más de ~35° del primer cálculo: no es de fiar
    up = nu
  }
  return up
}

export function marcoDesdeSemilla(geoRaw, bvhRaw, semilla, { arriba = null, invertirArriba = false, inclinar = [0, 0] } = {}) {
  const seed = new V3(...semilla), c = centroide(geoRaw)
  let up = arriba ? new V3(...arriba).normalize() : normalSuave(bvhRaw, seed, 2.5).normalize()
  if (!arriba && up.dot(seed.clone().sub(c)) < 0) up.negate() // normales hacia adentro: el «arriba» mira del cuerpo hacia el clic
  if (invertirArriba) up.negate()
  if (!arriba) up = refinarEje(bvhRaw, seed, up)
  let z = seed.clone().sub(c); z.addScaledVector(up, -z.dot(up))
  if (z.length() < 1) { const t = Math.abs(up.x) < 0.9 ? new V3(1, 0, 0) : new V3(0, 1, 0); z = t.sub(up.clone().multiplyScalar(t.dot(up))) }
  z.normalize()
  if (inclinar[0] || inclinar[1]) { // el humano inclina el eje (grados): [hacia vestibular, hacia +x]
    const x0 = new V3().crossVectors(up, z).normalize()
    up.addScaledVector(z, Math.tan((inclinar[0] * Math.PI) / 180)).addScaledVector(x0, Math.tan((inclinar[1] * Math.PI) / 180)).normalize()
    z.addScaledVector(up, -z.dot(up)).normalize()
  }
  const x = new V3().crossVectors(up, z).normalize()
  const A = new THREE.Matrix4().makeBasis(x, up, z).transpose().multiply(new THREE.Matrix4().makeTranslation(-seed.x, -seed.y, -seed.z))
  const geoA = geoRaw.clone().applyMatrix4(A), bvhA = new MeshBVH(geoA)
  const { cx, cz, perfiles } = tablaPolar(bvhA)
  const tops = perfiles.map((p) => p.at(-1)[1]), yTopA = tops.reduce((a, b) => a + b, 0) / tops.length
  const ty = 6 - yTopA
  const pf = perfiles.map((p) => mono(p.map(([r, y]) => [r, y + ty]))).map((p) => [...p, [0, p.at(-1)[1]]])
  const yTop = 6
  const marg = detectarMargen(pf, yTop)
  const M = new THREE.Matrix4().makeTranslation(-cx, ty, -cz).multiply(A)
  const R0 = mediana(pf.map((p) => p[Math.floor(p.length / 2)][0]))
  return { M, meta: { M: M.toArray(), up: up.toArray(), seed: semilla, yTop, R0, perfiles: pf.map((p) => p.map(([r, y]) => [+r.toFixed(3), +y.toFixed(3)])), margen: marg.map((q) => ({ r: +q.r.toFixed(3), y: +q.y.toFixed(3), ang: +q.ang.toFixed(3), esquina: q.esquina, corregido: !!q.corregido })) } }
}

// ───────────────────────── escena para el motor (mismo contrato que la demo) ─────────────────────────
function subconjunto(geo, caras) { const p = geo.attributes.position, ix = geo.index.array, pos = new Float32Array(caras.length * 9); caras.forEach((f, i) => { for (let k = 0; k < 3; k++) { const v = ix[f * 3 + k]; pos[i * 9 + k * 3] = p.getX(v); pos[i * 9 + k * 3 + 1] = p.getY(v); pos[i * 9 + k * 3 + 2] = p.getZ(v) } }); const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); return g }
const objetivo = { point: new V3(), distance: 0, faceIndex: 0 }
const a = new V3(), b = new V3(), cc = new V3(), nn = new V3()

export function escenaEscaneo(geoCanon, geoAntCanon, meta, { od = '46', invertirLados = false } = {}) {
  const N = meta.perfiles.length, perfiles = meta.perfiles.map(mono)
  const u = { id: od, clase: 'pilar', cx: 0, cz: 0, a: 1, b: 1, yTop: meta.yTop, apexOff: 0, vec: { m: 'mesial', d: 'distal' }, perfiles, perfilFn: (t) => perfiles[Math.round((((t % TAU) + TAU) % TAU) / TAU * N) % N] }
  const bvh = new MeshBVH(geoCanon), p = geoCanon.attributes.position, ix = geoCanon.index.array
  const rhoEn = (t, y) => { const pf = u.perfilFn(t); if (y <= pf[0][1]) return pf[0][0]; for (let k = 1; k < pf.length; k++) if (y <= pf[k][1]) { const [r0, y0] = pf[k - 1], [r1, y1] = pf[k]; return r0 + ((r1 - r0) * (y - y0)) / Math.max(1e-9, y1 - y0) } return 0 }
  const yMarg = mediana(meta.margen.map((q) => q.y))
  const rmax = perfiles.map((pf) => Math.max(...pf.filter((q) => q[1] >= yMarg - 0.5).map((q) => q[0]))) // radio máximo del muñón por ángulo (la tapa oclusal queda dentro)
  const rmaxEn = (t) => rmax[Math.round((((t % TAU) + TAU) % TAU) / TAU * N) % N]
  const mes = [], dis = []
  const F = ix.length / 3
  for (let f = 0; f < F; f++) {
    a.fromBufferAttribute(p, ix[f * 3]); b.fromBufferAttribute(p, ix[f * 3 + 1]); cc.fromBufferAttribute(p, ix[f * 3 + 2])
    const x = (a.x + b.x + cc.x) / 3, y = (a.y + b.y + cc.y) / 3, z = (a.z + b.z + cc.z) / 3, r = Math.hypot(x, z), t = Math.atan2(z, x)
    if (r <= rmaxEn(t) + 0.4 && y <= meta.yTop + 0.3) continue // el muñón mismo no es obstáculo
    if (y > yMarg + 1.6) (x < 0 ? mes : dis).push(f) // vecinos: por encima de la encía (la encía no cuenta para los contactos)
  }
  // Orientación de las normales: la pared de cada vecino que mira al muñón tiene su normal exterior hacia el muñón.
  const signoLado = (caras, haciaMunon) => {
    let s = 0
    for (const f of caras) {
      a.fromBufferAttribute(p, ix[f * 3]); b.fromBufferAttribute(p, ix[f * 3 + 1]); cc.fromBufferAttribute(p, ix[f * 3 + 2])
      const cx = (a.x + b.x + cc.x) / 3
      if (Math.abs(cx) > meta.R0 + 4) continue
      nn.subVectors(b, a).cross(cc.clone().sub(a)); s += nn.x * haciaMunon
    }
    return s < 0 ? -1 : 1
  }
  const signo = signoLado(mes, 1)
  const lado = (caras, id, cx, haciaMunon) => {
    if (!caras.length) return { id, cx, cz: 0, gapFn: () => 1e9 }
    const sg = signoLado(caras, haciaMunon), g = subconjunto(geoCanon, caras), bv = new MeshBVH(g), pos = g.attributes.position, ig = g.index.array // el BVH reordena: faceIndex es posición en el índice reordenado
    return { id, cx, cz: 0, gapFn: (q) => { const h = bv.closestPointToPoint(q, objetivo); if (!h) return 1e9; const f = h.faceIndex; a.fromBufferAttribute(pos, ig[f * 3]); b.fromBufferAttribute(pos, ig[f * 3 + 1]); cc.fromBufferAttribute(pos, ig[f * 3 + 2]); nn.subVectors(b, a).cross(cc.clone().sub(a)).normalize().multiplyScalar(sg); return nn.dot(q.clone().sub(h.point)) >= 0 ? h.distance : -h.distance }, caras: caras.length }
  }
  const pM = lado(invertirLados ? dis : mes, 'mesial', -1e4, invertirLados ? -1 : 1), pD = lado(invertirLados ? mes : dis, 'distal', 1e4, invertirLados ? 1 : -1)
  const antBvh = geoAntCanon ? new MeshBVH(geoAntCanon) : null, arriba = new V3(0, 1, 0)
  const L = {
    tipo: 'escaneo', yA: 0, unidades: [u], naturales: [pM, pD], geoCanon, geoAntCanon,
    escaneo: {
      meta, bvh, antBvh, signo, deCanonicoARaw: new THREE.Matrix4().fromArray(meta.M).invert(),
      conAntagonista: !!antBvh, carasVecinos: { mesial: pM.caras || 0, distal: pD.caras || 0 },
      holgura: (q) => { if (!antBvh) return 1e9; const h = tiro(antBvh, q, arriba); return h ? h.distance : 1e9 },
      bajoEncia: (q) => { const r = Math.hypot(q.x, q.z) || 1, o = new V3(q.x * (1 + 0.5 / r), q.y + 8, q.z * (1 + 0.5 / r)), h = tiro(bvh, o, new V3(0, -1, 0)); return h ? q.y < o.y - h.distance - 0.05 : false },
      enMunon: (q) => { const t = Math.atan2(q.z, q.x); return Math.hypot(q.x, q.z) <= rmaxEn(t) + 0.3 && q.y <= meta.yTop + 0.3 && q.y >= yMarg - 0.5 },
    },
  }
  return L
}

// Marco canónico de una malla ya cargada (para el antagonista: se mueve con la misma matriz)
export function aCanonica(geoRaw, M) { return geoRaw.clone().applyMatrix4(M) }
export function propuestaDeMargen(meta, n = 12) {
  const N = meta.margen.length, paso = Math.round(N / n), out = []
  for (let i = 0; i < N; i += paso) {
    const q = meta.margen[i], t = (i / N) * TAU, vec = [-3, -2, -1, 0, 1, 2, 3].map((d) => meta.margen[(i + d + N) % N]), minAng = Math.min(...vec.map((e) => e.ang))
    out.push({ p: [q.r * Math.cos(t), q.y, q.r * Math.sin(t)], ang: q.ang, esquina: q.esquina, corregido: q.corregido, minAng })
  }
  return out
}
