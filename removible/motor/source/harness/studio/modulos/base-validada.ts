// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import { validateIntersections, createIntersectionContext, type MeshData } from './geometry-validator'
import { hasDegenerateBaseFaces } from './base-prefilter'
import { analyzeTopology } from './orientacion-topologica'
import { rankProjectedBoundaryDirections, repairProjectedBoundary } from './boundary-projection-repair'
import { repairBaseBoundary } from './base-boundary-repair'

type Point = { x: number; y: number }
const orient = (a: Point, b: Point, c: Point): number => (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x)
const area = (p: Point[]): number => p.reduce((s,a,i) => { const b=p[(i+1)%p.length]; return s+a.x*b.y-a.y*b.x },0)

function triangleAltitude(ring: readonly Point[], triangle: number[]): number {
  const [a,b,c] = triangle.map(i => ring[i])
  const longest = Math.max(Math.hypot(b.x-a.x,b.y-a.y),Math.hypot(c.x-a.x,c.y-a.y),Math.hypot(c.x-b.x,c.y-b.y))
  return longest ? Math.abs(orient(a,b,c))/longest : 0
}

/** Earcut can retain an almost collinear ear after Float32 clipping. Replace only
 * an interior diagonal of a convex pair, retaining every contour ID and position.
 * Both replacement triangles must satisfy the same altitude tolerance as the
 * final 3D validator. An unrepairable ear remains invalid, never silently removed. */
export function repairCapDiagonals(ring: readonly Point[], triangles: number[][], tolerance = 1e-6): number {
  const bad = new Set<number>()
  for(let f=0;f<triangles.length;f++)if(triangleAltitude(ring,triangles[f])<=tolerance)bad.add(f)
  if(!bad.size)return 0
  const edges = new Map<number,Set<number>>()
  const key = (a:number,b:number):number => Math.min(a,b)*ring.length+Math.max(a,b)
  const update = (face:number,add:boolean):void => {
    const t=triangles[face]
    for(let k=0;k<3;k++) {
      const edge=key(t[k],t[(k+1)%3])
      if(add) { let faces=edges.get(edge);if(!faces)edges.set(edge,faces=new Set());faces.add(face) }
      else { const faces=edges.get(edge);faces?.delete(face);if(!faces?.size)edges.delete(edge) }
    }
  }
  for(let f=0;f<triangles.length;f++)update(f,true)
  let flips=0,changed=true
  while(changed&&bad.size) {
    changed=false
    for(const f of bad) {
      const t=triangles[f]
      let replaced=false
      for(let k=0;k<3&&!replaced;k++) {
        const a=t[k],b=t[(k+1)%3],c=t[(k+2)%3],adjacent=edges.get(key(a,b))
        if(adjacent?.size!==2)continue
        const g=Array.from(adjacent).find(face=>face!==f)!,other=triangles[g]
        const j=other.findIndex((v,i)=>v===b&&other[(i+1)%3]===a)
        if(j<0)continue
        const d=other[(j+2)%3],sign=Math.sign(orient(ring[b],ring[a],ring[d]))
        if(c===d||edges.has(key(c,d)))continue
        // The old pair lies on opposite sides of a-b; the new diagonal c-d
        // must also separate a and b. These signs reject a concave quad and
        // keep the new triangles inside the existing two-triangle region.
        if(!sign||orient(ring[a],ring[b],ring[c])*sign<0||orient(ring[c],ring[d],ring[b])*sign<=0||orient(ring[d],ring[c],ring[a])*sign<=0)continue
        const left=[c,d,b],right=[d,c,a]
        if(triangleAltitude(ring,left)<=tolerance||triangleAltitude(ring,right)<=tolerance)continue
        update(f,false);update(g,false)
        triangles[f]=left;triangles[g]=right
        update(f,true);update(g,true)
        bad.delete(f);bad.delete(g);flips++;changed=true;replaced=true
      }
    }
  }
  return flips
}

/** Earcut accepts only simple polygons; touch/backtracking is also invalid here. */
export function isSimpleRing(ring: Point[], tolerance=1e-7): boolean {
  const n=ring.length,edges=ring.map((a,i)=>{
    const b=ring[(i+1)%n]
    return {id:i,minX:Math.min(a.x,b.x),maxX:Math.max(a.x,b.x),minY:Math.min(a.y,b.y),maxY:Math.max(a.y,b.y),length:Math.hypot(b.x-a.x,b.y-a.y)}
  })
  if(edges.some(edge=>edge.length<=tolerance))return false
  // Conservative broad phase only. The old orientation/touch predicate and
  // its original face-pair ordering are kept exactly, including tolerance.
  // Invalid contours return the same verdict; no scan or ring point changes.
  edges.sort((a,b)=>a.minX-b.minX||a.id-b.id)
  for(let i=0;i<n;i++)for(let j=i+1;j<n;j++) {
    const left=edges[i],right=edges[j]
    if(left.maxX+tolerance<right.minX)break
    if(left.maxY+tolerance<right.minY||right.maxY+tolerance<left.minY)continue
    const first=left.id<right.id?left:right,second=left.id<right.id?right:left
    if(second.id===first.id+1||first.id===0&&second.id===n-1)continue
    const a=ring[first.id],b=ring[(first.id+1)%n],c=ring[second.id],d=ring[(second.id+1)%n]
    const e=tolerance*Math.max(first.length,second.length)
    const u=orient(a,b,c),v=orient(a,b,d),w=orient(c,d,a),x=orient(c,d,b)
    if((u<=e&&v>=-e||v<=e&&u>=-e)&&(w<=e&&x>=-e||x<=e&&w>=-e))return false
  }
  return Math.abs(area(ring))>tolerance*tolerance
}

