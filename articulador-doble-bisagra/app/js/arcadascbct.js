// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// ARCADAS DESDE EL CBCT: encuentra el plano donde muerden los dientes, separa superior e inferior y devuelve dos mallas
// en milímetros del volumen. Como ya viven en el mismo espacio que los cóndilos, no hay que registrarlas.
import { v } from './mat.js';
import { muestrear, reducir, superficie } from './volumen.js';


const TOPE = 3000; // el metal no debe mandar sobre el esmalte
// Plano oclusal. Entre dos dientes que muerden hay un hueco delgado con esmalte arriba y abajo; en ningún otro lugar de la
// cabeza hay muchos de esos huecos alineados en un mismo plano. Se buscan todos y se ajusta el plano que más reúne.
export function planoDientes(V) {
  const W = reducir(V, .5), L = V.lps, arriba = v.uni([L[8], L[9], L[10]]), izq = v.uni([L[0], L[1], L[2]]), ant = v.esc(v.uni([L[4], L[5], L[6]]), -1), [nx, ny, nz] = W.dims, D = W.datos, m = [], vox = W.esp[0]*W.esp[1]*W.esp[2], h = W.esp[2];
  for (let i = 0; i < D.length; i += 5) if (D[i] > 900) m.push(D[i]); if (m.length < 500) throw new Error('No se distinguen dientes en este CBCT'); m.sort((x, y) => x-y);
  const T = Math.min(2100, Math.max(1250, m[Math.max(0, m.length-(16000/vox/5|0))])), P = [], s = nx*ny, gMin = Math.max(1, Math.round(.5/h)), gMax = Math.round(4/h), cap = Math.max(1, Math.round(1/h));
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { let fin = -99, largo = 0, mn = 9e9; for (let k = 0; k < nz; k++) { const x = D[k*s+j*nx+i]; if (x > T) { const g = k-fin-1; if (!largo || g > 0) { if (g >= gMin && g <= gMax && mn < T*.55) { let e = 0; while (k+e < nz && D[(k+e)*s+j*nx+i] > T) e++; if (e >= cap && P.ult >= cap) P.push([i*W.esp[0]+W.org[0], j*W.esp[1]+W.org[1], (fin+k)/2*h+W.org[2]]); } largo = 0; } largo++; fin = k; P.ult = largo; mn = 9e9; } else { if (x < mn) mn = x; if (fin === k-1) P.ult = largo; largo = 0; } } P.ult = 0; }
  if (P.length < 60) throw new Error('No se ve el espacio entre las dos arcadas: los dientes no están en oclusión o el metal lo tapa');
  let sem = 12345; const az = () => (sem = (Math.imul(sem, 1103515245)+12345) & 0x7fffffff)/0x7fffffff; let mejor = { n: 0 }; const cerca = (c, p) => Math.abs(v.dot(v.res(p, c), izq)) < 38 && Math.abs(v.dot(v.res(p, c), ant)) < 38, Q = P.filter((_, i) => i%Math.max(1, P.length/2500|0) === 0);
  const reune = (c, n, l, lim) => { const r = []; for (const p of l) if (Math.abs(v.dot(v.res(p, c), n)) < lim && cerca(c, p)) r.push(p); return r; };
  for (let it = 0; it < 5000; it++) { const p = Q[az()*Q.length|0], q = Q[az()*Q.length|0], r = Q[az()*Q.length|0], c = v.esc(v.sum(v.sum(p, q), r), 1/3); if (![p, q, r].every(x => cerca(c, x))) continue; let n = v.cruz(v.res(q, p), v.res(r, p)); if (v.norma(n) < 150) continue; n = v.uni(n); if (v.dot(n, arriba) < 0) n = v.esc(n, -1); if (v.dot(n, arriba) < .87 || Math.abs(v.dot(n, izq)) > .21) continue; const I = reune(c, n, Q, 1.1); if (I.length <= mejor.n) continue; const l = I.map(x => v.dot(v.res(x, c), izq)); if (Math.max(...l)-Math.min(...l) < 30) continue; mejor = { n: I.length, c, nor: n }; }
  if (mejor.n < 25) throw new Error('No se distinguen dos arcadas enfrentadas en este CBCT'); let { c, nor: n } = mejor;
  for (const lim of [1.6, 1.3, 1.1, 1.1]) { const I = reune(c, n, P, lim), o = v.esc(I.reduce((t, p) => v.sum(t, p), [0,0,0]), 1/I.length); let a = 0, b = 0, d = 0, e = 0, f = 0; for (const p of I) { const q = v.res(p, o), x = v.dot(q, izq), z = v.dot(q, ant), y = v.dot(q, arriba); a += x*x; b += x*z; d += z*z; e += x*y; f += z*y; } const t = a*d-b*b; if (Math.abs(t) < 1e-6) break; n = v.uni(v.res(arriba, v.sum(v.esc(izq, (e*d-f*b)/t), v.esc(ant, (f*a-e*b)/t)))); c = o; }
  const I = reune(c, n, P, 1.3), x = I.map(p => v.dot(v.res(p, c), izq)).sort((p, q) => p-q), z = I.map(p => v.dot(v.res(p, c), ant)).sort((p, q) => p-q), e = l => (l[l.length*.02|0]+l[l.length*.98|0])/2;
  return { p: c, n, centro: v.sum(c, v.sum(v.esc(izq, e(x)), v.esc(ant, e(z)))), ant, izq, nitidez: +(I.length/reune(c, n, P, 6).length).toFixed(2), huecos: I.length };
}

