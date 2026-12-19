// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { v, apl, mul, tras, rotEje, anguloRot, I4, resolver, ajusteRigido } from './mat.js';

export function zona(puntos,extra) {
  const min=[Infinity,Infinity,Infinity], max=min.map(x=>-x);
  for (const p of puntos) for (let k=0;k<3;k++) {
    min[k]=Math.min(min[k],p[k]-extra);
    max[k]=Math.max(max[k],p[k]+extra);
  }
  return {min,max,centro:v.medio(min,max),radio:v.dist(min,max)/2};
}

function pie({a,b,c,ab,ac,normal},p) {
  const u=v.res(p,a), h=v.dot(u,normal);
  const q=v.res(p,v.esc(normal,h));
  if (v.dot(v.cruz(ab,u),normal)>=0 && v.dot(v.cruz(u,ac),normal)>=0 &&
      v.dot(v.cruz(v.res(c,b),v.res(p,b)),normal)>=0) return q;
  let mejor, min=Infinity;
  function borde(x,d) {
    const t=Math.max(0,Math.min(1,v.dot(v.res(p,x),d)/v.dot(d,d)));
    const y=v.sum(x,v.esc(d,t)), r=v.res(p,y), d2=v.dot(r,r);
    if (d2<min) { mejor=y; min=d2; }
  }
  borde(a,ab); borde(a,ac); borde(b,v.res(c,b));
  return mejor;
}

export function indiceTriangulos({pos,idx},{centro,radio,celda=1,min,max}) {
  if (!(celda>0 && Number.isFinite(radio) && radio>=0)) throw new Error('Zona inválida');
  const rejilla=new Map(), n=Math.floor(2*radio/celda)+1;
  const origen=centro.map(x=>x-radio);
  const coord=(x,k)=>Math.floor((x-origen[k])/celda);
  const clave=(x,y,z)=>(x*n+y)*n+z;
  const punto=i=>[pos[i*3],pos[i*3+1],pos[i*3+2]];
  const lo=[], hi=[];
  caras: for (let i=0;i<idx.length;i+=3) {
    for (let k=0;k<3;k++) {
      const x=pos[3*idx[i]+k], y=pos[3*idx[i+1]+k], z=pos[3*idx[i+2]+k];
      const l=Math.min(x,y,z), h=Math.max(x,y,z);
      if (h<(min?.[k] ?? origen[k]) || l>(max?.[k] ?? centro[k]+radio)) continue caras;
      lo[k]=Math.max(0,coord(l,k)); hi[k]=Math.min(n-1,coord(h,k));
    }
    const a=punto(idx[i]), b=punto(idx[i+1]), c=punto(idx[i+2]);
    const ab=v.res(b,a), ac=v.res(c,a), normal=v.uni(v.cruz(ab,ac));
    const cara={a,b,c,ab,ac,normal};
    if (!v.dot(normal,normal) || v.dist(pie(cara,centro),centro)>radio) continue;
    for (let x=lo[0];x<=hi[0];x++) for (let y=lo[1];y<=hi[1];y++) for (let z=lo[2];z<=hi[2];z++) {
      const id=clave(x,y,z);
      if (!rejilla.has(id)) rejilla.set(id,[]);
      rejilla.get(id).push(cara);
    }
  }
  return {rejilla,n,coord,clave,origen,celda};
}

export function puntoMasCercano({rejilla,n,coord,clave,origen,celda},p,radioMax) {
  const lo=p.map((x,k)=>Math.max(0,coord(x-radioMax,k)));
  const hi=p.map((x,k)=>Math.min(n-1,coord(x+radioMax,k)));
  const dist2=(i,k)=>Math.max(0,Math.abs(origen[k]+(i+.5)*celda-p[k])-celda/2)**2;
  let mejor=null, min=radioMax**2;
  for (let x=lo[0];x<=hi[0];x++) for (let y=lo[1];y<=hi[1];y++) {
    const xy=dist2(x,0)+dist2(y,1);
    if (xy>min) continue;
    for (let z=lo[2];z<=hi[2];z++) {
      if (xy+dist2(z,2)>min) continue;
      const caras=rejilla.get(clave(x,y,z));
      if (!caras) continue;
      for (const cara of caras) {
        const q=pie(cara,p), r=v.res(q,p), d=v.dot(r,r);
        if (d<=min) { min=d; mejor={p:q,d:Math.sqrt(d),normal:cara.normal}; }
      }
    }
  }
  return mejor;
}

export function proyectarCurva(indice,poli,radioMax=1.5) {
  let max=0, suma=0, sueltas=0;
  const curva=poli.map(p=>{
    const q=puntoMasCercano(indice,p,radioMax);
    if (!q) { sueltas++; return p; } // sin superficie dentro del radio: la muestra se queda donde estaba
    max=Math.max(max,q.d);
    suma+=q.d;
    return q.p;
  });
  return {poli:curva,max,media:suma/(poli.length||1),sueltas};
}

// Linealizar alrededor del centro de las parejas para evitar giros alrededor del origen del escaneo.
function paso(P,Q,N) {
  if (!N.some(Boolean)) return ajusteRigido(P,Q);
  const centro=v.esc(P.reduce(v.sum),1/P.length);
  const A=Array(36).fill(0), b=Array(6).fill(0);
  for (let i=0;i<P.length;i++) {
    const r=v.res(P[i],centro), d=v.res(Q[i],P[i]);
    for (const n of N[i] ? [N[i]] : [[1,0,0],[0,1,0],[0,0,1]]) {
      const fila=[...v.cruz(r,n),...n], h=v.dot(d,n);
      for (let j=0;j<6;j++) {
        b[j]+=fila[j]*h;
        for (let k=0;k<6;k++) A[6*j+k]+=fila[j]*fila[k];
      }
    }
  }
  // Amortiguar direcciones sin información, por ejemplo las tangentes a un plano.
  for (let j=0;j<6;j++) A[7*j]+=1e-6*P.length;
  const x=resolver(A,b), w=x.slice(0,3);
  return mul(tras(v.sum(centro,x.slice(3))),mul(rotEje(w,Math.min(.25,v.norma(w))),tras(v.esc(centro,-1))));
}

export function icpRigido({puntos,cercano,umbrales=[2,1.2,.7,.4],iteraciones=8}) {
  let M=I4();
  function parejas(umbral) {
    const P=[], Q=[], N=[];
    let suma=0;
    for (const original of puntos) {
      const p=apl(M,original), q=cercano(p,umbral);
      if (!q) continue;
      const d=v.dist(p,q.p);
      if (d>umbral) continue;
      P.push(p); Q.push(q.p); N.push(q.normal);
      suma+=d*d;
    }
    return {P,Q,N,suma};
  }
  for (const u of umbrales) for (let i=0;i<iteraciones;i++) {
    const {P,Q,N}=parejas(u);
    if (P.length<3) break;
    const R=paso(P,Q,N);
    M=mul(R,M);
    if (anguloRot(R)<1e-7 && Math.hypot(R[3],R[7],R[11])<1e-5) break;
  }
  const {P,suma}=parejas(umbrales.at(-1));
  return {M,rms:P.length ? Math.sqrt(suma/P.length) : Infinity,usados:P.length/(puntos.length||1),
    traslacion_mm:Math.hypot(M[3],M[7],M[11]),giro_grados:anguloRot(M)*180/Math.PI};
}
