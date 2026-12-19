// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import { curvatureFeatureLocks } from './curvature'

export interface TaubinDenoiseOptions {
  enabled?: boolean
  lambda?: number
  mu?: number
  iterations?: number
  lockHighCurvature?: boolean
  preserveVolume?: boolean
  maxTriangles?: number
  featureLocks?: Uint8Array | null
}

export interface TaubinDenoiseConfig {
  enabled: boolean
  lambda: number
  mu: number
  iterations: number
  lockHighCurvature: boolean
  preserveVolume: boolean
  maxTriangles: number
}

export interface TaubinDenoiseStats {
  ran: boolean
  vertices: number
  triangles: number
  lambda: number
  mu: number
  iterations: number
  locked: number
  preserveVolume: boolean
  skippedReason?: string
}

export const MAX_TAUBIN_TRIS = 2_000_000

const DEFAULTS: TaubinDenoiseConfig = {
  enabled: false,
  lambda: 0.62,
  mu: -0.64,
  iterations: 3,
  lockHighCurvature: true,
  preserveVolume: true,
  maxTriangles: MAX_TAUBIN_TRIS
}
let current = { ...DEFAULTS }

export function getDenoiseOptions(): TaubinDenoiseConfig {
  return { ...current }
}

export function setDenoiseOptions(next: TaubinDenoiseOptions): TaubinDenoiseConfig {
  current = {
    enabled: next.enabled ?? current.enabled,
    lambda: next.lambda ?? current.lambda,
    mu: next.mu ?? current.mu,
    iterations: next.iterations ?? current.iterations,
    lockHighCurvature: next.lockHighCurvature ?? current.lockHighCurvature,
    preserveVolume: next.preserveVolume ?? current.preserveVolume,
    maxTriangles: next.maxTriangles ?? current.maxTriangles
  }
  return getDenoiseOptions()
}

