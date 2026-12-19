// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test'; import assert from 'node:assert/strict';
import { v, apl, aplDir, mul, invRigida, ajusteRigido, rotEje, tras } from '../app/js/mat.js';
import { arcadas, cbct, VERDAD } from '../app/js/sintetico.js';
import { armarVolumen, LPS_A_ART, jpegSinPerdida } from '../app/js/dicom.js';
import { normales, transformar } from '../app/js/mallas.js';
import { leerArcadas } from '../app/js/arcada.js';
import { registrarBorde, ajustarCondilo, reducir, separar, superficie, guiaEminencia } from '../app/js/volumen.js';
import { montajeCondilos } from '../app/js/motor.js';

function serieDicom(V) { // escribe la serie como archivos DICOM explícito little endian, en orden inverso
  const [nx, ny, nz] = V.dims, enc = new TextEncoder(), us = n => new Uint8Array([n&255, n>>8]), res = [];
  const tag = (g, e, vr, val) => {
    const b = typeof val === 'string' ? enc.encode(val.length%2 ? val+(vr === 'UI' ? '\0' : ' ') : val) : val, L = vr === 'OW', r = new Uint8Array((L ? 12 : 8)+b.length), d = new DataView(r.buffer);
    d.setUint16(0, g, true); d.setUint16(2, e, true); r[4] = vr.charCodeAt(0); r[5] = vr.charCodeAt(1); if (L) d.setUint32(8, b.length, true); else d.setUint16(6, b.length, true); r.set(b, L ? 12 : 8); return r;
  };
  for (let k = 0; k < nz; k++) {
    const px = new Int16Array(nx*ny); for (let i = 0; i < px.length; i++) px[i] = V.datos[k*nx*ny+i]+1000;
    const p = [new Uint8Array(128), enc.encode('DICM'), tag(2,0x10,'UI','1.2.840.10008.1.2.1'), tag(8,0x60,'CS','CT'), tag(0x20,0xe,'UI','1.2.3.4'), tag(0x20,0x13,'IS',String(nz-k)),
      tag(0x20,0x32,'DS',`0\\0\\${(k*V.esp[2]).toFixed(3)}`), tag(0x20,0x37,'DS','1\\0\\0\\0\\1\\0'), tag(0x28,2,'US',us(1)), tag(0x28,0x10,'US',us(ny)), tag(0x28,0x11,'US',us(nx)), tag(0x28,0x30,'DS',`${V.esp[1]}\\${V.esp[0]}`),
      tag(0x28,0x100,'US',us(16)), tag(0x28,0x101,'US',us(16)), tag(0x28,0x103,'US',us(1)), tag(0x28,0x1052,'DS','-1000'), tag(0x28,0x1053,'DS','1'), tag(0x7fe0,0x10,'OW',new Uint8Array(px.buffer))];
    const r = new Uint8Array(p.reduce((a, b) => a+b.length, 0)); let o = 0; for (const x of p) { r.set(x, o); o += x.length; } res.push({ nombre: `c${k}.dcm`, buf: r.buffer });
  }
  return res.reverse();
}
const A = arcadas(), C = cbct(A), V = armarVolumen(serieDicom(C));
const desfase = mul(tras([13,-7,40]), mul(rotEje([.3,1,.2], .9), tras([4,5,6]))), iD = invRigida(desfase); // el escaneo vive en su propio sistema
const S = { sup: transformar(A.sup, desfase), inf: transformar(A.inf, desfase) };

test('DICOM: ida y vuelta de la serie', () => { assert.deepEqual(V.dims, C.dims); assert.deepEqual(V.datos.slice(5e6, 5e6+500), C.datos.slice(5e6, 5e6+500)); });

