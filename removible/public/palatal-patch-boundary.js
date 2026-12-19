// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three';

const cache=new WeakMap(),MAX_VISITS=250000,MAX_SOURCE_FACES=2000000,MAX_CONTROLS=4096,MAX_GUIDE_STEPS=25000,MAX_ADDED_FACES=200000;
const MAX_TRACE_ADJUSTMENT_MM=.05;
const fail=message=>{throw new Error(`Parche del palatino: ${message}`);};
const vector=p=>new THREE.Vector3(...p);
const edgeKey=(a,b,n)=>Math.min(a,b)*n+Math.max(a,b);
const cross=(a,b,c)=>new THREE.Vector3().subVectors(b,a).cross(new THREE.Vector3().subVectors(c,a));

function heap(){
 const values=[];
 return {get length(){return values.length;},push(id,cost){let i=values.length;values.push([id,cost]);while(i){const p=(i-1)>>1;if(values[p][1]<=cost)break;values[i]=values[p];i=p;}values[i]=[id,cost];},pop(){const first=values[0],last=values.pop();if(values.length){let i=0;while(2*i+1<values.length){let c=2*i+1;if(c+1<values.length&&values[c+1][1]<values[c][1])c++;if(values[c][1]>=last[1])break;values[i]=values[c];i=c;}values[i]=last;}return first;}};
}

function pointPolylineDistance(point,line){
 let best=Infinity;
 for(let i=1;i<line.length;i++){
  const a=line[i-1],b=line[i],dx=b.x-a.x,dy=b.y-a.y,dz=b.z-a.z,length=dx*dx+dy*dy+dz*dz;
  const t=length?Math.max(0,Math.min(1,((point.x-a.x)*dx+(point.y-a.y)*dy+(point.z-a.z)*dz)/length)):0;
  best=Math.min(best,Math.hypot(point.x-a.x-t*dx,point.y-a.y-t*dy,point.z-a.z-t*dz));
 }
 return best;
}

// Two piecewise linear paths parameterized by their own arc lengths. Between
// successive knots their difference is linear, so the endpoint distances bound
// every intervening point in both directions, including points on folded faces.
function traceDeviation(original,adjusted){
 const knots=path=>{
  const result=[0];
  for(let i=1;i<path.length;i++)result.push(result[i-1]+path[i].distanceTo(path[i-1]));
  const total=result.at(-1);
  return total?result.map(length=>length/total):result;
 };
 const a=knots(original),b=knots(adjusted);let ia=0,ib=0,maximum=0;
 const value=(path,times,at,t,out)=>at+1<path.length&&times[at+1]>times[at]
  ?out.lerpVectors(path[at],path[at+1],(t-times[at])/(times[at+1]-times[at])):out.copy(path[at]);
 const pa=new THREE.Vector3(),pb=new THREE.Vector3();
 for(const t of [...a,...b].sort((x,y)=>x-y)){
  while(ia+1<a.length&&a[ia+1]<=t)ia++;
  while(ib+1<b.length&&b[ib+1]<=t)ib++;
  maximum=Math.max(maximum,value(original,a,ia,t,pa).distanceTo(value(adjusted,b,ib,t,pb)));
 }
 return maximum;
}

// Keep the original mesh immutable across the initial cut and any retry. Most
// vertices are outside the trace, so materialise mutable incidence sets only
// around the boundary. The shared adjacency fits in two typed arrays.
function prepareSupport(position,index,world){
 const positions=Array.from({length:position.count},(_,i)=>new THREE.Vector3().fromBufferAttribute(position,i).applyMatrix4(world));
 const normals=positions.map(()=>new THREE.Vector3()),offsets=new Uint32Array(positions.length+1);
 const normal=new THREE.Vector3(),side=new THREE.Vector3();
 const triangles=Array.from({length:index.count/3},(_,i)=>{
  const face=[index.getX(3*i),index.getX(3*i+1),index.getX(3*i+2)];
  normal.subVectors(positions[face[1]],positions[face[0]]).cross(side.subVectors(positions[face[2]],positions[face[0]]));
  for(const v of face){offsets[v+1]++;normals[v].add(normal);}
  return face;
 });
 for(let v=0;v<positions.length;v++){offsets[v+1]+=offsets[v];normals[v].normalize();}
 const write=offsets.slice(),faces=new Uint32Array(index.count);
 for(let i=0;i<triangles.length;i++)for(const v of triangles[i])faces[write[v]++]=i;
 return {positions,normals,triangles,offsets,faces};
}

