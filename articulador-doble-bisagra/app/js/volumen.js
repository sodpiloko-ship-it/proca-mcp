// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Medición sobre el CBCT: registro de escaneos por borde, cóndilos, separación de la mandíbula y guía de la eminencia.
import { v, mul, apl, aplDir, invRigida, ajusteEsfera, resolver, rotEje, tras } from './mat.js';

export function muestrear(V, p) { // trilineal, en mm del volumen
  const [nx, ny, nz] = V.dims, x = p[0]/V.esp[0], y = p[1]/V.esp[1], z = p[2]/V.esp[2], i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
  if (!(i >= 0 && j >= 0 && k >= 0 && i < nx-1 && j < ny-1 && k < nz-1)) return -1000;
  const a = x-i, b = y-j, c = z-k, q = k*nx*ny + j*nx + i, D = V.datos, s = nx*ny;
  return (1-c)*((1-b)*((1-a)*D[q] + a*D[q+1]) + b*((1-a)*D[q+nx] + a*D[q+nx+1]))
       + c*((1-b)*((1-a)*D[q+s] + a*D[q+s+1]) + b*((1-a)*D[q+s+nx] + a*D[q+s+nx+1]));
}

// REGISTRO POR BORDE: cada punto del escaneo busca, a lo largo de su normal, dónde cae la densidad en el CBCT.
// No depende de un umbral. pts/nor en coordenadas del escaneo; M0 = escaneo→volumen aproximada (3 puntos).
export function registrarBorde(V, pts, nor, M0, { rangos = [4, 3, 2, 1.5, 1, 1, .8, .8], progreso = () => {} } = {}) {
  let M = M0, res = { error: 'No se pudo registrar' };
  for (let it = 0; it < rangos.length; it++) {
    const rg = rangos[it], paso = Math.max(.1, rg/16), E = [];
    for (let i = 0; i < pts.length; i++) {
      const p = apl(M, pts[i]), n = aplDir(M, nor[i]), f = []; let mw = 0, g0 = 0, kk = -1;
      for (let d = -rg-paso; d <= rg+paso+1e-9; d += paso) f.push(muestrear(V, v.sum(p, v.esc(n, d))));
      const gr = k => (f[k-1]-f[k+1])/(2*paso);
      for (let k = 1; k < f.length-1; k++) { const g = gr(k), w = g*(1-.35*Math.abs(-rg-paso+k*paso)/rg); if (w > mw) { mw = w; g0 = g; kk = k; } }
      if (g0 < 250) continue;
      let d = -rg-paso+kk*paso;
      if (kk > 1 && kk < f.length-2) { const a = gr(kk-1), c = gr(kk+1), q = a-2*g0+c; if (q < 0) d += paso*Math.max(-.5, Math.min(.5, (a-c)/(2*q))); }
      E.push({ p, n, d, g: g0 });
    }
    if (E.length < Math.max(60, pts.length*.1)) return { M, error: 'El escaneo no coincide con ninguna superficie del CBCT: revisa los tres puntos' };
    const ab = E.map(e => Math.abs(e.d)).sort((a, b) => a-b), med = ab[ab.length>>1], lim = Math.max(.15, 2.5*med);
    const c = E.reduce((s, e) => v.sum(s, e.p), [0,0,0]).map(x => x/E.length), A = new Array(36).fill(0), b = new Array(6).fill(0);
    let n = 0, ss = 0;
    for (const e of E) {
      if (Math.abs(e.d) > lim) continue;
      const w = Math.min(1, e.g/1500)*(1-(e.d/lim)**2)**2, f = [...v.cruz(v.res(e.p, c), e.n), ...e.n];
      for (let i = 0; i < 6; i++) { b[i] += w*f[i]*e.d; for (let j = 0; j < 6; j++) A[i*6+j] += w*f[i]*f[j]; }
      n++; ss += e.d*e.d;
    }
    for (let i = 0; i < 6; i++) A[i*7] += 1e-6;
    const x = resolver(A, b); if (!x) return { M, error: 'Geometría insuficiente para registrar' };
    const g = x.slice(0, 3), an = v.norma(g), G = an > 1e-9 ? mul(tras(c), mul(rotEje(g, an), tras(v.esc(c, -1)))) : tras([0,0,0]);
    M = mul(tras(x.slice(3)), mul(G, M)); res = { rms: Math.sqrt(ss/n), mediana: med, usados: n/pts.length };
    progreso((it+1)/rangos.length);
  }
  return { M, ...res };
}

