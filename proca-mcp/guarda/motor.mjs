// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// PROCA Guarda — motor. Guarda oclusal superior (tipo Michigan) sobre dos arcadas en oclusión.
// El SISTEMA calcula y propone; el humano valida. Reusa el articulador de doble bisagra tal cual (lectura de arcadas,
// montaje, bisagras y contactos en vivo): la guarda se comprueba con el mismo motor que mueve la mandíbula.
//
// Geometría: la guarda es un sólido entre dos campos de altura sobre el plano oclusal, con el eje de inserción = normal
// del plano. T(u,w) = intaglio (lo que toca los dientes) = envolvente de la superior vista desde abajo, menos el alivio,
// recortada a la cobertura: todo socavado queda bloqueado por construcción. O(u,w) = cara oclusal: plano (ajustado a las
// cúspides inferiores) con rampas canina y anterior opcionales, que sube hacia el borde. El contorno es un spline cerrado
// (puntos de control editables, o importados de un trazo) y la malla sale por marching squares, cerrada.
//
// Marco interno: o = punto del plano oclusal; u = anterior, w = izquierda, h = normal (hacia la superior). Todo en mm.
import { fileURLToPath } from 'node:url'
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const ART = process.env.PROCA_ARTICULADOR_DIR || fileURLToPath(new URL('../../articulador-doble-bisagra', import.meta.url))
const js = (f) => import(pathToFileURL(path.join(ART, 'app/js', f)).href)
const [{ leerMalla }, { leerArcadas, dienteAprox }, Mo, Oc, Ma] = await Promise.all([js('mallas.js'), js('arcada.js'), js('motor.js'), js('oclusion.js'), js('mat.js')])
const { v, apl, aplDir, mul, invRigida } = Ma
export { Mo, Ma, leerMalla }

export const OPCIONES = {
  espesor_min: { def: 1.5, min: 1.2, max: 4, u: 'mm', nombre: 'Espesor mínimo en la mesa oclusal' },
  cobertura: { def: 5.0, min: 2.5, max: 9, u: 'mm', nombre: 'Cobertura desde el plano oclusal hacia gingival' },
  alivio: { def: 0.10, min: 0, max: 0.4, u: 'mm', nombre: 'Alivio del intaglio (holgura sobre los dientes)' },
  pared: { def: 1.5, min: 0.8, max: 3, u: 'mm', nombre: 'Extensión del borde más allá del contorno de los dientes' },
  borde: { def: 1.6, min: 1.0, max: 3, u: 'mm', nombre: 'Grosor del borde (flancos)' },
  angulo_canino: { def: 40, min: 0, max: 60, u: '°', nombre: 'Rampa canina respecto al plano oclusal' },
  angulo_protrusivo: { def: 45, min: 0, max: 60, u: '°', nombre: 'Rampa anterior (protrusiva)' },
  libertad: { def: 0.3, min: 0, max: 1, u: 'mm', nombre: 'Libertad en céntrica antes de la rampa' },
  radio_mesa: { def: 25, min: 4, max: 60, u: 'mm', nombre: 'Radio de la mesa curva (mayor = más plana; sigue a Spee y Wilson)' },
  inclinacion_max: { def: 12, min: 0, max: 20, u: '°', nombre: 'Pendiente máxima de la mesa respecto al plano oclusal' },
}
export const MESAS = ['curva', 'plana']
export const opcionesDef = () => ({ ...Object.fromEntries(Object.entries(OPCIONES).map(([k, o]) => [k, o.def])), rampas: true, mesa: 'curva', bisagra: 'promedio' })
export function validarOpciones(o) {
  for (const [k, x] of Object.entries(o)) {
    if (k === 'rampas') { if (typeof x !== 'boolean') throw new Error('rampas: true o false'); continue }
    if (k === 'mesa') { if (!MESAS.includes(x)) throw new Error(`mesa: ${MESAS.join(' o ')}`); continue }
    if (k === 'bisagra') { if (!['promedio', 'cbct'].includes(x)) throw new Error('bisagra: promedio o cbct'); continue }
    const d = OPCIONES[k]; if (!d) throw new Error(`No existe la opción «${k}»`)
    if (typeof x !== 'number' || !Number.isFinite(x) || x < d.min || x > d.max) throw new Error(`${d.nombre}: ${x} fuera de ${d.min}–${d.max} ${d.u}`)
  }
}