/** Source mesh is immutable. Controls are inserted in their actual support
 * triangles, then joined by continuous local triangle cuts, never across empty space.
 * Returned arrays are shared by the cache: callers must not mutate them. */
export function extractPalatalSurfacePatch(component,mesh){
 const source=mesh?.geometry,position=source?.attributes?.position,index=source?.index,tree=source?.boundsTree;
 if(!position||!index||!tree)fail('prepara Trabajo indexado antes de generar.');
 if(index.count/3>MAX_SOURCE_FACES)fail('Trabajo supera el límite del parche local.');
 mesh.updateWorldMatrix(true,false);
 const world=mesh.matrixWorld.clone(),inverse=world.clone().invert();
 if(world.determinant()<=0)fail('Trabajo necesita una orientación exterior válida.');
 let contours=[component,...(component.windows||[]).map(window=>({...window,boundaryMode:window.boundaryMode??component.boundaryMode}))];
 if(contours.some(c=>!Array.isArray(c.points)||c.points.length<3))fail('cada borde necesita tres controles.');
 if(contours.some(c=>c.points.some(p=>!Array.isArray(p)||p.length!==3||!p.every(Number.isFinite))))fail('el contorno tiene coordenadas inválidas.');
 if(contours.reduce((sum,c)=>sum+c.points.length,0)>MAX_CONTROLS)fail('el contorno supera el límite local de controles.');
 contours=contours.map(c=>({...c,points:c.points.length>3&&vector(c.points[0]).distanceTo(vector(c.points.at(-1)))<1e-5?c.points.slice(0,-1):c.points}));
 const signature=JSON.stringify([position.version,index.version,world.elements,contours.map(c=>[c.points,c.boundaryMode])]);
 const cached=cache.get(source);if(cached?.signature===signature&&cached.position===position&&cached.index===index&&cached.tree===tree)return cached.result;
 const started=performance.now();
 const support=prepareSupport(position,index,world);
 const attempt=adjustment=>cutSurface(contours,position,index,tree,world,inverse,started,adjustment,support);
 let result;
 try{result=attempt(null);}catch(error){
  if(!error.crossing)throw error;
  const {contour,spans,originalTrace}=error.crossing;
  // First prove that the authored polygon is simple across this short turn.
  // A deliberately crossed polygon or an intersecting window remains invalid.
  const adjusted={contour,spans,limit:Infinity,originalTrace:null};
  try{attempt(adjusted);}catch{throw error;}
  adjusted.originalTrace=originalTrace;
  for(const limit of [.015,MAX_TRACE_ADJUSTMENT_MM]){
   adjusted.limit=limit;
   try{result=attempt(adjusted);break;}catch(next){
    if(!next.crossing&&!next.traceTooFar)throw next;
   }
  }
  if(!result)throw error;
 }
 cache.set(source,{signature,position,index,tree,result});return result;
}

