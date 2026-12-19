// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import type { MeshData } from './cueles'

/** STL has no shared indices. Join only exact Float32 positions, never nearby
 * points; retain every input triangle, coordinate and winding for validation. */
export function parseSprueStructureStl(data: ArrayBuffer): MeshData {
  const geometry = new STLLoader().parse(data)
  try {
    const attribute = geometry.getAttribute('position')
    if (!attribute || attribute.count < 12 || attribute.count % 3 || attribute.count / 3 > 2000000) {
      throw new Error('Sólo cueles: el STL debe tener entre 4 y 2 millones de caras.')
    }
    const raw = attribute.array as Float32Array, bits = new Uint32Array(raw.buffer, raw.byteOffset, raw.length)
    let capacity = 16
    while (capacity < attribute.count * 2) capacity *= 2
    const table = new Uint32Array(capacity), mask = capacity - 1
    const canonical = new Uint32Array(attribute.count), indices = new Uint32Array(attribute.count)
    let vertices = 0
    for (let vertex = 0; vertex < attribute.count; vertex++) {
      const base = vertex * 3, x = raw[base], y = raw[base + 1], z = raw[base + 2]
      if (![x,y,z].every(Number.isFinite) || Math.max(Math.abs(x),Math.abs(y),Math.abs(z)) > 100000) {
        throw new Error('Sólo cueles: el STL contiene coordenadas inválidas.')
      }
      let h = (Math.imul(x === 0 ? 0 : bits[base], 0x9e3779b1) ^ Math.imul(y === 0 ? 0 : bits[base + 1], 0x85ebca6b) ^ Math.imul(z === 0 ? 0 : bits[base + 2], 0xc2b2ae35)) >>> 0
      h ^= h >>> 16
      let slot = h & mask
      for (;;) {
        const entry = table[slot]
        if (!entry) {
          table[slot] = vertices + 1; canonical[vertices] = vertex; indices[vertex] = vertices++
          break
        }
        const original = canonical[entry - 1] * 3
        if (x === raw[original] && y === raw[original + 1] && z === raw[original + 2]) { indices[vertex] = entry - 1; break }
        slot = (slot + 1) & mask
      }
    }
    const positions = new Float32Array(vertices * 3)
    for (let vertex = 0; vertex < vertices; vertex++) {
      const source = canonical[vertex] * 3
      positions[vertex * 3] = raw[source]; positions[vertex * 3 + 1] = raw[source + 1]; positions[vertex * 3 + 2] = raw[source + 2]
    }
    return { positions, indices }
  } finally { geometry.dispose() }
}
