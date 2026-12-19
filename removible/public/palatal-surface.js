// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Conforming subdivision in the projected surface, not merely its XY footprint.
// Both neighbours share every split edge: no cracks or T-junctions.
import {improveTriangles} from './palatal-triangulation.js';

// Every palatal rim, including a window, uses the same positive section.
// Wax alone retains its zero-height feather edge for a continuous blockout.
export function palatalThicknessProfile(definition, interiorReach) {
  const wax=definition.type==='cera',thickness=definition.thickness??.8,reinforcement=definition.reinforcement??.4,taperWidth=wax?(definition.taperWidth??3):8.4;
  const requestedRamp=definition.edgeRamp??1;
  for(const[value,min,max,label]of[[thickness,.1,8,'Grosor'],[reinforcement,0,3,'Refuerzo'],[taperWidth,.2,20,'Caída'],[requestedRamp,0,5,'Rampa']])
    if(!Number.isFinite(value)||value<min||value>max)throw new RangeError(`${label}: introduce un valor entre ${min} y ${max} mm.`);
  if(!wax&&thickness<.4)throw new RangeError('El palatino necesita un espesor mínimo de 0.4 mm.');
  const edgeRamp=wax?requestedRamp:(requestedRamp||1),edgeThickness=wax?(edgeRamp?0:thickness):.4;
  const effectiveTaper=Math.max(1e-9,Math.min(taperWidth,interiorReach));
  const effectiveEdgeRamp=edgeRamp?Math.max(1e-9,Math.min(edgeRamp,interiorReach*.5)):0;
  const smooth=t=>{t=Math.max(0,Math.min(1,t));return t*t*(3-2*t);};
  const derivative=(d,w)=>{const t=d/w;return t>0&&t<1?6*t*(1-t)/w:0;};
  return {thickness,reinforcement,taperWidth,edgeRamp,edgeThickness,effectiveTaper,effectiveEdgeRamp,
    height(distance){const interior=thickness+reinforcement*smooth(distance/effectiveTaper);return edgeThickness+(interior-edgeThickness)*(edgeRamp?smooth(distance/effectiveEdgeRamp):1);},
    slope(distance){return reinforcement*derivative(distance,effectiveTaper)*(edgeRamp?smooth(distance/effectiveEdgeRamp):1)+(edgeRamp?(thickness+reinforcement*smooth(distance/effectiveTaper)-edgeThickness)*derivative(distance,effectiveEdgeRamp):0);}};
}

