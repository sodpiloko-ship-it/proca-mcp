// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// PROCA Corona — geometría del MVP (corona o fijo de hasta 3 unidades).
// Todo es SINTÉTICO y procedural (sin pacientes): modelo de estudio con muñones y vecinos analíticos.
// Convención: mm · x = mesiodistal (negativo = mesial) · y = oclusal · z = vestibular (+) / lingual (−).
import * as THREE from './vendor/three.module.min.js' // misma URL que el importmap del navegador: una sola instancia; en Node resuelve igual

const { Vector3: V3 } = THREE
export { V3 }
const TAU = Math.PI * 2
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x))
export const lerp = (a, b, t) => a + (b - a) * t
export const smooth = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t) }
export const reEff = (a, b, t) => Math.hypot(a * Math.cos(t), b * Math.sin(t))
export const paramAngle = (a, b, dx, dz) => Math.atan2(dz / b, dx / a)

export const MATERIAL = { nombre: 'Zirconia monolítica', paredMinMm: 0.5, cementoMm: 0.08, oclusalMinMm: 0.6, conectorMinMm2: 9 }

// ───────────────────────── diseño de la escena ─────────────────────────
export function crearEscena(tipo = 'corona') {
  const nat = (id, cx, a, b, h, phase = 0) => ({ id, cx, cz: 0, a, b, h, phase, natural: true })
  if (tipo === 'puente3') {
    return {
      tipo,
      naturales: [nat('44', -18.4, 3.2, 3.7, 6.2, 0.4), nat('48', 20.9, 3.9, 4.0, 6.0, 1.1)],
      unidades: [
        { id: '45', clase: 'pilar', cx: -10.3, cz: 0, a: 3.3, b: 3.9, yTop: 5.0, vec: { m: '44', d: null } },
        { id: '46', clase: 'póntico', cx: 0.3, cz: 0, a: 5.2, b: 4.3, yTop: 5.0, plano: 6.9, vec: {} },
        { id: '47', clase: 'pilar', cx: 10.9, cz: 0, a: 4.2, b: 4.3, yTop: 5.2, vec: { m: null, d: '48' } },
      ],
      yA: 9.7,
    }
  }
  return {
    tipo: 'corona',
    naturales: [nat('44', -17.6, 3.2, 3.7, 6.2, 0.4), nat('45', -9.5, 3.5, 4.1, 6.6, 0.9), nat('47', 10.45, 4.4, 4.4, 6.4, 0.2), nat('48', 20.0, 4.0, 4.1, 6.0, 1.1)],
    unidades: [{ id: '46', clase: 'pilar', cx: 0, cz: 0, a: 4.3, b: 4.5, yTop: 5.2, vec: { m: '45', d: '47' } }],
    yA: 9.7,
  }
}
export const unidadesConMargen = (L) => L.unidades.filter((u) => u.clase === 'pilar')
export const diente = (L, id) => L.naturales.find((t) => t.id === id)

// ───────────────────────── perfiles de revolución ─────────────────────────
function gumC(t) { return 0.9 + 1.1 * Math.cos(t) ** 2 }
// margen real del muñón (sólo la demo lo conoce): escalonado con la encía y subgingival hacia lingual
export function ymVerdadero(t) { return gumC(t) - 0.12 - 0.5 * Math.max(0, -Math.sin(t)) ** 3 }

export function perfilMunon(u, t) {
  const re = reEff(u.a, u.b, t), ym = ymVerdadero(t), D = (d) => Math.max(0.02, 1 + d / re)
  const yw = u.yTop - 1.0, yc = ym + 0.45, dTop = -0.105 * (yw - yc)
  return [[D(0.45), -1.8], [D(0.45), ym], [D(0), yc], [D(dTop), yw], [D(dTop - 0.5), u.yTop - 0.45], [D(dTop - 1.1), u.yTop - 0.12], [0.4, u.yTop + 0.18], [0.16, u.yTop + 0.5], [0, u.yTop + 0.62]]
}
function perfilDiente(d, t) {
  const h = d.h, cu = 0.35 * Math.cos(2 * t + d.phase)
  return [[1, -1.8], [1, 0.3], [1.08, 2.8], [1, h - 2], [0.88, h - 0.7], [0.72, h - 0.05 + cu * 0.4], [0.46, h - 0.55 + cu], [0.22, h - 0.2], [0, h + 0.15]]
}
const mono = (p) => { let y = -1e9; return p.map(([r, yy]) => [r, (y = Math.max(yy, y + 1e-3))]) }
export function rhoEn(prof, y) {
  if (y <= prof[0][1]) return prof[0][0]
  for (let k = 1; k < prof.length; k++) if (y <= prof[k][1]) { const [r0, y0] = prof[k - 1], [r1, y1] = prof[k]; return lerp(r0, r1, (y - y0) / Math.max(1e-9, y1 - y0)) }
  return 0
}
const cachePerfil = new Map()
function perfilCache(s, fn) {
  const key = s.id + (s.clase || 'n'), base = cachePerfil.get(key) || cachePerfil.set(key, new Array(360)).get(key)
  return (t) => { const k = Math.round(((t % TAU) + TAU) % TAU / TAU * 360) % 360; return base[k] || (base[k] = mono(fn(s, (k / 360) * TAU))) }
}
const perfilDienteQ = (d) => perfilCache(d, perfilDiente)
const perfilMunonQ = (u) => (u.perfilFn ? (t) => u.perfilFn(t) : perfilCache(u, perfilMunon)) // escaneo: el muñón trae su propio perfil medido

