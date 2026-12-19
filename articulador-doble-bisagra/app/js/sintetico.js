// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Caso sintético con verdad conocida: arcadas procedurales + CBCT simulado. Sin datos de pacientes.
// Lo usan las pruebas y el botón «Caso de demostración».
import { v, mul, apl, invRigida, rotEje, tras } from './mat.js';

const K = .019, INF = [5.3, 5.7, 6.8, 7.0, 7.1, 11.4, 10.8], SUP = [8.4, 6.6, 7.6, 7.0, 6.8, 10.0, 9.6];
export const VERDAD = { dic: 104, sci_d: 38, sci_i: 30, radio: 5.2, espacio: 2, fondo: [0, -52, 80] };

function arco(sup) { // dientes sobre la parábola: centro, tangente y ancho
  const T = [], k = sup ? K*.93 : K, w = sup ? 2.2 : 0;
  for (const S of [-1, 1]) {
    let L = 0, u = 0, ac = 0; const en = x => { while (ac < x) { ac += .02*Math.hypot(1, 2*k*u); u += .02; } return u; };
    (sup ? SUP : INF).forEach((a, i) => { const q = en(L+a/2), t = v.uni([1, 0, -2*k*S*q]); T.push({ x: S*q, z: w-k*q*q, tx: t[0], tz: t[2], a, i }); L += a; });
  }
  return T;
}
const GROSOR = [3, 3, 3.8, 4.2, 4.2, 5.2, 5.2];
const CUSP = { pre: [[0, .45, 0], [0, -.5, -.7]], mol: [[-.45, .5, 0], [.45, .5, -.1], [-.45, -.5, -.4], [.45, -.5, -.4]] };
function altura(T, x, z) { // relieve oclusal; b > 0 es vestibular
  let h = -9;
  for (const d of T) {
    const dx = x-d.x, dz = z-d.z, t = (dx*d.tx+dz*d.tz)/(d.a/2), b = (-dx*d.tz+dz*d.tx)/GROSOR[d.i];
    if (Math.abs(t) > 1.02 || Math.abs(b) > 1.02) continue;
    const f = Math.max(0, 1-Math.abs(t)**4-Math.abs(b)**4)**.35; let o;
    if (d.i < 2) o = -3.2*Math.abs(b)**1.4;
    else if (d.i === 2) o = 1-2.6*Math.hypot(t, b);
    else { o = -2.1; for (const [a, c, e] of CUSP[d.i < 5 ? 'pre' : 'mol']) o = Math.max(o, e-2.3*Math.hypot(t-a, b-c)); }
    h = Math.max(h, -9+(9+o)*f);
  }
  return h;
}
export function arcadas(paso = .25) {
  const TL = arco(false), TU = arco(true), X = 34, Z0 = -48, Z1 = 8, nx = Math.round(2*X/paso)+1, nz = Math.round((Z1-Z0)/paso)+1;
  const L = new Float32Array(nx*nz), U = new Float32Array(nx*nz), g = [];
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const x = -X+i*paso, z = Z0+j*paso, q = j*nx+i; L[q] = altura(TL, x, z); U[q] = -altura(TU, x, z);
    if (L[q] > -5 && U[q] < 5) g.push(U[q]-L[q]);
  }
  g.sort((a, b) => a-b); const mn = g[8];
  const malla = (H, invertir, sube) => {
    const pos = [], idx = [], id = new Int32Array(nx*nz).fill(-1), dentro = q => Math.abs(H[q]) < 8.99;
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const q = j*nx+i; let c = dentro(q);
      if (!c) for (const [a, b] of [[1,0],[-1,0],[0,1],[0,-1]]) { const ii = i+a, jj = j+b; if (ii >= 0 && jj >= 0 && ii < nx && jj < nz && dentro(jj*nx+ii)) c = true; }
      if (c) { id[q] = pos.length/3; pos.push(-X+i*paso, H[q]+sube, Z0+j*paso); }
    }
    for (let j = 0; j < nz-1; j++) for (let i = 0; i < nx-1; i++) {
      const a = id[j*nx+i], b = id[j*nx+i+1], c = id[(j+1)*nx+i], d = id[(j+1)*nx+i+1]; if (a < 0 || b < 0 || c < 0 || d < 0) continue;
      if (invertir) idx.push(a,b,c,b,d,c); else idx.push(a,c,b,b,c,d);
    }
    return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
  };
  const G = mul(tras(VERDAD.fondo), rotEje([1,0,0], 8*Math.PI/180)); // al marco verdadero del articulador
  const mover = m => { for (let i = 0; i < m.pos.length; i += 3) m.pos.set(apl(G, [m.pos[i], m.pos[i+1], m.pos[i+2]]), i); return m; };
  return { sup: mover(malla(U, true, -mn)), inf: mover(malla(L, false, 0)), HL: L, HU: U, G, dim: { X, Z0, nx, nz, paso, mn } };
}
// Superficie inferior de la fosa (altura y sobre el centro del cóndilo): cavidad esférica, pendiente y tubérculo
const fosa = (z, ang) => {
  const r = VERDAD.radio+VERDAD.espacio, a = ang*Math.PI/180, zt = r*Math.sin(a), zc = zt+9;
  if (z < -r*.95) return 2.2; if (z <= zt) return Math.sqrt(r*r-z*z);
  return z < zc ? r*Math.cos(a)-(z-zt)*Math.tan(a) : r*Math.cos(a)-9*Math.tan(a)+(z-zc)*.5;
};
export function cbct(A, { esp = .5, semilla = 7 } = {}) { // cabeza ligeramente inclinada dentro del equipo
  const giro = mul(rotEje([1,0,0], .07), rotEje([0,1,0], -.05)), giroI = invRigida(giro), o = [-68, -92, -28], d = [136, 142, 134].map(x => Math.round(x/esp)), [nx, ny, nz] = d;
  const D = new Int16Array(nx*ny*nz), h = VERDAD.dic/2, iG = invRigida(A.G), { X, Z0, nx: gx, nz: gz, paso, mn } = A.dim, caps = [];
  let s = semilla; const az = () => (s = (Math.imul(s, 1103515245)+12345)&0x7fffffff)/0x7fffffff;
  for (const S of [-1, 1]) caps.push([[S*h,-4,-1],[S*(h-3),-38,4],5], [[S*(h-3),-38,4],[S*27,-66,36],6.5], [[S*27,-66,36],[S*18,-70,62],6.5], [[S*18,-70,62],[0,-72,74],6.5]);
  const seg = (p, a, b) => { const ab = v.res(b, a), t = Math.max(0, Math.min(1, v.dot(v.res(p, a), ab)/v.dot(ab, ab))); return v.dist(p, v.sum(a, v.esc(ab, t))); }, sua = x => Math.max(0, Math.min(1, .5+x/.7));
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { // i→izquierda, j→posterior, k→craneal
    const p = apl(giroI, [o[0]+i*esp, o[1]+k*esp, 106-j*esp]), [x, y, z] = p;
    let val = (x/64)**2+((y+25)/82)**2+((z-38)/62)**2 < 1 ? 40 : -1000;
    const q = apl(iG, p), a = Math.round((q[0]+X)/paso), b = Math.round((q[2]-Z0)/paso);
    if (a >= 0 && b >= 0 && a < gx && b < gz) {
      const l = A.HL[b*gx+a], u = A.HU[b*gx+a]; if (Math.abs(q[1]) < 9) val = -1000;
      if (l > -8.9 && q[1] > -20) val += (1900-val)*sua(l-q[1]);
      if (u < 8.9 && q[1] < 20) val += (1900-val)*sua(q[1]-(u-mn));
    }
    let m = -9;
    if (y < 8) { for (const c of caps) m = Math.max(m, c[2]-seg(p, c[0], c[1])); for (const S of [-1, 1]) m = Math.max(m, VERDAD.radio-v.dist(p, [S*h,0,0])); }
    if (m > -1) val = Math.max(val, val+(900-val)*sua(m));
    for (const [S, g] of [[-1, VERDAD.sci_d], [1, VERDAD.sci_i]]) if (Math.abs(x-S*h) < 10 && z > -11 && z < 22) { const f = fosa(z, g), e = Math.min(y-f, f+9-y, 10-Math.abs(x-S*h)); if (e > -1) val = Math.max(val, val+(1000-val)*sua(e*.8)); }
    if (Math.abs(x) < 24 && z > 28 && z < 80 && y > -34 && y < -26) val = Math.max(val, 800);
    D[(k*ny+j)*nx+i] = val+(az()+az()+az()-1.5)*70;
  }
  return { dims: d, esp: [esp,esp,esp], datos: D, lps: [1,0,0,o[0], 0,1,0,-106, 0,0,1,o[1], 0,0,0,1], avisos: [], cortes: nz, artAVol: p => { const q = apl(giro, p); return [q[0]-o[0], 106-q[2], q[1]-o[1]]; } };
}