const PASO = 0.25
const ab = (p) => { const b = readFileSync(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }

// ---------------------------------------------------------------- caso
/** Carga un caso del articulador (id de carpeta en casos/) o dos STL en oclusión. */
export function cargarCaso({ caso, superior, inferior }) {
  let sup, inf, P = Mo.paramsDef(), alias, meta = { origen: 'stl' }, cbct = null, dir = null
  if (caso) {
    dir = path.join(ART, 'casos', caso)
    const j = JSON.parse(readFileSync(path.join(dir, 'caso.json'), 'utf8'))
    sup = leerMalla(ab(path.join(dir, 'superior.malla')), 'superior.' + (j.mallas?.superior?.ext || 'stl'))
    inf = leerMalla(ab(path.join(dir, 'inferior.malla')), 'inferior.' + (j.mallas?.inferior?.ext || 'stl'))
    if (j.mordida?.activa && j.mordida.X) inf = transformar(inf, j.mordida.X) // mordida optimizada en uso
    P = { ...P, ...j.params }; alias = j.alias; meta = { origen: 'articulador', caso, mordida: j.mordida?.activa ? 'optimizada' : 'registrada' }
    if (j.cbct?.reg?.sup && j.cbct?.reg?.inf) cbct = { dims: j.cbct.dims, esp: j.cbct.esp, lps: j.cbct.lps, reg: j.cbct.reg, condilos: j.cbct.condilos || {}, umbral: j.cbct.umbral || 350, archivo: path.join(dir, 'cbct.vol') }
  } else {
    for (const [k, p] of [['superior', superior], ['inferior', inferior]]) if (!p || !existsSync(p)) throw new Error(`Falta ${k}: ruta absoluta a un STL/PLY/OBJ`)
    sup = leerMalla(ab(superior), superior); inf = leerMalla(ab(inferior), inferior); alias = path.basename(superior)
    meta = { origen: 'stl', superior, inferior }
  }
  const arc = leerArcadas(sup, inf)
  if (!arc.ok) throw new Error('No se pudieron leer las arcadas: ' + arc.avisos.join(' · '))
  const nombres = Object.fromEntries(Object.entries(P).filter(([k]) => Mo.PARAMS[k]).map(([k, x]) => [k, x]))
  return { sup, inf, arc, P, alias, meta, cbct, dir, medidos: Object.values(nombres).filter((x) => Mo.FUENTES[x.fuente]?.real).length, totalParams: Object.keys(nombres).length }
}
export function transformar(m, M) { const p = new Float32Array(m.pos.length); for (let i = 0; i < p.length; i += 3) { const q = apl(M, [m.pos[i], m.pos[i + 1], m.pos[i + 2]]); p[i] = q[0]; p[i + 1] = q[1]; p[i + 2] = q[2] } return { pos: p, idx: m.idx } }

/** Montaje (escaneo → articulador). Con cóndilos confirmados: eje real; si no, triángulo de Bonwill promedio. */
export function montar(C, condilos) {
  const { arc } = C
  if (condilos?.d && condilos?.i) {
    const n = arc.n, pt = arc.puntos; let a = v.res(pt.incisal, v.medio(pt.molar_d, pt.molar_i)); a = v.uni(v.res(a, v.esc(n, v.dot(a, n))))
    const c = (C.P.cant?.valor ?? 10) * Math.PI / 180
    return { M: Mo.montajeCondilos(condilos.d, condilos.i, v.sum(v.esc(a, Math.cos(c)), v.esc(n, Math.sin(c))), null), fuente: 'cbct' }
  }
  return { M: Mo.montajePromedio(arc.puntos, arc.n, C.P), fuente: 'promedio' }
}

// ---------------------------------------------------------------- rejilla
function marco(arc) { const o = arc.plano.p, n = v.uni(arc.n), a = v.uni(arc.anterior), w = v.cruz(n, a); return { o, n, a, w } }
const aUWH = (F, p) => { const d = v.res(p, F.o); return [v.dot(d, F.a), v.dot(d, F.w), v.dot(d, F.n)] }
const deUWH = (F, u, w, h) => v.sum(F.o, v.sum(v.sum(v.esc(F.a, u), v.esc(F.w, w)), v.esc(F.n, h)))

function rejilla(F, sup, cob) {
  let u0 = 1e9, u1 = -1e9, w0 = 1e9, w1 = -1e9
  for (let i = 0; i < sup.pos.length; i += 3) { const [u, w, h] = aUWH(F, [sup.pos[i], sup.pos[i + 1], sup.pos[i + 2]]); if (h < cob + 1) { if (u < u0) u0 = u; if (u > u1) u1 = u; if (w < w0) w0 = w; if (w > w1) w1 = w } }
  if (!(u1 > u0)) throw new Error('La superior no tiene dientes cerca del plano oclusal')
  u0 -= 7; w0 -= 7; u1 += 7; w1 += 7
  const nx = Math.ceil((u1 - u0) / PASO) + 1, ny = Math.ceil((w1 - w0) / PASO) + 1
  return { u0, w0, nx, ny, N: nx * ny, uv: (i, j) => [u0 + i * PASO, w0 + j * PASO] }
}
/** Proyecta una malla a la rejilla y guarda la altura mínima (desde abajo) o máxima (desde arriba). */
function rasterizar(G, F, m, mayor, filtro) {
  const H = new Float32Array(G.N).fill(mayor ? -Infinity : Infinity), np = m.pos.length / 3, U = new Float32Array(np), W = new Float32Array(np), Hh = new Float32Array(np)
  for (let i = 0; i < np; i++) { const [u, w, h] = aUWH(F, [m.pos[i * 3], m.pos[i * 3 + 1], m.pos[i * 3 + 2]]); U[i] = (u - G.u0) / PASO; W[i] = (w - G.w0) / PASO; Hh[i] = h }
  const idx = m.idx
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2]
    if (filtro && !filtro(Hh[a], Hh[b], Hh[c])) continue
    const ax = U[a], ay = W[a], bx = U[b], by = W[b], cx = U[c], cy = W[c]
    let i0 = Math.ceil(Math.min(ax, bx, cx)), i1 = Math.floor(Math.max(ax, bx, cx)), j0 = Math.ceil(Math.min(ay, by, cy)), j1 = Math.floor(Math.max(ay, by, cy))
    if (i0 > i1 || j0 > j1) continue; if (i0 < 0) i0 = 0; if (j0 < 0) j0 = 0; if (i1 >= G.nx) i1 = G.nx - 1; if (j1 >= G.ny) j1 = G.ny - 1
    const D = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay); if (Math.abs(D) < 1e-12) continue
    const fa = Hh[a], fb = Hh[b], fc = Hh[c]
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const s = ((i - ax) * (cy - ay) - (cx - ax) * (j - ay)) / D, r = ((bx - ax) * (j - ay) - (i - ax) * (by - ay)) / D
      if (s < -1e-6 || r < -1e-6 || s + r > 1 + 1e-6) continue
      const f = fa + s * (fb - fa) + r * (fc - fa), q = j * G.nx + i
      if (mayor ? f > H[q] : f < H[q]) H[q] = f
    }
  }
  return H
}
// Distancia euclídea exacta (Felzenszwalb) a las celdas marcadas, en mm.
function edt(G, marca) {
  const INF = 1e12, { nx, ny } = G, f = new Float64Array(G.N)
  for (let q = 0; q < G.N; q++) f[q] = marca[q] ? 0 : INF
  const una = (g, n) => { const d = new Float64Array(n), vv = new Int32Array(n), z = new Float64Array(n + 1); let k = 0; vv[0] = 0; z[0] = -INF; z[1] = INF
    for (let q = 1; q < n; q++) { let s; for (;;) { const p = vv[k]; s = ((g[q] + q * q) - (g[p] + p * p)) / (2 * q - 2 * p); if (s <= z[k]) { k--; if (k < 0) { k = 0; break } } else break } k++; vv[k] = q; z[k] = s; z[k + 1] = INF }
    k = 0; for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - vv[k]) ** 2 + g[vv[k]] } return d }
  const col = new Float64Array(ny)
  for (let i = 0; i < nx; i++) { for (let j = 0; j < ny; j++) col[j] = f[j * nx + i]; const d = una(col, ny); for (let j = 0; j < ny; j++) f[j * nx + i] = d[j] }
  const fila = new Float64Array(nx)
  for (let j = 0; j < ny; j++) { for (let i = 0; i < nx; i++) fila[i] = f[j * nx + i]; const d = una(fila, nx); for (let i = 0; i < nx; i++) f[j * nx + i] = Math.sqrt(d[i]) * PASO }
  return f
}
function mayorComponente(G, m) {
  const et = new Int32Array(G.N), tam = [0]; let mejor = 0
  for (let q = 0; q < G.N; q++) { if (!m[q] || et[q]) continue; const id = tam.length, pila = [q]; et[q] = id; let n = 0
    while (pila.length) { const a = pila.pop(); n++; const i = a % G.nx, j = (a / G.nx) | 0
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= G.nx || jj >= G.ny) continue; const b = jj * G.nx + ii; if (m[b] && !et[b]) { et[b] = id; pila.push(b) } } }
    tam.push(n); if (n > tam[mejor] || !mejor) mejor = id }
  const r = new Uint8Array(G.N); for (let q = 0; q < G.N; q++) r[q] = et[q] === mejor ? 1 : 0; return r
}
// Curvas de nivel 0 de un campo (positivo dentro) → lazos [[u,w],...]
function isolineas(G, f) {
  const seg = new Map(), pt = new Map(), k = (a, b) => a < b ? a + ':' + b : b + ':' + a
  const cruce = (a, b) => { const key = k(a, b); if (!pt.has(key)) { const t = Math.min(.98, Math.max(.02, f[a] / (f[a] - f[b]))), [ua, wa] = G.uv(a % G.nx, (a / G.nx) | 0), [ub, wb] = G.uv(b % G.nx, (b / G.nx) | 0); pt.set(key, [ua + (ub - ua) * t, wa + (wb - wa) * t]) } return key }
  const sig = new Map()
  for (let j = 0; j < G.ny - 1; j++) for (let i = 0; i < G.nx - 1; i++) {
    const c = [j * G.nx + i, j * G.nx + i + 1, (j + 1) * G.nx + i + 1, (j + 1) * G.nx + i], s = c.map((q) => f[q] > 0)
    const e = []; for (let t = 0; t < 4; t++) { const a = c[t], b = c[(t + 1) % 4]; if (s[t] !== s[(t + 1) % 4]) e.push({ key: cruce(a, b), sale: s[t] }) }
    // dentro a la izquierda: va del cruce donde se sale de "dentro" al cruce donde se entra
    for (let t = 0; t + 1 < e.length; t += 2) { const [x, y] = e[t].sale ? [e[t], e[t + 1]] : [e[t + 1], e[t]]; sig.set(x.key, y.key) }
  }
  const usados = new Set(), lazos = []
  for (const ini of sig.keys()) { if (usados.has(ini)) continue; const l = []; let q = ini; while (q && !usados.has(q)) { usados.add(q); l.push(pt.get(q)); q = sig.get(q) } if (l.length > 8) lazos.push(l) }
  void seg
  return lazos
}
const perimetro = (l) => l.reduce((s, p, i) => s + Math.hypot(p[0] - l[(i + 1) % l.length][0], p[1] - l[(i + 1) % l.length][1]), 0)
function remuestrear(l, paso) {
  const L = perimetro(l), n = Math.max(8, Math.round(L / paso)), out = []; let i = 0, acc = 0
  for (let k = 0; k < n; k++) { const obj = k * L / n
    while (true) { const a = l[i % l.length], b = l[(i + 1) % l.length], d = Math.hypot(b[0] - a[0], b[1] - a[1]); if (acc + d >= obj || i > l.length * 2) { const t = d ? (obj - acc) / d : 0; out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); break } acc += d; i++ } }
  return out
}
/** Spline cerrado (Catmull-Rom centrípeto) por los puntos de control → polilínea densa. */
export function spline(ctrl, paso = 0.5) {
  const n = ctrl.length, out = []
  for (let i = 0; i < n; i++) {
    const p0 = ctrl[(i - 1 + n) % n], p1 = ctrl[i], p2 = ctrl[(i + 1) % n], p3 = ctrl[(i + 2) % n]
    const d = (a, b) => Math.max(1e-4, Math.hypot(b[0] - a[0], b[1] - a[1]) ** 0.5), t1 = d(p0, p1), t2 = t1 + d(p1, p2), t3 = t2 + d(p2, p3)
    const m = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / paso))
    for (let s = 0; s < m; s++) { const t = t1 + (t2 - t1) * s / m, L = (a, b, ta, tb) => a.map((x, k) => ((tb - t) * x + (t - ta) * b[k]) / (tb - ta))
      const A1 = L(p0, p1, 0, t1), A2 = L(p1, p2, t1, t2), A3 = L(p2, p3, t2, t3), B1 = L(A1, A2, 0, t2), B2 = L(A2, A3, t1, t3); out.push(L(B1, B2, t1, t2)) }
  }
  return out
}
function distPoligono(G, poli) {
  const f = new Float32Array(G.N), n = poli.length
  for (let j = 0; j < G.ny; j++) for (let i = 0; i < G.nx; i++) {
    const [x, y] = G.uv(i, j); let d2 = 1e18, dentro = false
    for (let k = 0, l = n - 1; k < n; l = k++) {
      const [ax, ay] = poli[l], [bx, by] = poli[k]
      if ((ay > y) !== (by > y) && x < ax + (y - ay) * (bx - ax) / (by - ay)) dentro = !dentro
      const ex = bx - ax, ey = by - ay, L = ex * ex + ey * ey, t = L ? Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / L)) : 0, dx = ax + ex * t - x, dy = ay + ey * t - y, q = dx * dx + dy * dy
      if (q < d2) d2 = q
    }
    f[j * G.nx + i] = (dentro ? 1 : -1) * Math.sqrt(d2)
  }
  return f
}

