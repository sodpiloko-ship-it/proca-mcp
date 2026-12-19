// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import { triangulateSimpleRing } from './base-validada'
import { analyzeTopology } from './orientacion-topologica'
import { createIntersectionContext, validateIntersections, type MeshData } from './geometry-validator'

const edgeKey = (a: number, b: number): string => a < b ? `${a}:${b}` : `${b}:${a}`
const triangleKey = (face: number[]): string => [...face].sort((a, b) => a - b).join(':')
const orient = (a: THREE.Vector2, b: THREE.Vector2, c: THREE.Vector2): number => (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x)

/** Triangulate a small simple polygon while excluding existing scan diagonals
 * and faces rejected by the spatial judge. No boundary vertex is omitted. */
function constrainedCap(ring: THREE.Vector2[], loop: number[], edges: Set<string>, banned: Set<string>): number[][] | null {
  const n = ring.length
  if (n > 64) return null
  const sign = Math.sign(ring.reduce((sum, p, i) => { const q=ring[(i+1)%n]; return sum+p.x*q.y-p.y*q.x },0))
  const inside = (p: THREE.Vector2): boolean => {
    let result=false
    for(let i=0,j=n-1;i<n;j=i++) {
      const a=ring[i],b=ring[j]
      if((a.y>p.y)!==(b.y>p.y)&&p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x)result=!result
    }
    return result
  }
  const visible = Array.from({length:n},()=>new Uint8Array(n))
  for(let a=0;a<n;a++)for(let b=a+1;b<n;b++) {
    if(b===a+1||a===0&&b===n-1){visible[a][b]=1;continue}
    if(edges.has(edgeKey(loop[a],loop[b])))continue
    const p=ring[a],q=ring[b],length=p.distanceTo(q)
    if(!inside(p.clone().add(q).multiplyScalar(.5)))continue
    let clear=true
    for(let i=0;i<n&&clear;i++) {
      const j=(i+1)%n
      if(i!==a&&i!==b&&Math.abs(orient(p,q,ring[i]))<=1e-12*length&&ring[i].clone().sub(p).dot(ring[i].clone().sub(q))<=0){clear=false;break}
      if(i===a||i===b||j===a||j===b)continue
      if(orient(p,q,ring[i])*orient(p,q,ring[j])<0&&orient(ring[i],ring[j],p)*orient(ring[i],ring[j],q)<0)clear=false
    }
    if(clear)visible[a][b]=1
  }
  const split=Array.from({length:n},()=>new Int16Array(n).fill(-1))
  for(let a=0;a<n-1;a++)split[a][a+1]=a
  for(let span=2;span<n;span++)for(let a=0;a+span<n;a++) {
    const b=a+span
    if(!visible[a][b])continue
    for(let k=a+1;k<b;k++) {
      if(split[a][k]<0||split[k][b]<0||orient(ring[a],ring[k],ring[b])*sign<=1e-14||banned.has(triangleKey([a,k,b])))continue
      split[a][b]=k;break
    }
  }
  if(split[0][n-1]<0)return null
  const result:number[][]=[]
  const emit=(a:number,b:number):void=>{if(b<=a+1)return;const k=split[a][b];result.push([a,k,b]);emit(a,k);emit(k,b)}
  emit(0,n-1)
  return result
}

/** Add only validated secondary caps to an already validated source. Source
 * coordinates and face prefix remain identical. Existing non-boundary edges
 * cannot be reused as cap diagonals. Appended checks cover every new pair. */
