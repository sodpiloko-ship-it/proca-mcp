// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// One grayscale tile is shared by the live preview and the Blender mesh builder.
let defaultMask;
let defaultMaskPromise;
const validMasks = new WeakSet();

export function validateCorrugationMask(mask) {
  if (mask && validMasks.has(mask)) return mask;
  if (!mask || mask.width !== 128 || mask.height !== 128 || !Array.isArray(mask.values) || mask.values.length !== 128 * 128 || mask.values.some(value => !Number.isInteger(value) || value < 0 || value > 255)) {
    throw new Error('La máscara debe ser una imagen de 128 × 128 en escala de grises.');
  }
  validMasks.add(mask);
  return mask;
}

export function setDefaultCorrugationMask(mask) {
  defaultMask = validateCorrugationMask(mask);
  return defaultMask;
}

export function getDefaultCorrugationMask() {
  if (!defaultMask) throw new Error('La máscara de corrugado todavía no está disponible.');
  return defaultMask;
}

export function loadDefaultCorrugationMask() {
  if (defaultMask) return Promise.resolve(defaultMask);
  if (!defaultMaskPromise) defaultMaskPromise = fetch(new URL('./assets/corrugation-mask.json', import.meta.url)).then(response => {
    if (!response.ok) throw new Error('No se pudo cargar la máscara de corrugado.');
    return response.json();
  }).then(setDefaultCorrugationMask).catch(error => { defaultMaskPromise = undefined; throw error; });
  return defaultMaskPromise;
}

const fract = n => n - Math.floor(n);
const rotations = new Map();
function rotationAt(angle) {
  if (!rotations.has(angle)) {
    const radians = angle * Math.PI / 180;
    rotations.set(angle, [Math.cos(radians), Math.sin(radians)]);
    if (rotations.size > 32) rotations.delete(rotations.keys().next().value);
  }
  return rotations.get(angle);
}
export function sampleCorrugationMask(mask, x, y, scale = 8, angle = 0) {
  validateCorrugationMask(mask);
  if (!Number.isFinite(scale) || scale <= 0 || !Number.isFinite(angle) || !Number.isFinite(x) || !Number.isFinite(y)) throw new Error('La escala y el ángulo del corrugado deben ser válidos.');
  const [cosine, sine] = rotationAt(angle);
  // Tiny negative values can round fract(value) to exactly 1. Wrap again in
  // pixel space so tile seams never address a nonexistent row or column.
  const u = (fract((cosine * x + sine * y) / scale) * mask.width) % mask.width, v = (fract((-sine * x + cosine * y) / scale) * mask.height) % mask.height;
  const x0 = Math.floor(u), y0 = Math.floor(v), x1 = (x0 + 1) % mask.width, y1 = (y0 + 1) % mask.height, tx = u - x0, ty = v - y0;
  const a = mask.values[y0 * mask.width + x0] * (1 - tx) + mask.values[y0 * mask.width + x1] * tx;
  const b = mask.values[y1 * mask.width + x0] * (1 - tx) + mask.values[y1 * mask.width + x1] * tx;
  return (a * (1 - ty) + b * ty) / 255;
}

export function corrugationRelief(component, x, y, edgeDistance) {
  if (component.corrugation !== 'mask') return 0;
  const edge = component.corrugationEdge ?? .8, depth = component.corrugationDepth ?? .12;
  if (!Number.isFinite(edge) || edge <= 0 || !Number.isFinite(depth) || depth < 0) throw new Error('La altura y el borde del corrugado deben ser válidos.');
  const t = Math.max(0, Math.min(1, edgeDistance / edge));
  return depth * sampleCorrugationMask(component.corrugationMask || getDefaultCorrugationMask(), x, y, component.corrugationScale ?? 8, component.corrugationAngle ?? 0) * t * t * (3 - 2 * t);
}