// ---------------------------------------------------------------- propuesta
/** Prepara lo que no depende de las opciones de diseño: marco, rejilla, campos de altura y puntas inferiores. */
export function preparar(C, cobMax = 9) {
  const F = marco(C.arc), G = rejilla(F, C.sup, cobMax)
  const U0 = rasterizar(G, F, C.sup, false, (a, b, c) => Math.min(a, b, c) < cobMax + 4)
  // conservador: el mínimo del vecindario 3×3, para que la malla nunca muerda una pared empinada entre muestras
  const U = new Float32Array(G.N)
  for (let j = 0; j < G.ny; j++) for (let i = 0; i < G.nx; i++) { let m = Infinity; for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const ii = i + di, jj = j + dj; if (ii >= 0 && jj >= 0 && ii < G.nx && jj < G.ny) m = Math.min(m, U0[jj * G.nx + ii]) } U[j * G.nx + i] = m }
  const L0 = rasterizar(G, F, C.inf, true, (a, b, c) => Math.max(a, b, c) > -12)
  // puntas de la inferior: máximos locales (radio 1.5 mm) en la zona oclusal
  const R = 6, puntas = []
  for (let j = R; j < G.ny - R; j++) for (let i = R; i < G.nx - R; i++) { const q = j * G.nx + i, h = L0[q]; if (!(h > -3.5)) continue; let ok = true
    for (let dj = -R; dj <= R && ok; dj++) for (let di = -R; di <= R; di++) { if (!di && !dj) continue; if (L0[(j + dj) * G.nx + i + di] > h) { ok = false; break } }
    if (ok) { const [u, w] = G.uv(i, j); puntas.push(deUWH(F, u, w, h)) } }
  // clase de cada vértice inferior (diente aproximado) para separar guía de interferencia
  const ni = C.inf.pos.length / 3, clase = new Uint8Array(ni) // 0 nada, 1 incisivo, 2 canino, 3 premolar, 4 molar
  const sec = { incisivos: 1, caninos: 2, premolares: 3, molares: 4 }, lado = new Int8Array(ni)
  for (let i = 0; i < ni; i++) { const p = [C.inf.pos[i * 3], C.inf.pos[i * 3 + 1], C.inf.pos[i * 3 + 2]]; if (aUWH(F, p)[2] < -6) continue; const d = dienteAprox(C.arc, p); if (d) { clase[i] = sec[d.sector] || 0; lado[i] = d.lado === 'derecho' ? -1 : d.lado === 'izquierdo' ? 1 : 0 } }
  const puntasD = puntas.map((p) => ({ p, d: dienteAprox(C.arc, p) }))
  // la parte oclusal de la inferior (lo único que puede tocar la guarda), para moverla rápido en la búsqueda de apertura
  const mapa = new Int32Array(ni).fill(-1), sp = [], si = []
  for (let t = 0; t < C.inf.idx.length; t += 3) { const tr = [C.inf.idx[t], C.inf.idx[t + 1], C.inf.idx[t + 2]]; if (!tr.some((k) => aUWH(F, [C.inf.pos[k * 3], C.inf.pos[k * 3 + 1], C.inf.pos[k * 3 + 2]])[2] > -6)) continue
    for (const k of tr) { if (mapa[k] < 0) { mapa[k] = sp.length / 3; sp.push(C.inf.pos[k * 3], C.inf.pos[k * 3 + 1], C.inf.pos[k * 3 + 2]) } si.push(mapa[k]) } }
  const parte = (ant, hmin = -6) => { const m2 = new Int32Array(ni).fill(-1), pp = [], ii = []
    for (let t = 0; t < C.inf.idx.length; t += 3) { const tr = [C.inf.idx[t], C.inf.idx[t + 1], C.inf.idx[t + 2]]; if (!tr.some((k) => aUWH(F, [C.inf.pos[k * 3], C.inf.pos[k * 3 + 1], C.inf.pos[k * 3 + 2]])[2] > hmin)) continue
      const esAnt = tr.filter((k) => clase[k] === 1 || clase[k] === 2).length >= 2; if (esAnt !== ant) continue
      for (const k of tr) { if (m2[k] < 0) { m2[k] = pp.length / 3; pp.push(C.inf.pos[k * 3], C.inf.pos[k * 3 + 1], C.inf.pos[k * 3 + 2]) } ii.push(m2[k]) } }
    return { pos: new Float32Array(pp), idx: new Uint32Array(ii) } }
  return { F, G, U, L0, puntas: puntasD, clase, lado, infOclusal: { pos: new Float32Array(sp), idx: new Uint32Array(si) }, infAnt: parte(true), infPost: parte(false), mesaAnt: parte(true, -3), mesaPost: parte(false, -3) }
}

