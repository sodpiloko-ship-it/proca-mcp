// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Lector DICOM para CBCT: todo ocurre en el equipo, nada se sube.
// Admite explícito/implícito little endian, big endian, RLE y JPEG sin pérdida.
const LARGO = new Set(['OB','OW','OF','OD','OL','OV','SQ','UN','UT','UC','UR','SV','UV']);

export function leerDicom(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf), t = {}, frag = [];
  let o = 0, meta = false, ts = '1.2.840.10008.1.2', le = true;
  if (String.fromCharCode(...u8.subarray(128, 132)) === 'DICM') { o = 132; meta = true; }
  else if (new TextDecoder().decode(u8.subarray(0, 400)).includes('<HPS')) throw new Error('es una malla .dcm de 3Shape, no un CBCT; expórtala como STL o PLY');
  let expl = meta;
  const str = (a, b) => new TextDecoder('latin1').decode(u8.subarray(a, b)).replace(/[\0 ]+$/, '').trim();
  function nivel(fin, prof) {
    while (o + 8 <= fin) {
      let g = dv.getUint16(o, le);
      if (prof === 0 && meta && g !== 2) { // termina el grupo 2: cambia la sintaxis
        meta = false;
        if (ts === '1.2.840.10008.1.2') expl = false;
        else { expl = true; if (ts === '1.2.840.10008.1.2.2') le = false; }
        g = dv.getUint16(o, le);
      }
      const e = dv.getUint16(o + 2, le), tag = (g * 65536 + e) >>> 0; o += 4;
      let vr = '', len;
      if (g === 0xFFFE) {
        len = dv.getUint32(o, le); o += 4;
        if (e === 0xE00D || e === 0xE0DD) return;
        if (e === 0xE000) { const f = len === 0xFFFFFFFF ? fin : o + len; nivel(f, prof + 1); if (len !== 0xFFFFFFFF) o = f; }
        continue;
      }
      if (expl) {
        vr = String.fromCharCode(u8[o], u8[o + 1]);
        if (LARGO.has(vr)) { len = dv.getUint32(o + 4, le); o += 8; } else { len = dv.getUint16(o + 2, le); o += 4; }
      } else { len = dv.getUint32(o, le); o += 4; }
      if (tag === 0x7FE00010 && prof === 0) {
        if (len !== 0xFFFFFFFF) { t.px = [o, Math.min(len, u8.length - o)]; o += len; }
        else while (o + 8 <= u8.length) { const e2 = dv.getUint16(o + 2, true), l = dv.getUint32(o + 4, true); o += 8; if (e2 === 0xE0DD) break; frag.push([o, l]); o += l; }
        continue;
      }
      if (vr === 'SQ' || len === 0xFFFFFFFF) { const f = len === 0xFFFFFFFF ? fin : o + len; nivel(f, prof + 1); if (len !== 0xFFFFFFFF) o = f; continue; }
      if (o + len > u8.length) return;
      const lista = () => str(o, o + len).split('\\').map(Number), num = () => +str(o, o + len), us = () => dv.getUint16(o, le);
      const pon = (k, f) => { if (!(k in t)) t[k] = f(); };
      switch (tag) {
        case 0x00020010: ts = str(o, o + len); break;
        case 0x00080060: pon('mod', () => str(o, o + len)); break;
        case 0x0020000E: pon('serie', () => str(o, o + len)); break;
        case 0x00280010: pon('fil', us); break;
        case 0x00280011: pon('col', us); break;
        case 0x00280002: pon('muestras', us); break;
        case 0x00280008: pon('cuadros', num); break;
        case 0x00280100: pon('bits', us); break;
        case 0x00280101: pon('usados', us); break;
        case 0x00280103: pon('signo', us); break;
        case 0x00280030: pon('esp', lista); break;
        case 0x00180050: pon('grosor', num); break;
        case 0x00180088: pon('entre', num); break;
        case 0x00200032: (t.ipps ??= []).push(lista()); break;
        case 0x00200037: pon('iop', lista); break;
        case 0x00200013: pon('inst', num); break;
        case 0x00281052: pon('b', num); break;
        case 0x00281053: pon('m', num); break;
      }
      o += len;
    }
  }
  nivel(u8.length, 0);
  Object.assign(t, { ts, le, frag, u8 });
  if (!t.fil || !t.col || (!t.px && !frag.length)) throw new Error('no contiene imagen');
  return t;
}

