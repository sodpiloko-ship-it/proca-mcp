// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Matrices 4x4 por FILAS (array de 16) y álgebra mínima. Sin dependencias: corre en navegador, worker y node.
export const I4 = () => [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
export const v = {
  sum: (a, b) => [a[0]+b[0], a[1]+b[1], a[2]+b[2]],
  res: (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]],
  esc: (a, k) => [a[0]*k, a[1]*k, a[2]*k],
  dot: (a, b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2],
  cruz: (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]],
  norma: a => Math.hypot(a[0], a[1], a[2]),
  uni: a => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0]/n, a[1]/n, a[2]/n]; },
  dist: (a, b) => Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]),
  medio: (a, b) => [(a[0]+b[0])/2, (a[1]+b[1])/2, (a[2]+b[2])/2],
};
export function mul(a, b) {
  const r = new Array(16);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++)
    r[i*4+j] = a[i*4]*b[j] + a[i*4+1]*b[4+j] + a[i*4+2]*b[8+j] + a[i*4+3]*b[12+j];
  return r;
}
export const apl = (m, p) => [
  m[0]*p[0]+m[1]*p[1]+m[2]*p[2]+m[3], m[4]*p[0]+m[5]*p[1]+m[6]*p[2]+m[7], m[8]*p[0]+m[9]*p[1]+m[10]*p[2]+m[11]];
export const aplDir = (m, p) => [
  m[0]*p[0]+m[1]*p[1]+m[2]*p[2], m[4]*p[0]+m[5]*p[1]+m[6]*p[2], m[8]*p[0]+m[9]*p[1]+m[10]*p[2]];
export function invRigida(m) {
  const t = [m[3], m[7], m[11]];
  return [m[0],m[4],m[8], -(m[0]*t[0]+m[4]*t[1]+m[8]*t[2]),
          m[1],m[5],m[9], -(m[1]*t[0]+m[5]*t[1]+m[9]*t[2]),
          m[2],m[6],m[10], -(m[2]*t[0]+m[6]*t[1]+m[10]*t[2]), 0,0,0,1];
}
// Filas = ejes del marco destino expresados en el origen; p' = R (p - o)
export const deEjes = (x, y, z, o) => [
  x[0],x[1],x[2], -v.dot(x,o), y[0],y[1],y[2], -v.dot(y,o), z[0],z[1],z[2], -v.dot(z,o), 0,0,0,1];