/** Restore collinear contour vertices omitted by Earcut by splitting their containing
 * boundary edge. Never invent a fan across a non-simple contour. */
export function triangulateSimpleRing(ring: THREE.Vector2[]): number[][] | null {
  if(!isSimpleRing(ring))return null
  const triangles=THREE.ShapeUtils.triangulateShape(ring,[])
  const used=new Set(triangles.flat())
  for(let v=0;v<ring.length;v++)if(!used.has(v)) {
    const p=ring[v];let found=false
    for(let t=0;t<triangles.length&&!found;t++)for(let k=0;k<3&&!found;k++) {
      const tri=triangles[t],a=ring[tri[k]],b=ring[tri[(k+1)%3]],dx=b.x-a.x,dy=b.y-a.y,len2=dx*dx+dy*dy
      const u=((p.x-a.x)*dx+(p.y-a.y)*dy)/len2
      if(u<=0||u>=1||Math.abs(orient(a,b,p))>1e-7*Math.sqrt(len2))continue
      // Only split a cap boundary edge, never an interior diagonal.
      const x=tri[k],y=tri[(k+1)%3],z=tri[(k+2)%3]
      let count=0;for(const q of triangles)for(let e=0;e<3;e++)if(q[e]===x&&q[(e+1)%3]===y||q[e]===y&&q[(e+1)%3]===x)count++
      if(count!==1)continue
      triangles[t]=[x,v,z];triangles.push([v,y,z]);used.add(v);found=true
    }
    if(!found)return null
  }
  if(triangles.length!==ring.length-2)return null
  repairCapDiagonals(ring,triangles)
  return triangles
}

export class BaseConstructionError extends Error {
  constructor(
    readonly code: 'base_projection_not_simple' | 'base_degenerate_triangles' | 'base_intersections',
    readonly details: { candidates: number; projections: number; degenerateCandidates: number; intersectionCandidates: number; invalidCandidates: number },
  ) {
    super(code==='base_projection_not_simple'
      ? 'No se pudo construir una base: el contorno proyectado no admite una tapa simple. Revisa el borde con reparación localizada.'
      : code==='base_degenerate_triangles'
        ? 'No se pudo construir una base: la tapa o el faldón contiene triángulos degenerados que no admiten una triangulación válida. Revisa el borde con reparación localizada.'
        : 'No se pudo construir una base sin autointersecciones: el faldón cruza el escaneo o su contorno. Revisa el borde con reparación localizada.')
    this.name='BaseConstructionError'
  }
}

function baseCandidate(source: MeshData, loop: number[], baseZ: number, smoothingPasses: number, tilt: number, azimuth: number) {
    const n=source.positions.length/3,L=loop.length
    const radians=azimuth*Math.PI/180,slope=Math.tan(tilt*Math.PI/180)
    const dx=slope*Math.cos(radians),dy=slope*Math.sin(radians)
    const ring: THREE.Vector2[]=[]
    for(let k=0;k<L;k++) {
      const offset=loop[k]*3,drop=source.positions[offset+2]-baseZ
      ring.push(new THREE.Vector2(Math.fround(source.positions[offset]-dx*drop),Math.fround(source.positions[offset+1]-dy*drop)))
    }
    // The existing Borde control now acts only on the added base ring. Moving the
    // scan rim can create folds in the dental surface; it is deliberately locked.
    const raw = ring.map(p => p.clone())
    for(let pass=0;pass<smoothingPasses;pass++)for(const factor of [0.35,-0.36]) {
      const next = ring.map((p,i) => p.clone().addScaledVector(ring[(i+L-1)%L].clone().add(ring[(i+1)%L]).multiplyScalar(0.5).sub(p),factor))
      for(let i=0;i<L;i++) { const d=next[i].distanceTo(raw[i]); if(d>0.5999)next[i].copy(raw[i]).lerp(next[i],0.5999/d); ring[i].copy(next[i]) }
    }
    let maxBaseRingAdjustmentMm=0
    for(let i=0;i<L;i++) { ring[i].set(Math.fround(ring[i].x),Math.fround(ring[i].y)); maxBaseRingAdjustmentMm=Math.max(maxBaseRingAdjustmentMm,ring[i].distanceTo(raw[i])) }
    const built=assembleBase(source,loop,baseZ,ring);if(!built)return null
    return {...built,maxBaseRingAdjustmentMm}
}

