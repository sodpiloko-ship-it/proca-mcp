// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three';

/** A single boundary mesh, not overlapping boxes. Retention shoulders change X;
 * height changes Z; the authored Y thickness is independent of both. A fork
 * opens a real notch in Y, with no internal faces at its common stem.
 */
export function rectangularPivotGeometry(c){
  const width=c.rectWidth??3,depth=c.rectDepth??1,height=c.height??4,levels=c.levels??3,ledge=c.discHeight??.4,gap=c.branchSeparation??3;
  for(const[value,lo,hi,label]of[[width,.4,20,'ancho X'],[depth,.2,6,'grosor Y'],[height,.3,30,'alto Z'],[ledge,.15,3,'relieve'],[gap,0,20,'separación Y']]){
    if(!Number.isFinite(value)||value<lo||value>hi)throw new RangeError(`Pivote rectangular: ${label} fuera de límites.`);
  }
  if(!Number.isInteger(levels)||levels<2||levels>8||ledge>height/(levels*1.5))throw new RangeError('Pivote rectangular: reduce los niveles o su grosor, o aumenta la altura.');
  if(c.bifurcated!==undefined&&typeof c.bifurcated!=='boolean')throw new RangeError('Pivote rectangular: bifurcación no válida.');
  const bottom=-height/2,top=height/2,fork=-height*.1,bifurcated=Boolean(c.bifurcated)&&gap>0;
  const bands=Array.from({length:levels},(_,i)=>{const z=bottom+(height-ledge)*i/(levels-1);return[z,z+ledge];});
  // All incident surfaces use the same Float32 breakpoints, including tiny
  // fork gaps. Independent decimal rounding would create one-ULP open seams.
  const unique=values=>[...new Set(values.map(Math.fround))].sort((a,b)=>a-b);
  const zs=unique([bottom,top,...bands.flat(),...(bifurcated?[fork]:[])]);
  const xs=[-width/2,-width*.275,width*.275,width/2].map(Math.fround);
  const halfWidth=z=>bands.some(([a,b])=>z>a&&z<b)?xs[3]:xs[2];
  const intervals=(z,split)=>{
    if(!split)return[[-Math.fround(depth/2),Math.fround(depth/2)]];
    const t=THREE.MathUtils.clamp((z-fork)/(top-fork),0,1),inner=gap*t/2,outer=depth/2+(gap+depth)*t/2;
    return[[-outer,-inner],[inner,outer]].map(pair=>pair.map(Math.fround));
  };
  const slabs=zs.slice(0,-1).map((z,i)=>({z0:z,z1:zs[i+1],half:halfWidth((z+zs[i+1])/2),split:bifurcated&&(z+zs[i+1])/2>fork}));
  const cutsAt=(i)=>unique([...(i?intervals(zs[i],slabs[i-1].split).flat():[]),...(i<slabs.length?intervals(zs[i],slabs[i].split).flat():[])]);
  const positions=[],indices=[],ids=new Map();
  function vertex(p){const point=p.map(Math.fround),key=point.join(':');if(!ids.has(key)){ids.set(key,positions.length/3);positions.push(...point);}return ids.get(key);}
  function polygon(points,reverse=false){
    const clean=points.filter((p,i)=>p.some((value,j)=>Math.abs(value-points[(i+points.length-1)%points.length][j])>1e-9));
    if(clean.length<3)return;
    const center=clean.reduce((sum,p)=>sum.map((value,i)=>value+p[i]/clean.length),[0,0,0]),middle=vertex(center);
    for(let i=0;i<clean.length;i++){const a=vertex(clean[i]),b=vertex(clean[(i+1)%clean.length]);if(a!==b)indices.push(middle,reverse?b:a,reverse?a:b);}
  }
  for(let s=0;s<slabs.length;s++){
    const {z0,z1,half,split}=slabs[s],a=intervals(z0,split),b=intervals(z1,split),x=xs.filter(value=>Math.abs(value)<=half+1e-9);
    for(let r=0;r<a.length;r++){
      const [lo0,hi0]=a[r],[lo1,hi1]=b[r];
      for(const sign of [-1,1]){
        const lower=cutsAt(s).filter(y=>y>=lo0-1e-9&&y<=hi0+1e-9),upper=cutsAt(s+1).filter(y=>y>=lo1-1e-9&&y<=hi1+1e-9).reverse();
        polygon([...lower.map(y=>[sign*half,y,z0]),...upper.map(y=>[sign*half,y,z1])],sign<0);
      }
      for(let i=0;i<x.length-1;i++)for(const upper of [false,true]){
        const y0=upper?hi0:lo0,y1=upper?hi1:lo1;
        polygon([[x[i],y0,z0],[x[i+1],y0,z0],[x[i+1],y1,z1],[x[i],y1,z1]],upper);
      }
    }
  }
  // At each horizontal plane emit only the symmetric difference of adjacent
  // sections. Common material is internal and must not become a second shell.
  for(let s=0;s<zs.length;s++){
    const z=zs[s],ys=cutsAt(s),before=slabs[s-1],after=slabs[s];
    const contains=(slab,x,y)=>slab&&Math.abs(x)<slab.half&&intervals(z,slab.split).some(([a,b])=>y>a&&y<b);
    for(let i=0;i<xs.length-1;i++)for(let j=0;j<ys.length-1;j++){
      const x=(xs[i]+xs[i+1])/2,y=(ys[j]+ys[j+1])/2,below=Boolean(contains(before,x,y)),above=Boolean(contains(after,x,y));
      if(below===above)continue;
      polygon([[xs[i],ys[j],z],[xs[i+1],ys[j],z],[xs[i+1],ys[j+1],z],[xs[i],ys[j+1],z]],above);
    }
  }
  const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));geometry.setIndex(indices);geometry.computeVertexNormals();
  geometry.userData.pivot={shape:'rectangular',rectWidth:width,rectDepth:depth,height,levels,discHeight:ledge,bifurcated,branchSeparation:gap};return geometry;
}
