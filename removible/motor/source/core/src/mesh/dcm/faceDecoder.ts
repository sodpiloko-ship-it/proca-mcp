// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// faceDecoder.ts - THE crux: HPS "CC" face-command decoder (also used by CA and CE).
//
// Ported verbatim from hpsdecode/schemas/cc.py (CCSchemaParser). The face stream is a 4-bit
// spanning-tree walk over an edge list. Each command byte's high nibble must be zero; the low nibble
// is the opcode. The stream is parsed twice (16-bit then 32-bit index mode) and the first pass whose
// resulting face count matches the expected count wins - identical to the oracle's fallback.
//
// Winding, edge insertion order and index arithmetic are preserved EXACTLY; a subtle deviation here
// silently produces a wrong mesh, which the oracle diff in dcm.test.ts is designed to catch.

/* eslint-disable no-bitwise */

import { BinaryReader } from './binaryReader'

// Face command opcodes (FaceCommandType in commands.py).
const OP_VERTEX_LIST = 0
const OP_PREVIOUS = 1
const OP_NEXT = 2
const OP_IGNORE = 3
const OP_RESTART = 4
const OP_RESTART_16 = 5
const OP_RESTART_32 = 6
const OP_ABSOLUTE_16 = 7
const OP_ABSOLUTE_32 = 8
const OP_REMOVE = 9
const OP_INCREASE_VERTEX_LIST_POINTER = 10

interface Edge {
  start: number
  end: number
}

class FaceParseError extends Error {}

type IndexMode = 16 | 32

interface Command {
  op: number
  // payload for RESTART_16/32
  v0?: number
  v1?: number
  v2?: number
  // payload for ABSOLUTE_16/32
  v?: number
}

class CCFaceWalker {
  private currentEdgeIdx = 0
  private globalVertexPtr = 0
  private edgeList: Edge[] = []
  private faces: number[] = [] // flat, groups of 3

  private clear(): void {
    this.currentEdgeIdx = 0
    this.globalVertexPtr = 0
    this.edgeList = []
    this.faces = []
  }

  /**
   * Decode the face stream. Tries 16-bit index mode then 32-bit, returning the flat triangle index
   * array (length faceCount*3) for the first mode that yields exactly faceCount faces.
   */
  decode(data: Uint8Array, faceCount: number, vertexCount: number): Uint32Array {
    const errors: string[] = []
    for (const mode of [16, 32] as IndexMode[]) {
      try {
        this.clear()
        const commands = this.parseCommands(data, mode)
        for (const cmd of commands) this.processCommand(cmd, vertexCount)

        const nFaces = this.faces.length / 3
        if (nFaces !== faceCount) {
          throw new FaceParseError(
            `Face count mismatch in ${mode}-bit mode: expected ${faceCount}, got ${nFaces}`
          )
        }
        return Uint32Array.from(this.faces)
      } catch (e) {
        if (e instanceof FaceParseError) {
          errors.push(String(e.message))
          continue
        }
        // RangeError from the reader (truncated payload in the wrong mode) is also a mode failure.
        if (e instanceof RangeError) {
          errors.push(String(e.message))
          continue
        }
        throw e
      }
    }
    throw new Error(
      'Failed to parse HPS face data with both 16-bit and 32-bit index modes:\n' +
        errors.map((e) => `  - ${e}`).join('\n')
    )
  }

  private parseCommands(data: Uint8Array, mode: IndexMode): Command[] {
    const reader = new BinaryReader(data)
    const commands: Command[] = []
    while (!reader.isEof()) {
      let commandByte: number
      try {
        commandByte = reader.readUint8()
      } catch {
        break
      }
      if (commandByte >> 4 !== 0) {
        throw new FaceParseError('Upper 4 bits of face command byte must be zero')
      }
      const opcode = commandByte & 0x0f
      commands.push(this.parseSingleCommand(reader, opcode, mode))
    }
    return commands
  }

