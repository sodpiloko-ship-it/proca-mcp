// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { analyzeTopology } from './orientacion-topologica'
import { createIntersectionContext, validateIntersections, type IntersectionContext, type IntersectionReport, type MeshData } from './geometry-validator'

type ProjectionOptions = { baseZ: number; tilt?: number; azimuth?: number; context?: IntersectionContext }
type ProjectedPoint = { x: number; y: number }
export type ProjectedBoundaryDirection = {
  tilt: number
  azimuth: number
  crossings: number
  shortEdges: number
  score: number
  simple: boolean
}
export type ProjectedBoundaryRepair = {
  success: boolean
  front: MeshData
  loop: number[]
  reason: 'already-simple' | 'repaired' | 'no-safe-ear' | 'search-limit' | 'degenerate-projection'
  initialCrossings: number
  remainingCrossings: number
  initialShortEdges: number
  remainingShortEdges: number
  ears: number
  proposals: number
  projectedCandidates: number
  cachedProposals: number
  addedValidation: IntersectionReport | null
}
const LIMITS = { ears: 24, proposals: 128, projectedCandidates: 4096, plateaus: 4, edgeMm: 2, areaMm2: 1, chordMm: .5 }
const TOLERANCE = 1e-7
const orient = (a: ProjectedPoint, b: ProjectedPoint, c: ProjectedPoint) => (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x)

/** Same conservative segment predicate as a simple base ring. This score only
 * selects local additions; it never certifies the 3D surface or a final base. */
function projectionIssues(points: ProjectedPoint[]) {
  const n=points.length, involved=new Set<number>(),weights=new Map<number,number>()
  const edges=points.map((a,i)=>{const b=points[(i+1)%n];return {i,minX:Math.min(a.x,b.x),maxX:Math.max(a.x,b.x),minY:Math.min(a.y,b.y),maxY:Math.max(a.y,b.y),length:Math.hypot(b.x-a.x,b.y-a.y)}})
  let shortEdges=0,crossings=0,area=0
  const involve=(edge:number)=>{for(const j of [0,1,-1,2]){const v=(edge+j+n)%n;involved.add(v);if(j===0||j===1)weights.set(v,(weights.get(v)??0)+1)}}
  for(const e of edges)if(e.length<=TOLERANCE){shortEdges++;involve(e.i)}
  edges.sort((a,b)=>a.minX-b.minX||a.i-b.i)
  for(let i=0;i<n;i++)for(let j=i+1;j<n;j++){
    const left=edges[i],right=edges[j]
    if(left.maxX+TOLERANCE<right.minX)break
    if(left.maxY+TOLERANCE<right.minY||right.maxY+TOLERANCE<left.minY)continue
    const first=left.i<right.i?left:right,second=left.i<right.i?right:left
    if(second.i===first.i+1||first.i===0&&second.i===n-1)continue
    const a=points[first.i],b=points[(first.i+1)%n],c=points[second.i],d=points[(second.i+1)%n]
    const e=TOLERANCE*Math.max(first.length,second.length),u=orient(a,b,c),v=orient(a,b,d),w=orient(c,d,a),x=orient(c,d,b)
    if((u<=e&&v>=-e||v<=e&&u>=-e)&&(w<=e&&x>=-e||x<=e&&w>=-e)){crossings++;involve(first.i);involve(second.i)}
  }
  for(let i=0;i<n;i++){const a=points[i],b=points[(i+1)%n];area+=a.x*b.y-a.y*b.x}
  const prioritized=new Set([...involved].sort((a,b)=>(weights.get(b)??0)-(weights.get(a)??0)))
  return {crossings,shortEdges,score:crossings+shortEdges,involved:prioritized,weights,simple:!crossings&&!shortEdges&&Math.abs(area)>TOLERANCE*TOLERANCE}
}

/** Cheap deterministic candidate ranking only. Neither a simple projection nor
 * a low score certifies a skirt; the caller must still validate added geometry. */