// ───────────────────────── malla en cuadrícula ─────────────────────────
function malla(anillos, { poloA = false, poloB = false, cerrada = false } = {}) {
  const R = anillos.length, N = anillos[1].length, pos = [], vid = []
  anillos.forEach((ring, r) => {
    if ((r === 0 && poloA) || (r === R - 1 && poloB)) { const id = pos.length / 3; pos.push(ring[0].x, ring[0].y, ring[0].z); vid.push(new Array(N).fill(id)) }
    else vid.push(ring.map((p) => { const id = pos.length / 3; pos.push(p.x, p.y, p.z); return id }))
  })
  const idx = []
  for (let r = 0; r < R - 1; r++) for (let i = 0; i < N; i++) {
    const i1 = (i + 1) % N, a = vid[r][i], b = vid[r][i1], c = vid[r + 1][i1], d = vid[r + 1][i]
    if (a !== b && b !== c && a !== c) idx.push(a, b, c)
    if (a !== c && c !== d && a !== d) idx.push(a, c, d)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  if (cerrada) orientar(g)
  g.computeVertexNormals()
  g.userData.vid = vid
  return g
}
export function volumenFirmado(g) {
  const p = g.attributes.position, ix = g.index.array
  let v = 0
  for (let k = 0; k < ix.length; k += 3) {
    const ax = p.getX(ix[k]), ay = p.getY(ix[k]), az = p.getZ(ix[k]), bx = p.getX(ix[k + 1]), by = p.getY(ix[k + 1]), bz = p.getZ(ix[k + 1]), cx = p.getX(ix[k + 2]), cy = p.getY(ix[k + 2]), cz = p.getZ(ix[k + 2])
    v += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6
  }
  return v
}
function orientar(g) {
  if (volumenFirmado(g) >= 0) return
  const ix = g.index.array
  for (let k = 0; k < ix.length; k += 3) { const t = ix[k + 1]; ix[k + 1] = ix[k + 2]; ix[k + 2] = t }
  g.index.needsUpdate = true
}
const punto = (s, t, rho, y) => new V3(s.cx + s.a * rho * Math.cos(t), y, s.cz + s.b * rho * Math.sin(t))

function geometriaRevolucion(s, perfilFn, N = 72) {
  const rings = []
  const perf = Array.from({ length: N }, (_, i) => perfilFn(s, (i / N) * TAU))
  const P = perf[0].length
  for (let r = 0; r < P; r++) rings.push(perf.map((pf, i) => punto(s, (i / N) * TAU, pf[r][0], pf[r][1])))
  const geo = malla(rings, { poloB: true })
  // las normales deben mirar hacia afuera del eje: si no, se invierte el orden de los triángulos
  const p = geo.attributes.position, n = geo.attributes.normal, vi = geo.userData.vid[Math.min(3, rings.length - 2)][0]
  if ((p.getX(vi) - s.cx) * n.getX(vi) + (p.getZ(vi) - s.cz) * n.getZ(vi) < 0) {
    const ix = geo.index.array
    for (let k = 0; k < ix.length; k += 3) { const t = ix[k + 1]; ix[k + 1] = ix[k + 2]; ix[k + 2] = t }
    geo.index.needsUpdate = true; geo.computeVertexNormals()
  }
  return geo
}
export const geometriaMunon = (u) => geometriaRevolucion(u, perfilMunon)
export const geometriaDiente = (d) => geometriaRevolucion(d, perfilDiente)

// ───────────────────────── encía, antagonista, encía por campo ─────────────────────────
export function alturaEncia(L, x, z) {
  let h = 0
  const sol = [...L.naturales, ...L.unidades.filter((u) => u.clase === 'pilar')]
  for (const s of sol) {
    const dx = x - s.cx, dz = z - s.cz, t = paramAngle(s.a, s.b, dx, dz), rho = Math.hypot(dx / s.a, dz / s.b), d = Math.max(0, (rho - 1) * reEff(s.a, s.b, t))
    h = Math.max(h, gumC(t) * Math.exp(-((d / 0.9) ** 2)))
  }
  for (const u of L.unidades.filter((q) => q.clase === 'póntico')) {
    const f = clamp((u.a + 1.2 - Math.abs(x - u.cx)) / 1.6, 0, 1)
    h = Math.max(h, 0.85 * smooth(f) * Math.exp(-((z / 5.2) ** 2)))
  }
  return h
}
// holgura hacia arriba hasta el antagonista (demo: campo analítico; escaneo: rayo contra su malla; 1e9 = no hay antagonista)
export function holguraOcl(L, p) { return L.escaneo ? L.escaneo.holgura(p) : alturaAntagonista(L, p.x, p.z) - p.y }
export function geometriaEncia(L) {
  const xs = L.tipo === 'puente3' ? 31 : 28, zs = 12, n = 0.5, nx = Math.round((2 * xs) / n) + 1, nz = Math.round((2 * zs) / n) + 1
  const pos = [], idx = []
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const x = -xs + i * n, z = -zs + j * n; pos.push(x, alturaEncia(L, x, z), z) }
  for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) { const a = j * nx + i, b = a + 1, c = a + nx + 1, d = a + nx; idx.push(a, d, b, b, d, c) }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals()
  return g
}
export function alturaAntagonista(L, x, z) {
  const c = Math.max(0, Math.cos((TAU * (x - 0.3)) / 10.4)) ** 2, c2 = Math.max(0, Math.cos((TAU * (z - 0.8)) / 9)) ** 2
  return L.yA - 0.9 * c * (1 - (z / 6.8) ** 2) - 0.25 * c2
}
export function geometriaAntagonista(L) {
  const xs = L.tipo === 'puente3' ? 25 : 15, zs = 6.4, n = 0.45, nx = Math.round((2 * xs) / n) + 1, nz = Math.round((2 * zs) / n) + 1
  const pos = [], idx = []
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const x = -xs + i * n, z = -zs + j * n; pos.push(x, alturaAntagonista(L, x, z), z) }
  for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) { const a = j * nx + i, b = a + 1, c = a + nx + 1, d = a + nx; idx.push(a, d, b, b, d, c) }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals()
  return g
}