/** Contorno propuesto: dientes por debajo de la cobertura, cerrado y extendido por la pared → puntos de control. */
export function contornoPropuesto(B, o) {
  const { G, U } = B, A = new Uint8Array(G.N)
  for (let q = 0; q < G.N; q++) A[q] = U[q] <= o.cobertura ? 1 : 0
  // cierre morfológico de 2 mm (troneras, diastemas pequeños), mayor componente
  const dA = edt(G, A), Ad = new Uint8Array(G.N); for (let q = 0; q < G.N; q++) Ad[q] = dA[q] <= 2 ? 1 : 0
  const inv = new Uint8Array(G.N); for (let q = 0; q < G.N; q++) inv[q] = Ad[q] ? 0 : 1
  const dI = edt(G, inv), Ac = new Uint8Array(G.N); for (let q = 0; q < G.N; q++) Ac[q] = dI[q] > 2 ? 1 : 0
  const Am = mayorComponente(G, Ac), dm = edt(G, Am), f = new Float32Array(G.N)
  for (let q = 0; q < G.N; q++) f[q] = o.pared - dm[q]
  const lazos = isolineas(G, f).sort((a, b) => perimetro(b) - perimetro(a))
  if (!lazos.length) throw new Error('No se pudo trazar el contorno de la guarda')
  return remuestrear(lazos[0], 3)
}

/** Construye la guarda para un estado: contorno (u,w), opciones, plano y rampas. Devuelve campos y malla. */
export const mesaH = (pl, u, w) => pl.a + pl.b * u + pl.c * w + (pl.d || 0) * u * u + (pl.e || 0) * w * w

export function construir(B, est) {
  const { G, U, F } = B, o = est.opciones, poli = spline(est.contorno, 0.5), S = distPoligono(G, poli)
  const T = new Float32Array(G.N)
  for (let q = 0; q < G.N; q++) T[q] = Math.min(U[q] - o.alivio, o.cobertura)
  // mesa oclusal: donde está la inferior cerca del plano (con su recorrido), dentro del contorno
  const mesaM = est.mesa || new Uint8Array(G.N); if (!est.mesa) for (let q = 0; q < G.N; q++) mesaM[q] = B.L0[q] > -4 && S[q] > -0.5 ? 1 : 0
  const pl = est.plano || { a: 0, b: 0, c: 0 }, ramp = est.rampas || []
  const O = new Float32Array(G.N), Om = new Float32Array(G.N), conRampa = new Uint8Array(G.N)
  for (let j = 0; j < G.ny; j++) for (let i = 0; i < G.nx; i++) {
    const q = j * G.nx + i, [u, w] = G.uv(i, j)
    const hp = est.base ? (Number.isFinite(est.base[q]) ? est.base[q] : T[q] - o.borde) : mesaH(pl, u, w)
    let h = hp
    for (const r of ramp) {
      const du = u - r.p0[0], dw = w - r.p0[1], s = du * r.dir[0] + dw * r.dir[1], e = Math.abs(-du * r.dir[1] + dw * r.dir[0])
      if (s <= -1 || s >= r.largo + 3) continue
      // huella redondeada: coseno a los lados (1.5 mm), antes del inicio (1 mm) y después del final (3 mm)
      const cs = (x) => 0.5 + 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, x)))
      const k = cs((e - r.ancho / 2) / 1.5) * (s < 0 ? cs(-s) : 1) * (s > r.largo ? cs((s - r.largo) / 3) : 1)
      if (k <= 0.001) continue
      const sl = Math.min(Math.max(s, 0), r.largo), extra = 0, base = (r.h0 ?? hp) + 0.15
      const hr = base - k * (Math.tan(r.ang * Math.PI / 180) * sl + extra) + (1 - k) * Math.max(0, hp - base)
      if (hr < h) { h = hr; conRampa[q] = 1 }
    }
    if (est.Lc && h < hp && Number.isFinite(est.Lc[q])) h = Math.max(h, est.Lc[q] + 0.1) // las rampas nunca tocan en céntrica
    if (est.Lsw && Number.isFinite(est.Lsw[q])) h = Math.max(h, est.Lsw[q] + 0.02) // ni estorban el cierre
    Om[q] = h
  }
  // la mesa incluye las rampas: el borde sube hacia el flanco sólo fuera de ambas
  const mesa2 = new Uint8Array(G.N); for (let q = 0; q < G.N; q++) mesa2[q] = mesaM[q] || (conRampa[q] && S[q] > -0.5) ? 1 : 0
  const dMesa = edt(G, mesa2)
  for (let q = 0; q < G.N; q++) {
    const h = Om[q], t = Math.min(1, dMesa[q] / 2.2), wg = t * t * (3 - 2 * t)
    let x = (1 - wg) * h + wg * (T[q] - o.borde)
    x = Math.min(x, T[q] - (mesa2[q] ? o.espesor_min : Math.min(o.borde, 1.0)))
    if (est.Lsw && Number.isFinite(est.Lsw[q])) x = Math.max(x, est.Lsw[q] + 0.02) // el camino de cierre manda
    O[q] = x
    if (T[q] - x < 0.9) S[q] = Math.min(S[q], (T[q] - x - 0.9) * 2) // donde no cabe el borde, la guarda se recorta
  }
  const malla = mallar(G, F, S, T, O)
  return { S, T, O, Om, mesa: mesa2, rampa: conRampa, poli, malla }
}