export function fillSecondaryBoundaryLoops(mesh: MeshData, loops: number[][]): {mesh:MeshData;filled:number;primaryLoop:number} {
  if(loops.length<=1)return {mesh,filled:0,primaryLoop:loops[0]?.length??0}
  let primary=0
  for(let i=1;i<loops.length;i++)if(loops[i].length>loops[primary].length)primary=i
  const edges=new Set<string>(),secondaryIds=new Set(loops.flatMap((loop,i)=>i===primary?[]:loop))
  for(let i=0;i<mesh.indices.length;i+=3)for(let j=0;j<3;j++) {
    const a=mesh.indices[i+j],b=mesh.indices[i+(j+1)%3]
    if(secondaryIds.has(a)&&secondaryIds.has(b))edges.add(edgeKey(a,b))
  }
  let current=mesh,filled=0
  for(let i=0;i<loops.length;i++) {
    if(i===primary)continue
    const loop=loops[i],normal=new THREE.Vector3(),point=new THREE.Vector3()
    for(let k=0;k<loop.length;k++) {
      const a=loop[k]*3,b=loop[(k+1)%loop.length]*3,p=current.positions
      normal.x+=(p[a+1]-p[b+1])*(p[a+2]+p[b+2]);normal.y+=(p[a+2]-p[b+2])*(p[a]+p[b]);normal.z+=(p[a]-p[b])*(p[a+1]+p[b+1])
    }
    const failure=():never=>{throw new Error(`El hueco secundario ${i+1} (${loop.length} vértices) no admite una tapa sin cruces ni aristas reutilizadas. Requiere reparación localizada del contorno.`)}
    if(normal.lengthSq()<1e-20)failure()
    normal.normalize()
    const reference=Math.abs(normal.z)<.9?new THREE.Vector3(0,0,1):new THREE.Vector3(0,1,0)
    const u=new THREE.Vector3().crossVectors(normal,reference).normalize(),v=new THREE.Vector3().crossVectors(normal,u)
    const ring=loop.map(id=>{point.fromArray(current.positions,id*3);return new THREE.Vector2(point.dot(u),point.dot(v))})
    let cap=triangulateSimpleRing(ring)
    if(!cap)failure()
    const sign=Math.sign(ring.reduce((sum,p,k)=>{const q=ring[(k+1)%ring.length];return sum+p.x*q.y-p.y*q.x},0))
    const boundary=new Set(loop.map((a,k)=>edgeKey(a,loop[(k+1)%loop.length])))
    const admissible=(faces:number[][]):boolean=>faces.every(face=>face.every((a,j)=>{const key=edgeKey(loop[a],loop[face[(j+1)%3]]);return boundary.has(key)||!edges.has(key)}))
    const originalCap=cap!,banned=new Set<string>(),context=createIntersectionContext(current)
    let accepted:MeshData|null=null
    try {
      for(let attempt=0;attempt<64;attempt++) {
        if(!cap||!admissible(cap))cap=constrainedCap(ring,loop,edges,banned)
        if(!cap)break
        const indices=new Uint32Array(current.indices.length+cap.length*3);indices.set(current.indices)
        cap.forEach((face,f)=>{const [a,b,c]=face;indices.set(orient(ring[a],ring[b],ring[c])*sign>0?[loop[a],loop[c],loop[b]]:[loop[a],loop[b],loop[c]],current.indices.length+f*3)})
        const candidate={positions:current.positions,indices}
        const check=validateIntersections(candidate,{firstNewTriangle:current.indices.length/3,context,maxExamples:1000})
        if(check.valid) {
          const health=analyzeTopology(candidate)
          if(!health.nonManifoldEdges&&!health.nonManifoldVertices&&!health.branchedVertices&&!health.invalidFaces&&!health.invalidVertices&&!health.inconsistentEdges&&!health.looseVertices){accepted=candidate;break}
        }
        let changed=false
        for(const example of check.examples)for(const face of example.faces) {
          const local=face-current.indices.length/3
          if(local>=0&&local<cap.length){const key=triangleKey(cap[local]);if(!banned.has(key)){banned.add(key);changed=true}}
        }
        if(!changed)break
        cap=null
      }
      // A narrow hole may have no legal diagonal between original vertices:
      // the surrounding scan already owns all candidate chords. Add an interior
      // patch instead. Only its NEW vertices are lifted; every original point
      // and edge is retained. Subdivision respects the simple 2D triangulation.
      if(!accepted&&loop.length<=64) {
        const positions=Array.from(current.positions),extra:number[]=[],newIds:number[]=[]
        const mids=new Map<string,number>()
        const add=(ids:number[]):number=>{const id=positions.length/3;for(let axis=0;axis<3;axis++)positions.push(ids.reduce((sum,v)=>sum+current.positions[v*3+axis],0)/ids.length);newIds.push(id);return id}
        for(const face of originalCap) {
          const center=add(face.map(v=>loop[v])),polygon:number[]=[]
          for(let j=0;j<3;j++) {
            const a=loop[face[j]],b=loop[face[(j+1)%3]],key=edgeKey(a,b)
            polygon.push(a)
            if(!boundary.has(key)){let mid=mids.get(key);if(mid===undefined){mid=add([a,b]);mids.set(key,mid)}polygon.push(mid)}
          }
          const reverse=orient(ring[face[0]],ring[face[1]],ring[face[2]])*sign>0
          for(let j=0;j<polygon.length;j++)extra.push(center,polygon[reverse?(j+1)%polygon.length:j],polygon[reverse?j:(j+1)%polygon.length])
        }
        const indices=new Uint32Array(current.indices.length+extra.length);indices.set(current.indices);indices.set(extra,current.indices.length)
        for(const lift of [0,.001,-.001,.005,-.005,.01,-.01,.025,-.025,.05,-.05]) {
          const stored=Float32Array.from(positions)
          for(const id of newIds){stored[id*3]+=normal.x*lift;stored[id*3+1]+=normal.y*lift;stored[id*3+2]+=normal.z*lift}
          const candidate={positions:stored,indices},check=validateIntersections(candidate,{firstNewTriangle:current.indices.length/3,context,maxExamples:1000})
          if(!check.valid)continue
          const health=analyzeTopology(candidate)
          if(!health.nonManifoldEdges&&!health.nonManifoldVertices&&!health.branchedVertices&&!health.invalidFaces&&!health.invalidVertices&&!health.inconsistentEdges&&!health.looseVertices){accepted=candidate;break}
        }
      }
    } finally {context.dispose()}
    if(!accepted)failure()
    for(let f=current.indices.length;f<accepted!.indices.length;f+=3)for(let j=0;j<3;j++) {
      const a=accepted!.indices[f+j],b=accepted!.indices[f+(j+1)%3]
      if(secondaryIds.has(a)&&secondaryIds.has(b))edges.add(edgeKey(a,b))
    }
    current=accepted!;filled++
  }
  return {mesh:current,filled,primaryLoop:loops[primary].length}
}
