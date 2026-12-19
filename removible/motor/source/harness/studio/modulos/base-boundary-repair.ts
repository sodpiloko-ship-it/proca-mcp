// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { Vector3 } from 'three'
import { analyzeTopology } from './orientacion-topologica'
import { createIntersectionContext, validateIntersections, type MeshData, type IntersectionReport } from './geometry-validator'

const LIMITS={deviationMm:.1,proposals:256,steps:64,pairs:256}
const MARGINS=[.00005,.0002,.001,.005,.01,.025,.05,.1]
const sound=(health:ReturnType<typeof analyzeTopology>)=>!health.invalidFaces&&!health.invalidVertices&&!health.nonManifoldEdges&&
  !health.nonManifoldVertices&&!health.inconsistentEdges&&!health.branchedVertices&&!health.looseVertices

/** A one-vertex trial with an immutable prefix. Swap that vertex to the LAST
 * position and all its incident faces to the index suffix. The existing context
 * then checks every fixed coordinate/index before reusing its BVH; changing any
 * other vertex cannot silently reuse this cache. Face IDs are mapped back before
 * combining the moving pairs with the previously complete fixed-pair report. */
function vertexTrial(mesh:MeshData,vertex:number,incident:number[]) {
  const n=mesh.positions.length/3,count=mesh.indices.length/3,last=n-1,mask=new Set(incident)
  const faces=new Uint32Array(count),indices=new Uint32Array(mesh.indices.length),positions=mesh.positions.slice()
  positions.set(mesh.positions.subarray(last*3,last*3+3),vertex*3)
  positions.set(mesh.positions.subarray(vertex*3,vertex*3+3),last*3)
  let fixed=0,moving=count-incident.length
  for(let face=0;face<count;face++) {
    const slot=mask.has(face)?moving++:fixed++;faces[slot]=face
    for(let k=0;k<3;k++){const v=mesh.indices[face*3+k];indices[slot*3+k]=v===vertex?last:v===last?vertex:v}
  }
  if(!fixed)return null
  const context=createIntersectionContext({positions:positions.subarray(0,last*3),indices:indices.subarray(0,fixed*3)})
  return {mask,dispose:()=>context.dispose(),check:(target:Vector3)=>{
    positions.set(target.toArray(),last*3)
    const report=validateIntersections({positions,indices},{firstNewTriangle:fixed,context,maxExamples:LIMITS.pairs+1,maxPairs:LIMITS.pairs+1})
    return {...report,examples:report.examples.map(pair=>({...pair,faces:[faces[pair.faces[0]],faces[pair.faces[1]]] as [number,number]}))}
  }}
}

/** Resolve local scan-rim/skirt conflicts by moving only ORIGINAL boundary
 * vertices. Interior anatomy, every added base coordinate and all connectivity
 * remain fixed. The .1 mm budget is absolute relative to reference, INCLUDING
 * any preceding input repair. It never resets per step or candidate.
 *
 * A plane-side proposal is not a verdict: accept only fewer total intersections,
 * zero degeneracies and a complete partitioned check. The final independent FULL
 * traversal and topology are mandatory. Failure returns null and leaves inputs
 * unchanged; no partial mesh or source-validity flag escapes. */