// Marching squares sobre S (positivo dentro): cara superior (T), inferior (O) y pared. Cerrada por construcción.
function mallar(G, F, S, T, O) {
  const N = G.N, id = new Map(), pos = [], tri = [], bordes = []
  const vtx = (key, u, w, h) => { const k = key + (h === 'T' ? 'T' : 'O'); let r = id.get(k); if (r === undefined) { r = pos.length / 3; id.set(k, r); const p = deUWH(F, u, w, h === 'T' ? h0.T : h0.O); pos.push(p[0], p[1], p[2]) } return r }
  const h0 = { T: 0, O: 0 }
  const punto = (key) => { // datos (u,w,T,O) de un vértice de rejilla o de cruce
    if (key < N) { const [u, w] = G.uv(key % G.nx, (key / G.nx) | 0); return [u, w, T[key], O[key]] }
    const e = key - N, hz = e < N, q = hz ? e : e - N, a = q, b = hz ? q + 1 : q + G.nx
    const t = Math.min(.98, Math.max(.02, S[a] / (S[a] - S[b]))), [ua, wa] = G.uv(a % G.nx, (a / G.nx) | 0), [ub, wb] = G.uv(b % G.nx, (b / G.nx) | 0)
    return [ua + (ub - ua) * t, wa + (wb - wa) * t, T[a] + (T[b] - T[a]) * t, O[a] + (O[b] - O[a]) * t]
  }
  const cache = new Map(), dat = (k) => { let r = cache.get(k); if (!r) { r = punto(k); cache.set(k, r) } return r }
  const V = (k, cara) => { const [u, w, t, o] = dat(k); h0.T = t; h0.O = o; return vtx(k, u, w, cara) }
  for (let j = 0; j < G.ny - 1; j++) for (let i = 0; i < G.nx - 1; i++) {
    const c = [j * G.nx + i, j * G.nx + i + 1, (j + 1) * G.nx + i + 1, (j + 1) * G.nx + i]
    if (c.every((q) => S[q] <= 0)) continue
    const e = [N + c[0], N + N + c[1], N + c[3], N + N + c[0]] // aristas c0-c1 (h), c1-c2 (v), c3-c2 (h), c0-c3 (v)
    const pol = [], cr = []
    for (let t = 0; t < 4; t++) { const a = c[t], b = c[(t + 1) % 4]; if (S[a] > 0) pol.push(a); if ((S[a] > 0) !== (S[b] > 0)) { pol.push(e[t]); cr.push(pol.length - 1) } }
    if (pol.length < 3) continue
    for (let k = 1; k + 1 < pol.length; k++) {
      tri.push(V(pol[0], 'T'), V(pol[k], 'T'), V(pol[k + 1], 'T'))
      tri.push(V(pol[0], 'O'), V(pol[k + 1], 'O'), V(pol[k], 'O'))
    }
    for (let k = 0; k < pol.length; k++) { const a = pol[k], b = pol[(k + 1) % pol.length]; if (a >= N && b >= N) bordes.push([a, b]) }
  }
  for (const [a, b] of bordes) { const at = V(a, 'T'), bt = V(b, 'T'), ao = V(a, 'O'), bo = V(b, 'O'); tri.push(ao, bo, bt, ao, bt, at) }
  return { pos: new Float32Array(pos), idx: new Uint32Array(tri) }
}

export function revisarMalla(m) {
  const n = m.idx.length / 3, aris = new Map(); let vol = 0
  for (let t = 0; t < n; t++) {
    const a = m.idx[t * 3], b = m.idx[t * 3 + 1], c = m.idx[t * 3 + 2]
    for (const [x, y] of [[a, b], [b, c], [c, a]]) { const k = x < y ? x + ',' + y : y + ',' + x, s = x < y ? 1 : -1, r = aris.get(k) || [0, 0]; r[0]++; r[1] += s; aris.set(k, r) }
    const P = (i) => [m.pos[i * 3], m.pos[i * 3 + 1], m.pos[i * 3 + 2]], A = P(a), B = P(b), Cc = P(c)
    vol += v.dot(A, v.cruz(B, Cc)) / 6
  }
  let abiertas = 0, malas = 0; for (const [c, s] of aris.values()) { if (c !== 2) abiertas++; else if (s !== 0) malas++ }
  return { triangulos: n, hermetica: abiertas === 0 && malas === 0, aristas_abiertas: abiertas, aristas_mal_orientadas: malas, volumen_ml: +(vol / 1000).toFixed(2) }
}

export function aSTL(m) {
  const n = m.idx.length / 3, b = Buffer.alloc(84 + n * 50); b.write('PROCA Guarda', 0); b.writeUInt32LE(n, 80)
  for (let t = 0, o = 84; t < n; t++, o += 50) {
    const P = [0, 1, 2].map((k) => { const i = m.idx[t * 3 + k] * 3; return [m.pos[i], m.pos[i + 1], m.pos[i + 2]] }), nn = v.uni(v.cruz(v.res(P[1], P[0]), v.res(P[2], P[0])))
    for (let k = 0; k < 3; k++) b.writeFloatLE(nn[k] || 0, o + k * 4)
    for (let k = 0; k < 3; k++) for (let j = 0; j < 3; j++) b.writeFloatLE(P[k][j], o + 12 + k * 12 + j * 4)
  }
  return b
}

