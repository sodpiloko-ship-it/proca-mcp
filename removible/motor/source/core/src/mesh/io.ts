// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js'
import { PLYExporter } from 'three/examples/jsm/exporters/PLYExporter.js'
import { OBJExporter } from 'three/examples/jsm/exporters/OBJExporter.js'
import { mergeVertices, mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { pushRefineTrace } from './ops/taubin'
import { decodeHps } from './dcm/hps'

const td = new TextDecoder()

export interface RawScanSnapshot {
  positions: Float32Array
  indices: Uint32Array
}

const IDENTITY = new THREE.Matrix4()
function isIdentity(m: THREE.Matrix4): boolean {
  return m.equals(IDENTITY)
}

/**
 * Parsea un buffer de archivo a una BufferGeometry indexada y soldada.
 * Lanza si el formato no es reconocido o el archivo no contiene geometría.
 */
export function parseMesh(ext: string, data: ArrayBuffer, { geometryOnly = false } = {}): THREE.BufferGeometry {
  let geo: THREE.BufferGeometry
  switch (ext) {
    case 'stl': {
      const bytes = new Uint8Array(data)
      const binaryLength = data.byteLength >= 84 ? 84 + new DataView(data).getUint32(80, true) * 50 : -1
      if (binaryLength !== data.byteLength) {
        const text = td.decode(bytes)
        if (!/^\s*solid\b/i.test(text) || !/endsolid\b/i.test(text) ||
            (text.match(/\bfacet\s+normal\b/gi)?.length ?? 0) !== (text.match(/\bendfacet\b/gi)?.length ?? 0)) {
          throw new Error('STL truncado o conteo de triangulos inconsistente.')
        }
      }
      geo = new STLLoader().parse(data)
      break
    }
    case 'ply':
      geo = new PLYLoader().parse(data)
      break
    case 'obj': {
      const group = new OBJLoader().parse(td.decode(data))
      const geos: THREE.BufferGeometry[] = []
      group.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) geos.push(((o as THREE.Mesh).geometry as THREE.BufferGeometry).clone())
      })
      if (geos.length === 0) throw new Error('El OBJ no contiene una malla.')
      if (geos.length === 1) {
        geo = geos[0]
      } else {
        // Varios objetos: fusiona solo posiciones (atributos dispares rompen el merge).
        for (const g of geos) {
          g.deleteAttribute('uv')
          g.deleteAttribute('normal')
          g.deleteAttribute('color')
        }
        const merged = mergeGeometries(geos, false)
        if (!merged) throw new Error('No se pudieron combinar todas las piezas del OBJ.')
        geo = merged
      }
      break
    }
    case 'dcm': {
      // 3Shape .dcm (HPS). Solo texto plano (CA/CC): decodeHps es KEYLESS. Un archivo cifrado (CE)
      // se detecta y se rechaza con un mensaje claro (HpsEncryptedError) en lugar de devolver una
      // malla basura; el llamador debe mostrar el mensaje y pedir un STL/PLY exportado del escáner.
      const hps = decodeHps(data)
      geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.BufferAttribute(hps.positions, 3))
      geo.setIndex(new THREE.BufferAttribute(hps.indices, 1))
      if (hps.colors) geo.setAttribute('color', new THREE.BufferAttribute(hps.colors, 3))
      break
    }
    default:
      throw new Error(`Formato no soportado: .${ext}`)
  }

  // Normaliza: solda vértices duplicados y crea índice para que las
  // operaciones de topología (huecos, bordes, normales) funcionen.
  const positions = geo.getAttribute('position')
  if (!positions || !positions.count) throw new Error('El archivo no contiene triangulos.')
  for (const value of positions.array) if (!Number.isFinite(value)) throw new Error('El archivo contiene coordenadas no finitas.')
  const originalIndex = geo.getIndex()
  if ((originalIndex?.count ?? positions.count) % 3) throw new Error('El archivo contiene triangulos incompletos.')
  if (originalIndex) for (const index of originalIndex.array) if (!Number.isInteger(index) || index < 0 || index >= positions.count) throw new Error('El archivo contiene indices invalidos.')
  // Existing import contract: 1e-5 mm quantized welding, including sub-0.01 micrometre details.
  geo.deleteAttribute('uv')
  geo.deleteAttribute('normal')
  geo = mergeVertices(geo, 1e-5)

  // Descarta caras degeneradas (2+ índices iguales tras soldar): rompen la
  // detección de bordes y ensucian las operaciones de topología.
  const idx0 = geo.getIndex()
  if (idx0) {
    const arr = idx0.array
    const kept: number[] = []
    for (let i = 0; i < arr.length; i += 3) {
      const a = arr[i], b = arr[i + 1], c = arr[i + 2]
      if (a === b || b === c || c === a) continue
      kept.push(a, b, c)
    }
    if (kept.length !== arr.length) geo.setIndex(new THREE.Uint32BufferAttribute(kept, 1))
  }

  if (!geo.getIndex()?.count) throw new Error('El archivo no contiene triangulos validos tras soldar.')
  // The native worker consumes only the indexed coordinates and keeps its own source snapshot.
  if (geometryOnly) return geo
  geo.computeVertexNormals()
  preserveRawScan(geo)
  pushRefineTrace(geo, 'post-import', {
    denoiseDefault: false,
    rawPreserved: true
  })
  geo.computeBoundingBox()
  geo.computeBoundingSphere()
  return geo
}