export function repairBaseBoundary(draft:MeshData,reference:MeshData,options:{onProgress?:(step:{pairs:number;proposals:number})=>void}={}) {
  const started=performance.now(),referenceHealth=analyzeTopology(reference),draftHealth=analyzeTopology(draft)
  if(!sound(referenceHealth)||!referenceHealth.loops.length||!sound(draftHealth)||!draftHealth.closed||
    draft.positions.length<reference.positions.length||draft.indices.length<reference.indices.length||
    !reference.indices.every((v,k)=>v===draft.indices[k]))return null
  const boundary=new Set(referenceHealth.loops.flat()),n=reference.positions.length/3
  // Interior changes from the separately validated input repair are allowed in
  // the draft but never changed here. Boundary movement already spent counts.
  for(const v of boundary)if(Math.hypot(...[0,1,2].map(k=>draft.positions[v*3+k]-reference.positions[v*3+k]))>LIMITS.deviationMm)return null
  let current:MeshData={positions:draft.positions.slice(),indices:draft.indices},validation=validateIntersections(current,{maxExamples:LIMITS.pairs+1,maxPairs:LIMITS.pairs+1})
  if(!validation.complete||validation.degenerateTriangles||validation.invalidTriangles||validation.pairs>LIMITS.pairs)return null
  const initialPairs=validation.pairs,incident=new Map<number,number[]>()
  for(let face=0;face<current.indices.length/3;face++)for(let k=0;k<3;k++) {
    const v=current.indices[face*3+k];if(!boundary.has(v))continue
    let list=incident.get(v);if(!list)incident.set(v,list=[]);list.push(face)
  }
  let proposals=0,steps=0
  for(;steps<LIMITS.steps&&validation.pairs&&proposals<LIMITS.proposals;steps++) {
    let accepted=false
    outer:for(const pair of validation.examples)for(const [planeFace,movingFace]of [pair.faces,[...pair.faces].reverse()]) {
      const ids=[0,1,2].map(k=>current.indices[planeFace*3+k]),points=ids.map(v=>new Vector3().fromArray(current.positions,v*3))
      const normal=points[1].clone().sub(points[0]).cross(points[2].clone().sub(points[0])).normalize()
      for(let k=0;k<3;k++) {
        const vertex=current.indices[movingFace*3+k]
        if(!boundary.has(vertex)||ids.includes(vertex))continue
        const point=new Vector3().fromArray(current.positions,vertex*3),origin=new Vector3().fromArray(reference.positions,vertex*3)
        const distance=point.clone().sub(points[0]).dot(normal)
        let trial:ReturnType<typeof vertexTrial>=null,fixedPairs:IntersectionReport['examples']=[]
        try {
          for(const margin of MARGINS)for(const sign of [1,-1]) {
            if(proposals>=LIMITS.proposals)break outer
            const target=point.clone().addScaledVector(normal,-distance+sign*margin)
            target.set(Math.fround(target.x),Math.fround(target.y),Math.fround(target.z))
            if(target.distanceTo(origin)>LIMITS.deviationMm||target.distanceTo(point)<=validation.tolerance)continue
            if(!trial){
              trial=vertexTrial(current,vertex,incident.get(vertex)!)
              if(!trial)continue
              fixedPairs=validation.examples.filter(pair=>pair.faces.every(f=>!trial!.mask.has(f)))
            }
            proposals++
            const partial=trial.check(target),pairs=partial.pairs+fixedPairs.length
            if(!partial.complete||partial.invalidTriangles||partial.degenerateTriangles||pairs>=validation.pairs)continue
            // This combined report is guidance only, never marked valid/FULL.
            const combined:IntersectionReport={...partial,scope:'affected',valid:false,pairs,
              coplanarPairs:partial.coplanarPairs+fixedPairs.filter(pair=>pair.kind==='coplanar-area').length,
              contactPairs:partial.contactPairs+fixedPairs.filter(pair=>pair.kind==='contact').length,
              examples:[...partial.examples,...fixedPairs]}
            current.positions.set(target.toArray(),vertex*3);validation=combined;accepted=true
            try{options.onProgress?.({pairs,proposals})}catch{/* Observers cannot change acceptance. */}
            break outer
          }
        } finally {trial?.dispose()}
      }
    }
    if(!accepted)break
  }
  if(validation.pairs)return null
  const full=validateIntersections(current),topology=analyzeTopology(current)
  if(!full.valid||!full.complete||full.scope!=='full'||!sound(topology)||!topology.closed)return null
  let maxBoundaryMovementMm=0,movedBoundaryVertices=0,maxBoundaryStepMm=0
  for(let v=0;v<current.positions.length/3;v++) {
    const step=Math.hypot(...[0,1,2].map(k=>current.positions[v*3+k]-draft.positions[v*3+k]))
    if(step&&!boundary.has(v))return null
    if(v<n&&boundary.has(v)) {
      const movement=Math.hypot(...[0,1,2].map(k=>current.positions[v*3+k]-reference.positions[v*3+k]))
      if(movement>LIMITS.deviationMm)return null
      maxBoundaryMovementMm=Math.max(maxBoundaryMovementMm,movement)
      maxBoundaryStepMm=Math.max(maxBoundaryStepMm,step);if(step)movedBoundaryVertices++
    }
  }
  return {mesh:current,validation:full,topology,initialPairs,proposals,steps,movedBoundaryVertices,maxBoundaryMovementMm,
    maxBoundaryStepMm,maxAllowedBoundaryMovementMm:LIMITS.deviationMm,interiorVerticesMoved:0,addedVerticesMoved:0,
    unchangedConnectivity:true as const,ms:performance.now()-started}
}
