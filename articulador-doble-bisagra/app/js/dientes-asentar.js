// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { apl, aplDir, mul, v } from './mat.js';
import { POSE0, LIMITES, matrizPieza } from './piezas.js';
import { indiceTriangulos, puntoMasCercano, icpRigido, zona } from './superficie.js';
import { segmentoMasCercano } from './margen.js';

export function nuevaBase(pieza,marco,R) {
  return {...pieza,base:mul(R,matrizPieza(pieza.base,marco,pieza.pose)),pose:{...POSE0}};
}

export function asentar(pieza,marco,pos,arcada,poli) {
  const A=matrizPieza(pieza.base,marco,pieza.pose), todos=[], candidatos=[];
  for (let i=0;i<pos.length;i+=3) {
    const p=[pos[i],pos[i+1],pos[i+2]], q=apl(A,p);
    todos.push(q);
    const h=v.dot(v.res(p,marco.o),marco.O);
    if (poli ? h<.25 : h>=.4) candidatos.push(q);
  }
  const n=poli ? candidatos.length : Math.min(3000,candidatos.length);
  const puntos=Array.from({length:n},(_,i)=>candidatos[Math.floor(i*candidatos.length/n)]);
  let r, texto;
  if (poli) {
    const cercano=p=>segmentoMasCercano(p,poli,true);
    // Conservar diferencias de talla mayores que el último umbral del ajuste dental.
    r=icpRigido({puntos,cercano,umbrales:[3,2,1.5]});
    if (r.usados*n<3) throw new Error('Acerca la base de la pieza al margen.');
    let suma=0,max=0;
    for (const p of puntos) {
      const d=cercano(apl(r.M,p)).distancia;
      suma+=d;
      max=Math.max(max,d);
    }
    texto='Contorno cervical a '+(suma/n).toFixed(2)+' mm del margen en promedio (máx. '+max.toFixed(1)+' mm). La pieza conserva su tamaño.';
  } else {
    const indice=indiceTriangulos(arcada,zona(todos,3));
    r=icpRigido({puntos,cercano:(p,u)=>puntoMasCercano(indice,p,u)});
    if (r.usados<.25 || r.rms>.6 || n<3) throw new Error('No encuentro un diente parecido debajo. Usa el margen.');
    texto='Asentada: '+r.rms.toFixed(2)+' mm de diferencia media, '+Math.round(r.usados*100)+' % de la superficie';
  }
  return {...nuevaBase(pieza,marco,r.M),lecturaAsentado:texto,
    asentado:{modo:poli ? 'margen' : 'diente',rms:r.rms,usados:r.usados,fecha:new Date().toISOString()}};
}

export const VUELTAS_ALTURA=12;
export function ajustarAltura(pieza,marco,holgura,inicial,medir) {
  const escala=v.norma(aplDir(pieza.base,marco.O));
  // La separación no cambia 1:1 con la altura (medido: de 0.4 a 2 mm por mm según la vertiente). Primero
  // se avanza con la pendiente estimada; en cuanto hay una medida encimada y otra separada, se acota
  // entre las dos (falsa posición alternada con bisección), que siempre converge.
  let o=pieza.pose.o, d=inicial, k=1, bajo=null, alto=null; // bajo: d < holgura (encimada); alto: d > holgura
  for (let i=0; ;i++) {
    if (!Number.isFinite(d) || d>=9) throw new Error('Sin lectura del antagonista en la zona medida.');
    if (Math.abs(d-holgura)<=.02 || i===VUELTAS_ALTURA) break;
    if (d<holgura) bajo={o,d}; else alto={o,d};
    let siguiente;
    if (bajo && alto) {
      const t=i%2 ? .5 : Math.max(.1,Math.min(.9,(holgura-bajo.d)/(alto.d-bajo.d)));
      siguiente=bajo.o+t*(alto.o-bajo.o);
    } else siguiente=Math.max(-LIMITES.o,Math.min(LIMITES.o,o+(d-holgura)/(k*escala)));
    if (siguiente===o) break;
    const d0=d, o0=o;
    o=siguiente;
    d=medir(o);
    if (Number.isFinite(d) && d<9) k=Math.max(.25,Math.min(3,-(d-d0)/((o-o0)*escala) || 1));
  }
  const rms=Math.abs(d-holgura);
  return {...pieza,pose:{...pieza.pose,o},asentado:{modo:'antagonista',rms,usados:1,fecha:new Date().toISOString()},
    lecturaAsentado:'Separación '+d.toFixed(2)+' mm'+(rms>.02 ? ' · No se alcanzó la holgura.' : '')};
}