function assembleBase(source: MeshData, loop: number[], baseZ: number, ring: THREE.Vector2[]) {
    const n=source.positions.length/3,L=loop.length,cap=triangulateSimpleRing(ring);if(!cap)return null
    const positions=new Float32Array((n+L)*3);positions.set(source.positions)
    for(let k=0;k<L;k++)positions.set([ring[k].x,ring[k].y,baseZ],(n+k)*3)
    const indices=new Uint32Array(source.indices.length+(2*L+cap.length)*3);indices.set(source.indices)
    let offset=source.indices.length
    for(let k=0;k<L;k++) {
      const a=loop[k],b=loop[(k+1)%L],ba=n+k,bb=n+(k+1)%L
      indices.set([b,a,ba,b,ba,bb],offset);offset+=6
    }
    const reverse=area(ring)>0
    for(const [a,b,c]of cap){indices.set(reverse?[n+c,n+b,n+a]:[n+a,n+b,n+c],offset);offset+=3}
    return {mesh:{positions,indices}}
}

/** Float32 projection can create sub-micron cap slivers and a crossing between
 * adjacent skirt triangles even when the spatial scan is clean. Change ONLY
 * the added planar ring, by at most 0.00003 mm, then triangulate it again.
 * Deterministic bounded candidates are accepted only by topology and fresh FULL;
 * neither random luck, fewer conflicts, nor an affected-face check is a pass. */
export function regularizeAddedBaseRing(source: MeshData, loop: number[], candidate: { mesh: MeshData; maxBaseRingAdjustmentMm: number },
  context: ReturnType<typeof createIntersectionContext>) {
  const firstNewTriangle=source.indices.length/3,n=source.positions.length/3,L=loop.length
  if(candidate.mesh.positions.length!==(n+L)*3||candidate.mesh.indices.length<source.indices.length||
    !source.positions.every((value,k)=>Object.is(value,candidate.mesh.positions[k]))||!source.indices.every((value,k)=>value===candidate.mesh.indices[k]))return null
  const candidateBaseZ=candidate.mesh.positions[n*3+2]
  if(!Number.isFinite(candidateBaseZ)||loop.some((_,k)=>candidate.mesh.positions[(n+k)*3+2]!==candidateBaseZ))return null
  const initial=validateIntersections(candidate.mesh,{firstNewTriangle,context,maxPairs:9,maxExamples:9})
  if(!initial.complete||initial.invalidTriangles||initial.pairs>8||initial.degenerateTriangles>16||initial.examples.some(pair=>pair.faces.some(f=>f<firstNewTriangle)))return null
  const selected=new Set<number>(),p=candidate.mesh.positions,idx=candidate.mesh.indices
  for(let f=firstNewTriangle;f<idx.length/3;f++) {
    const ids=[idx[f*3],idx[f*3+1],idx[f*3+2]],a=ids[0]*3,b=ids[1]*3,c=ids[2]*3
    const ux=p[b]-p[a],uy=p[b+1]-p[a+1],uz=p[b+2]-p[a+2],vx=p[c]-p[a],vy=p[c+1]-p[a+1],vz=p[c+2]-p[a+2]
    const longest=Math.max(Math.hypot(ux,uy,uz),Math.hypot(vx,vy,vz),Math.hypot(ux-vx,uy-vy,uz-vz))
    if(longest<=initial.tolerance||Math.hypot(uy*vz-uz*vy,uz*vx-ux*vz,ux*vy-uy*vx)<=longest*initial.tolerance)for(const v of ids)if(v>=n)selected.add(v)
  }
  for(const pair of initial.examples)for(const f of pair.faces)for(let k=0;k<3;k++){const v=idx[f*3+k];if(v>=n)selected.add(v)}
  if(!selected.size||selected.size>64||[...selected].some(v=>v>=n+L))return null
  const baseZ=p[n*3+2],maxAllowedAdjustmentMm=.00003
  for(let trial=0;trial<8;trial++) {
    const ring=Array.from({length:L},(_,k)=>new THREE.Vector2(p[(n+k)*3],p[(n+k)*3+1]))
    let sequence=trial+1,maxAdjustmentMm=0
    const offset=()=>{sequence=(Math.imul(1664525,sequence)+1013904223)>>>0;return (sequence/4294967296*2-1)*.00002}
    for(const v of selected){const point=ring[v-n];point.set(Math.fround(point.x+offset()),Math.fround(point.y+offset()));maxAdjustmentMm=Math.max(maxAdjustmentMm,Math.hypot(point.x-p[v*3],point.y-p[v*3+1]))}
    if(!maxAdjustmentMm||maxAdjustmentMm>maxAllowedAdjustmentMm)continue
    const next=assembleBase(source,loop,baseZ,ring);if(!next)continue
    if(hasDegenerateBaseFaces(next.mesh))continue
    const appended=validateIntersections(next.mesh,{firstNewTriangle,context,maxPairs:1});if(!appended.valid)continue
    const topology=analyzeTopology(next.mesh)
    if(!topology.closed||topology.nonManifoldVertices||topology.nonManifoldEdges||topology.invalidFaces||topology.invalidVertices||topology.inconsistentEdges||topology.looseVertices)continue
    const validation=validateIntersections(next.mesh);if(!validation.valid)continue
    return {...next,maxBaseRingAdjustmentMm:candidate.maxBaseRingAdjustmentMm+maxAdjustmentMm,validation,
      regularization:{verticesAdjusted:selected.size,maxAdjustmentMm,maxAllowedAdjustmentMm,trial,candidates:trial+1,validation}}
  }
  return null
}

