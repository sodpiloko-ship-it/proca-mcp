// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/**
 * Union nativa de piezas: Manifold, y si quedan cuerpos a menos de
 * CONTACT_FUSION_GAP_MM se funden con un cilindro de contacto.
 * Por encima de ese limite NO se inventa un puente (nada de pegar a 3 mm) y NO es un error:
 * igual que el motor Blender original, `union` conserva las partes separadas (cada una cerrada)
 * y las reporta en `separation`; la exigencia de una sola pieza es de `detail` (Remallar), salvo
 * que este activa «Separadas».
 */
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { unionMeshes } from '../../../core/src/geometry/manifold'

export type MeshData = { positions: Float32Array; indices: Uint32Array }
export type PartMesh = { id: string; type?: string; mesh: MeshData }
export type ContactFusion = { from: string; to: string; distanceMm: number; limitMm: number; fromIds?: string[]; toIds?: string[] }
export type SeparatedShell = { partIds: string[]; labels: string[] }
export type SeparationInfo = { shellCount: number; shells: SeparatedShell[]; minGapMm: number }
export type UnionPartsResult = {
  mesh: MeshData
  contactFusions: ContactFusion[]
  /** Islas conexas de la entrada (suma por pieza), como `inputShells` del motor Blender. */
  inputShells: number
  /** Cascaras del resultado. */
  shellCount: number
  /** null si todo quedo en una sola pieza. */
  separation: SeparationInfo | null
  /** id de pieza -> «gancho 1», «pieza 2»... para mensajes sin UUID. */
  partLabels: Record<string, string>
}

/** Decision CORE: no fundir piezas separadas por mas de 0.30 mm. */
export const CONTACT_FUSION_GAP_MM = 0.30

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

function signedVolume(mesh: MeshData): number {
  const p = mesh.positions
  const idx = mesh.indices
  let volume = 0
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3
    volume += (
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])
    ) / 6
  }
  return volume
}

function flipMesh(mesh: MeshData): MeshData {
  const indices = new Uint32Array(mesh.indices)
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const b = indices[i + 1]
    indices[i + 1] = indices[i + 2]
    indices[i + 2] = b
  }
  return { positions: mesh.positions, indices }
}

export function outwardMesh(mesh: MeshData): MeshData {
  return signedVolume(mesh) < 0 ? flipMesh(mesh) : mesh
}

function weldMesh(mesh: MeshData): MeshData {
  const remap = new Uint32Array(mesh.positions.length / 3)
  const seen = new Map<string, number>()
  const positions: number[] = []
  for (let v = 0; v < mesh.positions.length / 3; v++) {
    const key = `${Math.round(mesh.positions[v * 3] * 1e5)}:${Math.round(mesh.positions[v * 3 + 1] * 1e5)}:${Math.round(mesh.positions[v * 3 + 2] * 1e5)}`
    let id = seen.get(key)
    if (id === undefined) {
      id = positions.length / 3
      seen.set(key, id)
      const base = v * 3
      positions.push(mesh.positions[base], mesh.positions[base + 1], mesh.positions[base + 2])
    }
    remap[v] = id
  }
  const indices: number[] = []
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const a = remap[mesh.indices[i]], b = remap[mesh.indices[i + 1]], c = remap[mesh.indices[i + 2]]
    if (a === b || b === c || c === a) continue
    indices.push(a, b, c)
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) }
}

function connectedComponents(indices: Uint32Array, vertexCount: number): number {
  const parent = new Uint32Array(vertexCount)
  for (let i = 0; i < vertexCount; i++) parent[i] = i
  const find = (x: number): number => {
    let r = x
    while (parent[r] !== r) r = parent[r]
    while (parent[x] !== x) {
      const n = parent[x]
      parent[x] = r
      x = n
    }
    return r
  }
  const used = new Uint8Array(vertexCount)
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2]
    if (a >= vertexCount || b >= vertexCount || c >= vertexCount) continue
    used[a] = 1; used[b] = 1; used[c] = 1
    parent[find(b)] = find(a)
    parent[find(c)] = find(a)
  }
  const roots = new Set<number>()
  for (let i = 0; i < vertexCount; i++) if (used[i]) roots.add(find(i))
  return roots.size
}

