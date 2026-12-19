// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Lectura automática de las dos arcadas en oclusión: plano oclusal, hacia dónde es anterior, incisal, molares y
// posición aproximada de cada diente. Solo geometría, sin IA. Es el punto de partida, no un diagnóstico.
import { v, resolver } from './mat.js';

export function normalArea(m) { // suma de normales por área; en un escaneo abierto apunta hacia oclusal
  const { pos, idx } = m; let s = [0,0,0], tot = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i]*3, b = idx[i+1]*3, c = idx[i+2]*3;
    const ux=pos[b]-pos[a], uy=pos[b+1]-pos[a+1], uz=pos[b+2]-pos[a+2], wx=pos[c]-pos[a], wy=pos[c+1]-pos[a+1], wz=pos[c+2]-pos[a+2];
    const nx=uy*wz-uz*wy, ny=uz*wx-ux*wz, nz=ux*wy-uy*wx;
    s[0]+=nx; s[1]+=ny; s[2]+=nz; tot+=Math.hypot(nx,ny,nz);
  }
  return { n: s, frac: v.norma(s)/(tot||1) };
}
const centro = m => { const c=[0,0,0], p=m.pos, n=p.length/3; for (let i=0;i<p.length;i+=3){c[0]+=p[i];c[1]+=p[i+1];c[2]+=p[i+2];} return c.map(x=>x/n); };
const base = n => { const a = Math.abs(n[0])<0.8?[1,0,0]:[0,1,0], x = v.uni(v.cruz(a,n)); return [x, v.cruz(n,x), n]; };
const cuantil = (a, q) => { const b = [...a].sort((x,y)=>x-y); return b[Math.max(0,Math.min(b.length-1,Math.floor(q*(b.length-1))))]; };

function mapas(sup, inf, n, o, paso) { // alturas: techo de la inferior y piso de la superior
  const [x,y,z] = base(n), U = new Map(), L = new Map(), clave = (a,b)=>(a+5000)*10000+(b+5000);
  const pon = (m, M, mayor) => { const p = m.pos; for (let i=0;i<p.length;i+=3) {
    const d=[p[i]-o[0],p[i+1]-o[1],p[i+2]-o[2]], k=clave(Math.floor(v.dot(d,x)/paso),Math.floor(v.dot(d,y)/paso)), h=v.dot(d,z), a=M.get(k);
    if (a===undefined || (mayor ? h>a : h<a)) M.set(k,h); } };
  pon(inf, L, true); pon(sup, U, false);
  return { U, L, aPunto: (k,h) => { const a=Math.floor(k/10000)-5000, b=k%10000-5000; return v.sum(o, v.sum(v.sum(v.esc(x,(a+.5)*paso), v.esc(y,(b+.5)*paso)), v.esc(z,h))); } };
}
function planoDe(pts) { // plano robusto por mínimos cuadrados con recorte
  let P = pts, o, n;
  for (let it=0; it<4; it++) {
    o = P.reduce((s,p)=>v.sum(s,p),[0,0,0]).map(x=>x/P.length);
    const S=[0,0,0,0,0,0]; for (const p of P){const d=v.res(p,o);S[0]+=d[0]*d[0];S[1]+=d[0]*d[1];S[2]+=d[0]*d[2];S[3]+=d[1]*d[1];S[4]+=d[1]*d[2];S[5]+=d[2]*d[2];}
    // vector propio menor por iteración inversa
    const t=(S[0]+S[3]+S[5])*1e-6, A=[S[0]+t,S[1],S[2],S[1],S[3]+t,S[4],S[2],S[4],S[5]+t]; n=[.3,.5,.8];
    for (let k=0;k<30;k++){ const r=resolver(A,n); if(!r) break; n=v.uni(r); }
    const d = pts.map(p=>Math.abs(v.dot(v.res(p,o),n))), lim = Math.max(0.6, 2*cuantil(d,.5)); P = pts.filter((_,i)=>d[i]<lim);
  }
  return { p:o, n };
}

// Anchos mesiodistales medios inferiores (mm): para estimar qué diente toca. Se muestra siempre con «≈».
const ANCHOS = [5.3, 5.7, 6.8, 7.0, 7.1, 11.4, 10.8, 10.5];

