// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import {v,apl} from './mat.js';
import {segmentoMasCercano,longitud} from './margen.js';
const cache=new WeakMap();
export function bordeAbierto({idx,pos}){
 if(cache.has(idx))return cache.get(idx);
 const n=pos.length/3,edges=new Map();
 for(let j=0;j<idx.length;j+=3)for(let k=0;k<3;k++){
   const a=idx[j+k],b=idx[j+(k+1)%3],key=Math.min(a,b)*n+Math.max(a,b);
   edges.set(key,(edges.get(key)??0)+1);
 }
 const adj=new Map();
 for(const [key,c] of edges){
   if(c>2)return [];
   if(c!==1)continue;
   const a=Math.floor(key/n),b=key%n;
   for(const [u,w] of [[a,b],[b,a]]){
     if(!adj.has(u))adj.set(u,[]);
     adj.get(u).push(w);
   }
 }
 const ring=[];
 if(adj.size){
   let j=adj.keys().next().value,prev=-1;
   do{
     const list=adj.get(j);
     if(list.length!==2||ring.length>=adj.size)return [];
     ring.push(j);[prev,j]=[j,list[0]===prev?list[1]:list[0]];
   }while(j!==ring[0]);
   if(ring.length!==adj.size)return [];
 }
 cache.set(idx,ring);return ring;
}

export function ajustarBorde(mesh,A,curva){
 const ring=bordeAbierto(mesh),{idx,pos}=mesh;
 if(!ring.length||curva.length<4)throw Error('Se necesita un borde único y una curva cerrada.');
 const xyz=i=>Array.from(pos.subarray(3*i,3*i+3));
 const u=[A[0],A[4],A[8]],w=[A[1],A[5],A[9]],z=[A[2],A[6],A[10]];
 const det=v.dot(u,v.cruz(w,z));
 if(Math.abs(det)<1e-9)throw Error('Transformación inválida.');
 const delta=new Map(),src=ring.map(i=>apl(A,xyz(i)));
 const len=longitud(curva,true),per=longitud(src,true);
 if(!len||!per||Math.abs(len/per-1)>.25)throw Error('Revisa el perímetro del margen.');
 const acum=ps=>{
   const ar=[0];ps.forEach((p,i)=>ar.push(ar[i]+v.dist(p,ps[(i+1)%ps.length])));return ar;
 };
 const t=acum(curva),r=acum(src);
 function sample(a){
   a=(a%len+len)%len;
   let lo=0,hi=curva.length;
   while(hi-lo>1){const j=(lo+hi)>>1;if(t[j]<=a)lo=j;else hi=j}
   const p=curva[lo],q=curva[(lo+1)%curva.length];
   return v.sum(p,v.esc(v.res(q,p),(a-t[lo])/(t[hi]-t[lo]||1)));
 }
 let best=Infinity,offset,sign;
 function probar(o,d){
   let coste=0;
   for(let j=0;j<src.length;j+=3){
     coste+=v.dist(src[j],sample(o+d*r[j]*len/per))**2;
     if(coste>=best)return;
   }
   if(coste<best){best=coste;offset=o;sign=d}
 }
 for(const d of [-1,1])for(let j=0;j<360;j++)probar(j*len/360,d);
 for(let paso=len/720;paso>.00005;paso/=2){const o=offset;probar(o-paso,sign);probar(o+paso,sign)}
 let max=0;
 for(let j=0;j<ring.length;j++){
   const dif=v.res(sample(offset+sign*r[j]*len/per),src[j]);
   max=Math.max(max,v.norma(dif));
   delta.set(ring[j],[v.dot(dif,v.cruz(w,z))/det,v.dot(dif,v.cruz(z,u))/det,v.dot(dif,v.cruz(u,w))/det]);
 }
 if(max<.001)return {ids:[],pos};
 if(max>=1.5)throw Error('Desfase de '+max.toFixed(2)+' mm. Revisa la posición antes de ajustar.');
 const adj=Array.from({length:pos.length/3},()=>[]);
 for(let j=0;j<idx.length;j+=3)for(let k=0;k<3;k++){
   const a=idx[j+k],b=idx[j+(k+1)%3];adj[a].push(b);adj[b].push(a);
 }
 const dist=new Float64Array(adj.length).fill(Infinity),queue=ring.slice();
 for(const i of ring)dist[i]=0;
 const ancho=Math.max(1.2,2.9*max);
 for(let k=0;k<queue.length;k++){
   const i=queue[k],a=apl(A,xyz(i));
   for(const j of adj[i]){
     const d=dist[i]+v.dist(a,apl(A,xyz(j)));
     if(d<ancho&&d<dist[j]-1e-6){dist[j]=d;queue.push(j)}
   }
 }
 for(let i=0;i<dist.length;i++)if(dist[i]>0&&dist[i]<ancho){
   const p=apl(A,xyz(i)),hit=segmentoMasCercano(p,src,true),j=hit.indice;
   const a=delta.get(ring[j]),b=delta.get(ring[(j+1)%ring.length]),h=dist[i]/ancho;
   delta.set(i,v.esc(v.sum(a,v.esc(v.res(b,a),hit.parametro)),1-h*h*(3-2*h)));
 }
 const out=pos.slice();
 for(const [i,d] of delta)out.set(v.sum(xyz(i),d),3*i);
 if(!out.every(Number.isFinite))throw Error('Coordenadas no finitas en el ajuste cervical');
 for(let j=0;j<idx.length;j+=3){
   const a=idx[j],b=idx[j+1],c=idx[j+2];
   if(!delta.has(a)&&!delta.has(b)&&!delta.has(c))continue;
   const normal=arr=>{
     const at=i=>arr.subarray(3*i,3*i+3);
     return v.cruz(v.res(at(b),at(a)),v.res(at(c),at(a)));
   };
   const old=normal(pos),now=normal(out);
   if(v.dot(old,now)<=.05*v.dot(old,old))throw Error('El ajuste plegaría la malla. Se conservó el borde anterior.');
 }
 const resultado=ring.map(i=>apl(A,out.subarray(3*i,3*i+3)));
 const error=Math.max(...curva.map(p=>segmentoMasCercano(p,resultado,true).distancia));
 if(!Number.isFinite(error)||error>.08)throw Error('El borde no sigue toda la curva. Revisa el trazo.');
 return {pos:out,ids:[...delta.keys()]};
}