// ---------------------------------------------------------------- oclusión sobre la guarda
/** Motor de contactos del articulador con la guarda en lugar de la superior. */
function oclusion(C, B, mallaG, Mmont) {
  const sup = transformar(mallaG, Mmont), inf = transformar(C.inf, Mmont)
  const oc = new Oc.Oclusion({ sup, inf, plano: { p: apl(Mmont, C.arc.plano.p), n: aplDir(Mmont, C.arc.n) }, banda: 6 })
  oc.g0 = 0 // la guarda no trae solape de registro
  return oc
}
const DIENTE = (C, Mmont) => { const iM = invRigida(Mmont); return (p) => { const d = dienteAprox(C.arc, apl(iM, p)); return d || {} } }

/** Pose de la mandíbula sobre la guarda (céntrica o una excursión) en el marco del escaneo. */
export function poseInferior(oc, P, Mmont, sD = 0, sI = 0, inc) { const r = oc.resolver(P, sD, sI, 0, inc); return { r, X: mul(invRigida(Mmont), mul(r.M, Mmont)) } }

// Cierre morfológico desde arriba con una bola de radio R (rejilla gruesa de 0.5 mm): la superficie que una bola grande
// dejaría al rodar sobre la inferior. Toca cada cúspide que asoma y no entra en las fosas: es la mesa «plana» de una
// guarda que sigue la curva de Spee y la de Wilson.
function cierreBola(G, L, R) {
  const f = Math.max(2, Math.round(R / 20 / PASO)), c = f * PASO // celda gruesa: ~20 celdas por radio
  const nx = Math.ceil(G.nx / f), ny = Math.ceil(G.ny / f), Lc = new Float32Array(nx * ny).fill(-Infinity)
  for (let j = 0; j < G.ny; j++) for (let i = 0; i < G.nx; i++) { const q = ((j / f) | 0) * nx + ((i / f) | 0), x = L[j * G.nx + i]; if (x > Lc[q]) Lc[q] = x }
  const k = Math.ceil(R / c), K = []; for (let dj = -k; dj <= k; dj++) for (let di = -k; di <= k; di++) { const d2 = (di * di + dj * dj) * c * c; if (d2 <= R * R) K.push([di, dj, Math.sqrt(R * R - d2)]) }
  const D = new Float32Array(nx * ny).fill(-Infinity)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { let m = -Infinity; for (const [di, dj, z] of K) { const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue; const x = Lc[jj * nx + ii] + z; if (x > m) m = x } D[j * nx + i] = m }
  const Cc = new Float32Array(nx * ny).fill(-Infinity)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { if (!Number.isFinite(Lc[j * nx + i])) continue; let m = Infinity; for (const [di, dj, z] of K) { const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue; const x = D[jj * nx + ii] - z; if (x < m) m = x } Cc[j * nx + i] = m }
  const out = new Float32Array(G.N).fill(-Infinity)
  for (let j = 0; j < G.ny; j++) for (let i = 0; i < G.nx; i++) { const q = j * G.nx + i; if (!Number.isFinite(L[q])) continue
    const ci = Math.min(nx - 2, Math.max(0, (i - (f - 1) / 2) / f)), cj = Math.min(ny - 2, Math.max(0, (j - (f - 1) / 2) / f)), i0 = Math.floor(ci), j0 = Math.floor(cj), fx = ci - i0, fy = cj - j0
    let s = 0, wsum = 0; for (const [a, b, w] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]]) { const x = Cc[(j0 + b) * nx + i0 + a]; if (Number.isFinite(x) && w > 0) { s += x * w; wsum += w } }
    out[q] = Math.max(wsum ? s / wsum : L[q], L[q]) }
  return out
}
// Extiende un campo definido en la mesa hacia afuera (banda de mm) promediando vecinos: para que el borde no sea un escalón.
function extender(G, f, mm) {
  const r = f.slice(), it = Math.ceil(mm / PASO)
  for (let n = 0; n < it; n++) { const nuevos = []
    for (let j = 1; j < G.ny - 1; j++) for (let i = 1; i < G.nx - 1; i++) { const q = j * G.nx + i; if (Number.isFinite(r[q])) continue; let s = 0, c = 0; for (const d of [1, -1, G.nx, -G.nx]) if (Number.isFinite(r[q + d])) { s += r[q + d]; c++ } if (c) nuevos.push([q, s / c]) }
    for (const [q, x] of nuevos) r[q] = x }
  return r
}

/** Apertura mínima sobre la bisagra. La inferior se abre hasta que la mesa (bola rodando sobre ella, o plano por sus
 *  cúspides posteriores) queda al menos el espesor mínimo por debajo del intaglio en todo el contorno. Incisivos y
 *  caninos quedan 0.12 mm libres en céntrica. Devuelve la mesa, el ángulo y dónde se decide la apertura. */