export const tras = t => [1,0,0,t[0], 0,1,0,t[1], 0,0,1,t[2], 0,0,0,1];
export function rotEje(eje, rad) {
  const [x,y,z] = v.uni(eje), c = Math.cos(rad), s = Math.sin(rad), k = 1-c;
  return [c+x*x*k, x*y*k-z*s, x*z*k+y*s, 0, y*x*k+z*s, c+y*y*k, y*z*k-x*s, 0, z*x*k-y*s, z*y*k+x*s, c+z*z*k, 0, 0,0,0,1];
}
export const anguloRot = m => Math.acos(Math.max(-1, Math.min(1, (m[0]+m[5]+m[10]-1)/2)));
// Gauss con pivoteo; A es n×n plano por filas
export function resolver(A, b) {
  const n = b.length, M = Array.from({length:n}, (_, i) => [...A.slice(i*n, i*n+n), b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let i = c+1; i < n; i++) if (Math.abs(M[i][c]) > Math.abs(M[p][c])) p = i;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let i = 0; i < n; i++) if (i !== c) { const f = M[i][c]/M[c][c]; if (f) for (let j = c; j <= n; j++) M[i][j] -= f*M[c][j]; }
  }
  return M.map((f, i) => f[n]/f[i]);
}
// Valores/vectores propios de una simétrica n×n (Jacobi). Devuelve [{val, vec}] de mayor a menor
export function propios(S) {
  const n = S.length, A = S.map(f => [...f]), V = S.map((_, i) => S.map((__, j) => +(i === j)));
  for (let it = 0; it < 60; it++) {
    let off = 0; for (let i = 0; i < n; i++) for (let j = i+1; j < n; j++) off += A[i][j]**2;
    if (off < 1e-20) break;
    for (let p = 0; p < n; p++) for (let q = p+1; q < n; q++) {
      if (Math.abs(A[p][q]) < 1e-15) continue;
      const th = (A[q][q]-A[p][p])/(2*A[p][q]), t = Math.sign(th||1)/(Math.abs(th)+Math.sqrt(th*th+1)), c = 1/Math.sqrt(t*t+1), s = t*c;
      for (let k = 0; k < n; k++) { const a=A[k][p], b=A[k][q]; A[k][p]=c*a-s*b; A[k][q]=s*a+c*b; }
      for (let k = 0; k < n; k++) { const a=A[p][k], b=A[q][k]; A[p][k]=c*a-s*b; A[q][k]=s*a+c*b; }
      for (let k = 0; k < n; k++) { const a=V[k][p], b=V[k][q]; V[k][p]=c*a-s*b; V[k][q]=s*a+c*b; }
    }
  }
  return A.map((_, i) => ({ val: A[i][i], vec: V.map(f => f[i]) })).sort((a, b) => b.val-a.val);
}
// Rígida por mínimos cuadrados (Horn, cuaterniones): lleva P sobre Q
export function ajusteRigido(P, Q, w) {
  const n = P.length; let W = 0, cp = [0,0,0], cq = [0,0,0];
  for (let i = 0; i < n; i++) { const k = w ? w[i] : 1; W += k; for (let j = 0; j < 3; j++) { cp[j] += k*P[i][j]; cq[j] += k*Q[i][j]; } }
  cp = v.esc(cp, 1/W); cq = v.esc(cq, 1/W);
  const S = [[0,0,0],[0,0,0],[0,0,0]];
  for (let i = 0; i < n; i++) { const k = w ? w[i] : 1, a = v.res(P[i], cp), b = v.res(Q[i], cq); for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) S[r][c] += k*a[r]*b[c]; }
  const [[xx,xy,xz],[yx,yy,yz],[zx,zy,zz]] = S;
  const [w0,x,y,z] = propios([[xx+yy+zz, yz-zy, zx-xz, xy-yx],[yz-zy, xx-yy-zz, xy+yx, zx+xz],[zx-xz, xy+yx, yy-xx-zz, yz+zy],[xy-yx, zx+xz, yz+zy, zz-xx-yy]])[0].vec;
  const R = [w0*w0+x*x-y*y-z*z, 2*(x*y-w0*z), 2*(x*z+w0*y), 0, 2*(x*y+w0*z), w0*w0-x*x+y*y-z*z, 2*(y*z-w0*x), 0, 2*(x*z-w0*y), 2*(y*z+w0*x), w0*w0-x*x-y*y+z*z, 0, 0,0,0,1];
  const t = v.res(cq, aplDir(R, cp)); R[3]=t[0]; R[7]=t[1]; R[11]=t[2];
  return R;
}
export function ajusteEsfera(P) { // centro y radio por mínimos cuadrados lineales
  const A = new Array(16).fill(0), b = [0,0,0,0], c = P.reduce((s, p) => v.sum(s, p), [0,0,0]).map(x => x/P.length);
  for (const p of P) { const q = v.res(p, c), f = [2*q[0], 2*q[1], 2*q[2], 1], d = v.dot(q, q);
    for (let i = 0; i < 4; i++) { b[i] += f[i]*d; for (let j = 0; j < 4; j++) A[i*4+j] += f[i]*f[j]; } }
  const s = resolver(A, b); if (!s) return null;
  return { centro: v.sum(c, s), radio: Math.sqrt(Math.max(0, s[3]+s[0]**2+s[1]**2+s[2]**2)) };
}