// CÓNDILO: desde un clic dentro de la cabeza, busca el borde óseo superior y ajusta una esfera
export function ajustarCondilo(V, clic, arriba) {
  let c = clic, r = null; const dirs = [], N = 500;
  for (let i = 0; i < N; i++) { const y = 1-(i+.5)/N*1.25, a = i*2.39996, s = Math.sqrt(Math.max(0, 1-y*y)); dirs.push([s*Math.cos(a), y, s*Math.sin(a)]); }
  const x = v.uni(v.cruz(arriba, [.3,.2,.9])), z = v.cruz(x, arriba);
  for (let it = 0; it < 8; it++) {
    const P = [];
    for (const d0 of dirs) {
      const d = v.sum(v.sum(v.esc(x, d0[0]), v.esc(arriba, d0[1])), v.esc(z, d0[2])); let mg = 180, md = null;
      for (let t = 2; t <= 10; t += .25) {
        const g = (muestrear(V, v.sum(c, v.esc(d, t-.35))) - muestrear(V, v.sum(c, v.esc(d, t+.35))))/.7;
        if (g > mg*1.15) { mg = g; md = t; } else if (md !== null && t-md > 1.5) break;
      }
      if (md) P.push(v.sum(c, v.esc(d, md)));
    }
    if (P.length < 40) return { error: 'No se distingue la cabeza del cóndilo en ese punto: haz clic más al centro' };
    let Q = P;
    for (let k = 0; k < 5; k++) {
      const a = ajusteEsfera(Q); if (!a) break; r = a;
      const e = P.map(p => Math.abs(v.dist(p, r.centro)-r.radio)), m = [...e].sort((p, q) => p-q)[e.length>>1];
      Q = P.filter((_, i) => e[i] < Math.max(.35, 2*m)); r.desvio = m;
    }
    if (!r || v.dist(r.centro, clic) > 8) return { error: 'El ajuste se alejó del punto marcado: haz clic en el centro del cóndilo' };
    const mov = v.dist(r.centro, c); c = r.centro; if (mov < .05) break;
  }
  return r.radio < 2.5 || r.radio > 11 ? { error: `El radio ajustado (${r.radio.toFixed(1)} mm) no corresponde a un cóndilo: repite el punto` } : r;
}

export function reducir(V, mm = .7) {
  const F = V.esp.map(e => Math.max(1, Math.round(mm/e))), [nx, ny] = V.dims, d = V.dims.map((n, i) => Math.floor(n/F[i])), D = new Int16Array(d[0]*d[1]*d[2]), n = F[0]*F[1]*F[2];
  for (let k = 0, q = 0; k < d[2]; k++) for (let j = 0; j < d[1]; j++) for (let i = 0; i < d[0]; i++, q++) {
    let s = 0; for (let c = 0; c < F[2]; c++) for (let b = 0; b < F[1]; b++) for (let a = 0; a < F[0]; a++) s += V.datos[((k*F[2]+c)*ny + j*F[1]+b)*nx + i*F[0]+a];
    D[q] = s/n;
  }
  return { dims: d, esp: V.esp.map((e, i) => e*F[i]), datos: D, org: V.esp.map((e, i) => e*(F[i]-1)/2) };
}

// SEPARACIÓN cráneo (1) / mandíbula (2): inundación simultánea desde semillas, de lo más denso a lo menos denso.
// El espacio articular es poco denso, así que las dos regiones se encuentran justo ahí.
export function separar(W, semillas, umbral) {
  const [nx, ny, nz] = W.dims, D = W.datos, s = nx*ny, E = new Uint8Array(nx*ny*nz), B = Array.from({ length: 128 }, () => []), niv = x => Math.max(0, Math.min(127, ((x-umbral)/24)|0));
  const ix = p => { const a = p.map((c, i) => Math.round((c-W.org[i])/W.esp[i])); return a.some((c, i) => c < 1 || c >= W.dims[i]-1) ? -1 : a[2]*s + a[1]*nx + a[0]; };
  semillas.forEach((L, e) => { for (const p of L) { const q = ix(p); if (q >= 0 && !E[q] && D[q] > umbral) { E[q] = e+1; B[niv(D[q])].push(q); } } });
  let n = 127; const ve = [1, -1, nx, -nx, s, -s];
  while (n >= 0) {
    const q = B[n].pop(); if (q === undefined) { n--; continue; }
    const i = q%nx, j = ((q/nx)|0)%ny, k = (q/s)|0; if (i < 1 || j < 1 || k < 1 || i >= nx-1 || j >= ny-1 || k >= nz-1) continue;
    for (const d of ve) { const w = q+d; if (!E[w] && D[w] > umbral) { E[w] = E[q]; const m = niv(D[w]); B[m].push(w); if (m > n) n = m; } }
  }
  return E;
}

