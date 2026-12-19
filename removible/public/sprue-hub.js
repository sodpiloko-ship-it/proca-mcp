// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three';

// Same vector outlines/counters as engine/sprue_hub.py; no system-font or
// canvas dependency, and the exported casting contains the same engraved top.
const LABEL_GLYPHS = [{"letter":"P","rings":[[[0,0],[0.24,0],[0.24,0.56],[0.78,0.56],[1,0.78],[1,1.18],[0.78,1.4],[0,1.4]],[[0.24,0.8],[0.24,1.16],[0.68,1.16],[0.76,1.08],[0.76,0.88],[0.68,0.8]]],"triangles":[[0,8,9],[0,1,2],[2,3,4],[4,5,6],[7,0,9],[8,0,2],[6,7,9],[13,8,2],[6,9,10],[13,2,4],[6,10,11],[12,13,4],[4,6,11],[11,12,4]]},{"letter":"R","rings":[[[0,0],[0.24,0],[0.24,0.56],[0.46,0.56],[0.76,0],[1.04,0],[0.71,0.6],[0.78,0.6],[1,0.82],[1,1.18],[0.78,1.4],[0,1.4]],[[0.24,0.84],[0.24,1.16],[0.68,1.16],[0.76,1.08],[0.76,0.92],[0.68,0.84]]],"triangles":[[0,12,13],[0,1,2],[3,4,5],[6,7,8],[8,9,10],[11,0,13],[12,0,2],[3,5,6],[10,11,13],[17,12,2],[2,3,6],[10,13,14],[17,2,6],[10,14,15],[16,17,6],[8,10,15],[16,6,8],[8,15,16]]},{"letter":"O","rings":[[[0,0.22],[0.22,0],[0.78,0],[1,0.22],[1,1.18],[0.78,1.4],[0.22,1.4],[0,1.18]],[[0.24,0.32],[0.24,1.08],[0.32,1.16],[0.68,1.16],[0.76,1.08],[0.76,0.32],[0.68,0.24],[0.32,0.24]]],"triangles":[[0,8,9],[15,8,0],[0,1,2],[2,3,4],[4,5,6],[6,7,0],[14,15,0],[6,0,9],[14,0,2],[6,9,10],[13,14,2],[4,6,10],[12,13,2],[4,10,11],[12,2,4],[4,11,12]]},{"letter":"C","rings":[[[0,0.22],[0.22,0],[0.78,0],[1,0.22],[1,0.4],[0.76,0.4],[0.76,0.32],[0.68,0.24],[0.32,0.24],[0.24,0.32],[0.24,1.08],[0.32,1.16],[0.68,1.16],[0.76,1.08],[0.76,1],[1,1],[1,1.18],[0.78,1.4],[0.22,1.4],[0,1.18]]],"triangles":[[18,19,0],[0,1,2],[2,3,4],[4,5,6],[13,14,15],[15,16,17],[2,4,6],[12,13,15],[15,17,18],[2,6,7],[12,15,18],[0,2,7],[11,12,18],[0,7,8],[10,11,18],[0,8,9],[9,10,18],[18,0,9]]},{"letter":"A","rings":[[[0,0],[0.24,0],[0.34,0.4],[0.78,0.4],[0.88,0],[1.12,0],[0.74,1.4],[0.38,1.4]],[[0.42,0.64],[0.56,1.16],[0.7,0.64]]],"triangles":[[0,8,9],[0,1,2],[3,4,5],[7,0,9],[8,0,2],[3,5,6],[6,7,9],[10,8,2],[3,6,9],[10,2,3],[3,9,10]]}];

