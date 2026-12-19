// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three';
import {smoothNormal} from './surface-projection.js';

/** Adapt a barrier to the outside of its supporting PPR, never to its underside.
 * Nearest-point snapping alone changes sides when a spline chord passes inside
 * a thin curved solid. A normal carried from its controls keeps that side fixed.
 */
export function finishSurfaceProjector(mesh){
  const geometry=mesh?.geometry,tree=geometry?.boundsTree;
  if(!tree)throw new Error('Prepara Estructura antes de colocar la terminación.');
  if(!geometry.boundingBox)geometry.computeBoundingBox();
  const reach=geometry.boundingBox.getSize(new THREE.Vector3()).length()+1;
  const ray=new THREE.Raycaster();ray.firstHitOnly=false;ray.near=0;ray.far=reach*2;
  function directed(position,offset=0,direction=new THREE.Vector3(0,0,1)){
    const axis=direction.clone().normalize();
    if(axis.lengthSq()<1e-12)throw new Error('La terminación necesita una cara exterior de Estructura.');
    ray.ray.origin.copy(position).addScaledVector(axis,reach);ray.ray.direction.copy(axis).negate();
    const nearest=tree.closestPointToPoint(position,{});
    const localReach=Math.max(1,2*(nearest?.distance??0));
    let best=null,bestDistance=Infinity;
    for(const hit of ray.intersectObject(mesh,false)){
      const normal=smoothNormal(mesh,hit.point,hit.faceIndex);
      if(normal.dot(axis)<=.05)continue;
      const distance=position.distanceToSquared(hit.point);
      if(distance<=localReach*localReach&&distance<bestDistance){bestDistance=distance;best={point:hit.point,normal};}
    }
    if(!best){
      // A ray through an existing Float32 vertex can miss every incident face
      // by roundoff when its origin is displaced far along an oblique axis.
      // Recover only verified surface contact (1e-6 mm), never a distant snap
      // across the plate edge/window or onto its oppositely facing underside.
      const contact=tree.closestPointToPoint(position,{},0,1e-6);
      if(contact&&position.distanceToSquared(contact.point)<=1e-12){
        const normal=smoothNormal(mesh,contact.point,contact.faceIndex);
        if(normal.dot(axis)>.05)best={point:contact.point,normal};
      }
    }
    if(!best)throw new Error('La terminación sale de Estructura. Acerca el trazo o reduce su ancho.');
    return best.point.clone().addScaledVector(best.normal,offset);
  }
  const project=(position,offset=0)=>{
    const hit=tree.closestPointToPoint(position,{});
    if(!hit)throw new Error('No se encontró Estructura bajo la terminación.');
    const normal=smoothNormal(mesh,hit.point,hit.faceIndex);
    // The authored 3D point chooses its support, including a lingual face
    // whose outward normal has negative Z. Remeshing can move that face by
    // microns: this does not make the control a legacy point below the metal.
    // Subsequent samples carry this local normal via directed projection.
    return hit.point.clone().addScaledVector(normal,offset);
  };
  project.directed=directed;
  project.availableWidth=(position,direction,normal,width)=>{
    const along=direction.clone().normalize(),axis=normal.clone().normalize(),across=along.clone().cross(axis).normalize();
    const plane=new THREE.Plane().setFromNormalAndCoplanarPoint(across,position),intervals=[];
    tree.shapecast({
      intersectsBounds:box=>{
        if(!plane.intersectsBox(box))return false;
        const center=box.getCenter(new THREE.Vector3()).sub(position),half=box.getSize(new THREE.Vector3()).multiplyScalar(.5),at=center.dot(along),span=Math.abs(along.x)*half.x+Math.abs(along.y)*half.y+Math.abs(along.z)*half.z;
        return at+span>=-1e-7&&at-span<=width+1e-7;
      },
      intersectsTriangle:triangle=>{
        if(triangle.getNormal(new THREE.Vector3()).dot(axis)<=.01)return false;
        const points=[triangle.a,triangle.b,triangle.c],distances=points.map(point=>plane.distanceToPoint(point)),cuts=[];
        for(let i=0;i<3;i++){
          const j=(i+1)%3,a=distances[i],b=distances[j];
          if(Math.abs(a)<=1e-9)cuts.push(points[i].clone().sub(position).dot(along));
          if(a*b<0)cuts.push(points[i].clone().lerp(points[j],a/(a-b)).sub(position).dot(along));
        }
        if(cuts.length>=2)intervals.push([Math.min(...cuts),Math.max(...cuts)]);return false;
      },
    });
    // Exact projected triangle coverage finds even a window narrower than a
    // sampling step. Stop at the first gap; a far island is never a support.
    intervals.sort((a,b)=>a[0]-b[0]);let end=0;
    for(const[a,b]of intervals){if(b< -1e-7)continue;if(a>end+1e-7)break;end=Math.max(end,b);if(end>=width)return width;}
    return Math.max(0,end);
  };
  return project;
}
