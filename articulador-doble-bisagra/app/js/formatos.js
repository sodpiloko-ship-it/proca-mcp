// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Volúmenes en un solo archivo: NRRD, NIfTI-1 y GIPL (con o sin gzip). Devuelve lo mismo que armarVolumen (dicom.js).
export const ES_VOLUMEN = /\.(nrrd|nii|gipl)(\.gz)?$/i;
const desinflar = async b => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());

export async function leerVolumen(buf, nombre = '', { maxVox = 64e6, calibrar = true } = {}) {
  let u = new Uint8Array(buf); if (u[0] === 0x1f && u[1] === 0x8b) u = await desinflar(u);
  const txt = new TextDecoder('latin1').decode(u.subarray(0, 8)); let r;
  if (txt.startsWith('NRRD')) r = await nrrd(u); else if (/\.gipl/i.test(nombre)) r = gipl(u); else if (new DataView(u.buffer, u.byteOffset).getInt32(0, true) === 348) r = nifti(u); else throw new Error('Volumen no reconocido. Se aceptan DICOM, NRRD, NIfTI y GIPL.');
  const V = orientar(r, maxVox); return calibrar ? normalizar(V) : V;
}
const LEE = { i1: 'getInt8', u1: 'getUint8', i2: 'getInt16', u2: 'getUint16', i4: 'getInt32', f4: 'getFloat32', f8: 'getFloat64' };
function datos(u, o, n, t, le, m = 1, b = 0) {
  const dv = new DataView(u.buffer, u.byteOffset+o), w = +t[1], f = LEE[t], r = new Int16Array(n); if (dv.byteLength < n*w) throw new Error('El archivo está incompleto');
  for (let i = 0; i < n; i++) r[i] = Math.max(-32768, Math.min(32767, Math.round(dv[f](i*w, le)*m+b))); return r;
}
async function nrrd(u) {
  let i = 0; while (!(u[i] === 10 && (u[i+1] === 10 || (u[i+1] === 13 && u[i+2] === 10)))) if (++i > 1e5) throw new Error('NRRD sin encabezado válido');
  const h = {}; for (const l of new TextDecoder('latin1').decode(u.subarray(0, i)).split(/\r?\n/)) { const m = /^([^#:]+):=?\s*(.*)$/.exec(l); if (m) h[m[1].trim().toLowerCase()] = m[2].trim(); }
  if (h['data file'] || h.datafile) throw new Error('Este NRRD guarda los datos en otro archivo: usa la versión .nrrd completa'); if (+h.dimension !== 3) throw new Error('Se espera un volumen de tres dimensiones');
  let d = u.subarray(i+(u[i+1] === 13 ? 3 : 2)); if (/^gz/i.test(h.encoding)) d = await desinflar(d); else if (!/^raw/i.test(h.encoding)) throw new Error(`Codificación NRRD no admitida: ${h.encoding}`);
  const t = { char: 'i1', 'signed char': 'i1', int8: 'i1', uchar: 'u1', 'unsigned char': 'u1', uint8: 'u1', short: 'i2', 'signed short': 'i2', int16: 'i2', ushort: 'u2', 'unsigned short': 'u2', uint16: 'u2', int: 'i4', int32: 'i4', float: 'f4', double: 'f8' }[h.type]; if (!t) throw new Error(`Tipo NRRD no admitido: ${h.type}`);
  const dims = h.sizes.split(/\s+/).map(Number), vs = s => [...s.matchAll(/\(([^)]+)\)/g)].map(m => m[1].split(',').map(Number)), s = (h.space || 'left-posterior-superior').toLowerCase(), g = [/^r|^ra/.test(s) ? -1 : 1, /anterior|^ra|^la/.test(s) ? -1 : 1, 1];
  const ejes = h['space directions'] ? vs(h['space directions']) : (h.spacings || '1 1 1').split(/\s+/).map((x, k) => [0,1,2].map(j => +(j === k)*x)), org = h['space origin'] ? vs(h['space origin'])[0] : [0,0,0];
  return { dims, ejes: ejes.map(e => e.map((x, k) => x*g[k])), org: org.map((x, k) => x*g[k]), datos: datos(d, 0, dims[0]*dims[1]*dims[2], t, (h.endian || 'little') === 'little'), avisos: h['space directions'] ? [] : ['El archivo no indica la orientación: confirma derecha e izquierda'] };
}
function gipl(u) {
  const v = new DataView(u.buffer, u.byteOffset), dims = [0,1,2].map(i => v.getUint16(i*2)), t = { 7: 'i1', 8: 'u1', 15: 'i2', 16: 'u2', 64: 'f4', 65: 'f8' }[v.getUint16(8)], e = [0,1,2].map(i => v.getFloat32(10+i*4)); if (!t || dims.some(d => d < 8)) throw new Error('GIPL no válido');
  return { dims, ejes: e.map((x, k) => [0,1,2].map(j => +(j === k)*x)), org: [0,0,0], datos: datos(u, 256, dims[0]*dims[1]*dims[2], t, false), avisos: ['El formato GIPL no guarda la orientación: confirma derecha e izquierda'] };
}
function nifti(u) {
  const v = new DataView(u.buffer, u.byteOffset), f = o => v.getFloat32(o, true), dims = [1,2,3].map(i => v.getInt16(40+i*2, true)), t = { 2: 'u1', 4: 'i2', 8: 'i4', 16: 'f4', 64: 'f8', 256: 'i1', 512: 'u2' }[v.getInt16(70, true)]; if (!t) throw new Error('Tipo NIfTI no admitido');
  let A; if (v.getInt16(254, true) > 0) A = [280, 296, 312].map(o => [f(o), f(o+4), f(o+8), f(o+12)]);
  else { const b = f(256), c = f(260), d = f(264), a = Math.sqrt(Math.max(0, 1-b*b-c*c-d*d)), p = [f(80), f(84), f(88)], q = f(76) < 0 ? -1 : 1, R = [[a*a+b*b-c*c-d*d, 2*(b*c-a*d), 2*(b*d+a*c)], [2*(b*c+a*d), a*a+c*c-b*b-d*d, 2*(c*d-a*b)], [2*(b*d-a*c), 2*(c*d+a*b), a*a+d*d-b*b-c*c]]; A = R.map((r, i) => [r[0]*p[0], r[1]*p[1], r[2]*p[2]*q, f(268+i*4)]); }
  const g = [-1, -1, 1]; return { dims, ejes: [0,1,2].map(k => [0,1,2].map(i => A[i][k]*g[i])), org: [0,1,2].map(i => A[i][3]*g[i]), datos: datos(u, f(108) || 352, dims[0]*dims[1]*dims[2], t, true, f(112) || 1, f(116) || 0), avisos: [] };
}
// Reordena los ejes a izquierda, posterior, superior y reduce si no cabe
function orientar({ dims, ejes, org, datos: D, avisos }, maxVox) {
  const n = ejes.map(e => Math.hypot(...e)), p = [0,1,2].map(a => ejes.map((e, i) => [Math.abs(e[a])/n[i], i]).sort((x, y) => y[0]-x[0])[0][1]); if (new Set(p).size < 3) throw new Error('La orientación del volumen es demasiado oblicua');
  const s = p.map((k, a) => Math.sign(ejes[k][a]) || 1), F = Math.max(1, Math.ceil(Math.cbrt(D.length/maxVox)-1e-6)), d = p.map(k => Math.floor(dims[k]/F)), st = [1, dims[0], dims[0]*dims[1]], S = p.map((k, a) => s[a]*st[k]), o0 = p.reduce((t, k, a) => t+(s[a] < 0 ? (dims[k]-1)*st[k] : 0), 0), R = new Int16Array(d[0]*d[1]*d[2]);
  for (let k = 0, q = 0; k < d[2]; k++) for (let j = 0; j < d[1]; j++) for (let i = 0; i < d[0]; i++, q++) { const b = o0+(k*S[2]+j*S[1]+i*S[0])*F; if (F === 1) R[q] = D[b]; else { let x = 0; for (let c = 0; c < F; c++) for (let e = 0; e < F; e++) for (let a = 0; a < F; a++) x += D[b+c*S[2]+e*S[1]+a*S[0]]; R[q] = x/F**3; } }
  const esp = p.map(k => n[k]*F), u = p.map((k, a) => ejes[k].map(x => x*s[a]/n[k])), o = org.map((x, i) => x+p.reduce((t, k, a) => t+(s[a] < 0 ? (dims[k]-1)*ejes[k][i] : 0)+u[a][i]*n[k]*(F-1)/2, 0));
  if (F > 1) avisos.push(`Volumen reducido ${F}× para que el navegador lo maneje (${esp[0].toFixed(2)} mm por vóxel)`); const V = { dims: d, esp, datos: R, lps: [u[0][0],u[1][0],u[2][0],o[0], u[0][1],u[1][1],u[2][1],o[1], u[0][2],u[1][2],u[2][2],o[2], 0,0,0,1], avisos, cortes: d[2], reduccion: F };
  // coordenadas en mm del volumen reducido; los índices originales arrancan medio bloque antes
  if (F > 1) V.recortar = (lo, hi) => { const e1 = esp.map(x => x/F), m = (F-1)/2, a = lo.map((x, i) => Math.max(0, Math.floor(x/e1[i]+m))), b = hi.map((x, i) => Math.min(dims[p[i]]-1, Math.ceil(x/e1[i]+m))), n = a.map((x, i) => b[i]-x+1), C = new Int16Array(n[0]*n[1]*n[2]), { k = 1, c = 0 } = V.cal || {}; for (let z = 0, q = 0; z < n[2]; z++) for (let y = 0; y < n[1]; y++) for (let x = 0; x < n[0]; x++, q++) C[q] = Math.min(32767, D[o0+(a[2]+z)*S[2]+(a[1]+y)*S[1]+(a[0]+x)*S[0]]*k+c); return { dims: n, esp: e1, datos: C, org: a.map((x, i) => (x-m)*e1[i]) }; };
  return V;
}
// Algunos equipos no calibran la densidad. Se lleva el aire a −1000 y el tejido blando a ~40 para que los umbrales sirvan igual.
export function normalizar(V) {
  const H = new Float64Array(1024), D = V.datos, salto = Math.max(1, D.length/3e6|0); let mn = 1e9, mx = -1e9; for (let i = 0; i < D.length; i += salto) { if (D[i] < mn) mn = D[i]; if (D[i] > mx) mx = D[i]; }
  const m = []; for (let i = 0; i < D.length; i += salto*7) m.push(D[i]); m.sort((a, b) => a-b); const tope = m[(m.length*.995)|0], an = (tope-mn)/1024 || 1; for (let i = 0; i < D.length; i += salto) { const b = (D[i]-mn)/an|0; if (b >= 0 && b < 1024) H[b]++; }
  const G = H.map((_, i) => { let s = 0; for (let k = -6; k <= 6; k++) s += H[i+k] || 0; return s; }); let a = 0; for (let i = 0; i < 400; i++) if (G[i] > G[a]) a = i; let b = a+130; for (let i = a+130; i < 1000; i++) if (G[i] > G[b]) b = i;
  const aire = mn+a*an, blando = mn+b*an; V.escala = { aire: Math.round(aire), blando: Math.round(blando) }; if (blando-aire < 60 || (Math.abs(aire+1000) < 180 && blando > -250 && blando < 350)) return V;
  const k = 1040/(blando-aire); V.cal = { k, c: -1000-aire*k }; for (let i = 0; i < D.length; i++) D[i] = Math.max(-1024, Math.min(32767, (D[i]-aire)*k-1000)); V.avisos.push('El estudio no trae densidad calibrada: se ajustó con el aire y el tejido blando'); return V;
}
