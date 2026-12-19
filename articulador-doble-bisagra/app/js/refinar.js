// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
export function refinar(m,delta,limite=.18){
 const base=Array.from(m.pos),actual=base.map((x,i)=>x+(delta?.[i]??0)),pares=[];
 let caras=Array.from(m.idx);
 const len=(a,b,p)=>Math.hypot(p[3*a]-p[3*b],p[3*a+1]-p[3*b+1],p[3*a+2]-p[3*b+2]);
 const largo=(a,b)=>Math.max(len(a,b,base),len(a,b,actual));
 for(let paso=0;paso<14;paso++){
  const mapa=new Map(),next=[];
  function medio(a,b){
   const key=Math.min(a,b)*1000000+Math.max(a,b);
   if(mapa.has(key))return mapa.get(key);
   if(largo(a,b)<=limite)return -1;
   const n=base.length/3;
   mapa.set(key,n);pares.push(a,b);
   for(const v of [base,actual])for(let j=0;j<3;j++)v.push((v[3*a+j]+v[3*b+j])/2);
   return n;
  }
  for(let k=0;k<caras.length;k+=3){
   const a=caras[k],b=caras[k+1],c=caras[k+2],x=medio(a,b),y=medio(b,c),z=medio(c,a);
   if(x>=0&&y>=0&&z>=0)next.push(a,x,z,x,b,y,z,y,c,x,y,z);
   else if(x<0&&y<0&&z<0)next.push(a,b,c);
   else if(x>=0&&y<0&&z<0)next.push(a,x,c,x,b,c);
   else if(y>=0&&z<0&&x<0)next.push(b,y,a,y,c,a);
   else if(z>=0&&x<0&&y<0)next.push(c,z,b,z,a,b);
   else{
    const [i,j,h,u,v]=z<0?[a,b,c,x,y]:x<0?[b,c,a,y,z]:[c,a,b,z,x];
    next.push(u,j,v);
    if(largo(i,v)<largo(u,h))next.push(i,u,v,i,v,h);
    else next.push(i,u,h,u,v,h);
   }
  }
  caras=next;
  if(!mapa.size)break;
 }
 return {pos:Float32Array.from(base),idx:Uint32Array.from(caras),pares:Uint32Array.from(pares),original:m.pos.length};
}
export function ampliar(d,m){
 if(d.length===m.pos.length)return d;
 if(d.length!==m.original)throw Error('No corresponde la edición con la malla');
 const r=new Float32Array(m.pos.length);r.set(d);
 for(let k=0,i=d.length;k<m.pares.length;k+=2,i+=3)
  for(let j=0;j<3;j++)r[i+j]=(r[3*m.pares[k]+j]+r[3*m.pares[k+1]+j])/2;
 return r;
}
