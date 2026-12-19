// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three';
import {waxProjectionWeight} from './design-geometry.js';

export function smoothNormal(mesh,point,faceIndex,interpolate=true){
  const g=mesh.geometry,p=g.attributes.position,n=g.attributes.normal,index=g.index;
  const ids=[0,1,2].map(i=>index?index.getX(faceIndex*3+i):faceIndex*3+i);
  const [a,b,c]=ids.map(i=>new THREE.Vector3().fromBufferAttribute(p,i));
  const face=new THREE.Vector3().subVectors(b,a).cross(new THREE.Vector3().subVectors(c,a)).normalize();
  if(!n)return face;
  if(!interpolate)return ids.reduce((normal,id)=>normal.add(new THREE.Vector3().fromBufferAttribute(n,id)),new THREE.Vector3()).normalize();
  const bary=THREE.Triangle.getBarycoord(point,a,b,c,new THREE.Vector3());
  if(!bary)return face;
  const normal=new THREE.Vector3();
  ids.forEach((id,i)=>normal.addScaledVector(new THREE.Vector3().fromBufferAttribute(n,id),bary.getComponent(i)));
  return normal.lengthSq()>1e-12&&normal.dot(face)>0?normal.normalize():face;
}

/** One continuous, surface-bound projection for editable and exported tubes. */
export function projectSurfacePoint(mesh,position,offset=0,waxContours=[]){
  const g=mesh.geometry,tree=g.boundsTree;
  if(!tree)throw new Error('Prepara la malla de Trabajo antes de trazar.');
  let hit=tree.closestPointToPoint(position,{});
  if(!hit)throw new Error('No se pudo adaptar la curva a Trabajo.');
  const weight=waxProjectionWeight(position,waxContours);
  if(weight>0){
    if(!g.boundingBox)g.computeBoundingBox();const b=g.boundingBox;
    const ray=new THREE.Raycaster(new THREE.Vector3(position.x,position.y,b.max.z+1),new THREE.Vector3(0,0,-1),0,b.max.z-b.min.z+2);ray.firstHitOnly=true;
    const vertical=ray.intersectObject(mesh,false)[0];
    if(vertical){
      // The transition has zero derivative at both ends. Reproject its chord
      // onto Trabajo so the centerline never floats away from its support.
      hit=weight>=1?vertical:tree.closestPointToPoint(hit.point.clone().lerp(vertical.point,weight),{});
    }
  }
  // Vertex normals are interpolated for every support, including a work mesh
  // without wax. Per-face normals made adjacent oval controls roll abruptly.
  return hit.point.clone().addScaledVector(smoothNormal(mesh,hit.point,hit.faceIndex),offset);
}
