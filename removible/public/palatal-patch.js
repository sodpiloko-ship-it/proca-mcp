// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three';
import {palatalThicknessProfile} from './palatal-surface.js';
import {validatePalatalSolid} from './palatal-triangulation.js';
import {capChart,adjustCapDirections,retriangulateCap} from './palatal-cap.js';
import {hasCapCrossing,protectCapSections} from './palatal-cap-sections.js';

const edgeKey=(a,b)=>a<b?`${a}:${b}`:`${b}:${a}`;

function distancesOnPatch(positions,triangles,boundary){
  const adjacent=Array.from({length:positions.length},()=>new Map());
  for(const tri of triangles)for(let i=0;i<3;i++){
    const a=tri[i],b=tri[(i+1)%3],length=positions[a].distanceTo(positions[b]);
    adjacent[a].set(b,length);adjacent[b].set(a,length);
  }
  const distances=new Float64Array(positions.length).fill(Infinity),heap=[];
  const push=(id,distance)=>{
    let at=heap.length;heap.push({id,distance});
    while(at){const parent=(at-1)>>1;if(heap[parent].distance<=distance)break;heap[at]=heap[parent];at=parent;}
    heap[at]={id,distance};
  };
  const pop=()=>{
    const first=heap[0],last=heap.pop();if(!heap.length)return first;
    let at=0;
    while(at*2+1<heap.length){let child=at*2+1;if(child+1<heap.length&&heap[child+1].distance<heap[child].distance)child++;
      if(heap[child].distance>=last.distance)break;heap[at]=heap[child];at=child;}
    heap[at]=last;return first;
  };
  for(const id of boundary){distances[id]=0;push(id,0);}
  while(heap.length){const item=pop();if(item.distance!==distances[item.id])continue;
    for(const[next,length]of adjacent[item.id]){const d=item.distance+length;if(d<distances[next]){distances[next]=d;push(next,d);}}
  }
  if(distances.some(d=>!Number.isFinite(d)))throw new Error('El parche del palatino contiene una región sin conexión con su borde.');
  return {distances,adjacent};
}

// Average only displacement directors, over intrinsic (edge-walk) distances.
// The contact skin and its triangles are never smoothed or reprojected.
export function regularizePalatalDirectors(normals,positions,triangles,adjacent,radius,sampled=positions.length>4096){
  const started=performance.now();let visits=0;
  const areas=new Float64Array(positions.length);
  for(const[a,b,c]of triangles){const area=new THREE.Vector3().subVectors(positions[b],positions[a]).cross(new THREE.Vector3().subVectors(positions[c],positions[a])).length()/6;for(const i of[a,b,c])areas[i]+=area;}
  const distances=new Float64Array(positions.length),seen=new Uint32Array(positions.length),result=[];
  const spacing=radius/4,covered=sampled?new Uint8Array(positions.length):null;
  const sums=sampled?new Float64Array(positions.length*3):null;
  let seeds=0;
  for(let seed=0;seed<positions.length;seed++){
    if(covered?.[seed])continue;
    seeds++;
    const visited=sampled?[]:null,visitedDistances=sampled?[]:null;
    const stamp=seed+1,queue=[[seed,0]];seen[seed]=stamp;distances[seed]=0;let nx=0,ny=0,nz=0;
    const push=(id,d)=>{let at=queue.length;queue.push([id,d]);while(at){const p=(at-1)>>1;if(queue[p][1]<=d)break;queue[at]=queue[p];at=p;}queue[at]=[id,d];};
    const pop=()=>{const value=queue[0],last=queue.pop();if(!queue.length)return value;let at=0;while(at*2+1<queue.length){let c=at*2+1;if(c+1<queue.length&&queue[c+1][1]<queue[c][1])c++;if(queue[c][1]>=last[1])break;queue[at]=queue[c];at=c;}queue[at]=last;return value;};
    while(queue.length){const[id,d]=pop();if(d!==distances[id])continue;
      if(++visits>30000000||(visits%32768===0&&performance.now()-started>20000))throw new Error('El campo de grosor del palatino excede el presupuesto local. Reduce la extensión o el grosor.');
      if(sampled){if(d<=spacing)covered[id]=1;if(d<2*spacing){visited.push(id);visitedDistances.push(d);}}
      const weight=areas[id]*Math.exp(-2*(d/radius)**2);nx+=normals[id].x*weight;ny+=normals[id].y*weight;nz+=normals[id].z*weight;
      for(const[next,length]of adjacent[id]){const candidate=d+length;if(candidate>radius)continue;if(seen[next]!==stamp||candidate<distances[next]){seen[next]=stamp;distances[next]=candidate;push(next,candidate);}}
    }
    const direction=new THREE.Vector3(nx,ny,nz);
    if(direction.lengthSq()<1e-20)throw new Error('Las direcciones del parche del palatino se cancelan.');
    direction.normalize();
    if(sampled){
      // Both coverage and interpolation walk connected triangles. Nearby
      // opposing walls cannot influence each other through empty space.
      for(let k=0;k<visited.length;k++){
        const id=visited[k],weight=(1-visitedDistances[k]/(2*spacing))**2;
        sums[id*3]+=direction.x*weight;sums[id*3+1]+=direction.y*weight;sums[id*3+2]+=direction.z*weight;
      }
    }else result.push(direction);
  }
  if(sampled)for(let i=0;i<positions.length;i++){
    const direction=new THREE.Vector3(sums[i*3],sums[i*3+1],sums[i*3+2]);
    if(!covered[i]||direction.lengthSq()<1e-20)throw new Error('El campo de grosor del palatino dejó una región sin cobertura.');
    result.push(direction.normalize());
  }
  return {directions:result,visits,seeds,spacingMm:sampled?spacing:0,method:sampled?'geodesic-sampled':'per-vertex',ms:performance.now()-started};
}

