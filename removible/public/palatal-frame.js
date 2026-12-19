// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three';
import {palatalContour3D,validatePalatalWindows} from './design-geometry.js';
import {extractPalatalSurfacePatch} from './palatal-patch-boundary.js';
import {buildPalatalPatchGeometry,palatalPatchContours} from './palatal-patch.js';

const CONTACT_MM=.05,MIN_ALIGNMENT=Math.cos(Math.PI/6),MERGE_HITS_MM=1e-6;
const vec=p=>new THREE.Vector3(...p);
const angleDelta=value=>Math.atan2(Math.sin(value),Math.cos(value));
const failure=message=>new Error(`El contorno del palatino ${message}`);
const projectionFailure=message=>Object.assign(failure(message),{code:'palatal_projection_requires_patch'});

/** Coordinates are in the same world frame as the stored controls. Projection
 * never edits the support or changes its normals. The BVH stays geometry-local. */
function supportQueries(mesh){
  const geometry=mesh?.geometry,tree=geometry?.boundsTree;
  if(!tree)throw failure('necesita la superficie de Trabajo preparada.');
  mesh.updateWorldMatrix(true,false);
  const world=mesh.matrixWorld.clone(),inverse=world.clone().invert(),normals=new THREE.Matrix3().getNormalMatrix(world);
  if(!Number.isFinite(world.determinant())||world.determinant()<=0)throw failure('necesita un marco de Trabajo orientado.');
  if(!geometry.boundingBox)geometry.computeBoundingBox();
  const bounds=geometry.boundingBox.clone().applyMatrix4(world),reach=bounds.getSize(new THREE.Vector3()).length()+1,center=bounds.getCenter(new THREE.Vector3());
  const positions=geometry.attributes.position,index=geometry.index;
  const normalAt=face=>{
    const ids=[0,1,2].map(k=>index?index.getX(face*3+k):face*3+k);
    const [a,b,c]=ids.map(i=>new THREE.Vector3().fromBufferAttribute(positions,i));
    return new THREE.Vector3().subVectors(b,a).cross(new THREE.Vector3().subVectors(c,a)).applyMatrix3(normals).normalize();
  };
  const closest=point=>{
    const hit=tree.closestPointToPoint(point.clone().applyMatrix4(inverse),{});
    if(!hit)throw failure('no encuentra su superficie de apoyo.');
    const location=hit.point.clone().applyMatrix4(world);
    return {point:location,normal:normalAt(hit.faceIndex),distance:location.distanceTo(point)};
  };
  const ray=(point,direction)=>{
    const origin=point.clone().addScaledVector(direction,center.clone().sub(point).dot(direction)+reach);
    const local=new THREE.Ray(origin,direction.clone().negate()).applyMatrix4(inverse);
    return tree.raycast(local,THREE.DoubleSide).map(hit=>({point:hit.point.clone().applyMatrix4(world),normal:normalAt(hit.faceIndex)}));
  };
  return {closest,ray,reach};
}

function planarChart(axis,origin,legacy=false){
  const n=axis.clone().normalize();
  let u=new THREE.Vector3(1,0,0).addScaledVector(n,-n.x);
  if(u.lengthSq()<.01)u=new THREE.Vector3(0,1,0).addScaledVector(n,-n.y);
  u.normalize();const v=n.clone().cross(u).normalize();
  return {
    axis:legacy?'Z':'local',origin:origin.toArray(),direction:n.toArray(),basis:[u.toArray(),v.toArray(),n.toArray()],
    encode(point){const p=point.clone().sub(origin);return [p.dot(u),p.dot(v),p.dot(n)];},
    decode(x,y,z){return origin.clone().addScaledVector(u,x).addScaledVector(v,y).addScaledVector(n,z);},
    directionAt(){return n;},
    normalAt(normal){return new THREE.Vector3(normal.dot(u),normal.dot(v),normal.dot(n));},
    accepts(){return true;},
  };
}