export function meshTopology(mesh: MeshData): {
  closed: boolean
  boundaryEdges: number
  nonManifoldEdges: number
  connectedComponents: number
  volume: number
} {
  const vertexCount = mesh.positions.length / 3
  const edgeCounts = new Map<string, number>()
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const a = mesh.indices[i], b = mesh.indices[i + 1], c = mesh.indices[i + 2]
    for (const [u, v] of [[a, b], [b, c], [c, a]] as [number, number][]) {
      if (u === v) continue
      const key = edgeKey(u, v)
      edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1)
    }
  }
  let boundaryEdges = 0
  let nonManifoldEdges = 0
  for (const count of edgeCounts.values()) {
    if (count === 1) boundaryEdges++
    else if (count > 2) nonManifoldEdges++
  }
  return {
    closed: boundaryEdges === 0 && nonManifoldEdges === 0,
    boundaryEdges,
    nonManifoldEdges,
    connectedComponents: connectedComponents(mesh.indices, vertexCount),
    volume: Math.abs(signedVolume(mesh)),
  }
}

function meshFromGeometry(geometry: THREE.BufferGeometry): MeshData {
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute
  const idx = geometry.getIndex()
  const positions = new Float32Array(pos.array as ArrayLike<number>)
  const indices = idx ? Uint32Array.from(idx.array as ArrayLike<number>) : (() => {
    const n = pos.count
    const out = new Uint32Array(n)
    for (let i = 0; i < n; i++) out[i] = i
    return out
  })()
  return { positions, indices }
}

const TYPE_NAMES: Record<string, string> = {
  gancho: 'gancho',
  descanso: 'descanso',
  conector: 'conector',
  barra: 'barra',
  placa: 'placa',
  curva: 'curva',
  pontico: 'pontico',
  aditamento: 'aditamento',
  torus: 'retencion',
  retencion: 'retencion',
  retencion_inferior: 'retencion inferior',
  retencion_superior: 'retencion superior',
}

/** «gancho 1», «barra 2»; sin tipo conocido, «pieza N» (N = orden de la pieza). */
export function labelParts(parts: PartMesh[]): Record<string, string> {
  const labels: Record<string, string> = {}
  const perType = new Map<string, number>()
  parts.forEach((part, index) => {
    const name = TYPE_NAMES[String(part.type ?? '')]
    if (!name) {
      labels[part.id] = `pieza ${index + 1}`
      return
    }
    const n = (perType.get(name) ?? 0) + 1
    perType.set(name, n)
    labels[part.id] = `${name} ${n}`
  })
  return labels
}

function aabb(mesh: MeshData): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  const p = mesh.positions
  for (let i = 0; i + 2 < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = p[i + k]
      if (v < min[k]) min[k] = v
      if (v > max[k]) max[k] = v
    }
  }
  return { min, max }
}

/** Distancia minima entre cajas alineadas (0 si se solapan). */
function aabbGap(a: { min: number[]; max: number[] }, b: { min: number[]; max: number[] }): number {
  let d2 = 0
  for (let k = 0; k < 3; k++) {
    const gap = Math.max(0, a.min[k] - b.max[k], b.min[k] - a.max[k])
    d2 += gap * gap
  }
  return Math.sqrt(d2)
}

function closestVertexPair(a: MeshData, b: MeshData, maxDistance: number): { pa: THREE.Vector3; pb: THREE.Vector3; distance: number } | null {
  // Si las cajas ya estan mas lejos que el limite no hay par posible (evita el O(n*m) con piezas lejanas).
  if (Number.isFinite(maxDistance) && maxDistance < 1e8 && aabbGap(aabb(a), aabb(b)) > maxDistance) return null
  let best = maxDistance * maxDistance
  let pa = -1
  let pb = -1
  for (let i = 0; i + 2 < a.positions.length; i += 3) {
    const ax = a.positions[i], ay = a.positions[i + 1], az = a.positions[i + 2]
    for (let j = 0; j + 2 < b.positions.length; j += 3) {
      const dx = ax - b.positions[j]
      const dy = ay - b.positions[j + 1]
      const dz = az - b.positions[j + 2]
      const d2 = dx * dx + dy * dy + dz * dz
      if (d2 < best) {
        best = d2
        pa = i
        pb = j
      }
    }
  }
  if (pa < 0 || pb < 0) return null
  return {
    pa: new THREE.Vector3(a.positions[pa], a.positions[pa + 1], a.positions[pa + 2]),
    pb: new THREE.Vector3(b.positions[pb], b.positions[pb + 1], b.positions[pb + 2]),
    distance: Math.sqrt(best),
  }
}