function pixeles(t) { // devuelve cuadro => Int32Array crudo
  const n = t.fil * t.col, by = (t.bits || 16) / 8, cq = t.cuadros || 1;
  if ((t.muestras || 1) !== 1) throw new Error('imagen a color: no es un CBCT');
  const us = t.usados || t.bits || 16, sg = x => t.signo ? (x << (32 - us)) >> (32 - us) : x;
  if (!t.frag.length) {
    const dv = new DataView(t.u8.buffer, t.u8.byteOffset + t.px[0], t.px[1]);
    if (t.px[1] < n * by * cq) throw new Error('archivo incompleto');
    return c => { const r = new Int32Array(n), o = c * n * by; for (let i = 0; i < n; i++) r[i] = sg(by === 1 ? dv.getUint8(o + i) : dv.getUint16(o + i * 2, t.le)); return r; };
  }
  const fr = t.frag.slice(1), trozo = c => {
    if (fr.length === cq) return t.u8.subarray(fr[c][0], fr[c][0] + fr[c][1]);
    if (cq !== 1) throw new Error('fragmentación comprimida no admitida');
    const r = new Uint8Array(fr.reduce((a, f) => a + f[1], 0)); let p = 0;
    for (const f of fr) { r.set(t.u8.subarray(f[0], f[0] + f[1]), p); p += f[1]; }
    return r;
  };
  if (t.ts === '1.2.840.10008.1.2.5') return c => rle(trozo(c), n, by).map(sg);
  if (/^1\.2\.840\.10008\.1\.2\.4\.(57|70)$/.test(t.ts)) return c => jpegSinPerdida(trozo(c)).map(sg);
  throw new Error(`compresión DICOM no admitida (${t.ts}): vuelve a exportar el estudio sin compresión`);
}

function rle(d, n, by) {
  const dv = new DataView(d.buffer, d.byteOffset, d.length), r = new Int32Array(n);
  for (let s = 0; s < by; s++) {
    let o = dv.getUint32(4 + s * 4, true), i = 0;
    const fin = s + 1 < dv.getUint32(0, true) ? dv.getUint32(8 + s * 4, true) : d.length;
    while (o < fin && i < n) {
      const c = dv.getInt8(o++);
      if (c >= 0) for (let k = 0; k <= c && i < n; k++, i++) r[i] = r[i] << 8 | d[o++];
      else if (c !== -128) { const x = d[o++]; for (let k = 0; k <= -c && i < n; k++, i++) r[i] = r[i] << 8 | x; }
    }
  }
  return r;
}