function plano(C, B, o, contorno, Mmont, P) {
  const { G, F, U } = B
  const T = new Float32Array(G.N); for (let q = 0; q < G.N; q++) T[q] = Math.min(U[q] - o.alivio, o.cobertura)
  const S = distPoligono(G, spline(contorno, 0.5)), iM = invRigida(Mmont)
  const post = B.puntas.filter((t) => t.d && (t.d.sector === 'molares' || t.d.sector === 'premolares'))
  const evaluar = (theta, completo) => {
    const X = mul(iM, mul(Mo.pose(P, 0, 0, theta), Mmont))
    const Lp = rasterizar(G, F, transformar(B.mesaPost, X), true), La = rasterizar(G, F, transformar(B.mesaAnt, X), true)
    const L = new Float32Array(G.N); for (let q = 0; q < G.N; q++) L[q] = Math.max(Lp[q], La[q])
    let base
    if (o.mesa === 'curva') { base = cierreBola(G, Lp, o.radio_mesa); for (let q = 0; q < G.N; q++) if (Number.isFinite(La[q])) base[q] = Math.max(Number.isFinite(base[q]) ? base[q] : -Infinity, La[q] + 0.12) }
    else { // plano por las cúspides posteriores, tocando la más alta; lo que asoma deja su asiento
      const pts = post.map((t) => aUWH(F, apl(X, t.p))), A = new Array(9).fill(0), y = [0, 0, 0]
      for (const [u, w, h] of pts) { const f = [1, u, w]; for (let r = 0; r < 3; r++) { y[r] += f[r] * h; for (let s2 = 0; s2 < 3; s2++) A[r * 3 + s2] += f[r] * f[s2] } }
      const sol = pts.length >= 4 ? Ma.resolver(A, y) : null, tm = Math.tan(o.inclinacion_max * Math.PI / 180), b = sol ? Math.max(-tm, Math.min(tm, sol[1])) : 0, c = sol ? Math.max(-tm, Math.min(tm, sol[2])) : 0
      let a = -Infinity; for (const [u, w, h] of pts) a = Math.max(a, h - b * u - c * w)
      base = new Float32Array(G.N).fill(-Infinity)
      for (let q = 0; q < G.N; q++) if (Number.isFinite(L[q])) { const [u, w] = G.uv(q % G.nx, (q / G.nx) | 0); base[q] = Math.max(a + b * u + c * w, L[q] + 0.02) }
    }
    // incisivos y caninos: 0.12 mm libres en céntrica (Michigan: contacto posterior primero)
    for (let q = 0; q < G.N; q++) if (Number.isFinite(La[q]) && La[q] >= Lp[q] - 0.05 && Number.isFinite(base[q])) base[q] = Math.max(base[q], La[q] + 0.12)
    let holgura = Infinity, qmin = -1
    for (let q = 0; q < G.N; q++) { if (S[q] <= -0.4 || !Number.isFinite(base[q])) continue; const h = T[q] - o.espesor_min - base[q]; if (h < holgura) { holgura = h; qmin = q } }
    return completo ? { base, holgura, qmin, X, L } : { holgura }
  }
  let lo = -0.3, hi = 0 // radianes: hi cierra (registro), lo abre ~25 mm en el incisal
  if (evaluar(hi).holgura >= 0) lo = hi
  else { if (evaluar(lo).holgura < 0) throw new Error('Ni abriendo 25 mm en el incisal cabe el espesor pedido: revisa el montaje o baja el espesor'); for (let k = 0; k < 14; k++) { const m = (lo + hi) / 2; if (evaluar(m).holgura >= 0) lo = m; else hi = m } }
  const r = evaluar(lo, true), mesa = new Uint8Array(G.N)
  for (let q = 0; q < G.N; q++) mesa[q] = Number.isFinite(r.base[q]) && S[q] > -0.5 ? 1 : 0
  const [lu, lw] = G.uv(r.qmin % G.nx, (r.qmin / G.nx) | 0), dl = dienteAprox(C.arc, deUWH(F, lu, lw, T[r.qmin]))
  // cúspides posteriores que quedan sin tocar la mesa (más de 0.1 mm)
  const sinContacto = []
  for (const t of post) { const [u, w, h] = aUWH(F, apl(r.X, t.p)), i = Math.round((u - G.u0) / PASO), j = Math.round((w - G.w0) / PASO); if (i < 0 || j < 0 || i >= G.nx || j >= G.ny) continue; const g = r.base[j * G.nx + i] - h; if (g > 0.1) sinContacto.push({ fdi: t.d.fdi, hueco_mm: +g.toFixed(2) }) }
  // barrido del cierre: la inferior al abrir hasta 12° más; nada de la guarda puede estar en ese camino
  const Lsw0 = new Float32Array(G.N).fill(-Infinity)
  for (let k = 0; k <= 20; k++) { const X = mul(iM, mul(Mo.pose(P, 0, 0, lo - k * 0.5 * Math.PI / 180), Mmont)); for (const m of [B.infPost, B.infAnt]) { const L = rasterizar(G, F, transformar(m, X), true); for (let q = 0; q < G.N; q++) if (L[q] > Lsw0[q]) Lsw0[q] = L[q] } }
  const Lsw = new Float32Array(G.N).fill(-Infinity) // un poco de margen entre muestras
  for (let j = 1; j < G.ny - 1; j++) for (let i = 1; i < G.nx - 1; i++) { let m = -Infinity; for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const x = Lsw0[(j + dj) * G.nx + i + di]; if (x > m) m = x } Lsw[j * G.nx + i] = m }
  return { base: extender(G, r.base, 3), mesa, Lc: r.L, Lsw, theta: lo, X: r.X, limita: dl ? `${dl.fdi} (${dl.lado})` : null, sinContacto }
}

/** Rampas: canina en cada lateralidad (lado de trabajo) y anterior en protrusiva. Parten de la punta guía en céntrica
 *  (con la libertad pedida) y siguen su trayectoria medida sobre la guarda sin rampas. */
function rampas(C, B, o, contorno, ap, Mmont, P, inc) {
  if (!o.rampas) return []
  const { F } = B, g = construir(B, { opciones: o, contorno, base: ap.base, mesa: ap.mesa, Lc: ap.Lc, Lsw: ap.Lsw, rampas: [] }), oc = oclusion(C, B, g.malla, Mmont), out = []
  const guia = (fdis) => { let best = null; for (const t of B.puntas) if (t.d && fdis.includes(t.d.fdi)) { const h = aUWH(F, t.p)[2]; if (!best || h > best.h) best = { ...t, h } } return best }
  const casos = [
    { nombre: 'canina derecha', exc: [0, 1], fdis: [43], ang: o.angulo_canino },
    { nombre: 'canina izquierda', exc: [1, 0], fdis: [33], ang: o.angulo_canino },
    { nombre: 'anterior', exc: [1, 1], fdis: [31, 41], ang: o.angulo_protrusivo },
  ]
  const c0 = poseInferior(oc, P, Mmont, 0, 0, inc).X
  for (const k of casos) {
    if (!k.ang) continue
    const t = guia(k.fdis); if (!t) { out.push({ nombre: k.nombre, falta: `no se encontró el ${k.fdis.join(' / ')} en la inferior` }); continue }
    const p0 = aUWH(F, apl(c0, t.p)), p4 = aUWH(F, apl(poseInferior(oc, P, Mmont, k.exc[0] * 4, k.exc[1] * 4, inc).X, t.p))
    let d = [p4[0] - p0[0], p4[1] - p0[1]]; const L = Math.hypot(...d); if (L < 0.5) { out.push({ nombre: k.nombre, falta: 'el recorrido de la punta guía es menor de 0.5 mm' }); continue }
    d = d.map((x) => x / L)
    out.push({ nombre: k.nombre, fdi: t.d.fdi, ang: k.ang, dir: d, p0: [p0[0] + d[0] * o.libertad, p0[1] + d[1] * o.libertad], h0: p0[2], largo: Math.min(8, L * 1.5 + 1), ancho: k.nombre === 'anterior' ? 9 : 3.5 })
  }
  return out
}