function radialChart(controls,contacts){
  // Intersect the XY normal lines in least squares. An open dental U supplies
  // both side directions; parallel walls alone cannot determine a centre.
  let aa=0,ab=0,bb=0,rx=0,ry=0;
  for(let i=0;i<controls.length;i++){
    const n=contacts[i].normal,length=Math.hypot(n.x,n.y);if(length<.2)continue;
    const x=n.x/length,y=n.y/length,a=1-x*x,b=-x*y,c=1-y*y,p=controls[i];
    aa+=a;ab+=b;bb+=c;rx+=a*p.x+b*p.y;ry+=b*p.x+c*p.y;
  }
  const det=aa*bb-ab*ab;if(!(det>1e-5*(aa+bb)**2))return null;
  const cx=(rx*bb-ry*ab)/det,cy=(ry*aa-rx*ab)/det;
  const radii=controls.map(p=>Math.hypot(p.x-cx,p.y-cy));
  if(Math.min(...radii)<1)return null;
  const radius=radii.reduce((sum,r)=>sum+r,0)/radii.length;
  const angles=controls.map(p=>Math.atan2(p.y-cy,p.x-cx)),unwrapped=[angles[0]];
  for(let i=1;i<angles.length;i++)unwrapped.push(unwrapped.at(-1)+angleDelta(angles[i]-angles[i-1]));
  if(Math.abs(unwrapped.at(-1)+angleDelta(angles[0]-angles.at(-1))-unwrapped[0])>1e-6)return null;
  const low=Math.min(...unwrapped),high=Math.max(...unwrapped);
  if(high-low>=2*Math.PI-.1)return null;
  const angle=(low+high)/2,zOrigin=controls.reduce((sum,p)=>sum+p.z,0)/controls.length;
  const radialDot=contacts.map((hit,i)=>hit.normal.dot(new THREE.Vector3(controls[i].x-cx,controls[i].y-cy,0).normalize()));
  const sign=radialDot.reduce((sum,d)=>sum+d,0)>=0?1:-1;
  if(radialDot.some(d=>d*sign<MIN_ALIGNMENT))return null;
  return {
    axis:'radial',origin:[cx,cy,zOrigin],radius,radialSign:sign,angleOrigin:angle,angularSpan:high-low,
    encode(point){const theta=angle+angleDelta(Math.atan2(point.y-cy,point.x-cx)-angle);return [sign*radius*(theta-angle),point.z-zOrigin,sign*(Math.hypot(point.x-cx,point.y-cy)-radius)];},
    decode(x,y,z){const theta=angle+sign*x/radius,r=radius+sign*z;if(!(r>.1))throw failure('cruza el eje de su marco radial.');return new THREE.Vector3(cx+r*Math.cos(theta),cy+r*Math.sin(theta),zOrigin+y);},
    directionAt(x){const theta=angle+sign*x/radius;return new THREE.Vector3(sign*Math.cos(theta),sign*Math.sin(theta),0);},
    normalAt(normal,x,y,z){const theta=angle+sign*x/radius,r=radius+sign*z;return new THREE.Vector3(sign*r/radius*(-normal.x*Math.sin(theta)+normal.y*Math.cos(theta)),normal.z,sign*(normal.x*Math.cos(theta)+normal.y*Math.sin(theta)));},
    accepts(point,x){const theta=angle+sign*x/radius;return (point.x-cx)*Math.cos(theta)+(point.y-cy)*Math.sin(theta)>.1;},
  };
}

function componentInChart(component,chart,boundaries=null){
  // Cylindrical coordinates are nonlinear: sample the WORLD spline first so
  // unwrapping cannot invent a different Catmull-Rom curve in chart space.
  const convert=(item,boundary)=>{
    if(boundary||chart.axis==='radial'){
      const points=(boundary||palatalContour3D(item)).map(point=>chart.encode(point)).filter((point,i,array)=>!i||vec(point).distanceTo(vec(array[i-1]))>=1e-5);
      return {...item,boundaryMode:'polyline',points};
    }
    return {...item,points:item.points.map(point=>chart.encode(vec(point)))};
  };
  return {...convert(component,boundaries?.[0]),windows:(component.windows||[]).map((window,i)=>convert({...window,boundaryMode:window.boundaryMode??component.boundaryMode},boundaries?.[i+1]))};
}

/** A chart is admitted only when its controls remain on the selected support.
 * Every sampled column must have one outward sheet. Multiple sheets, grazing
 * support and an enclosed radial axis are rejected, never flattened/smoothed. */