export function leerArcadas(sup, inf) {
  const avisos = [], nu = normalArea(sup), nl = normalArea(inf), cu = centro(sup), cl = centro(inf);
  let n = nu.frac>0.12 && nl.frac>0.12 ? v.uni(v.res(v.uni(nl.n), v.uni(nu.n))) : v.uni(v.res(cu, cl));
  if (v.dot(n, v.res(cu, cl)) < 0) { if (nu.frac<=0.12||nl.frac<=0.12) n = v.esc(n,-1); else avisos.push('La superior y la inferior parecen intercambiadas: revisa los archivos'); }
  const o = v.medio(cu, cl); let interfaz = [], plano = null;
  for (const [paso, lim] of [[1,2.5],[0.7,1.5],[0.5,1.2]]) {
    const m = mapas(sup, inf, n, o, paso), pts = [];
    for (const [k,h] of m.L) { const u = m.U.get(k); if (u!==undefined && Math.abs(u-h)<lim) pts.push(m.aPunto(k,(u+h)/2)); }
    if (pts.length < 25) break;
    const pl = planoDe(pts); if (v.dot(pl.n,n)<0) pl.n = v.esc(pl.n,-1);
    if (v.dot(pl.n,n) < 0.8) break; // plano absurdo: pocos contactos alineados
    n = pl.n; plano = pl; interfaz = pts;
  }
  if (!plano) { avisos.push('Las arcadas no están en oclusión (casi no hay zonas cercanas entre sí): carga la mordida alineada'); plano = { p:o, n }; }
  // puntos de la inferior a la altura del plano: bordes y cúspides
  const [x,y] = base(n), Q=[], alt=[];
  for (let i=0;i<inf.pos.length;i+=9) { const p=[inf.pos[i],inf.pos[i+1],inf.pos[i+2]], d=v.res(p,plano.p), h=v.dot(d,n); if (h>-2.5&&h<4) { Q.push([v.dot(d,x),v.dot(d,y)]); alt.push(h); } }
  for (const p of interfaz) { const d=v.res(p,plano.p); Q.push([v.dot(d,x),v.dot(d,y)]); alt.push(0); }
  // dirección anterior: la parábola w = c + b·u − k·u² que mejor explica la herradura
  let mejor = null; const salto = Math.max(1, Math.floor(Q.length/2500)), q = Q.filter((_,i)=>i%salto===0);
  const prueba = ang => {
    const c=Math.cos(ang), s=Math.sin(ang), E=q.map(p=>[p[0]*c+p[1]*s, -p[0]*s+p[1]*c]); let pts=E, sol=null, err=0;
    for (let it=0; it<3; it++) {
      const A=new Array(9).fill(0), b=[0,0,0]; for (const [u,w] of pts){const f=[1,u,u*u];for(let i=0;i<3;i++){b[i]+=f[i]*w;for(let j=0;j<3;j++)A[i*3+j]+=f[i]*f[j];}}
      sol=resolver(A,b); if(!sol) return null;
      // distancia aproximada a la curva (no solo vertical)
      const r=E.map(([u,w])=>Math.abs(w-sol[0]-sol[1]*u-sol[2]*u*u)/Math.hypot(1,sol[1]+2*sol[2]*u)); err=cuantil(r,.8); pts=E.filter((_,i)=>r[i]<=Math.max(err,1));
    }
    return { ang, k:-sol[2], b:sol[1], c:sol[0], err };
  };
  for (let g=0; g<360; g+=5) { const r=prueba(g*Math.PI/180); if (r&&r.k>0.008&&r.k<0.15&&(!mejor||r.err<mejor.err)) mejor=r; }
  if (!mejor) { avisos.push('No se reconoce la forma de herradura: coloca los tres puntos a mano'); return { ok:false, plano, n, avisos, confianza:0 }; }
  for (let d=-4; d<=4; d++) { const r=prueba(mejor.ang+d*Math.PI/180); if (r&&r.k>0.008&&r.err<mejor.err) mejor=r; }
  const c=Math.cos(mejor.ang), s=Math.sin(mejor.ang), lat=v.sum(v.esc(x,c),v.esc(y,s)), ant=v.sum(v.esc(x,-s),v.esc(y,c));
  // ant debe cumplir X(izq) = n × ant
  const izq = v.cruz(n, ant), sg = Math.sign(v.dot(izq, lat)), k=mejor.k, u0=mejor.b/(2*k), w0=mejor.c+k*u0*u0;
  const R = Q.map(([a,b])=>[a*c+b*s, -a*s+b*c]), hacia = (u,w,h)=>v.sum(plano.p, v.sum(v.sum(v.esc(lat,u),v.esc(ant,w)),v.esc(n,h)));
  const fr=[]; R.forEach(([u,w],i)=>{ if (Math.abs(u-u0)<2.5 && Math.abs(w-w0)<7) fr.push([alt[i],u,w]); });
  let inc; if (fr.length>5) { fr.sort((a,b)=>b[0]-a[0]); const t=fr.slice(0,Math.max(5,fr.length*.08|0)); inc=hacia(u0, t.reduce((a,b)=>a+b[2],0)/t.length, t.reduce((a,b)=>a+b[0],0)/t.length); }
  else { inc=hacia(u0,w0,0); avisos.push('No hay dientes en la línea media: el punto incisal es una estimación'); }
  const lado = S => { const z=[]; R.forEach(([u,w],i)=>{ if ((u-u0)*S>8) z.push([w,u,alt[i]]); }); if (z.length<30) return null; const lim=cuantil(z.map(a=>a[0]),.03), t=z.filter(a=>a[0]<lim+4); return hacia(cuantil(t.map(a=>a[1]),.5), lim+2, 0); };
  let mi=lado(sg), md=lado(-sg);
  const espejo = p => { const d=v.res(p,inc), l=v.dot(d,lat); return v.sum(p, v.esc(lat,-2*l)); };
  if (!mi&&!md) { avisos.push('No hay sectores posteriores reconocibles'); return { ok:false, plano, n, avisos, confianza:0 }; }
  if (!mi||!md) { avisos.push(`No se reconoce el sector posterior ${mi?'derecho':'izquierdo'}: se usó el espejo del otro lado`); if(!mi) mi=espejo(md); else md=espejo(mi); }
  const avD=v.dot(v.res(inc,md),ant), avI=v.dot(v.res(inc,mi),ant);
  if (Math.abs(avD-avI)>9) avisos.push(`Los sectores posteriores terminan a distinta altura (${Math.abs(avD-avI).toFixed(0)} mm): revisa línea media y dientes ausentes`);
  let conf = 1; conf -= Math.min(.4, Math.max(0,(mejor.err-3)/10)); conf -= Math.min(.2, Math.abs(avD-avI)/60); if (interfaz.length<150) conf -= .25; conf -= .1*avisos.length;
  return { ok:true, plano, n, anterior:ant, izquierda:izq, puntos:{ incisal:inc, molar_d:md, molar_i:mi }, curva:{ lat:v.esc(lat,sg), ant, u0:u0*sg, w0, k }, interfaz:interfaz.length, error_forma:mejor.err, confianza:Math.max(.05,Math.min(1,conf)), avisos };
}
// Diente leído por la IA más cercano, en proporción a su tamaño (un molar llega más lejos de su centro que un premolar)
const RADIO = { 1: 2.8, 2: 3, 3: 3.6, 4: 3.7, 5: 3.8, 6: 5.6, 7: 5.4, 8: 5.2 };
export function dienteLeido(dientes, p, limite = 1.6) {
  let m = null, d = limite; for (const t of dientes) { const x = v.dist(t.p, p)/RADIO[t.fdi%10]; if (x < d) { d = x; m = t; } }
  if (!m) return null; const n = m.fdi%10; return { fdi: m.fdi, estado: m.estado, rel: d, leido: true, lado: m.fdi > 39 ? 'derecho' : 'izquierdo', sector: n < 3 ? 'incisivos' : n === 3 ? 'canino' : n < 6 ? 'premolares' : 'molares' };
}
// Diente aproximado (FDI inferior) para un punto en coordenadas del ESCANEO
export function dienteAprox(arc, p) {
  if (!arc?.curva) return null; const { lat, ant, u0, w0, k } = arc.curva, d=v.res(p, arc.plano.p), a=v.dot(d,lat)-u0, w=v.dot(d,ant)-w0;
  let u=a; for (let i=0;i<12;i++){ const g=(u-a)+(-k*u*u-w)*(-2*k*u), h=1+6*k*k*u*u+2*k*w; u-=Math.max(-4,Math.min(4,g/Math.max(.3,h))); }
  const t=2*k*Math.abs(u), L=(t*Math.sqrt(1+t*t)+Math.asinh(t))/(4*k); let s=0;
  for (let i=0;i<8;i++){ s+=ANCHOS[i]; if (L<s||i===7) return { fdi:(u>0?30:40)+i+1, lado:u>0?'izquierdo':'derecho', sector:i<2?'incisivos':i===2?'canino':i<5?'premolares':'molares' }; }
}