export function contactBridge(a: MeshData, b: MeshData, maxGapMm = CONTACT_FUSION_GAP_MM): { mesh: MeshData; distanceMm: number } | null {
  const pair = closestVertexPair(a, b, maxGapMm)
  if (!pair) return null
  let axis = new THREE.Vector3().subVectors(pair.pb, pair.pa)
  if (axis.length() < 1e-6) axis.set(1, 0, 0)
  else axis.normalize()
  const overlap = Math.max(0.08, maxGapMm + 0.04)
  const start = pair.pa.clone().addScaledVector(axis, -overlap)
  const end = pair.pb.clone().addScaledVector(axis, overlap)
  const length = start.distanceTo(end)
  if (length < 1e-6) return null
  const radius = Math.max(0.6, maxGapMm)
  const geometry = new THREE.CylinderGeometry(radius, radius, length, 16, 1, false)
  const mid = start.clone().add(end).multiplyScalar(0.5)
  geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis))
  geometry.translate(mid.x, mid.y, mid.z)
  try {
    return { mesh: outwardMesh(weldMesh(meshFromGeometry(geometry))), distanceMm: pair.distance }
  } finally {
    geometry.dispose()
  }
}

function cheapComponents(mesh: MeshData): number {
  return connectedComponents(mesh.indices, mesh.positions.length / 3)
}

async function unionPairwise(parts: PartMesh[], contactFusions: ContactFusion[]): Promise<MeshData> {
  if (!parts.length) throw new Error('unionMeshes: se requiere al menos 1 pieza')
  let current = parts[0].mesh
  const currentIds = [parts[0].id]
  let currentShells = cheapComponents(current)
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i]
    const partShells = cheapComponents(part.mesh)
    const fromIds = [...currentIds]
    const fromLabel = fromIds.join('+')
    /** Une `a` y `b` con un puente de contacto; null si no hay vertices a <= 0.30 mm. */
    const fuseWithBridge = async (a: MeshData, b: MeshData): Promise<MeshData | null> => {
      const bridge = contactBridge(a, b)
      if (!bridge) return null
      contactFusions.push({ from: fromLabel, to: part.id, distanceMm: bridge.distanceMm, limitMm: CONTACT_FUSION_GAP_MM, fromIds, toIds: [part.id] })
      const bridged = outwardMesh(await unionMeshes([a, bridge.mesh]))
      return outwardMesh(await unionMeshes([bridged, b]))
    }
    try {
      const exact = outwardMesh(await unionMeshes([current, part.mesh]))
      const exactMeta = meshTopology(exact)
      // «Disjunta» = Manifold no fundio nada: quedan todas las cascaras de las dos entradas.
      const disjoint = exactMeta.connectedComponents >= currentShells + partShells
      if (exactMeta.nonManifoldEdges === 0 && !disjoint) {
        current = exact
      } else if (exactMeta.nonManifoldEdges === 0) {
        // Separadas: se pegan solo si estan a <= 0.30 mm; si no, quedan como cascaras aparte.
        current = (await fuseWithBridge(current, part.mesh)) ?? exact
      } else {
        const bridged = await fuseWithBridge(current, part.mesh)
        if (!bridged) throw new Error(NON_MANIFOLD_UNION_ERROR)
        current = bridged
      }
    } catch (err) {
      if (err instanceof Error && err.message === NON_MANIFOLD_UNION_ERROR) throw err
      const healedCurrent = outwardMesh(await unionMeshes([current]))
      const healedPart = outwardMesh(await unionMeshes([part.mesh]))
      const bridged = await fuseWithBridge(healedCurrent, healedPart)
      // Sin puente posible: las dos mitades sanadas se conservan como cascaras separadas.
      current = bridged ?? outwardMesh(mergeMeshData([healedCurrent, healedPart]))
    }
    currentShells = cheapComponents(current)
    currentIds.push(part.id)
  }
  return current
}

const NON_MANIFOLD_UNION_ERROR = 'La union de las piezas dejo aristas compartidas por mas de dos caras. Separa o solapa mejor las piezas.'

function mergeMeshData(list: MeshData[]): MeshData {
  let verts = 0
  let idx = 0
  for (const m of list) {
    verts += m.positions.length
    idx += m.indices.length
  }
  const positions = new Float32Array(verts)
  const indices = new Uint32Array(idx)
  let vOff = 0
  let iOff = 0
  for (const m of list) {
    positions.set(m.positions, vOff * 3)
    for (let i = 0; i < m.indices.length; i++) indices[iOff + i] = m.indices[i] + vOff
    vOff += m.positions.length / 3
    iOff += m.indices.length
  }
  return { positions, indices }
}