// ───────────────────────── margen: spline + esferas ─────────────────────────
export function snapMunon(u, p) {
  const dx = p.x - u.cx, dz = p.z - u.cz, t = paramAngle(u.a, u.b, dx, dz), re = reEff(u.a, u.b, t)
  const pf = mono(u.perfilFn ? u.perfilFn(t) : perfilMunon(u, t)), r = Math.hypot(dx, dz)
  let best = null, bd = Infinity
  for (let k = 1; k < pf.length; k++) {
    const ax = pf[k - 1][0] * re, ay = pf[k - 1][1], bx = pf[k][0] * re, by = pf[k][1]
    const vx = bx - ax, vy = by - ay, w = clamp(((r - ax) * vx + (p.y - ay) * vy) / (vx * vx + vy * vy || 1), 0, 1)
    const qx = ax + w * vx, qy = ay + w * vy, d = Math.hypot(r - qx, p.y - qy)
    if (d < bd) { bd = d; best = [qx, qy] }
  }
  const rho = best[0] / re
  return punto(u, t, rho, best[1])
}

function remuestrear(pts, n) {
  const L = [0]
  for (let i = 1; i <= pts.length; i++) L.push(L[i - 1] + pts[i % pts.length].distanceTo(pts[i - 1]))
  const tot = L[pts.length], out = []
  let k = 0
  for (let i = 0; i < n; i++) {
    const s = (i / n) * tot
    while (L[k + 1] < s) k++
    const f = (s - L[k]) / Math.max(1e-9, L[k + 1] - L[k])
    out.push(pts[k % pts.length].clone().lerp(pts[(k + 1) % pts.length], f))
  }
  return { puntos: out, perimetro: tot }
}