/** Verificación con el motor del articulador: céntrica, excursiones, desoclusión posterior, espesor y malla. */
export function verificar(C, B, g, Mmont, P, inc) {
  const oc = oclusion(C, B, g.malla, Mmont), diente = DIENTE(C, Mmont)
  const an = Oc.analizar(oc, P, { incisal: inc, diente, hasta: 4, paso: 1, tol: 0.1 })
  const c0 = poseInferior(oc, P, Mmont, 0, 0, inc)
  const incN = apl(c0.r.M, inc), nA = aplDir(Mmont, C.arc.n), d = v.res(inc, incN)
  const mol = v.esc(v.sum(apl(Mmont, C.arc.puntos.molar_d), apl(Mmont, C.arc.puntos.molar_i)), 0.5), dm = v.res(mol, apl(c0.r.M, mol))
  const apertura = { vertical_mm: +v.dot(d, nA).toFixed(2), total_mm: +v.norma(d).toFixed(2), molares_vertical_mm: +v.dot(dm, nA).toFixed(2) }
  // desoclusión posterior por paso (mm): mínimo hueco entre premolares/molares y la guarda
  const sep = new Float32Array(C.inf.pos.length / 3), desocl = {}
  for (const [k, e] of Object.entries(Oc.EXCURSIONES)) {
    desocl[k] = []
    for (const s of [1, 2, 3]) {
      oc.resolver(P, e.d * s, e.i * s, 0, inc); oc.distInf(sep)
      const md = []; for (let i = 0; i < sep.length; i++) if (B.clase[i] >= 3 && sep[i] < 8) md.push(sep[i]); md.sort((x, y) => x - y); const m = md.length > 10 ? md[9] : md[0] ?? 9
      desocl[k].push({ condilo_mm: s, posterior_min_mm: +m.toFixed(2) })
    }
  }
  oc.resolver(P, 0, 0, 0, inc)
  // espesor
  let emin = Infinity, emPos = null, emMesa = Infinity
  for (let q = 0; q < B.G.N; q++) { if (g.S[q] <= 0.3) continue; const e = g.T[q] - g.O[q]; if (e < emin) { emin = e; emPos = q } if (g.mesa[q] && e < emMesa) emMesa = e }
  const [eu, ew] = B.G.uv(emPos % B.G.nx, (emPos / B.G.nx) | 0)
  const posEm = deUWH(B.F, eu, ew, g.T[emPos]), dEm = dienteAprox(C.arc, posEm)
  const mip = an.mip, lados = new Set(mip.filter((c) => c.sector === 'molares' || c.sector === 'premolares').map((c) => c.lado))
  return {
    malla: revisarMalla(g.malla),
    espesor: { minimo_mm: +emin.toFixed(2), minimo_en_mesa_mm: +emMesa.toFixed(2), donde: dEm ? `${dEm.fdi} (${dEm.lado})` : 'borde' },
    apertura_incisal: apertura,
    centrica: { contactos: mip, bilateral_posterior: lados.has('derecho') && lados.has('izquierdo') },
    excursiones: Object.fromEntries(Object.entries(an.excursiones).map(([k, e]) => [k, { guia: e.guia, interferencias: e.interferencias, desoclusion_posterior: desocl[k], pasos: e.pasos.map((p) => ({ condilo_mm: p.condilo_mm, contactos: p.contactos.map((c) => c.fdi) })) }])),
    pose_centrica: c0.X, theta_cierre: c0.r.theta,
  }
}

/** Propuesta completa. est: { opciones, contorno?, condilos? } → todo lo medido. */
export function proponer(C, B, est) {
  const o = { ...opcionesDef(), ...est.opciones }
  const contorno = est.contorno || contornoPropuesto(B, o)
  const mont = montar(C, o.bisagra === 'cbct' ? est.condilos : null)
  const P = { ...C.P }
  if (mont.fuente === 'cbct') P.dic = { valor: +v.dist(est.condilos.d, est.condilos.i).toFixed(1), fuente: 'cbct' }
  if (mont.fuente === 'cbct' && est.sci) for (const l of ['d', 'i']) if (est.sci[l] != null) P['sci_' + l] = { valor: est.sci[l], fuente: 'cbct' }
  const inc = apl(mont.M, C.arc.puntos.incisal)
  const ap = plano(C, B, o, contorno, mont.M, P)
  const rp = rampas(C, B, o, contorno, ap, mont.M, P, inc)
  const g = construir(B, { opciones: o, contorno, base: ap.base, mesa: ap.mesa, Lc: ap.Lc, Lsw: ap.Lsw, rampas: rp.filter((r) => !r.falta) })
  const ver = verificar(C, B, g, mont.M, P, inc)
  return { opciones: o, contorno, theta: ap.theta, apertura_bisagra_grados: +(-ap.theta * 180 / Math.PI).toFixed(2), limita_la_apertura: ap.limita, cuspides_sin_contacto: ap.sinContacto, rampas: rp, ap, montaje: mont.fuente, Mmont: mont.M, P, g, ver }
}

/** Criterios de entrega: lo que debe cumplir antes de generar. */
export function criterios(prop) {
  const v_ = prop.ver, o = prop.opciones, r = []
  r.push({ id: 'hermetica', ok: v_.malla.hermetica, texto: v_.malla.hermetica ? 'Sólido cerrado' : `Malla abierta (${v_.malla.aristas_abiertas} aristas)` })
  r.push({ id: 'espesor', ok: v_.espesor.minimo_en_mesa_mm >= o.espesor_min - 0.05, texto: `Espesor mínimo en la mesa ${v_.espesor.minimo_en_mesa_mm} mm (pedido ${o.espesor_min})` })
  r.push({ id: 'borde', ok: v_.espesor.minimo_mm >= 0.9, texto: `Espesor mínimo en todo el sólido ${v_.espesor.minimo_mm} mm (borde ≥ 0.9)` })
  r.push({ id: 'centrica', ok: v_.centrica.bilateral_posterior, texto: v_.centrica.bilateral_posterior ? 'Contactos posteriores en ambos lados' : 'Contactos posteriores en un solo lado' })
  if (o.rampas) for (const k of ['lateral_d', 'lateral_i', 'protrusiva']) { const e = v_.excursiones[k], m = e.desoclusion_posterior.find((x) => x.condilo_mm === 2)?.posterior_min_mm ?? 0, nom = { lateral_d: 'Lateralidad derecha', lateral_i: 'Lateralidad izquierda', protrusiva: 'Protrusiva' }[k]
    r.push({ id: 'desoclusion_' + k, ok: m >= 0.3, texto: `${nom}: posteriores a ${m} mm de la guarda con 2 mm de recorrido condilar (pedido ≥ 0.3)` }) }
  return r
}
export { plano as _plano, oclusion as _oclusion, aUWH as _aUWH }
