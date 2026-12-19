// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'

const FOUR_PI = 4 * Math.PI
const LEAF_FLAG = 0xffff
const NODE_STRIDE32 = 8

interface NodeMoment {
  area: number
  cx: number
  cy: number
  cz: number
  nx: number
  ny: number
  nz: number
}

type BvhPrivate = MeshBVH & { _roots: ArrayBuffer[] }

/**
 * Generalized Winding Number con evaluacion rapida por BVH.
 *
 * Cerca de la consulta suma el angulo solido exacto por triangulo. Lejos usa el
 * primer momento de area orientada del nodo BVH (Fast Winding Number): un grupo
 * distante se aproxima como un parche orientado en su centroide de area.
 */
export class GeneralizedWindingNumber {
  private readonly bvh: BvhPrivate
  private readonly positions: Float32Array
  private readonly indices: Uint32Array | Uint16Array
  private readonly moments: Array<Map<number, NodeMoment>>
  private readonly beta: number

  constructor(positions: Float32Array, indices: Uint32Array, opts?: { beta?: number }) {
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geo.setIndex(new THREE.BufferAttribute(indices.slice(), 1))
    this.bvh = new MeshBVH(geo) as BvhPrivate
    this.positions = positions
    this.indices = geo.getIndex()!.array as Uint32Array | Uint16Array
    this.beta = Math.max(0.15, Math.min(0.9, opts?.beta ?? 0.45))
    this.moments = this.bvh._roots.map((_, root) => {
      const map = new Map<number, NodeMoment>()
      this.computeMoment(root, 0, map)
      return map
    })
  }

  windingNumber(p: THREE.Vector3): number {
    let omega = 0
    for (let root = 0; root < this.bvh._roots.length; root++) {
      omega += this.nodeOmega(root, 0, p)
    }
    return omega / FOUR_PI
  }

  isInside(p: THREE.Vector3, threshold = 0.5): boolean {
    return Math.abs(this.windingNumber(p)) >= threshold
  }

  private nodeOmega(root: number, node32: number, p: THREE.Vector3): number {
    const buffer = this.bvh._roots[root]
    const f32 = new Float32Array(buffer)
    const u32 = new Uint32Array(buffer)
    const u16 = new Uint16Array(buffer)
    const node16 = node32 * 2
    const isLeaf = u16[node16 + 15] === LEAF_FLAG
    const m = this.moments[root].get(node32)!
    const minx = f32[node32], miny = f32[node32 + 1], minz = f32[node32 + 2]
    const maxx = f32[node32 + 3], maxy = f32[node32 + 4], maxz = f32[node32 + 5]
    const rx = maxx - minx, ry = maxy - miny, rz = maxz - minz
    const radius = 0.5 * Math.hypot(rx, ry, rz)
    const dx = m.cx - p.x, dy = m.cy - p.y, dz = m.cz - p.z
    const dist = Math.hypot(dx, dy, dz)

    if (!isLeaf && dist > 1e-9 && radius / dist < this.beta) {
      const r3 = dist * dist * dist
      return (m.nx * dx + m.ny * dy + m.nz * dz) / r3
    }

    if (isLeaf) {
      const offset = u32[node32 + 6]
      const count = u16[node16 + 14]
      return this.rangeOmega(offset, count, p)
    }

    const left = node32 + NODE_STRIDE32
    const right = u32[node32 + 6]
    return this.nodeOmega(root, left, p) + this.nodeOmega(root, right, p)
  }

  private rangeOmega(offset: number, count: number, p: THREE.Vector3): number {
    let omega = 0
    for (let tri = offset; tri < offset + count; tri++) {
      const ia = this.indices[tri * 3]
      const ib = this.indices[tri * 3 + 1]
      const ic = this.indices[tri * 3 + 2]
      omega += solidAngleTriangle(this.positions, ia, ib, ic, p)
    }
    return omega
  }