/** A short spatial fold can have a crossing projection even when the scan itself
 * is embedded. Extend only that boundary with small triangles before extrusion.
 * [a,c,b] consumes boundary edges a->b and b->c and exposes a->c. Original faces,
 * vertices and positions remain present: this is added base material, not a trim.
 * An existing a-c edge is forbidden. Ear diameter is at most 2 mm, area 1 mm²,
 * and distance from b to the replacement chord a-c 0.5 mm; large anatomical
 * bays must not be bridged merely because their projected skirt collides.
 * Every proposed ear and resulting skirt is checked in 3D. Counts guide a bounded
 * search; the complete check and topology, never a lower count, accept a result. */
function extendBoundaryForBase(source: MeshData, initialLoop: number[], baseZ: number, smoothingPasses: number,
  tilt: number, azimuth: number, context: ReturnType<typeof createIntersectionContext>) {
  const firstNewTriangle=source.indices.length/3,n=source.positions.length/3
  const limits={pairs:64,ears:24,proposalsPerStep:64,proposals:128,plateaus:4,edgeMm:2,areaMm2:1,chordDistanceMm:0.5}
  const checkBase=(front: MeshData, loop: number[])=>{
    const candidate=baseCandidate(front,loop,baseZ,smoothingPasses,tilt,azimuth)
    if(!candidate)return null
    if(hasDegenerateBaseFaces(candidate.mesh,firstNewTriangle))return null
    const validation=validateIntersections(candidate.mesh,{firstNewTriangle,context,maxPairs:limits.pairs+1,maxExamples:limits.pairs+1})
    if(!validation.complete||validation.invalidTriangles||validation.degenerateTriangles||validation.pairs>limits.pairs||validation.examples.length!==validation.pairs)return null
    const firstSkirt=front.indices.length/3
    // This traversal already covers source-ear and ear-ear pairs as well as
    // every skirt/cap pair. Reject a conflicting front here instead of doing
    // a second validation and prefix scan before each complete base candidate.
    if(validation.examples.some(pair=>pair.faces.every(face=>face<firstSkirt)))return null
    return {...candidate,validation,firstSkirt}
  }
  const initial=checkBase(source,initialLoop)
  if(!initial||!initial.validation.pairs)return null
  const initialPairs=initial.validation.pairs
  const edgeKey=(a:number,b:number)=>Math.min(a,b)*n+Math.max(a,b)
  const existing=new Set<number>()
  for(let f=0;f<source.indices.length;f+=3)for(let k=0;k<3;k++)existing.add(edgeKey(source.indices[f+k],source.indices[f+(k+1)%3]))
  const distance=(a:number,b:number)=>Math.hypot(...[0,1,2].map(c=>source.positions[a*3+c]-source.positions[b*3+c]))
  let proposals=0
  // Try the most involved local edge first and stop on a strict improvement.
  // If this short greedy path stalls, replay the established exhaustive search
  // from the unchanged input. At most 32 + 128 expensive proposals are made;
  // ranking never substitutes for the complete candidate intersection report.
  for(const greedy of [true,false]) {
    let front=source,loop=initialLoop.slice(),current=initial,plateaus=0,passProposals=0
    const proposalLimit=greedy?32:limits.proposals,addedEdges:number[]=[]
    for(let ears=0;ears<limits.ears&&passProposals<proposalLimit;ears++) {
      const involved=new Set<number>(),coverage=new Map<number,number>()
      for(const pair of current.validation.examples) {
        const touched=new Set<number>()
        for(const f of pair.faces)if(f>=current.firstSkirt&&f<current.firstSkirt+2*loop.length) {
          const k=Math.floor((f-current.firstSkirt)/2)
          for(let j=-1;j<=2;j++)involved.add(loop[(k+j+loop.length)%loop.length])
          touched.add(loop[k]);touched.add(loop[(k+1)%loop.length])
        }
        for(const v of touched)coverage.set(v,(coverage.get(v)??0)+1)
      }
      const choices:Array<{k:number;a:number;b:number;c:number;span:number;coverage:number}>=[]
      for(let k=0;k<loop.length;k++) {
        if(!involved.has(loop[k]))continue
        const a=loop[(k+loop.length-1)%loop.length],b=loop[k],c=loop[(k+1)%loop.length]
        if(existing.has(edgeKey(a,c)))continue
        const span=Math.max(distance(a,b),distance(b,c),distance(a,c))
        if(span>limits.edgeMm)continue
        const pa=new THREE.Vector3().fromArray(source.positions,a*3),pb=new THREE.Vector3().fromArray(source.positions,b*3),pc=new THREE.Vector3().fromArray(source.positions,c*3)
        const ab=pb.clone().sub(pa),ac=pc.clone().sub(pa),chordLengthSq=ac.lengthSq()
        if(!chordLengthSq)continue
        const u=Math.max(0,Math.min(1,ab.dot(ac)/chordLengthSq))
        if(ab.clone().addScaledVector(ac,-u).length()>limits.chordDistanceMm||ab.cross(ac).length()*0.5>limits.areaMm2)continue
        choices.push({k,a,b,c,span,coverage:coverage.get(b)??0})
      }
      if(greedy)choices.sort((a,b)=>b.coverage-a.coverage||a.span-b.span||a.b-b.b)
      let stepProposals=0
      let best: {front:MeshData;loop:number[];candidate:NonNullable<ReturnType<typeof checkBase>>;span:number;a:number;c:number} | null=null
      for(const {k,a,b,c,span}of choices) {
        if(passProposals>=proposalLimit||stepProposals>=limits.proposalsPerStep)break
        proposals++;passProposals++;stepProposals++
        const indices=new Uint32Array(front.indices.length+3);indices.set(front.indices);indices.set([a,c,b],front.indices.length)
        const nextFront={positions:source.positions,indices},nextLoop=loop.filter((_,i)=>i!==k)
        const candidate=checkBase(nextFront,nextLoop)
        if(!candidate||candidate.validation.pairs>current.validation.pairs)continue
        if(!best||candidate.validation.pairs<best.candidate.validation.pairs||candidate.validation.pairs===best.candidate.validation.pairs&&span<best.span)best={front:nextFront,loop:nextLoop,candidate,span,a,c}
        if(candidate.validation.valid||greedy&&candidate.validation.pairs<current.validation.pairs)break
      }
      if(!best)break
      plateaus=best.candidate.validation.pairs===current.validation.pairs?plateaus+1:0
      if(plateaus>limits.plateaus)break
      front=best.front;loop=best.loop;current=best.candidate;existing.add(edgeKey(best.a,best.c))
      addedEdges.push(edgeKey(best.a,best.c))
      if(current.validation.valid) {
        const topology=analyzeTopology(current.mesh)
        if(!topology.closed||topology.nonManifoldVertices||topology.nonManifoldEdges||topology.inconsistentEdges||topology.invalidFaces||topology.invalidVertices||topology.looseVertices)break
        return {...current,transitionTriangles:ears+1,transitionCandidates:proposals,transitionInitialPairs:initialPairs}
      }
    }
    for(const key of addedEdges)existing.delete(key)
  }
  return null
}