export function createPalatalSurfaceFrame(component,mesh){
  if(!Array.isArray(component?.points)||component.points.length<3)throw failure('necesita al menos tres puntos.');
  const controls=component.points.map(vec),allControls=[...controls,...(component.windows||[]).flatMap(window=>window.points.map(vec))];
  if(allControls.some(p=>![p.x,p.y,p.z].every(Number.isFinite)))throw failure('contiene coordenadas inválidas.');
  const queries=supportQueries(mesh),contacts=allControls.map(point=>queries.closest(point));
  if(contacts.some(hit=>hit.distance>CONTACT_MM))throw failure('se ha separado de Trabajo; vuelve a apoyar sus puntos sobre la superficie.');
  const boundaries=[palatalContour3D(component),...(component.windows||[]).map(window=>palatalContour3D({...window,boundaryMode:window.boundaryMode??component.boundaryMode}))];
  const boundaryProbes=boundaries.flat();
  const boundarySupport=boundaryProbes.map(point=>queries.closest(point).point);
  const origin=controls.reduce((sum,p)=>sum.add(p),new THREE.Vector3()).multiplyScalar(1/controls.length);
  const average=contacts.slice(0,controls.length).reduce((sum,hit)=>sum.add(hit.normal),new THREE.Vector3());
  const area=new THREE.Vector3();
  for(let i=0;i<controls.length;i++)area.add(new THREE.Vector3().subVectors(controls[i],origin).cross(new THREE.Vector3().subVectors(controls[(i+1)%controls.length],origin)));
  if(area.dot(average)<0)area.negate();
  const candidates=[planarChart(new THREE.Vector3(0,0,1),new THREE.Vector3(),true)];
  if(area.lengthSq()>1e-12)candidates.push(planarChart(area,origin));
  if(average.lengthSq()>1e-12)candidates.push(planarChart(average,origin));
  const radial=radialChart(controls,contacts.slice(0,controls.length));if(radial)candidates.push(radial);
  let lastError=null,best=null;
  for(const chart of candidates){
    const samples=new Map();
    const metadata={axis:chart.axis,origin:chart.origin,...(chart.direction?{direction:chart.direction,basis:chart.basis}:{}),
      ...(chart.axis==='radial'?{radius:chart.radius,radialSign:chart.radialSign,angleOrigin:chart.angleOrigin,angularSpan:chart.angularSpan}:{}),
      method:'contour-bound-surface-chart',controlToleranceMm:CONTACT_MM,controlResidualMm:0,minNormalAlignment:1,
      projectionSamples:0,rayCalls:0,boundaryProjectionApplied:false,maxBoundaryProjectionMm:0,
      multipleSheetsAllowed:false,thicknessDirection:chart.axis==='radial'?'radial':chart.axis==='Z'?'Z':'local-axis'};
    const sample=(x,y)=>{
      const key=`${x},${y}`;if(samples.has(key))return samples.get(key);
      metadata.projectionSamples++;metadata.rayCalls++;
      const point=chart.decode(x,y,0),direction=chart.directionAt(x,y),groups=[];
      const hits=queries.ray(point,direction).filter(hit=>chart.accepts(hit.point,x,y)&&hit.normal.dot(direction)>1e-8)
        .map(hit=>({...hit,z:chart.encode(hit.point)[2],alignment:hit.normal.dot(direction)})).sort((a,b)=>a.z-b.z);
      for(const hit of hits){const group=groups.at(-1);if(group&&Math.abs(group.z-hit.z)<=MERGE_HITS_MM){group.alignment=Math.min(group.alignment,hit.alignment);}else groups.push(hit);}
      if(!groups.length){
        // Recover exact vertex/edge contact only; no remote closest-point snap.
        const contact=queries.closest(point),alignment=contact.normal.dot(direction);
        if(contact.distance<=MERGE_HITS_MM&&alignment>=MIN_ALIGNMENT)groups.push({...contact,z:chart.encode(contact.point)[2],alignment});
      }
      if(groups.length!==1)throw projectionFailure(groups.length?'abarca más de una cara de apoyo en la misma proyección.':'sale de la superficie de apoyo.');
      const hit=groups[0];if(hit.alignment<MIN_ALIGNMENT)throw projectionFailure('atraviesa una pared tangente a su marco; necesita un parche de superficie distinto.');
      metadata.minNormalAlignment=Math.min(metadata.minNormalAlignment,hit.alignment);
      const result={z:hit.z,normal:chart.normalAt(hit.normal,x,y,hit.z).normalize()};
      if(samples.size>=300000)samples.clear();samples.set(key,result);return result;
    };
    try{
      for(let i=0;i<allControls.length;i++){
        const local=chart.encode(allControls[i]),alignment=contacts[i].normal.dot(chart.directionAt(local[0],local[1]));
        if(alignment<MIN_ALIGNMENT)throw failure('no cabe en un único marco de apoyo.');
        const z=sample(local[0],local[1]).z,residual=chart.decode(local[0],local[1],z).distanceTo(allControls[i]);
        if(residual>CONTACT_MM)throw failure('cambia de cara respecto a los puntos trazados.');
        metadata.controlResidualMm=Math.max(metadata.controlResidualMm,residual);
      }
      // Probe the same WORLD spline shown by the editor before committing to a
      // chart. A correct control hit alone cannot certify the curve between it.
      let conformBoundary=chart.axis==='radial';
      for(let i=0;i<boundaryProbes.length;i++){
        metadata.maxBoundaryProjectionMm=Math.max(metadata.maxBoundaryProjectionMm,boundaryProbes[i].distanceTo(boundarySupport[i]));
        if(!conformBoundary){
          try{const local=chart.encode(boundaryProbes[i]),z=sample(local[0],local[1]).z;
            if(chart.decode(local[0],local[1],z).distanceTo(boundarySupport[i])>CONTACT_MM)conformBoundary=true;
          }catch{conformBoundary=true;}
        }
      }
      let projectedBoundaries=null;
      if(conformBoundary){
        for(const point of boundarySupport){const local=chart.encode(point),z=sample(local[0],local[1]).z;
          if(chart.decode(local[0],local[1],z).distanceTo(point)>CONTACT_MM)throw failure('no sigue de forma continua la curva trazada en este marco.');}
        let at=0;projectedBoundaries=boundaries.map(boundary=>{const points=boundarySupport.slice(at,at+boundary.length);at+=boundary.length;return points;});
      }
      metadata.boundaryProjectionApplied=conformBoundary;
      const localComponent=componentInChart(component,chart,projectedBoundaries);
      const projectZ=(x,y)=>sample(x,y).z;projectZ.normal=(x,y)=>sample(x,y).normal.clone();
      const toWorldGeometry=geometry=>{
        if(!geometry)return geometry;
        const position=geometry.attributes.position;
        if(chart.axis!=='Z')for(let i=0;i<position.count;i++){
          const point=chart.decode(position.getX(i),position.getY(i),position.getZ(i));position.setXYZ(i,point.x,point.y,point.z);
        }
        position.needsUpdate=true;geometry.computeVertexNormals();geometry.computeBoundingBox();geometry.computeBoundingSphere();
        geometry.userData.palatal??={};geometry.userData.palatal.frame={...metadata,minNormalThicknessMm:geometry.attributes.pprThickness?geometry.attributes.pprThickness.array.reduce((a,b)=>Math.min(a,b),Infinity):null};
        return geometry;
      };
      const candidate={component:localComponent,projectZ,toWorldGeometry,metadata,
        toLocalPoint:point=>chart.encode(vec(point)),toWorldPoint:point=>chart.decode(...point)};
      if(!best||metadata.minNormalAlignment>best.metadata.minNormalAlignment+1e-9)best=candidate;
    }catch(error){lastError=error;}
  }
  if(best)return best;
  throw failure(`no admite una proyección continua única; requiere un parche de superficie. ${lastError?.message||''}`);
}