export function rankProjectedBoundaryDirections(source: MeshData, loop: number[], options: { baseZ: number }): ProjectedBoundaryDirection[] {
  const p=source.positions,n=p.length/3
  if(!Number.isFinite(options.baseZ)||!Number.isSafeInteger(n)||loop.length<4||new Set(loop).size!==loop.length||
    loop.some(v=>!Number.isSafeInteger(v)||v<0||v>=n||![p[v*3],p[v*3+1],p[v*3+2]].every(Number.isFinite)))throw new Error('Invalid projected boundary direction input')
  const directions:ProjectedBoundaryDirection[]=[],seen=new Set<string>()
  const add=(tilt:number,azimuth:number)=>{
    if(tilt<0||tilt>45)return
    azimuth=tilt?((azimuth%360)+360)%360:0
    const key=`${tilt}:${azimuth}`;if(seen.has(key))return;seen.add(key)
    const radians=azimuth*Math.PI/180,slope=Math.tan(tilt*Math.PI/180),dx=slope*Math.cos(radians),dy=slope*Math.sin(radians)
    const issues=projectionIssues(loop.map(v=>{const drop=p[v*3+2]-options.baseZ;return {x:Math.fround(p[v*3]-dx*drop),y:Math.fround(p[v*3+1]-dy*drop)}}))
    directions.push({tilt,azimuth,crossings:issues.crossings,shortEdges:issues.shortEdges,score:issues.score,simple:issues.simple})
  }
  const compare=(a:ProjectedBoundaryDirection,b:ProjectedBoundaryDirection)=>a.score-b.score||a.tilt-b.tilt||a.azimuth-b.azimuth
  for(const tilt of [0,.5,1,2,3,5,8,10,15,20,25,30,40,45])for(let azimuth=0;azimuth<360;azimuth+=15)add(tilt,azimuth)
  // Refine distinct promising directions without any spatial validation or
  // expansion of the 45-degree search domain.
  const seeds:ProjectedBoundaryDirection[]=[]
  for(const direction of [...directions].sort(compare)){
    if(seeds.some(seed=>Math.abs(seed.tilt-direction.tilt)<5&&Math.min(Math.abs(seed.azimuth-direction.azimuth),360-Math.abs(seed.azimuth-direction.azimuth))<15))continue
    seeds.push(direction);if(seeds.length===4)break
  }
  for(const seed of seeds)for(let dt=-4;dt<=4;dt++)for(let da=-12;da<=12;da+=3)add(seed.tilt+dt,seed.azimuth+da)
  return directions.sort(compare)
}

/** Add small ears to make a spatial boundary project simply BEFORE attempting
 * its skirt. No scan coordinate, vertex or face is removed or modified.
 * The caller must already hold full validation of the source: addedValidation
 * covers source–ear and ear–ear pairs, not source–source pairs. A successful
 * front is still OPEN, and a final skirt needs its own complete acceptance.
 * An unsuccessful bounded attempt must not be treated as a usable base. */
