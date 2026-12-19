// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { applyBlockoutComponents, type BlockoutComponentsResult, type BlockoutReferenceCertificate } from './bloqueo-componentes'
import type { BlockoutParams, MeshData } from './bloqueo'
import type { IntersectionReport } from './geometry-validator'

declare const remeshCertificateBrand: unique symbol
/** Process-local, one-use proof of the exact output of a completed Bloqueo. */
export type BlockoutRemeshCertificate = { readonly [remeshCertificateBrand]: true }
type Proof = {
  mesh: MeshData
  positions: Float32Array
  indices: Uint32Array
  positionBytes: Uint32Array
  indexBytes: Uint32Array
  validation: IntersectionReport
}
const proofs = new WeakMap<BlockoutRemeshCertificate, Proof>()

function copyReport(report: IntersectionReport): IntersectionReport {
  return { ...report, examples: report.examples.map(example => ({ ...example, faces: [...example.faces] as [number, number] })) }
}

function bytes(array: Float32Array | Uint32Array): Uint32Array {
  return new Uint32Array(array.buffer, array.byteOffset, array.byteLength / 4)
}

function sameBytes(array: Float32Array | Uint32Array, snapshot: Uint32Array): boolean {
  const current = bytes(array)
  if (current.length !== snapshot.length) return false
  for (let i = 0; i < current.length; i++) if (current[i] !== snapshot[i]) return false
  return true
}

/** Only this operation can issue a proof: persisted metadata or an arbitrary
 * caller-supplied report can never certify geometry. Snapshots are taken before
 * the freshly validated result is exposed to the caller. */
export async function applyBlockoutForRemesh(original: MeshData, parameters: BlockoutParams = {}, reference?: BlockoutReferenceCertificate): Promise<{
  block: BlockoutComponentsResult; certificate: BlockoutRemeshCertificate
}> {
  const block = await applyBlockoutComponents(original, parameters, reference)
  const validation = block.geometryValidation
  if (!validation.valid || !validation.complete || validation.scope !== 'full') {
    throw new Error('Bloqueo no dispone de una validación geométrica completa para remallar.')
  }
  const mesh = block.mesh, certificate = Object.freeze(Object.create(null)) as BlockoutRemeshCertificate
  proofs.set(certificate, {
    mesh, positions: mesh.positions, indices: mesh.indices,
    positionBytes: bytes(mesh.positions).slice(), indexBytes: bytes(mesh.indices).slice(), validation: copyReport(validation),
  })
  return { block, certificate }
}

/** A stale or forged token falls back to normal FULL validation. It is consumed
 * even on failure; identity and every bit, including signed zero, must match. */
export function consumeBlockoutRemeshCertificate(mesh: MeshData, certificate: unknown): IntersectionReport | null {
  if (!certificate || typeof certificate !== 'object') return null
  const token = certificate as BlockoutRemeshCertificate, proof = proofs.get(token)
  proofs.delete(token)
  if (!proof || proof.mesh !== mesh || proof.positions !== mesh.positions || proof.indices !== mesh.indices ||
      !(mesh.positions instanceof Float32Array) || !(mesh.indices instanceof Uint32Array) ||
      !sameBytes(mesh.positions, proof.positionBytes) || !sameBytes(mesh.indices, proof.indexBytes)) return null
  return copyReport(proof.validation)
}

export function disposeBlockoutRemeshCertificate(certificate: unknown): void {
  if (certificate && typeof certificate === 'object') proofs.delete(certificate as BlockoutRemeshCertificate)
}
