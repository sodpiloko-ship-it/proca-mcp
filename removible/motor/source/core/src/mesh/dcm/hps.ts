// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// hps.ts - self-contained, KEYLESS decoder for 3Shape .dcm (HIMSA Packed Scan / "HPS") files.
//
// Ported from the hpsdecode reference (Python, MIT) - loader.py + schemas/{ca,cc}.py. An HPS file is
// an XML document: <HPS version="1.1"><Packed_geometry><Schema>XX</Schema><Binary_data>...
//   - Vertices: uncompressed little-endian float32 (x,y,z).
//   - Facets:   a 4-bit spanning-tree "face command" stream (see faceDecoder.ts).
//   - optional per-vertex RGB(A) colors (VertexColorSets).
// SCOPE (deliberate): only the PLAINTEXT schemas CA and CC. CA is identical to CC. There is NO
// encryption support here - no key, no Blowfish, no CE decryption. Encrypted files (schema CE) are
// DETECTED and DECLINED with a clear, friendly message; we never emit a silent/garbage mesh.
//
// This module does NOT depend on a DOM (tests run under node without DOMParser); it uses a small,
// targeted XML scanner that reads only the elements we need.

/* eslint-disable no-bitwise */

import { decodeFaces } from './faceDecoder'

export interface HpsMesh {
  /** Vertex positions, flat xyz, length numVertices*3. */
  positions: Float32Array
  /** Triangle indices, flat, length numFaces*3. */
  indices: Uint32Array
  /** Per-vertex RGB in [0,1], flat rgb, length numVertices*3; undefined if the file has none. */
  colors?: Float32Array
  schema: string
  numVertices: number
  numFaces: number
}

/**
 * Thrown when the .dcm is encrypted (schema CE). We do NOT decrypt: the caller should surface the
 * message to the user and ask them to re-export to STL/PLY from their scanner.
 */
export class HpsEncryptedError extends Error {
  constructor() {
    super(
      'Este escaneo de 3Shape está cifrado (CE) y no puede abrirse directamente. ' +
        'Expórtalo a STL/PLY desde 3Shape o Medit y abre ese archivo.'
    )
    this.name = 'HpsEncryptedError'
  }
}

/** Thrown when the file is not a valid HPS, uses an unsupported schema, or fails a consistency check. */
export class HpsDecodeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HpsDecodeError'
  }
}

// --- minimal XML element scanner (no DOM) ------------------------------------------------------

interface XmlElement {
  attrs: Record<string, string>
  /** Raw text content between the open and close tag (trimmed). Empty for container elements. */
  text: string
}

const textDecoder = new TextDecoder('latin1') // HPS XML is ASCII/latin1; base64 is ASCII either way.

/**
 * Find the first element with the given tag name and return its attributes + inner text. Scans the
 * raw XML string. The HPS geometry elements (Vertices, Facets, VertexColorSet, ...) are leaf-ish
 * elements whose text is base64 and never contains a nested tag with the same name, so a simple
 * open/close scan is sufficient and safe against the large base64 blobs.
 */
function findElement(xml: string, tag: string, from = 0): { el: XmlElement; end: number } | null {
  // locate "<tag" followed by whitespace, ">" or "/>"
  const openRe = new RegExp(`<${tag}(\\s[^>]*?)?(/?)>`, 'g')
  openRe.lastIndex = from
  const m = openRe.exec(xml)
  if (!m) return null
  const attrs = parseAttrs(m[1] ?? '')
  const selfClosing = m[2] === '/'
  if (selfClosing) {
    return { el: { attrs, text: '' }, end: openRe.lastIndex }
  }
  const closeTag = `</${tag}>`
  const closeIdx = xml.indexOf(closeTag, openRe.lastIndex)
  if (closeIdx === -1) return null
  const text = xml.slice(openRe.lastIndex, closeIdx).trim()
  return { el: { attrs, text }, end: closeIdx + closeTag.length }
}

function parseAttrs(s: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([\w:-]+)\s*=\s*"([^"]*)"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s)) !== null) out[m[1]] = m[2]
  return out
}

// --- base64 (browser + node) -------------------------------------------------------------------

function decodeBase64(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '')
  if (typeof atob === 'function') {
    const bin = atob(clean)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }
  // node
  return new Uint8Array(Buffer.from(clean, 'base64'))
}

// --- color helpers -----------------------------------------------------------------------------

function parseVertexColors(data: Uint8Array, numVertices: number): Float32Array | undefined {
  if (data.length === 0 || numVertices === 0) return undefined
  const bytesPer = Math.floor(data.length / numVertices)
  let stride: number
  if (bytesPer === 4) stride = 4 // RGBA, take first 3
  else if (bytesPer === 3) stride = 3
  else return undefined // unexpected format -> treat as no colors (oracle raises; we degrade gracefully)
  const out = new Float32Array(numVertices * 3)
  for (let v = 0; v < numVertices; v++) {
    out[v * 3] = data[v * stride] / 255
    out[v * 3 + 1] = data[v * stride + 1] / 255
    out[v * 3 + 2] = data[v * stride + 2] / 255
  }
  return out
}