  private parseSingleCommand(reader: BinaryReader, opcode: number, mode: IndexMode): Command {
    switch (opcode) {
      case OP_VERTEX_LIST:
      case OP_PREVIOUS:
      case OP_NEXT:
      case OP_IGNORE:
      case OP_RESTART:
      case OP_REMOVE:
      case OP_INCREASE_VERTEX_LIST_POINTER:
        return { op: opcode }
      case OP_RESTART_16:
        // 16-bit opcode with 32-bit payload when in 32-bit mode (matches the oracle's quirk).
        if (mode === 32) {
          return { op: opcode, v0: reader.readUint32(), v1: reader.readUint32(), v2: reader.readUint32() }
        }
        return { op: opcode, v0: reader.readUint16(), v1: reader.readUint16(), v2: reader.readUint16() }
      case OP_RESTART_32:
        return { op: opcode, v0: reader.readUint32(), v1: reader.readUint32(), v2: reader.readUint32() }
      case OP_ABSOLUTE_16:
        if (mode === 32) return { op: opcode, v: reader.readUint32() }
        return { op: opcode, v: reader.readUint16() }
      case OP_ABSOLUTE_32:
        return { op: opcode, v: reader.readUint32() }
      default:
        throw new FaceParseError(`Unknown face command opcode: ${opcode}`)
    }
  }

  private processCommand(cmd: Command, vertexCount: number): void {
    switch (cmd.op) {
      case OP_VERTEX_LIST: {
        const v = this.nextGlobalVertex()
        this.extendCurrentEdge(v)
        this.increaseEdgePointer(2)
        break
      }
      case OP_PREVIOUS:
        this.handlePrevious()
        break
      case OP_NEXT:
        this.handleNext()
        break
      case OP_IGNORE:
        this.increaseEdgePointer(1)
        break
      case OP_RESTART: {
        const v0 = this.nextGlobalVertex()
        const v1 = this.nextGlobalVertex()
        const v2 = this.nextGlobalVertex()
        this.createRestartFace(v0, v1, v2)
        break
      }
      case OP_RESTART_16:
      case OP_RESTART_32:
        this.validateIndices([cmd.v0!, cmd.v1!, cmd.v2!], vertexCount)
        this.createRestartFace(cmd.v0!, cmd.v1!, cmd.v2!)
        break
      case OP_ABSOLUTE_16:
      case OP_ABSOLUTE_32:
        this.validateIndices([cmd.v!], vertexCount)
        this.extendCurrentEdge(cmd.v!)
        this.increaseEdgePointer(2)
        break
      case OP_REMOVE:
        this.removeCurrentEdge()
        break
      case OP_INCREASE_VERTEX_LIST_POINTER:
        this.nextGlobalVertex()
        break
      default:
        throw new FaceParseError(`Cannot process unknown command: ${cmd.op}`)
    }
  }

  private nextGlobalVertex(): number {
    return this.globalVertexPtr++
  }

  private createRestartFace(v0: number, v1: number, v2: number): void {
    this.faces.push(v0, v1, v2)
    this.edgeList = [
      { start: v0, end: v1 },
      { start: v1, end: v2 },
      { start: v2, end: v0 }
    ]
    this.currentEdgeIdx = 0
  }

  private extendCurrentEdge(v: number): void {
    if (this.edgeList.length === 0) throw new FaceParseError('No edges available to extend')
    const currentEdge = this.edgeList[this.currentEdgeIdx]
    this.faces.push(v, currentEdge.end, currentEdge.start)
    const newEdge1: Edge = { start: currentEdge.start, end: v }
    const newEdge2: Edge = { start: v, end: currentEdge.end }
    // pop current, then insert edge1 then edge2 at the same index (edge1 ends up before edge2).
    this.edgeList.splice(this.currentEdgeIdx, 1)
    this.edgeList.splice(this.currentEdgeIdx, 0, newEdge2)
    this.edgeList.splice(this.currentEdgeIdx, 0, newEdge1)
  }