// controles: [{p:[x,y,z], modo:'pegada'|'volando', sup:'muñón'|'encía'|'vecino'}]
export function calcularMargen(L, u, controles, { N = 240, sigma = 1.3 } = {}) {
  if (controles.length < 3) return null
  const pts = controles.map((c) => new V3(...c.p))
  const curve = new THREE.CatmullRomCurve3(pts, true, 'centripetal')
  const raw = curve.getSpacedPoints(N).slice(0, N)
  let per = 0
  for (let i = 0; i < N; i++) per += raw[i].distanceTo(raw[(i + 1) % N])
  const arc = (k) => (k / N) * per
  const idxCtl = pts.map((p) => { let b = 0, bd = 1e9; raw.forEach((q, k) => { const d = q.distanceToSquared(p); if (d < bd) { bd = d; b = k } }); return b })
  const w = new Float32Array(N)
  const finalPts = raw.map((q, k) => {
    let ww = 0
    controles.forEach((c, i) => { if (c.modo !== 'volando') return; let d = Math.abs(arc(k) - arc(idxCtl[i])); d = Math.min(d, per - d); ww += Math.exp(-((d / sigma) ** 2)) })
    ww = Math.min(1, ww); w[k] = ww
    const s = snapMunon(u, q)
    return s.clone().lerp(q, ww)
  })
  let vuelo = 0, sub = 0
  finalPts.forEach((q) => {
    vuelo = Math.max(vuelo, q.distanceTo(snapMunon(u, q)))
    if (L.escaneo ? L.escaneo.bajoEncia(q) : q.y < alturaEncia(L, q.x, q.z) - 0.05) sub++
  })
  return { raw, final: finalPts, pesos: w, perimetroMm: per, vueloMaxMm: vuelo, subgingivalPct: (100 * sub) / N, idxCtl }
}

export function anilloMargen(final, n = 96, u = null) {
  const r = remuestrear(final, n).puntos
  // sentido de θ creciente (x→z) para que el anillo tenga área firmada positiva
  let a = 0
  for (let i = 0; i < n; i++) { const p = r[i], q = r[(i + 1) % n]; a += p.x * q.z - q.x * p.z }
  if (a < 0) r.reverse()
  if (u) { // arranca en θ=0 (mesiodistal) para que los anillos de distintos cálculos coincidan
    let b = 0, bt = 1e9
    r.forEach((p, i) => { const t = Math.abs(((Math.atan2((p.z - u.cz) / u.b, (p.x - u.cx) / u.a) + Math.PI) % TAU) - Math.PI); if (t < bt) { bt = t; b = i } })
    return [...r.slice(b), ...r.slice(0, b)]
  }
  return r
}

export function margenVerdadero(u, n = 96) { return Array.from({ length: n }, (_, i) => { const t = (i / n) * TAU, pf = perfilMunon(u, t); return punto(u, t, pf[1][0], pf[1][1]) }) }

// Propuesta geométrica: lanza rayos horizontales sobre la malla del muñón y toma la arista convexa más baja.
export function sugerirMargen(meshMunon, u, nAng = 36, cada = 3) {
  const rc = new THREE.Raycaster(), out = [], ys = []
  for (let y = -0.6; y <= 3.8; y += 0.08) ys.push(y)
  meshMunon.updateMatrixWorld(true)
  for (let i = 0; i < nAng; i++) {
    const t = (i / nAng) * TAU, dir = new V3(u.a * Math.cos(t), 0, u.b * Math.sin(t)).normalize(), R = Math.hypot(u.a, u.b) + 5
    const prof = ys.map((y) => {
      rc.set(new V3(u.cx + dir.x * R, y, u.cz + dir.z * R), dir.clone().negate()); rc.far = R + 1
      const h = rc.intersectObject(meshMunon, false)[0]
      return h ? R - h.distance : NaN
    })
    let best = -1, ba = 0.3, bestAng = 0
    for (let k = 4; k < prof.length - 4; k++) {
      const v1 = [prof[k] - prof[k - 4], ys[k] - ys[k - 4]], v2 = [prof[k + 4] - prof[k], ys[k + 4] - ys[k]]
      if ([...v1, ...v2].some(Number.isNaN)) continue
      const ang = Math.atan2(v1[0] * v2[1] - v1[1] * v2[0], v1[0] * v2[0] + v1[1] * v2[1])
      if (ang > ba) { // la primera arista convexa desde abajo es el margen; se afina en su pico
        let pk = k, pa = ang
        for (let q = k + 1; q < Math.min(k + 7, prof.length - 4); q++) {
          const w1 = [prof[q] - prof[q - 4], ys[q] - ys[q - 4]], w2 = [prof[q + 4] - prof[q], ys[q + 4] - ys[q]]
          const a2 = Math.atan2(w1[0] * w2[1] - w1[1] * w2[0], w1[0] * w2[0] + w1[1] * w2[1])
          if (a2 > pa) { pa = a2; pk = q }
        }
        best = pk; bestAng = pa; break
      }
    }
    if (best >= 0) { const v = new V3(u.cx + dir.x * prof[best], ys[best], u.cz + dir.z * prof[best]); v.ang = bestAng; out.push(v) }
  }
  return out.filter((_, i) => i % cada === 0)
}