export function reanchorRestoredPalatalControls(component,mesh,sourceMesh){
  if(component.type!=='placa'||!sourceMesh)return {component,report:null};
  const work=supportQueries(mesh),source=supportQueries(sourceMesh),changes=[];
  const adapt=(part,contour)=>({...part,points:part.points.map((p,index)=>{
    const point=vec(p),contact=work.closest(point);
    if(contact.distance<=CONTACT_MM)return p;
    const origin=source.closest(point);
    if(contact.distance>.3||origin.distance>CONTACT_MM||origin.normal.dot(contact.normal)<=0)
      throw failure('necesita revisar un control que ya no coincide con su superficie original.');
    changes.push({contour,index,from:[...p],to:contact.point.toArray(),distanceMm:contact.distance,sourceResidualMm:origin.distance});
    return contact.point.toArray();
  })});
  const adjusted=adapt(component,0);
  if(component.windows)adjusted.windows=component.windows.map((window,i)=>adapt(window,i+1));
  return {component:changes.length?adjusted:component,report:changes.length?{method:'bounded-original-to-work',authoredControlsPreserved:true,maxDistanceMm:Math.max(...changes.map(c=>c.distanceMm)),limitMm:.3,changes}:null};
}

export function buildPalatalInSurfaceFrame(component,mesh,buildGeometry,sourceMesh=null){
  const context=preparePalatalSurface(component,mesh,false,sourceMesh);
  if(context.patch)return buildPalatalPatchGeometry(component,context.patch);
  const frame=context.frame;
  // Boundary probes cannot certify every interior column. If the projection
  // fails there, use the connected source patch, never another raycast sheet.
  let geometry;
  try{geometry=buildGeometry(frame.component,frame.projectZ);}catch(error){
    if(component.type!=='placa'||error?.code!=='palatal_projection_requires_patch')throw error;
    const patchContext=preparePalatalSurface(component,mesh,true,sourceMesh);
    return buildPalatalPatchGeometry(component,patchContext.patch);
  }
  try{return frame.toWorldGeometry(geometry);}catch(error){geometry?.dispose();throw error;}
}