export function repairProjectedBoundary(source: MeshData, initialLoop: number[], options: ProjectionOptions): ProjectedBoundaryRepair {
  const n=source.positions.length/3,firstNewTriangle=source.indices.length/3
  const tilt=options.tilt??0,azimuth=options.azimuth??0
  if(!Number.isFinite(options.baseZ)||!Number.isFinite(tilt)||!Number.isFinite(azimuth)||Math.abs(tilt)>45||
    !Number.isSafeInteger(n)||n*n>Number.MAX_SAFE_INTEGER||initialLoop.length<4||new Set(initialLoop).size!==initialLoop.length||
    initialLoop.some(v=>!Number.isSafeInteger(v)||v<0||v>=n))throw new Error('Invalid projected boundary repair input')
  const health=analyzeTopology(source)
  if(health.invalidFaces||health.invalidVertices||health.nonManifoldEdges||health.nonManifoldVertices||health.inconsistentEdges||health.branchedVertices||health.looseVertices)throw new Error('Projected boundary repair requires a valid oriented source')
  const actual=health.loops.find(loop=>loop.length===initialLoop.length&&loop.includes(initialLoop[0]))
  const start=actual?.indexOf(initialLoop[0])??-1
  if(!actual||initialLoop.some((v,i)=>v!==actual[(start+i)%actual.length]))throw new Error('Projected boundary repair requires the actual oriented source loop')
  const radians=azimuth*Math.PI/180,slope=Math.tan(tilt*Math.PI/180),dx=slope*Math.cos(radians),dy=slope*Math.sin(radians)
  const p=source.positions,points=new Map<number,ProjectedPoint>()
  for(const v of initialLoop){const drop=p[v*3+2]-options.baseZ;points.set(v,{x:Math.fround(p[v*3]-dx*drop),y:Math.fround(p[v*3+1]-dy*drop)})}
  const inspect=(loop:number[])=>projectionIssues(loop.map(v=>points.get(v)!))
  let front=source,loop=initialLoop.slice(),current=inspect(loop),ears=0,proposals=0,projectedCandidates=0,plateaus=0,cachedProposals=0,addedValidation:IntersectionReport|null=null
  const initialCrossings=current.crossings,initialShortEdges=current.shortEdges
  const result=(success:boolean,reason:ProjectedBoundaryRepair['reason']):ProjectedBoundaryRepair=>({success,front,loop,reason,initialCrossings,remainingCrossings:current.crossings,initialShortEdges,remainingShortEdges:current.shortEdges,ears,proposals,projectedCandidates,cachedProposals,addedValidation})
  if(current.simple)return result(true,'already-simple')
  if(!current.score)return result(false,'degenerate-projection')
  const key=(a:number,b:number)=>Math.min(a,b)*n+Math.max(a,b),existing=new Set<number>()
  for(let f=0;f<source.indices.length;f+=3)for(let k=0;k<3;k++)existing.add(key(source.indices[f+k],source.indices[f+(k+1)%3]))
  const distance=(a:number,b:number)=>Math.hypot(p[a*3]-p[b*3],p[a*3+1]-p[b*3+1],p[a*3+2]-p[b*3+2])
  const context=options.context??createIntersectionContext(source)
  // Source faces and accepted ears are never removed. A real 3D conflict for
  // the same ear can therefore never disappear during this add-only search.
  const rejected3D=new Set<string>()
  try{
    while(ears<LIMITS.ears&&proposals<LIMITS.proposals&&projectedCandidates<LIMITS.projectedCandidates&&loop.length>3){
      type Candidate={slot:number;score:number;span:number;weight:number;a:number;b:number;c:number;identity:string}
      const candidates:Candidate[]=[]
      let best:(Candidate&{loop:number[];issues:ReturnType<typeof inspect>;front:MeshData;validation:IntersectionReport})|null=null
      // Rank inexpensive 2D candidates first; the 128-proposal budget limits
      // 3D validation, not neutral projected ears that never reach that judge.
      for(const k of current.involved){
        if(projectedCandidates>=LIMITS.projectedCandidates)break
        const a=loop[(k+loop.length-1)%loop.length],b=loop[k],c=loop[(k+1)%loop.length]
        const identity=`${a}:${b}:${c}`
        if(rejected3D.has(identity)){cachedProposals++;continue}
        if(existing.has(key(a,c)))continue
        const span=Math.max(distance(a,b),distance(b,c),distance(a,c));if(span>LIMITS.edgeMm)continue
        const ab=[p[b*3]-p[a*3],p[b*3+1]-p[a*3+1],p[b*3+2]-p[a*3+2]],ac=[p[c*3]-p[a*3],p[c*3+1]-p[a*3+1],p[c*3+2]-p[a*3+2]]
        const chord2=ac[0]**2+ac[1]**2+ac[2]**2;if(!chord2)continue
        const u=Math.max(0,Math.min(1,(ab[0]*ac[0]+ab[1]*ac[1]+ab[2]*ac[2])/chord2))
        if(Math.hypot(ab[0]-u*ac[0],ab[1]-u*ac[1],ab[2]-u*ac[2])>LIMITS.chordMm||
          Math.hypot(ab[1]*ac[2]-ab[2]*ac[1],ab[2]*ac[0]-ab[0]*ac[2],ab[0]*ac[1]-ab[1]*ac[0])*.5>LIMITS.areaMm2)continue
        projectedCandidates++
        const nextLoop=loop.filter((_,i)=>i!==k),issues=inspect(nextLoop)
        if(issues.score>current.score||!issues.score&&!issues.simple)continue
        // Keep descriptors, not a full boundary and crossing sets per proposal.
        // The accepted descriptor is reconstructed from the unchanged loop.
        candidates.push({slot:k,score:issues.score,span,weight:current.weights.get(k)??0,a,b,c,identity})
      }
      candidates.sort((a,b)=>a.score-b.score||b.weight-a.weight||a.span-b.span||a.b-b.b)
      for(const candidate2D of candidates){
        if(proposals>=LIMITS.proposals)break
        proposals++
        const {a,b,c,identity}=candidate2D
        const indices=new Uint32Array(front.indices.length+3);indices.set(front.indices);indices.set([a,c,b],front.indices.length)
        const candidate={positions:source.positions,indices},validation=validateIntersections(candidate,{firstNewTriangle,context,maxPairs:1})
        if(!validation.valid){rejected3D.add(identity);continue}
        const nextLoop=loop.filter((_,i)=>i!==candidate2D.slot)
        best={...candidate2D,loop:nextLoop,issues:inspect(nextLoop),front:candidate,validation};break
      }
      if(!best)return result(false,proposals>=LIMITS.proposals||projectedCandidates>=LIMITS.projectedCandidates?'search-limit':'no-safe-ear')
      plateaus=best.issues.score===current.score?plateaus+1:0
      if(plateaus>LIMITS.plateaus)return result(false,'search-limit')
      front=best.front;loop=best.loop;current=best.issues;addedValidation=best.validation;existing.add(key(best.a,best.c));ears++
      if(current.simple){
        const final=analyzeTopology(front)
        if(final.invalidFaces||final.invalidVertices||final.nonManifoldEdges||final.nonManifoldVertices||final.inconsistentEdges||final.branchedVertices||final.looseVertices||final.loops.length!==health.loops.length)throw new Error('Projected boundary repair changed source topology unexpectedly')
        const finalLoop=final.loops.find(candidate=>candidate.length===loop.length&&candidate.includes(loop[0])),offset=finalLoop?.indexOf(loop[0])??-1
        if(!finalLoop||loop.some((v,i)=>v!==finalLoop[(offset+i)%finalLoop.length]))throw new Error('Projected boundary repair produced a different boundary')
        return result(true,'repaired')
      }
    }
    return result(false,'search-limit')
  }finally{if(!options.context)context.dispose()}
}
