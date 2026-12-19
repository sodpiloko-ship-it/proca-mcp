// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { v, invRigida, ajusteRigido, aplDir, tras, mul, rotEje } from './mat.js';

export const POSE0 = Object.freeze({ m:0, v:0, o:0, inclinacion:0, torque:0, giro:0 });
export const LIMITES = { m:5, v:5, o:5, inclinacion:30, torque:30, giro:30 };
export const ordenFDI = [1,2,4,3].flatMap(q => Array.from({length:8}, (_,i) =>
  10*q + (q === 1 || q === 4 ? 8-i : i+1)));
export const esSuperior = f => +f < 30;

export function marcoPieza(a) {
  const eje = i => v.uni([a[i], a[i+4], a[i+8]]);
  return { o:[a[3],a[7],a[11]], M:eje(0), V:eje(1), O:eje(2) };
}

// Ejes fijos del kit, pivote cervical. T = Tras · R_O · R_M · R_V.
export function matrizPose({o,M,V,O}, pose) {
  const p = {...POSE0,...pose}, rad = Math.PI/180;
  const d = v.sum(v.sum(v.esc(M,p.m), v.esc(V,p.v)), v.esc(O,p.o));
  const R = mul(rotEje(O,p.giro*rad), mul(rotEje(M,p.torque*rad), rotEje(V,p.inclinacion*rad)));
  return mul(tras(v.sum(o,d)), mul(R,tras(v.esc(o,-1))));
}
export const matrizPieza = (base, marco, pose) => mul(base, matrizPose(marco,pose));

const media = a => v.esc(a.reduce(v.sum),1/a.length);
export function referenciaKit({piezas}) {
  const h = (f,id) => piezas[f].puntos.find(p => p.id === id).montaje;
  const molar = f => media(['MV','DV','ML','DL'].map(id => h(f,id)));
  return { incisal:v.medio(h(31,'C'),h(41,'C')), molar_d:molar(47), molar_i:molar(37) };
}

// Umeyama: rotación óptima propia y escala por covarianza centrada / varianza.
export function similitud3(desde,hacia) {
  function puntos(x) {
    const a = Array.isArray(x) ? x : [x.incisal,x.molar_d,x.molar_i];
    if (a.length !== 3 || !(v.norma(v.cruz(v.res(a[1],a[0]),v.res(a[2],a[0]))) > 1e-9))
      throw new Error('Revisa los tres puntos de la arcada');
    return a;
  }
  const P = puntos(desde), Q = puntos(hacia), a = media(P), b = media(Q);
  const R = ajusteRigido(P,Q), D = P.map(p => v.res(p,a));
  const s = D.reduce((t,d,i) => t+v.dot(aplDir(R,d),v.res(Q[i],b)),0) /
    D.reduce((t,d) => t+v.dot(d,d),0);
  const A = R.map((x,i) => i >= 12 ? x : i%4 === 3 ? 0 : s*x);
  return mul(tras(v.res(b,aplDir(A,a))),A);
}

export function invSimilitud(M) {
  const a=M[0],b=M[1],c=M[2],d=M[4],e=M[5],f=M[6],g=M[8],h=M[9],i=M[10];
  const s2=a*(e*i-f*h)-b*(d*i-f*g)+c*(d*h-e*g);
  if (!s2) throw new Error('Escala nula');
  const R=[e*i-f*h,c*h-b*i,b*f-c*e,0,f*g-d*i,a*i-c*g,c*d-a*f,0,d*h-e*g,b*g-a*h,a*e-b*d,0,0,0,0,1].map((x,j)=>j<12?x/s2:x);
  return mul(R,tras([-M[3],-M[7],-M[11]]));
}

// Escala uniforme alrededor del pivote cervical. Mantiene válida la inversa de similitud.
export function escalarPieza(A, o, s=1) {
  if (!Number.isFinite(s) || s<.8 || s>1.2) throw new Error('Escala fuera del intervalo 80–120 %');
  if (s===1) return A;
  const Q = [s,0,0,(1-s)*o[0], 0,s,0,(1-s)*o[1], 0,0,s,(1-s)*o[2], 0,0,0,1];
  return mul(A,Q);
}
// La misma pieza del otro lado de la línea media: 11 ↔ 21, 46 ↔ 36. (`contraparte` es el nombre que usa el visor de Codex.)
export const contralateral = f => ({ 1: 2, 2: 1, 3: 4, 4: 3 })[Math.floor(f / 10)] * 10 + f % 10;

// Pose en espejo para la pieza contralateral. Los ejes locales de las dos piezas ya son espejo uno del otro, así
// que los desplazamientos llevan el mismo valor; los TRES giros cambian de signo (un espejo invierte el sentido de giro).
// Sólo se copia lo que cambió entre `antes` y `despues`; lo demás de `destino` se respeta.
const GIROS = ['inclinacion','torque','giro'];
export function reflejoPose(antes, despues, destino) {
  const r = {...POSE0,...destino};
  for (const k of Object.keys(POSE0)) {
    const x = despues?.[k] || 0;
    if ((antes?.[k] || 0) !== x) r[k] = GIROS.includes(k) && x ? -x : x;
  }
  return r;
}
export const contraparte = f => ({1:2,2:1,3:4,4:3}[Math.trunc(f/10)] || 0)*10+f%10;