export function jpegSinPerdida(d) {
  let o = 2, P = 16, Y = 0, X = 0, pred = 1, pt = 0, ri = 0, T = null;
  const H = [], u = i => d[i] << 8 | d[i + 1];
  for (;;) {
    if (d[o] !== 0xFF) throw new Error('JPEG dañado');
    const m = d[o + 1], l = u(o + 2);
    if (m === 0xFF) { o++; continue; }
    if (m === 0xC3) { P = d[o + 4]; Y = u(o + 5); X = u(o + 7); if (d[o + 9] !== 1) throw new Error('JPEG a color'); }
    else if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) throw new Error('JPEG con pérdida: no sirve para medir');
    else if (m === 0xC4) {
      let q = o + 4;
      while (q < o + 2 + l) {
        const id = d[q++] & 15, cu = d.subarray(q, q + 16); q += 16;
        const t = { min: [], max: [], ptr: [], val: null }; let c = 0, k = 0;
        for (let i = 0; i < 16; i++) { t.ptr[i + 1] = k; t.min[i + 1] = c; k += cu[i]; c += cu[i]; t.max[i + 1] = cu[i] ? c - 1 : -1; c <<= 1; }
        t.val = d.subarray(q, q + k); q += k; H[id] = t;
      }
    } else if (m === 0xDD) ri = u(o + 4);
    else if (m === 0xDA) { T = H[d[o + 6] >> 4]; pred = d[o + 7]; pt = d[o + 9] & 15; o += 2 + l; break; }
    o += 2 + l;
  }
  let bb = 0, bn = 0;
  const bit = () => {
    if (!bn) { bb = d[o++]; if (bb === 0xFF) { if (d[o] === 0) o++; else { o--; bb = 0; } } bn = 8; }
    return bb >> --bn & 1;
  };
  const dif = () => {
    let c = 0;
    for (let i = 1; i <= 16; i++) {
      c = c << 1 | bit();
      if (T.max[i] >= 0 && c <= T.max[i] && c >= T.min[i]) {
        const s = T.val[T.ptr[i] + c - T.min[i]];
        if (!s) return 0;
        if (s === 16) return 32768;
        let x = 0; for (let k = 0; k < s; k++) x = x << 1 | bit();
        return x < 1 << (s - 1) ? x - (1 << s) + 1 : x;
      }
    }
    throw new Error('JPEG dañado');
  };
  const r = new Int32Array(X * Y), ini = 1 << (P - pt - 1); let cuenta = 0, reini = true;
  for (let y = 0; y < Y; y++) for (let x = 0; x < X; x++) {
    if (ri && cuenta && cuenta % ri === 0) { bn = 0; while (!(d[o] === 0xFF && d[o + 1] >= 0xD0 && d[o + 1] <= 0xD7)) o++; o += 2; reini = true; }
    const i = y * X + x, A = x ? r[i - 1] : 0, B = y ? r[i - X] : 0, C = x && y ? r[i - X - 1] : 0;
    let p;
    if (reini) { p = ini; reini = false; } else if (!y) p = A; else if (!x) p = B;
    else p = [0, A, B, C, A + B - C, A + ((B - C) >> 1), B + ((A - C) >> 1), (A + B) >> 1][pred];
    r[i] = (p + dif()) & 65535; cuenta++;
  }
  return pt ? r.map(a => a << pt) : r;
}