function defaultColorToRgb(color: number, numVertices: number): Float32Array {
  const r = ((color >> 16) & 0xff) / 255
  const g = ((color >> 8) & 0xff) / 255
  const b = (color & 0xff) / 255
  const out = new Float32Array(numVertices * 3)
  for (let v = 0; v < numVertices; v++) {
    out[v * 3] = r
    out[v * 3 + 1] = g
    out[v * 3 + 2] = b
  }
  return out
}

// --- main decode -------------------------------------------------------------------------------

/**
 * Decode a raw .dcm/HPS buffer into positions/indices (+ optional colors). KEYLESS: only the
 * plaintext schemas CA and CC are supported.
 *
 * @param buffer  the raw file bytes.
 * @throws {@link HpsEncryptedError} if the file is encrypted (schema CE).
 * @throws {@link HpsDecodeError} if the file is not a valid HPS or fails a consistency check.
 */
export function decodeHps(buffer: ArrayBuffer | Uint8Array): HpsMesh {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  const xml = textDecoder.decode(bytes)

  const schemaEl = findElement(xml, 'Schema')
  if (!schemaEl) throw new HpsDecodeError('Not an HPS/.dcm file: no <Schema> element found.')
  const schema = schemaEl.el.text.trim()

  // Encrypted schema: detect and decline. Never attempt to decode.
  if (schema === 'CE') throw new HpsEncryptedError()
  // Only the two plaintext schemas are in scope. Anything else (CB, unknown) is declined clearly.
  if (schema !== 'CA' && schema !== 'CC') {
    throw new HpsDecodeError(
      `Esquema HPS '${schema}' no soportado. Se abren .dcm de 3Shape en texto plano (CA/CC); ` +
        'para otros formatos, exporta a STL/PLY desde tu escáner.'
    )
  }

  const verticesEl = findElement(xml, 'Vertices')
  const facetsEl = findElement(xml, 'Facets')
  if (!verticesEl) throw new HpsDecodeError('HPS file missing <Vertices> element.')
  if (!facetsEl) throw new HpsDecodeError('HPS file missing <Facets> element.')

  const numVertices = parseInt(verticesEl.el.attrs.vertex_count ?? '0', 10)
  const numFaces = parseInt(facetsEl.el.attrs.facet_count ?? '0', 10)
  if (numVertices <= 0) throw new HpsDecodeError('HPS file reports zero vertices.')

  const vertexBytes = decodeBase64(verticesEl.el.text)
  const faceBytes = decodeBase64(facetsEl.el.text)

  // Vertices: uncompressed little-endian float32 xyz. Ensure 4-byte alignment for Float32Array
  // (the base64-decoded Uint8Array is not guaranteed to sit on a 4-byte boundary).
  if (vertexBytes.length % 4 !== 0) {
    throw new HpsDecodeError(`Vertex data length ${vertexBytes.length} is not a multiple of 4.`)
  }
  const floatCount = vertexBytes.length >> 2
  const alignedFloats = new Float32Array(floatCount)
  new Uint8Array(alignedFloats.buffer).set(vertexBytes.subarray(0, floatCount * 4))
  const decodedVerts = Math.floor(floatCount / 3)
  if (decodedVerts !== numVertices) {
    throw new HpsDecodeError(
      `Vertex count mismatch: header says ${numVertices}, decoded ${decodedVerts}.`
    )
  }
  const positions = alignedFloats.subarray(0, numVertices * 3)

  // Faces: decode the 4-bit command stream (auto-detects 16/32-bit index mode).
  const indices = decodeFaces(faceBytes, numFaces, numVertices)
  if (indices.length / 3 !== numFaces) {
    throw new HpsDecodeError(
      `Face count mismatch: header says ${numFaces}, decoded ${indices.length / 3}.`
    )
  }

  // Colors: per-vertex color set if present, else the default vertex color as a flat fill.
  let colors: Float32Array | undefined
  const colorSetEl = findElement(xml, 'VertexColorSet')
  if (colorSetEl && colorSetEl.el.text.length > 0) {
    colors = parseVertexColors(decodeBase64(colorSetEl.el.text), numVertices)
  }
  if (!colors) {
    const defColorAttr = verticesEl.el.attrs.color
    if (defColorAttr) colors = defaultColorToRgb(parseInt(defColorAttr, 10) >>> 0, numVertices)
  }

  return {
    positions: new Float32Array(positions),
    indices,
    colors,
    schema,
    numVertices,
    numFaces
  }
}
