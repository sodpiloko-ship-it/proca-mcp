// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// PLANEACIÓN DE UN IMPLANTE sobre el CBCT y datos para su guía quirúrgica. Todo en mm del volumen.
// Mide y avisa; no decide. Los límites son los de uso común en implantología y la persona los puede juzgar distinto.
import { v, mul, apl, aplDir, invRigida } from './mat.js';
import { muestrear } from './volumen.js';

export const GUIA = { diametro: 4, largo: 10, camisa_exterior: 6, camisa_interior: 5, camisa_alto: 5, camisa_offset: 10, juego_camisa: .05, grosor: 2.6, holgura: .12, cobertura: 4.5, alcance: 34, encia: 2.5 };
export const MINIMO = { diente: 1.5, hueso: 1, conducto: 2 };
export const eje = g => v.uni(v.res(g.plataforma, g.apice)); // del ápice hacia la boca
export const conLargo = g => ({ ...g, apice: v.sum(g.plataforma, v.esc(eje(g), -g.largo)) });

export function cilindro(p, dir, r, h, n = 40, punta = 0) { // malla cerrada: de p hacia dir
  const a = Math.abs(dir[0]) < .8 ? [1,0,0] : [0,1,0], x = v.uni(v.cruz(a, dir)), y = v.cruz(dir, x), P = [], I = [], aro = (t, q) => { for (let i = 0; i < n; i++) { const f = i/n*2*Math.PI; P.push(...v.sum(v.sum(p, v.esc(dir, t)), v.sum(v.esc(x, q*Math.cos(f)), v.esc(y, q*Math.sin(f))))); } };
  const E = punta ? [[0, r*.55], [punta, r*.9], [punta*2, r], [h, r]] : [[0, r], [h, r]]; for (const [t, q] of E) aro(t, q); for (let k = 0; k < E.length-1; k++) for (let i = 0; i < n; i++) { const j = (i+1)%n, b = k*n; I.push(b+i, b+j, b+n+j, b+i, b+n+j, b+n+i); }
  const c = P.length/3; P.push(...p, ...v.sum(p, v.esc(dir, h))); const u = (E.length-1)*n; for (let i = 0; i < n; i++) { const j = (i+1)%n; I.push(c, j, i, c+1, u+i, u+j); } return { pos: new Float32Array(P), idx: new Uint32Array(I) };
}
export const mallaImplante = g => cilindro(g.apice, eje(g), g.diametro/2, g.largo, 40, 1.2);
export const mallaCamisa = g => cilindro(v.sum(g.plataforma, v.esc(eje(g), g.camisa_offset-g.camisa_alto)), eje(g), g.camisa_exterior/2, g.camisa_alto);