// ───────────────────────── corona / póntico ─────────────────────────
export function gapDiente(d, p) {
  if (d.gapFn) return d.gapFn(p) // escaneo: distancia con signo a la malla del vecino
  const f = d._f || (d._f = perfilDienteQ(d))
  const dx = p.x - d.cx, dz = p.z - d.cz, t = paramAngle(d.a, d.b, dx, dz)
  return Math.hypot(dx, dz) - reEff(d.a, d.b, t) * rhoEn(f(t), p.y)
}
function rhoMunonEn(u, t, y) { const f = u._f || (u._f = perfilMunonQ(u)); return rhoEn(f(t), y) }

export function anilloPontico(L, u) {
  const n = 96
  return Array.from({ length: n }, (_, i) => { const t = (i / n) * TAU; return new V3(u.cx + (u.a + 0.2) * Math.cos(t), 0.75 + 0.15 * Math.cos(2 * t), u.cz + u.b * Math.sin(t)) })
}

// Anatomía oclusal de molar: cuatro cúspides de altura distinta cerca de la orilla, fosa central, surco mesiodistal y surco vestibulolingual.
// rho 0 = centro de la tabla, 1 = su orilla; ang en el plano xz. Devuelve mm sobre el plano oclusal.
const CUSPIDES = [[0.72, 0.95], [2.42, 1.05], [-0.78, 0.82], [-2.36, 0.9]]
function altoOclusal(rho, ang) {
  const x = rho * Math.cos(ang), z = rho * Math.sin(ang)
  let y = 0.3
  for (const [a, h] of CUSPIDES) y += h * Math.exp(-(((x - 0.74 * Math.cos(a)) ** 2 + (z - 0.74 * Math.sin(a)) ** 2) / 0.115))
  const dentro = 1 - 0.55 * rho * rho
  y -= 0.2 * Math.exp(-((z / 0.075) ** 2)) * dentro + 0.16 * Math.exp(-(((x - 0.06) / 0.08) ** 2)) * rho
  return y
}
// contorno de la pared: ligeramente cuadrado y con el surco vestibular y lingual que baja desde la oclusal
function contorno(ang, u) {
  const g = (c, s) => Math.exp(-((Math.atan2(Math.sin(ang - c), Math.cos(ang - c)) / s) ** 2))
  return 1 + smooth(u / 0.6) * (-0.022 * Math.cos(4 * ang) - 0.05 * g(Math.PI / 2, 0.2) - 0.04 * g(-Math.PI / 2, 0.2))
}

