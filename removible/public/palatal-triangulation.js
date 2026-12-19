// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Lawson flips preserve constrained boundary edges and remove the long fans
// produced by polygon triangulation before projecting them onto the model.
export function validatePalatalSolid(position,indices){
  const fail=()=>{throw new Error('La triangulación del palatino no forma un sólido continuo. Ajusta el borde o la continuidad del bloqueo y vuelve a generar.');};
  const vertices=new Set(),edges=new Map(),faces=new Set();
  for(let i=0;i<position.length;i+=3){const x=position[i],y=position[i+1],z=position[i+2],key=`${x}:${y}:${z}`;if(!Number.isFinite(x+y+z)||vertices.has(key))fail();vertices.add(key);}
  for(let i=0;i<indices.length;i+=3){
    const a=indices[i],b=indices[i+1],c=indices[i+2],triangle=[a,b,c],face=triangle.slice().sort((a,b)=>a-b).join(':');if(faces.has(face))fail();faces.add(face);
    const ux=position[b*3]-position[a*3],uy=position[b*3+1]-position[a*3+1],uz=position[b*3+2]-position[a*3+2],vx=position[c*3]-position[a*3],vy=position[c*3+1]-position[a*3+1],vz=position[c*3+2]-position[a*3+2];
    if(Math.hypot(uy*vz-uz*vy,uz*vx-ux*vz,ux*vy-uy*vx)===0)fail();
    for(let j=0;j<3;j++){const x=triangle[j],y=triangle[(j+1)%3],key=x<y?`${x}:${y}`:`${y}:${x}`;edges.set(key,(edges.get(key)||0)+1);}
  }
  for(const count of edges.values())if(count!==2)fail();
}
export function weldPlanarTriangles(points,triangles){
  const unique=[],lookup=new Map(),remap=points.map(point=>{
    const key=point.map(value=>Math.round(value*1e9)).join(':');
    if(!lookup.has(key)){lookup.set(key,unique.length);unique.push(point);}return lookup.get(key);
  });
  const faces=[],seen=new Set();
  for(const triangle of triangles){const t=triangle.map(i=>remap[i]);if(new Set(t).size<3)continue;const key=t.slice().sort((a,b)=>a-b).join(':');if(!seen.has(key)){seen.add(key);faces.push(t);}}
  const used=new Set(faces.flat()),compact=[],indices=new Map();unique.forEach((p,i)=>{if(used.has(i)){indices.set(i,compact.length);compact.push(p);}});
  return {points:compact,triangles:faces.map(t=>t.map(i=>indices.get(i)))};
}
export function improveTriangles(points, input) {
  const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  const triangles=input.map(([a,b,c])=>cross(points[a],points[b],points[c])<0?[a,c,b]:[a,b,c]);
  const edges=new Map(),key=(a,b)=>a<b?`${a}:${b}`:`${b}:${a}`,queue=[];
  function attach(i){const t=triangles[i];for(let j=0;j<3;j++){const k=key(t[j],t[(j+1)%3]);let e=edges.get(k);if(!e){e=new Set();edges.set(k,e);}e.add(i);queue.push(k);}}
  function detach(i){const t=triangles[i];for(let j=0;j<3;j++){const k=key(t[j],t[(j+1)%3]),e=edges.get(k);e.delete(i);if(!e.size)edges.delete(k);}}
  triangles.forEach((_,i)=>attach(i));
  for(let head=0,flips=0;head<queue.length&&flips<triangles.length*20;head++){
    const k=queue[head],e=edges.get(k);if(!e||e.size!==2)continue;
    const [i,j]=e,[a,b]=k.split(':').map(Number),c=triangles[i].find(v=>v!==a&&v!==b),d=triangles[j].find(v=>v!==a&&v!==b);
    const A=points[a],B=points[b],C=points[c],D=points[d];
    if(cross(C,D,A)*cross(C,D,B)>=-1e-20||cross(A,B,C)*cross(A,B,D)>=-1e-20)continue;
    const ax=A[0]-D[0],ay=A[1]-D[1],bx=B[0]-D[0],by=B[1]-D[1],cx=C[0]-D[0],cy=C[1]-D[1];
    const determinant=(ax*ax+ay*ay)*(bx*cy-by*cx)-(bx*bx+by*by)*(ax*cy-ay*cx)+(cx*cx+cy*cy)*(ax*by-ay*bx);
    if(determinant*Math.sign(cross(A,B,C))<=1e-12)continue;
    if(edges.has(key(c,d)))continue;
    detach(i);detach(j);
    triangles[i]=cross(C,D,A)>0?[c,d,a]:[d,c,a];triangles[j]=cross(C,D,B)>0?[c,d,b]:[d,c,b];
    attach(i);attach(j);flips++;
  }
  return triangles;
}
