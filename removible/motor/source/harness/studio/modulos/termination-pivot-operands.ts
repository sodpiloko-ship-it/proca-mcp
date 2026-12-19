// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import { attachmentGeometry, tubeGeometry } from '../../../../../public/design-geometry.js'
import type { TerminationPivot } from './terminacion'
import { analyzeTopology, type MeshData } from './orientacion-topologica'
import { quantizedVertexIds } from './topologia-rapida'

/** Join seams of ONE primitive only. Shared cap centers between different
 * cylinders must remain separate indexed operands even when they coincide. */
function indexedPrimitive(geometry: THREE.BufferGeometry, transform?: THREE.Matrix4): MeshData {
  const source = geometry.getAttribute('position'), coordinates = source.array
  const { remap, count, first } = quantizedVertexIds(coordinates, 1e6)
  const positions = new Float32Array(count * 3)
  for (let vertex = 0; vertex < count; vertex++) for (let axis = 0; axis < 3; axis++) positions[vertex * 3 + axis] = coordinates[first[vertex] * 3 + axis]
  const input = geometry.getIndex()?.array ?? Uint32Array.from({ length: source.count }, (_, i) => i)
  const indices = Uint32Array.from(input, vertex => remap[vertex])
  let volume = 0
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
    const ax = positions[a] - positions[0], ay = positions[a + 1] - positions[1], az = positions[a + 2] - positions[2]
    const bx = positions[b] - positions[0], by = positions[b + 1] - positions[1], bz = positions[b + 2] - positions[2]
    const cx = positions[c] - positions[0], cy = positions[c + 1] - positions[1], cz = positions[c + 2] - positions[2]
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6
  }
  if (!Number.isFinite(volume) || volume === 0) throw new Error('El cuerpo del pivote no tiene volumen definido.')
  if (volume < 0) for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]]
  if (transform) new THREE.BufferAttribute(positions, 3).applyMatrix4(transform)
  const mesh = { positions, indices }, topology = analyzeTopology(mesh)
  if (!topology.closed || topology.looseVertices || topology.nonManifoldVertices || topology.invalidFaces || topology.invalidVertices) {
    throw Object.assign(new Error('Un cuerpo del pivote no quedó cerrado y orientado.'), { topology })
  }
  return mesh
}

/** Same primitive shapes, subdivisions and transforms as attachmentGeometry.
 * Receives a validated TerminationPivot. No Boolean, remesh or cross-primitive
 * weld runs here; intersections between these closed operands are intentional.
 * The caller passes ALL operands to the single volume reconstruction. */
export function buildTerminationPivotOperands(pivot: TerminationPivot): MeshData[] {
  if (pivot.shape === 'rectangular') {
    const geometry = attachmentGeometry(pivot)
    try { return [indexedPrimitive(geometry)] } finally { geometry.dispose() }
  }
  const pieces: THREE.BufferGeometry[] = []
  try {
    if (pivot.shape === 'v') {
      const joint = [0, 0, -pivot.height / 2]
      for (const side of [-1, 1]) {
        const arm = tubeGeometry({ points: [joint, [side * pivot.branchLength * .65, 0, pivot.height / 2]], radius: pivot.radius, tipRadius: pivot.radius, profile: 'round' })
        if (!arm) throw new Error('La rama del pivote no se pudo generar.')
        pieces.push(arm)
      }
      const center = new THREE.SphereGeometry(pivot.radius * 1.12, 24, 12)
      center.translate(0, 0, joint[2]); pieces.push(center)
    } else if (pivot.shape === 'stacked') {
      const radius = pivot.radius, height = pivot.height, levels = pivot.levels ?? 3
      const discRadius = pivot.discRadius ?? 1.5, discHeight = Math.min(pivot.discHeight ?? .5, height / (levels * 1.5))
      const body = new THREE.CylinderGeometry(radius, radius, height, 32, 1, false)
      body.rotateX(Math.PI / 2); pieces.push(body)
      for (let level = 0; level < levels; level++) {
        const disc = new THREE.CylinderGeometry(discRadius, discRadius, discHeight, 32, 1, false)
        disc.rotateX(Math.PI / 2)
        disc.translate(0, 0, -height / 2 + discHeight / 2 + (height - discHeight) * level / (levels - 1))
        pieces.push(disc)
      }
    } else throw new Error('Pivote de terminación desconocido.')
    const transform = new THREE.Matrix4().compose(new THREE.Vector3(...pivot.points[0]),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(...pivot.rotation.map(THREE.MathUtils.degToRad) as [number, number, number], 'XYZ')),
      new THREE.Vector3(...pivot.scale))
    return pieces.map(geometry => indexedPrimitive(geometry, transform))
  } finally { pieces.forEach(geometry => geometry.dispose()) }
}