const AR = [[0,1],[2,3],[4,5],[6,7],[0,2],[1,3],[4,6],[5,7],[0,4],[1,5],[2,6],[3,7]];
// Superficie suave (surface nets). Sin etiquetas: todo lo más denso que iso. Con etiquetas: solo esa región.
export function superficie(W, E, etiqueta, iso) {
  const [nx, ny, nz] = W.dims, s = nx*ny, D = W.datos, id = new Int32Array(nx*ny*nz).fill(-1), P = [], I = [], c = new Float32Array(8), of = [0, 1, nx, nx+1, s, s+1, s+nx, s+nx+1];
  const val = E ? q => D[q] > iso && E[q] !== etiqueta ? iso-600 : D[q] : q => D[q];
  for (let k = 0; k < nz-1; k++) for (let j = 0; j < ny-1; j++) for (let i = 0; i < nx-1; i++) {
    const q = k*s+j*nx+i; let m = 0;
    for (let t = 0; t < 8; t++) { c[t] = val(q+of[t]); if (c[t] > iso) m |= 1<<t; }
    if (m === 0 || m === 255) continue;
    let x = 0, y = 0, z = 0, n = 0;
    for (const [a, b] of AR) {
      if (((m>>a)&1) === ((m>>b)&1)) continue;
      const t = (iso-c[a])/(c[b]-c[a]); x += (a&1)+t*((b&1)-(a&1)); y += (a>>1&1)+t*((b>>1&1)-(a>>1&1)); z += (a>>2)+t*((b>>2)-(a>>2)); n++;
    }
    id[q] = P.length/3; P.push((i+x/n)*W.esp[0]+W.org[0], (j+y/n)*W.esp[1]+W.org[1], (k+z/n)*W.esp[2]+W.org[2]);
  }
  const cara = (a, b, c2, d, g) => { if (a < 0 || b < 0 || c2 < 0 || d < 0) return; if (g) I.push(a,b,c2,a,c2,d); else I.push(a,c2,b,a,d,c2); };
  for (let k = 1; k < nz-1; k++) for (let j = 1; j < ny-1; j++) for (let i = 1; i < nx-1; i++) {
    const q = k*s+j*nx+i, a = val(q) > iso;
    if (a !== val(q+1) > iso) cara(id[q-nx-s], id[q-s], id[q], id[q-nx], a);
    if (a !== val(q+nx) > iso) cara(id[q-1-s], id[q-1], id[q], id[q-s], a);
    if (a !== val(q+s) > iso) cara(id[q-1-nx], id[q-nx], id[q], id[q-1], a);
  }
  return { pos: new Float32Array(P), idx: new Uint32Array(I) };
}

