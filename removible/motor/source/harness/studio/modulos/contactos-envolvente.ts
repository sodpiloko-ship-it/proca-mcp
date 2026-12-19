// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'

type MeshData = { positions: Float32Array; indices: Uint32Array }

/** Retry only the derived contact separation at a smaller scale. Interpolate
 * the already-rounded displacement, so the established scale=1 path and its
 * input anatomy are untouched. Actual Float32 offsets remain inside the initial
 * separation; report that measured offset rather than claiming exact decimals. */
export function scaleEnvelopeSeparation(envelope: MeshData, separated: MeshData, scale: number) {
  if (!(scale > 0 && scale < 1) || envelope.positions.length !== separated.positions.length || envelope.indices.length !== separated.indices.length) throw new Error('Escala de contacto inválida.')
  const positions = envelope.positions.slice()
  let affectedVertices = 0, maxOffsetMm = 0
  for (let offset = 0; offset < positions.length; offset += 3) {
    if (positions[offset] !== separated.positions[offset] || positions[offset + 1] !== separated.positions[offset + 1]) throw new Error('La separación debe conservar XY del derivado.')
    const z = positions[offset + 2], prior = separated.positions[offset + 2]
    if (prior > z) throw new Error('La separación del derivado no puede aumentar en un reintento.')
    positions[offset + 2] = z + (prior - z) * scale
    const delta = z - positions[offset + 2]
    if (delta < 0 || delta > z - prior) throw new Error('La separación excedió el límite inicial.')
    if (delta > 0) { affectedVertices++; maxOffsetMm = Math.max(maxOffsetMm, delta) }
  }
  return { mesh: { positions, indices: envelope.indices }, maxOffsetMm, affectedVertices, scale }
}

/** Separate the derived envelope from coincident Original facets before their
 * union. Only the envelope moves, towards the interior along insertion Z. The
 * subsequent boolean still includes the untouched Original as a full operand.
 * This is not an offset of the scan, nor a tolerance increase in its validator.
 */
export function separateEnvelopeContacts(envelope: MeshData, original: MeshData, baseZ: number) {
  const maxOffsetMm = .005, searchMm = .02, plateauMm = .005
  const positions = envelope.positions.slice(), geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position',new THREE.BufferAttribute(original.positions,3))
  geometry.setIndex(new THREE.BufferAttribute(original.indices,1))
  // An indirect BVH preserves Original's triangle indices as well as positions.
  const tree = new MeshBVH(geometry,{indirect:true})
  const point = new THREE.Vector3(), hit = {point:new THREE.Vector3(),distance:0,faceIndex:0}
  const float = new Float32Array(1), bits = new Uint32Array(float.buffer)
  let affectedVertices=0, actualMaxOffsetMm=0
  try {
    for(let v=0;v<positions.length;v+=3){
      const z=positions[v+2]
      // Leave the plane and its narrow transition intact. Lowering those
      // shared roof/floor vertices would invert the envelope at the boundary.
      if(z<=baseZ+.05)continue
      point.fromArray(positions,v)
      if(!tree.closestPointToPoint(point,hit,0,searchMm))continue
      const weight=hit.distance<=plateauMm?1:Math.max(0,(searchMm-hit.distance)/(searchMm-plateauMm))
      if(weight<=0)continue
      let lowered=Math.fround(z-maxOffsetMm*weight)
      if(z-lowered>maxOffsetMm){
        // Round back towards the input if Float32 rounding exceeded the bound.
        float[0]=lowered;bits[0]+=lowered>=0?1:-1;lowered=float[0]
      }
      const delta=z-lowered
      if(delta<=0||delta>maxOffsetMm)continue
      positions[v+2]=lowered;affectedVertices++;actualMaxOffsetMm=Math.max(actualMaxOffsetMm,delta)
    }
  } finally { geometry.dispose() }
  return {mesh:{positions,indices:envelope.indices.slice()},maxOffsetMm:actualMaxOffsetMm,affectedVertices,searchMm}
}