const segmento = (p, a, b) => { const d = v.res(b, a), t = Math.max(0, Math.min(1, v.dot(v.res(p, a), d)/(v.dot(d, d) || 1))); return v.dist(p, v.sum(a, v.esc(d, t))); };
// V: volumen. tang: dirección mesiodistal; afuera: hacia vestibular
export function medirImplante(V, g, tang, afuera) {
  const e = eje(g), r = g.diametro/2, t = v.uni(v.res(tang, v.esc(e, v.dot(tang, e)))), o0 = v.cruz(e, t), o = v.dot(o0, afuera) < 0 ? v.esc(o0, -1) : o0, hueso = {}, en = (h, d) => v.sum(g.plataforma, v.sum(v.esc(e, -h), d));
  const grosor = (h, dir) => { let ult = 0, vacio = 0; for (let q = r; q < r+9; q += .2) { if (muestrear(V, en(h, v.esc(dir, q))) > 250) { ult = q-r+.2; vacio = 0; } else if ((vacio += .2) > 1.6 && q > r+2) break; } return ult; };
  for (const [n, d] of [['vestibular', o], ['lingual', v.esc(o, -1)]]) { const l = []; for (let h = 1; h <= g.largo-.5; h += .5) l.push(Math.min(...[-.35, 0, .35].map(q => grosor(h, v.uni(v.sum(d, v.esc(t, q))))))); hueso[n] = { cresta: +Math.min(...l.slice(0, 4)).toFixed(1), minimo: +Math.min(...l).toFixed(1) }; }
  let den = 0, n = 0; for (let h = .5; h < g.largo; h += .5) for (let a = 0; a < 24; a++) { const f = a/12*Math.PI, x = muestrear(V, en(h, v.sum(v.esc(t, (r+.4)*Math.cos(f)), v.esc(o, (r+.4)*Math.sin(f))))); n++; den += x; }
  const res = { hueso, densidad_media: Math.round(den/n) };
  if (g.canal?.length) { let m = 99; for (let h = 0; h <= g.largo; h += .25) { const p = en(h, [0,0,0]); if (g.canal.length === 1) m = Math.min(m, v.dist(p, g.canal[0])); for (let i = 1; i < g.canal.length; i++) m = Math.min(m, segmento(p, g.canal[i-1], g.canal[i])); } res.conducto = +(m-r-1.25).toFixed(1); } // radio medio del conducto
  for (const k of ['mesial', 'distal']) if (g.vecinos?.[k]) { const p = g.vecinos[k], h = Math.max(0, Math.min(g.largo, v.dot(v.res(g.plataforma, p), e))); res[k] = +(v.dist(p, en(h, [0,0,0]))-r).toFixed(1); }
  const av = []; for (const k of ['mesial', 'distal']) if (res[k] !== undefined && res[k] < MINIMO.diente) av.push(`Queda a ${res[k]} mm del diente ${k}; lo habitual es dejar al menos ${MINIMO.diente} mm.`);
  if (res.conducto !== undefined && res.conducto < MINIMO.conducto) av.push(`Queda a ${res.conducto} mm del conducto dentario; lo habitual es dejar al menos ${MINIMO.conducto} mm.`);
  for (const k of ['vestibular', 'lingual']) if (hueso[k].minimo < MINIMO.hueso) av.push(`El hueso ${k} baja a ${hueso[k].minimo} mm de grosor.`);
  if (g.arcada === 'inferior' && !g.canal?.length) av.push('Falta marcar el conducto dentario.'); if (!g.vecinos?.mesial || !g.vecinos?.distal) av.push('Marca la cara de los dientes vecinos para medir el espacio.');
  return { ...res, avisos: av };
}
// Tramo entre los vecinos, medido desde la plataforma a lo largo del arco (tang apunta a mesial)
export const espacio = (g, tang) => { const a = k => g.vecinos?.[k] ? v.dot(v.res(g.vecinos[k], g.plataforma), tang) : null, m = a('mesial'), d = a('distal'); return [(d ?? -7)+.7, (m ?? 6)-.7]; };
// reg: escaneo→volumen de la arcada; n: normal oclusal (en el volumen) que sale de esa arcada hacia la boca
export function datosGuia(g, { reg, n, tang, coronaMin = -6, plano, deCBCT }) {
  const y = v.uni(n), z0 = v.uni(v.res(tang, v.esc(y, v.dot(tang, y)))), x = v.cruz(y, z0), z = z0, o = plano, G = [...x, -v.dot(x, o), ...y, -v.dot(y, o), ...z, -v.dot(z, o), 0, 0, 0, 1], q = p => apl(G, p), p = q(g.plataforma);
  return { M: mul(G, reg), vol_a_guia: G, plataforma: p, eje: aplDir(G, eje(g)), tangente: aplDir(G, tang), extraer: g.extraer ? espacio(g, tang) : null, altura_encia: p[1]+g.encia, altura_min: coronaMin, barra: [-13, 13], de_cbct: !!deCBCT, ...Object.fromEntries(['alcance', 'grosor', 'holgura', 'cobertura', 'camisa_exterior', 'camisa_alto', 'camisa_offset', 'juego_camisa'].map(k => [k, g[k]])) };
}
// Corte que contiene el eje del implante: dir = hacia dónde se abre el corte
export function corte(V, g, dir, ancho = 30, alto = 34, e = .2) {
  const a = eje(g), d = v.uni(v.res(dir, v.esc(a, v.dot(dir, a)))), W = Math.round(ancho/e), H = Math.round(alto/e), c = v.sum(g.plataforma, v.esc(a, -g.largo/2+3)), D = new Uint8ClampedArray(W*H*4); for (let j = 0, q = 0; j < H; j++) for (let i = 0; i < W; i++, q += 4) { const x = (muestrear(V, v.sum(c, v.sum(v.esc(d, (i-W/2)*e), v.esc(a, (H/2-j)*e))))+500)/9.5; D[q] = D[q+1] = D[q+2] = x; D[q+3] = 255; }
  return { img: new ImageData(D, W, H), aPx: p => { const r = v.res(p, c); return [W/2+v.dot(r, d)/e, H/2-v.dot(r, a)/e, v.norma(v.res(v.res(r, v.esc(d, v.dot(r, d))), v.esc(a, v.dot(r, a))))]; }, e };
}
export { invRigida };
