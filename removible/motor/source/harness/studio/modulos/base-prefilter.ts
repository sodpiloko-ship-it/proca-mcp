// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { Vector3 } from 'three'
import type { MeshData } from './geometry-validator'

/** Rejection only, never a certificate. Mirror the FULL validator's Vector3
 * operations and default tolerance exactly, including its squared longest edge.
 * Invalid indices/coordinates are left to FULL; a positive result only says
 * this candidate cannot pass the unchanged degeneracy check. */
export function hasDegenerateBaseFaces(mesh: MeshData, firstTriangle = 0): boolean {
  if(!Number.isSafeInteger(firstTriangle)||firstTriangle<0||firstTriangle*3>mesh.indices.length)throw new Error('Prefiltro de base: sufijo inválido.')
  const p = mesh.positions, indices = mesh.indices
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), ab = new Vector3(), ac = new Vector3()
  for (let face = firstTriangle*3; face + 2 < indices.length; face += 3) {
    const ids = [indices[face], indices[face + 1], indices[face + 2]]
    if (ids.some(vertex => vertex >= p.length / 3 || !Number.isFinite(p[vertex * 3]) || !Number.isFinite(p[vertex * 3 + 1]) || !Number.isFinite(p[vertex * 3 + 2]))) continue
    a.fromArray(p, ids[0] * 3); b.fromArray(p, ids[1] * 3); c.fromArray(p, ids[2] * 3)
    ab.subVectors(b, a); ac.subVectors(c, a)
    const longest = Math.sqrt(Math.max(ab.lengthSq(), ac.lengthSq(), b.distanceToSquared(c)))
    ab.cross(ac)
    if (longest <= 1e-6 || ab.length() <= 1e-6 * longest) return true
  }
  return false
}
