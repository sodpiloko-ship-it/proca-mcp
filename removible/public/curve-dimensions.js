// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Dimensions are full diameters in millimetres. Legacy pointRadii still define
// the taper; explicit width/height samples override only their own axis.
export const dimensionCurveTypes = new Set(['gancho', 'descanso', 'barra', 'conector', 'curva', 'terminacion']);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smooth = x => x * x * (3 - 2 * x);
const arrayKey = axis => axis === 'width' ? 'pointWidths' : 'pointHeights';
const closedCurve = c => c.type !== 'gancho' && !!c.closed;
const controlT = (c, i) => i / (closedCurve(c) ? c.points.length : Math.max(1, c.points.length - 1));

function interpolate(c, values, t) {
  const n = c.points.length, raw = clamp(t, 0, 1) * (closedCurve(c) ? n : n - 1), p = closedCurve(c) ? raw % n : raw;
  const i = Math.min(Math.floor(p), n - 1), j = closedCurve(c) ? (i + 1) % n : Math.min(i + 1, n - 1);
  return values[i] + (values[j] - values[i]) * smooth(p - Math.floor(p));
}

export function hookScaleAt(c, t = 0) {
  if(c.type !== 'gancho') return 1;
  const p=clamp(c.hookProfile??0,-1,1), u=clamp(t,0,1);
  const profile=u<=.5 ? 1+.5*p*(1-smooth(u*2)) : 1-.5*p*smooth((u-.5)*2);
  return (c.hookSize??1)*profile;
}
export function setHookSize(c,value){if(c?.type!=='gancho'||!Number.isFinite(value))return false;const next=clamp(value,.25,3);if(next===(c.hookSize??1))return false;c.hookSize=next;return true;}
export function setHookProfile(c,value){if(c?.type!=='gancho'||!Number.isFinite(value))return false;const next=clamp(value,-1,1);if(next===(c.hookProfile??0))return false;c.hookProfile=next;return true;}

export function curveDimensionAt(c, axis, t = 0) {
  if (!['width', 'height'].includes(axis)) throw new RangeError('Dimensión desconocida.');
  const values = c[arrayKey(axis)], radius = c.radius ?? .6;
  if (values?.length === c.points.length) return interpolate(c, values, t)*hookScaleAt(c,t);
  const localRadius = c.pointRadii?.length === c.points.length ? interpolate(c, c.pointRadii, t)
    : closedCurve(c) || c.type==='gancho' ? radius : radius + ((c.tipRadius ?? radius) - radius) * clamp(t, 0, 1);
  const base = c.type!=='gancho' && c.profile && c.profile !== 'round' ? (c[axis] ?? (axis === 'width' ? 1.8 : 3)) : 2 * radius;
  return base * localRadius / radius * hookScaleAt(c,t);
}

export function curveDimensionValue(c, axis, pointIndex = null) {
  if (Number.isInteger(pointIndex) && pointIndex >= 0 && pointIndex < c.points.length)
    return curveDimensionAt(c, axis, controlT(c, pointIndex));
  return c.type!=='gancho' && c.profile && c.profile !== 'round' ? (c[axis] ?? (axis === 'width' ? 1.8 : 3)) : 2 * (c.radius ?? .6);
}

export function setCurveDimension(c, axis, value, pointIndex = null) {
  if (!dimensionCurveTypes.has(c?.type) || !['width', 'height'].includes(axis) || !Number.isFinite(value)) return false;
  const local = Number.isInteger(pointIndex) && pointIndex >= 0 && pointIndex < c.points.length;
  const before = curveDimensionValue(c, axis, local ? pointIndex : null), key = arrayKey(axis);
  let next = clamp(value, .2, 10);
  if (!local) {
    // A global change scales the existing taper without allowing any section
    // to leave the same physical limits enforced on individual samples.
    const values = c.points.map((_, i) => curveDimensionAt(c, axis, controlT(c, i)));
    const lo = Math.max(.2 / before, ...values.map(v => .2 / v));
    const hi = Math.min(10 / before, ...values.map(v => 10 / v));
    next = before * clamp(next / before, lo, hi);
  }
  if (Math.abs(next - before) < 1e-9) return false;
  const samples = local ? c.points.map((_, i) => curveDimensionAt(c, axis, controlT(c, i))) : null;
  if (c.type!=='gancho' && (!c.profile || c.profile === 'round')) {
    c.width = c.height = 2 * (c.radius ?? .6);
    c.profile = 'oval';
  }
  if (local) { samples[pointIndex] = next; c[key] = samples.map((v,i)=>v/hookScaleAt(c,controlT(c,i))); }
  else {
    c[axis] = next;
    if (c[key]?.length === c.points.length) c[key] = c[key].map(v => v * next / before);
  }
  return true;
}

export function curveDimensionWheel(event) {
  if (event.metaKey || event.shiftKey || !!event.altKey === !!event.ctrlKey || !Number.isFinite(event.deltaY) || !event.deltaY) return null;
  const units = event.deltaY / (event.deltaMode === 1 ? 3 : event.deltaMode === 2 ? 1 : 100);
  return {axis: event.altKey ? 'height' : 'width', scope: 'point', delta: -.05 * clamp(units, -3, 3)};
}

// Call before changing points so an inserted sample is interpolated from the
// old spline. Endpoint insertion uses t=0 or t=1; deletion omits t.
export function spliceCurveDimensions(c, index, deleteCount, t = null) {
  for (const axis of ['width', 'height']) {
    const key = arrayKey(axis);
    if (c[key]?.length !== c.points.length) continue;
    const values = [...c[key]], inserted = t === null ? [] : [curveDimensionAt(c, axis, t)/hookScaleAt(c,t)];
    values.splice(index, deleteCount, ...inserted); c[key] = values;
  }
}