export function preserveRawScan(geo: THREE.BufferGeometry): RawScanSnapshot | null {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute | undefined
  if (!pos) return null
  const idx = geo.getIndex()
  const snapshot: RawScanSnapshot = Object.freeze({
    positions: new Float32Array(pos.array as Float32Array),
    indices: idx
      ? Uint32Array.from(idx.array as ArrayLike<number>)
      : Uint32Array.from({ length: pos.count }, (_, i) => i)
  })
  geo.userData.rawScan = snapshot
  pushRefineTrace(geo, 'raw-scan-preserved', {
    vertices: snapshot.positions.length / 3,
    triangles: snapshot.indices.length / 3
  })
  return snapshot
}

export function rawScanSnapshot(geo: THREE.BufferGeometry): RawScanSnapshot | null {
  const raw = geo.userData.rawScan as RawScanSnapshot | undefined
  if (!raw?.positions || !raw?.indices) return null
  return {
    positions: new Float32Array(raw.positions),
    indices: new Uint32Array(raw.indices)
  }
}

export function copyPersistentGeometryUserData(source: THREE.BufferGeometry, target: THREE.BufferGeometry): void {
  const ownUserData = target.userData
  target.userData = { ...source.userData, ...ownUserData }
  const raw = rawScanSnapshot(source)
  if (raw) target.userData.rawScan = Object.freeze(raw)
}

export function restoreRawScan(geo: THREE.BufferGeometry): boolean {
  const raw = rawScanSnapshot(geo)
  if (!raw) return false
  geo.dispose()
  geo.setAttribute('position', new THREE.BufferAttribute(raw.positions, 3))
  geo.setIndex(new THREE.BufferAttribute(raw.indices, 1))
  geo.deleteAttribute('normal')
  geo.computeVertexNormals()
  geo.computeBoundingBox()
  geo.computeBoundingSphere()
  pushRefineTrace(geo, 'raw-scan-restored', {
    vertices: raw.positions.length / 3,
    triangles: raw.indices.length / 3
  })
  preserveRawScan(geo)
  return true
}

export type ExportFormat = 'stl' | 'ply' | 'obj'

/**
 * Serializa una geometría al formato dado. STL/PLY en binario, OBJ en texto.
 * Si se pasa `worldMatrix` (16 valores), se aplica a una copia de la geometría
 * para que la exportación incluya la colocación/rotación/alineado actuales.
 */
export function exportMesh(geo: THREE.BufferGeometry, format: ExportFormat, worldMatrix?: number[]): ArrayBuffer | string {
  let outGeo = geo
  if (worldMatrix) {
    const m = new THREE.Matrix4().fromArray(worldMatrix)
    if (!isIdentity(m)) {
      outGeo = geo.clone()
      outGeo.applyMatrix4(m)
    }
  }
  const mesh = new THREE.Mesh(outGeo, new THREE.MeshStandardMaterial())
  switch (format) {
    case 'stl': {
      const out = new STLExporter().parse(mesh, { binary: true }) as unknown as DataView
      return out.buffer as ArrayBuffer
    }
    case 'ply': {
      const out = new PLYExporter().parse(mesh, () => {}, { binary: true }) as unknown as ArrayBuffer
      return out
    }
    case 'obj':
      return new OBJExporter().parse(mesh)
  }
}

/**
 * Fusiona varias mallas (con su colocación actual aplicada) en una sola
 * geometría y la exporta como STL binario.
 */
export function exportSceneStl(items: { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }[]): ArrayBuffer {
  let clones = items.map(({ geometry, matrix }) => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', (geometry.getAttribute('position') as THREE.BufferAttribute).clone())
    const idx = geometry.getIndex()
    if (idx) g.setIndex(idx.clone())
    g.applyMatrix4(matrix)
    return g
  })
  // mergeGeometries exige que todas estén indexadas o ninguna.
  if (!clones.every((c) => c.getIndex())) clones = clones.map((c) => (c.getIndex() ? c.toNonIndexed() : c))
  const merged = clones.length === 1 ? clones[0] : mergeGeometries(clones, false)
  if (!merged) throw new Error('No se pudieron fusionar las mallas.')
  merged.computeVertexNormals()
  const mesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial())
  const out = new STLExporter().parse(mesh, { binary: true }) as unknown as DataView
  return out.buffer as ArrayBuffer
}