function splitShells(mesh: MeshData): MeshData[] {
  const vertexCount = mesh.positions.length / 3
  const parent = new Uint32Array(vertexCount)
  for (let i = 0; i < vertexCount; i++) parent[i] = i
  const find = (x: number): number => {
    let r = x
    while (parent[r] !== r) r = parent[r]
    while (parent[x] !== x) {
      const n = parent[x]
      parent[x] = r
      x = n
    }
    return r
  }
  const idx = mesh.indices
  for (let i = 0; i + 2 < idx.length; i += 3) {
    parent[find(idx[i + 1])] = find(idx[i])
    parent[find(idx[i + 2])] = find(idx[i])
  }
  const groups = new Map<number, number[]>()
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const r = find(idx[i])
    let list = groups.get(r)
    if (!list) groups.set(r, (list = []))
    list.push(idx[i], idx[i + 1], idx[i + 2])
  }
  const shells: MeshData[] = []
  for (const tris of groups.values()) {
    const remap = new Map<number, number>()
    const positions: number[] = []
    const indices: number[] = []
    for (const v of tris) {
      let id = remap.get(v)
      if (id === undefined) {
        id = positions.length / 3
        remap.set(v, id)
        const b = v * 3
        positions.push(mesh.positions[b], mesh.positions[b + 1], mesh.positions[b + 2])
      }
      indices.push(id)
    }
    shells.push({ positions: new Float32Array(positions), indices: new Uint32Array(indices) })
  }
  return shells
}

/** Parte -> cascara: la cascara que contiene (o queda mas cerca de) los vertices de la pieza. */
function assignPartsToShells(parts: PartMesh[], shells: MeshData[]): string[][] {
  const groups: string[][] = shells.map(() => [])
  if (!shells.length) return groups
  for (const part of parts) {
    const p = part.mesh.positions
    const count = p.length / 3
    if (!count) continue
    const step = Math.max(1, Math.floor(count / 48))
    let bestShell = 0
    let bestD2 = Infinity
    for (let s = 0; s < shells.length && bestD2 > 0; s++) {
      const q = shells[s].positions
      for (let v = 0; v < count && bestD2 > 0; v += step) {
        const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2]
        for (let j = 0; j + 2 < q.length; j += 3) {
          const dx = x - q[j], dy = y - q[j + 1], dz = z - q[j + 2]
          const d2 = dx * dx + dy * dy + dz * dz
          if (d2 < bestD2) {
            bestD2 = d2
            bestShell = s
            if (d2 === 0) break
          }
        }
      }
    }
    groups[bestShell].push(part.id)
  }
  return groups
}

/** Distancia entre dos cascaras: de los vertices de la menor a la superficie de la mayor (BVH). */
function shellGapMm(a: MeshData, b: MeshData): number {
  const [small, large] = a.positions.length <= b.positions.length ? [a, b] : [b, a]
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(large.positions, 3))
  geometry.setIndex(new THREE.BufferAttribute(large.indices, 1))
  const bvh = new MeshBVH(geometry)
  try {
    const count = small.positions.length / 3
    const step = Math.max(1, Math.floor(count / 20000))
    const point = new THREE.Vector3()
    let best = Infinity
    for (let v = 0; v < count; v += step) {
      point.set(small.positions[v * 3], small.positions[v * 3 + 1], small.positions[v * 3 + 2])
      const hit = bvh.closestPointToPoint(point)
      if (hit && hit.distance < best) best = hit.distance
    }
    return best
  } finally {
    geometry.dispose()
  }
}