  private handlePrevious(): void {
    if (this.edgeList.length < 2) throw new FaceParseError('Cannot perform Previous with fewer than 2 edges')
    const n = this.edgeList.length
    const prevIdx = (this.currentEdgeIdx - 1 + n) % n
    const currIdx = this.currentEdgeIdx
    const prevEdge = this.edgeList[prevIdx]
    const currEdge = this.edgeList[currIdx]
    this.faces.push(currEdge.start, prevEdge.start, currEdge.end)
    const newEdge: Edge = { start: prevEdge.start, end: currEdge.end }
    const [highIdx, lowIdx] = currIdx > prevIdx ? [currIdx, prevIdx] : [prevIdx, currIdx]
    this.edgeList.splice(highIdx, 1)
    this.edgeList.splice(lowIdx, 1)
    this.edgeList.splice(lowIdx, 0, newEdge)
    this.currentEdgeIdx = (lowIdx + 1) % this.edgeList.length
  }

  private handleNext(): void {
    if (this.edgeList.length < 2) throw new FaceParseError('Cannot perform Next with fewer than 2 edges')
    const currIdx = this.currentEdgeIdx
    const nextIdx = (currIdx + 1) % this.edgeList.length
    const currEdge = this.edgeList[currIdx]
    const nextEdge = this.edgeList[nextIdx]
    this.faces.push(currEdge.start, nextEdge.end, currEdge.end)
    const newEdge: Edge = { start: currEdge.start, end: nextEdge.end }
    const [highIdx, lowIdx] = nextIdx > currIdx ? [nextIdx, currIdx] : [currIdx, nextIdx]
    this.edgeList.splice(highIdx, 1)
    this.edgeList.splice(lowIdx, 1)
    this.edgeList.splice(lowIdx, 0, newEdge)
    this.currentEdgeIdx = (lowIdx + 1) % this.edgeList.length
  }

  private increaseEdgePointer(n = 1): void {
    this.currentEdgeIdx = (this.currentEdgeIdx + n) % this.edgeList.length
  }

  private removeCurrentEdge(): void {
    if (this.edgeList.length === 0) throw new FaceParseError('Cannot remove edge: edge list is empty')
    const n = this.edgeList.length
    const prevIdx = (this.currentEdgeIdx - 1 + n) % n
    const currIdx = this.currentEdgeIdx
    const prevEdge = this.edgeList[prevIdx]
    const currEdge = this.edgeList[currIdx]

    if (prevEdge.start === currEdge.end && n > 2) {
      // Case A: current edge turns back (remove both edges).
      const [highIdx, lowIdx] = currIdx > prevIdx ? [currIdx, prevIdx] : [prevIdx, currIdx]
      this.edgeList.splice(highIdx, 1)
      this.edgeList.splice(lowIdx, 1)
      if (this.edgeList.length > 0) {
        const newPrevIdx = (lowIdx - 1 + this.edgeList.length) % this.edgeList.length
        const newCurrIdx = lowIdx % this.edgeList.length
        this.edgeList[newPrevIdx].end = this.edgeList[newCurrIdx].start
        this.currentEdgeIdx = newCurrIdx
      } else {
        this.currentEdgeIdx = 0
      }
    } else {
      // Case B: remove just the current edge.
      prevEdge.end = currEdge.end
      this.edgeList.splice(currIdx, 1)
      this.currentEdgeIdx = this.edgeList.length > 0 ? currIdx % this.edgeList.length : 0
    }
  }

  private validateIndices(indices: number[], vertexCount: number): void {
    for (const v of indices) {
      if (v < 0 || v >= vertexCount) {
        throw new FaceParseError(`Vertex index ${v} out of bounds (0 to ${vertexCount - 1})`)
      }
    }
  }
}

/**
 * Decode the HPS face-command stream into a flat Uint32Array of triangle indices (length
 * faceCount*3). Tries 16-bit then 32-bit index mode, matching the reference oracle.
 */
export function decodeFaces(data: Uint8Array, faceCount: number, vertexCount: number): Uint32Array {
  return new CCFaceWalker().decode(data, faceCount, vertexCount)
}
