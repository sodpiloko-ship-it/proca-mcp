// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Sampling is local to each authored span, never to the total branch length.
// Callers supply the existing spline and radius evaluator so this module does
// not alter the guide, taper law, or introduce geometry-module dependencies.
export function sprueSamplingParameters(c, curve, radiusAt, options = {}) {
  const {chordTolerance = .02, radiusTolerance = .01, maxStep = 1,
    maxSamples = 8192, maxDepth = 20} = options;
  if (![chordTolerance, radiusTolerance, maxStep].every(n => Number.isFinite(n) && n > 0)
    || !Number.isInteger(maxSamples) || maxSamples < 2
    || !Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > 30) {
    throw new RangeError('Invalid sprue sampling limits.');
  }
  const spans = c.points.length - 1;
  if (spans < 1 || c.closed) throw new RangeError('Sprue sampling requires an open route with two or more controls.');
  if (spans + 1 > maxSamples) throw new RangeError('Sprue sampling exceeded its sample budget.');
  const result = [0];
  for (let span = 0; span < spans; span++) {
    const cache = new Map();
    const sample = u => {
      if (cache.has(u)) return cache.get(u);
      const t = (span + u) / spans, point = curve.getPoint(t);
      const p = Array.isArray(point) ? point : [point.x, point.y, point.z];
      const r = radiusAt(t);
      if (p.length !== 3 || !p.every(Number.isFinite) || !Number.isFinite(r) || r <= 0) {
        throw new RangeError('Sprue sampling received an invalid center or radius.');
      }
      const value = {p, r}; cache.set(u, value); return value;
    };
    const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
    const refine = (a, b, depth) => {
      const start = sample(a), end = sample(b);
      let split = distance(start.p, end.p) > maxStep;
      // Quarter samples detect inflections that a midpoint-only test misses.
      // These are numerical error checks on the supplied spline, not a proof
      // for arbitrary oscillatory callbacks.
      for (const fraction of [.25, .5, .75]) {
        const interior = sample(a + (b - a) * fraction);
        const linear = start.p.map((v, i) => v + (end.p[i] - v) * fraction);
        if (distance(interior.p, linear) > chordTolerance
          || Math.abs(interior.r - (start.r + (end.r - start.r) * fraction)) > radiusTolerance) split = true;
      }
      if (split) {
        if (depth >= maxDepth) throw new RangeError('Sprue sampling exceeded its subdivision depth.');
        const middle = (a + b) / 2;
        refine(a, middle, depth + 1); refine(middle, b, depth + 1);
      } else {
        if (result.length >= maxSamples) throw new RangeError('Sprue sampling exceeded its sample budget.');
        result.push((span + b) / spans);
      }
    };
    refine(0, 1, 0);
  }
  return result;
}

// Inscribed polygon sagitta r*(1-cos(pi/n)) bounds radial faceting error.
export function sprueRadialSegments(maxRadius, {tolerance = .02, minSides = 8, maxSides = 64} = {}) {
  if (!Number.isFinite(maxRadius) || maxRadius <= 0 || !Number.isFinite(tolerance) || tolerance <= 0
    || !Number.isInteger(minSides) || !Number.isInteger(maxSides) || minSides < 8 || maxSides < minSides) {
    throw new RangeError('Invalid sprue radial sampling limits.');
  }
  const required = Math.ceil(Math.PI / Math.acos(Math.max(-1, 1 - tolerance / maxRadius)));
  const sides = Math.ceil(Math.max(minSides, required) / 2) * 2;
  if (sides > maxSides) throw new RangeError('Sprue radial tolerance exceeds its side budget.');
  return sides;
}