test('CBCT completo: registro, cóndilos, separación y eminencia recuperan la verdad', () => {
  const arc = leerArcadas(S.sup, S.inf); assert.ok(arc.ok, arc.avisos.join());
  const ver = p => C.artAVol(apl(iD, p)), pts = Object.values(arc.puntos), clics = pts.map((p, i) => v.sum(ver(p), [[1.5,-1,1],[-1,1.5,1],[1,1,-1.5]][i])), M0 = ajusteRigido(pts, clics), regs = {};
  for (const k of ['sup', 'inf']) {
    const m = S[k], n = normales(m), P = [], N = [], salto = 3*Math.max(1, (m.pos.length/3/2500)|0);
    for (let i = 0; i < m.pos.length; i += salto) { const p = [m.pos[i],m.pos[i+1],m.pos[i+2]]; if (Math.abs(v.dot(v.res(p, arc.plano.p), arc.n)) > 5) continue; P.push(p); N.push([n[i],n[i+1],n[i+2]]); }
    const r = registrarBorde(V, P, N, M0); let e = 0; for (const p of P) e = Math.max(e, v.dist(apl(r.M, p), ver(p)));
    console.log('registro', k, 'rms', r.rms?.toFixed(3), 'error máximo real', e.toFixed(3), 'mm'); assert.ok(e < .35, `error ${e}`); regs[k] = { ...r, P };
  }
  const arriba = aplDir(mul(LPS_A_ART, V.lps), [0,0,1])[1] > 0 ? [0,0,1] : [0,0,-1], h = VERDAD.dic/2;
  const c = [-h, h].map(x => ajustarCondilo(V, v.sum(C.artAVol([x,0,0]), [1.5,-1.5,1]), arriba));
  c.forEach((q, i) => { assert.ok(!q.error, q.error); const e = v.dist(q.centro, C.artAVol([i ? h : -h,0,0])); console.log('cóndilo error', e.toFixed(3), 'radio', q.radio.toFixed(2)); assert.ok(e < .5); });
  assert.ok(Math.abs(v.dist(c[0].centro, c[1].centro)-VERDAD.dic) < .5);
  const W = reducir(V), dentro = (r, s) => r.P.map(p => v.sum(apl(r.M, p), v.esc(aplDir(r.M, arc.n), s*1.2)));
  const L = separar(W, [[...dentro(regs.sup, 1), ...c.map(q => v.sum(q.centro, v.esc(arriba, q.radio+4)))], [...dentro(regs.inf, -1), ...c.map(q => q.centro)]], 350);
  const en = p => { const a = C.artAVol(p).map((x, i) => Math.round((x-W.org[i])/W.esp[i])); return L[(a[2]*W.dims[1]+a[1])*W.dims[0]+a[0]]; };
  assert.equal(en([h,0,0]), 2); assert.equal(en([-h,0,0]), 2); assert.equal(en([h-3,-38,4]), 2); assert.equal(en([h,VERDAD.radio+6,0]), 1); assert.equal(en([-h,VERDAD.radio+6,0]), 1);
  const Art = montajeCondilos(c[0].centro, c[1].centro, null, [[h,10,-10],[h,10,60]].map(C.artAVol));
  for (const [i, g] of [[0, VERDAD.sci_d], [1, VERDAD.sci_i]]) { const r = guiaEminencia(W, L, Art, c[i].centro, 350); console.log('eminencia', r.error || `${r.sci}° (verdad ${g}°) rho ${r.rho}`); assert.ok(Math.abs(r.sci-g) < 4, `${r.sci} vs ${g}`); }
  assert.ok(superficie(W, L, 2, 350).idx.length > 3000);
});

test('JPEG sin pérdida: predictor 1, 16 bits', () => { // codificador mínimo: 17 símbolos de 5 bits
  const X = 23, Y = 17, img = Array.from({ length: X*Y }, (_, i) => (i*i*37+i*911)&4095), bits = [], pon = (x, n) => { for (let i = n-1; i >= 0; i--) bits.push(x>>i&1); };
  img.forEach((p, i) => {
    const x = i%X, y = (i/X)|0, pr = i === 0 ? 32768 : y === 0 ? img[i-1] : x === 0 ? img[i-X] : img[i-1]; let d = (p-pr)&65535; if (d > 32767) d -= 65536;
    const s = d === -32768 ? 16 : d === 0 ? 0 : 32-Math.clz32(Math.abs(d)); pon(s, 5); if (s && s < 16) pon(d < 0 ? d+(1<<s)-1 : d, s);
  });
  while (bits.length%8) bits.push(1);
  const b = []; for (let i = 0; i < bits.length; i += 8) { const x = parseInt(bits.slice(i, i+8).join(''), 2); b.push(x); if (x === 255) b.push(0); }
  const j = new Uint8Array([255,0xD8, 255,0xC3,0,11,16,0,Y,0,X,1,1,0x11,0, 255,0xC4,0,36,0, 0,0,0,0,17,0,0,0,0,0,0,0,0,0,0,0, ...Array.from({ length: 17 }, (_, i) => i), 255,0xDA,0,8,1,1,0,1,0,0, ...b, 255,0xD9]);
  assert.deepEqual([...jpegSinPerdida(j)], img);
});