/** Build an offset shell from the actual triangles of Work. The contact skin
 * is preserved; edge-ramp distances walk the patch instead of crossing empty
 * space to the opposing tooth wall. A native FULL validation remains required. */
export function buildPalatalPatchGeometry(component,patch){
  if(component.type==='cera')throw new Error('El parche de superficie está reservado al palatino.');
  if(component.corrugation&&component.corrugation!=='none')throw new Error('Desactiva la textura para construir este palatino por parche de superficie.');
  const {positions,triangles,boundaryLoops}=patch;
  // Check the manufactured boundary, including fallback patches. Euclidean
  // segment separation is a conservative lower bound on surface bar width.
  let minBarWidthMm=Infinity;
  const distance=(a,b,c,d)=>{
    const u=b.clone().sub(a),v=d.clone().sub(c),w=a.clone().sub(c),aa=u.dot(u),bb=u.dot(v),cc=v.dot(v),dd=u.dot(w),ee=v.dot(w),det=aa*cc-bb*bb;
    const endpoint=(p,x,y)=>new THREE.Line3(x,y).closestPointToPoint(p,true,new THREE.Vector3()).distanceTo(p);
    let result=Math.min(endpoint(a,c,d),endpoint(b,c,d),endpoint(c,a,b),endpoint(d,a,b));
    if(det>1e-20){const s=(bb*ee-cc*dd)/det,t=(aa*ee-bb*dd)/det;if(s>=0&&s<=1&&t>=0&&t<=1)result=Math.min(result,w.addScaledVector(u,s).addScaledVector(v,-t).length());}
    return result;
  };
  for(let i=0;i<boundaryLoops.length;i++)for(let j=i+1;j<boundaryLoops.length;j++){
    const a=boundaryLoops[i],b=boundaryLoops[j];
    for(let k=0;k<a.length;k++)for(let l=0;l<b.length;l++)minBarWidthMm=Math.min(minBarWidthMm,distance(positions[a[k]],positions[a[(k+1)%a.length]],positions[b[l]],positions[b[(l+1)%b.length]]));
  }
  if(minBarWidthMm<1-1e-6)throw new Error(`Barra del palatino ${minBarWidthMm.toFixed(3)} mm: necesita al menos 1.000 mm entre ventanas y borde.`);
  if(positions.length>150000||triangles.length>250000)throw new Error('El parche del palatino excede el presupuesto de geometría.');
  const boundary=new Set(boundaryLoops.flat()),{distances,adjacent}=distancesOnPatch(positions,triangles,boundary);
  let reach=0;for(const d of distances)reach=Math.max(reach,d);
  if(!(reach>1e-5))throw new Error('El contorno del palatino no delimita suficiente superficie interior.');
  const profile=palatalThicknessProfile(component,reach),elevation=component.elevation??0;
  if(!Number.isFinite(elevation))throw new Error('La elevación del palatino no es válida.');
  const normals=patch.normals?.map(n=>n.clone())||positions.map(()=>new THREE.Vector3());
  if(!patch.normals)for(const[a,b,c]of triangles){
    const normal=new THREE.Vector3().subVectors(positions[b],positions[a]).cross(new THREE.Vector3().subVectors(positions[c],positions[a]));
    for(const i of[a,b,c])normals[i].add(normal);
  }
  for(const normal of normals){if(normal.lengthSq()<1e-20)throw new Error('La orientación local del palatino es ambigua.');normal.normalize();}
  // The normal offset folds when it exceeds local radii of curvature. Average
  // the displacement directions at twice the maximum offset scale, preserving
  // the base and the exact requested length of each skin-to-skin section.
  const directorRadiusMm=2*(profile.thickness+profile.reinforcement),directorField=regularizePalatalDirectors(normals,positions,triangles,adjacent,directorRadiusMm),directors=directorField.directions;
  // A local ridge can tilt the averaged displacement beyond the admitted
  // cone. Constrain only that displacement, preserving the contact skin and
  // the requested perpendicular thickness. Native output still requires FULL.
  let constrainedDirectors=0;
  const minimumAlignment=Math.cos(Math.PI/6)+1e-8;
  for(let i=0;i<directors.length;i++){
    const direction=directors[i],normal=normals[i],alignment=direction.dot(normal);
    if(alignment<=0)throw new Error('El grosor del palatino cambia al lado interior de su superficie.');
    if(alignment<minimumAlignment){
      const tangent=direction.clone().addScaledVector(normal,-alignment).normalize();
      direction.copy(normal).multiplyScalar(minimumAlignment).addScaledVector(tangent,Math.sqrt(1-minimumAlignment**2));
      constrainedDirectors++;
    }
  }
  let minDirectorNormalAlignment=1,minNormalThicknessMm=Infinity;
  const count=positions.length,topIndices=[];
  let values=new Float32Array(count*2),vertexValues=new Float32Array(count*6);
  for(let i=0;i<count;i++){
    const alignment=directors[i].dot(normals[i]);minDirectorNormalAlignment=Math.min(minDirectorNormalAlignment,alignment);
    if(alignment<=0)throw new Error('El grosor del palatino cambia al lado interior de su superficie.');
    const nominal=profile.height(distances[i]);
    if(alignment<Math.cos(Math.PI/6))throw new Error(`Grosor perpendicular ${(nominal*alignment).toFixed(3)} mm: alineación insuficiente para compensar el palatino. Ajusta el contorno.`);
    const height=nominal/alignment,bottom=positions[i].clone().addScaledVector(normals[i],elevation),top=bottom.clone().addScaledVector(directors[i],height);
    minNormalThicknessMm=Math.min(minNormalThicknessMm,height*alignment);
    if(height*alignment<profile.edgeThickness-1e-6)throw new Error(`Grosor perpendicular del palatino ${(height*alignment).toFixed(3)} mm menor que ${profile.edgeThickness.toFixed(3)} mm. Ajusta el contorno o el grosor.`);
    vertexValues.set(bottom.toArray(),i*3);vertexValues.set(top.toArray(),(i+count)*3);topIndices.push(i+count);
    const actual=Math.hypot(vertexValues[(i+count)*3]-vertexValues[i*3],vertexValues[(i+count)*3+1]-vertexValues[i*3+1],vertexValues[(i+count)*3+2]-vertexValues[i*3+2]);
    values[i]=values[i+count]=actual*alignment;
  }
  let capFaces=null,capStats=null;
  if(patch.metrics?.method==='source-continuous-triangle-cut'){
    const bottom=positions.map((_,i)=>new THREE.Vector3().fromArray(vertexValues,i*3));
    const original=positions.map((_,i)=>new THREE.Vector3().fromArray(vertexValues,(i+count)*3));
    const started=performance.now();
    const checkBudget=()=>{if(performance.now()-started>20000)throw Error('La reparación local de la tapa del palatino excede el presupuesto de tiempo.');};
    if(hasCapCrossing(original,triangles,bottom,boundaryLoops,checkBudget)){
      const axis=capChart(bottom,triangles,checkBudget);
      if(axis){
        const top=original.map(p=>p.clone()),heights=Array.from(distances,d=>profile.height(d));
        adjustCapDirections(top,bottom,normals,triangles,boundaryLoops,heights,axis,checkBudget);
        for(const p of top)p.set(Math.fround(p.x),Math.fround(p.y),Math.fround(p.z));
        const adjusted=retriangulateCap(top,triangles,axis,checkBudget);
        const repaired=protectCapSections(bottom,original,top,triangles,adjusted.faces,normals,heights,profile,axis,checkBudget);
        capFaces=repaired.faces;capStats=repaired.stats;
        const points=new Float32Array((count+repaired.top.length)*3);
        points.set(vertexValues.subarray(0,count*3));
        for(let i=0;i<repaired.top.length;i++)repaired.top[i].toArray(points,(count+i)*3);
        vertexValues=points;
        const attributes=new Float32Array(count+repaired.top.length);attributes.set(values);
        let storedMinimumAlignment=1,storedMinimumThickness=Infinity;
        for(let i=0;i<count;i++){
          const delta=top[i].clone().sub(bottom[i]),perpendicular=delta.dot(normals[i]);
          const alignment=perpendicular/delta.length();
          if(Math.abs(perpendicular-heights[i])>.00001 || alignment<Math.cos(Math.PI/6))throw Error('La tapa del palatino no conserva el perfil perpendicular.');
          storedMinimumAlignment=Math.min(storedMinimumAlignment,alignment);
          storedMinimumThickness=Math.min(storedMinimumThickness,perpendicular);
          attributes[i]=attributes[count+i]=perpendicular;
        }
        capStats.storedMinimumAlignment=storedMinimumAlignment;capStats.storedMinimumThicknessMm=storedMinimumThickness;
        for(let i=count;i<repaired.top.length;i++)attributes[count+i]=repaired.profileValues[i];
        values=attributes;
      }
    }
  }
  const indices=[],edges=new Map();
  for(const[a,b,c]of triangles){
    indices.push(c,b,a);
    if(!capFaces)indices.push(a+count,b+count,c+count);
    for(const[u,v]of[[a,b],[b,c],[c,a]]){const key=edgeKey(u,v),edge=edges.get(key);if(edge)edge.count++;else edges.set(key,{a:u,b:v,count:1});}
  }
  const capRim=new Map();
  if(capFaces){
    const exposed=new Map();
    for(const [a,b,c] of capFaces){
      indices.push(a+count,b+count,c+count);
      for(const [u,v] of [[a,b],[b,c],[c,a]]){
        const k=edgeKey(u,v);if(exposed.has(k))exposed.delete(k);else exposed.set(k,[u,v]);
      }
    }
    for(const [u,v] of exposed.values())capRim.set(u,v);
  }
  for(const{a,b,count:n}of edges.values()){
    if(n===1){
      indices.push(a,b,b+count);
      if(!capFaces)indices.push(a,b+count,a+count);
      else{
        let u=a;
        do{
          const v=capRim.get(u);
          if(v===undefined || (v<count && v!==b))throw Error('El borde de la tapa del palatino no corresponde a su pared.');
          capRim.delete(u);indices.push(a,v+count,u+count);u=v;
        }while(u!==b);
      }
    }
    else if(n!==2)throw new Error('El parche del palatino no es una superficie continua.');
  }
  validatePalatalSolid(vertexValues,indices);
  const geometry=new THREE.BufferGeometry().setAttribute('position',new THREE.BufferAttribute(vertexValues,3));
  geometry.setAttribute('pprThickness',new THREE.BufferAttribute(values,1));geometry.setIndex(indices);
  geometry.computeVertexNormals();geometry.computeBoundingBox();geometry.computeBoundingSphere();
  const {thickness,reinforcement,taperWidth,edgeRamp,edgeThickness,effectiveTaper,effectiveEdgeRamp}=profile;
  geometry.userData.palatal={thickness,reinforcement,taperWidth,edgeRamp,edgeThickness,effectiveTaper,effectiveEdgeRamp,
    baseVertices:count,topIndices,boundaryIndices:[...boundary],rimPlaneZ:null,windows:boundaryLoops.length-1,minBarWidthMm,
    frame:{axis:'surface-patch',method:'source-triangle-surface-patch',thicknessDirection:'surface-normal',
      rampDistanceMethod:'surface-edge-geodesic',supportTrianglesPreserved:elevation===0,controlResidualMm:patch.controlResidualMm,...patch.metrics}};
  Object.assign(geometry.userData.palatal.frame,{directorRadiusMm,directorSamples:directorField.visits,directorSeeds:directorField.seeds,directorSpacingMm:directorField.spacingMm,directorMethod:directorField.method,directorMs:directorField.ms,constrainedDirectors,minDirectorNormalAlignment,minNormalThicknessMm,thicknessDirection:'intrinsic-averaged-normal'});
  if(capStats)Object.assign(geometry.userData.palatal.frame,capStats);
  return geometry;
}

export function palatalPatchContours(patch,elevation=0){
  return patch.boundaryLoops.map(loop=>loop.map(i=>patch.positions[i].clone().addScaledVector(patch.normals?.[i]||new THREE.Vector3(),elevation)));
}
