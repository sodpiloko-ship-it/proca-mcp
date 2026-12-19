// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import {fromManifoldIndexed, getManifold, toManifold, unionIndexed} from '../../../core/src/geometry/manifold'
import {validateIntersections, type MeshData} from './geometry-validator'
import {analyzeTopology} from './orientacion-topologica'
import {remeshVolumetricUnion} from './remallado-volumetrico'

function validate(mesh: MeshData) {
  const topology = analyzeTopology(mesh)
  const geometry = validateIntersections(mesh, {maxPairs: 1})
  if (!mesh.indices.length || !topology.closed || topology.openEdges || topology.nonManifoldEdges
    || topology.nonManifoldVertices || topology.inconsistentEdges || topology.invalidFaces
    || topology.invalidVertices || topology.looseVertices || !geometry.valid
    || !geometry.complete || geometry.scope !== 'full') {
    throw Object.assign(new Error('El sólido de cueles no pasó la validación completa de geometría y topología.'), {topology, geometry})
  }
  return {topology, geometry}
}

/** Only new sprues enter reconstruction. Exact hub relief and perforations
 * stay outside both voxelization and simplification; dental meshes are not an
 * accepted part kind. Every accepted result has a complete geometry check. */
export async function buildSprueSolid(parts: {kind: string; mesh: MeshData}[]) {
  if (!parts.length || parts.some(p => !['hub', 'branch', 'trap'].includes(p.kind))) {
    throw new Error('El sólido de cueles sólo admite centro, ramas y peras.')
  }
  const started = performance.now(), timingsMs: Record<string, number> = {}
  const hubs = parts.filter(p => p.kind === 'hub').map(p => p.mesh)
  const sprues = parts.filter(p => p.kind !== 'hub').map(p => p.mesh)
  const inputFaces = parts.reduce((sum, p) => sum + p.mesh.indices.length / 3, 0)
  const source = {inputFaces, exactHubCount: hubs.length, hubsRemeshed: false, dentalStructureRemeshed: false}
  let exactFailure = ''
  let stage = performance.now()
  try {
    // A folded sweep cannot be repaired by an ordinary Boolean. Detect it
    // before allocating the whole exact union; stop at the first crossing.
    for (const sprue of sprues) {
      const report = validateIntersections(sprue, {maxPairs: 1})
      if (!report.valid || !report.complete) throw new Error('Una rama requiere reconstrucción de su superficie exterior.')
    }
    const joined = await unionIndexed(parts.map(p => p.mesh), false)
    const validation = validate(joined.mesh)
    timingsMs.exactUnionAndValidation = performance.now() - stage
    return {mesh: joined.mesh, metrics: {...source, outputFaces: joined.mesh.indices.length / 3,
      fallback: false, method: 'indexed-union', validation, timingsMs, elapsedMs: performance.now() - started}}
  } catch (error) {
    exactFailure = error instanceof Error ? error.message : String(error)
    timingsMs.exactUnionAndValidation = performance.now() - stage
  }
  if (!sprues.length) throw new Error(`El centro de cueles no es válido: ${exactFailure}`)
  // Invalid hubs must never be repaired by reconstructing their details.
  for (const hub of hubs) validate(hub)
  stage = performance.now()
  const rebuilt = await remeshVolumetricUnion(sprues, {voxelMm: .2, maxCells: 16_000_000, timeBudgetMs: 120_000})
  // remeshVolumetricUnion already enforces full geometry and topology checks.
  timingsMs.reconstructionAndValidation = performance.now() - stage
  let sprueMesh = rebuilt.mesh, simplified = false, simplificationFailure = ''
  stage = performance.now()
  const wasm = await getManifold()
  const original = toManifold(wasm, rebuilt.mesh)
  let reduced: ReturnType<typeof original.simplify> | null = null
  try {
    reduced = original.simplify(.025)
    if (String(reduced.status()) !== 'NoError' || reduced.isEmpty()) throw new Error('La simplificación produjo un sólido inválido.')
    const candidate = fromManifoldIndexed(reduced)
    validate(candidate)
    if (candidate.indices.length <= rebuilt.mesh.indices.length) {sprueMesh = candidate; simplified = true}
  } catch (error) {
    simplificationFailure = error instanceof Error ? error.message : String(error)
  } finally {
    reduced?.delete()
    original.delete()
  }
  timingsMs.simplificationAndValidation = performance.now() - stage
  stage = performance.now()
  const mesh = hubs.length ? (await unionIndexed([sprueMesh, ...hubs], false)).mesh : sprueMesh
  const validation = validate(mesh)
  timingsMs.exactHubUnionAndValidation = performance.now() - stage
  return {mesh, metrics: {...source, outputFaces: mesh.indices.length / 3, fallback: true,
    method: 'sprues-only-voxel-union', exactFailure, voxelMm: .2,
    reconstructedFaces: rebuilt.mesh.indices.length / 3, simplifiedFaces: sprueMesh.indices.length / 3,
    simplified, simplificationToleranceMm: .025, simplificationFailure,
    reconstruction: rebuilt.metrics.remesh, validation, timingsMs, elapsedMs: performance.now() - started}}
}