export function taubinSmooth3D(geo: THREE.BufferGeometry, opts: TaubinDenoiseOptions = current): TaubinDenoiseStats {
  const cfg = { ...current, ...opts }
  const pos = geo.getAttribute('position') as THREE.BufferAttribute | undefined
  const index = geo.getIndex()
  const V = pos?.count ?? 0
  const triangles = index ? index.count / 3 : 0
  const iterations = Math.max(0, Math.round(cfg.iterations))
  const baseStats = {
    vertices: V,
    triangles,
    lambda: cfg.lambda,
    mu: cfg.mu,
    iterations,
    locked: 0,
    preserveVolume: cfg.preserveVolume
  }
  if (!cfg.enabled || !pos || !index || V === 0 || iterations === 0) {
    return { ran: false, ...baseStats }
  }
  if (triangles > Math.max(0, cfg.maxTriangles)) {
    pushRefineTrace(geo, 'taubin3d-skip', {
      reason: 'max-tris',
      triangles,
      maxTriangles: cfg.maxTriangles
    })
    return { ran: false, ...baseStats, skippedReason: 'max-tris' }
  }
  const volumeBefore = Math.abs(signedVolume(geo))
  const centroid = new THREE.Vector3()
  for (let i = 0; i < V; i++) {
    centroid.x += pos.getX(i)
    centroid.y += pos.getY(i)
    centroid.z += pos.getZ(i)
  }
  centroid.multiplyScalar(1 / V)

  const idx = index.array as ArrayLike<number>
  const adj: number[][] = Array.from({ length: V }, () => [])
  const seen = new Set<string>()
  const add = (a: number, b: number): void => {
    if (a === b) return
    const key = a < b ? `${a}_${b}` : `${b}_${a}`
    if (seen.has(key)) return
    seen.add(key)
    adj[a].push(b)
    adj[b].push(a)
  }
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2]
    add(a, b); add(b, c); add(c, a)
  }

  let locks = opts.featureLocks ?? null
  if (!locks && cfg.lockHighCurvature) {
    if (!geo.getAttribute('normal')) geo.computeVertexNormals()
    const normalAttr = geo.getAttribute('normal') as THREE.BufferAttribute | undefined
    if (normalAttr) locks = curvatureFeatureLocks(pos.array as Float32Array, normalAttr.array as Float32Array, avgEdgeLength(geo))
  }
  let locked = 0
  if (locks) {
    for (let i = 0; i < Math.min(locks.length, V); i++) if (locks[i] === 1) locked++
  }

  let cur = new Float32Array(pos.array as Float32Array)
  let next = new Float32Array(cur.length)
  const step = (factor: number): void => {
    next.set(cur)
    for (let v = 0; v < V; v++) {
      if (locks?.[v] === 1) continue
      const n = adj[v].length
      if (n === 0) continue
      let x = 0, y = 0, z = 0
      for (const q of adj[v]) {
        x += cur[q * 3]
        y += cur[q * 3 + 1]
        z += cur[q * 3 + 2]
      }
      next[v * 3] = cur[v * 3] + factor * (x / n - cur[v * 3])
      next[v * 3 + 1] = cur[v * 3 + 1] + factor * (y / n - cur[v * 3 + 1])
      next[v * 3 + 2] = cur[v * 3 + 2] + factor * (z / n - cur[v * 3 + 2])
    }
    const tmp = cur
    cur = next
    next = tmp
  }
  for (let i = 0; i < iterations; i++) {
    step(cfg.lambda)
    step(cfg.mu)
  }

  ;(pos.array as Float32Array).set(cur)
  const volumeAfter = Math.abs(signedVolume(geo))
  if (cfg.preserveVolume && volumeBefore > 1e-9 && volumeAfter > 1e-9) {
    const s = Math.cbrt(volumeBefore / volumeAfter)
    const arr = pos.array as Float32Array
    for (let i = 0; i < arr.length; i += 3) {
      arr[i] = centroid.x + (arr[i] - centroid.x) * s
      arr[i + 1] = centroid.y + (arr[i + 1] - centroid.y) * s
      arr[i + 2] = centroid.z + (arr[i + 2] - centroid.z) * s
    }
  }
  pos.needsUpdate = true
  geo.computeVertexNormals()
  geo.computeBoundingBox()
  geo.computeBoundingSphere()
  pushRefineTrace(geo, 'taubin3d', {
    lambda: cfg.lambda,
    mu: cfg.mu,
    iterations,
    locked,
    preserveVolume: cfg.preserveVolume
  })
  return { ran: true, ...baseStats, locked }
}

export function pushRefineTrace(geo: THREE.BufferGeometry, stage: string, data: Record<string, unknown> = {}): void {
  const trace = Array.isArray(geo.userData.refineTrace) ? geo.userData.refineTrace : []
  trace.push({ stage, ...data })
  geo.userData.refineTrace = trace
}

function signedVolume(geo: THREE.BufferGeometry): number {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  const idx = geo.getIndex()
  if (!idx) return 0
  let volume = 0
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  for (let i = 0; i < idx.count; i += 3) {
    a.fromBufferAttribute(pos, idx.getX(i))
    b.fromBufferAttribute(pos, idx.getX(i + 1))
    c.fromBufferAttribute(pos, idx.getX(i + 2))
    volume += a.dot(b.clone().cross(c)) / 6
  }
  return volume
}

function avgEdgeLength(geo: THREE.BufferGeometry): number {
  const index = geo.getIndex()
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  if (!index) return 0
  const idx = index.array as ArrayLike<number>
  const tris = idx.length / 3
  const step = Math.max(1, Math.floor(tris / 5000)) * 3
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  let sum = 0
  let n = 0
  for (let i = 0; i < idx.length; i += step) {
    a.fromBufferAttribute(pos, idx[i])
    b.fromBufferAttribute(pos, idx[i + 1])
    c.fromBufferAttribute(pos, idx[i + 2])
    sum += a.distanceTo(b) + b.distanceTo(c) + c.distanceTo(a)
    n += 3
  }
  return n ? sum / n : 0
}
