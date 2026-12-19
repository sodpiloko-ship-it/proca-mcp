// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Registro malla a malla: cuánto se movió la mandíbula entre la mordida habitual y un registro excéntrico.
import { v, mul, apl, aplDir, resolver, rotEje, tras, I4, ajusteRigido } from './mat.js';

function indice(pos, celda = 1.5) { // rejilla espacial para el vecino más cercano
  const m = new Map(), k = (a, b, c) => (a+512)*1048576+(b+512)*1024+(c+512);
  for (let i = 0; i < pos.length; i += 3) { const q = k(Math.floor(pos[i]/celda), Math.floor(pos[i+1]/celda), Math.floor(pos[i+2]/celda)); const l = m.get(q); if (l) l.push(i); else m.set(q, [i]); }
  return (p, max) => {
    const a = Math.floor(p[0]/celda), b = Math.floor(p[1]/celda), c = Math.floor(p[2]/celda), R = Math.ceil(max/celda); let md = max*max, mi = -1;
    for (let r = 0; r <= R; r++) {
      if (mi >= 0 && ((r-1)*celda)**2 > md) break;
      for (let x = -r; x <= r; x++) for (let y = -r; y <= r; y++) for (let z = -r; z <= r; z++) {
        if (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) !== r) continue;
        const l = m.get(k(a+x, b+y, c+z)); if (!l) continue;
        for (const i of l) { const d = (pos[i]-p[0])**2+(pos[i+1]-p[1])**2+(pos[i+2]-p[2])**2; if (d < md) { md = d; mi = i; } }
      }
    }
    return mi < 0 ? null : { i: mi, d: Math.sqrt(md) };
  };
}
// a, b: {pos, nor}. inicios: lista de matrices de partida (movimientos mandibulares plausibles). Devuelve M: a→b
export function registrarMallas(a, b, inicios = [I4()], { n = 1500 } = {}) {
  if (a.pos.length === b.pos.length) { // misma malla exportada en otra posición: correspondencia directa
    const P = [], Q = [], s = 3*Math.max(1, (a.pos.length/3/800)|0); for (let i = 0; i < a.pos.length; i += s) { P.push([a.pos[i],a.pos[i+1],a.pos[i+2]]); Q.push([b.pos[i],b.pos[i+1],b.pos[i+2]]); }
    const M = ajusteRigido(P, Q), e = Math.max(...P.map((p, i) => v.dist(apl(M, p), Q[i]))); if (e < .02) return { M, rms: e, usados: 1, exacto: true };
  }
  const nn = indice(b.pos), s = 3*Math.max(1, (a.pos.length/3/n)|0), P = [], N = [];
  for (let i = 0; i < a.pos.length; i += s) { P.push([a.pos[i],a.pos[i+1],a.pos[i+2]]); N.push([a.nor[i],a.nor[i+1],a.nor[i+2]]); }
  const icp = (M, rangos, salto) => {
    let res = null;
    for (const R of rangos) {
      const E = [];
      for (let i = 0; i < P.length; i += salto) { const p = apl(M, P[i]), q = nn(p, R); if (!q) continue; const nb = [b.nor[q.i],b.nor[q.i+1],b.nor[q.i+2]]; if (v.dot(nb, aplDir(M, N[i])) < .5) continue; E.push({ p, n: nb, d: v.dot(v.res([b.pos[q.i],b.pos[q.i+1],b.pos[q.i+2]], p), nb) }); }
      if (E.length < 80) return { M, rms: 99, usados: 0 };
      const m = E.map(e => Math.abs(e.d)).sort((x, y) => x-y), lim = Math.max(.05, 3*m[m.length>>1]), c = E.reduce((t, e) => v.sum(t, e.p), [0,0,0]).map(x => x/E.length), A = new Array(36).fill(0), B = new Array(6).fill(0); let k = 0, ss = 0;
      for (const e of E) { if (Math.abs(e.d) > lim) continue; const w = (1-(e.d/lim)**2)**2, f = [...v.cruz(v.res(e.p, c), e.n), ...e.n]; for (let i = 0; i < 6; i++) { B[i] += w*f[i]*e.d; for (let j = 0; j < 6; j++) A[i*6+j] += w*f[i]*f[j]; } k++; ss += e.d*e.d; }
      for (let i = 0; i < 6; i++) A[i*7] += 1e-6;
      const x = resolver(A, B); if (!x) break; const g = x.slice(0, 3), an = v.norma(g); M = mul(tras(x.slice(3)), mul(an > 1e-9 ? mul(tras(c), mul(rotEje(g, an), tras(v.esc(c, -1)))) : I4(), M));
      res = { M, rms: Math.sqrt(ss/k), usados: k/Math.ceil(P.length/salto) };
    }
    return res;
  };
  const nota = r => r.rms+(1-r.usados)*.5; let mejor = null;
  for (const I of inicios) { const r = icp(I, [3,3,2,2,1.5,1.5,1,1], 4); if (r && (!mejor || nota(r) < nota(mejor))) mejor = r; }
  return icp(mejor.M, [1.5,1,1,.6,.6,.4,.4,.3,.3,.3], 1);
}