// Unit-radius flat top with the five glyph outlines removed. Triangulation is
// shared verbatim with Blender, including the solid counters inside P/R/O/A.
const LABEL_TOP_TRIANGLES = [[119,118,2],[2,109,119],[118,117,2],[2,110,109],[117,58,2],[2,89,110],[117,34,58],[2,90,89],[117,116,34],[2,82,90],[116,113,34],[109,108,119],[2,83,82],[94,93,34],[112,94,34],[113,112,34],[108,107,119],[2,70,83],[93,86,34],[107,97,119],[82,91,90],[70,69,83],[2,26,70],[86,85,34],[107,106,97],[82,81,91],[69,72,83],[26,71,70],[2,18,26],[34,50,58],[85,77,34],[97,96,119],[106,102,97],[89,111,110],[81,84,91],[69,68,72],[26,64,71],[2,10,18],[34,42,50],[77,76,34],[96,112,119],[102,98,97],[89,88,111],[81,80,84],[68,65,72],[26,30,64],[18,22,26],[10,14,18],[2,6,10],[58,62,2],[50,54,58],[42,46,50],[34,38,42],[76,73,34],[96,95,112],[102,100,98],[106,104,102],[88,92,111],[80,79,84],[68,67,65],[30,32,64],[26,28,30],[22,24,26],[18,20,22],[14,16,18],[10,12,14],[6,8,10],[2,4,6],[62,0,2],[58,60,62],[54,56,58],[50,52,54],[46,48,50],[42,44,46],[38,40,42],[34,36,38],[65,64,34],[72,65,34],[73,72,34],[76,74,73],[85,78,77],[93,87,86],[116,114,113],[95,94,112],[100,99,98],[102,101,100],[104,103,102],[106,105,104],[88,87,92],[79,78,84],[67,66,65],[32,33,64],[30,31,32],[28,29,30],[26,27,28],[24,25,26],[22,23,24],[20,21,22],[18,19,20],[16,17,18],[14,15,16],[12,13,14],[10,11,12],[8,9,10],[6,7,8],[4,5,6],[2,3,4],[0,1,2],[62,63,0],[60,61,62],[58,59,60],[56,57,58],[54,55,56],[52,53,54],[50,51,52],[48,49,50],[46,47,48],[44,45,46],[42,43,44],[40,41,42],[38,39,40],[36,37,38],[34,35,36],[64,33,34],[76,75,74],[85,84,78],[93,92,87],[116,115,114]];
const LABEL_COUNTER_TRIANGLES = [[[[1,0,5],[5,4,3],[3,2,1],[1,5,3]]],[[[1,0,5],[5,4,3],[3,2,1],[1,5,3]]],[[[1,0,7],[7,6,5],[5,4,3],[3,2,1],[1,7,5],[5,3,1]]],[],[[[1,0,2]]]];

export function sprueLabelLayout(config) {
  const radius=config.hubRadius??4,scale=radius*.26,depth=Math.min(radius*.055,(config.hubHeight??6)*.06);
  return {text:'PROCA',mode:'engraved',width:6.12*scale,height:1.4*scale,depth,relief:-depth,embed:radius*.025,scale};
}

export function sprueLabelSolids(config) {
  const dimensions=sprueLabelLayout(config),{scale}=dimensions;let advance=0;
  return LABEL_GLYPHS.map(glyph=>{
    const points=glyph.rings.flat(),count=points.length;
    const vertices=[-dimensions.depth,dimensions.embed].flatMap(z=>points.map(([x,y])=>[(x+advance-3.06)*scale,(y-.7)*scale,z]));
    const faces=[];
    for(const triangle of glyph.triangles){
      let [a,b,c]=triangle;
      const area=(points[b][0]-points[a][0])*(points[c][1]-points[a][1])-(points[b][1]-points[a][1])*(points[c][0]-points[a][0]);
      if(area<0)[b,c]=[c,b];
      faces.push([c,b,a],[a+count,b+count,c+count]);
    }
    let offset=0;
    for(const ring of glyph.rings){
      for(let i=0;i<ring.length;i++){const a=offset+i,b=offset+(i+1)%ring.length;faces.push([a,b,b+count,a+count]);}
      offset+=ring.length;
    }
    advance+=Math.max(...points.map(p=>p[0]))+.24;
    return {vertices,faces};
  });
}

