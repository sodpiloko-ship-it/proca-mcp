// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// OPTIMIZAR LA MORDIDA. Física simple: la mandíbula se cierra con una fuerza ligera sobre las superficies escaneadas y
// queda donde las fuerzas y los momentos se equilibran. Las preparaciones no dan apoyo. Nada se modifica en los escaneos.
import { v, mul, apl, aplDir, resolver, rotEje, tras, I4, invRigida } from './mat.js';

const PU = .12, PL = .2, K = 4.2; // rejilla superior, muestreo inferior (mm), rigidez (fuerza unitaria = 8 mm² a 0.03 mm)
function relieve(pos, idx, paso, x0, z0, nx, nz, mayor, vale) {
  const G = new Float32Array(nx*nz).fill(mayor ? -99 : 99);
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i]*3, b = idx[i+1]*3, c = idx[i+2]*3; if (!vale(pos[a+1]) || !vale(pos[b+1]) || !vale(pos[c+1])) continue;
    const ax = (pos[a]-x0)/paso, az = (pos[a+2]-z0)/paso, bx = (pos[b]-x0)/paso, bz = (pos[b+2]-z0)/paso, cx = (pos[c]-x0)/paso, cz = (pos[c+2]-z0)/paso;
    const i0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx))), i1 = Math.min(nx-1, Math.floor(Math.max(ax, bx, cx))), j0 = Math.max(0, Math.ceil(Math.min(az, bz, cz))), j1 = Math.min(nz-1, Math.floor(Math.max(az, bz, cz)));
    if (i0 > i1 || j0 > j1) continue; const D = (bx-ax)*(cz-az)-(cx-ax)*(bz-az); if (Math.abs(D) < 1e-9) continue;
    for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) {
      const u = ((k-ax)*(cz-az)-(cx-ax)*(j-az))/D, w = ((bx-ax)*(j-az)-(k-ax)*(bz-az))/D; if (u < -1e-6 || w < -1e-6 || u+w > 1+1e-6) continue;
      const h = pos[a+1]+u*(pos[b+1]-pos[a+1])+w*(pos[c+1]-pos[a+1]), q = j*nx+k; if (mayor ? h > G[q] : h < G[q]) G[q] = h;
    }
  }
  return G;
}
export class Mordida {
  // sup/inf en el marco del articulador. diente(p) → {fdi, estado}; apoya(p) → false para preparaciones o zonas ignoradas
  constructor({ sup, inf, plano, banda = 4, diente = () => ({}), apoya = () => true }) {
    const n = v.uni(plano.n), x = v.uni(v.res([1,0,0], v.esc(n, n[0]))), z = v.cruz(x, n); this.B = [...x, 0, ...n, 0, ...z, 0, 0,0,0,1]; for (const i of [0,1,2]) this.B[i*4+3] = -v.dot(this.B.slice(i*4, i*4+3), plano.p); this.iB = invRigida(this.B);
    const tr = m => { const r = new Float32Array(m.pos.length); for (let i = 0; i < r.length; i += 3) r.set(apl(this.B, [m.pos[i], m.pos[i+1], m.pos[i+2]]), i); return r; }, L = tr(inf), U = tr(sup);
    let x0 = 99, x1 = -99, z0 = 99, z1 = -99; for (let i = 0; i < L.length; i += 3) if (L[i+1] > -banda) { x0 = Math.min(x0, L[i]); x1 = Math.max(x1, L[i]); z0 = Math.min(z0, L[i+2]); z1 = Math.max(z1, L[i+2]); }
    if (!(x1 > x0)) throw new Error('No hay dientes inferiores cerca del plano oclusal'); const m = 3; this.x0 = x0-m; this.z0 = z0-m; this.nx = Math.ceil((x1-x0+2*m)/PU); this.nz = Math.ceil((z1-z0+2*m)/PU);
    this.U = relieve(U, sup.idx, PU, this.x0, this.z0, this.nx, this.nz, false, h => h < banda+3);
    const lx = Math.ceil((x1-x0)/PL)+1, lz = Math.ceil((z1-z0)/PL)+1, H = relieve(L, inf.idx, PL, x0, z0, lx, lz, true, h => h > -banda), P = [], A = [], T = [], S = [], Z = [];
    for (let j = 1; j < lz-1; j++) for (let i = 1; i < lx-1; i++) { const q = j*lx+i, h = H[q]; if (h < -90) continue; const p = [x0+i*PL, h, z0+j*PL], d = this.sep(p); if (d === null || d.d > 2.5) continue;
      const g = k => H[k] < -90 ? h : H[k], gx = (g(q+1)-g(q-1))/(2*PL), gz = (g(q+lx)-g(q-lx))/(2*PL); if (Math.hypot(gx, gz) > 4) continue;
      const w = apl(this.iB, p), t = diente(w) || {}; P.push(...p); A.push(PL*PL*Math.min(3, Math.hypot(1, gx, gz))); T.push(t.fdi || 0); S.push(t.estado !== 'preparacion' && apoya(w) ? 1 : 0); Z.push(t.estado === 'preparacion' && t.rel < .65 ? 1 : 0); }
    this.P = new Float32Array(P); this.A = new Float32Array(A); this.T = new Uint8Array(T); this.S = new Uint8Array(S); this.Z = new Uint8Array(Z); // Z: cara oclusal de una preparación
    let sx = 0, sz = 0, sy = 0, sa = 0; for (let i = 0; i < A.length; i++) if (S[i]) { sx += P[i*3]*A[i]; sy += P[i*3+1]*A[i]; sz += P[i*3+2]*A[i]; sa += A[i]; } if (sa < 10) throw new Error('Casi no hay dientes enfrentados: no se puede evaluar la mordida');
    // la fuerza se aplica en la línea media, al centro anteroposterior de los dientes que tienen antagonista
    const xs = []; for (let i = 0; i < A.length; i++) if (S[i]) xs.push(P[i*3]); xs.sort((a, b) => a-b); this.c = [(xs[(xs.length*.03)|0]+xs[(xs.length*.97)|0])/2, sy/sa, sz/sa]; this.enfrentada = sa;
  }
  sep(p) { // distancia normal a la superior (+ separado, − penetra) y su gradiente
    const a = (p[0]-this.x0)/PU, b = (p[2]-this.z0)/PU, i = Math.floor(a), j = Math.floor(b); if (i < 0 || j < 0 || i >= this.nx-1 || j >= this.nz-1) return null; const G = this.U, q = j*this.nx+i, h00 = G[q], h10 = G[q+1], h01 = G[q+this.nx], h11 = G[q+this.nx+1]; if (h00 > 90 || h10 > 90 || h01 > 90 || h11 > 90) return null;
    const u = a-i, w = b-j, h = (1-w)*((1-u)*h00+u*h10)+w*((1-u)*h01+u*h11), gx = ((1-w)*(h10-h00)+w*(h11-h01))/PU, gz = ((1-u)*(h01-h00)+u*(h11-h10))/PU, s = Math.hypot(1, gx, gz); return { d: (h-p[1])/s, g: [gx/s, -1/s, gz/s] };
  }
  mover(q) { const w = q.slice(3), a = v.norma(w), R = a > 1e-12 ? rotEje(w, a) : I4(); return mul(tras(v.sum(this.c, q.slice(0, 3))), mul(R, tras(v.esc(this.c, -1)))); }
  energia(q, F, completa) {
    const M = this.mover(q), P = this.P, n = this.A.length, g = new Array(6).fill(0), H = new Array(36).fill(0), kl = .35, kr = [40, 120, 40]; // resorte suave hacia la mordida registrada
    let E = -F*q[1]; g[1] -= F;
    for (let i = 0; i < n; i++) { if (!this.S[i]) continue; const p = apl(M, [P[i*3], P[i*3+1], P[i*3+2]]), s = this.sep(p); if (!s || s.d >= 0) continue; const k = K*this.A[i], d = Math.max(-.6, s.d), J = [...s.g, ...v.cruz(v.res(p, v.sum(this.c, q)), s.g)]; E += .5*k*d*d; if (completa) for (let a = 0; a < 6; a++) { g[a] += k*d*J[a]; for (let b = 0; b < 6; b++) H[a*6+b] += k*J[a]*J[b]; } }
    const r = [kl, .02, kl, ...kr]; for (let a = 0; a < 6; a++) { E += .5*r[a]*q[a]*q[a]; g[a] += r[a]*q[a]; H[a*6+a] += r[a]; } return { E, g, H };
  }
  asentar(F = 1, q0 = [0,0,0,0,0,0], soloVertical = false) {
    let q = [...q0], lam = 1e-2, e = this.energia(q, F, true);
    for (let it = 0; it < 120; it++) {
      let H = [...e.H], g = e.g.map(x => -x); for (let a = 0; a < 6; a++) H[a*7] = H[a*7]*(1+lam)+1e-4; if (soloVertical) { H = H.map((x, i) => i === 7 ? x : (i%7 === 0 ? 1 : 0)); g = g.map((x, i) => i === 1 ? x : 0); }
      const d = resolver(H, g); if (!d) break; const m = Math.max(v.norma(d.slice(0, 3))/.08, v.norma(d.slice(3))*25/.08, 1), qn = q.map((x, i) => x+d[i]/m), en = this.energia(qn, F, true);
      if (en.E < e.E-1e-9) { const mov = Math.max(...d.map((x, i) => Math.abs(x/m)*(i > 2 ? 25 : 1))); q = qn; e = en; lam = Math.max(1e-5, lam*.4); if (mov < 2e-4) break; } else { lam *= 5; if (lam > 1e6) break; }
    }
    return q;
  }
  // Qué sostiene la mordida en una posición. papel = separación que todavía marca (mm)
  medir(q, papel = .05) {
    const M = this.mover(q), P = this.P, D = new Map(), R = { der: 0, izq: 0, f: 0, x: 0, z: 0, area: 0, max: 0 }, pts = [];
    for (let i = 0; i < this.A.length; i++) { const p = apl(M, [P[i*3], P[i*3+1], P[i*3+2]]), s = this.sep(p); if (!s) continue; const t = this.T[i], a = D.get(t) || D.set(t, { fdi: t, area: 0, f: 0, prof: 0, min: 9, apoya: !!this.S[i], enfrentada: 0 }).get(t); if (s.d < 1.5) a.enfrentada += this.A[i]; if (s.d < a.min) a.min = s.d;
      if (s.d < papel) { a.area += this.A[i]; if (this.S[i]) { R.area += this.A[i]; pts.push([p[0], p[2]]); } } if (s.d < 0 && this.S[i]) { const f = K*this.A[i]*-s.d; a.f += f; a.prof = Math.max(a.prof, -s.d); R.f += f; R[p[0] < this.c[0] ? 'der' : 'izq'] += f; R.x += f*p[0]; R.z += f*p[2]; } }
    const f = R.f || 1, dientes = [...D.values()].filter(t => t.fdi), con = dientes.filter(t => t.apoya && t.area >= .25), disp = dientes.filter(t => t.apoya && t.enfrentada >= 6), post = t => t.fdi%10 > 3, centro = R.f ? [R.x/f, R.z/f] : null, margen = poligono(pts, [this.c[0], this.c[2]]);
    const criterios = [
      { id: 'lados', ok: con.some(t => t.fdi > 39 && post(t)) && con.some(t => t.fdi < 39 && post(t)), t: 'Apoyo posterior en ambos lados' },
      { id: 'reparto', ok: R.f > 0 && Math.min(R.der, R.izq)/f >= .38, t: 'Carga repartida entre derecha e izquierda', d: R.f ? `${Math.round(R.der/f*100)} % derecha, ${Math.round(R.izq/f*100)} % izquierda` : 'Sin carga' },
      { id: 'cobertura', ok: con.filter(post).length >= Math.max(2, .75*disp.filter(post).length), t: 'Contactan los posteriores que tienen antagonista', d: `${con.filter(post).length} de ${disp.filter(post).length}` },
      { id: 'base', ok: margen > 2, t: 'La fuerza cae dentro de la base de apoyo', d: margen > 0 ? `${margen.toFixed(1)} mm de margen` : 'Cae fuera: tiende a bascular' },
      { id: 'pico', ok: R.f > 0 && Math.max(...con.map(t => t.f/f), 0) <= .4, t: 'Ningún diente carga de más', d: con.length ? (t => `${t.fdi}: ${Math.round(t.f/f*100)} % de la carga`)(con.reduce((a, b) => b.f > a.f ? b : a)) : '' }];
    return { criterios, cumple: criterios.filter(c => c.ok).length, area: +R.area.toFixed(1), der: R.der/f, izq: R.izq/f, centro, margen, dientes: dientes.map(t => ({ ...t, parte: t.f/f })).sort((a, b) => a.fdi-b.fdi), sinContacto: disp.filter(t => t.area < .25).map(t => t.fdi) };
  }
  espacios(q) { // espacio libre sobre cada preparación (percentil 5, para no depender de un punto suelto)
    const M = this.mover(q), D = new Map(); for (let i = 0; i < this.Z.length; i++) if (this.Z[i]) { const s = this.sep(apl(M, [this.P[i*3], this.P[i*3+1], this.P[i*3+2]])); if (s) (D.get(this.T[i]) || D.set(this.T[i], []).get(this.T[i])).push(s.d); }
    return [...D].filter(([, l]) => l.length > 25).map(([fdi, l]) => { l.sort((a, b) => a-b); return { fdi, espacio: +l[(l.length*.05)|0].toFixed(2) }; });
  }
  // Puntos que sobran: lo que penetra cuando se exige contacto repartido
  excesos(q, umbral = .05) {
    const M = this.mover(q), P = this.P, G = new Map(), k = (i, j) => i*4096+j; for (let i = 0; i < this.A.length; i++) { if (!this.S[i]) continue; const l = [P[i*3], P[i*3+1], P[i*3+2]], s = this.sep(apl(M, l)); if (s && s.d < -umbral) G.set(k(Math.round(l[0]/PL)+1000, Math.round(l[2]/PL)+1000), { i, l, d: -s.d }); }
    const r = [], vis = new Set(); for (const [c0] of G) { if (vis.has(c0)) continue; const pila = [c0]; vis.add(c0); let a = 0, m = null; while (pila.length) { const c = pila.pop(), o = G.get(c); a += this.A[o.i]; if (!m || o.d > m.d) m = o; const i = Math.floor(c/4096), j = c%4096; for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) { const n = k(i+x, j+z); if (G.has(n) && !vis.has(n)) { vis.add(n); pila.push(n); } } } if (a >= .12) r.push({ fdi: this.T[m.i], mm: +m.d.toFixed(2), area: +a.toFixed(1), p: apl(this.iB, m.l) }); }
    return r.sort((a, b) => b.mm-a.mm).slice(0, 10);
  }
  aMatriz(q) { return mul(this.iB, mul(this.mover(q), this.B)); } // corrección en el marco del articulador
}
function poligono(pts, c) { // distancia del punto al borde de la envolvente convexa (+ dentro)
  if (pts.length < 3) return -9; const p = [...pts].sort((a, b) => a[0]-b[0] || a[1]-b[1]), cr = (o, a, b) => (a[0]-o[0])*(b[1]-o[1])-(a[1]-o[1])*(b[0]-o[0]), medio = l => { const h = []; for (const q of l) { while (h.length > 1 && cr(h.at(-2), h.at(-1), q) <= 0) h.pop(); h.push(q); } h.pop(); return h; }, h = [...medio(p), ...medio([...p].reverse())];
  let m = 99; for (let i = 0; i < h.length; i++) { const a = h[i], b = h[(i+1)%h.length], l = Math.hypot(b[0]-a[0], b[1]-a[1]); if (l > 1e-6) m = Math.min(m, cr(a, b, c)/l); } return m;
}
// Flujo completo. Devuelve la mordida registrada, la mejor posición encontrada y los excesos que impiden repartir el contacto
export function optimizar(m) {
  const q0 = m.asentar(1, undefined, true), antes = m.medir(q0), cand = [[0,0,0,0,0,0]]; for (const [x, z] of [[.3,0],[-.3,0],[0,.3],[0,-.3],[.2,.2],[-.2,.2]]) cand.push([x,-.3,z,0,0,0]); cand.push([0,-.2,0,0,.006,0], [0,-.2,0,0,-.006,0]);
  const mm = q => Math.max(Math.hypot(q[0], q[2]), Math.abs(q[1]), v.norma(q.slice(3))*25); let mejor = { q: q0, r: antes }; const apoyos = antes.dientes.filter(t => t.apoya && t.fdi%10 > 3 && t.area >= .25).map(t => t.fdi), pierde = r => apoyos.filter(f => !(r.dientes.find(t => t.fdi === f)?.area >= .25)).length;
  const punt = x => x.r.cumple*10+Math.min(5, x.r.margen)*.6+Math.min(12, x.r.area)*.15-mm(x.q)*4-pierde(x.r)*6;
  for (const c of cand) { const q = m.asentar(1, c); if (mm(q) > 1) continue; const r = m.medir(q); if (punt({ q, r }) > punt(mejor)+.05) mejor = { q, r }; }
  if (mejor.q !== q0) { const f = mejor.q; for (let t = .15; t < .95; t += .1) { const q = m.asentar(1, q0.map((x, i) => x+(f[i]-x)*t), true), r = m.medir(q); if (punt({ q, r }) > punt(mejor)+.05) mejor = { q, r }; } } // intermedias: menos movimiento y sin soltar apoyos
  const listo = r => r.cumple === 5; let ex = [], alcanza = listo(mejor.r), qx = mejor.q; if (!alcanza) for (const F of [1.6, 2.5, 4, 6.5, 10, 16]) { const q = m.asentar(F, mejor.q), r = m.medir(q), e = m.excesos(q); if (e[0]?.mm > .5 || mm(q) > 1.2) break; qx = q; ex = e; if (listo(r)) { alcanza = true; break; } }
  else ex = m.excesos(qx); // si se conserva la relación registrada y solo se cierra, qué puntos impiden repartir el contacto
  let exReg = [], regAlcanza = antes.cumple === 5; if (!regAlcanza) for (const F of [1.6, 2.5, 4, 6.5, 10, 16, 25]) { const q = m.asentar(F, q0, true), e = m.excesos(q); if (e[0]?.mm > .5) break; exReg = e; if (m.medir(q).cumple === 5) { regAlcanza = true; break; } }
  return { antes, despues: mejor.r, q: mejor.q, movimiento: mm(mejor.q), excesos: ex, alcanza, excesosRegistrada: exReg, regAlcanza, pierde: apoyos.filter(f => !(mejor.r.dientes.find(t => t.fdi === f)?.area >= .25)), espaciosAntes: m.espacios(q0), espacios: m.espacios(mejor.q) };
}