// Rejilla alineada al plano oclusal: x izquierda, y hacia la superior, z adelante
function recorte(V, pl, paso, alto) {
  const y = pl.n, x = v.uni(v.res(pl.izq, v.esc(y, v.dot(pl.izq, y)))), z = v.cruz(x, y), c = v.res(pl.centro, v.esc(y, v.dot(v.res(pl.centro, pl.p), y))), d = [Math.round(80/paso), Math.round(2*alto/paso), Math.round(76/paso)], o = v.sum(c, v.sum(v.esc(x, -40), v.sum(v.esc(y, -alto), v.esc(z, -38)))), D = new Int16Array(d[0]*d[1]*d[2]);
  let U = V, u = [0,0,0]; if (V.recortar) { const E = []; for (const a of [0, 1]) for (const b of [0, 1]) for (const e of [0, 1]) E.push(v.sum(o, v.sum(v.esc(x, a*80), v.sum(v.esc(y, b*2*alto), v.esc(z, e*76))))); U = V.recortar([0,1,2].map(i => Math.min(...E.map(p => p[i]))-1), [0,1,2].map(i => Math.max(...E.map(p => p[i]))+1)); u = U.org; } // resolución original solo donde hay dientes
  for (let k = 0, q = 0; k < d[2]; k++) for (let j = 0; j < d[1]; j++) { const b = v.res(v.sum(o, v.sum(v.esc(y, j*paso), v.esc(z, k*paso))), u); for (let i = 0; i < d[0]; i++, q++) D[q] = Math.min(TOPE, muestrear(U, [b[0]+x[0]*i*paso, b[1]+x[1]*i*paso, b[2]+x[2]*i*paso])); }
  return { dims: d, esp: [paso, paso, paso], org: [0,0,0], datos: D, aV: p => v.sum(o, v.sum(v.esc(x, p[0]), v.sum(v.esc(y, p[1]), v.esc(z, p[2])))) };
}
// Reparto de lo denso entre superior (1) e inferior (2), como una corriente: entra por las coronas superiores y sale por las
// inferiores. El voltaje solo cae donde el paso se estrecha o pierde densidad: el contacto. La punta de un incisivo que baja por
// delante del inferior (sobremordida) no lleva corriente y conserva el voltaje de su propio diente.
function repartir(G, iso, alto) {
  const [nx, ny, nz] = G.dims, h = G.esp[0], s = nx*ny, f = Math.max(1, Math.round(.5/h)), d = G.dims.map(n => Math.ceil(n/f)), t = d[0]*d[1], N = t*d[2], A = new Float32Array(N), C = new Uint8Array(N);
  for (let k = 0, q = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, q++) { const c = (k/f|0)*t+(j/f|0)*d[0]+(i/f|0); A[c] += G.datos[q]; C[c]++; }
  const id = new Int32Array(N).fill(-1), L = [], H = h*f; for (let q = 0; q < N; q++) { A[q] /= C[q]; const i = q%d[0], j = (q/d[0]|0)%d[1], k = q/t|0; if (A[q] > iso-150 && i && j && k && i < d[0]-1 && j < d[1]-1 && k < d[2]-1) { id[q] = L.length; L.push(q); } }
  const n = L.length, ve = [1, d[0], t], con = x => ((Math.max(0, Math.min(1250, x)-iso+150)/(1400-iso))**2)+.004 /* por encima de la dentina todo conduce igual: solo cuenta lo angosto del paso */, W = new Float32Array(n*3), V = new Int32Array(n*6).fill(-1), F = new Uint8Array(n), x = new Float32Array(n).fill(.5), diag = new Float32Array(n);
  for (let a = 0; a < n; a++) { const q = L[a], y = ((q/d[0]|0)%d[1]+.5)*H-alto; if (y > 6.2 && y < 11.2) { F[a] = 1; x[a] = 1; } else if (y < -6.2 && y > -11.2) { F[a] = 1; x[a] = 0; } for (let e = 0; e < 3; e++) { const b = id[q+ve[e]]; if (b < 0) continue; const w = con(Math.min(A[q], A[L[b]], 2350)); W[a*3+e] = w; V[a*6+e] = b; V[b*6+3+e] = a; diag[a] += w; diag[b] += w; } }
  const peso = (a, e) => e < 3 ? W[a*3+e] : W[V[a*6+e]*3+e-3], mul = (p, r) => { for (let a = 0; a < n; a++) { if (F[a]) { r[a] = 0; continue; } let z = diag[a]*p[a]; for (let e = 0; e < 6; e++) { const b = V[a*6+e]; if (b >= 0) z -= peso(a, e)*p[b]; } r[a] = z; } };
  let r = new Float32Array(n), z = new Float32Array(n), p = new Float32Array(n), q = new Float32Array(n), rz = 0; mul(x, r); for (let a = 0; a < n; a++) { r[a] = -r[a]; z[a] = diag[a] ? r[a]/diag[a] : 0; p[a] = z[a]; rz += r[a]*z[a]; }
  const r0 = rz; for (let it = 0; it < 500 && rz > r0*1e-7; it++) { mul(p, q); let pq = 0; for (let a = 0; a < n; a++) pq += p[a]*q[a]; if (!pq) break; const al = rz/pq; let nu = 0; for (let a = 0; a < n; a++) { if (F[a]) continue; x[a] += al*p[a]; r[a] -= al*q[a]; z[a] = diag[a] ? r[a]/diag[a] : 0; nu += r[a]*z[a]; } const be = nu/rz; rz = nu; for (let a = 0; a < n; a++) p[a] = F[a] ? 0 : z[a]+be*p[a]; }
  // a la resolución fina, interpolando el voltaje para que el corte no quede escalonado
  const E = new Uint8Array(nx*ny*nz), vol = (i, j, k) => { const a = id[k*t+j*d[0]+i]; return a === undefined || a < 0 ? null : x[a]; };
  for (let k = 0, g = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, g++) { if (G.datos[g] <= iso) continue; const a = (i+.5)/f-.5, b = (j+.5)/f-.5, c = (k+.5)/f-.5, i0 = Math.floor(a), j0 = Math.floor(b), k0 = Math.floor(c); let su = 0, w = 0; for (let m = 0; m < 8; m++) { const ii = i0+(m&1), jj = j0+(m>>1&1), kk = k0+(m>>2); if (ii < 0 || jj < 0 || kk < 0 || ii >= d[0] || jj >= d[1] || kk >= d[2]) continue; const y = vol(ii, jj, kk); if (y === null) continue; const u = ((m&1) ? a-i0 : 1-a+i0)*((m>>1&1) ? b-j0 : 1-b+j0)*((m>>2) ? c-k0 : 1-c+k0)+1e-4; su += u*y; w += u; } if (w) E[g] = su/w > .5 ? 1 : 2; }
  return E;
}
function mayor(E, e, dims, D) { // conserva los cuerpos grandes que tienen esmalte; descarta migajas y la rama de la mandíbula
  const [nx, ny, nz] = dims, s = nx*ny, vis = new Uint8Array(E.length), L = []; for (let q = 0; q < E.length; q++) { if (E[q] !== e || vis[q]) continue; const l = [q]; vis[q] = 1; for (let m = 0; m < l.length; m++) { const p = l[m], i = p%nx; for (const d of [1, -1, nx, -nx, s, -s]) { const w = p+d; if (w < 0 || w >= E.length || (d === 1 && i === nx-1) || (d === -1 && !i)) continue; if (E[w] === e && !vis[w]) { vis[w] = 1; l.push(w); } } } L.push(l); }
  const mx = Math.max(0, ...L.map(l => l.length)); for (const l of L) { let es = 0; for (const q of l) if (D[q] > 1750) es++; if (l.length < mx*.02 || es < l.length*.015) for (const q of l) E[q] = 0; }
}
export function arcadasDesdeCBCT(V, { iso = 950, alto = 15, paso, progreso = () => {} } = {}) {
  progreso(.05, 'Buscando el plano donde muerden los dientes'); const pl = planoDientes(V), h = paso || Math.max(.25, Math.min(.35, V.esp[0]/(V.reduccion || 1))), G = recorte(V, pl, h, alto); progreso(.35, 'Separando superior e inferior'); const E = repartir(G, iso, alto), [nx, ny, nz] = G.dims, s = nx*ny, D = G.datos, r = {}; mayor(E, 1, G.dims, D); mayor(E, 2, G.dims, D);
  const Z = new Uint32Array(nz); let n1 = 0; for (let q = 0; q < D.length; q++) if (E[q] && D[q] > 1900 && Math.abs((q/nx|0)%ny*h-alto) < 7) { Z[q/s|0]++; n1++; } let zc = 0; for (let k = 0, a = 0; k < nz; k++) { a += Z[k]; if (a > n1*.004) { zc = k-Math.round(4/h); break; } } if (zc > 0) E.fill(0, 0, zc*s); if (zc > 0) for (let q = 0; q < zc*s; q++) D[q] = -1000; // termina detrás del último diente
  const y0 = alto/h, fondo = Math.round(10.5/h);
  for (const [n, e, sg] of [['superior', 1, 1], ['inferior', 2, -1]]) { progreso(e === 1 ? .6 : .8, `Dibujando la arcada ${n}`);
    const F = new Int16Array(D.length).fill(-600), hueso = iso-350; // de la raíz hacia la base se rellena: no interesan conductos ni médula
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { let lleno = false; for (let t = 0; t < ny; t++) { const j = sg > 0 ? t : ny-1-t, q = k*s+j*nx+i, prof = (j-y0)*sg; if (E[q] === e) lleno = true; if (E[q] === 3-e) { F[q] = Math.min(iso-200, D[q]-iso); continue; } F[q] = lleno && prof > fondo ? Math.max(D[q], iso+600) : E[q] === e ? D[q] : D[q] > iso ? iso-300 : D[q]; if (!lleno && prof > fondo && D[q] > hueso && j > 0 && k > 0) F[q] = Math.min(D[q], iso-1); } }
    cavidades(F, iso, G.dims); const m = superficie({ ...G, datos: F }, null, 0, iso), p = m.pos; for (let i = 0; i < p.length; i += 3) p.set(G.aV([p[i], p[i+1], p[i+2]]), i); if (m.idx.length < 3000) throw new Error(`No se pudo formar la arcada ${n}: ajusta la densidad de los dientes`); r[n] = suelta(m); }
  return { ...r, plano: { p: pl.p, n: pl.n }, nitidez: pl.nitidez, paso: h };
}
function cavidades(F, iso, [nx, ny, nz]) { // pulpa y huecos internos: lo que no se alcanza desde fuera se rellena
  const s = nx*ny, A = new Uint8Array(F.length), l = []; const mete = q => { if (!A[q] && F[q] <= iso) { A[q] = 1; l.push(q); } }; for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (!i || !j || !k || i === nx-1 || j === ny-1 || k === nz-1) mete(k*s+j*nx+i);
  while (l.length) { const q = l.pop(), i = q%nx, j = (q/nx|0)%ny, k = q/s|0; if (i) mete(q-1); if (i < nx-1) mete(q+1); if (j) mete(q-nx); if (j < ny-1) mete(q+nx); if (k) mete(q-s); if (k < nz-1) mete(q+s); } for (let q = 0; q < F.length; q++) if (!A[q] && F[q] <= iso) F[q] = iso+600;
}
function suelta({ pos, idx }) { // quita islas (<4 % de las caras)
  const n = pos.length/3, P = new Int32Array(n).map((_, i) => i), r = x => { while (P[x] !== x) x = P[x] = P[P[x]]; return x; }; for (let i = 0; i < idx.length; i += 3) { const a = r(idx[i]); P[r(idx[i+1])] = a; P[r(idx[i+2])] = a; } const C = new Map(); for (let i = 0; i < idx.length; i += 3) { const a = r(idx[i]); C.set(a, (C.get(a) || 0)+1); }
  const mx = Math.max(...C.values()), id = new Int32Array(n).fill(-1), p = [], t = []; for (let i = 0; i < idx.length; i += 3) if (C.get(r(idx[i])) > mx*.04) for (let k = 0; k < 3; k++) { const a = idx[i+k]; if (id[a] < 0) { id[a] = p.length/3; p.push(pos[a*3], pos[a*3+1], pos[a*3+2]); } t.push(id[a]); } return { pos: new Float32Array(p), idx: new Uint32Array(t) };
}
