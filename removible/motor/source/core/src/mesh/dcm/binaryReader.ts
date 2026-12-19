// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// binaryReader.ts - byte/bit reader for the HPS face-command stream.
//
// Ported from hpsdecode/binary.py. The face decoder only needs whole-byte reads (uint8/uint16/uint32,
// little-endian) plus EOF detection; the bit-level API is preserved for fidelity but face commands
// align to byte boundaries. read_bytes() aligns to the next byte before reading (matches the oracle).

/* eslint-disable no-bitwise */

export class BinaryReader {
  private readonly view: DataView
  private pos = 0
  private bitBuffer = 0
  private bitCount = 0

  constructor(data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  }

  /** Current byte position (mirrors BinaryReader.position; only used for error offsets). */
  get position(): number {
    return this.bitCount > 0 ? this.pos - 1 : this.pos
  }

  /** Discard any buffered bits, aligning to the next byte boundary. */
  alignToByte(): void {
    this.bitBuffer = 0
    this.bitCount = 0
  }

  /** True once every byte has been consumed and no partial bits remain. */
  isEof(): boolean {
    return this.pos >= this.view.byteLength && this.bitCount === 0
  }

  private readByteRaw(): number {
    if (this.pos >= this.view.byteLength) throw new RangeError('Unexpected end of stream')
    return this.view.getUint8(this.pos++)
  }

  /** Read n bytes (1..) after aligning to the byte boundary. */
  readBytes(n: number): Uint8Array {
    this.alignToByte()
    if (this.pos + n > this.view.byteLength) {
      throw new RangeError(`Expected ${n} bytes, got ${this.view.byteLength - this.pos}`)
    }
    const out = new Uint8Array(n)
    for (let i = 0; i < n; i++) out[i] = this.view.getUint8(this.pos++)
    return out
  }

  readUint8(): number {
    this.alignToByte()
    return this.readByteRaw()
  }

  readUint16(): number {
    this.alignToByte()
    if (this.pos + 2 > this.view.byteLength) throw new RangeError('Expected 2 bytes')
    const v = this.view.getUint16(this.pos, true)
    this.pos += 2
    return v
  }

  readUint32(): number {
    this.alignToByte()
    if (this.pos + 4 > this.view.byteLength) throw new RangeError('Expected 4 bytes')
    const v = this.view.getUint32(this.pos, true)
    this.pos += 4
    return v >>> 0
  }
}