const surfaceContexts=new WeakMap();

function preparePalatalSurface(component,mesh,requirePatch=false,sourceMesh=null){
  mesh?.updateWorldMatrix(true,false);
  const geometry=mesh?.geometry;
  if(!geometry)throw failure('necesita la superficie de Trabajo preparada.');
  const authored=component,anchored=reanchorRestoredPalatalControls(component,mesh,sourceMesh);component=anchored.component;
  const key=JSON.stringify([geometry.attributes.position?.version,geometry.index?.version,mesh.matrixWorld.elements,
    component.type,component.points,component.boundaryMode,(component.windows||[]).map(w=>[w.points,w.boundaryMode]),
    anchored.report?[authored.points,(authored.windows||[]).map(w=>w.points),sourceMesh.geometry.uuid,
      sourceMesh.geometry.attributes.position.version,sourceMesh.geometry.index?.version,sourceMesh.matrixWorld.elements]:null]);
  let cache=surfaceContexts.get(geometry);
  if(!cache||cache.tree!==geometry.boundsTree){cache={tree:geometry.boundsTree,entries:new Map()};surfaceContexts.set(geometry,cache);}
  let context=cache.entries.get(key);
  if(!context||(requirePatch&&!context.patch)){
    try{
      if(requirePatch)throw projectionFailure('necesita un parche de superficie para su interior.');
      const frame=createPalatalSurfaceFrame(component,mesh);validatePalatalWindows(frame.component);
      if(anchored.report)frame.metadata.controlReanchor=anchored.report;
      context={frame,metadata:frame.metadata};
    }catch(error){
      if(component.type!=='placa')throw error;
      const extracted=extractPalatalSurfacePatch(component,mesh);
      const patch=anchored.report?{...extracted,metrics:{...extracted.metrics,controlReanchor:anchored.report}}:extracted;
      context={patch,metadata:{axis:'surface-patch',method:'source-triangle-surface-patch',thicknessDirection:'surface-normal',controlResidualMm:patch.controlResidualMm,...patch.metrics}};
    }
    cache.entries.set(key,context);while(cache.entries.size>4)cache.entries.delete(cache.entries.keys().next().value);
  }
  // Shape cache keys exclude thickness and elevation. Always use the current
  // settings when building, never the settings present when tracing the border.
  if(context.frame){
    const local=context.frame.component;
    return {...context,frame:{...context.frame,component:{...component,points:local.points,boundaryMode:local.boundaryMode,
      windows:local.windows?.map((window,i)=>({...component.windows[i],points:window.points,boundaryMode:window.boundaryMode}))}}};
  }
  return context;
}

export function validatePalatalOnSurface(component,mesh,sourceMesh=null){
  const context=preparePalatalSurface(component,mesh,false,sourceMesh);
  return {component:context.frame?.component||component,frame:context.frame||null,metadata:context.metadata};
}

export function getPalatalSurfaceContours(component,mesh,sourceMesh=null){
  const context=preparePalatalSurface(component,mesh,false,sourceMesh),elevation=component.elevation??0;
  if(context.patch)return palatalPatchContours(context.patch,elevation);
  const frame=context.frame;
  return [frame.component,...(frame.component.windows||[]).map(window=>({...window,boundaryMode:window.boundaryMode??frame.component.boundaryMode}))]
    .map(part=>palatalContour3D(part).map(point=>frame.toWorldPoint([point.x,point.y,frame.projectZ(point.x,point.y)+elevation])));
}