/** Area-weighted surface normal from the boundary (the interior face-edge sums
 * cancel). Translation and winding do not change the projection direction.
 * Near-vertical normal planes are rejected rather than producing a long skirt. */
export function boundaryNormalDirection(source: MeshData, loop: number[]) {
  if(loop.length<3)return null
  const p=source.positions,o=loop[0]*3
  let nx=0,ny=0,nz=0
  for(let k=0;k<loop.length;k++){
    const a=loop[k]*3,b=loop[(k+1)%loop.length]*3
    const ax=p[a]-p[o],ay=p[a+1]-p[o+1],az=p[a+2]-p[o+2],bx=p[b]-p[o],by=p[b+1]-p[o+1],bz=p[b+2]-p[o+2]
    nx+=ay*bz-az*by;ny+=az*bx-ax*bz;nz+=ax*by-ay*bx
  }
  if(!Number.isFinite(nx+ny+nz)||Math.abs(nz)<1e-12)return null
  const dx=nx/nz,dy=ny/nz,tilt=Math.atan(Math.hypot(dx,dy))*180/Math.PI
  if(tilt<.5||tilt>45)return null
  return {tilt,azimuth:(Math.atan2(dy,dx)*180/Math.PI+360)%360}
}

/** Reconstruction input only, never a finished model or an intersection certificate.
 * Tiny scan lips can obstruct every ruled skirt even when the scan itself is
 * embedded. Keep the scan byte-for-byte and propose a closed oriented surface
 * whose overlaps a separate surface reconstruction MAY resolve. The caller must
 * validate that reconstruction independently and measure anatomical deviation.
 * Returning draftMesh (rather than mesh) prevents accidental use as a normal
 * buildValidatedBase result. No draft is registered as a certified partition. */