export function refinePalatalSurface(input, project, {maxEdge=1.2,tolerance=.04,skinHeight=null}={}) {
  const points=input.points.map(p=>p.slice()), heights=points.map(p=>project(...p));
  let triangles=improveTriangles(points,input.triangles);
  const distances=input.distances?.slice();
  const addPoint=(p,z)=>{const index=points.length;points.push(p);heights.push(z);if(distances)distances.push(input.distanceAt(p).distance);return index;};
  const nearRim=i=>boundary.has(i)||(distances&&distances[i]<.1);
  const skins=[];
  const edgeKey=(a,b)=>a<b?`${a}:${b}`:`${b}:${a}`, samples=new Map();
  const sample=(x,y)=>{const key=`${x},${y}`;if(!samples.has(key))samples.set(key,project(x,y));return samples.get(key);};
  // First fit the supporting surface, then refine only where the finished
  // upper skin intersects it. A zero-thickness rim needs this second check.
  let passes=0;
  let boundary=new Set(input.boundary||[]);
  for(;passes<(skinHeight?20:4);passes++){
    if(skinHeight)for(let i=skins.length;i<points.length;i++)skins.push(skinHeight(points[i],boundary.has(i)));
    const mids=new Map(),tested=new Set(),centers=new Set();
    for(let t=0;t<triangles.length;t++){
      const tri=triangles[t];
      for(let j=0;j<3;j++){
        const a=tri[j],b=tri[(j+1)%3],key=edgeKey(a,b);if(tested.has(key))continue;tested.add(key);
        const x=(points[a][0]+points[b][0])/2,y=(points[a][1]+points[b][1])/2,z=sample(x,y);
        const length=Math.hypot(points[a][0]-points[b][0],points[a][1]-points[b][1],heights[a]-heights[b]);
        const limit=nearRim(a)||nearRim(b)?.008:tolerance;
        if((passes<4&&(length>maxEdge||Math.abs(z-(heights[a]+heights[b])/2)>limit))||(skinHeight&&z-(heights[a]+heights[b]+skins[a]+skins[b])/2>.003)){
          // A discontinuous Z projection has no faithful height-field patch.
          // Reject it instead of returning a stretched, apparently valid shell.
          if(Math.hypot(points[a][0]-points[b][0],points[a][1]-points[b][1])<1e-6)throw new Error('La proyección del palatino cambia de superficie. Ajusta el contorno o el bloqueo.');
          mids.set(key,addPoint([x,y],z));
        }
      }
      const x=tri.reduce((s,i)=>s+points[i][0],0)/3,y=tri.reduce((s,i)=>s+points[i][1],0)/3,z=sample(x,y);
      const limit=tri.some(nearRim)?.008:tolerance;
      if((passes<4&&Math.abs(z-tri.reduce((s,i)=>s+heights[i],0)/3)>limit)||(skinHeight&&z-tri.reduce((s,i)=>s+heights[i]+skins[i],0)/3>.003))centers.add(t);
      for(let k=0;k<3;k++){
        const weights=[.2,.2,.2];weights[k]=.6;
        const x=tri.reduce((s,i,j)=>s+points[i][0]*weights[j],0),y=tri.reduce((s,i,j)=>s+points[i][1]*weights[j],0);
        const z=sample(x,y);
        if((passes<4&&Math.abs(z-tri.reduce((s,i,j)=>s+heights[i]*weights[j],0))>limit)||(skinHeight&&z-tri.reduce((s,i,j)=>s+(heights[i]+skins[i])*weights[j],0)>.003))centers.add(t);
      }
    }
    // Split the complete face when an interior probe fails. A center-only fan
    // leaves its long edge unchanged forever and can hide a narrow tooth ridge.
    for(const t of centers)for(let j=0;j<3;j++){
      const a=triangles[t][j],b=triangles[t][(j+1)%3],key=edgeKey(a,b);if(mids.has(key))continue;
      const p=[(points[a][0]+points[b][0])/2,(points[a][1]+points[b][1])/2];mids.set(key,addPoint(p,sample(...p)));
    }
    if(!mids.size&&!centers.size)break;
    if(points.length>150000||triangles.length>250000)throw new Error('El palatino requiere demasiada subdivisión. Revisa la continuidad del bloqueo.');
    const next=[];
    for(let t=0;t<triangles.length;t++){
      const tri=triangles[t],m=tri.map((a,j)=>mids.get(edgeKey(a,tri[(j+1)%3]))),count=m.filter(i=>i!==undefined).length;
      if(!count){
        if(!centers.has(t)){next.push(tri);continue;}
        const p=[0,1].map(j=>tri.reduce((s,i)=>s+points[i][j],0)/3),mid=addPoint(p,sample(...p));
        for(let j=0;j<3;j++)next.push([tri[j],tri[(j+1)%3],mid]);continue;
      }
      if(count===3){const[a,b,c]=tri,[ab,bc,ca]=m;next.push([a,ab,ca],[ab,b,bc],[ca,bc,c],[ab,bc,ca]);continue;}
      if(count===1){const j=m.findIndex(i=>i!==undefined),x=tri[j],y=tri[(j+1)%3],z=tri[(j+2)%3],mid=m[j];next.push([x,mid,z],[mid,y,z]);continue;}
      const j=m.findIndex((_,i)=>m[i]!==undefined&&m[(i+1)%3]!==undefined),x=tri[j],y=tri[(j+1)%3],z=tri[(j+2)%3],xy=m[j],yz=m[(j+1)%3];next.push([x,xy,yz],[x,yz,z],[xy,y,yz]);
    }
    triangles=passes<3?improveTriangles(points,next):next;
    const counts=new Map();for(const t of triangles)for(let j=0;j<3;j++){const k=edgeKey(t[j],t[(j+1)%3]);counts.set(k,(counts.get(k)||0)+1);}
    boundary=new Set();for(const[k,n]of counts)if(n===1)k.split(':').forEach(i=>boundary.add(+i));
  }

  const edges=new Map();boundary=new Set();
  for(const t of triangles)for(let j=0;j<3;j++){const k=edgeKey(t[j],t[(j+1)%3]);edges.set(k,(edges.get(k)||0)+1);}
  for(const[k,count]of edges)if(count===1)k.split(':').forEach(i=>boundary.add(Number(i)));
  // Lawson flips performed during fitting may reintroduce interior diagonals
  // joining two rim vertices. Their top and bottom endpoints are welded by
  // the zero-height ramp, so such a diagonal would have four incident faces.
  // Repair after the final fit, just as the Blender plate builder does.
  const rimMids=new Map();
  for(const[k,count]of edges){const[a,b]=k.split(':').map(Number);if(count===2&&boundary.has(a)&&boundary.has(b)){
    const p=[(points[a][0]+points[b][0])/2,(points[a][1]+points[b][1])/2];rimMids.set(k,addPoint(p,sample(...p)));
  }}
  const protectedTriangles=[];
  for(const tri of triangles){
    const m=tri.map((a,j)=>rimMids.get(edgeKey(a,tri[(j+1)%3]))),count=m.filter(i=>i!==undefined).length;
    if(!count){
      if(!tri.every(i=>boundary.has(i))){protectedTriangles.push(tri);continue;}
      const p=[0,1].map(d=>tri.reduce((sum,i)=>sum+points[i][d],0)/3),mid=addPoint(p,sample(...p));
      for(let j=0;j<3;j++)protectedTriangles.push([tri[j],tri[(j+1)%3],mid]);continue;
    }
    if(count===3){const[a,b,c]=tri,[ab,bc,ca]=m;protectedTriangles.push([a,ab,ca],[ab,b,bc],[ca,bc,c],[ab,bc,ca]);continue;}
    if(count===1){const j=m.findIndex(i=>i!==undefined),x=tri[j],y=tri[(j+1)%3],z=tri[(j+2)%3],mid=m[j];protectedTriangles.push([x,mid,z],[mid,y,z]);continue;}
    const j=m.findIndex((_,i)=>m[i]!==undefined&&m[(i+1)%3]!==undefined),x=tri[j],y=tri[(j+1)%3],z=tri[(j+2)%3],xy=m[j],yz=m[(j+1)%3];protectedTriangles.push([x,xy,yz],[x,yz,z],[xy,y,yz]);
  }
  triangles=protectedTriangles;
  if(skinHeight&&passes>=20){
    const top=points.map((p,i)=>heights[i]+skinHeight(p,boundary.has(i)));
    const probes=[[1/3,1/3,1/3],[.6,.2,.2],[.2,.6,.2],[.2,.2,.6],[.5,.5,0],[0,.5,.5],[.5,0,.5]];
    for(const tri of triangles)for(const weights of probes){
      const x=tri.reduce((s,i,j)=>s+points[i][0]*weights[j],0),y=tri.reduce((s,i,j)=>s+points[i][1]*weights[j],0);
      if(sample(x,y)-tri.reduce((s,i,j)=>s+top[i]*weights[j],0)>.01)throw new Error('El palatino cruza un salto de superficie. Ajusta el bloqueo o el borde en esa zona y vuelve a generar.');
    }
  }
  return {points,triangles,heights,boundary,passes,maxEdge,tolerance};
}