// GUÍA DE LA EMINENCIA: perfil óseo de la fosa en el plano parasagital del cóndilo y trayectoria del centro del cóndilo
// rodando bajo él con el espacio articular constante. A = volumen→articulador (solo importa su orientación).
export function guiaEminencia(W, E, A, centro, umbral, largo = 10) {
  const iA = invRigida(A), o = apl(A, centro), [nx, ny] = W.dims, Z = [], Y = [];
  const craneo = p => { const a = p.map((c, i) => Math.round((c-W.org[i])/W.esp[i])); if (a.some((c, i) => c < 0 || c >= W.dims[i])) return false; const q = (a[2]*ny+a[1])*nx+a[0]; return E[q] === 1 && W.datos[q] > umbral; };
  const val = p => muestrear(W, v.res(p, W.org));
  for (let z = -6; z <= largo+6; z += .5) {
    const ys = [];
    for (let x = -3; x <= 3; x++) for (let y = -9; y < 22; y += .2) {
      if (!craneo(apl(iA, [o[0]+x, o[1]+y, o[2]+z]))) continue;
      let yy = y; for (let h = y-.8; h <= y+.4; h += .1) if (val(apl(iA, [o[0]+x, o[1]+h, o[2]+z])) > umbral) { yy = h; break; }
      ys.push(yy); break;
    }
    if (ys.length >= 3) { ys.sort((a, b) => a-b); Z.push(z); Y.push(ys[ys.length>>1]); }
  }
  if (Z.length < 12) return { error: 'No se distingue el techo de la fosa: el CBCT puede no incluir la articulación completa' };
  const cen = (z, r) => { let m = 1e9; for (let i = 0; i < Z.length; i++) { const d = Z[i]-z; if (Math.abs(d) < r) m = Math.min(m, Y[i]-Math.sqrt(r*r-d*d)); } return m; };
  let a = 2, b = 20; for (let i = 0; i < 40; i++) { const r = (a+b)/2; if (cen(0, r) > 0) a = r; else b = r; }
  const rho = (a+b)/2; if (rho < 3 || rho > 16) return { error: 'La distancia entre cóndilo y fosa no es coherente: revisa el punto del cóndilo' };
  const C = [[0, 0]]; for (let z = .5; z <= largo; z += .5) { const y = cen(z, rho); if (y > 1e8) break; C.push([z, y]); }
  const S = C.map((p, i) => i === 0 ? p : [p[0], (C[i-1][1]+p[1]*2+(C[i+1]?.[1] ?? p[1]))/4]);
  let ac = 0, f = S.at(-1); for (let i = 1; i < S.length; i++) { ac += v.norma([S[i][0]-S[i-1][0], S[i][1]-S[i-1][1], 0]); if (ac >= 5) { f = S[i]; break; } }
  return { curva: S.map(p => p.map(x => +x.toFixed(2))), sci: +(Math.atan2(-f[1], f[0])*180/Math.PI).toFixed(1), rho: +rho.toFixed(2), perfil: Z.map((z, i) => [z, +Y[i].toFixed(2)]) };
}

// Propone los dos cóndilos: sigue el hueso desde los dientes inferiores y toma el extremo alto de la parte de atrás de cada rama.
// M = volumen→articulador aproximada (montaje promedio); sup/inf: puntos dentro de los dientes. La persona confirma.
export function buscarCondilos(V, W, M, sup, inf, umbral = 350) {
  const L = V.lps, arriba = v.uni([L[8], L[9], L[10]]), [nx, ny, nz] = W.dims, D = W.datos, s = nx*ny, craneo = [...sup], Q = [];
  for (let k = 1, q = s; k < nz-1; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, q++) if (D[q] > umbral+250 && (i+j+k)%3 === 0) { const p = [i*W.esp[0]+W.org[0], j*W.esp[1]+W.org[1], k*W.esp[2]+W.org[2]]; if (M[4]*p[0]+M[5]*p[1]+M[6]*p[2]+M[7] > 24) craneo.push(p); }
  const E = separar(W, [craneo, inf], umbral), r = {}; for (let q = 0; q < E.length; q++) if (E[q] === 2) { const i = q%nx, j = (q/nx|0)%ny, k = q/s|0, p = [i*W.esp[0]+W.org[0], j*W.esp[1]+W.org[1], k*W.esp[2]+W.org[2]]; Q.push([...apl(M, p), p]); }
  for (const [l, sg] of [['d', -1], ['i', 1]]) {
    const R = Q.filter(p => p[0]*sg > 30 && p[0]*sg < 75 && p[1] > -45); r[l] = null; if (R.length < 300) continue; const z = R.map(p => p[2]).sort((a, b) => a-b), zt = z[z.length*.02|0], T = R.filter(p => p[2] < zt+17); let y = -99; for (const p of T) if (p[1] > y) y = p[1]; const C = T.filter(p => p[1] > y-7); if (C.length < 20) continue;
    const m = C.reduce((t, p) => v.sum(t, p[3]), [0, 0, 0]).map(x => x/C.length); let best = null; for (const d of [[0,0,0], [0,-2,0], [0,2,0], [2,0,0], [-2,0,0], [0,0,2], [0,0,-2]]) { const a = ajustarCondilo(V, v.sum(m, aplDir(invRigida(M), d)), arriba); if (!a.error && v.dist(a.centro, m) < 6 && (!best || a.desvio < best.desvio)) best = a; }
    r[l] = best ? { ...best, seguro: best.desvio < .7 } : { centro: m, radio: 5, desvio: 9, seguro: false };
  }
  if (r.d && r.i) { const a = apl(M, r.d.centro), b = apl(M, r.i.centro); r.desnivel = +Math.hypot(a[1]-b[1], a[2]-b[2]).toFixed(1); r.distancia = +v.dist(a, b).toFixed(1); }
  return r;
}