export function sprueLabelGeometry(config) {
  const positions=[];
  for(const {vertices,faces} of sprueLabelSolids(config))for(const face of faces){
    for(let i=1;i<face.length-1;i++)for(const index of [face[0],face[i],face[i+1]])positions.push(...vertices[index]);
  }
  const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geometry.computeVertexNormals();geometry.userData.label=sprueLabelLayout(config);return geometry;
}

// Feeder coordinates describe the flat top. Branch controls keep that handle;
// only their disposable construction copy starts at the lower junction.
export function sprueHubLayout(config) {
  const top = new THREE.Vector3(...config.feeder), radius = config.hubRadius ?? 4;
  const stemLength = config.stemLength ?? 3, height=config.hubHeight??6;
  const stemRadius = config.neckRadius??Math.min(radius*.65,Math.max(.3,config.radius??1.5));
  const wall=config.wallThickness??Math.min(.6,Math.max(.2,stemRadius*.5));
  if(![radius,height,stemLength,stemRadius,wall].every(Number.isFinite)||radius<1||height<2||stemLength<.5||stemRadius<.3||stemRadius>=radius||wall<.2||wall>=Math.min(radius,stemRadius)*.8)throw new RangeError('Cono: revisa ancho, altura, cuello y pared (al menos 0.2 mm y menor que el radio del cuello).');
  return {top, radius, height, stemRadius, stemLength, wall, junction:top.clone().add(new THREE.Vector3(0,0,-height-stemLength))};
}
export function sprueBranchPoints(points, config) {
  const {top,junction}=sprueHubLayout(config), delta=junction.clone().sub(top);
  return points.map((p,i)=> i===0?junction.toArray():i===1&&points.length>3?new THREE.Vector3(...p).addScaledVector(delta,.65).toArray():[...p]);
}
export function setSprueNeckLength(config,value){
  if(!Number.isFinite(value)||value<.5||value>20)return false;
  const delta=value-(config.stemLength??3);if(!delta)return false;
  config.stemLength=value;
  if(config.feeder){config.feeder=[...config.feeder];config.feeder[2]+=delta;}
  for(const branch of config.definitions||[])if(branch.points?.length){branch.points[0]=[...branch.points[0]];branch.points[0][2]+=delta;if(branch.points.length>3){branch.points[1]=[...branch.points[1]];branch.points[1][2]+=.65*delta;}}
  return true;
}
export function sprueHubSolid(config) {
  const {radius,height,stemRadius,stemLength,wall}=sprueHubLayout(config);
  const n=64, layers=24, profile=[];
  for(let i=0;i<=layers;i++){
    const t=i/layers, taper=t<=.75?t:(.75+.25*((t-.75)/.25+((t-.75)/.25)**2-((t-.75)/.25)**3));
    profile.push([radius+(stemRadius-radius)*taper,-height*t]);
  }
  profile.push([stemRadius,-height-stemLength]);
  const vertices=profile.flatMap(([r,z])=>Array.from({length:n},(_,i)=>[r*Math.cos(i*2*Math.PI/n),r*Math.sin(i*2*Math.PI/n),z])),faces=[];
  const holes=config.perforations!==false, innerStart=3,innerEnd=19,innerOffset=vertices.length;
  if(holes)for(let k=innerStart;k<=innerEnd;k++)for(let i=0;i<n;i++){const [r,z]=profile[k],angle=i*2*Math.PI/n;vertices.push([(r-wall)*Math.cos(angle),(r-wall)*Math.sin(angle),z]);}
  const inner=(k,i)=>innerOffset+(k-innerStart)*n+(i+n)%n;
  const removed=(k,i)=>holes&&k>=7&&k<14&&((i+n)%n)%8>=2&&((i+n)%n)%8<6;
  for(let k=0;k<profile.length-1;k++)for(let i=0;i<n;i++){
    const j=(i+1)%n,a=k*n+i,b=k*n+j;
    if(!removed(k,i))faces.push([a,a+n,b+n,b]);
    if(holes&&k>=innerStart&&k<innerEnd&&!removed(k,i))faces.push([inner(k,i),inner(k,j),inner(k+1,j),inner(k+1,i)]);
    if(removed(k,i)){
      // Every removed cell edge adjacent to retained skin gets one tunnel wall.
      if(!removed(k-1,i))faces.push([a,inner(k,i),inner(k,j),b]);
      if(!removed(k+1,i))faces.push([a+n,b+n,inner(k+1,j),inner(k+1,i)]);
      if(!removed(k,i-1))faces.push([a,a+n,inner(k+1,i),inner(k,i)]);
      if(!removed(k,i+1))faces.push([b,inner(k,j),inner(k+1,j),b+n]);
    }
  }
  if(holes)for(const k of [innerStart,innerEnd]){const cap=vertices.length;vertices.push([0,0,profile[k][1]]);for(let i=0;i<n;i++){const a=inner(k,i),b=inner(k,i+1);faces.push(k===innerStart?[cap,b,a]:[cap,a,b]);}}
  const smoothFaces=faces.length,cap=vertices.length;vertices.push([0,0,-height-stemLength]);
  for(let i=0;i<n;i++){const a=(profile.length-1)*n+i,b=(profile.length-1)*n+(i+1)%n;faces.push([cap,b,a]);}
  const topIndices=Array.from({length:n},(_,i)=>i),dimensions=sprueLabelLayout(config);let advance=0;
  const up=indices=>{const [a,b,c]=indices.map(i=>vertices[i]);return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])<0?[indices[0],indices[2],indices[1]]:indices;};
  LABEL_GLYPHS.forEach((glyph,g)=>{
    const points=glyph.rings.flat(),count=points.length,start=vertices.length;
    for(const z of [-dimensions.depth,0])for(const [x,y]of points)vertices.push([(x+advance-3.06)*dimensions.scale,(y-.7)*dimensions.scale,z]);
    for(const tri of glyph.triangles)faces.push(up(tri.map(i=>start+i)));
    topIndices.push(...glyph.rings[0].map((_,i)=>start+count+i));
    let offset=0;glyph.rings.forEach((ring,j)=>{
      for(let i=0;i<ring.length;i++){const a=start+offset+i,b=start+offset+(i+1)%ring.length;faces.push([a+count,b+count,b,a]);}
      if(j>0)for(const tri of LABEL_COUNTER_TRIANGLES[g][j-1])faces.push(up(tri.map(i=>start+count+offset+i)));
      offset+=ring.length;
    });
    advance+=Math.max(...points.map(p=>p[0]))+.24;
  });
  for(const tri of LABEL_TOP_TRIANGLES)faces.push(up(tri.map(i=>topIndices[i])));
  // Removed window cells leave unused grid samples; omit them from export.
  const used=new Set(faces.flat()),remap=new Map(),compact=[];
  vertices.forEach((point,i)=>{if(used.has(i)){remap.set(i,compact.length);compact.push(point);}});
  return {vertices:compact,faces:faces.map(face=>face.map(i=>remap.get(i))),smoothFaces,label:dimensions};
}

export function sprueHubGeometry(config) {
  const solid=sprueHubSolid(config),geometry=new THREE.BufferGeometry(),indices=[];
  for(const face of solid.faces)for(let i=1;i<face.length-1;i++)indices.push(face[0],face[i],face[i+1]);
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(solid.vertices.flat(),3));geometry.setIndex(indices);geometry.computeVertexNormals();
  const result=geometry.toNonIndexed(),normal=result.attributes.normal,position=result.attributes.position,a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3();let vertex=0;
  // Round hemisphere/neck, crisp planar top, pocket floors and engraved walls.
  for(let f=0;f<solid.faces.length;f++)for(let j=1;j<solid.faces[f].length-1;j++,vertex+=3)if(f>=solid.smoothFaces){
    a.fromBufferAttribute(position,vertex);b.fromBufferAttribute(position,vertex+1).sub(a);c.fromBufferAttribute(position,vertex+2).sub(a);b.cross(c).normalize();
    for(let k=0;k<3;k++)normal.setXYZ(vertex+k,b.x,b.y,b.z);
  }
  result.userData.label=solid.label;geometry.dispose();return result;
}