export function buildUnvalidatedBaseDraft(source: MeshData, loop: number[], baseZ: number, candidateLimit:1|4=4) {
  const health=analyzeTopology(source)
  if(health.loops.length!==1||health.invalidFaces||health.invalidVertices||health.nonManifoldEdges||health.nonManifoldVertices||
    health.inconsistentEdges||health.branchedVertices||health.looseVertices||!Number.isFinite(baseZ))return null
  const actual=health.loops[0],offset=actual.indexOf(loop[0])
  if(actual.length!==loop.length||offset<0||loop.some((v,k)=>v!==actual[(offset+k)%actual.length]))return null
  const inputValidation=validateIntersections(source)
  if(!inputValidation.valid)return null
  const ranked=rankProjectedBoundaryDirections(source,loop,{baseZ}),selected:typeof ranked=[]
  for(const direction of ranked){
    if(selected.some(other=>Math.abs(other.tilt-direction.tilt)<3&&Math.min(Math.abs(other.azimuth-direction.azimuth),360-Math.abs(other.azimuth-direction.azimuth))<9))continue
    selected.push(direction);if(selected.length===candidateLimit)break
  }
  const context=createIntersectionContext(source)
  type Draft={draftMesh:MeshData;requiresSurfaceReconstruction:true;inputValidation:typeof inputValidation;
    draftValidation:typeof inputValidation;topology:ReturnType<typeof analyzeTopology>;sourceVertices:number;sourceTriangles:number;
    transitionTriangles:number;projection:{tilt:number;azimuth:number};candidates:number}
  let best:Draft|null=null,candidates=0
  try {
    for(const {tilt,azimuth}of selected){
      const repaired=repairProjectedBoundary(source,loop,{baseZ,tilt,azimuth,context})
      if(!repaired.success)continue
      const candidate=baseCandidate(repaired.front,repaired.loop,baseZ,0,tilt,azimuth)
      if(!candidate||hasDegenerateBaseFaces(candidate.mesh,source.indices.length/3))continue
      const topology=analyzeTopology(candidate.mesh)
      if(!topology.closed||topology.invalidFaces||topology.invalidVertices||topology.nonManifoldEdges||
        topology.nonManifoldVertices||topology.inconsistentEdges||topology.looseVertices)continue
      candidates++
      const draftValidation=validateIntersections(candidate.mesh,{firstNewTriangle:source.indices.length/3,context})
      if(!draftValidation.complete||draftValidation.invalidTriangles||draftValidation.degenerateTriangles)continue
      const draft:Draft={draftMesh:candidate.mesh,requiresSurfaceReconstruction:true,inputValidation,draftValidation,topology,
        sourceVertices:source.positions.length/3,sourceTriangles:source.indices.length/3,transitionTriangles:repaired.ears,
        projection:{tilt,azimuth},candidates}
      if(!best||draftValidation.pairs<best.draftValidation.pairs)best=draft
      if(draftValidation.valid)break
    }
    if(best)best.candidates=candidates
    return best
  } finally { context.dispose() }
}

/** Direct normal-guided extrusion, then repair the projected rim before paying
 * for spatial skirt candidates. Original vertices and faces stay intact. The
 * earlier orientation search remains available after bounded local additions. */
