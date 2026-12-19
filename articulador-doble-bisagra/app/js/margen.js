// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { v } from './mat.js';

const mezcla = (a,b,t) => v.sum(a,v.esc(v.res(b,a),t));
const tramos = (p,c) => Math.max(0,p.length-(c ? 0 : 1));

// Catmull-Rom centrípeta por interpolación de Barry y Goldman.
// Sin duplicar el punto de cierre. Cada muestra conserva el tramo de control opcionalmente.
export function spline(puntos,cerrado,paso=.15,indices=null,tension=0) {
  const n = puntos.length, poli = [];
  if (n < 2) return puntos.slice();
  for (let i=0; i<tramos(puntos,cerrado); i++) {
    const b = puntos[i], c = puntos[(i+1)%n];
    const a = !cerrado && !i ? mezcla(b,c,-1) : puntos[(i+n-1)%n];
    const d = !cerrado && i+2===n ? mezcla(c,b,-1) : puntos[(i+2)%n];
    const intervalo = (x,y) => Math.max(1e-8,Math.sqrt(v.dist(x,y)));
    const u = intervalo(a,b), h = intervalo(b,c), w = intervalo(c,d);
    const m = Math.max(1,Math.ceil(v.dist(b,c)/paso));
    for (let j=0; j<m; j++) {
      const t = j/m, x = h*t, centro = mezcla(b,c,t);
      const izq = mezcla(mezcla(a,b,1+x/u),centro,(x+u)/(u+h));
      const der = mezcla(centro,mezcla(c,d,(x-h)/w),x/(h+w));
      poli.push(j ? mezcla(mezcla(izq,der,t),centro,tension) : b);
      indices?.push(i);
    }
  }
  if (!cerrado) poli.push(puntos[n-1]);
  return poli;
}

export function longitud(p,cerrado) {
  let l = 0;
  for (let i=0; i<tramos(p,cerrado); i++) l += v.dist(p[i],p[(i+1)%p.length]);
  return l;
}

export function remuestrear(p,n,cerrado) {
  if (!p.length) return [];
  const paso = longitud(p,cerrado)/Math.max(1,n-(cerrado ? 0 : 1));
  let i = 0, inicio = 0;
  return Array.from({length:n},(_,j) => {
    while (i<tramos(p,cerrado)) {
      const a=p[i], b=p[(i+1)%p.length], l=v.dist(a,b);
      if (l && inicio+l >= j*paso) return mezcla(a,b,(j*paso-inicio)/l);
      inicio += l;
      i++;
    }
    return p[cerrado ? 0 : p.length-1].slice();
  });
}

export function segmentoMasCercano(p,puntos,cerrado) {
  let indice = -1, min = Infinity, parametro;
  for (let i=0; i<tramos(puntos,cerrado); i++) {
    const a=puntos[i], b=puntos[(i+1)%puntos.length];
    const x=b[0]-a[0], y=b[1]-a[1], z=b[2]-a[2];
    const u=p[0]-a[0], v=p[1]-a[1], w=p[2]-a[2];
    const t=Math.max(0,Math.min(1,(u*x+v*y+w*z)/(x*x+y*y+z*z || 1)));
    const d=(u-t*x)**2+(v-t*y)**2+(w-t*z)**2;
    if (d<min) { min=d; indice=i; parametro=t; }
  }
  const pie=indice<0 ? puntos[0] : mezcla(puntos[indice],puntos[(indice+1)%puntos.length],parametro);
  return {indice, parametro, p:pie, distancia:puntos.length===1 ? v.dist(p,puntos[0]) : Math.sqrt(min)};
}
export const distanciaAPolilinea = (p,poli,cerrado) => segmentoMasCercano(p,poli,cerrado).distancia;
