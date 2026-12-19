// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three';
import { continuousRetentionPlan } from './continuous-retention.js';

const TAU=2*Math.PI,angle=(x,y)=>Math.atan2(y,x),distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const cross=(a,b)=>a[0]*b[1]-a[1]*b[0];
function samplePath(c){
  const points=c.points.map(p=>new THREE.Vector3(p[0],p[1],0));
  if(points.length>2&&points[0].distanceTo(points.at(-1))<1e-5)points.pop();
  if(points.length<2)return null;
  const spline=points.length===2?new THREE.LineCurve3(...points):new THREE.CatmullRomCurve3(points,false,'centripetal'),path=[];
  // Same per-control-span interpolation and samples as the engine.
  for(let i=0;i<points.length-1;i++){const steps=Math.max(2,Math.ceil(points[i].distanceTo(points[i+1])/.3));for(let j=0;j<steps;j++)path.push(spline.getPoint((i+j/steps)/(points.length-1)).toArray());}
  path.push(points.at(-1).toArray());if(path.length>2500)throw new Error('La curva de retención es demasiado extensa.');return path;
}
export function tangentRingCenters(path,diameter){
  if(!path||path.length<2)return [];
  const rings=[path[0].slice()],last=()=>rings.at(-1);let segment=0,start=path[0].slice();
  if(path.slice(1).reduce((sum,p,i)=>sum+distance(p,path[i]),0)<.05)throw new Error('Separa los extremos de la retención inferior.');
  while(segment<path.length-1){
    const end=path[segment+1];
    if(distance(end,last())<diameter-1e-10){start=end;segment++;continue;}
    const dx=end[0]-start[0],dy=end[1]-start[1],fx=start[0]-last()[0],fy=start[1]-last()[1],a=dx*dx+dy*dy,b=2*(fx*dx+fy*dy),cc=fx*fx+fy*fy-diameter*diameter;
    if(a<1e-16){start=end;segment++;continue;}
    const t=(-b+Math.sqrt(Math.max(0,b*b-4*a*cc)))/(2*a),point=[start[0]+dx*t,start[1]+dy*t,0];
    if(t< -1e-7||t>1+1e-7)throw new Error('No se pudo distribuir la retención sobre el spline.');
    if(rings.slice(0,-1).some(p=>distance(p,point)<=diameter+1e-5))throw new Error('Abre el giro de la retención para evitar que se crucen los aros.');
    rings.push(point);if(rings.length>100)throw new Error('La retención inferior supera 100 torus. Aumenta su diámetro o acorta el spline.');
    start=point;if(t>1-1e-8){start=end;segment++;}
  }
  return rings;
}
function ringAngles(radius,extras=[]){
  const count=Math.max(48,Math.ceil(TAU*radius/.35/4)*4),values=Array.from({length:count},(_,i)=>i*TAU/count);
  values.push(...extras.map(a=>(a%TAU+TAU)%TAU));return values.sort((a,b)=>a-b).filter((a,i,list)=>!i||a-list[i-1]>1e-8);
}
function arc(center,radius,start,delta){
  const count=Math.max(48,Math.ceil(TAU*radius/.35/4)*4),step=TAU/count,end=start+delta,lo=Math.min(start,end),hi=Math.max(start,end),values=[];
  for(let k=Math.floor(lo/step)+1;k*step<hi-1e-10;k++)values.push(k*step);
  if(delta<0)values.reverse();return[start,...values,end].map(a=>[center[0]+radius*Math.cos(a),center[1]+radius*Math.sin(a)]);
}
function append(points,values){for(const p of values)if(!points.length||distance(points.at(-1),p)>1e-8)points.push(p);}
function intersects(a,b,c,d){
 const orient=(a,b,c)=>cross([b[0]-a[0],b[1]-a[1]],[c[0]-a[0],c[1]-a[1]]),on=(p,a,b)=>Math.abs(orient(a,b,p))<1e-8&&p[0]>=Math.min(a[0],b[0])-1e-8&&p[0]<=Math.max(a[0],b[0])+1e-8&&p[1]>=Math.min(a[1],b[1])-1e-8&&p[1]<=Math.max(a[1],b[1])+1e-8;
 return orient(a,b,c)*orient(a,b,d)<0&&orient(c,d,a)*orient(c,d,b)<0||on(c,a,b)||on(d,a,b)||on(a,c,d)||on(b,c,d);
}
export function lowerBorderContour(rings,radius){
  if(rings.length===1)return ringAngles(radius).map(a=>[rings[0][0]+radius*Math.cos(a),rings[0][1]+radius*Math.sin(a)]);
  const directions=rings.slice(1).map((p,i)=>{const d=distance(p,rings[i]);return[(p[0]-rings[i][0])/d,(p[1]-rings[i][1])/d];}),normals=directions.map(d=>[-d[1],d[0]]),offset=(p,n)=>[p[0]+n[0]*radius,p[1]+n[1]*radius],left=[offset(rings[0],normals[0])];
  for(let i=1;i<rings.length-1;i++){
    const a=directions[i-1],b=directions[i],turn=angle(a[0]*b[0]+a[1]*b[1],cross(a,b));
    if(turn>1e-7){const u=offset(rings[i],normals[i-1]),v=offset(rings[i],normals[i]),scale=cross([v[0]-u[0],v[1]-u[1]],b)/cross(a,b);append(left,[[u[0]+a[0]*scale,u[1]+a[1]*scale]]);}
    else if(turn< -1e-7)append(left,arc(rings[i],radius,angle(...normals[i-1]),turn));
    else append(left,[offset(rings[i],normals[i])]);
  }
  append(left,[offset(rings.at(-1),normals.at(-1))]);const outline=[];
  for(let i=0;i<rings.length;i++){
    const start=i===0?angle(...normals[0]):angle(-directions[i-1][0],-directions[i-1][1]),end=i===rings.length-1?angle(...normals.at(-1)):angle(...directions[i]);
    append(outline,arc(rings[i],radius,start,(end-start+TAU)%TAU));
  }
  append(outline,left.slice().reverse());if(distance(outline[0],outline.at(-1))<1e-8)outline.pop();
  for(let i=0;i<outline.length;i++)for(let j=i+2;j<outline.length;j++){if(i===0&&j===outline.length-1)continue;if(intersects(outline[i],outline[(i+1)%outline.length],outline[j],outline[(j+1)%outline.length]))throw new Error('Abre el giro de la retención para que el borde no se cruce.');}
  return outline;
}
export function lowerRetentionPlan(c){
  if(c.retentionVersion===2||c.retentionVersion===3||c.closed||c.pattern==='cuadrados')return continuousRetentionPlan(c);
  const path=samplePath(c);if(!path)return null;const outer=c.outerRadius??2.4,inner=c.innerRadius??1.4;
  if(!Number.isFinite(outer)||!Number.isFinite(inner)||outer<.5||outer>20||inner<.1||inner>19||outer-inner<.2-1e-8)throw new RangeError('La banda del torus debe medir al menos 0.2 mm.');
  const rings=tangentRingCenters(path,2*outer),angles=rings.map((p,i)=>ringAngles(outer,[i?angle(rings[i-1][0]-p[0],rings[i-1][1]-p[1]):0,i<rings.length-1?angle(rings[i+1][0]-p[0],rings[i+1][1]-p[1]):0]));
  const plan={closed:false,fillInner:!!c.fillInner,rings,angles,outerRadius:outer,innerRadius:inner,spacing:2*outer,tangent:true};
  if(plan.fillInner){plan.contour=lowerBorderContour(rings,outer);plan.holes=rings.map((p,i)=>angles[i].map(a=>[p[0]+inner*Math.cos(a),p[1]+inner*Math.sin(a)]));}
  return plan;
}