async function glueNearbyShells(
  mesh: MeshData,
  parts: PartMesh[],
  contactFusions: ContactFusion[],
  maxGapMm = CONTACT_FUSION_GAP_MM,
): Promise<MeshData[]> {
  let shells = splitShells(mesh).map((shell) => outwardMesh(shell))
  let guard = 0
  while (shells.length > 1 && guard++ < 64) {
    let bestI = -1, bestJ = -1, bestBridge: { mesh: MeshData; distanceMm: number } | null = null
    for (let i = 0; i < shells.length; i++) {
      for (let j = i + 1; j < shells.length; j++) {
        const bridge = contactBridge(shells[i], shells[j], maxGapMm)
        if (!bridge) continue
        if (!bestBridge || bridge.distanceMm < bestBridge.distanceMm) {
          bestBridge = bridge
          bestI = i
          bestJ = j
        }
      }
    }
    if (!bestBridge || bestI < 0) break
    const groups = assignPartsToShells(parts, [shells[bestI], shells[bestJ]])
    contactFusions.push({
      from: groups[0].join('+') || `shell-${bestI}`,
      to: groups[1].join('+') || `shell-${bestJ}`,
      distanceMm: bestBridge.distanceMm,
      limitMm: maxGapMm,
      fromIds: groups[0],
      toIds: groups[1],
    })
    const fused = outwardMesh(await unionMeshes([shells[bestI], bestBridge.mesh, shells[bestJ]]))
    const next = shells.filter((_, k) => k !== bestI && k !== bestJ)
    next.push(fused)
    shells = next
  }
  return shells
}

/**
 * Mensaje unico (sin UUID) para el aviso de `union` cuando quedan N > 1 partes separadas.
 * Ej.: «La estructura quedó en 2 partes separadas (gancho 1 · gancho 2, a 36.9 mm). Se conservan
 * para los siguientes pasos.»
 */
export function separationWarning(info: SeparationInfo): string {
  const shellText = (shell: SeparatedShell): string => {
    const labels = [...new Set(shell.labels)]
    return labels.length > 3 ? `${labels.slice(0, 2).join(' + ')} + ${labels.length - 2} más` : labels.join(' + ')
  }
  const names = info.shells.map(shellText).join(' · ')
  const gap = info.shellCount === 2 ? `a ${info.minGapMm.toFixed(1)} mm` : `separación mínima ${info.minGapMm.toFixed(1)} mm`
  return `La estructura quedó en ${info.shellCount} partes separadas (${names}, ${gap}). Se conservan para los siguientes pasos.`
}

function describeSeparation(parts: PartMesh[], shells: MeshData[], partLabels: Record<string, string>): SeparationInfo {
  const order = new Map(parts.map((part, index) => [part.id, index] as const))
  const groups = assignPartsToShells(parts, shells)
    .map((ids) => ids.slice().sort((x, y) => (order.get(x) ?? 0) - (order.get(y) ?? 0)))
    .sort((x, y) => (x.length ? order.get(x[0]) ?? 0 : Infinity) - (y.length ? order.get(y[0]) ?? 0 : Infinity))
  let minGap = Infinity
  for (let i = 0; i < shells.length; i++) {
    for (let j = i + 1; j < shells.length; j++) minGap = Math.min(minGap, shellGapMm(shells[i], shells[j]))
  }
  return {
    shellCount: shells.length,
    shells: groups.map((ids) => ({ partIds: ids, labels: ids.length ? ids.map((id) => partLabels[id] ?? 'pieza') : ['otra parte'] })),
    minGapMm: minGap,
  }
}

export async function unionComponentParts(parts: PartMesh[]): Promise<UnionPartsResult> {
  if (!parts.length) throw new Error('unionMeshes: se requiere al menos 1 pieza')
  const contactFusions: ContactFusion[] = []
  const partLabels = labelParts(parts)
  const inputShells = parts.reduce((sum, part) => sum + cheapComponents(part.mesh), 0)
  if (parts.length === 1) {
    const only = outwardMesh(parts[0].mesh)
    const count = cheapComponents(only)
    const base = { mesh: only, contactFusions, inputShells, shellCount: count, partLabels }
    if (count <= 1) return { ...base, separation: null }
    const shells = splitShells(only).map((shell) => outwardMesh(shell))
    return { ...base, separation: describeSeparation(parts, shells, partLabels) }
  }
  const pairwise = await unionPairwise(parts, contactFusions)
  const shells = await glueNearbyShells(pairwise, parts, contactFusions, CONTACT_FUSION_GAP_MM)
  if (shells.length === 0) throw new Error('La union de las piezas no produjo ningun volumen.')
  if (shells.length === 1) return { mesh: shells[0], contactFusions, inputShells, shellCount: 1, separation: null, partLabels }
  return {
    mesh: mergeMeshData(shells),
    contactFusions,
    inputShells,
    shellCount: shells.length,
    separation: describeSeparation(parts, shells, partLabels),
    partLabels,
  }
}