  private computeMoment(root: number, node32: number, map: Map<number, NodeMoment>): NodeMoment {
    const buffer = this.bvh._roots[root]
    const u32 = new Uint32Array(buffer)
    const u16 = new Uint16Array(buffer)
    const node16 = node32 * 2
    const isLeaf = u16[node16 + 15] === LEAF_FLAG
    let m: NodeMoment

    if (isLeaf) {
      m = this.rangeMoment(u32[node32 + 6], u16[node16 + 14])
    } else {
      const a = this.computeMoment(root, node32 + NODE_STRIDE32, map)
      const b = this.computeMoment(root, u32[node32 + 6], map)
      const area = a.area + b.area
      m = {
        area,
        cx: area > 1e-12 ? (a.cx * a.area + b.cx * b.area) / area : 0,
        cy: area > 1e-12 ? (a.cy * a.area + b.cy * b.area) / area : 0,
        cz: area > 1e-12 ? (a.cz * a.area + b.cz * b.area) / area : 0,
        nx: a.nx + b.nx,
        ny: a.ny + b.ny,
        nz: a.nz + b.nz
      }
    }
    map.set(node32, m)
    return m
  }

  private rangeMoment(offset: number, count: number): NodeMoment {
    let area = 0, cx = 0, cy = 0, cz = 0, nx = 0, ny = 0, nz = 0
    for (let tri = offset; tri < offset + count; tri++) {
      const ia = this.indices[tri * 3]
      const ib = this.indices[tri * 3 + 1]
      const ic = this.indices[tri * 3 + 2]
      const ax = this.positions[ia * 3], ay = this.positions[ia * 3 + 1], az = this.positions[ia * 3 + 2]
      const bx = this.positions[ib * 3], by = this.positions[ib * 3 + 1], bz = this.positions[ib * 3 + 2]
      const cx0 = this.positions[ic * 3], cy0 = this.positions[ic * 3 + 1], cz0 = this.positions[ic * 3 + 2]
      const ux = bx - ax, uy = by - ay, uz = bz - az
      const vx = cx0 - ax, vy = cy0 - ay, vz = cz0 - az
      const crx = uy * vz - uz * vy
      const cry = uz * vx - ux * vz
      const crz = ux * vy - uy * vx
      const a = 0.5 * Math.hypot(crx, cry, crz)
      area += a
      cx += ((ax + bx + cx0) / 3) * a
      cy += ((ay + by + cy0) / 3) * a
      cz += ((az + bz + cz0) / 3) * a
      nx += crx * 0.5
      ny += cry * 0.5
      nz += crz * 0.5
    }
    return {
      area,
      cx: area > 1e-12 ? cx / area : 0,
      cy: area > 1e-12 ? cy / area : 0,
      cz: area > 1e-12 ? cz / area : 0,
      nx,
      ny,
      nz
    }
  }
}

export function solidAngleTriangle(
  positions: Float32Array,
  ia: number,
  ib: number,
  ic: number,
  p: THREE.Vector3
): number {
  const ax = positions[ia * 3] - p.x, ay = positions[ia * 3 + 1] - p.y, az = positions[ia * 3 + 2] - p.z
  const bx = positions[ib * 3] - p.x, by = positions[ib * 3 + 1] - p.y, bz = positions[ib * 3 + 2] - p.z
  const cx = positions[ic * 3] - p.x, cy = positions[ic * 3 + 1] - p.y, cz = positions[ic * 3 + 2] - p.z
  const la = Math.hypot(ax, ay, az)
  const lb = Math.hypot(bx, by, bz)
  const lc = Math.hypot(cx, cy, cz)
  if (la < 1e-12 || lb < 1e-12 || lc < 1e-12) return 0
  const det = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)
  const ab = ax * bx + ay * by + az * bz
  const bc = bx * cx + by * cy + bz * cz
  const ca = cx * ax + cy * ay + cz * az
  const den = la * lb * lc + ab * lc + bc * la + ca * lb
  return 2 * Math.atan2(det, den)
}