export function buildValidatedBase(source: MeshData, loop: number[], baseZ: number, baseSmooth = 0, onSearchFallback?:()=>void,
  boundaryRepair?:{reference:MeshData;onProgress?:(step:{pairs:number;proposals:number})=>void}) {
  const requestedSmoothingPasses = Math.max(0, Math.min(50, Math.round(baseSmooth)))
  const firstNewTriangle=source.indices.length/3
  let candidates=0,projections=0,degenerateCandidates=0,intersectionCandidates=0,invalidCandidates=0,onlyDegenerateCandidates=0
  let context: ReturnType<typeof createIntersectionContext> | undefined
  const regularizationCandidates: Array<{tilt:number;azimuth:number}>=[]
  const deferredDiagnostics: Array<{tilt:number;azimuth:number;smoothingPasses:number}>=[]
  const normal=boundaryNormalDirection(source,loop)
  const directions=[...(normal?[{...normal,normal:true}]:[]),{tilt:0,azimuth:0,normal:false},...[5,10,15,20,25,30,35,40,45].flatMap(tilt=>Array.from({length:36},(_,i)=>({tilt,azimuth:i*10,normal:false})))]
  let fallbackReported=false
  let projectedRepairAttempted=false
  let boundaryRepairAttempted=false
  const repairProjection=()=>{
    projectedRepairAttempted=true
    if(loop.length<4)return null
    const sourceTopology=analyzeTopology(source)
    if(sourceTopology.invalidFaces||sourceTopology.invalidVertices||sourceTopology.nonManifoldEdges||sourceTopology.nonManifoldVertices||sourceTopology.inconsistentEdges||sourceTopology.branchedVertices||sourceTopology.looseVertices)return null
    const ranked=rankProjectedBoundaryDirections(source,loop,{baseZ})
    // Nearby ties usually describe the same folded edge. Try distinct promising
    // directions, with deterministic ordering and a fixed spatial search budget.
    const selected:typeof ranked=[]
    for(const direction of ranked){
      if(selected.some(other=>Math.abs(other.tilt-direction.tilt)<3&&Math.min(Math.abs(other.azimuth-direction.azimuth),360-Math.abs(other.azimuth-direction.azimuth))<9))continue
      selected.push(direction);if(selected.length===4)break
    }
    context??=createIntersectionContext(source)
    for(const {tilt,azimuth} of selected){
      projections++
      const repaired=repairProjectedBoundary(source,loop,{baseZ,tilt,azimuth,context})
      if(!repaired.success)continue
      const candidate=baseCandidate(repaired.front,repaired.loop,baseZ,0,tilt,azimuth)
      if(!candidate)continue
      candidates++
      const added=validateIntersections(candidate.mesh,{firstNewTriangle,context,maxPairs:1})
      let accepted=added.valid?{...candidate,transitionTriangles:0,transitionCandidates:0,transitionInitialPairs:0}:null
      if(!accepted){
        const frontContext=repaired.ears?createIntersectionContext(repaired.front):context
        try { accepted=extendBoundaryForBase(repaired.front,repaired.loop,baseZ,0,tilt,azimuth,frontContext) }
        finally { if(frontContext!==context)frontContext.dispose() }
      }
      if(!accepted)continue
      const topology=analyzeTopology(accepted.mesh)
      if(!topology.closed||topology.nonManifoldEdges||topology.nonManifoldVertices||topology.inconsistentEdges||topology.invalidFaces||topology.invalidVertices||topology.looseVertices)continue
      // A ranked projection is only a proposal. Certify the entire final surface
      // afresh, including source–ear, source–skirt and all added–added pairs.
      const validation=validateIntersections(accepted.mesh)
      if(!validation.valid)continue
      return {...accepted,validation,transitionTriangles:repaired.ears+accepted.transitionTriangles,
        transitionCandidates:repaired.proposals+accepted.transitionCandidates,
        extrusionTiltDegrees:tilt,extrusionAzimuthDegrees:azimuth,baseCandidates:candidates,baseProjections:projections,
        baseSmoothIterations:0,baseSmoothFallback:requestedSmoothingPasses!==0,baseRingRegularization:null}
    }
    return null
  }
  try {
  for(const smoothingPasses of requestedSmoothingPasses?[requestedSmoothingPasses,0]:[0]) {
  let firstDirection: {tilt:number;azimuth:number} | undefined
  let extensionAttempted=false
  for(const direction of directions) {
    const {tilt,azimuth}=direction
    if(!direction.normal&&tilt>0&&!fallbackReported){fallbackReported=true;onSearchFallback?.()}
    if(!direction.normal&&tilt>0&&boundaryRepair&&!boundaryRepairAttempted){
      boundaryRepairAttempted=true
      const draft=buildUnvalidatedBaseDraft(source,loop,baseZ,1)
      if(draft){
        candidates+=draft.candidates;projections+=draft.candidates
        const repaired=repairBaseBoundary(draft.draftMesh,boundaryRepair.reference,{onProgress:boundaryRepair.onProgress})
        if(repaired){
          const {mesh,validation,topology,...metrics}=repaired
          return {mesh,validation,maxBaseRingAdjustmentMm:0,extrusionTiltDegrees:draft.projection.tilt,
            extrusionAzimuthDegrees:draft.projection.azimuth,baseCandidates:candidates,baseProjections:projections,
            baseSmoothIterations:0,baseSmoothFallback:requestedSmoothingPasses!==0,baseRingRegularization:null,
            transitionTriangles:draft.transitionTriangles,transitionCandidates:draft.candidates,transitionInitialPairs:draft.draftValidation.pairs,
            baseBoundaryRepair:metrics}
        }
      }
    }
    if(!direction.normal&&tilt>0&&!projectedRepairAttempted){const repaired=repairProjection();if(repaired)return repaired}
    projections++
    const candidate=baseCandidate(source,loop,baseZ,smoothingPasses,tilt,azimuth)
    if(!candidate)continue
    candidates++;if(!direction.normal)firstDirection??={tilt,azimuth}
    context??=createIntersectionContext(source)
    // Reject impossible direct candidates cheaply without displacing the three
    // established numeric fallback choices. A vertical local extension now
    // precedes the wider direction search; retain descriptors, not meshes.
    if((smoothingPasses>0||regularizationCandidates.length>=3)&&hasDegenerateBaseFaces(candidate.mesh,firstNewTriangle)) {
      deferredDiagnostics.push({tilt,azimuth,smoothingPasses});continue
    }
    const validation=validateIntersections(candidate.mesh,{firstNewTriangle,maxPairs:1,context})
    if(validation.valid)return {...candidate,extrusionTiltDegrees:tilt,extrusionAzimuthDegrees:azimuth,baseCandidates:candidates,baseProjections:projections,baseSmoothIterations:smoothingPasses,baseSmoothFallback:smoothingPasses!==requestedSmoothingPasses,baseRingRegularization:null,validation,transitionTriangles:0,transitionCandidates:0,transitionInitialPairs:0}
    if(validation.degenerateTriangles)degenerateCandidates++
    if(validation.pairs)intersectionCandidates++
    if(validation.invalidTriangles)invalidCandidates++
    if(validation.complete&&validation.degenerateTriangles&&!validation.pairs&&!validation.invalidTriangles)onlyDegenerateCandidates++
    if(!direction.normal&&!smoothingPasses&&regularizationCandidates.length<3&&!validation.invalidTriangles&&validation.degenerateTriangles<=16&&validation.examples.every(pair=>pair.faces.every(f=>f>=firstNewTriangle)))regularizationCandidates.push({tilt,azimuth})
    if(!extensionAttempted&&!direction.normal&&tilt===0){
      extensionAttempted=true
      const extended=extendBoundaryForBase(source,loop,baseZ,smoothingPasses,tilt,azimuth,context)
      if(extended)return {...extended,extrusionTiltDegrees:tilt,extrusionAzimuthDegrees:azimuth,baseCandidates:candidates,baseProjections:projections,baseSmoothIterations:smoothingPasses,baseSmoothFallback:smoothingPasses!==requestedSmoothingPasses,baseRingRegularization:null}
    }
  }
  if(!extensionAttempted&&firstDirection&&context) {
    const extended=extendBoundaryForBase(source,loop,baseZ,smoothingPasses,firstDirection.tilt,firstDirection.azimuth,context)
    if(extended)return {...extended,extrusionTiltDegrees:firstDirection.tilt,extrusionAzimuthDegrees:firstDirection.azimuth,baseCandidates:candidates,baseProjections:projections,baseSmoothIterations:smoothingPasses,baseSmoothFallback:smoothingPasses!==requestedSmoothingPasses,baseRingRegularization:null}
  }
  }
  // Numeric repair remains last, after the direct/transition alternatives.
  // Retain descriptors, not multiple full candidate meshes.
  if(context)for(const {tilt,azimuth}of regularizationCandidates) {
    const candidate=baseCandidate(source,loop,baseZ,0,tilt,azimuth);if(!candidate)continue
    const regularized=regularizeAddedBaseRing(source,loop,candidate,context)
    if(regularized)return {...regularized,extrusionTiltDegrees:tilt,extrusionAzimuthDegrees:azimuth,baseCandidates:candidates,baseProjections:projections,baseSmoothIterations:0,baseSmoothFallback:requestedSmoothingPasses!==0,baseRingRegularization:regularized.regularization,transitionTriangles:0,transitionCandidates:0,transitionInitialPairs:0}
  }
  // Failure diagnostics include the same complete/early-stopped intersection
  // reports as before; deferred candidates must not change error classification
  // or its counters. Successful geometry avoids this unnecessary work.
  for(const {tilt,azimuth,smoothingPasses}of deferredDiagnostics) {
    const candidate=baseCandidate(source,loop,baseZ,smoothingPasses,tilt,azimuth)
    if(!candidate)throw new Error('La reconstrucción del candidato de base no fue determinista.')
    const validation=validateIntersections(candidate.mesh,{firstNewTriangle,maxPairs:1,context})
    if(validation.degenerateTriangles)degenerateCandidates++
    if(validation.pairs)intersectionCandidates++
    if(validation.invalidTriangles)invalidCandidates++
    if(validation.complete&&validation.degenerateTriangles&&!validation.pairs&&!validation.invalidTriangles)onlyDegenerateCandidates++
  }
  throw new BaseConstructionError(!candidates?'base_projection_not_simple':onlyDegenerateCandidates?'base_degenerate_triangles':'base_intersections',
    {candidates,projections,degenerateCandidates,intersectionCandidates,invalidCandidates})
  } finally { context?.dispose() }
}
