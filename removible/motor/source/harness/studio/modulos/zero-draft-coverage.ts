// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Complete only the one-cell fringe missed by point-sampled zero-draft roofs.
 * Existing roof heights stay bit-identical. New columns use a directly adjacent
 * sampled height, never a recursively propagated/dilated value. Original remains
 * a complete Boolean operand; this changes only the derived sampling support.
 */
export function extendZeroDraftCoverage(field: { nx: number; ny: number; step: number; heights: Float64Array; occupied: Uint8Array }) {
  const { nx, ny } = field, mask = field.occupied.slice(), heights = field.heights.slice()
  let addedCells = 0
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const target = y * nx + x
    if (mask[target]) continue
    let height = -Infinity
    for (let j = Math.max(0, y - 1); j <= Math.min(ny - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(nx - 1, x + 1); i++) {
      const source = j * nx + i
      if (mask[source]) height = Math.max(height, heights[source])
    }
    if (Number.isFinite(height)) { field.heights[target] = height; field.occupied[target] = 1; addedCells++ }
  }
  return { addedCells, lateralSamplingMarginMm: Math.SQRT2 * field.step, existingRoofVerticesMoved: 0, removedComponents: 0 }
}