export function construirCorona(L, u, ringIn, pos = {}, opt = {}) {
  const NR = ringIn.length, Jw = 14, Jc = 8, Jo = Jw + Jc, pont = u.clase === 'póntico', Ji = pont ? 3 : 14
  const cemento = opt.cemento ?? MATERIAL.cementoMm, flare = opt.flare ?? (pont ? 0.05 : 0.23)
  const ring = ringIn
  const cen = new V3(); ring.forEach((p) => cen.add(p)); cen.divideScalar(NR)
  const planeY = pont ? u.plano : u.yTop + 1.25
  const P = { dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, roll: 0, ...pos }
  const pivot = new V3(cen.x, planeY, cen.z)
  const rot = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler((P.roll * Math.PI) / 180, (P.yaw * Math.PI) / 180, (P.pitch * Math.PI) / 180, 'YXZ'))
  const M = new THREE.Matrix4().makeTranslation(P.dx, P.dy, P.dz).multiply(new THREE.Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z)).multiply(rot).multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z))
  const outer = []
  for (let j = 0; j <= Jo; j++) {
    const row = [], wj = j <= Jw ? smooth(j / (Jw * 0.6)) : 1
    for (let i = 0; i < NR; i++) {
      const m = ring[i], dx = m.x - cen.x, dz = m.z - cen.z, ang = Math.atan2(dz, dx)
      let p
      if (j <= Jw) {
        const uu = j / Jw, e = 0.55 * uu + 0.45 * uu * uu * (3 - 2 * uu), fl = 1 + flare * Math.sin(Math.PI * Math.min(1, uu) ** 0.6) - 0.3 * uu ** 3
        const ct = contorno(ang, uu)
        p = new V3(cen.x + dx * fl * ct, lerp(m.y, planeY + altoOclusal(1, ang), e), cen.z + dz * fl * ct)
      } else {
        const rho = 1 - (j - Jw) / Jc, k = 0.7
        const cap = altoOclusal(rho, ang), ct = contorno(ang, 1)
        p = new V3(cen.x + dx * k * rho * ct, planeY + cap, cen.z + dz * k * rho * ct)
      }
      row.push(p.clone().lerp(p.clone().applyMatrix4(M), wj))
    }
    outer.push(row)
  }
  const vecinos = [u.vec?.m && diente(L, u.vec.m), u.vec?.d && diente(L, u.vec.d)].filter(Boolean)
  const informe = { ajustes: { proximal: 0, contacto: 0, oclusal: 0, grosor: 0 } }
  if (opt.empuje) { // refuerzo de pared pedido por la pasada anterior: empuja hacia afuera desde el eje de la corona
    for (const [k, mm] of opt.empuje) {
      const [j, i] = k.split('_').map(Number), p = outer[j][i], dx = p.x - cen.x, dz = p.z - cen.z, hh = Math.hypot(dx, dz) || 1
      p.x += (dx / hh) * mm; p.z += (dz / hh) * mm; informe.ajustes.grosor++
    }
  }
  // correcciones automáticas (las que el LLM pide con «corregir»): recortar interferencias, cerrar contacto abierto, bajar oclusal
  if (opt.corregir && !pont) {
    const pasar = () => {
      for (let j = 1; j <= Jo; j++) for (let i = 0; i < NR; i++) {
        const p = outer[j][i]
        for (const d of vecinos) {
          const g = gapDiente(d, p)
          if (g < 0.03) { const dx = p.x - d.cx, dz = p.z - d.cz, h = Math.hypot(dx, dz) || 1; p.x += (dx / h) * (0.03 - g); p.z += (dz / h) * (0.03 - g); informe.ajustes.proximal++ }
        }
        const hol = holguraOcl(L, p)
        if (hol < MATERIAL.oclusalMinMm) { p.y -= MATERIAL.oclusalMinMm - hol; informe.ajustes.oclusal++ }
      }
    }
    pasar()
    for (const d of vecinos) {
      let gm = 1e9, pm = null
      for (let j = 3; j <= Jw; j++) for (let i = 0; i < NR; i++) { const g = gapDiente(d, outer[j][i]); if (g < gm) { gm = g; pm = outer[j][i].clone() } }
      if (pm && gm > 0.06) {
        for (let j = 1; j <= Jw; j++) for (let i = 0; i < NR; i++) {
          const p = outer[j][i], f = 1 - smooth(p.distanceTo(pm) / 2.4)
          if (f <= 0) continue
          const dx = p.x - d.cx, dz = p.z - d.cz, h = Math.hypot(dx, dz) || 1, mv = Math.min(1.2, gm - 0.03) * f
          p.x -= (dx / h) * mv; p.z -= (dz / h) * mv; informe.ajustes.contacto++
        }
      }
    }
    pasar()
  }
  // intaglio
  const inner = [outer[0].map((p) => p.clone())]
  const apexY = pont ? 0.75 : u.yTop + (u.apexOff ?? 0.62) + cemento
  let sepMin = 1e9
  for (let ji = 1; ji <= Ji; ji++) {
    const t = ji / Ji, row = []
    for (let i = 0; i < NR; i++) {
      const m = ring[i]
      if (pont) { row.push(m.clone().lerp(new V3(cen.x, 0.2, cen.z), t)); continue }
      const th = paramAngle(u.a, u.b, m.x - u.cx, m.z - u.cz), re = reEff(u.a, u.b, th)
      const y = lerp(m.y, apexY, t ** 1.5), rhoD = rhoMunonEn(u, th, y - cemento * smooth((y - m.y) / 0.8))
      const rm = Math.hypot(m.x - u.cx, m.z - u.cz), dm = clamp(rm - re * rhoMunonEn(u, th, m.y), -1.5, 1.5), b = smooth((y - m.y) / 0.8)
      let rr = re * rhoD + cemento * b + dm * (1 - b)
      if (ji === Ji) rr = 0
      row.push(new V3(u.cx + rr * Math.cos(Math.atan2(u.b * Math.sin(th), u.a * Math.cos(th))), y, u.cz + rr * Math.sin(Math.atan2(u.b * Math.sin(th), u.a * Math.cos(th)))))
      if (ji < Ji) sepMin = Math.min(sepMin, rr - re * rhoMunonEn(u, th, y))
    }
    inner.push(row)
  }
  // malla cerrada: polo exterior → margen → polo interior
  const rings = []
  for (let j = Jo; j >= 0; j--) rings.push(outer[j])
  for (let ji = 1; ji <= Ji; ji++) rings.push(inner[ji])
  const geo = malla(rings, { poloA: true, poloB: true, cerrada: true })
  const vid = geo.userData.vid, nOut = Jo + 1
  // métricas
  let gM = 1e9, gD = 1e9, oc = 1e9, interf = 0
  const col = new Float32Array(geo.attributes.position.count * 3).fill(0.96)
  const pintar = (id, c) => { col[id * 3] = c[0]; col[id * 3 + 1] = c[1]; col[id * 3 + 2] = c[2] }
  const gaps = vecinos.map(() => 1e9), gpos = vecinos.map(() => null)
  let ocPos = null
  for (let j = 0; j <= Jo; j++) for (let i = 0; i < NR; i++) {
    const p = outer[j][i], id = vid[Jo - j][i]
    let rojo = false
    vecinos.forEach((d, k) => { const g = gapDiente(d, p); if (j >= 2 && g < gaps[k]) { gaps[k] = g; gpos[k] = p.clone() } if (g < -0.005) { rojo = true; interf++ } })
    const c = holguraOcl(L, p)
    if (j > Jw - 3 && c < oc) { oc = c; ocPos = p.clone() }
    if (c < MATERIAL.oclusalMinMm - 0.001) rojo = true
    if (rojo) pintar(id, [0.93, 0.25, 0.2])
  }
  vecinos.forEach((d, k) => { if (d.cx < u.cx) gM = gaps[k]; else gD = gaps[k] })
  // espesor de pared: intaglio → exterior (vecindad por índice)
  let pared = 1e9, paredCerca = null
  const delgados = []
  const tri = new THREE.Triangle(), q = new V3()
  const ids = (j, i) => vid[Jo - j][(i + NR) % NR]
  const posA = geo.attributes.position
  const get = (id, t) => t.fromBufferAttribute(posA, id)
  if (!pont) for (let ji = 2; ji < Ji; ji++) for (let i = 0; i < NR; i += 2) {
    const pi = inner[ji][i]
    let best = 1e9
    for (let j = 0; j < Jo; j++) for (let di = -4; di <= 3; di++) {
      const a = ids(j, i + di), b = ids(j, i + di + 1), c = ids(j + 1, i + di + 1), d2 = ids(j + 1, i + di)
      tri.a.fromBufferAttribute(posA, a); tri.b.fromBufferAttribute(posA, b); tri.c.fromBufferAttribute(posA, c); tri.closestPointToPoint(pi, q); best = Math.min(best, q.distanceTo(pi))
      tri.a.fromBufferAttribute(posA, a); tri.b.fromBufferAttribute(posA, c); tri.c.fromBufferAttribute(posA, d2); tri.closestPointToPoint(pi, q); best = Math.min(best, q.distanceTo(pi))
    }
    if (pi.y - ring[i].y < 0.8) continue // zona del margen: se mide aparte (chaflán)
    if (best < pared) { pared = best; paredCerca = pi.clone() }
    if (best < MATERIAL.paredMinMm) delgados.push({ i, j: clamp(Math.round(((pi.y - ring[i].y) / Math.max(0.5, planeY - ring[i].y)) * Jw), 1, Jo - 1), falta: MATERIAL.paredMinMm + 0.04 - best })
  }
  if (opt.corregir && !pont && delgados.length && !opt._segunda) {
    const empuje = new Map()
    for (const d of delgados) for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
      const j = clamp(d.j + dj, 1, Jo - 1), i = (d.i + di + NR) % NR, k = j + '_' + i, mm = d.falta * (1 - Math.abs(dj) / 3) * (1 - Math.abs(di) / 3)
      empuje.set(k, Math.max(empuje.get(k) || 0, mm))
    }
    return construirCorona(L, u, ringIn, pos, { ...opt, empuje, _segunda: true })
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
  const hs = (g) => (g > 1e8 ? null : Math.round(g * 1000) / 1000)
  const metricas = {
    contactoMesialMm: hs(gM), contactoDistalMm: hs(gD), espacioOclusalMm: oc > 1e8 ? null : Math.round(oc * 1000) / 1000, paredMinMm: pont ? null : Math.round(pared * 1000) / 1000,
    separacionMunonMm: pont ? null : Math.round(sepMin * 1000) / 1000, cementoMm: pont ? null : cemento, vertices: geo.attributes.position.count, triangulos: geo.index.count / 3, volumenMm3: Math.round(volumenFirmado(geo) * 10) / 10,
  }
  const avisos = []
  if (metricas.contactoMesialMm !== null && metricas.contactoMesialMm < -0.005) avisos.push({ id: 'interf-m', texto: `Interferencia mesial de ${(-metricas.contactoMesialMm).toFixed(2)} mm con el vecino`, grave: true })
  if (metricas.contactoDistalMm !== null && metricas.contactoDistalMm < -0.005) avisos.push({ id: 'interf-d', texto: `Interferencia distal de ${(-metricas.contactoDistalMm).toFixed(2)} mm con el vecino`, grave: true })
  if (metricas.contactoMesialMm !== null && metricas.contactoMesialMm > 0.1) avisos.push({ id: 'abierto-m', texto: `Contacto mesial abierto (${metricas.contactoMesialMm.toFixed(2)} mm)`, grave: false })
  if (metricas.contactoDistalMm !== null && metricas.contactoDistalMm > 0.1) avisos.push({ id: 'abierto-d', texto: `Contacto distal abierto (${metricas.contactoDistalMm.toFixed(2)} mm)`, grave: false })
  if (metricas.espacioOclusalMm !== null && metricas.espacioOclusalMm < MATERIAL.oclusalMinMm - 0.001) avisos.push({ id: 'oclusal', texto: `Espacio oclusal ${metricas.espacioOclusalMm.toFixed(2)} mm (mínimo ${MATERIAL.oclusalMinMm})`, grave: true })
  if (metricas.paredMinMm !== null && metricas.paredMinMm < MATERIAL.paredMinMm) avisos.push({ id: 'pared', texto: `Pared de ${metricas.paredMinMm.toFixed(2)} mm (mínimo ${MATERIAL.paredMinMm} en ${MATERIAL.nombre})`, grave: true })
  if (metricas.separacionMunonMm !== null && metricas.separacionMunonMm < -(L.escaneo ? 0.12 : 0.02)) avisos.push({ id: 'munon', texto: `El intaglio invade el muñón ${(-metricas.separacionMunonMm).toFixed(2)} mm: no asienta`, grave: true })
  const criticos = []
  vecinos.forEach((d, k) => { const lado = d.cx < u.cx ? 'm' : 'd', ids2 = lado === 'm' ? ['interf-m', 'abierto-m'] : ['interf-d', 'abierto-d']; avisos.forEach((a) => { if (ids2.includes(a.id) && gpos[k]) criticos.push({ id: a.id, p: gpos[k] }) }) })
  if (avisos.some((a) => a.id === 'oclusal') && ocPos) criticos.push({ id: 'oclusal', p: ocPos })
  if (avisos.some((a) => a.id === 'pared') && paredCerca) criticos.push({ id: 'pared', p: paredCerca })
  return { geometria: geo, metricas, avisos, informe, delgados, paredPunto: paredCerca, criticos, anillos: { outer, inner }, centro: cen, planoY: planeY, vecinos: vecinos.map((d) => d.id) }
}