// Arma el volumen a partir de muchos archivos. Espacio «mm del volumen»: (i·sx, j·sy, k·sz). `lps` lo lleva al paciente.
export function armarVolumen(archivos, { maxVox = 64e6, progreso = () => {} } = {}) {
  const ok = [], mal = {};
  archivos.forEach((a, i) => {
    try { ok.push(leerDicom(a.buf)); } catch (e) { mal[e.message] = (mal[e.message] || 0) + 1; }
    if (i % 40 === 0) progreso(i / archivos.length * .4, 'Leyendo archivos');
  });
  if (!ok.length) throw new Error('No se encontró un CBCT en los archivos: ' + (Object.keys(mal)[0] || 'ninguno es DICOM'));
  const gr = new Map();
  for (const t of ok) { const k = [t.serie, t.fil, t.col, (t.iop || []).map(x => x.toFixed(2))].join('|'); if (!gr.has(k)) gr.set(k, []); gr.get(k).push(t); }
  const tam = g => g.reduce((a, t) => a + (t.cuadros || 1), 0), S = [...gr.values()].sort((a, b) => tam(b) - tam(a))[0], avisos = [];
  if (gr.size > 1) avisos.push(`Hay ${gr.size} series: se usa la más grande (${tam(S)} cortes)`);
  for (const [m, n] of Object.entries(mal)) avisos.push(`${n} archivo(s) omitido(s): ${m}`);
  const t0 = S[0], iop = t0.iop?.length === 6 ? t0.iop : [1,0,0,0,1,0], f = iop.slice(0, 3), c = iop.slice(3);
  const n = [f[1]*c[2]-f[2]*c[1], f[2]*c[0]-f[0]*c[2], f[0]*c[1]-f[1]*c[0]], dt = p => p[0]*n[0]+p[1]*n[1]+p[2]*n[2], cor = [];
  for (const t of S) {
    const px = pixeles(t), q = t.cuadros || 1, dz = t.entre || t.grosor || t.esp?.[0] || 1;
    for (let k = 0; k < q; k++) {
      const p = q > 1 ? (t.ipps?.length === q ? t.ipps[k] : t.ipps?.[0]?.map((x, i) => x + n[i]*dz*k)) : t.ipps?.[0];
      cor.push({ px: () => px(k), p, d: p ? dt(p) : (q > 1 ? k : t.inst || 0) * dz, m: t.m ?? 1, b: t.b ?? 0 });
    }
  }
  cor.sort((a, b) => a.d - b.d);
  const uni = cor.filter((x, i) => !i || Math.abs(x.d - cor[i-1].d) > 1e-3);
  if (uni.length < 8) throw new Error(`Solo hay ${uni.length} cortes: hace falta el estudio completo`);
  if (!t0.esp) avisos.push('El estudio no indica el tamaño del pixel: las medidas no son fiables');
  if (!t0.ipps) avisos.push('El estudio no indica la posición de los cortes: se usó el número de imagen');
  const ds = uni.slice(1).map((x, i) => x.d - uni[i].d).sort((a, b) => a - b), sz = ds[ds.length >> 1];
  if (ds.at(-1) > sz * 1.5) avisos.push('Faltan cortes intermedios: hay huecos en el estudio');
  const [sy, sx] = t0.esp || [.3, .3], F = Math.max(1, Math.ceil(Math.cbrt(t0.col*t0.fil*uni.length/maxVox) - 1e-6));
  const nx = Math.floor(t0.col/F), ny = Math.floor(t0.fil/F), nz = Math.floor(uni.length/F), D = new Int16Array(nx*ny*nz), ac = new Float32Array(nx*ny);
  if (F > 1) avisos.push(`Volumen reducido ${F}× para que el navegador lo maneje (${(sx*F).toFixed(2)} mm por vóxel)`);
  for (let k = 0; k < nz; k++) {
    ac.fill(0);
    for (let q = 0; q < F; q++) { const s = uni[k*F+q], p = s.px(); for (let j = 0; j < ny*F; j++) for (let i = 0; i < nx*F; i++) ac[((j/F)|0)*nx + ((i/F)|0)] += p[j*t0.col+i]*s.m + s.b; }
    const o = k*nx*ny, d = F**3;
    for (let i = 0; i < nx*ny; i++) D[o+i] = Math.max(-32768, Math.min(32767, Math.round(ac[i]/d)));
    if (k % 20 === 0) progreso(.4 + .6*k/nz, 'Armando volumen');
  }
  const p0 = uni[0].p || [0,0,0], m = (F-1)/2, o = [0,1,2].map(i => p0[i] + f[i]*sx*m + c[i]*sy*m + n[i]*sz*m);
  const recortar = F < 2 ? undefined : (lo, hi) => { const e = [sx, sy, sz], N = [t0.col, t0.fil, uni.length], a = lo.map((x, i) => Math.max(0, Math.floor(x/e[i]+m))), b = hi.map((x, i) => Math.min(N[i]-1, Math.ceil(x/e[i]+m))), w = a.map((x, i) => b[i]-x+1), C = new Int16Array(w[0]*w[1]*w[2]); for (let z = 0, q = 0; z < w[2]; z++) { const s = uni[a[2]+z], p = s.px(); for (let y = 0; y < w[1]; y++) for (let x = 0; x < w[0]; x++, q++) C[q] = Math.max(-32768, Math.min(32767, p[(a[1]+y)*t0.col+a[0]+x]*s.m+s.b)); } return { dims: w, esp: e, datos: C, org: a.map((x, i) => (x-m)*e[i]) }; };
  return { reduccion: F, recortar, dims: [nx,ny,nz], esp: [sx*F, sy*F, sz*F], datos: D, lps: [f[0],c[0],n[0],o[0], f[1],c[1],n[1],o[1], f[2],c[2],n[2],o[2], 0,0,0,1], avisos, cortes: uni.length };
}
// Paciente DICOM (izquierda, posterior, superior) → ejes del articulador (izquierda, craneal, anterior)
export const LPS_A_ART = [1,0,0,0, 0,0,1,0, 0,-1,0,0, 0,0,0,1];
