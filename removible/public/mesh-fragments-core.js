// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Indexed connected components shared by the native engine and the UI worker.
 * Coordinates are never welded: coincident but independently indexed shells
 * remain independent. This is a topological inventory, not a FULL certificate. */

/** @param {{positions:Float32Array, indices:Uint32Array}} mesh */
export function analyzeMeshFragments(mesh) {
  const {positions,indices}=mesh, vertices=positions.length/3, faces=indices.length/3;
  if(!Number.isInteger(vertices)||!Number.isInteger(faces)||!faces||vertices<3||2*vertices*vertices>Number.MAX_SAFE_INTEGER)throw new Error('Fragmentos: la malla no contiene posiciones e índices válidos.');
  for(const x of positions)if(!Number.isFinite(x))throw new Error('Fragmentos: Original contiene coordenadas inválidas.');
  const parent=Uint32Array.from({length:vertices},(_,v)=>v),rank=new Uint8Array(vertices);
  const find=v=>{while(parent[v]!==v){parent[v]=parent[parent[v]];v=parent[v];}return v;};
  const join=(a,b)=>{a=find(a);b=find(b);if(a===b)return;if(rank[a]<rank[b])parent[a]=b;else{parent[b]=a;if(rank[a]===rank[b])rank[a]++;}};
  for(let f=0;f<faces;f++){
    const a=indices[3*f],b=indices[3*f+1],c=indices[3*f+2];
    if(a>=vertices||b>=vertices||c>=vertices||a===b||b===c||c===a)throw new Error('Fragmentos: Original contiene una cara con índices inválidos.');
    join(a,b);join(a,c);
  }
  const byRoot=new Int32Array(vertices);byRoot.fill(-1);
  const faceSeeds=new Uint32Array(faces),edges=new Float64Array(indices.length),components=[];
  let areaMm2=0;
  for(let f=0;f<faces;f++){
    const a=indices[3*f],b=indices[3*f+1],c=indices[3*f+2],root=find(a);
    let ci=byRoot[root];
    if(ci<0){ci=components.length;byRoot[root]=ci;components.push({seed:f,faces:0,vertices:0,areaMm2:0,bounds:[[Infinity,Infinity,Infinity],[-Infinity,-Infinity,-Infinity]],boundaryEdges:0,nonManifoldEdges:0,inconsistentEdges:0,closed:false,suggestedSmall:false});}
    const part=components[ci];part.faces++;faceSeeds[f]=part.seed;
    const ux=positions[3*b]-positions[3*a],uy=positions[3*b+1]-positions[3*a+1],uz=positions[3*b+2]-positions[3*a+2];
    const vx=positions[3*c]-positions[3*a],vy=positions[3*c+1]-positions[3*a+1],vz=positions[3*c+2]-positions[3*a+2];
    const area=Math.hypot(uy*vz-uz*vy,uz*vx-ux*vz,ux*vy-uy*vx)/2;part.areaMm2+=area;areaMm2+=area;
    // Exact integer keys within the checked safe range; no object or Map per edge.
    edges[3*f]=2*(Math.min(a,b)*vertices+Math.max(a,b))+(a<b?0:1);
    edges[3*f+1]=2*(Math.min(b,c)*vertices+Math.max(b,c))+(b<c?0:1);
    edges[3*f+2]=2*(Math.min(c,a)*vertices+Math.max(c,a))+(c<a?0:1);
  }
  let looseVertices=0;
  for(let v=0;v<vertices;v++){
    const ci=byRoot[find(v)];if(ci<0){looseVertices++;continue;}const part=components[ci];part.vertices++;
    for(let k=0;k<3;k++){const x=positions[3*v+k];if(x<part.bounds[0][k])part.bounds[0][k]=x;if(x>part.bounds[1][k])part.bounds[1][k]=x;}
  }
  edges.sort();
  let boundaryEdges=0,nonManifoldEdges=0,inconsistentEdges=0;
  for(let start=0;start<edges.length;){
    const key=Math.floor(edges[start]/2);let end=start+1;while(end<edges.length&&Math.floor(edges[end]/2)===key)end++;
    const part=components[byRoot[find(Math.floor(key/vertices))]],count=end-start;
    if(count===1){part.boundaryEdges++;boundaryEdges++;}
    else if(count>2){part.nonManifoldEdges++;nonManifoldEdges++;}
    else if(edges[start]===edges[start+1]){part.inconsistentEdges++;inconsistentEdges++;}
    start=end;
  }
  let largestArea=0;for(const part of components)largestArea=Math.max(largestArea,part.areaMm2);
  for(const part of components){
    part.closed=part.boundaryEdges===0&&part.nonManifoldEdges===0&&part.inconsistentEdges===0;
    const diagonal=Math.hypot(...part.bounds[0].map((x,k)=>part.bounds[1][k]-x));
    // A suggestion only: no operation ever automatically consumes this flag.
    part.suggestedSmall=components.length>1&&part.areaMm2<largestArea&&part.areaMm2<=1&&part.areaMm2<=largestArea*.001&&diagonal<=2;
  }
  return {components,faceSeeds,totals:{vertices,faces,areaMm2,boundaryEdges,nonManifoldEdges,inconsistentEdges,looseVertices,components:components.length}};
}

/** @param {{positions:Float32Array, indices:Uint32Array}} mesh
 * @param {number[]} seeds */
export function excludeMeshFragments(mesh,seeds) {
  if(!Array.isArray(seeds)||!seeds.length||seeds.length>10000)throw new Error('Fragmentos: selecciona entre 1 y 10000 fragmentos completos.');
  const selected=new Set();
  for(const seed of seeds){if(!Number.isSafeInteger(seed)||seed<0||selected.has(seed))throw new Error('Fragmentos: la selección contiene semillas inválidas o repetidas.');selected.add(seed);}
  const analysis=analyzeMeshFragments(mesh),chosen=analysis.components.filter(part=>selected.has(part.seed));
  if(chosen.length!==selected.size)throw new Error('Fragmentos: Original cambió o la selección no corresponde a componentes completos.');
  if(chosen.length===analysis.components.length)throw new Error('Fragmentos: conserva al menos un componente de Original.');
  const removedFaces=chosen.reduce((n,p)=>n+p.faces,0),removedVertices=chosen.reduce((n,p)=>n+p.vertices,0),removedAreaMm2=chosen.reduce((n,p)=>n+p.areaMm2,0);
  const keep=new Uint8Array(analysis.totals.vertices);keep.fill(1);
  for(let f=0;f<analysis.totals.faces;f++)if(selected.has(analysis.faceSeeds[f])){keep[mesh.indices[3*f]]=0;keep[mesh.indices[3*f+1]]=0;keep[mesh.indices[3*f+2]]=0;}
  const remap=new Uint32Array(keep.length),positions=new Float32Array(mesh.positions.length-removedVertices*3),indices=new Uint32Array(mesh.indices.length-removedFaces*3);
  let vertex=0;for(let v=0;v<keep.length;v++)if(keep[v]){remap[v]=vertex;positions.set(mesh.positions.subarray(v*3,v*3+3),vertex++*3);}
  let cursor=0;for(let f=0;f<analysis.totals.faces;f++)if(!selected.has(analysis.faceSeeds[f]))for(let k=0;k<3;k++)indices[cursor++]=remap[mesh.indices[3*f+k]];
  return {mesh:{positions,indices},removedFaces,removedVertices,removedAreaMm2,removedComponents:chosen,remainingComponents:analysis.components.length-chosen.length,sourceSummary:analysis.totals};
}
