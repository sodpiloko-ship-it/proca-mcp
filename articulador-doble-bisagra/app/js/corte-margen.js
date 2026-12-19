// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import {bordeAbierto} from './ajuste-cervical.js';
import {segmentoMasCercano} from './margen.js';
import {v,apl,aplDir} from './mat.js';
import {indiceTriangulos,zona} from './superficie.js';

export function seccionar(caras,p,n,x,y){
 const segmentos=[];
 for(const {a,b,c} of caras){
  const puntos=[];
  const da=v.dot(v.res(a,p),n),db=v.dot(v.res(b,p),n),dc=v.dot(v.res(c,p),n);
  function borde(u,w,d,e){
   if((d<0)===(e<0))return;
   const q=v.sum(v.res(u,p),v.esc(v.res(w,u),d/(d-e)));
   puntos.push([v.dot(q,x),v.dot(q,y)]);
  }
  borde(a,b,da,db);borde(b,c,db,dc);borde(c,a,dc,da);
  if(puntos.length===2)segmentos.push(puntos);
 }
 return segmentos;
}

export function crearCorte(canvas,lectura){
 let cache,ext;
 return (mesh,m,i,corona,A,O,perfil)=>{
  const ps=m.puntos,p=ps[i],k=ps.length;
  canvas.hidden=!p||k<2;
  if(canvas.hidden)return;
  const anterior=ps[i-1]??(m.cerrado?ps[k-1]:p),siguiente=ps[i+1]??(m.cerrado?ps[0]:p);
  const n=v.uni(v.res(siguiente,anterior));
  const arriba=v.uni(aplDir(A,O));
  let x=v.uni(v.cruz(n,arriba));
  const centro=v.esc(ps.reduce(v.sum,[0,0,0]),1/k);
  if(v.dot(x,v.res(p,centro))<0)x=v.esc(x,-1);
  const y=v.uni(v.res(arriba,v.esc(n,v.dot(arriba,n))));
  if(!cache||mesh!==cache.mesh||v.dist(p,cache.p)>1){
   const indice=indiceTriangulos(mesh,{...zona([p],6),celda:3});
   cache={mesh,p,caras:new Set([...indice.rejilla.values()].flat())};
  }
  const key=A.join(',');
  if(!ext||ext.mesh!==corona||ext.key!==key){
    const {idx,pos}=corona,pts=[];
    for(let j=0;j<pos.length;j+=3)pts.push(apl(A,pos.subarray(j,j+3)));
    const caras=[];
    for(let j=0;j<idx.length;j+=3)caras.push({a:pts[idx[j]],b:pts[idx[j+1]],c:pts[idx[j+2]]});
    const borde=bordeAbierto(corona).map(j=>pts[j]);
    ext={mesh:corona,key,caras,borde};
  }
  const ctx=canvas.getContext('2d');
  ctx.setTransform(2,0,0,2,0,0);ctx.clearRect(0,0,260,150);
  const X=a=>160+40*a,Y=b=>111-40*b;
  function trazo(a,b,c,d){ctx.moveTo(X(a),Y(b));ctx.lineTo(X(c),Y(d))}
  ctx.strokeStyle='#dbe4ee';ctx.lineWidth=.7;ctx.beginPath();
  for(let j=-5;j<=5;j++){trazo(-5,j,4,j);trazo(j,-2,j,4)}
  ctx.stroke();
  const prep=seccionar(cache.caras,p,n,x,y),exterior=seccionar(ext.caras,p,n,x,y);
  function linea(segs,color,width){
    ctx.beginPath();ctx.strokeStyle=color;ctx.lineWidth=width;ctx.lineCap='round';
    for(const [[a,b],[c,d]] of segs)trazo(a,b,c,d);
    ctx.stroke();
  }
  if(perfil&&m.cerrado){
    const objetivo=[];
    for(const [[a,b],[c,d]] of prep){
      const l=Math.hypot(c-a,d-b);
      if(l<1e-7||Math.min(b,d)<perfil.seatBandMm||Math.max(a,c)>.6)continue;
      let u=(d-b)/l,w=(a-c)/l;
      const oc=Math.abs(w)>.65;
      if((oc?w:u)<0){u=-u;w=-w}
      const g=oc?perfil.occlusalCementGapMm:perfil.cementGapMm;
      const q=[a+u*g,b+w*g],r=[c+u*g,d+w*g];
      ctx.beginPath();trazo(a,b,c,d);ctx.lineTo(X(r[0]),Y(r[1]));ctx.lineTo(X(q[0]),Y(q[1]));ctx.closePath();
      ctx.fillStyle='#ffbf4980';ctx.fill();objetivo.push([q,r]);
    }
    linea(objetivo,'#c27a00',1.1);
  }
  linea(prep,'#00546a',1.6);linea(exterior,'#7441b4',2);
  const pie=ext.borde.length?segmentoMasCercano(p,ext.borde,true):null;
  if(pie){
    const t=v.res(pie.p,p),u=v.dot(x,t),w=v.dot(y,t);
    ctx.setLineDash([3,2]);linea([[[0,0],[u,w]]],'#c13647',1.6);ctx.setLineDash([]);
  }
  ctx.beginPath();ctx.arc(X(0),Y(0),3,0,2*Math.PI);ctx.fillStyle='#ff9810';ctx.fill();
  ctx.fillStyle='#193953';ctx.font='bold 11px system-ui';ctx.fillText('Corte · '+(i+1),9,15);
  ctx.fillText('1 mm',208,142);ctx.fillRect(203,125,40,2);
  lectura.textContent=(pie?'Punto a borde en 3D · '+(1000*pie.distancia).toFixed(0)+' µm':'Borde abierto no identificado')+
    (perfil?' · Objetivo axial / oclusal '+Math.round(1000*perfil.cementGapMm)+' / '+Math.round(1000*perfil.occlusalCementGapMm)+' µm · Banda '+perfil.seatBandMm+' mm':'')+
    '. Sin intradós medible.';
 };
}