// ───────────────────────── STL ─────────────────────────
export function stlBinario(geometrias, titulo = 'PROCA corona') {
  let n = 0
  geometrias.forEach((g) => { n += g.index.count / 3 })
  const buf = new ArrayBuffer(84 + n * 50), dv = new DataView(buf)
  new TextEncoder().encodeInto(titulo.slice(0, 79), new Uint8Array(buf, 0, 80))
  dv.setUint32(80, n, true)
  let o = 84
  const a = new V3(), b = new V3(), c = new V3(), nn = new V3()
  for (const g of geometrias) {
    const p = g.attributes.position, ix = g.index.array
    for (let k = 0; k < ix.length; k += 3) {
      a.fromBufferAttribute(p, ix[k]); b.fromBufferAttribute(p, ix[k + 1]); c.fromBufferAttribute(p, ix[k + 2])
      nn.subVectors(c, b).cross(new V3().subVectors(a, b)).normalize()
      for (const v of [nn, a, b, c]) { dv.setFloat32(o, v.x, true); dv.setFloat32(o + 4, v.y, true); dv.setFloat32(o + 8, v.z, true); o += 12 }
      dv.setUint16(o, 0, true); o += 2
    }
  }
  return buf
}
export function esHermetica(g) {
  const e = new Map(), ix = g.index.array
  for (let k = 0; k < ix.length; k += 3) for (let s = 0; s < 3; s++) {
    const a = ix[k + s], b = ix[k + ((s + 1) % 3)], key = a < b ? a + '_' + b : b + '_' + a
    e.set(key, (e.get(key) || 0) + 1)
  }
  let malos = 0
  e.forEach((v) => { if (v !== 2) malos++ })
  return { aristas: e.size, abiertasOMultiples: malos, hermetica: malos === 0 }
}