function cutSurface(contours,position,index,tree,world,inverse,started,adjustment,support){
 const positions=support.positions.slice(),normals=support.normals.slice(),triangles=support.triangles.slice();
 const modified=new Map();
 const incident=v=>{
  if(!modified.has(v))modified.set(v,v<position.count?new Set(support.faces.subarray(support.offsets[v],support.offsets[v+1])):new Set());
  return modified.get(v);
 };
 const replaceFace=(id,face)=>{triangles[id].forEach(v=>incident(v).delete(id));triangles[id]=face;face.forEach(v=>incident(v).add(id));};
 const appendFace=face=>{if(triangles.length>=index.count/3+MAX_ADDED_FACES)fail('el corte supera el límite local de caras.');const id=triangles.length;triangles.push(face);face.forEach(v=>incident(v).add(id));};
 const descendants=new Map(),sourceFaces=triangles.map((_,i)=>i);
 // Keys remain stable as new support vertices are inserted.
 const capacity=position.count+MAX_ADDED_FACES+1,owners=new Map(),splitEdges=new Map(),trace=[];
 let activeSpan,firstCrossing,maxGuideAdjustmentMm=0,maxTraceAdjustmentMm=0,maxOtherTraceDeviationMm=0;
 const registerSplit=(faceId,newFace)=>{
  const origin=sourceFaces[faceId],list=descendants.get(origin)||[origin];
  list.push(newFace);descendants.set(origin,list);sourceFaces[newFace]=origin;
 };
 let controlResidualMm=0,insertedControls=0;
 const anchor=(point,isControl=true)=>{
  const query=vector(point),hit=tree.closestPointToPoint(query.clone().applyMatrix4(inverse),{});
  if(!hit)fail('un control no encuentra su superficie.');
  const contact=hit.point.clone().applyMatrix4(world),distance=contact.distanceTo(query);
  if(isControl&&distance>.05)fail('un control se separa más de 0.05 mm de Trabajo.');
  if(isControl)controlResidualMm=Math.max(controlResidualMm,distance);
  const candidates=descendants.get(hit.faceIndex)||[hit.faceIndex];let faceId=-1,bary;
  for(const id of candidates){const f=triangles[id],b=THREE.Triangle.getBarycoord(contact,...f.map(i=>positions[i]),new THREE.Vector3());if(b&&Math.min(b.x,b.y,b.z)>=-1e-7){faceId=id;bary=b;break;}}
  if(faceId<0)fail('no se puede insertar el control en su cara de apoyo.');
  const face=triangles[faceId];
  // Guide samples that round to the same Float32 neighbourhood must share
  // their support vertex; a new sliver cannot survive the mesh export.
  const vertexSnap=isControl?1e-6:Math.max(1e-6,Math.max(Math.abs(contact.x),Math.abs(contact.y),Math.abs(contact.z))*2**-22);
  for(const id of face)if(positions[id].distanceTo(contact)<=vertexSnap){if(isControl)controlResidualMm=Math.max(controlResidualMm,positions[id].distanceTo(query));return id;}
  let edgeAt;
  for(let k=0;k<3;k++){
   const projected=new THREE.Line3(positions[face[k]],positions[face[(k+1)%3]]).closestPointToPoint(contact,true,new THREE.Vector3());
   if(projected.distanceTo(contact)<=1e-6){edgeAt=k;contact.copy(projected);if(isControl)controlResidualMm=Math.max(controlResidualMm,contact.distanceTo(query));break;}
  }
  const sourceFace=[0,1,2].map(k=>index.getX(3*hit.faceIndex+k));
  const sourceBary=THREE.Triangle.getBarycoord(contact,...sourceFace.map(i=>positions[i]),new THREE.Vector3());
  const normal=new THREE.Vector3();sourceFace.forEach((id,i)=>normal.addScaledVector(normals[id],sourceBary.getComponent(i)));normal.normalize();
  const id=positions.length;positions.push(contact);normals.push(normal);if(isControl)insertedControls++;
  // A point on an edge must split BOTH incident triangles, preserving seams.
  const split=(at,opposite)=>{
   const old=triangles[at],a=old[opposite],b=old[(opposite+1)%3],c=old[(opposite+2)%3];
   replaceFace(at,[a,id,c]);const added=triangles.length;appendFace([id,b,c]);return added;
  };
  if(edgeAt!==undefined){
   const a=face[edgeAt],b=face[(edgeAt+1)%3],touching=[];
   for(const at of incident(a)){const f=triangles[at];for(let j=0;j<3;j++)if(f[j]===a&&f[(j+1)%3]===b||f[j]===b&&f[(j+1)%3]===a){touching.push([at,j]);break;}}
   if(touching.length!==2)fail('el control toca un borde no manifold de Trabajo.');
   const key=edgeKey(a,b,capacity),owner=owners.get(key);
   if(owner){
    splitEdges.set(key,id);
    owners.set(edgeKey(a,id,capacity),owner);owners.set(edgeKey(id,b,capacity),owner);
    firstCrossing??=[owner,activeSpan];
   }
   for(const [at,j]of touching)registerSplit(at,split(at,j));
  }else{
   const [a,b,c]=face;replaceFace(faceId,[a,b,id]);registerSplit(faceId,triangles.length);appendFace([b,c,id]);registerSplit(faceId,triangles.length);appendFace([c,a,id]);
  }
  return id;
 };
 const anchors=contours.map(contour=>contour.points.map(p=>anchor(p)));
 if(new Set(anchors.flat()).size!==anchors.flat().length)fail('los contornos comparten o repiten un control.');
 const allAnchors=new Set(anchors.flat()),used=new Set();
 let pathVisits=0,boundaryLengthMm=0,maxBoundaryToSplineMm=0,guideSteps=0;
 // Intersect a local normal plane with connected source triangles. Unlike an
 // edge-graph route, these segments cross triangle interiors continuously;
 // splitting both incident faces keeps the resulting contact surface exact.
 const route=(start,end)=>{
  if(start===end)return [start];
  const a=positions[start],b=positions[end],axis=b.clone().sub(a),length=axis.length();
  const planeNormal=normals[start].clone().add(normals[end]).cross(axis).normalize();
  if(planeNormal.lengthSq()<.5)fail('el borde tiene una dirección de superficie ambigua.');
  const nodes=[],nodeIds=new Map(),graph=[],faces=[...incident(start)],seen=new Set();
  const node=(key,point,vertex,edge)=>{if(!nodeIds.has(key)){nodeIds.set(key,nodes.length);nodes.push({point,vertex,edge});graph.push(new Set());}return nodeIds.get(key);};
  const startNode=node(`v${start}`,a,start),endNode=node(`v${end}`,b,end),radius=Math.max(2,length*3);
  for(let at=0;at<faces.length;at++){
   const f=faces[at];if(seen.has(f))continue;seen.add(f);
   if(seen.size>MAX_VISITS||++pathVisits>2000000||pathVisits%2048===0&&performance.now()-started>30000)fail('el recorrido sobre Trabajo excede el límite local.');
   const face=triangles[f],cuts=[],signed=face.map(id=>planeNormal.dot(positions[id].clone().sub(a)));
   for(let j=0;j<3;j++){
    const u=face[j],v=face[(j+1)%3],du=signed[j],dv=signed[(j+1)%3];
    if(Math.abs(du)<1e-8)cuts.push(node(`v${u}`,positions[u],u));
    if(du*dv<0&&Math.abs(du)>=1e-8&&Math.abs(dv)>=1e-8){
     const p=positions[u].clone().lerp(positions[v],du/(du-dv));
     cuts.push(node(`e${Math.min(u,v)}:${Math.max(u,v)}`,p,undefined,[u,v]));
    }
   }
   const unique=[...new Set(cuts)].filter(id=>nodes[id].point.distanceTo(a)<radius&&nodes[id].point.distanceTo(b)<radius);
   if(unique.length<2)continue;
   for(const id of unique){
    const item=nodes[id];
    if(item.vertex!==undefined){for(const next of incident(item.vertex))if(!seen.has(next))faces.push(next);}
    else for(const next of incident(item.edge[0]))if(incident(item.edge[1]).has(next)&&!seen.has(next))faces.push(next);
    for(const other of unique)if(other!==id){graph[id].add(other);graph[other].add(id);}
   }
  }
  const distance=new Float64Array(nodes.length).fill(Infinity),previous=new Int32Array(nodes.length).fill(-1),queue=heap();distance[startNode]=0;queue.push(startNode,0);
  while(queue.length){const [at,cost]=queue.pop();if(cost>distance[at])continue;if(at===endNode)break;
   for(const next of graph[at]){const vertex=nodes[next].vertex;if(next!==endNode&&vertex!==undefined&&(used.has(vertex)||allAnchors.has(vertex)))continue;
    const candidate=cost+nodes[at].point.distanceTo(nodes[next].point);if(candidate<distance[next]){distance[next]=candidate;previous[next]=at;queue.push(next,candidate);}
   }
  }
  if(!Number.isFinite(distance[endNode]))fail('no existe un corte local continuo sobre Trabajo.');
  const path=[endNode];while(path.at(-1)!==startNode){const next=previous[path.at(-1)];if(next<0||path.length>nodes.length)fail('el corte no se pudo reconstruir.');path.push(next);}path.reverse();
  return path.map(id=>nodes[id].vertex??anchor(nodes[id].point.toArray(),false)).filter((id,i,ids)=>!i||id!==ids[i-1]);
 };
 const loops=contours.map((contour,ci)=>{
  const controls=contour.points.map(vector),curve=contour.boundaryMode==='polyline'?null:new THREE.CatmullRomCurve3(controls,true,'centripetal'),loop=[];
  for(let i=0;i<controls.length;i++){
   activeSpan={ci,i};
   const next=(i+1)%controls.length,steps=Math.max(2,Math.ceil(controls[i].distanceTo(controls[next])/.3));
   guideSteps+=steps;if(guideSteps>MAX_GUIDE_STEPS)fail('la guía supera el límite local de subdivisiones.');
   const guide=Array.from({length:steps+1},(_,j)=>curve?curve.getPoint((i+j/steps)/controls.length):controls[i].clone().lerp(controls[next],j/steps));
   const changedSpan=adjustment?.contour===ci&&adjustment.spans.has(i);
   if(changedSpan){
    const chord=new THREE.Line3(controls[i],controls[next]),offset=new THREE.Vector3();
    for(let j=1;j<steps;j++){
     chord.closestPointToPoint(guide[j],true,offset).sub(guide[j]).clampLength(0,adjustment.limit);
     maxGuideAdjustmentMm=Math.max(maxGuideAdjustmentMm,offset.length());guide[j].add(offset);
    }
   }
   let from=anchors[ci][i];
   for(let j=1;j<=steps;j++){
    const to=j===steps?anchors[ci][next]:anchor(guide[j].toArray(),false),path=route(from,to);
    const section=path.map(id=>positions[id]);
    if(adjustment?.originalTrace){
     const deviation=traceDeviation(adjustment.originalTrace[trace.length],section);
     maxTraceAdjustmentMm=Math.max(maxTraceAdjustmentMm,deviation);
     if(!changedSpan)maxOtherTraceDeviationMm=Math.max(maxOtherTraceDeviationMm,deviation);
     if(deviation>MAX_TRACE_ADJUSTMENT_MM||maxOtherTraceDeviationMm>1e-5)throw Object.assign(new Error('El ajuste local excedería la tolerancia del contorno.'),{traceTooFar:true});
    }
    trace.push(section);
    for(let k=1;k<path.length;k++)owners.set(edgeKey(path[k-1],path[k],capacity),activeSpan);
    for(let k=0;k<path.length;k++){maxBoundaryToSplineMm=Math.max(maxBoundaryToSplineMm,pointPolylineDistance(positions[path[k]],guide));if(k)boundaryLengthMm+=positions[path[k]].distanceTo(positions[path[k-1]]);}
    for(const id of path.slice(0,-1)){if(used.has(id))fail('el borde se cruza sobre Trabajo.');loop.push(id);used.add(id);}
    from=to;
   }
  }
  if(loop.length<3||new Set(loop).size!==loop.length)fail('el borde no forma un lazo simple.');return loop;
 });
 // Later cuts can subdivide earlier boundary edges. Expand those edges before
 // testing connectivity: a shared interior vertex is a true trace contact.
 if(splitEdges.size){
  for(let li=0;li<loops.length;li++){
   const previous=loops[li],expanded=[];
   for(let i=0;i<previous.length;i++){
    const parts=[[previous[i],previous[(i+1)%previous.length]]];
    while(parts.length){const [a,b]=parts.pop(),mid=splitEdges.get(edgeKey(a,b,capacity));
     if(mid===undefined)expanded.push(a);else parts.push([mid,b],[a,mid]);}
   }
   loops[li]=expanded;
  }
  if(new Set(loops.flat()).size!==loops.reduce((sum,loop)=>sum+loop.length,0)){
   const [before,after]=firstCrossing,contour=contours[before.ci],n=contour.points.length;
   const spans=new Set([before.i,after.i]),gap=(after.i-before.i+n)%n;
   if(gap===2)spans.add((before.i+1)%n);
   if(n-gap===2)spans.add((after.i+1)%n);
   const where=before.i===after.i?`el tramo ${before.i+1}`:`los tramos ${before.i+1} y ${after.i+1}`;
   const error=new Error(`Parche del palatino: el contorno se cruza sobre Trabajo en ${where}. Separa sus controles.`);
   if(before.ci===after.ci&&contour.boundaryMode!=='polyline'&&Math.min(gap,n-gap)<=2){
    error.crossing={contour:before.ci,spans,originalTrace:trace};
   }
   throw error;
  }
 }
 const n=positions.length,barriers=new Map();loops.forEach((loop,li)=>loop.forEach((a,i)=>barriers.set(edgeKey(a,loop[(i+1)%loop.length],n),li)));
 const adjacency=new Int32Array(triangles.length*3).fill(-1),pending=new Map(),edgeFaces=new Map();
 for(let f=0;f<triangles.length;f++)for(let j=0;j<3;j++){
  const a=triangles[f][j],b=triangles[f][(j+1)%3],key=edgeKey(a,b,n),other=pending.get(key);
  if(other===-2)fail('Trabajo tiene aristas no manifold.');
  if(other!==undefined){if(barriers.has(key))edgeFaces.set(key,[Math.floor(other/3),f]);else{adjacency[other]=f;adjacency[f*3+j]=Math.floor(other/3);}pending.set(key,-2);}else pending.set(key,f*3+j);
 }
 for(const key of barriers.keys())if(!edgeFaces.has(key))fail('el borde no separa dos caras de Trabajo.');
 pending.clear();
 const labels=new Int32Array(triangles.length).fill(-1),regions=[],queue=new Uint32Array(triangles.length);
 for(let f=0;f<triangles.length;f++)if(labels[f]<0){
  const id=regions.length,region={area:0,count:0,barriers:0};let read=0,write=1;queue[0]=f;labels[f]=id;
  while(read<write){const face=queue[read++],tri=triangles[face];region.area+=cross(...tri.map(i=>positions[i])).length()/2;region.count++;
   for(let j=0;j<3;j++){const next=adjacency[face*3+j];if(next>=0&&labels[next]<0){labels[next]=id;queue[write++]=next;}}
  }regions.push(region);
 }
 for(const faces of edgeFaces.values()){const [a,b]=faces.map(f=>labels[f]);if(a===b)fail('el borde no delimita un parche separado.');regions[a].barriers++;regions[b].barriers++;}
 const candidates=regions.map((region,id)=>({...region,id})).filter(region=>region.barriers===barriers.size).sort((a,b)=>a.area-b.area);
 if(!candidates.length)fail('las ventanas no están contenidas en el mismo parche.');
 const chosen=candidates[0];
 // Both sides of a closed scan are possible. Only accept the bounded smaller
 // surface; an almost equal split is ambiguous and must not pick arbitrarily.
 if(candidates.length>1&&chosen.area/candidates[1].area>.8)fail('el contorno divide Trabajo en dos regiones ambiguas.');
 if(loops.length>1&&chosen.area>regions.reduce((sum,r)=>sum+r.area,0)*.5)fail('una ventana queda fuera del contorno exterior.');
 const outputPositions=[],outputNormals=[],outputTriangles=[],remap=new Map();
 const vertex=id=>{if(!remap.has(id)){remap.set(id,outputPositions.length);outputPositions.push(positions[id]);outputNormals.push(normals[id]);}return remap.get(id);};
 for(let f=0;f<triangles.length;f++)if(labels[f]===chosen.id)outputTriangles.push(triangles[f].map(vertex));
 const outputLoops=loops.map(loop=>{
  const first=edgeFaces.get(edgeKey(loop[0],loop[1],n)).find(f=>labels[f]===chosen.id),face=triangles[first];
  const forward=face.some((id,i)=>id===loop[0]&&face[(i+1)%3]===loop[1]);return (forward?loop:[...loop].reverse()).map(vertex);
 });
 const uniqueEdges=new Set();for(const tri of outputTriangles)for(let j=0;j<3;j++)uniqueEdges.add(edgeKey(tri[j],tri[(j+1)%3],outputPositions.length));
 if(outputPositions.length-uniqueEdges.size+outputTriangles.length!==2-outputLoops.length)fail('el parche contiene una conexión o agujero adicional.');
 const metrics={method:'source-continuous-triangle-cut',sourceVertices:position.count,sourceTriangles:index.count/3,patchVertices:outputPositions.length,patchTriangles:outputTriangles.length,insertedControls,controlResidualMm,boundaryLengthMm,maxBoundaryToSplineMm,boundaryLoops:outputLoops.length,regionAreaMm2:chosen.area,regionSelection:'bounded-smaller-connected-surface',pathVisits,extractionMs:performance.now()-started};
 if(adjustment?.originalTrace)metrics.splineAdjustment={contour:adjustment.contour,segments:[...adjustment.spans].sort((a,b)=>a-b),maxGuideAdjustmentMm,maxTraceAdjustmentMm,maxOtherTraceDeviationMm,limitMm:MAX_TRACE_ADJUSTMENT_MM};
 return {positions:outputPositions,normals:outputNormals,triangles:outputTriangles,boundaryLoops:outputLoops,controlResidualMm,metrics};
}
