// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import {v,apl,aplDir} from './mat.js';
import {zona,indiceTriangulos,puntoMasCercano} from './superficie.js';
let scan,indice,clave;
self.onmessage=({data})=>{
 if(data.scan){scan=data.scan;indice=null;return}
 const {id,pos,A,margen,perfil,O,M}=data;
 const z=v.uni(aplDir(A,O)),y=v.uni(v.cruz(z,aplDir(A,M))),x=v.cruz(y,z);
 const centro=v.esc(margen.reduce(v.sum,[0,0,0]),1/margen.length);
 const a2=p=>{const r=v.res(p,centro);return [v.dot(r,x),v.dot(r,y),v.dot(r,z)]};
 const borde=margen.map(a2);
 const key=JSON.stringify([margen,z,x]);
 if(!indice||key!==clave){
   const region=zona(margen,2);
   for(let i=0;i<pos.length;i+=3){
     const q=apl(A,pos.subarray(i,i+3));
     for(let j=0;j<3;j++){region.min[j]=Math.min(region.min[j],q[j]-1);region.max[j]=Math.max(region.max[j],q[j]+1)}
   }
   indice=indiceTriangulos(scan,zona([region.min,region.max],0));
   clave=key;
 }
 const mask=new Float32Array(pos.length/3);
 const radio=Math.max(perfil.minimumThicknessMm+perfil.cementGapMm,perfil.occlusalMinMm+perfil.occlusalCementGapMm);
 let total=0;
 for(let i=0;i<mask.length;i++){
   const q=apl(A,pos.subarray(i*3,i*3+3)),hit=puntoMasCercano(indice,q,radio);
   if(!hit)continue;
   const [u,w,h]=a2(hit.p);
   let dentro=false,min=Infinity,base=0;
   for(let j=0,k=borde.length-1;j<borde.length;k=j++){
     const [a,b,c]=borde[j],[e,f,g]=borde[k];
     if((b>w)!==(f>w)&&u<(e-a)*(w-b)/(f-b)+a)dentro=!dentro;
     const dx=e-a,dy=f-b,t=Math.max(0,Math.min(1,((u-a)*dx+(w-b)*dy)/(dx*dx+dy*dy||1)));
     const dist=(u-a-t*dx)**2+(w-b-t*dy)**2;
     if(dist<min){min=dist;base=c+t*(g-c)}
   }
   if(!dentro||h-base<.2)continue;
   const oclusal=Math.abs(v.dot(hit.normal,z))>.65;
   const cemento=h-base<perfil.seatBandMm?0:gapCemento(oclusal,perfil);
   if(hit.d-cemento<(oclusal?perfil.occlusalMinMm:perfil.minimumThicknessMm)){mask[i]=1;total++}
 }
 self.postMessage({id,mask,total},[mask.buffer]);
};
function gapCemento(o,p){return o?p.occlusalCementGapMm:p.cementGapMm}
